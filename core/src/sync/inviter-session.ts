// The inviter's pairing session as a pure reducer (qr-pairing design, "Sessions"; sync protocol
// 6.1 and 6.2 steps 1 to 7): invite, locked, allowed (Allow, then CONFIRM, then yes or no),
// final. It wraps `inviterOnJoin` and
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
//   - the QR is regenerated only in `invite`;
//   - nothing is sealed or enqueued under CK_1 before `yes_tapped`: `enqueue_prepairing` appears
//     only after the relay answered `finalize` with ok, and `finalize` only after Yes;
//   - the final record is persisted before the pre-pairing ops are enqueued;
//   - a No, an expiry and any failed `finalize` (`expired`, `pair_aborted`, anything) take one
//     path: persist the new record, wipe, tell the human, abort, start over in a new space.

import { equalBytes } from './bytes';
import { inviterOnJoin, inviterOnRestart } from './inviter';
import type { InviterLock } from './inviter';
import { coupleIdOf, fpOf, sha256 } from './kdf';
import { decodeDR, encodeDR, verifierOf } from './layouts';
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
  RelayErrorCode,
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
  /**
   * The human tapped Allow. `ck` is CK_1 and the rest is what the welcome seal consumes. The
   * reducer returns the `allowed` state at once but stores it only with `welcome_sealed`, so a
   * crash before that restarts in `locked` and nothing has left the phone.
   */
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
  /**
   * The answer to a `seal_welcome` effect: the sealed welcome and its signature. `joinId` echoes
   * `effect.joinId`. An answer for another join, in another phase, repeated, or after the
   * deadline is dropped.
   */
  | {
      type: 'welcome_sealed';
      joinId: Uint8Array;
      welcome: Uint8Array;
      /** SIG_WELCOME, 64 bytes. */
      welcomeSig: Uint8Array;
    }
  /** The human tapped Deny at the Allow prompt: abort and start over in a new space. */
  | { type: 'deny_tapped'; entropy: InviterEntropy; self: InviterSelf }
  /** A `join_confirm` frame from the relay (possibly a redelivery). */
  | { type: 'join_confirm'; joinId: Uint8Array; confirm: Uint8Array }
  /**
   * The answer to a `verify_confirm` effect. `joinId` echoes `effect.joinId`, so an answer for a
   * join this session no longer holds is dropped.
   */
  | { type: 'confirm_verified'; valid: boolean; joinId: Uint8Array }
  /** The human tapped Yes: "the other phone shows Paired with me". */
  | { type: 'yes_tapped' }
  /** The human tapped No at the yes/no question: abort and start over in a new space. */
  | { type: 'no_tapped'; entropy: InviterEntropy; self: InviterSelf }
  /**
   * The timer for `yesNoDeadlineMs` fired, before or after the CONFIRM. Counts only once `now`
   * reached the deadline: abort and start over in a new space.
   */
  | { type: 'yesno_expired'; entropy: InviterEntropy; self: InviterSelf }
  /**
   * The answer to a `finalize` effect. Any refusal (`expired`, `pair_aborted`, `exists`, ...)
   * takes the same path as No, so it carries the entropy for the new space.
   */
  | { type: 'finalize_result'; ok: true }
  | {
      type: 'finalize_result';
      ok: false;
      error: RelayErrorCode;
      entropy: InviterEntropy;
      self: InviterSelf;
    }
  /** The `Outbox` call of an `enqueue_prepairing` effect resolved (one durable commit). */
  | { type: 'prepairing_enqueued' }
  /** The process restarted; `state` is the reloaded record, which is the source of truth. */
  | { type: 'restart'; self: InviterSelf }
  /**
   * The human closed the invite, or the app dropped an invite nobody is looking at. Any pairing
   * not yet final ends in `idle` and its space is discarded; nothing stays stored to resume.
   */
  | { type: 'cancel' };

/** Notices come from a closed set. The wording is the screens' job; no free text, no secrets. */
export type InviterNoticeCode =
  'join_attempt_failed' | 'second_party_alarm' | 'pairing_did_not_finish';

