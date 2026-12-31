// The joiner's pairing session as a pure reducer (qr-pairing design, "Sessions" and "Joiner
// hand-off"; sync protocol 6.2 steps 2, 5, 6 and 8): scan, join, wait, open the welcome, confirm,
// final. There is no clock, no randomness and no I/O here: `now` and every fresh secret arrive as
// arguments, and the caller (the driver) runs the returned effects in array order, awaiting each
// one, and feeds the results back as events. It mirrors `inviter-session.ts`.
//
// Ownership of secrets. The state is `persisted` (the record the Store holds) plus `memory`
// (never stored). Before status `final` the Store only ever holds a non-secret joining record
// (ids, fingerprints, a time), so a restart can say "start over" and nothing more. `s`, `jt`,
// `sk`, `kn`, `mk` and CK_1 live in `memory` and are zeroed by the `wipe` effect, which names
// every buffer the dropped memory held. `persist_paired` is the one effect that stores secrets
// (CK_1, the couple_nonce, the roster), after status `final`, and the driver awaits it before
// `show_paired`. The reducer never changes its inputs. Buffers in effects other than `wipe` and
// `persist_paired` alias the session's memory (or are public): the driver reads them and must not
// zero them; `wipe` does that. Secrets that arrive in an event are copied in.
//
// What the joiner does not judge: the age of the QR. The QR carries no time and the inviter's
// clock alone decides expiry (6.1), so `scanned` accepts any QR that decodes.

import { DecodeError, equalBytes } from './bytes';
import { HYBRID_MIN_LEN } from './hybrid';
import { coupleIdOf, deviceIdOf, fpOf } from './kdf';
import { encodeDR, makeDeviceRecord } from './layouts';
import type { RosterEntry } from './layouts';
import { JOIN_POLL_MS, JOIN_WAIT_MS, WELCOME_WAIT_MS } from './limits';
import {
  confirmKey,
  confirmMac,
  decodeQr,
  derivePairing,
  joinHash,
  joinMac,
  namePt,
  sealName,
  sigJoinInput,
} from './pairing';
import type { JoinFields, OpenWelcomeParams, OpenedWelcome, WelcomeErrorCode } from './pairing';
import type {
  JoinStatus,
  JoinerCall,
  PersistedJoiner,
  PostJoinRequest,
  RelayErrorCode,
  RelayResult,
} from './ports';

type JoiningRecord = Extract<PersistedJoiner, { phase: 'joining' }>;
type FinalRecord = Extract<PersistedJoiner, { phase: 'final' }>;

// ---- state ----

/**
 * Where a live pairing is. Each stage holds exactly what the next event needs, and no more:
 * `s`, `kn` and `mk` are gone (wiped) once the join is built, and `sk` once the welcome is open.
 */
export type JoinerMemory =
  /** Waiting for the driver to generate the device keys. Holds every derived secret. */
  | {
      stage: 'keys';
      s: Uint8Array;
      jt: Uint8Array;
      sk: Uint8Array;
      kn: Uint8Array;
      mk: Uint8Array;
      nameNonce: Uint8Array;
      displayName: string;
      deviceModel: string;
    }
  /** The join is built and signed by the driver; waiting for the relay to accept it. */
  | {
      stage: 'posting';
      jt: Uint8Array;
      sk: Uint8Array;
      drJoiner: Uint8Array;
      nameNonce: Uint8Array;
      nameCt: Uint8Array;
      mac: Uint8Array;
    }
  /** Posted; polling until the inviter decides. */
  | {
      stage: 'waiting';
      jt: Uint8Array;
      sk: Uint8Array;
      joinId: Uint8Array;
      drJoiner: Uint8Array;
      joinHash: Uint8Array;
      /** When the overall wait for a valid welcome ends (JOIN_WAIT after the join was posted). */
      joinDeadlineMs: bigint;
    }
  /** Approved; the driver is opening the welcome. `approvedAtMs` starts WELCOME_WAIT. */
  | {
      stage: 'opening';
      jt: Uint8Array;
      sk: Uint8Array;
      joinId: Uint8Array;
      drJoiner: Uint8Array;
      joinHash: Uint8Array;
      joinDeadlineMs: bigint;
      welcome: Uint8Array;
      approvedAtMs: bigint;
    }
  /** The welcome opened and CONFIRM is sent. Holds CK_1 (memory only) until status `final`. */
  | {
      stage: 'confirming';
      jt: Uint8Array;
      joinId: Uint8Array;
      /** CK_1. SECRET. */
      ck: Uint8Array;
      coupleNonce: Uint8Array;
      epoch: number;
      inviterName: string;
      roster: RosterEntry[];
      /** True once `show_confirming` went out, so a CONFIRM retry never shows it twice. */
      confirmingShown: boolean;
    };

