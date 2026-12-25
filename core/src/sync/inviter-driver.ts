// The inviter's driver (qr-pairing design, "Driver and ports"): runs the pure `inviterStep`
// reducer against the ports. It owns a serial queue. Every event (a human tap, a relay frame, a
// timer, the answer to an effect) goes through it one at a time: `step`, then the returned
// effects strictly in order, each awaited, with the answers fed back as events.
//
// What the driver guarantees, and the tests prove:
//   - a `persist` effect awaits `Store.commit` before the next effect runs, so a rejected commit
//     stops the batch and nothing after it happens (no `prompt_allow` for a lock that is not
//     stored);
//   - `finalize_result` is built only in answer to a `finalize` effect: it is not accepted from
//     `dispatch` and no relay frame maps to it, so nothing can fake the answer that makes the
//     reducer enqueue the pre-pairing ops under CK_1;
//   - every secret buffer is zero-filled in place: on the `wipe` effect, after use for the
//     buffers a transient effect carries, and for state a failed batch abandons;
//   - nothing is logged, and no error text or secret reaches the UI: notices are codes from a
//     closed set.
//
// The ports this file touches are the interfaces in `ports.ts`; there is no clock, randomness or
// I/O of its own.

import { ed25519 } from '@noble/curves/ed25519.js';
import { cloneData } from './bytes';
import { coupleIdOf } from './kdf';
import { decodeDR } from './layouts';
import { step as inviterStep } from './inviter-session';
import type {
  InviterEffect,
  InviterEvent,
  InviterNoticeCode,
  InviterSelf,
  InviterSessionState,
} from './inviter-session';
import type { InviterPhase } from './inviter';
import {
  confirmKey,
  derivePairing,
  openName,
  sealWelcomeUnsigned,
  verifyConfirmFromHash,
  verifyJoin,
} from './pairing';
import type {
  Clock,
  JoinRequestFields,
  Keys,
  Outbox,
  PersistedPairing,
  Random,
  RelayMessage,
  Store,
  Timer,
  Transport,
} from './ports';

// ---- the UI sink ----

/** What the driver adds to the reducer's notices. A code only: wording is the screens' job. */
export type InviterDriverNoticeCode =
  /** A call to the relay did not get through. The state is as it was; the human can try again. */
  | 'connection_problem'
  /** The relay refused a call that does not end the pairing by itself. */
  | 'relay_refused'
  /** An effect or a store write failed. The persisted state is as it was. */
  | 'internal_error'
  /**
   * The relay limits how many spaces one address creates an hour and refused the new one. Comes
   * with the wait the relay sent, when it sent one.
   */
  | 'rate_limited'
  /**
   * The human tapped Yes and the relay has not answered the finalize for a while. The driver keeps
   * trying; only a relay verdict, Cancel or `stop` ends it. Raised once per finalize.
   */
  | 'still_trying';

export type InviterUiNotice = InviterNoticeCode | InviterDriverNoticeCode;

/**
 * Where the driver shows things. Plain callbacks, no return value is read, and an exception
 * thrown by one is swallowed so a screen bug cannot break the pairing. Each is called inside the
 * driver's queue, after the state it reports is stored.
 */
export type InviterUi = {
  /**
   * Show the QR. `qr` holds the pairing secret `s`: the driver zero-fills it as soon as this
   * returns, so a UI that needs it later (a canvas, a bitmap) must copy what it needs first.
   */
  showQr(qr: Uint8Array, expiresAtMs: bigint): void;
  /** Ask the human whether to Allow this joiner. Answer with `allow()` or `deny()`. */
  promptAllow(joinerName: string, joinerModel: string): void;
  /** Ask whether the other phone shows "Paired with <me>". Answer with `yes()` or `no()`. */
  promptYesNo(joinerName: string, joinerModel: string): void;
  /**
   * `detail.retryAfterMs` comes with `rate_limited`: how long the relay says to wait, when it said.
   */
  notice(code: InviterUiNotice, detail?: { retryAfterMs?: number }): void;
  /** Pairing is final and A's pre-pairing ops are queued. */
  paired(joinerName: string, joinerModel: string): void;
};

export type InviterPorts = {
  transport: Transport;
  keys: Keys;
  clock: Clock;
  timer: Timer;
  random: Random;
  store: Store;
  outbox: Outbox;
};

export type InviterDriverConfig = { self: InviterSelf };