/** What the driver passes to `sealWelcome` after adding `inviterSignSk` from `Keys`. */
export type WelcomeSealInputs = Omit<SealWelcomeParams, 'inviterSignSk'>;

export type AbortReason = 'second_party' | 'denied' | 'restart' | 'no' | 'expired' | 'cancelled';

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
   * Seal the welcome for the join: the unsigned seal with `seal`, a signature from the device
   * key through `Keys.sign`, then zero the buffers in `seal` (`sk` and CK_1 as copies, so the
   * record is untouched). Re-enter with `welcome_sealed` carrying the blob and the signature.
   * Nothing is sent or stored yet.
   */
  | { type: 'seal_welcome'; joinId: Uint8Array; seal: WelcomeSealInputs }
  /**
   * `POST decision`. Approve sends the welcome from `welcome_sealed`; the record with its hash
   * was stored by the `persist` just before. Deny is unchanged.
   */
  | { type: 'put_decision'; joinId: Uint8Array; approve: false }
  | {
      type: 'put_decision';
      joinId: Uint8Array;
      approve: true;
      welcome: Uint8Array;
      welcomeSig: Uint8Array;
    }
  /**
   * Run `verifyConfirmFromHash` with `confirmKey(ck, coupleId)`, `coupleId`, `pairId`,
   * `joinHash`, `welcomeHash` (the hash persisted at Allow, so this works after a restart) and
   * `confirm`; re-enter with `confirm_verified` (echo `joinId`). `ck` is a copy of CK_1: zero it
   * afterwards. A frame whose join id is not the locked join never produces this effect.
   */
  | {
      type: 'verify_confirm';
      joinId: Uint8Array;
      confirm: Uint8Array;
      ck: Uint8Array;
      coupleId: Uint8Array;
      pairId: Uint8Array;
      joinHash: Uint8Array;
      welcomeHash: Uint8Array;
    }
  /** Ask the human whether the other phone shows "Paired with <me>", Yes or No. */
  | { type: 'prompt_yesno'; joinerName: string; joinerModel: string }
  /**
   * `POST finalize` for the join (the relay registers the joiner). Re-enter with
   * `finalize_result`. The relay treats a repeat of an accepted finalize as ok.
   */
  | { type: 'finalize'; coupleId: Uint8Array; joinId: Uint8Array }
  /**
   * `Outbox.enqueuePrePairing({ coupleId, coupleKey, deviceAddFor })`, then re-enter with
   * `prepairing_enqueued`. `coupleKey` is a copy of CK_1: zero it once the call settled.
   */
  | { type: 'enqueue_prepairing'; coupleKey: Uint8Array; deviceAddFor: DeviceRecord }
  /** Pairing is final: show the other phone's name and model. Emitted once, after the enqueue. */
  | { type: 'report_final'; joinerName: string; joinerModel: string }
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

type WithSecret = { coupleNonce: Uint8Array; secretS: Uint8Array };

/**
 * The pairing values derive from `s` again on every call. Each helper below returns the values
 * its caller needs and zeroes the rest, so no unused secret is left lying around.
 */
function derived(state: WithSecret) {
  const coupleId = coupleIdOf(state.coupleNonce);
  return { coupleId, p: derivePairing(state.secretS, coupleId) };
}

/** The couple_id and pair_id: nothing secret survives. */
function idsOf(state: WithSecret) {
  const { coupleId, p } = derived(state);
  for (const k of [p.jt, p.sk, p.kn, p.mk]) k.fill(0);
  return { coupleId, pairId: p.pairId };
}

/** The couple_id and `jt`, which the invite's verifier is made from. */
function inviteKeysOf(state: WithSecret) {
  const { coupleId, p } = derived(state);
  for (const k of [p.sk, p.kn, p.mk]) k.fill(0);
  return { coupleId, jt: p.jt };
}

