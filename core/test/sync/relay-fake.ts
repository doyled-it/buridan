// A minimal in-memory relay for two-driver tests. It is NOT the real relay: it implements the
// pairing semantics of spec 5.2 and relay/src/space.ts closely enough for the drivers to run
// against each other (put invite, join, status, decision, confirm, finalize, abort, delete
// welcome, delete space, and the inviter's frames), and checks nothing about authentication. The
// Task 7 simulation uses the real Space Durable Object instead.
//
// One object serves both drivers: the inviter's calls and the joiner's calls are disjoint.

import { equalBytes } from '../../src/sync/bytes';
import { coupleIdOf, deviceIdOf, sha256 } from '../../src/sync/kdf';
import { decodeDR, verifierOf } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import { JOIN_TTL_MS } from '../../src/sync/limits';
import type {
  Clock,
  CreateSpaceRequest,
  DeleteSpaceRequest,
  InviterCall,
  JoinRequestFields,
  JoinStatus,
  JoinerCall,
  PostConfirmRequest,
  PostJoinRequest,
  PutDecisionRequest,
  PutInviteRequest,
  RelayMessage,
  RelayResult,
  Transport,
} from '../../src/sync/ports';
import { Channel } from './scripted-transport';

type Status = 'pending' | 'approved' | 'aborted' | 'final';

type Join = {
  id: Uint8Array;
  status: Status;
  fields: JoinRequestFields;
  createdAtMs: bigint;
  welcome: Uint8Array | null;
  welcomeSig: Uint8Array | null;
  decisionHash: Uint8Array | null;
  confirm: Uint8Array | null;
  /** The first extra join attempt, kept for the inviter's next connection. */
  extra: JoinRequestFields | null;
};

type Space = {
  coupleId: Uint8Array;
  creator: DeviceRecord;
  /** Devices registered by finalize, slot 1. */
  devices: DeviceRecord[];
  paired: boolean;
};

const ok = <T extends object>(fields: T): RelayResult<T> => ({ ok: true, ...fields });
const refuse = (error: Extract<RelayResult, { ok: false }>['error']): RelayResult<never> => ({
  ok: false,
  error,
});

export class FakeRelay implements Transport {
  space: Space | null = null;
  private tombstoned = false;
  private invite: { verifier: Uint8Array; expiresAtMs: bigint } | null = null;
  join: Join | null = null;
  private joinCounter = 0;
  private readonly channels: Channel[] = [];
  /** Every call in order, by name, for assertions on what went over the wire. */
  readonly calls: string[] = [];
  /** The status name of every `getJoin` that found a join, as the port reports it. */
  readonly joinStatuses: string[] = [];

  constructor(private readonly clock: Clock) {}

  private frame(m: RelayMessage): void {
    for (const c of this.channels) c.push(m);
  }

  /** The join a joiner call names, when its `jt` opens the invite. Anything else is not_found. */
  private forJoiner(r: JoinerCall): Join | null {
    const j = this.join;
    if (!this.space || !this.invite || !j) return null;
    if (!equalBytes(j.id, r.joinId)) return null;
    return equalBytes(verifierOf(r.jt), this.invite.verifier) ? j : null;
  }

  private expired(j: Join): boolean {
    return (
      (j.status === 'pending' || j.status === 'approved') &&
      this.clock.now() >= j.createdAtMs + BigInt(JOIN_TTL_MS)
    );
  }

  private gone() {
    return refuse(this.tombstoned ? 'gone' : 'not_found');
  }

  // ---- the inviter's calls ----

  createSpace(r: CreateSpaceRequest) {
    this.calls.push('createSpace');
    if (this.space) return Promise.resolve(refuse('exists'));
    if (
      !equalBytes(coupleIdOf(r.coupleNonce), r.coupleId) ||
      r.dr.slot !== 0 ||
      !equalBytes(deviceIdOf(r.dr.signPk), r.dr.deviceId)
    ) {
      return Promise.resolve(refuse('bad_request'));
    }
    this.space = { coupleId: r.coupleId.slice(), creator: r.dr, devices: [], paired: false };
    this.tombstoned = false;
    return Promise.resolve(ok({ unpairedExpiresAtMs: 0n, limits: {} }));
  }

  putInvite(r: PutInviteRequest) {
    this.calls.push('putInvite');
    if (!this.space) return Promise.resolve(this.gone());
    if (this.space.paired) return Promise.resolve(refuse('quota_full'));
    const j = this.join;
    if (j && (j.status === 'pending' || j.status === 'approved') && !this.expired(j)) {
      return Promise.resolve(refuse('used'));
    }
    if (this.invite && equalBytes(this.invite.verifier, r.verifier)) {
      return Promise.resolve(j ? refuse('used') : ok({}));
    }
    this.invite = { verifier: r.verifier.slice(), expiresAtMs: r.expiresAtMs };
    // Every join left belongs to the invite that just died.
    this.join = null;
    return Promise.resolve(ok({}));
  }

