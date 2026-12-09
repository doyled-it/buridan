// The inviter's pairing session as a pure reducer (qr-pairing design, "Sessions"; sync protocol
// 6.1 and 6.2 steps 1 to 4): invite, then locked, then allowed. It wraps `inviterOnJoin` and
// `inviterOnRestart` and adds the data those functions do not carry (the persisted record, the
// QR, the welcome inputs). There is no clock, no randomness and no I/O here: `now` and every
// fresh secret arrive as arguments, and the caller (the driver) runs the returned effects in
// array order, awaiting each one, and feeds the results back as events.
//
// Ownership of secrets. `secretS` and `coupleKeyCk` stay in the persisted record. A transition
// that keeps a secret passes the same buffer on, so the driver can zero it once, on the `wipe`
// effect, which names the exact buffers. Secrets that arrive in an event are copied in. The
// reducer never changes its inputs.
//
// Ordering the spec cares about, enforced by effect order:
//   - the lock is persisted before `prompt_allow`, and nothing precedes that `persist`;
//   - every abort persists the new record (no secrets) before the network calls, so a crash in
//     between restarts into the abort, never into a stale lock;
//   - the QR is regenerated only in `invite`.

import { equalBytes } from './bytes';
import { inviterOnJoin, inviterOnRestart } from './inviter';
import type { InviterLock } from './inviter';
import { coupleIdOf, fpOf } from './kdf';
import { encodeDR, verifierOf } from './layouts';
import type { DeviceRecord } from './layouts';
import { QR_TTL_MS, YESNO_TTL_MS } from './limits';
import { derivePairing, encodeQr, joinHash } from './pairing';
import type { JoinFields, SealWelcomeParams } from './pairing';
import type {
  CreateSpaceRequest,
  JoinRequestFields,
  PersistedInviter,
  PersistedJoin,
  PutInviteRequest,
} from './ports';

/** The persisted record is the session state, so `persist` effects carry it as is. */
export type InviterSessionState = PersistedInviter;

/** The inviter's own identity: what the QR, the space and the welcome need. */
export type InviterSelf = {
  /** The inviter's DR, slot 0. */
  dr: DeviceRecord;
  /** The inviter's display name, sealed into the welcome. */
  name: string;
  /** 0 is production. */
  relayId: number;
};

/** Fresh secrets for one pairing, drawn by the driver from `Random`. */
export type InviterEntropy = {
  /** The pairing secret `s`, 32 bytes. */
  s: Uint8Array;
  /** The couple_nonce of a new space, 32 bytes. */
  coupleNonce: Uint8Array;
};

export type InviterEvent =
  /** Show a QR: create the space and the invite. Only in `idle`. */
  | { type: 'start'; entropy: InviterEntropy; self: InviterSelf }
  /** The QR deadline fired. Regenerates only in `invite`, and only once `now` reached it. */
  | { type: 'qr_expired'; entropy: Pick<InviterEntropy, 's'>; self: InviterSelf }
  /** A `join_request` frame from the relay (possibly a redelivery). */
  | { type: 'join_request'; join: JoinRequestFields }
  /** A `join_extra` frame: a second join attempt the relay refused (possibly a redelivery). */
  | { type: 'join_extra'; join: JoinRequestFields }
  /**
   * The answer to a `verify_join` effect. `pairId` echoes `effect.fields.pairId`, so an answer
   * computed under an older `s` is dropped. `joinerName` and `joinerModel` are opened from
   * `name_ct` by the driver; they are display only.
   */
  | {
      type: 'join_verified';
      valid: boolean;
      join: JoinRequestFields;
      pairId: Uint8Array;
      joinerName: string;
      joinerModel: string;
    }
  /** The human tapped Allow. `ck` is CK_1 and the rest is what the welcome seal consumes. */
  | {
      type: 'allow_tapped';
      self: InviterSelf;
      /** CK_1, 32 random bytes. */
      ck: Uint8Array;
      /** 64 random bytes for the hybrid seal. */
      msgRand: Uint8Array;
      /** 24 random bytes for the AEAD nonce. */
      nonce: Uint8Array;
    }
  /** The human tapped Deny at the Allow prompt: abort and start over in a new space. */
  | { type: 'deny_tapped'; entropy: InviterEntropy; self: InviterSelf }
  /** The process restarted; `state` is the reloaded record, which is the source of truth. */
  | { type: 'restart'; self: InviterSelf };