/**
 * `persisted` is the Store's record, or null when idle (nothing stored, nothing live). A reloaded
 * `joining` record has no `memory`: that is a restart, and it is start over.
 */
export type JoinerSessionState = {
  persisted: PersistedJoiner | null;
  memory?: JoinerMemory;
};

// ---- events ----

/** The joiner's own display data, sealed into `name_ct` (the inviter shows it at Allow). */
export type JoinerSelf = { name: string; model: string };

/** Fresh secrets for one pairing, drawn by the driver from `Random`. */
export type JoinerEntropy = {
  /** Ed25519 seed, 32 bytes. Goes to `Keys.generateDevice`. */
  signSeed: Uint8Array;
  /** X-Wing seed, 32 bytes. Goes to `Keys.generateDevice`. */
  kemSeed: Uint8Array;
  /** The AEAD nonce of `name_ct`, 24 bytes (public once the join is posted). */
  nameNonce: Uint8Array;
};

export type JoinerEvent =
  /** The in-app scanner read a QR. `qr` is the raw 84 bytes. Only in idle. */
  | { type: 'scanned'; qr: Uint8Array; self: JoinerSelf; entropy: JoinerEntropy }
  /** The answer to `generate_keys`: the public halves `Keys.generateDevice` returned. */
  | { type: 'keys_ready'; signPk: Uint8Array; kemPk: Uint8Array }
  /**
   * `POST joins` answered ok. `sigJoin` is the signature the driver made over the effect's
   * `signInput`; JOIN_HASH needs it.
   */
  | { type: 'join_posted'; joinId: Uint8Array; sigJoin: Uint8Array }
  /** `POST joins` was refused by the relay. */
  | { type: 'join_failed'; error: RelayErrorCode }
  /** The answer to `poll_status`, exactly what `Transport.getJoin` returned. */
  | { type: 'status'; result: RelayResult<{ join: JoinStatus }> }
  /** `openWelcome` succeeded. The reducer re-checks the facts it can. */
  | { type: 'welcome_opened'; opened: OpenedWelcome }
  /** `openWelcome` threw a `WelcomeError` (or the inputs were malformed: use `malformed`). */
  | { type: 'welcome_failed'; code: WelcomeErrorCode }
  /** `POST confirm` was refused by the relay. */
  | { type: 'confirm_failed'; error: RelayErrorCode }
  /**
   * `POST confirm` was accepted by the relay (6.2 step 6). It can come again when a retried POST
   * is accepted; the reducer shows "Paired with" once.
   */
  | { type: 'confirm_posted' }
  /** The `welcome_wait` timer fired. Counts only once WELCOME_WAIT has passed since approval. */
  | { type: 'welcome_wait_expired' }
  /**
   * The `join_wait` timer fired. Counts only once JOIN_WAIT has passed since the join was posted
   * and the welcome has not opened yet (6.2 step 5: "or 2 minutes of waiting").
   */
  | { type: 'join_wait_expired' }
  /** The human cancelled. */
  | { type: 'give_up' }
  /** The process restarted; `state` is the reloaded record, which is the source of truth. */
  | { type: 'restart' };

// ---- effects ----

