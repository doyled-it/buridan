// The sync client's connection, catch-up and cursor as a pure reducer (sync-client design,
// "Receive path", "Cursor", "Connection"; sync protocol 3.3, 3.4 and 5.1). It mirrors the pairing
// sessions: `step(state, event, now)` returns the next state and the effects the driver runs in
// array order. There is no clock, no randomness and no I/O here; timers are effects and every
// result the reducer needs (an opened socket, a processed batch, a finished commit) comes back as
// an event. Nothing it is given is changed.
//
// What the reducer owns: the connection (status, backoff, hello, close reasons), the catch-up
// cursor and the per-stream first-unretained seqs, the last applied seq per author, the gap
// watch, the notices, and the order of work (one received `ops` frame is one batch is one commit,
// one batch at a time).
//
// What it does not own: keys, ciphers and the receiver state. `core/src/sync/` receive code stays
// the only place that touches them. An `ops` frame becomes a `process_ops` effect; the driver
// runs `parseWire` and `receiveOp` on every item (Task 6 adds applying to the data model),
// keeps the new receiver state to itself, and answers with `ops_processed` carrying, per item,
// the outcome and follow-ups, the receiver's stopped streams and open gaps, and the parts of the
// commit that only the driver can build (`ProcessedParts`: the serialized receiver state, the
// applied ops, the hlc). The reducer adds the cursor and the two seq maps and emits `commit`.
// Task 6 (applying) and Task 7 (writing, rollback) extend `ProcessedParts` and add events and
// effects; they do not change the shape of the connection or cursor logic here.
//
// The cursor. `since` only moves in a commit, together with the ops it covers. It is "the lowest
// unresolved seq minus 1": it never passes a frame whose item the receiver did not retain
// (`rejected pending_full`, `dropped_bad_sig`, `rejected stream_stopped`, and the version or kind
// `update_required` that leaves the receiver unchanged). A frame that stopped a resumable stream
// counts as that stream's first unretained frame too, so the items the stop dropped from the
// gap buffer come back after a resume. An equivocation stop is final and pins nothing. A
// reconnect always asks from the committed `since`, never from what was received but not saved.

import type { ReceiveOutcome, StopReason } from './receive';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  COMMIT_MAX_RETRIES,
  COMMIT_RETRY_MS,
  GAP_TIMEOUT_MS,
  MAX_QUEUED_BATCHES,
  RATE_LIMIT_WAIT_MAX_MS,
  SYNC_EPOCH,
  SYNC_PROTO,
} from './limits';
import type { PersistedSync, SyncBatch, SyncCloseReason } from './ports';

// ---- timers ----

/** The reconnect timer (backoff, a `rate_limited` wait). One at a time. */
export const RECONNECT_TIMER = 'reconnect';
/** The retry timer for a failed commit. One at a time. */
export const COMMIT_RETRY_TIMER = 'commit_retry';
/** The gap timer of one author is `GAP_TIMER_PREFIX` followed by the hex device id. */
export const GAP_TIMER_PREFIX = 'gap:';

// ---- public types ----

export type SyncStatus = 'offline' | 'connecting' | 'catching_up' | 'live';

/**
 * A closed set. `clock_skew` carries the relay's time, `update_required`, `equivocation`,
 * `bad_item` and `gap` name a device (hex author id).
 */
export type SyncNoticeCode =
  | 'clock_skew'
  | 'update_required'
  | 'equivocation'
  | 'bad_item'
  | 'gap'
  | 'cannot_reach'
  | 'space_deleted'
  | 'storage_failed';

export type SyncNotice = { readonly code: SyncNoticeCode; readonly device?: string };

/** One item of an `ops` frame. */
export type FrameItem = { readonly seq: bigint; readonly env: Uint8Array };

/** What the driver learned about one frame item from `receiveOp`. */
export type ProcessedItem = {
  readonly seq: bigint;
  /**
   * Hex author id read from the (unauthenticated) header, or null when the header is unreadable.
   * Used to attribute `rejected stream_stopped`.
   */
  readonly device: string | null;
  readonly outcome: ReceiveOutcome;
  readonly followUps: readonly ReceiveOutcome[];
};

/**
 * The parts of a commit only the driver can build. The reducer fills in `coupleId`, `since`,
 * `firstUnretained` and `lastAppliedSeq` itself, so a driver cannot persist a cursor of its own.
 */
export type ProcessedParts = Omit<
  SyncBatch,
  'coupleId' | 'since' | 'firstUnretained' | 'lastAppliedSeq'
>;

export type SyncReady = {
  headSeq: bigint;
  yourLastCounter: bigint;
  expiresAtMs: bigint;
  partnerOnline: boolean;
};