/** The timer ids the driver arms. */
export const QR_TIMER = 'qr';
export const YESNO_TIMER = 'yesno';
/** The pause between two tries of an unanswered `finalize`. */
export const FINALIZE_TIMER = 'finalize_retry';
/** The first pause and the longest pause between two tries of an unanswered `finalize`. */
export const FINALIZE_RETRY_MIN_MS = 2000;
export const FINALIZE_RETRY_MAX_MS = 15000;
/** How long a `finalize` stays unanswered before the human is told the driver is still trying. */
export const FINALIZE_SLOW_MS = 30000;

/** Events that only an effect's answer may carry. `dispatch` ignores them. */
type AnswerEventType =
  | 'join_verified'
  | 'confirm_verified'
  | 'welcome_sealed'
  | 'finalize_result'
  | 'prepairing_enqueued';

/** What `dispatch` accepts: every event except the answers to effects. */
export type InviterDriverEvent = Exclude<InviterEvent, { type: AnswerEventType }>;

const ANSWER_EVENTS: ReadonlySet<string> = new Set<AnswerEventType>([
  'join_verified',
  'confirm_verified',
  'welcome_sealed',
  'finalize_result',
  'prepairing_enqueued',
]);

export interface InviterDriver {
  /**
   * Starts a pairing: creates the space and shows the QR. A stored pairing that is not final (an
   * invite left by a driver that was stopped) is cancelled first, so the person always gets a
   * fresh code in a new space instead of nothing.
   */
  start(): Promise<void>;
  /** The human tapped Allow at the prompt. */
  allow(): Promise<void>;
  /** The human tapped Deny at the prompt: abort and show a new QR in a new space. */
  deny(): Promise<void>;
  /**
   * The human closed the invite. A pairing that is not final ends: the record goes back to idle,
   * the space is deleted at the relay (best effort) and no timer stays armed. Nothing is left
   * for a later restart to resume. Idle and final records are untouched.
   */
  cancel(): Promise<void>;
  /** The human tapped Yes: the other phone shows "Paired with me". */
  yes(): Promise<void>;
  /** The human tapped No: abort and show a new QR in a new space. */
  no(): Promise<void>;
  /** Loads the stored record and resumes from it (or abandons it, per the restart rule). */
  restart(): Promise<void>;
  /**
   * Feeds one event through the reducer. Answers to effects (`join_verified`, `confirm_verified`,
   * `welcome_sealed`, `finalize_result`, `prepairing_enqueued`) are ignored here: only the driver
   * itself produces them. The driver zero-fills the entropy buffers an event carries once the
   * reducer has copied them, so pass buffers you do not need again.
   */
  dispatch(event: InviterDriverEvent): Promise<void>;
  /** The phase of the session as the driver holds it. */
  phase(): InviterPhase;
  /** Stops timers and the frame stream, finishes the queue and zero-fills the secrets in memory. */
  stop(): Promise<void>;
}

// ---- helpers ----

/**
 * A failure of one effect, already classified for the UI. Its message is the notice code and
 * never carries a secret. `space` marks a failed `create_space`, which leaves a stored invite for
 * a space that does not exist.
 */
class EffectFailure extends Error {
  constructor(
    readonly notice: InviterDriverNoticeCode,
    readonly space = false,
    readonly retryAfterMs?: number,
  ) {
    super(notice);
    this.name = 'EffectFailure';
  }
}

/** True for a Uint8Array of exactly `n` bytes. */
const isBytes = (b: unknown, n?: number): b is Uint8Array =>
  b instanceof Uint8Array && (n === undefined || b.length === n);

function secretsOf(state: InviterSessionState): Uint8Array[] {
  const out: Uint8Array[] = [];
  if ('secretS' in state && state.secretS instanceof Uint8Array) out.push(state.secretS);
  if ('coupleKeyCk' in state && state.coupleKeyCk instanceof Uint8Array)
    out.push(state.coupleKeyCk);
  return out;
}

function zero(buffers: Iterable<Uint8Array>): void {
  for (const b of buffers) b.fill(0);
}

/** Fresh entropy the reducer has copied in is no longer needed: zero what the event carried. */
function zeroEvent(e: InviterEvent): void {
  if ('entropy' in e) zero(Object.values(e.entropy));
  if (e.type === 'allow_tapped') zero([e.ck, e.msgRand, e.nonce]);
}