/** Why the screen says "start over". A closed set; the wording is the screens' job. */
export type StartOverReason =
  | 'bad_qr'
  | 'relay_refused'
  | 'aborted'
  | 'expired'
  | 'welcome_rejected'
  | 'welcome_timeout'
  | 'gave_up'
  | 'restart';

/** What the driver passes to `openWelcome` after adding `kemSk` from `Keys.kemSecret()`. */
export type OpenWelcomeInputs = Omit<OpenWelcomeParams, 'kemSk'>;

/** The timer ids the session uses with the `Timer` port. */
export const JOIN_POLL_TIMER = 'join_poll';
export const WELCOME_WAIT_TIMER = 'welcome_wait';
export const JOIN_WAIT_TIMER = 'join_wait';

export type JoinerEffect =
  /** Commit this joining record (no secrets), or delete the stored record when null. Awaited. */
  | { type: 'persist'; record: JoiningRecord | null }
  /**
   * `Keys.generateDevice({ sign: signSeed, kem: kemSeed })`, then zero both seeds (they are
   * copies), then re-enter with `keys_ready`. `relayId` is the QR's relay (0 is production).
   */
  | { type: 'generate_keys'; signSeed: Uint8Array; kemSeed: Uint8Array; relayId: number }
  /**
   * `sigJoin = Keys.sign(signInput)`, then `Transport.postJoin({ ...request, sigJoin })`, then
   * re-enter with `join_posted { joinId, sigJoin }` or `join_failed`.
   */
  | { type: 'post_join'; request: Omit<PostJoinRequest, 'sigJoin'>; signInput: Uint8Array }
  /** After `pollAfterMs`, `Transport.getJoin(call)` and re-enter with `status`. Timer `join_poll`. */
  | { type: 'poll_status'; call: JoinerCall; pollAfterMs: number }
  | { type: 'set_timer'; id: string; atMs: bigint }
  | { type: 'cancel_timer'; id: string }
  /**
   * `kemSk = Keys.kemSecret()`, `openWelcome({ ...open, kemSk })`, zero `kemSk` and every buffer
   * of the result once it is handed on, then re-enter with `welcome_opened` or `welcome_failed`.
   */
  | { type: 'open_welcome'; open: OpenWelcomeInputs }
  /** `Transport.deleteWelcome(call)`. Best effort. */
  | { type: 'delete_welcome'; call: JoinerCall }
  /** `Transport.postConfirm({ ...call, confirm })`; `confirm_failed` if the relay refuses. */
  | { type: 'post_confirm'; call: JoinerCall; confirm: Uint8Array }
  /**
   * The only effect that stores secrets (CK_1, couple_nonce, roster). Commit `record` and await it
   * before the next effect. `Keys` already holds the device keys durably, so they are not in
   * `record`. `record` is a copy the `wipe` effect does not touch.
   */
  | { type: 'persist_paired'; record: FinalRecord }
  /** Zero these buffers in place. */
  | { type: 'wipe'; buffers: Uint8Array[] }
  /** `Keys.discard()`: the device keys of an abandoned pairing. */
  | { type: 'discard_keys' }
  /**
   * The relay accepted CONFIRM: "Paired with <inviterName>" while the inviter's human is asked
   * to check it (6.2 steps 6 and 7). Nothing is stored for it. Once per join.
   */
  | { type: 'show_confirming'; inviterName: string }
  /** Pairing is stored: "Paired with <inviterName>". Never before `persist_paired` finished. */
  | { type: 'show_paired'; inviterName: string }
  /** "Start over". `welcomeCode` says which welcome check failed, when one did. */
  | { type: 'show_start_over'; reason: StartOverReason; welcomeCode?: WelcomeErrorCode };

export type JoinerStepResult = { state: JoinerSessionState; effects: JoinerEffect[] };

// ---- helpers ----