export type SyncPhase =
  | 'not_started'
  /** Waiting for the reconnect timer. */
  | 'offline'
  /** Not retrying until `retry` (clock skew, unsupported version). */
  | 'halted'
  | 'opening'
  | 'hello'
  | 'catching_up'
  | 'live'
  /** The space was deleted. Nothing more happens. */
  | 'stopped';

type Next = {
  readonly since: bigint;
  readonly firstUnretained: Readonly<Record<string, bigint>>;
  readonly lastAppliedSeq: Readonly<Record<string, bigint>>;
  readonly stoppedStreams: Readonly<Record<string, StopReason>>;
  readonly gapSince: Readonly<Record<string, bigint>>;
  readonly notices: readonly SyncNotice[];
};

type Work =
  | { readonly stage: 'processing'; readonly batchId: number; readonly seqs: readonly bigint[] }
  | {
      readonly stage: 'committing';
      readonly batchId: number;
      readonly batch: SyncBatch;
      readonly next: Next;
      readonly retries: number;
    };

export type SyncClientState = {
  readonly phase: SyncPhase;
  readonly coupleId: Uint8Array;
  /** Id of the current connection; events for another id are ignored. 0 before the first open. */
  readonly conn: number;
  /** Failed attempts since the last clean catch-up; the backoff exponent. */
  readonly attempt: number;
  /** The committed cursor: the `since` of the next `hello`. */
  readonly since: bigint;
  /** Overrides `since` for the next open only (a gap re-request from an earlier seq). */
  readonly nextSince: bigint | null;
  /** Hex author id to the seq of the first frame the receiver did not retain. Committed. */
  readonly firstUnretained: Readonly<Record<string, bigint>>;
  /** Hex author id to the seq of that author's last applied op. Committed. */
  readonly lastAppliedSeq: Readonly<Record<string, bigint>>;
  /** Hex author id to why its stream is stopped. */
  readonly stoppedStreams: Readonly<Record<string, StopReason>>;
  /** Hex author id to when its gap was first seen (restamped at `ready`: the timeout counts connected time). */
  readonly gapSince: Readonly<Record<string, bigint>>;
  readonly notices: readonly SyncNotice[];
  /** Set by a relay `not_found` or `unauthenticated`, cleared by `ready`. See `unreachable_attempt`. */
  readonly unreachable: { readonly sinceMs: bigint; readonly attempts: number } | null;
  readonly halt: 'clock_skew' | 'unsupported_version' | null;
  /** The relay's `ready` for the current connection. */
  readonly ready: SyncReady | null;
  /** `ready.headSeq` was below the committed cursor: a relay rollback. Task 7 acts on it. */
  readonly rollbackSuspected: boolean;
  readonly deletedAtMs: bigint | null;
  // Session accumulators; reset by every open.
  /** The `since` this connection was opened (and says hello) with. */
  readonly connSince: bigint;
  /** The highest seq received on this connection (monotonic check). */
  readonly lastFrameSeq: bigint;
  /** The highest seq the receiver has classified on this connection. */
  readonly maxSeen: bigint;
  /** The lowest seq this connection found unretained and unattributed (`pending_full`, bad sig). */
  readonly holeMin: bigint | null;
  readonly caughtUpPending: boolean;
  /** Frames received while a batch is in flight, oldest first. */
  readonly queue: readonly (readonly FrameItem[])[];
  readonly work: Work | null;
  readonly nextBatchId: number;
};

export type SyncEvent =
  /** Once, with the loaded set (null before the first commit). */
  | {
      type: 'start';
      coupleId: Uint8Array;
      persisted: PersistedSync | null;
      /** From the loaded receiver state: the streams already stopped, and the authors with a gap. */
      stopped?: Readonly<Record<string, StopReason>>;
      openGaps?: readonly string[];
    }
  /** `SyncTransport.open` resolved `ok`. A refusal comes as `closed`. */
  | { type: 'connection_opened'; conn: number }
  | {
      type: 'ready';
      conn: number;
      headSeq: bigint;
      yourLastCounter: bigint;
      expiresAtMs: bigint;
      partnerOnline: boolean;
    }
  | { type: 'ops'; conn: number; items: readonly FrameItem[] }
  | { type: 'caught_up'; conn: number; headSeq: bigint }
  | { type: 'space_deleted'; conn: number; deletedAtMs: bigint }
  /** The `closed` frame, or the refusal from `open`. */
  | { type: 'closed'; conn: number; reason: SyncCloseReason }
  | { type: 'timer_fired'; id: string }
  /** The answer to `process_ops`; `items` must list the dispatched seqs in order. */
  | {
      type: 'ops_processed';
      batchId: number;
      items: readonly ProcessedItem[];
      parts: ProcessedParts;
      /** The receiver's stopped streams after the batch. */
      stopped: Readonly<Record<string, StopReason>>;
      /** The authors with a gap-buffered item after the batch. */
      openGaps: readonly string[];
    }
  | { type: 'commit_done'; batchId: number }
  | { type: 'commit_failed'; batchId: number }
  /** The driver cleared a stream's stop (`resumeStopped`) and committed what it changed. */
  | { type: 'stream_resumed'; device: string }
  /** The app is in the foreground again, the network is back, or the user asked: connect now. */
  | { type: 'retry' };