/** The couple_id, pair_id and `sk`, which the welcome seal needs. The caller passes `sk` on. */
function sealKeysOf(state: WithSecret) {
  const { coupleId, p } = derived(state);
  for (const k of [p.jt, p.kn, p.mk]) k.fill(0);
  return { coupleId, sk: p.sk, pairId: p.pairId };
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
  const { coupleId, jt } = inviteKeysOf(state);
  const verifier = verifierOf(jt);
  jt.fill(0);
  return [
    {
      type: 'put_invite',
      request: { coupleId, verifier, expiresAtMs: state.qrExpiresAtMs },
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
  // A `join_extra` is a join the relay refused because it already holds another one. Before the
  // lock the joiner was told no, so asking the human to Allow it would be wrong. After the lock
  // it is the second-party check below.
  if (e.type === 'join_extra' && state.phase === 'invite') return nothing(state);
  const { coupleId, pairId } = idsOf(state);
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
  const { coupleId, pairId } = idsOf(state);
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

  const { coupleId, sk, pairId } = sealKeysOf(state);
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
      {
        type: 'seal_welcome',
        joinId: state.join.joinId.slice(),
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

function onWelcomeSealed(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'welcome_sealed' }>,
  now: bigint,
): InviterStepResult {
  // Once per Allow, for this join, while the question is still open.
  if (state.phase !== 'allowed' || state.welcomeSha256 !== undefined) return nothing(state);
  if (!equalBytes(e.joinId, state.join.joinId)) return nothing(state);
  if (now >= state.yesNoDeadlineMs) return nothing(state);
  if (!(e.welcome instanceof Uint8Array) || e.welcome.length === 0) {
    throw new Error('welcome must not be empty');
  }
  sized(e.welcomeSig, 64, 'welcomeSig');
  const sealed: InviterSessionState = { ...state, welcomeSha256: sha256(e.welcome) };
  return {
    state: sealed,
    effects: [
      // CK_1 and the welcome hash are stored before the welcome that carries CK_1 leaves.
      { type: 'persist', state: sealed },
      {
        type: 'put_decision',
        joinId: state.join.joinId.slice(),
        approve: true,
        welcome: e.welcome.slice(),
        welcomeSig: e.welcomeSig.slice(),
      },
    ],
  };
}

/**
 * The start-over path: persist the new invite before anything goes to the network, wipe, tell the
 * relay to abort and discard the old space, then create the new space and show a new QR.
 */
function startOver(
  state: Extract<InviterSessionState, { phase: 'locked' | 'allowed' }>,
  entropy: InviterEntropy,
  self: InviterSelf,
  now: bigint,
  opts: { reason: AbortReason; notice?: InviterNoticeCode },
): InviterStepResult {
  checkSelf(self);
  if (equalBytes(sized(entropy.coupleNonce, 32, 'couple_nonce'), state.coupleNonce)) {
    throw new Error('a new couple_nonce is required');
  }
  const next = newInvite(entropy.coupleNonce, entropy.s, now);
  const effects: InviterEffect[] = [
    // The new record replaces the old one before anything goes to the network.
    { type: 'persist', state: next },
    { type: 'wipe', buffers: secretsOf(state) },
  ];
  if (opts.notice) effects.push({ type: 'notice', code: opts.notice });
  effects.push(
    {
      type: 'abort_pairing',
      coupleId: coupleIdOf(state.coupleNonce),
      joinId: state.join.joinId,
      discardSpace: true,
      reason: opts.reason,
    },
    {
      type: 'create_space',
      request: {
        coupleId: coupleIdOf(next.coupleNonce),
        coupleNonce: next.coupleNonce.slice(),
        dr: self.dr,
      },
    },
    ...showInvite(next, self),
  );
  return { state: next, effects };
}

function onDeny(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'deny_tapped' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'locked') return nothing(state);
  return startOver(state, e.entropy, e.self, now, { reason: 'denied' });
}

// ---- confirm, yes or no, final ----

function onJoinConfirm(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'join_confirm' }>,
  now: bigint,
): InviterStepResult {
  // Only `allowed`, only for the locked join, and only until the human has been asked. A CONFIRM
  // after that, or one the relay delivers twice, changes nothing. Garbage costs one check.
  if (state.phase !== 'allowed' || state.confirmed === true) return nothing(state);
  if (now >= state.yesNoDeadlineMs) return nothing(state);
  if (!equalBytes(e.joinId, state.join.joinId)) return nothing(state);
  // Without the stored hash the welcome has not gone out yet, so no CONFIRM can be genuine.
  if (state.welcomeSha256 === undefined) return nothing(state);
  const { coupleId, pairId } = idsOf(state);
  return {
    state,
    effects: [
      {
        type: 'verify_confirm',
        joinId: state.join.joinId.slice(),
        confirm: e.confirm.slice(),
        ck: state.coupleKeyCk.slice(),
        coupleId,
        pairId,
        joinHash: state.lock.joinHash.slice(),
        welcomeHash: state.welcomeSha256.slice(),
      },
    ],
  };
}

function onConfirmVerified(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'confirm_verified' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'allowed' || state.confirmed === true) return nothing(state);
  if (!e.valid || now >= state.yesNoDeadlineMs) return nothing(state);
  if (!equalBytes(e.joinId, state.join.joinId)) return nothing(state);
  const confirmed: InviterSessionState = {
    ...state,
    confirmed: true,
    // The human gets the full YESNO_TTL from the question, however late the CONFIRM came.
    yesNoDeadlineMs: now + YESNO_TTL,
  };
  return {
    state: confirmed,
    effects: [
      { type: 'persist', state: confirmed },
      {
        type: 'prompt_yesno',
        joinerName: state.join.joinerName,
        joinerModel: state.join.joinerModel,
      },
    ],
  };
}