const WELCOME_WAIT = BigInt(WELCOME_WAIT_MS);
const JOIN_WAIT = BigInt(JOIN_WAIT_MS);
/** The longest a relay hint may slow the poll. */
const POLL_MAX_MS = 30_000;
/** The epoch of every 1a welcome. */
const EPOCH_1A = 1;
const SECRET_FIELDS = ['s', 'kn', 'mk', 'jt', 'sk', 'ck'] as const;

function sized(b: Uint8Array, n: number, name: string): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) {
    throw new Error(`${name} must be ${n} bytes`);
  }
  return b;
}

const nothing = (state: JoinerSessionState): JoinerStepResult => ({ state, effects: [] });

/** Every secret buffer of a memory, by reference, for a `wipe` effect. */
function secretsOf(memory: JoinerMemory | undefined): Uint8Array[] {
  if (!memory) return [];
  const m = memory as Record<string, unknown>;
  const out: Uint8Array[] = [];
  for (const k of SECRET_FIELDS) {
    const v = m[k];
    if (v instanceof Uint8Array) out.push(v);
  }
  return out;
}

/** A live pairing: a joining record and its memory. */
function live(state: JoinerSessionState): { record: JoiningRecord; memory: JoinerMemory } | null {
  if (state.persisted?.phase !== 'joining' || !state.memory) return null;
  return { record: state.persisted, memory: state.memory };
}

function call(record: JoiningRecord, memory: { jt: Uint8Array; joinId: Uint8Array }): JoinerCall {
  return { coupleId: record.coupleId, joinId: memory.joinId, jt: memory.jt };
}

const poll = (c: JoinerCall, pollAfterMs = JOIN_POLL_MS): JoinerEffect => ({
  type: 'poll_status',
  call: c,
  pollAfterMs,
});

/**
 * The abort path: delete the stored record first, so a crash in between restarts into nothing
 * rather than a stale joining record; then wipe, discard the keys, stop the timers, tell the
 * human. With no stored record there is nothing to undo and only the notice goes out.
 */
function startOver(
  state: JoinerSessionState,
  reason: StartOverReason,
  welcomeCode?: WelcomeErrorCode,
): JoinerStepResult {
  const effects: JoinerEffect[] = [];
  if (state.persisted !== null) effects.push({ type: 'persist', record: null });
  const buffers = secretsOf(state.memory);
  if (buffers.length > 0) effects.push({ type: 'wipe', buffers });
  if (state.persisted !== null) effects.push({ type: 'discard_keys' });
  if (state.memory) {
    effects.push(
      { type: 'cancel_timer', id: JOIN_POLL_TIMER },
      { type: 'cancel_timer', id: WELCOME_WAIT_TIMER },
      { type: 'cancel_timer', id: JOIN_WAIT_TIMER },
    );
  }
  effects.push(
    welcomeCode === undefined
      ? { type: 'show_start_over', reason }
      : { type: 'show_start_over', reason, welcomeCode },
  );
  return { state: { persisted: null }, effects };
}

/** How a relay refusal ends the pairing (the ones that are not retried). */
function reasonOf(error: RelayErrorCode): StartOverReason {
  switch (error) {
    case 'pair_aborted':
      return 'aborted';
    case 'expired':
    case 'gone':
    case 'not_found':
      return 'expired';
    default:
      return 'relay_refused';
  }
}

function cloneEntry(e: RosterEntry): RosterEntry {
  return {
    dr: {
      slot: e.dr.slot,
      deviceId: e.dr.deviceId.slice(),
      signPk: e.dr.signPk.slice(),
      kemPk: e.dr.kemPk.slice(),
    },
    status: e.status,
    finalCounter: e.finalCounter,
    authority: e.authority,
  };
}

// ---- scan and keys ----