export type SyncEffect =
  /** `SyncTransport.open({ coupleId, deviceId, since })`, then `connection_opened` or `closed`, both with `conn`. */
  | { type: 'open_connection'; conn: number; since: bigint }
  /**
   * Sign SIG_WS over the connection's challenge (`sigWsInput` with these `proto`, `epoch`,
   * `since`) through `Keys.sign` and call `connection.hello`.
   */
  | { type: 'send_hello'; conn: number; since: bigint; proto: number; epoch: number }
  /** `connection.close()`. No `closed` event follows. */
  | { type: 'close_connection'; conn: number }
  /** Run `parseWire` and `receiveOp` on each item, in order; answer with `ops_processed`. */
  | { type: 'process_ops'; batchId: number; items: readonly FrameItem[] }
  /** `Store.commit({ sync: batch })`; answer `commit_done` or `commit_failed`. */
  | { type: 'commit'; batchId: number; batch: SyncBatch }
  /** The driver's in-memory receiver and model are ahead of the Store: reload from `loadSync`. */
  | { type: 'rollback_memory' }
  | { type: 'set_timer'; id: string; atMs: bigint }
  | { type: 'cancel_timer'; id: string }
  | { type: 'set_status'; status: SyncStatus }
  | { type: 'notice'; code: SyncNoticeCode; device?: string; serverTimeMs?: bigint }
  | { type: 'clear_notice'; code: SyncNoticeCode; device?: string }
  /**
   * The relay refused a handshake with `not_found` or `unauthenticated`. The app counts these (end
   * of the space is 24 hours of them across 3 sessions, sync protocol 5.2) and persists the count.
   * The reducer never ends a space on its own.
   */
  | { type: 'unreachable_attempt'; kind: 'not_found' | 'unauthenticated'; atMs: bigint }
  /** A `ready` arrived: the app clears its unreachable count. */
  | { type: 'reachable' };

export type SyncStepResult = { state: SyncClientState; effects: SyncEffect[] };

// ---- state ----

/** The state before `start`. */
export function initialSyncState(): SyncClientState {
  return {
    phase: 'not_started',
    coupleId: new Uint8Array(0),
    conn: 0,
    attempt: 0,
    since: 0n,
    nextSince: null,
    firstUnretained: {},
    lastAppliedSeq: {},
    stoppedStreams: {},
    gapSince: {},
    notices: [],
    unreachable: null,
    halt: null,
    ready: null,
    rollbackSuspected: false,
    deletedAtMs: null,
    connSince: 0n,
    lastFrameSeq: 0n,
    maxSeen: 0n,
    holeMin: null,
    caughtUpPending: false,
    queue: [],
    work: null,
    nextBatchId: 1,
  };
}

/** The status the app shows for a phase. */
export function statusOf(phase: SyncPhase): SyncStatus {
  switch (phase) {
    case 'opening':
    case 'hello':
      return 'connecting';
    case 'catching_up':
      return 'catching_up';
    case 'live':
      return 'live';
    default:
      return 'offline';
  }
}

/** The reconnect delay after `attempt` failures: BACKOFF_BASE_MS doubling, capped. */
export function backoffMs(attempt: number): number {
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(Math.max(attempt, 0), 30));
}

// ---- helpers ----

type Fx = SyncEffect[];

const OPEN_PHASES: ReadonlySet<SyncPhase> = new Set(['opening', 'hello', 'catching_up', 'live']);
const RECEIVING: ReadonlySet<SyncPhase> = new Set(['catching_up', 'live']);

function minOf(values: readonly bigint[]): bigint | null {
  let m: bigint | null = null;
  for (const v of values) if (m === null || v < m) m = v;
  return m;
}

function omit<T>(rec: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(rec).filter(([k]) => k !== key));
}