function onYes(state: InviterSessionState, now: bigint): InviterStepResult {
  // Yes means something only after the question was asked and while it is still open. After the
  // deadline the timer's `yesno_expired` decides.
  if (state.phase !== 'allowed' || state.confirmed !== true) return nothing(state);
  if (now >= state.yesNoDeadlineMs) return nothing(state);
  // The joiner's DR was verified at the join. A record that no longer decodes is refused here,
  // before the relay registers anyone.
  decodeDR(state.join.drJoiner);
  return {
    state,
    effects: [
      {
        type: 'finalize',
        coupleId: coupleIdOf(state.coupleNonce),
        joinId: state.join.joinId.slice(),
      },
    ],
  };
}

function onNo(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'no_tapped' }>,
  now: bigint,
): InviterStepResult {
  // The human cannot answer a question that was never asked.
  if (state.phase !== 'allowed' || state.confirmed !== true) return nothing(state);
  return startOver(state, e.entropy, e.self, now, {
    reason: 'no',
    notice: 'pairing_did_not_finish',
  });
}

function onYesNoExpired(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'yesno_expired' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'allowed' || now < state.yesNoDeadlineMs) return nothing(state);
  const over = { reason: 'expired', notice: 'pairing_did_not_finish' } as const;
  // The deadline's timer has fired and will not fire again, so the reducer must not refuse here:
  // a refusal would leave `allowed` with nothing armed. A Random that hands back the stored
  // couple_nonce (it repeats an earlier process's output) cannot open a new space, so the pairing
  // ends in idle instead, and the next `start` brings its own entropy.
  if (equalBytes(e.entropy.coupleNonce, state.coupleNonce)) {
    return abortTo(state, { discardSpace: true, ...over });
  }
  return startOver(state, e.entropy, e.self, now, over);
}