function onScanned(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'scanned' }>,
  now: bigint,
): JoinerStepResult {
  // A live or finished pairing is not replaced by a second scan.
  if (state.persisted !== null) return nothing(state);
  // Programmer errors first: these are the app's to get right, not the QR's.
  sized(e.entropy.signSeed, 32, 'signSeed');
  sized(e.entropy.kemSeed, 32, 'kemSeed');
  sized(e.entropy.nameNonce, 24, 'nameNonce');
  namePt(e.self.name, e.self.model);

  let qr: ReturnType<typeof decodeQr>;
  try {
    qr = decodeQr(e.qr);
  } catch (err) {
    if (err instanceof DecodeError) return startOver(state, 'bad_qr');
    throw err;
  }
  // The QR has no time and the joiner does not judge its age: the inviter's clock decides.
  const coupleId = qr.coupleId.slice();
  const p = derivePairing(qr.s, coupleId);
  const record: JoiningRecord = {
    role: 'joiner',
    coupleId,
    phase: 'joining',
    pairId: p.pairId,
    inviterFp: qr.inviterFp.slice(),
    joinId: null,
    startedAtMs: now,
  };
  return {
    state: {
      persisted: record,
      memory: {
        stage: 'keys',
        // memory.s owns the one buffer decodeQr returned (a fresh copy), so no second live copy
        // of the pairing secret remains and `wipe` zeroes it.
        s: qr.s,
        jt: p.jt,
        sk: p.sk,
        kn: p.kn,
        mk: p.mk,
        nameNonce: e.entropy.nameNonce.slice(),
        displayName: e.self.name,
        deviceModel: e.self.model,
      },
    },
    effects: [
      // Not a secret: ids and a fingerprint, so a restart can say "start over".
      { type: 'persist', record },
      {
        type: 'generate_keys',
        signSeed: e.entropy.signSeed.slice(),
        kemSeed: e.entropy.kemSeed.slice(),
        relayId: qr.relayId,
      },
    ],
  };
}

function onKeysReady(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'keys_ready' }>,
): JoinerStepResult {
  const l = live(state);
  if (!l || l.memory.stage !== 'keys') return nothing(state);
  const m = l.memory;
  // Throws on a key of the wrong size, a driver bug.
  const dr = makeDeviceRecord({ slot: 1, signPk: e.signPk, kemPk: e.kemPk });
  const drJoiner = encodeDR(dr);
  const fields: JoinFields = {
    coupleId: l.record.coupleId,
    pairId: l.record.pairId,
    drJoiner,
    nameNonce: m.nameNonce,
    nameCt: sealName({
      kn: m.kn,
      nameNonce: m.nameNonce,
      coupleId: l.record.coupleId,
      deviceId: deviceIdOf(dr.signPk),
      displayName: m.displayName,
      deviceModel: m.deviceModel,
    }),
  };
  const mac = joinMac(m.mk, fields);
  const nameCt = fields.nameCt;
  return {
    state: {
      persisted: l.record,
      memory: {
        stage: 'posting',
        jt: m.jt,
        sk: m.sk,
        drJoiner,
        nameNonce: m.nameNonce,
        nameCt,
        mac,
      },
    },
    effects: [
      // s, kn and mk have done their work: the join is built.
      { type: 'wipe', buffers: [m.s, m.kn, m.mk] },
      {
        type: 'post_join',
        request: {
          coupleId: l.record.coupleId,
          jt: m.jt,
          drJoiner,
          nameNonce: m.nameNonce,
          nameCt,
          mac,
        },
        signInput: sigJoinInput(fields),
      },
    ],
  };
}

function onJoinPosted(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'join_posted' }>,
  now: bigint,
): JoinerStepResult {
  const l = live(state);
  if (!l || l.memory.stage !== 'posting') return nothing(state);
  const m = l.memory;
  const joinId = sized(e.joinId, 16, 'joinId').slice();
  const fields: Required<JoinFields> = {
    coupleId: l.record.coupleId,
    pairId: l.record.pairId,
    drJoiner: m.drJoiner,
    nameNonce: m.nameNonce,
    nameCt: m.nameCt,
    mac: m.mac,
    sigJoin: sized(e.sigJoin, 64, 'sigJoin').slice(),
  };
  const record: JoiningRecord = { ...l.record, joinId };
  const joinDeadlineMs = now + JOIN_WAIT;
  const memory: JoinerMemory = {
    stage: 'waiting',
    jt: m.jt,
    sk: m.sk,
    joinId,
    drJoiner: m.drJoiner,
    joinHash: joinHash(fields),
    joinDeadlineMs,
  };
  return {
    state: { persisted: record, memory },
    effects: [
      { type: 'persist', record },
      // The overall bound on waiting for a valid welcome, whether or not approval comes.
      { type: 'set_timer', id: JOIN_WAIT_TIMER, atMs: joinDeadlineMs },
      poll(call(record, memory)),
    ],
  };
}