/** Applies a patch and says so when the status changes. */
function move(state: SyncClientState, patch: Partial<SyncClientState>, fx: Fx): SyncClientState {
  const next = { ...state, ...patch };
  if (statusOf(next.phase) !== statusOf(state.phase)) {
    fx.push({ type: 'set_status', status: statusOf(next.phase) });
  }
  return next;
}

function hasNotice(state: SyncClientState, code: SyncNoticeCode, device?: string): boolean {
  return state.notices.some((n) => n.code === code && n.device === device);
}

function raise(
  state: SyncClientState,
  fx: Fx,
  code: SyncNoticeCode,
  extra: { device?: string; serverTimeMs?: bigint } = {},
): SyncClientState {
  if (hasNotice(state, code, extra.device)) return state;
  const notice: SyncNotice = extra.device === undefined ? { code } : { code, device: extra.device };
  fx.push({ type: 'notice', code, ...extra });
  return { ...state, notices: [...state.notices, notice] };
}

function clear(
  state: SyncClientState,
  fx: Fx,
  code: SyncNoticeCode,
  device?: string,
): SyncClientState {
  if (!hasNotice(state, code, device)) return state;
  fx.push(
    device === undefined ? { type: 'clear_notice', code } : { type: 'clear_notice', code, device },
  );
  return {
    ...state,
    notices: state.notices.filter((n) => !(n.code === code && n.device === device)),
  };
}

function cancelGapTimers(state: SyncClientState, fx: Fx): void {
  for (const d of Object.keys(state.gapSince)) {
    fx.push({ type: 'cancel_timer', id: GAP_TIMER_PREFIX + d });
  }
}

function openConnection(state: SyncClientState, fx: Fx): SyncClientState {
  const conn = state.conn + 1;
  const since = state.nextSince ?? state.since;
  fx.push({ type: 'open_connection', conn, since });
  return move(
    state,
    {
      phase: 'opening',
      conn,
      nextSince: null,
      halt: null,
      ready: null,
      rollbackSuspected: false,
      connSince: since,
      lastFrameSeq: since,
      maxSeen: since,
      holeMin: null,
      caughtUpPending: false,
      queue: [],
    },
    fx,
  );
}

/**
 * The connection is lost or being dropped: stop the gap watch, forget unprocessed frames (they
 * come again from the committed cursor), and wait `delayMs` before the next open. `closeIt` is
 * false when the transport already ended the connection.
 */
function goOffline(
  state: SyncClientState,
  now: bigint,
  fx: Fx,
  opts: { closeIt: boolean; delayMs: number; attempt: number },
): SyncClientState {
  if (opts.closeIt && OPEN_PHASES.has(state.phase)) {
    fx.push({ type: 'close_connection', conn: state.conn });
  }
  cancelGapTimers(state, fx);
  fx.push({ type: 'set_timer', id: RECONNECT_TIMER, atMs: now + BigInt(opts.delayMs) });
  return move(
    state,
    { phase: 'offline', attempt: opts.attempt, queue: [], caughtUpPending: false, ready: null },
    fx,
  );
}

/** A failed attempt: wait the backoff and count it. */
function backOff(state: SyncClientState, now: bigint, fx: Fx, closeIt: boolean): SyncClientState {
  return goOffline(state, now, fx, {
    closeIt,
    delayMs: backoffMs(state.attempt),
    attempt: state.attempt + 1,
  });
}

function halt(
  state: SyncClientState,
  fx: Fx,
  reason: 'clock_skew' | 'unsupported_version',
): SyncClientState {
  cancelGapTimers(state, fx);
  return move(
    state,
    { phase: 'halted', halt: reason, queue: [], caughtUpPending: false, ready: null },
    fx,
  );
}

/** The space is gone. Open work may still finish (commit events), nothing new starts. */
function stopSpace(
  state: SyncClientState,
  fx: Fx,
  deletedAtMs: bigint | null,
  closeIt: boolean,
): SyncClientState {
  if (closeIt && OPEN_PHASES.has(state.phase)) {
    fx.push({ type: 'close_connection', conn: state.conn });
  }
  cancelGapTimers(state, fx);
  fx.push({ type: 'cancel_timer', id: RECONNECT_TIMER });
  const next = move(
    state,
    { phase: 'stopped', deletedAtMs, queue: [], caughtUpPending: false, ready: null },
    fx,
  );
  return raise(next, fx, 'space_deleted');
}