/** Notices come from a closed set. The wording is the screens' job; no free text, no secrets. */
export type InviterNoticeCode =
  'join_attempt_failed' | 'second_party_alarm' | 'pairing_did_not_finish';

/** What the driver passes to `sealWelcome` after adding `inviterSignSk` from `Keys`. */
export type WelcomeSealInputs = Omit<SealWelcomeParams, 'inviterSignSk'>;

export type AbortReason = 'second_party' | 'denied' | 'restart';

export type InviterEffect =
  /** Commit this record. Awaited before the next effect. */
  | { type: 'persist'; state: InviterSessionState }
  /** `POST /spaces`. A relay answer `exists` for this couple_id counts as done. */
  | { type: 'create_space'; request: CreateSpaceRequest }
  /** `PUT /spaces/{c}/invite`; replaces any older invite. */
  | { type: 'put_invite'; request: PutInviteRequest }
  /** Show this QR (84 bytes, contains `s`) until `expiresAtMs`. */
  | { type: 'show_qr'; qr: Uint8Array; expiresAtMs: bigint }
  /**
   * Run `verifyJoin` on `fields` with `mk` and `s` derived from the held secret, and re-enter
   * with `join_verified`. `fields` carries no secret.
   */
  | {
      type: 'verify_join';
      join: JoinRequestFields;
      fields: JoinFields;
      coupleId: Uint8Array;
      nowMs: bigint;
      qrExpiresAtMs: bigint;
    }
  /** Ask the human to Allow this joiner. */
  | { type: 'prompt_allow'; joinerName: string; joinerModel: string }
  /**
   * `POST decision`. With `approve`, the driver seals the welcome with `seal` plus the inviter's
   * Ed25519 secret key, zeroes the buffers in `seal`, and sends the result. `seal` holds `sk` and
   * CK_1 as copies, so zeroing it does not touch the persisted record.
   */
  | { type: 'put_decision'; joinId: Uint8Array; approve: false }
  | { type: 'put_decision'; joinId: Uint8Array; approve: true; seal: WelcomeSealInputs }
  | { type: 'notice'; code: InviterNoticeCode }
  /** Zero these buffers in place. */
  | { type: 'wipe'; buffers: Uint8Array[] }
  /**
   * `POST abort` for the join when there is one, then `DELETE` the space when `discardSpace`.
   * Both are best effort: the new record is already persisted.
   */
  | {
      type: 'abort_pairing';
      coupleId: Uint8Array;
      joinId: Uint8Array | null;
      discardSpace: boolean;
      reason: AbortReason;
    };

export type InviterStepResult = { state: InviterSessionState; effects: InviterEffect[] };

const ZERO32 = new Uint8Array(32);
// limits.ts keeps the TTLs as numbers; the clock and the deadlines are bigint ms.
const QR_TTL = BigInt(QR_TTL_MS);
const YESNO_TTL = BigInt(YESNO_TTL_MS);
/** The epoch of every 1a welcome. */
const EPOCH_1A = 1;

function sized(b: Uint8Array, n: number, name: string): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) {
    throw new Error(`${name} must be ${n} bytes`);
  }
  return b;
}

function checkSelf(self: InviterSelf): void {
  if (self.dr.slot !== 0) throw new Error('the inviter DR must be slot 0');
}

const nothing = (state: InviterSessionState): InviterStepResult => ({ state, effects: [] });

/** The couple_id and the two pairing values the session uses. The other secrets are zeroed. */
function pairingOf(state: InviterSessionState & { secretS: Uint8Array }) {
  const coupleId = coupleIdOf(state.coupleNonce);
  const p = derivePairing(state.secretS, coupleId);
  p.kn.fill(0);
  p.mk.fill(0);
  return { coupleId, jt: p.jt, sk: p.sk, pairId: p.pairId };
}

/** Every secret buffer of a record, by reference, for a `wipe` effect. */
function secretsOf(state: InviterSessionState): Uint8Array[] {
  const out: Uint8Array[] = [];
  if ('secretS' in state && state.secretS instanceof Uint8Array) out.push(state.secretS);
  if ('coupleKeyCk' in state && state.coupleKeyCk instanceof Uint8Array)
    out.push(state.coupleKeyCk);
  return out;
}