// ---- polling and the welcome ----

function onApproved(
  state: JoinerSessionState,
  record: JoiningRecord,
  m: Extract<JoinerMemory, { stage: 'waiting' }>,
  status: Extract<JoinStatus, { status: 'approved' }>,
  now: bigint,
): JoinerStepResult {
  const shapeOk =
    status.inviterId instanceof Uint8Array &&
    status.inviterId.length === 16 &&
    status.welcome instanceof Uint8Array &&
    status.welcome.length >= HYBRID_MIN_LEN &&
    status.welcomeSig instanceof Uint8Array &&
    status.welcomeSig.length === 64;
  if (!shapeOk) return startOver(state, 'welcome_rejected');
  const welcome = status.welcome.slice();
  return {
    state: {
      persisted: record,
      memory: {
        stage: 'opening',
        jt: m.jt,
        sk: m.sk,
        joinId: m.joinId,
        drJoiner: m.drJoiner,
        joinHash: m.joinHash,
        joinDeadlineMs: m.joinDeadlineMs,
        welcome,
        approvedAtMs: now,
      },
    },
    effects: [
      // The next poll is armed again once the welcome is open.
      { type: 'cancel_timer', id: JOIN_POLL_TIMER },
      { type: 'set_timer', id: WELCOME_WAIT_TIMER, atMs: now + WELCOME_WAIT },
      {
        type: 'open_welcome',
        open: {
          sk: m.sk,
          welcome,
          welcomeSig: status.welcomeSig.slice(),
          coupleId: record.coupleId,
          pairId: record.pairId,
          inviterId: status.inviterId.slice(),
          inviterFp: record.inviterFp,
          drJoiner: m.drJoiner,
          joinHash: m.joinHash,
        },
      },
    ],
  };
}

function onFinal(
  state: JoinerSessionState,
  record: JoiningRecord,
  m: Extract<JoinerMemory, { stage: 'confirming' }>,
): JoinerStepResult {
  const finalRecord: FinalRecord = {
    role: 'joiner',
    coupleId: record.coupleId,
    phase: 'final',
    coupleNonce: m.coupleNonce.slice(),
    epoch: m.epoch,
    coupleKeyCk1: m.ck.slice(),
    roster: m.roster.map(cloneEntry),
  };
  return {
    state: { persisted: finalRecord },
    effects: [
      // The one write that holds secrets, and it finishes before the human is told.
      { type: 'persist_paired', record: finalRecord },
      { type: 'wipe', buffers: secretsOf(m) },
      { type: 'cancel_timer', id: JOIN_POLL_TIMER },
      { type: 'show_paired', inviterName: m.inviterName },
    ],
  };
}