/** The relay's join frame fields, and nothing else of the frame. */
function joinOf(m: RelayMessage & { t: 'join_request' | 'join_extra' }): JoinRequestFields | null {
  const ok =
    isBytes(m.joinId) &&
    isBytes(m.drJoiner) &&
    isBytes(m.nameNonce) &&
    isBytes(m.nameCt) &&
    isBytes(m.mac) &&
    isBytes(m.sigJoin);
  if (!ok) return null;
  return {
    joinId: m.joinId,
    drJoiner: m.drJoiner,
    nameNonce: m.nameNonce,
    nameCt: m.nameCt,
    mac: m.mac,
    sigJoin: m.sigJoin,
  };
}

type Source = 'human' | 'frame' | 'timer' | 'answer';

/** One `finalize` that has not been answered. */
type FinalizeRun = {
  readonly coupleId: Uint8Array;
  readonly joinId: Uint8Array;
  /** Ends the current pause early, or null when none is running. */
  wake: (() => void) | null;
  /** Set by Cancel: the relay said the join is final (`landed`) or it did not (`cancelled`). */
  cancel: 'landed' | 'cancelled' | null;
};

const FINALIZED: InviterEvent = { type: 'finalize_result', ok: true };

// ---- the driver ----

export function createInviterDriver(
  ports: InviterPorts,
  ui: InviterUi,
  config: InviterDriverConfig,
): InviterDriver {
  const { transport, keys, clock, timer, random, store, outbox } = ports;
  const { self } = config;
  if (self.dr.slot !== 0) throw new Error('the inviter DR must be slot 0');

  // `current` is the state the reducer last returned. `persisted` is the last record this driver
  // committed or loaded: after a failed batch the session goes back to it.
  let current: InviterSessionState = idleRecord(new Uint8Array(32));
  let persisted: InviterSessionState = current;
  let loaded = false;
  let stopped = false;
  let tail: Promise<void> = Promise.resolve();
  let subscription: { gen: number; iterator: AsyncIterator<RelayMessage> } | null = null;
  let subGen = 0;
  /** The `finalize` that has not been answered yet, or null. Only one runs at a time. */
  let finalizing: FinalizeRun | null = null;

  function idleRecord(coupleNonce: Uint8Array): InviterSessionState {
    return { role: 'inviter', phase: 'idle', coupleNonce };
  }

  const callUi = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // A screen bug must not break the pairing; nothing here may echo a secret anyway.
    }
  };

  const notice = (code: InviterUiNotice, detail?: { retryAfterMs?: number }): void =>
    callUi(() => (detail === undefined ? ui.notice(code) : ui.notice(code, detail)));

  /** Runs `fn` after everything queued before it. Never rejects. */
  function enqueue(fn: () => Promise<void>): Promise<void> {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run.catch(() => undefined);
  }

  // ---- timers ----

  /** Arms the deadline timers from a state; the reducer ignores a timer that fires early. */
  function armTimers(state: InviterSessionState): void {
    if (stopped) return;
    if (state.phase === 'invite') timer.set(QR_TIMER, state.qrExpiresAtMs);
    else timer.cancel(QR_TIMER);
    if (state.phase === 'allowed') timer.set(YESNO_TIMER, state.yesNoDeadlineMs);
    else timer.cancel(YESNO_TIMER);
  }

  timer.onFire((id) => {
    if (stopped) return;
    if (id === QR_TIMER) {
      void enqueue(() =>
        process({ type: 'qr_expired', entropy: { s: random.bytes(32) }, self }, 'timer'),
      );
    } else if (id === FINALIZE_TIMER) {
      finalizing?.wake?.();
    } else if (id === YESNO_TIMER) {
      void enqueue(() =>
        process(
          {
            type: 'yesno_expired',
            entropy: { s: random.bytes(32), coupleNonce: random.bytes(32) },
            self,
          },
          'timer',
        ),
      );
    }
  });

  // ---- the relay's frames ----

  function closeSubscription(): void {
    const sub = subscription;
    subscription = null;
    if (sub) void Promise.resolve(sub.iterator.return?.()).catch(() => undefined);
  }

  /**
   * (Re)opens the inviter's message stream for the space `coupleId`. Tied to the space: it is
   * opened when a space is created and on restart (with the persisted record's couple id), so a
   * start-over in a new space gets a stream of its own.
   */
  function subscribe(coupleId: Uint8Array): void {
    closeSubscription();
    if (stopped) return;
    const gen = ++subGen;
    let iterator: AsyncIterator<RelayMessage>;
    try {
      iterator = transport.messages(coupleId)[Symbol.asyncIterator]();
    } catch {
      // The space exists either way; without a stream the human sees the problem and can restart.
      notice('connection_problem');
      return;
    }
    subscription = { gen, iterator };
    void (async () => {
      try {
        for (;;) {
          const r = await iterator.next();
          if (r.done || stopped || gen !== subGen) break;
          await onFrame(r.value);
        }
      } catch {
        if (gen === subGen && !stopped) notice('connection_problem');
      }
    })();
  }

  /** Every frame may be a redelivery; the reducer decides. Anything malformed is dropped. */
  function onFrame(m: RelayMessage): Promise<void> {
    const frame: unknown = m;
    if (typeof frame !== 'object' || frame === null) return Promise.resolve();
    let event: InviterEvent | null = null;
    switch (m.t) {
      case 'join_request':
      case 'join_extra': {
        const join = joinOf(m);
        if (join) event = { type: m.t, join };
        break;
      }
      case 'join_confirm':
        if (isBytes(m.joinId) && isBytes(m.confirm)) {
          event = { type: 'join_confirm', joinId: m.joinId, confirm: m.confirm };
        }
        break;
      default:
        // `space_deleted` and anything else: the driver deletes spaces itself, and no frame may
        // stand in for an answer to an effect.
        break;
    }
    if (event === null) return Promise.resolve();
    const ev = event;
    return enqueue(() => process(ev, 'frame'));
  }

  // ---- processing ----

  /** Puts the session back to the last stored record and zeroes the state it abandons. */
  function revert(): void {
    const abandoned = secretsOf(current).filter((b) => !secretsOf(persisted).includes(b));
    zero(abandoned);
    current = persisted;
    armTimers(current);
  }

  /** `create_space` failed after the invite record was stored: store idle so `start` works again. */
  async function abandonInvite(): Promise<void> {
    const dead = persisted;
    const idle = idleRecord(dead.coupleNonce.slice());
    try {
      await store.commit({ pairing: cloneData(idle) });
    } catch {
      return;
    }
    zero(secretsOf(dead));
    persisted = idle;
    current = idle;
    armTimers(idle);
    closeSubscription();
  }

  async function process(event: InviterEvent, source: Source): Promise<void> {
    if (stopped) {
      zeroEvent(event);
      return;
    }
    let result: ReturnType<typeof inviterStep>;
    try {
      result = inviterStep(current, event, clock.now());
    } catch {
      // The reducer refused the event (malformed input). A frame is garbage and is dropped
      // quietly; anything else is ours to report.
      if (source !== 'frame') notice('internal_error');
      return;
    } finally {
      zeroEvent(event);
    }

    current = result.state;
    const answers: InviterEvent[] = [];
    try {
      for (const effect of result.effects) {
        // A stopped driver finishes only the wipes, which leave nothing behind.
        if (stopped && effect.type !== 'wipe') continue;
        await execute(effect, answers);
      }
    } catch (e) {
      const failure = e instanceof EffectFailure ? e : new EffectFailure('internal_error');
      revert();
      if (failure.space) await abandonInvite();
      notice(
        failure.notice,
        failure.retryAfterMs === undefined ? undefined : { retryAfterMs: failure.retryAfterMs },
      );
      return;
    }

    armTimers(current);
    if (current.phase === 'idle' || current.phase === 'final') closeSubscription();
    for (const answer of answers) await process(answer, 'answer');
  }

  async function net<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch {
      throw new EffectFailure('connection_problem');
    }
  }

  async function execute(effect: InviterEffect, answers: InviterEvent[]): Promise<void> {
    switch (effect.type) {
      case 'persist': {
        // The Store gets its own copy: the driver zero-fills the buffers of `effect.state` later.
        await store.commit({ pairing: cloneData(effect.state) });
        persisted = effect.state;
        armTimers(effect.state);
        return;
      }

      case 'create_space': {
        let r;
        try {
          r = await transport.createSpace(effect.request);
        } catch {
          throw new EffectFailure('connection_problem', true);
        }
        // `exists` for this couple_id means a repeat of a call that already went through.
        if (!r.ok && r.error === 'rate_limited') {
          throw new EffectFailure('rate_limited', true, r.retryAfterMs);
        }
        if (!r.ok && r.error !== 'exists') throw new EffectFailure('relay_refused', true);
        subscribe(effect.request.coupleId);
        return;
      }

      case 'put_invite': {
        const r = await net(() => transport.putInvite(effect.request));
        if (!r.ok) throw new EffectFailure('relay_refused');
        return;
      }

      case 'show_qr': {
        try {
          callUi(() => ui.showQr(effect.qr, effect.expiresAtMs));
        } finally {
          effect.qr.fill(0);
        }
        return;
      }

      case 'verify_join': {
        answers.push(verifyJoinEffect(effect));
        return;
      }

      case 'prompt_allow':
        callUi(() => ui.promptAllow(effect.joinerName, effect.joinerModel));
        return;

      case 'seal_welcome': {
        // Only the secrets: `drJoiner` is the stored join's own buffer and stays intact.
        const { sk, ck, msgRand, nonce } = effect.seal;
        try {
          const { welcome, sigInput } = sealWelcomeUnsigned(effect.seal);
          const welcomeSig = await keys.sign(sigInput);
          // The device key must be the one in our DR, or the joiner would refuse the welcome.
          if (!ed25519.verify(welcomeSig, sigInput, self.dr.signPk, { zip215: false })) {
            throw new Error('welcome signature does not verify');
          }
          answers.push({ type: 'welcome_sealed', joinId: effect.joinId, welcome, welcomeSig });
        } finally {
          zero([sk, ck, msgRand, nonce]);
        }
        return;
      }

      case 'put_decision': {
        const request = {
          coupleId: coupleIdOf(current.coupleNonce),
          joinId: effect.joinId,
        };
        const r = await net(() =>
          effect.approve
            ? transport.putDecision({
                ...request,
                approve: true,
                welcome: effect.welcome,
                welcomeSig: effect.welcomeSig,
              })
            : transport.putDecision({ ...request, approve: false }),
        );
        if (!r.ok) throw new EffectFailure('relay_refused');
        return;
      }

      case 'verify_confirm': {
        answers.push(verifyConfirmEffect(effect));
        return;
      }

      case 'prompt_yesno':
        callUi(() => ui.promptYesNo(effect.joinerName, effect.joinerModel));
        return;

      case 'finalize': {
        // A transport fault is not an answer. The relay may still run the request later, and it
        // treats a repeat of an accepted finalize as ok, so the driver asks again until the relay
        // gives a verdict. Giving up at the Yes deadline would discard a space whose finalize the
        // relay then accepts: the joiner would be paired with a space the inviter deleted.
        const answer = await finalizeUntilVerdict(effect);
        if (answer !== null) answers.push(answer);
        return;
      }

      case 'enqueue_prepairing': {
        try {
          await outbox.enqueuePrePairing({
            coupleId: coupleIdOf(current.coupleNonce),
            coupleKey: effect.coupleKey.slice(),
            deviceAddFor: effect.deviceAddFor,
          });
        } finally {
          effect.coupleKey.fill(0);
        }
        answers.push({ type: 'prepairing_enqueued' });
        return;
      }

      case 'report_final':
        callUi(() => ui.paired(effect.joinerName, effect.joinerModel));
        return;

      case 'notice':
        notice(effect.code);
        return;

      case 'wipe':
        zero(effect.buffers);
        return;

      case 'abort_pairing': {
        // Best effort: the new record is stored already and a restart does not retry these. A
        // transport fault here leaves a pending join or a space for the relay's own expiry.
        if (effect.joinId) {
          try {
            await transport.abort({ coupleId: effect.coupleId, joinId: effect.joinId });
          } catch {
            // Best effort.
          }
        }
        if (effect.discardSpace) {
          try {
            await transport.deleteSpace({
              coupleId: effect.coupleId,
              deletedAtMs: clock.now(),
            });
          } catch {
            // Best effort.
          }
        }
        return;
      }
    }
  }

  // ---- an unanswered finalize ----

  /** Waits `ms`, or until Cancel or `stop` wakes the run. */
  function pause(run: FinalizeRun, ms: number): Promise<void> {
    return new Promise((resolve) => {
      run.wake = () => {
        run.wake = null;
        timer.cancel(FINALIZE_TIMER);
        resolve();
      };
      timer.set(FINALIZE_TIMER, clock.now() + BigInt(ms));
    });
  }

  /**
   * `POST finalize` until the relay answers. A relay verdict ends it (ok, or a refusal that takes
   * the No path). `rate_limited` and a transport fault do not: they wait and ask again. Cancel
   * while this runs sends the abort itself (`cancelWhileFinalizing`): the relay's answer to it
   * says whether the finalize had landed. Returns null when the driver stopped.
   */
  async function finalizeUntilVerdict(
    effect: Extract<InviterEffect, { type: 'finalize' }>,
  ): Promise<InviterEvent | null> {
    const run: FinalizeRun = {
      coupleId: effect.coupleId,
      joinId: effect.joinId,
      wake: null,
      cancel: null,
    };
    finalizing = run;
    const startedMs = clock.now();
    let slowShown = false;
    let delayMs = FINALIZE_RETRY_MIN_MS;
    try {
      for (;;) {
        if (stopped) return null;
        if (run.cancel !== null) return run.cancel === 'landed' ? FINALIZED : { type: 'cancel' };
        let r: Awaited<ReturnType<typeof transport.finalize>> | null = null;
        try {
          r = await transport.finalize({ coupleId: effect.coupleId, joinId: effect.joinId });
        } catch {
          r = null;
        }
        if (stopped) return null;
        // An ok answer is the relay's own word that the join is final, so it outranks a Cancel whose
        // abort got no answer; otherwise that Cancel would delete a space the joiner already paired in.
        if (r !== null && r.ok) return FINALIZED;
        if (run.cancel !== null) return run.cancel === 'landed' ? FINALIZED : { type: 'cancel' };
        if (r !== null && r.error !== 'rate_limited') {
          return {
            type: 'finalize_result',
            ok: false,
            error: r.error,
            entropy: { s: random.bytes(32), coupleNonce: random.bytes(32) },
            self,
          };
        }
        if (!slowShown && clock.now() - startedMs >= BigInt(FINALIZE_SLOW_MS)) {
          slowShown = true;
          notice('still_trying');
        }
        await pause(run, delayMs);
        delayMs = Math.min(delayMs * 2, FINALIZE_RETRY_MAX_MS);
      }
    } finally {
      finalizing = null;
      timer.cancel(FINALIZE_TIMER);
    }
  }

  /**
   * Cancel while a finalize is unanswered. It cannot wait behind that finalize in the queue, and
   * it must not guess: the abort is the question to the relay. `used` means the join is already
   * final, so the pairing happened and ends as paired on both phones. An abort that was accepted,
   * or one the relay never answered, ends as cancelled.
   */
  async function cancelWhileFinalizing(run: FinalizeRun): Promise<void> {
    let landed = false;
    try {
      const r = await transport.abort({ coupleId: run.coupleId, joinId: run.joinId });
      landed = !r.ok && r.error === 'used';
    } catch {
      // The relay did not answer: end as cancelled, the same best effort as an abort at any time.
    }
    run.cancel = landed ? 'landed' : 'cancelled';
    run.wake?.();
    // The queue holds the finalize turn: it is done when the pairing or the cancel has finished.
    await enqueue(async () => undefined);
  }

  // ---- effects that compute an answer ----

  /** `verifyJoin` and `openName` with the held `s`. Any throw means the join is not valid. */
  function verifyJoinEffect(effect: Extract<InviterEffect, { type: 'verify_join' }>): InviterEvent {
    const invalid: InviterEvent = {
      type: 'join_verified',
      valid: false,
      join: effect.join,
      pairId: effect.fields.pairId,
      joinerName: '',
      joinerModel: '',
    };
    const s = 'secretS' in current ? current.secretS : null;
    if (s === null) return invalid;
    let keysOfS: ReturnType<typeof derivePairing> | null = null;
    try {
      keysOfS = derivePairing(s, effect.coupleId);
      verifyJoin({
        fields: effect.fields,
        mk: keysOfS.mk,
        s,
        coupleId: effect.coupleId,
        nowMs: effect.nowMs,
        qrExpiresAtMs: effect.qrExpiresAtMs,
      });
      const name = openName({
        kn: keysOfS.kn,
        nameNonce: effect.fields.nameNonce,
        nameCt: effect.fields.nameCt,
        coupleId: effect.coupleId,
        deviceId: decodeDR(effect.fields.drJoiner).deviceId,
      });
      return {
        ...invalid,
        valid: true,
        joinerName: name.displayName,
        joinerModel: name.deviceModel,
      };
    } catch {
      return invalid;
    } finally {
      if (keysOfS) zero([keysOfS.jt, keysOfS.sk, keysOfS.kn, keysOfS.mk]);
    }
  }

  /** The hash-based CONFIRM check. A malformed value or a throw is simply not valid. */
  function verifyConfirmEffect(
    effect: Extract<InviterEffect, { type: 'verify_confirm' }>,
  ): InviterEvent {
    let key: Uint8Array | null = null;
    let valid = false;
    try {
      key = confirmKey(effect.ck, effect.coupleId);
      valid = verifyConfirmFromHash({
        confirmKey: key,
        coupleId: effect.coupleId,
        pairId: effect.pairId,
        joinHash: effect.joinHash,
        welcomeHash: effect.welcomeHash,
        confirm: effect.confirm,
      });
    } catch {
      // A malformed value is not a valid CONFIRM; `valid` stays false.
    } finally {
      zero(key ? [key, effect.ck] : [effect.ck]);
    }
    return { type: 'confirm_verified', valid, joinId: effect.joinId };
  }

  // ---- entry points ----

  /** Loads the stored record the first time the driver is used. */
  async function load(): Promise<void> {
    if (loaded) return;
    let rec: PersistedPairing | null;
    try {
      rec = await store.load();
    } catch {
      throw new EffectFailure('internal_error');
    }
    if (rec !== null && rec.role !== 'inviter') throw new EffectFailure('internal_error');
    loaded = true;
    // The store is the source of truth: no record means a fresh idle session.
    // The driver zero-fills what it holds, so it holds its own copy of what the Store returned.
    current = rec === null ? idleRecord(new Uint8Array(32)) : cloneData(rec);
    persisted = current;
  }

  /** One serialized turn: load if needed, build the event once it is this turn's, process it. */
  function turn(build: () => InviterEvent, source: Source): Promise<void> {
    return enqueue(async () => {
      if (stopped) return;
      try {
        await load();
      } catch {
        notice('internal_error');
        return;
      }
      await process(build(), source);
    });
  }

  const entropy = () => ({ s: random.bytes(32), coupleNonce: random.bytes(32) });

  return {
    start: () =>
      enqueue(async () => {
        if (stopped) return;
        try {
          await load();
        } catch {
          notice('internal_error');
          return;
        }
        const phase = current.phase;
        if (phase === 'invite' || phase === 'locked' || phase === 'allowed') {
          await process({ type: 'cancel' }, 'human');
        }
        await process({ type: 'start', entropy: entropy(), self }, 'human');
      }),
    cancel: () => {
      const run = finalizing;
      if (run !== null && run.cancel === null) return cancelWhileFinalizing(run);
      return turn(() => ({ type: 'cancel' }), 'human');
    },
    allow: () =>
      turn(
        () => ({
          type: 'allow_tapped',
          self,
          ck: random.bytes(32),
          msgRand: random.bytes(64),
          nonce: random.bytes(24),
        }),
        'human',
      ),
    deny: () => turn(() => ({ type: 'deny_tapped', entropy: entropy(), self }), 'human'),
    yes: () => turn(() => ({ type: 'yes_tapped' }), 'human'),
    no: () => turn(() => ({ type: 'no_tapped', entropy: entropy(), self }), 'human'),
    dispatch: (event) =>
      ANSWER_EVENTS.has(event.type) ? Promise.resolve() : turn(() => event, 'human'),
    phase: () => current.phase,

    restart: () =>
      enqueue(async () => {
        if (stopped) return;
        // A reload replaces whatever the driver held in memory.
        const wasLoaded = loaded;
        const before = loaded ? secretsOf(current) : [];
        loaded = false;
        try {
          await load();
        } catch {
          loaded = wasLoaded;
          notice('internal_error');
          return;
        }
        zero(before);
        await process({ type: 'restart', self }, 'human');
        // A record whose pre-pairing ops are queued has no use for CK_1 in memory.
        if (current.phase === 'final' && current.prePairingEnqueued) zero(secretsOf(current));
        armTimers(current);
        if (
          current.phase === 'invite' ||
          current.phase === 'locked' ||
          current.phase === 'allowed'
        ) {
          subscribe(coupleIdOf(current.coupleNonce));
        }
      }),

    async stop() {
      stopped = true;
      timer.cancel(QR_TIMER);
      timer.cancel(YESNO_TIMER);
      finalizing?.wake?.();
      closeSubscription();
      await tail;
      zero(secretsOf(current));
      zero(secretsOf(persisted));
    },
  };
}
