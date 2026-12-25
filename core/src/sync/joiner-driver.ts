// The joiner's driver (qr-pairing design, "Driver and ports"): runs the pure `joinerStep` reducer
// against the ports. It mirrors `inviter-driver.ts`. It owns a serial queue. Every event (a human
// tap, a poll result, a timer, the answer to an effect) goes through it one at a time: `step`,
// then the returned effects strictly in order, each awaited, with the answers fed back as events.
//
// There is no Outbox here: the pre-pairing ops are the inviter's to queue (the design gives
// `enqueue_prepairing` to A only, and B learns its CK_1 from the welcome). B's only durable
// writes are the non-secret joining record and, after status `final`, the paired record.
//
// What the driver guarantees, and the tests prove:
//   - `persist_paired` awaits `Store.commit` before `wipe` and `show_paired` run, so a rejected
//     commit means the human is never told "paired" for a pairing that is not stored;
//   - the answers to effects (`keys_ready`, `join_posted`, `join_failed`, `status`,
//     `welcome_opened`, `welcome_failed`, `confirm_failed`) are built only by effect code:
//     `dispatch` refuses them and no relay data maps to them without going through a port call;
//   - every secret buffer is zero-filled in place: on the `wipe` effect, after use for the
//     buffers a transient effect carries (the seeds, the KEM secret, the opened CK_1, the scanned
//     QR), and for state a failed batch abandons;
//   - a throw (a store, key or reducer failure) puts the session back to the last committed
//     record when that is safe, or ends the pairing cleanly when it is not, and shows a notice
//     code from a closed set. Error text is never read, logged or forwarded;
//   - a transport fault on a poll is a retry, not a failure; a fault on the join or the CONFIRM
//     is retried a few times and then ends the pairing.
//
// The ports this file touches are the interfaces in `ports.ts`; there is no clock, randomness or
// I/O of its own.

import { cloneData } from './bytes';
import { JOIN_POLL_MS, WELCOME_WAIT_MS } from './limits';
import {
  JOIN_POLL_TIMER,
  JOIN_WAIT_TIMER,
  WELCOME_WAIT_TIMER,
  step as joinerStep,
} from './joiner-session';
import type {
  JoinerEffect,
  JoinerEvent,
  JoinerSelf,
  JoinerSessionState,
  StartOverReason,
} from './joiner-session';
import type { InviterDriverNoticeCode } from './inviter-driver';
import { WelcomeError, openWelcome } from './pairing';
import type { WelcomeErrorCode } from './pairing';
import type {
  Clock,
  JoinerCall,
  Keys,
  PersistedJoiner,
  PersistedPairing,
  Random,
  Store,
  Timer,
} from './ports';
import type { Transport } from './ports';

// ---- the UI sink ----

/** The driver's own notices, the same closed set the inviter's driver uses. A code only. */
export type JoinerNoticeCode = InviterDriverNoticeCode;

/**
 * Where the driver shows things. Plain callbacks, no return value is read, and an exception
 * thrown by one is swallowed so a screen bug cannot break the pairing. Each is called inside the
 * driver's queue, after the state it reports is stored.
 */
export type JoinerUi = {
  /**
   * "Paired with <inviterName>", before the inviter's Yes (6.2 step 6): the relay accepted CONFIRM
   * and the inviter's human is now asked to look for this screen. Nothing is stored yet, and the
   * pairing can still end in start over. Called once per join, with the name from the welcome.
   */
  showConfirming(inviterName: string): void;
  /** "Paired with <inviterName>". Called only after the paired record is stored. */
  showPaired(inviterName: string): void;
  /**
   * "Start over". `reasonCode` is a closed set; `welcomeCode` says which welcome check failed
   * when one did. The wording is the screens' job.
   */
  showStartOver(reasonCode: StartOverReason, welcomeCode?: WelcomeErrorCode): void;
  notice(code: JoinerNoticeCode): void;
};

export type JoinerPorts = {
  transport: Transport;
  keys: Keys;
  clock: Clock;
  timer: Timer;
  random: Random;
  store: Store;
};