function joinIdOf(state: InviterSessionState): Uint8Array | null {
  return 'join' in state && state.join ? state.join.joinId : null;
}

function idleFrom(state: InviterSessionState): InviterSessionState {
  return { role: 'inviter', phase: 'idle', coupleNonce: state.coupleNonce.slice() };
}

// ---- invite ----

/** The effects that put a new `s` on screen: the invite on the relay, then the QR. */
function showInvite(
  state: Extract<InviterSessionState, { phase: 'invite' }>,
  self: InviterSelf,
): InviterEffect[] {
  const { coupleId, jt } = pairingOf(state);
  return [
    {
      type: 'put_invite',
      request: {
        coupleId,
        verifier: verifierOf(jt),
        expiresAtMs: state.qrExpiresAtMs,
      },
    },
    { type: 'show_qr', qr: qrOf(state, self), expiresAtMs: state.qrExpiresAtMs },
  ];
}

function qrOf(
  state: Extract<InviterSessionState, { phase: 'invite' }>,
  self: InviterSelf,
): Uint8Array {
  return encodeQr({
    relayId: self.relayId,
    coupleId: coupleIdOf(state.coupleNonce),
    s: state.secretS,
    inviterFp: fpOf(encodeDR(self.dr)),
  });
}

function newInvite(
  coupleNonce: Uint8Array,
  s: Uint8Array,
  now: bigint,
): Extract<InviterSessionState, { phase: 'invite' }> {
  return {
    role: 'inviter',
    phase: 'invite',
    coupleNonce: sized(coupleNonce, 32, 'couple_nonce').slice(),
    secretS: sized(s, 32, 's').slice(),
    qrExpiresAtMs: now + QR_TTL,
  };
}

function onStart(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'start' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'idle') return nothing(state);
  checkSelf(e.self);
  const next = newInvite(e.entropy.coupleNonce, e.entropy.s, now);
  return {
    state: next,
    effects: [
      { type: 'persist', state: next },
      {
        type: 'create_space',
        request: {
          coupleId: coupleIdOf(next.coupleNonce),
          coupleNonce: next.coupleNonce.slice(),
          dr: e.self.dr,
        },
      },
      ...showInvite(next, e.self),
    ],
  };
}

function onQrExpired(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'qr_expired' }>,
  now: bigint,
): InviterStepResult {
  // Only `invite` regenerates (6.1). In locked and allowed the invite stays as it is.
  if (state.phase !== 'invite' || now < state.qrExpiresAtMs) return nothing(state);
  checkSelf(e.self);
  if (equalBytes(sized(e.entropy.s, 32, 's'), state.secretS)) {
    throw new Error('a fresh s is required');
  }
  const next = newInvite(state.coupleNonce, e.entropy.s, now);
  return {
    state: next,
    effects: [
      { type: 'persist', state: next },
      { type: 'wipe', buffers: [state.secretS] },
      ...showInvite(next, e.self),
    ],
  };
}

// ---- joins ----

/** A join the way `verifyJoin` and `joinHash` read it, with our own couple_id and pair_id. */
function fieldsOf(join: JoinRequestFields, coupleId: Uint8Array, pairId: Uint8Array): JoinFields {
  return {
    coupleId,
    pairId,
    drJoiner: join.drJoiner,
    nameNonce: join.nameNonce,
    nameCt: join.nameCt,
    mac: join.mac,
    sigJoin: join.sigJoin,
  };
}

/** JOIN_HASH and the joiner's fingerprint, or null when the fields are malformed. */
function identityOf(fields: JoinFields): { joinHash: Uint8Array; joinerFp: Uint8Array } | null {
  try {
    return { joinHash: joinHash(fields), joinerFp: fpOf(fields.drJoiner) };
  } catch {
    return null;
  }
}