  putDecision(r: PutDecisionRequest) {
    this.calls.push('putDecision');
    const j = this.join;
    if (!this.space) return Promise.resolve(this.gone());
    if (!j || !equalBytes(j.id, r.joinId)) return Promise.resolve(refuse('not_found'));
    if (this.expired(j)) return Promise.resolve(refuse('expired'));
    switch (j.status) {
      case 'aborted':
        return Promise.resolve(refuse('pair_aborted'));
      case 'final':
        return Promise.resolve(refuse('used'));
      case 'approved': {
        const same =
          r.approve &&
          j.decisionHash !== null &&
          equalBytes(sha256(r.welcome, r.welcomeSig), j.decisionHash);
        return Promise.resolve(same ? ok({}) : refuse('used'));
      }
      case 'pending':
        break;
    }
    if (r.approve) {
      j.status = 'approved';
      j.welcome = r.welcome.slice();
      j.welcomeSig = r.welcomeSig.slice();
      j.decisionHash = sha256(r.welcome, r.welcomeSig);
    } else {
      j.status = 'aborted';
      j.welcome = null;
      j.welcomeSig = null;
    }
    return Promise.resolve(ok({}));
  }

  finalize(r: InviterCall) {
    this.calls.push('finalize');
    const j = this.join;
    if (!this.space) return Promise.resolve(this.gone());
    if (!j || !equalBytes(j.id, r.joinId)) return Promise.resolve(refuse('not_found'));
    if (this.expired(j)) return Promise.resolve(refuse('expired'));
    switch (j.status) {
      case 'pending':
        return Promise.resolve(refuse('forbidden'));
      case 'aborted':
        return Promise.resolve(refuse('pair_aborted'));
      case 'final':
        return Promise.resolve(ok({}));
      case 'approved':
        break;
    }
    const dr = decodeDR(j.fields.drJoiner);
    if (this.space.devices.length > 0) return Promise.resolve(refuse('exists'));
    this.space.devices.push(dr);
    this.space.paired = true;
    j.status = 'final';
    j.welcome = null;
    j.welcomeSig = null;
    return Promise.resolve(ok({}));
  }

  abort(r: InviterCall) {
    this.calls.push('abort');
    const j = this.join;
    if (!this.space) return Promise.resolve(this.gone());
    if (!j || !equalBytes(j.id, r.joinId)) return Promise.resolve(refuse('not_found'));
    if (j.status === 'final') return Promise.resolve(refuse('used'));
    if (j.status === 'pending' || j.status === 'approved') {
      j.status = 'aborted';
      j.welcome = null;
      j.welcomeSig = null;
    }
    return Promise.resolve(ok({}));
  }

  deleteSpace(r: DeleteSpaceRequest) {
    this.calls.push('deleteSpace');
    if (!this.space || !equalBytes(this.space.coupleId, r.coupleId)) {
      return Promise.resolve(this.gone());
    }
    this.space = null;
    this.invite = null;
    this.join = null;
    this.tombstoned = true;
    this.frame({ t: 'space_deleted', deletedAtMs: r.deletedAtMs });
    for (const c of this.channels.splice(0)) void c.return();
    return Promise.resolve(ok({}));
  }

  // ---- the joiner's calls ----