/** Starts the next queued batch, or goes live once catch-up is fully saved. */
function pump(state: SyncClientState, fx: Fx): SyncClientState {
  if (state.work !== null) return state;
  const first = state.queue[0];
  if (first !== undefined && RECEIVING.has(state.phase)) {
    const batchId = state.nextBatchId;
    fx.push({ type: 'process_ops', batchId, items: first });
    return {
      ...state,
      queue: state.queue.slice(1),
      nextBatchId: batchId + 1,
      work: { stage: 'processing', batchId, seqs: first.map((i) => i.seq) },
    };
  }
  if (state.caughtUpPending && state.queue.length === 0 && state.phase === 'catching_up') {
    const live = move(state, { phase: 'live', caughtUpPending: false }, fx);
    // A clean catch-up ends the failure streak; an open gap means the session is not clean yet.
    return Object.keys(live.gapSince).length === 0 ? { ...live, attempt: 0 } : live;
  }
  return state;
}

// ---- handlers ----

function onStart(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'start' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  if (state.phase !== 'not_started') return state;
  const p = e.persisted;
  const firstUnretained = { ...(p?.firstUnretained ?? {}) };
  const lowest = minOf(Object.values(firstUnretained));
  const saved = p?.since ?? 0n;
  // The stored cursor already respects the unretained seqs; clamp in case the Store disagrees.
  const since = lowest !== null && saved > lowest - 1n ? (lowest > 0n ? lowest - 1n : 0n) : saved;
  let next: SyncClientState = {
    ...state,
    coupleId: e.coupleId.slice(),
    since,
    firstUnretained,
    lastAppliedSeq: { ...(p?.lastAppliedSeq ?? {}) },
    stoppedStreams: { ...(e.stopped ?? {}) },
    // Stamped at `ready`; the gap timeout counts connected time.
    gapSince: Object.fromEntries((e.openGaps ?? []).map((d) => [d, now])),
  };
  for (const [device, reason] of Object.entries(next.stoppedStreams)) {
    next = raise(next, fx, reason === 'equivocation' ? 'equivocation' : 'update_required', {
      device,
    });
  }
  return openConnection(next, fx);
}

function onClosed(
  state: SyncClientState,
  reason: SyncCloseReason,
  now: bigint,
  fx: Fx,
): SyncClientState {
  switch (reason.kind) {
    case 'clock_skew': {
      const halted = halt(state, fx, 'clock_skew');
      return raise(
        halted,
        fx,
        'clock_skew',
        reason.serverTimeMs === undefined ? {} : { serverTimeMs: reason.serverTimeMs },
      );
    }
    case 'unsupported_version': {
      const halted = halt(state, fx, 'unsupported_version');
      return raise(halted, fx, 'update_required');
    }
    case 'rate_limited': {
      // The relay's wait, bounded both ways so a hostile relay cannot stall or spin the client.
      const wait = Math.min(Math.max(reason.retryAfterMs, BACKOFF_BASE_MS), RATE_LIMIT_WAIT_MAX_MS);
      return goOffline(state, now, fx, { closeIt: false, delayMs: wait, attempt: state.attempt });
    }
    case 'gone':
      return stopSpace(state, fx, null, false);
    case 'not_found':
    case 'unauthenticated': {
      // One of these alone never ends a space (sync protocol 5.2): count it, show it, keep trying.
      fx.push({ type: 'unreachable_attempt', kind: reason.kind, atMs: now });
      const unreachable = {
        sinceMs: state.unreachable?.sinceMs ?? now,
        attempts: (state.unreachable?.attempts ?? 0) + 1,
      };
      const next = raise({ ...state, unreachable }, fx, 'cannot_reach');
      return backOff(next, now, fx, false);
    }
    case 'bad_request':
    case 'ended':
    case 'network':
      return backOff(state, now, fx, false);
  }
}

function onReady(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'ready' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  if (state.phase !== 'hello') return state;
  let next = move(state, { phase: 'catching_up' }, fx);
  const rollback = e.headSeq < state.since;
  next = {
    ...next,
    ready: {
      headSeq: e.headSeq,
      yourLastCounter: e.yourLastCounter,
      expiresAtMs: e.expiresAtMs,
      partnerOnline: e.partnerOnline,
    },
    rollbackSuspected: rollback,
    // A rolled-back relay numbers from its own head, so the seq checks restart from zero.
    lastFrameSeq: rollback ? 0n : next.lastFrameSeq,
    maxSeen: rollback ? 0n : next.maxSeen,
  };
  next = clear(next, fx, 'clock_skew');
  next = clear(next, fx, 'cannot_reach');
  if (next.unreachable !== null) {
    fx.push({ type: 'reachable' });
    next = { ...next, unreachable: null };
  }
  // Connected time starts now: restart every open gap's clock.
  const gapSince: Record<string, bigint> = {};
  for (const d of Object.keys(next.gapSince)) {
    gapSince[d] = now;
    fx.push({ type: 'set_timer', id: GAP_TIMER_PREFIX + d, atMs: now + BigInt(GAP_TIMEOUT_MS) });
  }
  return { ...next, gapSince };
}