function onFinalizeResult(
  state: InviterSessionState,
  e: Extract<InviterEvent, { type: 'finalize_result' }>,
  now: bigint,
): InviterStepResult {
  if (state.phase !== 'allowed' || state.confirmed !== true) return nothing(state);
  if (!e.ok) {
    // `expired`, `pair_aborted` or any other refusal: nobody is registered as far as A knows,
    // and the pairing did not finish. Same path as No.
    return startOver(state, e.entropy, e.self, now, {
      reason: 'expired',
      notice: 'pairing_did_not_finish',
    });
  }
  const final: InviterSessionState = {
    role: 'inviter',
    phase: 'final',
    coupleNonce: state.coupleNonce,
    join: state.join,
    coupleKeyCk: state.coupleKeyCk,
    prePairingEnqueued: false,
  };
  return {
    state: final,
    effects: [
      // The final record is stored before the pre-pairing ops are sealed under CK_1.
      { type: 'persist', state: final },
      // `s` has done its job and the final record does not hold it.
      { type: 'wipe', buffers: [state.secretS] },
      {
        type: 'enqueue_prepairing',
        coupleKey: state.coupleKeyCk.slice(),
        deviceAddFor: decodeDR(state.join.drJoiner),
      },
    ],
  };
}

function onPrepairingEnqueued(state: InviterSessionState): InviterStepResult {
  if (state.phase !== 'final' || state.prePairingEnqueued) return nothing(state);
  const done: InviterSessionState = { ...state, prePairingEnqueued: true };
  return {
    state: done,
    effects: [
      // The note is stored first. Then the in-memory CK_1 can go: the record is persisted and
      // nothing persists this state again, and the sync client reads the key from the store.
      { type: 'persist', state: done },
      { type: 'wipe', buffers: [state.coupleKeyCk] },
      {
        type: 'report_final',
        joinerName: state.join.joinerName,
        joinerModel: state.join.joinerModel,
      },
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
    case 'allowed':
      // Allowed with the lock keeps waiting inside the remaining YESNO_TTL; the driver re-arms
      // its timer from `yesNoDeadlineMs`. Past the deadline the pairing is over. The restart
      // carries no entropy, so it ends in `idle`; the next `start` brings a new couple_nonce.
      if (now >= state.yesNoDeadlineMs) {
        return abortTo(state, {
          discardSpace: true,
          reason: 'expired',
          notice: 'pairing_did_not_finish',
        });
      }
      // The human is asked again; an unconfirmed pairing just waits for the CONFIRM.
      if (state.confirmed !== true) return nothing(state);
      return {
        state,
        effects: [
          {
            type: 'prompt_yesno',
            joinerName: state.join.joinerName,
            joinerModel: state.join.joinerModel,
          },
        ],
      };
    case 'final':
      // A crash between the final record and the end of the enqueue: ask again. The Outbox call
      // is idempotent, so a repeat after a crash that did complete it adds nothing.
      if (state.prePairingEnqueued) return nothing(state);
      return {
        state,
        effects: [
          {
            type: 'enqueue_prepairing',
            coupleKey: state.coupleKeyCk.slice(),
            deviceAddFor: decodeDR(state.join.drJoiner),
          },
        ],
      };
    default:
      return nothing(state);
  }
}

function onCancel(state: InviterSessionState): InviterStepResult {
  // Idle holds nothing, and final is a finished pairing: neither is the human's to cancel.
  if (state.phase === 'idle' || state.phase === 'final') return nothing(state);
  return abortTo(state, { discardSpace: true, reason: 'cancelled' });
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
    case 'welcome_sealed':
      return onWelcomeSealed(state, event, now);
    case 'deny_tapped':
      return onDeny(state, event, now);
    case 'join_confirm':
      return onJoinConfirm(state, event, now);
    case 'confirm_verified':
      return onConfirmVerified(state, event, now);
    case 'yes_tapped':
      return onYes(state, now);
    case 'no_tapped':
      return onNo(state, event, now);
    case 'yesno_expired':
      return onYesNoExpired(state, event, now);
    case 'finalize_result':
      return onFinalizeResult(state, event, now);
    case 'prepairing_enqueued':
      return onPrepairingEnqueued(state);
    case 'restart':
      return onRestart(state, event, now);
    case 'cancel':
      return onCancel(state);
  }
}