function onJoinFrame(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'join_request' | 'join_extra' }>,
  now: bigint,
): InviterStepResult {
  // Idle and final hold no secret and accept nothing (inviterOnJoin: ignored).
  if (state.phase === 'idle' || state.phase === 'final') return nothing(state);
  const { coupleId, pairId } = pairingOf(state);
  const fields = fieldsOf(e.join, coupleId, pairId);

  if (state.phase !== 'invite') {
    // The relay re-sends the stored join after a reconnect. A join identical to the locked one
    // already passed verification (the hash covers every field, MAC and signature included), so
    // it is ignored without verifying it again.
    const id = identityOf(fields);
    if (id && inviterOnJoin(state, { valid: true, ...id }).outcome === 'ignored') {
      return nothing(state);
    }
  }

  return {
    state,
    effects: [
      {
        type: 'verify_join',
        join: e.join,
        fields,
        coupleId,
        nowMs: now,
        // The QR deadline only gates the first join. Once locked, a second valid join is an alarm
        // however late it comes, so the deadline must not hide it.
        qrExpiresAtMs: state.phase === 'invite' ? state.qrExpiresAtMs : now + 1n,
      },
    ],
  };
}

function persistedJoin(
  join: JoinRequestFields,
  joinerName: string,
  joinerModel: string,
): PersistedJoin {
  return {
    joinId: join.joinId.slice(),
    drJoiner: join.drJoiner.slice(),
    nameNonce: join.nameNonce.slice(),
    nameCt: join.nameCt.slice(),
    mac: join.mac.slice(),
    sigJoin: join.sigJoin.slice(),
    joinerName,
    joinerModel,
  };
}

/** The abort path: persist the idle record, wipe the secrets, then tell the relay. */
function abortTo(
  state: InviterSessionState,
  opts: { discardSpace: boolean; reason: AbortReason; notice?: InviterNoticeCode },
): InviterStepResult {
  const idle = idleFrom(state);
  const effects: InviterEffect[] = [
    { type: 'persist', state: idle },
    { type: 'wipe', buffers: secretsOf(state) },
  ];
  if (opts.notice) effects.push({ type: 'notice', code: opts.notice });
  effects.push({
    type: 'abort_pairing',
    coupleId: coupleIdOf(state.coupleNonce),
    joinId: joinIdOf(state),
    discardSpace: opts.discardSpace,
    reason: opts.reason,
  });
  return { state: idle, effects };
}

function onJoinVerified(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'join_verified' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase === 'idle' || state.phase === 'final') return nothing(state);
  const { coupleId, pairId } = pairingOf(state);
  // An answer computed under another s (the QR was regenerated meanwhile) says nothing about
  // this session.
  if (!equalBytes(e.pairId, pairId)) return nothing(state);

  const id = e.valid ? identityOf(fieldsOf(e.join, coupleId, pairId)) : null;
  // The deadline is checked again here: verification ran earlier, the answer arrives later.
  const expired = state.phase === 'invite' && now >= state.qrExpiresAtMs;
  const join = {
    valid: id !== null && !expired,
    joinHash: id ? id.joinHash : ZERO32,
    joinerFp: id ? id.joinerFp : ZERO32,
  };

  const r = inviterOnJoin(state, join);
  switch (r.outcome) {
    case 'ignored':
      return nothing(state);
    case 'notice_continue':
      return { state, effects: [{ type: 'notice', code: 'join_attempt_failed' }] };
    case 'alarm_abort':
      return abortTo(state, {
        discardSpace: true,
        reason: 'second_party',
        notice: 'second_party_alarm',
      });
    case 'locked': {
      if (state.phase !== 'invite' || r.state.lock === undefined) return nothing(state);
      const locked: InviterSessionState = {
        role: 'inviter',
        phase: 'locked',
        coupleNonce: state.coupleNonce,
        secretS: state.secretS,
        lock: r.state.lock,
        join: persistedJoin(e.join, e.joinerName, e.joinerModel),
        lockedAtMs: now,
      };
      // The lock is stored before the human is asked, and nothing comes before it.
      return {
        state: locked,
        effects: [
          { type: 'persist', state: locked },
          { type: 'prompt_allow', joinerName: e.joinerName, joinerModel: e.joinerModel },
        ],
      };
    }
  }
}

// ---- allow and deny ----