function onStatus(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'status' }>,
  now: bigint,
): JoinerStepResult {
  const l = live(state);
  if (!l) return nothing(state);
  const { record, memory } = l;
  if (memory.stage !== 'waiting' && memory.stage !== 'opening' && memory.stage !== 'confirming') {
    return nothing(state);
  }
  // The poll chain runs in `waiting` and `confirming`; `opening` restarts it after the open.
  const again = (afterMs: number): JoinerStepResult =>
    memory.stage === 'opening'
      ? nothing(state)
      : { state, effects: [poll(call(record, memory), afterMs)] };

  const r = e.result;
  if (!r.ok) {
    if (r.error === 'rate_limited') {
      const hint = Number.isFinite(r.retryAfterMs) ? (r.retryAfterMs as number) : 0;
      return again(Math.min(Math.max(hint, JOIN_POLL_MS), POLL_MAX_MS));
    }
    // The join was posted, so the space vanishing under a poll means the inviter ended the
    // pairing (No, Cancel, its own window). The relay answers the same `gone` or `not_found` for
    // a space that timed out, but a join that timed out says `expired`, so this is not that.
    return startOver(
      state,
      r.error === 'gone' || r.error === 'not_found' ? 'aborted' : reasonOf(r.error),
    );
  }
  const join = r.join;
  switch (join.status) {
    case 'pending':
      return again(JOIN_POLL_MS);
    case 'aborted':
      return startOver(state, 'aborted');
    case 'expired':
      return startOver(state, 'expired');
    case 'final':
      // Only the inviter's finalize after our CONFIRM makes a join final. Anything else is a
      // relay that is wrong or lying; a joiner with no CK_1 must not call itself paired.
      return memory.stage === 'confirming'
        ? onFinal(state, record, memory)
        : startOver(state, 'relay_refused');
    case 'approved':
      return memory.stage === 'waiting'
        ? onApproved(state, record, memory, join, now)
        : again(JOIN_POLL_MS);
    case 'approved_gone':
      // After our own deletion (`confirming`, CK_1 held) this is expected and the poll goes on.
      // Earlier, no welcome was ever opened here and none can come: nobody else deletes it.
      return memory.stage === 'confirming'
        ? again(JOIN_POLL_MS)
        : startOver(state, 'welcome_rejected');
  }
}

/** The facts of an opened welcome the reducer can recheck without any key. */
function openedIsSound(o: OpenedWelcome, record: JoiningRecord): boolean {
  try {
    return (
      o.epoch === EPOCH_1A &&
      o.ck instanceof Uint8Array &&
      o.ck.length === 32 &&
      o.coupleNonce instanceof Uint8Array &&
      o.coupleNonce.length === 32 &&
      typeof o.inviterName === 'string' &&
      equalBytes(coupleIdOf(o.coupleNonce), record.coupleId) &&
      o.roster.length === 1 &&
      o.roster[0]!.dr.slot === 0 &&
      equalBytes(fpOf(encodeDR(o.roster[0]!.dr)), record.inviterFp) &&
      equalBytes(fpOf(encodeDR(o.inviter.dr)), record.inviterFp)
    );
  } catch {
    return false;
  }
}

function onWelcomeOpened(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'welcome_opened' }>,
): JoinerStepResult {
  const l = live(state);
  if (!l || l.memory.stage !== 'opening') return nothing(state);
  const { record } = l;
  const m = l.memory;
  if (!openedIsSound(e.opened, record)) return startOver(state, 'welcome_rejected');

  const ck = e.opened.ck.slice();
  const key = confirmKey(ck, record.coupleId);
  const confirm = confirmMac({
    confirmKey: key,
    coupleId: record.coupleId,
    pairId: record.pairId,
    joinHash: m.joinHash,
    welcomeBlob: m.welcome,
  });
  key.fill(0);

  const memory: JoinerMemory = {
    stage: 'confirming',
    jt: m.jt,
    joinId: m.joinId,
    ck,
    coupleNonce: e.opened.coupleNonce.slice(),
    epoch: e.opened.epoch,
    inviterName: e.opened.inviterName,
    roster: e.opened.roster.map(cloneEntry),
    confirmingShown: false,
  };
  const c = call(record, memory);
  return {
    // The stored record does not change: CK_1 is memory only until `final`.
    state: { persisted: record, memory },
    effects: [
      { type: 'cancel_timer', id: WELCOME_WAIT_TIMER },
      { type: 'cancel_timer', id: JOIN_WAIT_TIMER },
      // `sk` opened the welcome and is not needed again.
      { type: 'wipe', buffers: [m.sk] },
      { type: 'delete_welcome', call: c },
      { type: 'post_confirm', call: c, confirm },
      poll(c),
    ],
  };
}