function onOps(
  state: SyncClientState,
  items: readonly FrameItem[],
  now: bigint,
  fx: Fx,
): SyncClientState {
  // Nothing is applied or saved before `ready`, and an empty frame says nothing.
  if (!RECEIVING.has(state.phase) || items.length === 0) return state;
  // Frames come in strictly rising seq order, and catch-up stays within the head `ready` named.
  let last = state.lastFrameSeq;
  let ordered = true;
  for (const it of items) {
    if (it.seq <= last) ordered = false;
    last = it.seq;
  }
  const beyondHead =
    state.phase === 'catching_up' &&
    !state.rollbackSuspected &&
    state.ready !== null &&
    last > state.ready.headSeq;
  if (!ordered || beyondHead || state.queue.length >= MAX_QUEUED_BATCHES) {
    return backOff(state, now, fx, true);
  }
  const queued = { ...state, lastFrameSeq: last, queue: [...state.queue, items.slice()] };
  return pump(queued, fx);
}

type Class = { kind: 'ok' } | { kind: 'hole' } | { kind: 'pin'; device: string };

const OK: Class = { kind: 'ok' };
const HOLE: Class = { kind: 'hole' };

/** Did the receiver keep this frame's item? See the header for the cursor rule. */
function classify(item: ProcessedItem, stopped: Readonly<Record<string, StopReason>>): Class {
  const o = item.outcome;
  switch (o.type) {
    case 'dropped_bad_sig':
      return HOLE;
    case 'rejected':
      if (o.reason === 'pending_full') return HOLE;
      if (o.reason === 'stream_stopped') {
        if (item.device === null) return HOLE;
        // An equivocation stop is final: nothing would ever be resumed from these frames.
        return stopped[item.device] === 'equivocation' ? OK : { kind: 'pin', device: item.device };
      }
      // malformed, wrong couple, unknown device, counter zero: never valid, so resolved.
      return OK;
    case 'update_required':
      return { kind: 'pin', device: o.device };
    default:
      return OK;
  }
}

type AppliedOutcome = Extract<ReceiveOutcome, { type: 'applied' | 'hlc_flagged' }>;
const isApplied = (o: ReceiveOutcome): o is AppliedOutcome =>
  o.type === 'applied' || o.type === 'hlc_flagged';

function onOpsProcessed(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'ops_processed' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const w = state.work;
  if (w === null || w.stage !== 'processing' || w.batchId !== e.batchId) return state;
  if (e.items.length !== w.seqs.length || e.items.some((it, i) => it.seq !== w.seqs[i])) {
    // The cursor is only as good as the list it was computed from.
    throw new Error('ops_processed must list the dispatched items, in order');
  }

  let maxSeen = state.maxSeen;
  let holeMin = state.holeMin;
  const firstUnretained: Record<string, bigint> = { ...state.firstUnretained };
  const lastAppliedSeq: Record<string, bigint> = { ...state.lastAppliedSeq };
  const progress = new Set<string>();
  const notices: SyncNotice[] = [];
  const note = (n: SyncNotice) => {
    if (!notices.some((x) => x.code === n.code && x.device === n.device)) notices.push(n);
  };

  for (const item of e.items) {
    if (item.seq > maxSeen) maxSeen = item.seq;
    const c = classify(item, e.stopped);
    if (c.kind === 'hole') {
      holeMin = holeMin === null || item.seq < holeMin ? item.seq : holeMin;
    } else if (c.kind === 'pin') {
      const prev = firstUnretained[c.device];
      if (prev === undefined || item.seq < prev) firstUnretained[c.device] = item.seq;
    }
    const all = [item.outcome, ...item.followUps];
    for (const o of all) {
      if (isApplied(o)) progress.add(o.device);
      if (o.type === 'consumed_bad_item') note({ code: 'bad_item', device: o.device });
    }
    const o = item.outcome;
    // Frames the receiver reads as "newer than this build" with no stop: shown, cursor held.
    if (o.type === 'update_required' && (o.reason === 'version' || o.reason === 'kind')) {
      note({ code: 'update_required', device: o.device });
    }
    // The last applied seq moves only when this frame's own op was the author's newest. A drain
    // that applied buffered items too leaves it where it was: lower is always safe to re-request.
    if (isApplied(o)) {
      const drained = item.followUps.some((f) => isApplied(f) && f.device === o.device);
      if (!drained) {
        const prev = lastAppliedSeq[o.device];
        if (prev === undefined || item.seq > prev) lastAppliedSeq[o.device] = item.seq;
      }
    }
  }

  const unresolved = minOf([
    ...Object.values(firstUnretained),
    ...(holeMin === null ? [] : [holeMin]),
  ]);
  // Never past an unretained frame; otherwise everything this connection classified is saved.
  const since =
    unresolved !== null ? unresolved - 1n : maxSeen > state.since ? maxSeen : state.since;

  const openGaps = new Set(e.openGaps);
  const gapSince: Record<string, bigint> = {};
  for (const d of openGaps) {
    const prev = state.gapSince[d];
    gapSince[d] = prev === undefined || progress.has(d) ? now : prev;
  }

  const batch: SyncBatch = {
    ...e.parts,
    coupleId: state.coupleId,
    since,
    firstUnretained,
    lastAppliedSeq,
  };
  fx.push({ type: 'commit', batchId: e.batchId, batch });
  return {
    ...state,
    maxSeen,
    holeMin,
    work: {
      stage: 'committing',
      batchId: e.batchId,
      batch,
      retries: 0,
      next: {
        since,
        firstUnretained,
        lastAppliedSeq,
        stoppedStreams: { ...e.stopped },
        gapSince,
        notices,
      },
    },
  };
}