function onAllow(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'allow_tapped' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'locked') return nothing(state);
  checkSelf(e.self);
  sized(e.ck, 32, 'ck');
  sized(e.msgRand, 64, 'msgRand');
  sized(e.nonce, 24, 'nonce');

  const { coupleId, sk, pairId } = pairingOf(state);
  const lock: InviterLock = {
    joinHash: state.lock.joinHash.slice(),
    joinerFp: state.lock.joinerFp.slice(),
  };
  const allowed: InviterSessionState = {
    role: 'inviter',
    phase: 'allowed',
    coupleNonce: state.coupleNonce,
    secretS: state.secretS,
    lock,
    join: state.join,
    coupleKeyCk: e.ck.slice(),
    yesNoDeadlineMs: now + YESNO_TTL,
  };
  return {
    state: allowed,
    effects: [
      // CK_1 is stored before the welcome that carries it leaves the phone.
      { type: 'persist', state: allowed },
      {
        type: 'put_decision',
        joinId: state.join.joinId,
        approve: true,
        seal: {
          drJoiner: state.join.drJoiner,
          inviterDr: encodeDR(e.self.dr),
          sk,
          coupleId,
          pairId,
          joinHash: lock.joinHash.slice(),
          epoch: EPOCH_1A,
          ck: e.ck.slice(),
          coupleNonce: state.coupleNonce.slice(),
          inviterName: e.self.name,
          msgRand: e.msgRand.slice(),
          nonce: e.nonce.slice(),
        },
      },
    ],
  };
}

function onDeny(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'deny_tapped' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'locked') return nothing(state);
  checkSelf(e.self);
  if (equalBytes(sized(e.entropy.coupleNonce, 32, 'couple_nonce'), state.coupleNonce)) {
    throw new Error('a new couple_nonce is required');
  }
  const next = newInvite(e.entropy.coupleNonce, e.entropy.s, now);
  const [put, show] = showInvite(next, e.self) as [InviterEffect, InviterEffect];
  return {
    state: next,
    effects: [
      // The new record replaces the lock before anything goes to the network.
      { type: 'persist', state: next },
      { type: 'wipe', buffers: secretsOf(state) },
      {
        type: 'abort_pairing',
        coupleId: coupleIdOf(state.coupleNonce),
        joinId: state.join.joinId,
        discardSpace: true,
        reason: 'denied',
      },
      {
        type: 'create_space',
        request: {
          coupleId: coupleIdOf(next.coupleNonce),
          coupleNonce: next.coupleNonce.slice(),
          dr: e.self.dr,
        },
      },
      put,
      show,
    ],
  };
}

// ---- restart ----

function onRestart(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'restart' }>,
  now: bigint,
): InviterStepResult {
  const r = inviterOnRestart(state);
  switch (r.outcome) {
    case 'abort':
      return abortTo(state, { discardSpace: false, reason: 'restart' });
    case 'discard_space':
      return abortTo(state, { discardSpace: true, reason: 'restart' });
    case 'unchanged':
      break;
  }
  switch (state.phase) {
    case 'locked':
      // The lock is already stored: ask again, persist nothing.
      return {
        state,
        effects: [
          {
            type: 'prompt_allow',
            joinerName: state.join.joinerName,
            joinerModel: state.join.joinerModel,
          },
        ],
      };
    case 'invite':
      // The QR is gone with the process. Show it again while it is valid; after its deadline the
      // driver's timer fires `qr_expired`.
      if (now >= state.qrExpiresAtMs) return nothing(state);
      checkSelf(e.self);
      return {
        state,
        effects: [{ type: 'show_qr', qr: qrOf(state, e.self), expiresAtMs: state.qrExpiresAtMs }],
      };
    default:
      // Allowed with the lock keeps waiting; the driver re-arms its timer from the deadline.
      return nothing(state);
  }
}

/**
 * One transition. Pure: the same inputs give the same outputs, and `state` and `event` are not
 * changed. The driver persists, then runs `effects` in order.
 */
export function step(
  state: InviterSessionState,
  event: InviterEvent,
  now: bigint,
): InviterStepResult {
  switch (event.type) {
    case 'start':
      return onStart(state, event, now);
    case 'qr_expired':
      return onQrExpired(state, event, now);
    case 'join_request':
    case 'join_extra':
      return onJoinFrame(state, event, now);
    case 'join_verified':
      return onJoinVerified(state, event, now);
    case 'allow_tapped':
      return onAllow(state, event, now);
    case 'deny_tapped':
      return onDeny(state, event, now);
    case 'restart':
      return onRestart(state, event, now);
  }
}