export type JoinerDriverConfig = { self: JoinerSelf };

/** The one timer id the driver arms for itself: a retry of the join or the CONFIRM. */
export const JOIN_RETRY_TIMER = 'join_retry';

/**
 * Events `dispatch` refuses: the answers to effects, which only effect code may build, and
 * `scanned`, which only `scan` builds (it zero-fills the QR that holds the pairing secret).
 */
type RefusedEventType =
  | 'scanned'
  | 'keys_ready'
  | 'join_posted'
  | 'join_failed'
  | 'status'
  | 'welcome_opened'
  | 'welcome_failed'
  | 'confirm_failed'
  | 'confirm_posted';

/** What `dispatch` accepts: every event except the answers to effects and `scanned`. */
export type JoinerDriverEvent = Exclude<JoinerEvent, { type: RefusedEventType }>;

const REFUSED_EVENTS: ReadonlySet<string> = new Set<RefusedEventType>([
  'scanned',
  'keys_ready',
  'join_posted',
  'join_failed',
  'status',
  'welcome_opened',
  'welcome_failed',
  'confirm_failed',
  'confirm_posted',
]);

export interface JoinerDriver {
  /**
   * The human scanned a QR. Only in idle (a live or finished pairing is not replaced). The
   * driver zero-fills `qrBytes` when it is done: they hold the pairing secret `s`.
   */
  scan(qrBytes: Uint8Array): Promise<void>;
  /** The human cancelled the pairing. */
  giveUp(): Promise<void>;
  /**
   * Reloads the stored record, the source of truth, and drops whatever the driver held in memory.
   * A stored `joining` record means start over (its secrets were memory only). A record that is
   * not a joiner's is an error. Call it once when the app starts.
   */
  restart(): Promise<void>;
  /**
   * Feeds one event through the reducer. Answers to effects and `scanned` are ignored here: only
   * the driver itself produces the answers, and only `scan` takes a QR. The driver zero-fills the entropy an event carries once the reducer
   * has copied it, so pass buffers you do not need again.
   */
  dispatch(event: JoinerDriverEvent): Promise<void>;
  /** Where the session is as the driver holds it. */
  phase(): 'idle' | 'joining' | 'final';
  /** Stops timers, finishes the queue and zero-fills the secrets in memory. */
  stop(): Promise<void>;
}

// ---- helpers ----

/** A failure of one effect, already classified for the UI. Its message is the notice code. */
class EffectFailure extends Error {
  constructor(readonly notice: JoinerNoticeCode) {
    super(notice);
    this.name = 'EffectFailure';
  }
}

/** How many times a call that must get through (the join, the CONFIRM) is tried again. */
const MAX_RETRIES = 5;
/** How many failed turns in a row the driver puts back before it ends the pairing. */
const MAX_FAILURES = 5;

const SECRET_FIELDS = ['s', 'kn', 'mk', 'jt', 'sk', 'ck'] as const;

/** Every secret buffer a state holds: its memory's, and the CK_1 of a final record. */
function secretsOf(state: JoinerSessionState | null): Uint8Array[] {
  const out: Uint8Array[] = [];
  if (!state) return out;
  const m = state.memory as Record<string, unknown> | undefined;
  if (m) {
    for (const k of SECRET_FIELDS) {
      const v = m[k];
      if (v instanceof Uint8Array) out.push(v);
    }
  }
  if (state.persisted?.phase === 'final' && state.persisted.coupleKeyCk1 instanceof Uint8Array) {
    out.push(state.persisted.coupleKeyCk1);
  }
  return out;
}

function zero(buffers: Iterable<Uint8Array>): void {
  for (const b of buffers) b.fill(0);
}

/** Fresh entropy and secrets an event carries are no longer needed once the reducer copied them. */
function zeroEvent(e: JoinerEvent): void {
  if (e.type === 'scanned') {
    if (e.qr instanceof Uint8Array) e.qr.fill(0);
    if (e.entropy) zero(Object.values(e.entropy).filter((b) => b instanceof Uint8Array));
  } else if (e.type === 'welcome_opened') {
    if (e.opened.ck instanceof Uint8Array) e.opened.ck.fill(0);
  }
}