function onCommitDone(state: SyncClientState, batchId: number, fx: Fx): SyncClientState {
  const w = state.work;
  if (w === null || w.stage !== 'committing' || w.batchId !== batchId) return state;
  const n = w.next;
  const connected = RECEIVING.has(state.phase);
  let next: SyncClientState = {
    ...state,
    since: n.since,
    firstUnretained: { ...n.firstUnretained },
    lastAppliedSeq: { ...n.lastAppliedSeq },
    stoppedStreams: { ...n.stoppedStreams },
    gapSince: { ...n.gapSince },
    work: null,
  };
  fx.push({ type: 'cancel_timer', id: COMMIT_RETRY_TIMER });
  next = clear(next, fx, 'storage_failed');

  // A stop is shown once it is saved; a cleared stop clears its notice.
  for (const [device, reason] of Object.entries(n.stoppedStreams)) {
    if (state.stoppedStreams[device] === undefined) {
      next = raise(next, fx, reason === 'equivocation' ? 'equivocation' : 'update_required', {
        device,
      });
    }
  }
  for (const device of Object.keys(state.stoppedStreams)) {
    if (n.stoppedStreams[device] === undefined) {
      next = clear(next, fx, 'equivocation', device);
      next = clear(next, fx, 'update_required', device);
    }
  }
  for (const notice of n.notices) {
    next = raise(
      next,
      fx,
      notice.code,
      notice.device === undefined ? {} : { device: notice.device },
    );
  }

  // The gap watch: a timer per open gap, restarted on progress, dropped when the gap closes.
  for (const d of Object.keys(state.gapSince)) {
    if (n.gapSince[d] === undefined) {
      fx.push({ type: 'cancel_timer', id: GAP_TIMER_PREFIX + d });
      next = clear(next, fx, 'gap', d);
    }
  }
  if (connected) {
    for (const [d, at] of Object.entries(n.gapSince)) {
      if (state.gapSince[d] !== at) {
        fx.push({ type: 'set_timer', id: GAP_TIMER_PREFIX + d, atMs: at + BigInt(GAP_TIMEOUT_MS) });
      }
    }
  }
  return pump(next, fx);
}

function onCommitFailed(
  state: SyncClientState,
  batchId: number,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const w = state.work;
  if (w === null || w.stage !== 'committing' || w.batchId !== batchId) return state;
  const retries = w.retries + 1;
  if (retries <= COMMIT_MAX_RETRIES) {
    // Nothing of this batch is visible: the old state stands and the same commit goes again.
    fx.push({
      type: 'set_timer',
      id: COMMIT_RETRY_TIMER,
      atMs: now + BigInt(COMMIT_RETRY_MS * 2 ** (retries - 1)),
    });
    return { ...state, work: { ...w, retries } };
  }
  // Give up: the driver's memory is ahead of the Store, so it reloads, and the client starts over
  // from the committed cursor.
  fx.push({ type: 'rollback_memory' });
  const dropped = { ...state, work: null };
  const shown = raise(dropped, fx, 'storage_failed');
  if (state.phase === 'stopped' || state.phase === 'halted' || state.phase === 'not_started') {
    return shown;
  }
  return backOff(shown, now, fx, true);
}