// ---- failures, the timer, the human ----

function onJoinFailed(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'join_failed' }>,
): JoinerStepResult {
  const l = live(state);
  if (!l || l.memory.stage !== 'posting') return nothing(state);
  return startOver(state, reasonOf(e.error));
}

function onConfirmFailed(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'confirm_failed' }>,
): JoinerStepResult {
  const l = live(state);
  if (!l || l.memory.stage !== 'confirming') return nothing(state);
  return startOver(state, reasonOf(e.error));
}

function onConfirmPosted(state: JoinerSessionState): JoinerStepResult {
  const l = live(state);
  // Only a verified welcome puts a pairing in `confirming`, and only the first answer shows it.
  if (!l || l.memory.stage !== 'confirming' || l.memory.confirmingShown) return nothing(state);
  return {
    state: { persisted: l.record, memory: { ...l.memory, confirmingShown: true } },
    effects: [{ type: 'show_confirming', inviterName: l.memory.inviterName }],
  };
}

function onWelcomeFailed(
  state: JoinerSessionState,
  e: Extract<JoinerEvent, { type: 'welcome_failed' }>,
): JoinerStepResult {
  const l = live(state);
  if (!l || l.memory.stage !== 'opening') return nothing(state);
  return startOver(state, 'welcome_rejected', e.code);
}

function onWelcomeWaitExpired(state: JoinerSessionState, now: bigint): JoinerStepResult {
  const l = live(state);
  // Only a welcome still being waited for can time out, and only once its deadline came.
  if (!l || l.memory.stage !== 'opening') return nothing(state);
  if (now < l.memory.approvedAtMs + WELCOME_WAIT) return nothing(state);
  return startOver(state, 'welcome_timeout');
}

function onJoinWaitExpired(state: JoinerSessionState, now: bigint): JoinerStepResult {
  const l = live(state);
  // Only while no welcome has opened: in `confirming` the wait is over and `final` ends it.
  if (!l || (l.memory.stage !== 'waiting' && l.memory.stage !== 'opening')) return nothing(state);
  if (now < l.memory.joinDeadlineMs) return nothing(state);
  return startOver(state, 'welcome_timeout');
}

function onGiveUp(state: JoinerSessionState): JoinerStepResult {
  // Nothing live, or already paired (leaving a finished pairing is a different flow, 5.3).
  if (state.persisted === null || state.persisted.phase === 'final') return nothing(state);
  return startOver(state, 'gave_up');
}

function onRestart(state: JoinerSessionState): JoinerStepResult {
  // The secrets were memory only, so a stored joining record cannot be resumed.
  if (state.persisted?.phase !== 'joining') return nothing(state);
  return startOver(state, 'restart');
}

/**
 * One transition. Pure: the same inputs give the same outputs, and `state` and `event` are not
 * changed. The driver runs `effects` in order, awaiting each.
 */
export function step(state: JoinerSessionState, event: JoinerEvent, now: bigint): JoinerStepResult {
  switch (event.type) {
    case 'scanned':
      return onScanned(state, event, now);
    case 'keys_ready':
      return onKeysReady(state, event);
    case 'join_posted':
      return onJoinPosted(state, event, now);
    case 'join_failed':
      return onJoinFailed(state, event);
    case 'status':
      return onStatus(state, event, now);
    case 'welcome_opened':
      return onWelcomeOpened(state, event);
    case 'welcome_failed':
      return onWelcomeFailed(state, event);
    case 'confirm_failed':
      return onConfirmFailed(state, event);
    case 'confirm_posted':
      return onConfirmPosted(state);
    case 'welcome_wait_expired':
      return onWelcomeWaitExpired(state, now);
    case 'join_wait_expired':
      return onJoinWaitExpired(state, now);
    case 'give_up':
      return onGiveUp(state);
    case 'restart':
      return onRestart(state);
  }
}