  postJoin(r: PostJoinRequest) {
    this.calls.push('postJoin');
    if (!this.space) return Promise.resolve(this.gone());
    const inv = this.invite;
    if (!inv) return Promise.resolve(refuse('not_found'));
    if (!equalBytes(verifierOf(r.jt), inv.verifier)) return Promise.resolve(refuse('not_found'));

    let dr: DeviceRecord;
    try {
      dr = decodeDR(r.drJoiner);
    } catch {
      return Promise.resolve(refuse('bad_request'));
    }
    if (dr.slot !== 1 || !equalBytes(dr.deviceId, deviceIdOf(dr.signPk))) {
      return Promise.resolve(refuse('bad_request'));
    }
    const body = {
      drJoiner: r.drJoiner.slice(),
      nameNonce: r.nameNonce.slice(),
      nameCt: r.nameCt.slice(),
      mac: r.mac.slice(),
      sigJoin: r.sigJoin.slice(),
    };
    const existing = this.join;
    if (existing) {
      const same =
        equalBytes(existing.fields.drJoiner, body.drJoiner) &&
        equalBytes(existing.fields.nameNonce, body.nameNonce) &&
        equalBytes(existing.fields.nameCt, body.nameCt) &&
        equalBytes(existing.fields.mac, body.mac) &&
        equalBytes(existing.fields.sigJoin, body.sigJoin);
      // The same join again: the same answer, no second delivery.
      if (same) return Promise.resolve(ok({ joinId: existing.id.slice() }));
      // Someone else who knows the secret: the inviter is told, the join is refused.
      const extra: JoinRequestFields = { joinId: existing.id.slice(), ...body };
      if (existing.extra === null) existing.extra = extra;
      this.frame({ t: 'join_extra', ...extra });
      return Promise.resolve(refuse('used'));
    }
    if (inv.expiresAtMs <= this.clock.now()) return Promise.resolve(refuse('expired'));

    const id = new Uint8Array(16);
    new DataView(id.buffer).setUint32(12, ++this.joinCounter);
    id[0] = 0xb0;
    const fields: JoinRequestFields = { joinId: id, ...body };
    this.join = {
      id,
      status: 'pending',
      fields,
      createdAtMs: this.clock.now(),
      welcome: null,
      welcomeSig: null,
      decisionHash: null,
      confirm: null,
      extra: null,
    };
    this.frame({ t: 'join_request', ...fields });
    return Promise.resolve(ok({ joinId: id.slice() }));
  }

  getJoin(r: JoinerCall) {
    this.calls.push('getJoin');
    if (!this.space) return Promise.resolve(this.gone());
    const j = this.forJoiner(r);
    if (!j) return Promise.resolve(refuse('not_found'));
    if (this.expired(j)) return Promise.resolve(ok({ join: { status: 'expired' } as JoinStatus }));
    if (j.status === 'approved' && !(j.welcome && j.welcomeSig)) {
      // The joiner deleted the welcome: the relay's `approved` has no fields left.
      this.joinStatuses.push('approved_gone');
      return Promise.resolve(ok({ join: { status: 'approved_gone' } satisfies JoinStatus }));
    }
    this.joinStatuses.push(j.status);
    if (j.status === 'approved' && j.welcome && j.welcomeSig) {
      // inviter_id rides with the welcome: the joiner needs it to rebuild AAD_WELCOME.
      return Promise.resolve(
        ok({
          join: {
            status: 'approved',
            inviterId: this.space.creator.deviceId.slice(),
            welcome: j.welcome.slice(),
            welcomeSig: j.welcomeSig.slice(),
          } as JoinStatus,
        }),
      );
    }
    return Promise.resolve(ok({ join: { status: j.status } as JoinStatus }));
  }

  deleteWelcome(r: JoinerCall) {
    this.calls.push('deleteWelcome');
    if (!this.space) return Promise.resolve(this.gone());
    const j = this.forJoiner(r);
    if (!j) return Promise.resolve(refuse('not_found'));
    j.welcome = null;
    j.welcomeSig = null;
    return Promise.resolve(ok({}));
  }

  postConfirm(r: PostConfirmRequest) {
    this.calls.push('postConfirm');
    if (!this.space) return Promise.resolve(this.gone());
    const j = this.forJoiner(r);
    if (!j) return Promise.resolve(refuse('not_found'));
    if (this.expired(j)) return Promise.resolve(refuse('expired'));
    switch (j.status) {
      case 'pending':
        return Promise.resolve(refuse('forbidden'));
      case 'aborted':
        return Promise.resolve(refuse('pair_aborted'));
      case 'approved':
      case 'final':
        break;
    }
    if (j.confirm) {
      // The first CONFIRM stays. The same one again is a retry; a different one is refused.
      return Promise.resolve(equalBytes(j.confirm, r.confirm) ? ok({}) : refuse('used'));
    }
    if (j.status === 'final') return Promise.resolve(refuse('used'));
    j.confirm = r.confirm.slice();
    this.frame({ t: 'join_confirm', joinId: j.id.slice(), confirm: r.confirm.slice() });
    return Promise.resolve(ok({}));
  }

  // ---- the inviter's frames ----

  /** The fake holds one space, so the couple id the driver names is not needed. */
  messages(): AsyncIterable<RelayMessage> {
    const ch = new Channel();
    this.channels.push(ch);
    // A new connection gets what it missed, in the relay's fixed order.
    const j = this.join;
    if (j && (j.status === 'pending' || j.status === 'approved')) {
      ch.push({ t: 'join_request', ...j.fields });
      if (j.confirm) ch.push({ t: 'join_confirm', joinId: j.id.slice(), confirm: j.confirm });
      if (j.extra) ch.push({ t: 'join_extra', ...j.extra });
    }
    return ch;
  }
}