function onTimer(state: SyncClientState, id: string, now: bigint, fx: Fx): SyncClientState {
  if (id === RECONNECT_TIMER) {
    return state.phase === 'offline' ? openConnection(state, fx) : state;
  }
  if (id === COMMIT_RETRY_TIMER) {
    const w = state.work;
    if (w !== null && w.stage === 'committing') {
      fx.push({ type: 'commit', batchId: w.batchId, batch: w.batch });
    }
    return state;
  }
  if (id.startsWith(GAP_TIMER_PREFIX)) {
    const device = id.slice(GAP_TIMER_PREFIX.length);
    const since = state.gapSince[device];
    if (!RECEIVING.has(state.phase) || since === undefined) return state;
    if (now < since + BigInt(GAP_TIMEOUT_MS)) return state;
    const shown = raise(state, fx, 'gap', { device });
    // Re-request from that author's last applied op (never later than the committed cursor).
    const from = shown.lastAppliedSeq[device] ?? 0n;
    const nextSince = from < shown.since ? from : shown.since;
    return backOff({ ...shown, nextSince }, now, fx, true);
  }
  return state;
}

function onStreamResumed(state: SyncClientState, device: string, fx: Fx): SyncClientState {
  if (state.stoppedStreams[device] === undefined) return state;
  let next: SyncClientState = {
    ...state,
    stoppedStreams: omit(state.stoppedStreams, device),
    firstUnretained: omit(state.firstUnretained, device),
    work:
      state.work !== null && state.work.stage === 'committing'
        ? {
            ...state.work,
            next: {
              ...state.work.next,
              stoppedStreams: omit(state.work.next.stoppedStreams, device),
              firstUnretained: omit(state.work.next.firstUnretained, device),
            },
          }
        : state.work,
  };
  next = clear(next, fx, 'update_required', device);
  next = clear(next, fx, 'equivocation', device);
  // The frames the stop turned away come again from the committed cursor, which never passed them.
  if (OPEN_PHASES.has(next.phase)) {
    fx.push({ type: 'close_connection', conn: next.conn });
    cancelGapTimers(next, fx);
    return openConnection({ ...next, phase: 'offline' }, fx);
  }
  return next;
}

/** One event in, the next state and the effects out. Never mutates `state` or `event`. */
export function step(state: SyncClientState, event: SyncEvent, now: bigint): SyncStepResult {
  const fx: Fx = [];
  const done = (s: SyncClientState): SyncStepResult => ({ state: s, effects: fx });
  if (typeof now !== 'bigint') throw new Error('now must be bigint');

  if (event.type === 'start') return done(onStart(state, event, now, fx));
  if (state.phase === 'not_started') return done(state);

  // Work that is already running finishes whatever happened to the connection.
  switch (event.type) {
    case 'ops_processed':
      return done(onOpsProcessed(state, event, now, fx));
    case 'commit_done':
      return done(onCommitDone(state, event.batchId, fx));
    case 'commit_failed':
      return done(onCommitFailed(state, event.batchId, now, fx));
    case 'timer_fired':
      if (state.phase === 'stopped' && event.id !== COMMIT_RETRY_TIMER) return done(state);
      return done(onTimer(state, event.id, now, fx));
    default:
      break;
  }
  if (state.phase === 'stopped') return done(state);

  switch (event.type) {
    case 'retry': {
      if (state.phase !== 'offline' && state.phase !== 'halted') return done(state);
      if (state.phase === 'offline') fx.push({ type: 'cancel_timer', id: RECONNECT_TIMER });
      return done(openConnection({ ...state, attempt: 0 }, fx));
    }
    case 'stream_resumed':
      return done(onStreamResumed(state, event.device, fx));
    default:
      break;
  }

  // Everything below belongs to one connection; a late event from an old one is dropped.
  if (event.type === 'connection_opened') {
    if (event.conn !== state.conn || state.phase !== 'opening') return done(state);
    fx.push({
      type: 'send_hello',
      conn: state.conn,
      since: state.connSince,
      proto: SYNC_PROTO,
      epoch: SYNC_EPOCH,
    });
    return done(move(state, { phase: 'hello' }, fx));
  }
  if (event.conn !== state.conn) return done(state);
  switch (event.type) {
    case 'ready':
      return done(onReady(state, event, now, fx));
    case 'ops':
      return done(onOps(state, event.items, now, fx));
    case 'caught_up':
      if (state.phase !== 'catching_up') return done(state);
      return done(pump({ ...state, caughtUpPending: true }, fx));
    case 'space_deleted':
      return done(stopSpace(state, fx, event.deletedAtMs, true));
    case 'closed':
      if (!OPEN_PHASES.has(state.phase)) return done(state);
      return done(onClosed(state, event.reason, now, fx));
    default:
      return done(state);
  }
}