/** Who asked for a turn. A turn caused by an answer cannot be asked for again, so it is not put back. */
type Source = 'human' | 'timer' | 'poll' | 'answer' | 'retry' | 'cleanup';

/** The target of a poll: only a pairing that waits for the inviter or for `final`. */
function pollTarget(state: JoinerSessionState): JoinerCall | null {
  const m = state.memory;
  if (state.persisted?.phase !== 'joining' || !m) return null;
  if (m.stage !== 'waiting' && m.stage !== 'confirming') return null;
  return { coupleId: state.persisted.coupleId, joinId: m.joinId, jt: m.jt };
}

type Retriable = Extract<JoinerEffect, { type: 'post_join' | 'post_confirm' }>;

// ---- the driver ----

export function createJoinerDriver(
  ports: JoinerPorts,
  ui: JoinerUi,
  config: JoinerDriverConfig,
): JoinerDriver {
  const { transport, keys, clock, timer, random, store } = ports;
  const { self } = config;

  // `current` is the state the reducer last returned. `committed` is the last record this driver
  // stored or loaded: after a failed batch the session goes back to it, or to the state before
  // the batch when nothing irreversible happened.
  let current: JoinerSessionState = { persisted: null };
  let committed: PersistedJoiner | null = null;
  let loaded = false;
  let stopped = false;
  let tail: Promise<void> = Promise.resolve();
  let retry: { effect: Retriable; attempts: number } | null = null;
  let failures = 0;
  let offline = false;

  const callUi = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // A screen bug must not break the pairing; nothing here may echo a secret anyway.
    }
  };

  const notice = (code: JoinerNoticeCode): void => callUi(() => ui.notice(code));

  /** Runs `fn` after everything queued before it. Never rejects. */
  function enqueue(fn: () => Promise<void>): Promise<void> {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run.catch(() => undefined);
  }

  // ---- connection state ----

  /** The first fault of a streak tells the human; the rest are quiet retries. */
  function markOffline(): void {
    if (offline) return;
    offline = true;
    notice('connection_problem');
  }

  const markOnline = (): void => {
    offline = false;
  };

  // ---- timers ----

  const cancelAll = (): void => {
    for (const id of [JOIN_POLL_TIMER, WELCOME_WAIT_TIMER, JOIN_WAIT_TIMER, JOIN_RETRY_TIMER]) {
      timer.cancel(id);
    }
  };

  const armPoll = (afterMs: number = JOIN_POLL_MS): void => {
    if (!stopped) timer.set(JOIN_POLL_TIMER, clock.now() + BigInt(afterMs));
  };

  /**
   * After a turn is put back, the timers follow the state it went back to: the effects that set
   * and cancelled them ran for the state that was abandoned.
   */
  function armFor(state: JoinerSessionState): void {
    if (stopped) return;
    timer.cancel(JOIN_POLL_TIMER);
    timer.cancel(WELCOME_WAIT_TIMER);
    timer.cancel(JOIN_WAIT_TIMER);
    const m = state.memory;
    if (state.persisted?.phase !== 'joining' || !m) return;
    if (m.stage === 'waiting' || m.stage === 'opening')
      timer.set(JOIN_WAIT_TIMER, m.joinDeadlineMs);
    if (m.stage === 'opening') {
      timer.set(WELCOME_WAIT_TIMER, m.approvedAtMs + BigInt(WELCOME_WAIT_MS));
    }
    if (m.stage === 'waiting' || m.stage === 'confirming') armPoll();
  }

  timer.onFire((id) => {
    if (stopped) return;
    switch (id) {
      case JOIN_POLL_TIMER:
        void enqueue(pollTurn);
        break;
      case WELCOME_WAIT_TIMER:
        void enqueue(() => process({ type: 'welcome_wait_expired' }, 'timer'));
        break;
      case JOIN_WAIT_TIMER:
        void enqueue(() => process({ type: 'join_wait_expired' }, 'timer'));
        break;
      case JOIN_RETRY_TIMER:
        void enqueue(retryTurn);
        break;
    }
  });

  // ---- polling and retries ----

  /** One poll: the reducer is given the relay's answer as it came. A transport fault is a retry. */
  async function pollTurn(): Promise<void> {
    if (stopped) return;
    const target = pollTarget(current);
    if (!target) return;
    let result;
    try {
      result = await transport.getJoin(target);
    } catch {
      markOffline();
      armPoll();
      return;
    }
    if (stopped) return;
    markOnline();
    await process({ type: 'status', result }, 'poll');
  }

  /** Asks for the effect to be run again later, or ends the pairing after too many tries. */
  function scheduleRetry(effect: Retriable): void {
    const attempts = retry !== null && retry.effect === effect ? retry.attempts + 1 : 1;
    if (attempts > MAX_RETRIES) {
      retry = null;
      throw new EffectFailure('connection_problem');
    }
    retry = { effect, attempts };
    if (!stopped) timer.set(JOIN_RETRY_TIMER, clock.now() + BigInt(JOIN_POLL_MS));
  }

  /** Runs the pending retry if it still belongs to the pairing that asked for it. */
  async function retryTurn(): Promise<void> {
    const pending = retry;
    if (!pending || stopped) return;
    const m = current.memory;
    const effect = pending.effect;
    const same =
      m !== undefined &&
      (effect.type === 'post_join'
        ? m.stage === 'posting' && effect.request.jt === m.jt
        : m.stage === 'confirming' && effect.call.jt === m.jt);
    if (!same) {
      retry = null;
      return;
    }
    await runBatch(current, { state: current, effects: [effect] }, 'retry');
  }

  // ---- processing ----

  /** `step` for one event, then its effects. */
  async function process(event: JoinerEvent, source: Source): Promise<void> {
    if (stopped) {
      zeroEvent(event);
      return;
    }
    const before = current;
    let result: ReturnType<typeof joinerStep>;
    try {
      result = joinerStep(current, event, clock.now());
    } catch {
      // The reducer refused the event (malformed input from a port or the caller).
      await fail(before, null, [], source, { wiped: false, committed: false });
      return;
    } finally {
      zeroEvent(event);
    }
    await runBatch(before, result, source);
  }

  async function runBatch(
    before: JoinerSessionState,
    result: ReturnType<typeof joinerStep>,
    source: Source,
  ): Promise<void> {
    const committedAtStart = committed;
    let wiped = false;
    const answers: JoinerEvent[] = [];
    current = result.state;
    try {
      for (const effect of result.effects) {
        // A stopped driver finishes only the wipes, which leave nothing behind.
        if (stopped && effect.type !== 'wipe') continue;
        if (effect.type === 'wipe') wiped = true;
        await execute(effect, answers);
      }
    } catch (e) {
      await fail(before, result.state, answers, source, {
        wiped,
        committed: committed !== committedAtStart,
        notice: e instanceof EffectFailure ? e.notice : undefined,
      });
      return;
    }

    failures = 0;
    // No live pairing: nothing left to retry.
    if (current.memory === undefined) retry = null;
    for (const answer of answers) {
      // An opened welcome that arrives after its deadline (a slow keystore) is too late: the
      // deadline is judged first, so the welcome_wait rule holds whatever the call took.
      if (welcomeDeadlinePassed()) await process({ type: 'welcome_wait_expired' }, 'timer');
      await process(answer, 'answer');
    }
  }

  /** True while the welcome is being opened and WELCOME_WAIT has passed since the approval. */
  function welcomeDeadlinePassed(): boolean {
    const m = current.memory;
    return (
      m !== undefined &&
      m.stage === 'opening' &&
      clock.now() >= m.approvedAtMs + BigInt(WELCOME_WAIT_MS)
    );
  }

  /**
   * A turn failed. When nothing irreversible happened and the turn can be asked for again (a
   * poll comes back, a human can tap again), the session goes back to the state before it. Otherwise
   * the pairing cannot go on: its memory is zeroed, the session falls back to the last stored
   * record and, if that is a joining record, is ended through the ordinary give up.
   */
  async function fail(
    before: JoinerSessionState,
    abandoned: JoinerSessionState | null,
    answers: JoinerEvent[],
    source: Source,
    ran: { wiped: boolean; committed: boolean; notice?: JoinerNoticeCode },
  ): Promise<void> {
    for (const a of answers) zeroEvent(a);
    failures += 1;
    const code = ran.notice ?? 'internal_error';
    const askAgain = source === 'human' || source === 'timer' || source === 'poll';
    const quiet = source === 'cleanup';

    if ((askAgain || quiet) && !ran.wiped && !ran.committed && failures <= MAX_FAILURES) {
      // Only what the abandoned state added is dropped; `before` keeps its own buffers.
      const keep = new Set(secretsOf(before));
      zero(secretsOf(abandoned).filter((b) => !keep.has(b)));
      current = before;
      armFor(before);
      if (!quiet) notice(code);
      return;
    }

    zero(secretsOf(before));
    zero(secretsOf(abandoned));
    retry = null;
    failures = 0;
    cancelAll();
    current = { persisted: committed };
    if (!quiet) notice(code);
    if (committed?.phase === 'joining') await process({ type: 'give_up' }, 'cleanup');
  }

  /** A transport call that may be repeated: a fault becomes a scheduled retry. */
  async function attempt<T>(call: () => Promise<T>, effect: Retriable): Promise<T | null> {
    try {
      const r = await call();
      markOnline();
      return r;
    } catch {
      scheduleRetry(effect);
      return null;
    }
  }

  async function execute(effect: JoinerEffect, answers: JoinerEvent[]): Promise<void> {
    switch (effect.type) {
      case 'persist': {
        await store.commit({ pairing: cloneData(effect.record) });
        committed = effect.record;
        return;
      }

      case 'generate_keys': {
        try {
          const { signPk, kemPk } = await keys.generateDevice({
            sign: effect.signSeed,
            kem: effect.kemSeed,
          });
          answers.push({ type: 'keys_ready', signPk, kemPk });
        } finally {
          zero([effect.signSeed, effect.kemSeed]);
        }
        return;
      }

      case 'post_join': {
        const sigJoin = await keys.sign(effect.signInput);
        const r = await attempt(() => transport.postJoin({ ...effect.request, sigJoin }), effect);
        if (r === null) return;
        retry = null;
        answers.push(
          r.ok
            ? { type: 'join_posted', joinId: r.joinId, sigJoin }
            : { type: 'join_failed', error: r.error },
        );
        return;
      }

      case 'poll_status':
        armPoll(effect.pollAfterMs);
        return;

      case 'set_timer':
        if (!stopped) timer.set(effect.id, effect.atMs);
        return;

      case 'cancel_timer':
        timer.cancel(effect.id);
        return;

      case 'open_welcome': {
        // The KEM secret leaves Keys only here, and is zeroed whatever happens next.
        const kemSk = await keys.kemSecret();
        try {
          try {
            answers.push({
              type: 'welcome_opened',
              opened: openWelcome({ ...effect.open, kemSk }),
            });
          } catch (e) {
            // Only the code of a WelcomeError is read; any other throw is malformed input.
            const code: WelcomeErrorCode = e instanceof WelcomeError ? e.code : 'malformed';
            answers.push({ type: 'welcome_failed', code });
          }
        } finally {
          kemSk.fill(0);
        }
        return;
      }

      case 'delete_welcome': {
        try {
          await transport.deleteWelcome(effect.call);
        } catch {
          // Best effort: the relay deletes the welcome itself when the join ends.
        }
        return;
      }

      case 'post_confirm': {
        const r = await attempt(
          () => transport.postConfirm({ ...effect.call, confirm: effect.confirm }),
          effect,
        );
        if (r === null) return;
        retry = null;
        answers.push(
          r.ok ? { type: 'confirm_posted' } : { type: 'confirm_failed', error: r.error },
        );
        return;
      }

      case 'persist_paired': {
        // The one write that holds secrets. It finishes before the wipe and the "paired" screen.
        try {
          // The Store gets its own copy, so zeroing ours below cannot reach what it keeps.
          await store.commit({ pairing: cloneData(effect.record) });
          committed = effect.record;
        } finally {
          // The driver has no further use for its copy of CK_1: the store has its own, or the
          // turn is put back and builds a fresh copy.
          effect.record.coupleKeyCk1.fill(0);
        }
        return;
      }

      case 'wipe':
        zero(effect.buffers);
        return;

      case 'discard_keys': {
        try {
          await keys.discard();
        } catch {
          // Best effort: the next pairing's `generateDevice` replaces whatever is left.
        }
        return;
      }

      case 'show_confirming':
        callUi(() => ui.showConfirming(effect.inviterName));
        return;

      case 'show_paired':
        retry = null;
        callUi(() => ui.showPaired(effect.inviterName));
        return;

      case 'show_start_over':
        retry = null;
        callUi(() =>
          effect.welcomeCode === undefined
            ? ui.showStartOver(effect.reason)
            : ui.showStartOver(effect.reason, effect.welcomeCode),
        );
        return;
    }
  }

  // ---- entry points ----

  /**
   * The joiner's record out of what the Store holds. An idle inviter record is what a cancelled or
   * finished invite leaves behind: it holds nothing, so it is no pairing and the joiner starts
   * from nothing. Any other inviter record is a pairing in progress and is refused.
   */
  function joinerRecordOf(rec: PersistedPairing | null): PersistedJoiner | null {
    if (rec === null) return null;
    if (rec.role === 'joiner') return rec;
    if (rec.phase === 'idle') return null;
    throw new EffectFailure('internal_error');
  }

  /** Adopts a stored record. A final record's CK_1 is for the app to read from the store. */
  function adopt(stored: PersistedJoiner | null): void {
    // The driver zero-fills what it holds, so it holds its own copy of what the Store returned.
    const rec = stored === null ? null : cloneData(stored);
    loaded = true;
    committed = rec;
    current = { persisted: rec };
    if (rec?.phase === 'final') rec.coupleKeyCk1.fill(0);
  }

  /** Loads the stored record the first time the driver is used. */
  async function load(): Promise<void> {
    if (loaded) return;
    let rec: PersistedPairing | null;
    try {
      rec = await store.load();
    } catch {
      throw new EffectFailure('internal_error');
    }
    adopt(joinerRecordOf(rec));
  }

  /** One serialized turn: load if needed, build the event once it is this turn's, process it. */
  function turn(build: () => JoinerEvent, source: Source): Promise<void> {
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

  const entropy = () => ({
    signSeed: random.bytes(32),
    kemSeed: random.bytes(32),
    nameNonce: random.bytes(24),
  });

  return {
    scan: (qrBytes) =>
      turn(() => ({ type: 'scanned', qr: qrBytes, self, entropy: entropy() }), 'human').finally(
        () => qrBytes.fill(0),
      ),
    giveUp: () => turn(() => ({ type: 'give_up' }), 'human'),
    dispatch: (event) =>
      REFUSED_EVENTS.has(event.type) ? Promise.resolve() : turn(() => event, 'human'),
    phase: () => current.persisted?.phase ?? 'idle',

    restart: () =>
      enqueue(async () => {
        if (stopped) return;
        let rec: PersistedPairing | null;
        try {
          rec = await store.load();
        } catch {
          notice('internal_error');
          return;
        }
        let joinerRec: PersistedJoiner | null;
        try {
          joinerRec = joinerRecordOf(rec);
        } catch {
          // A live record of the other role leaves the driver as it was.
          notice('internal_error');
          return;
        }
        // A reload replaces whatever the driver held in memory.
        zero(secretsOf(current));
        cancelAll();
        retry = null;
        failures = 0;
        offline = false;
        adopt(joinerRec);
        await process({ type: 'restart' }, 'human');
      }),

    async stop() {
      stopped = true;
      cancelAll();
      await tail;
      zero(secretsOf(current));
    },
  };
}
