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
// Task 6 (applying) extends `ProcessedParts`; Task 7 (writing, rollback) is the section below.
//
// Writing and the outbox (sync-client design, "Writing" and "Rollback"; sync protocol 3.4, 5.1).
// The reducer still holds no key. A `write` allocates the next counter and builds the `vv`, then
// asks the driver to seal (`seal_op`, the driver calls `sealOpWith` with `Keys.sign` and a nonce
// from `Random`) and answers `op_sealed`. The sealed wire is committed to the outbox in one
// `commit` (with the counter and hlc), and only after `commit_done` does `send_put` go out: a
// crash between the two resends the retained wire, it never re-seals. The outbox keeps the exact
// wire until its echo returns in an `ops` frame (a frame item whose bytes equal the stored wire
// and that the receiver retained); an `ack` alone deletes nothing, and the echo's removal rides in
// the same commit as the frame batch. One `put` is in flight at a time, in counter order, and only
// while `live` (the catch-up is saved first, so `next = max(local, highest own counter seen
// verified in the log) + 1` sees the whole log). A relay that refuses or stalls is handled per
// code (see `onNack`); one that acks and drops is caught by the missing echo.
// Rollback: `ready.yourLastCounter` below the highest counter the relay acked or we saw verified
// in the log, or `headSeq` below the cursor, resets the cursor to 0 (one commit, then a new
// connection) and re-sends the retained exact wires (outbox, plus the own ops the driver loads
// from the log with `load_own_wires`). A claim of more counters than we ever sent moves nothing
// until those ops verify in the log (they raise `ownSeen`).
//
// The cursor. `since` only moves in a commit, together with the ops it covers. It is "the lowest
// unresolved seq minus 1": it never passes a frame whose item the receiver did not retain
// (`rejected pending_full`, `dropped_bad_sig`, `rejected stream_stopped`, and the version or kind
// `update_required` that leaves the receiver unchanged). A frame that stopped a resumable stream
// counts as that stream's first unretained frame too, so the items the stop dropped from the
// gap buffer come back after a resume. An equivocation stop is final and pins nothing. A
// reconnect always asks from the committed `since`, never from what was received but not saved.

import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { isHlc } from '../hlc';
import type { OpDraft } from '../writer';
import { DecodeError, equalBytes } from './bytes';
import { HDR_LEN, decodeHdr } from './layouts';
import type { Hdr } from './layouts';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  COMMIT_MAX_RETRIES,
  COMMIT_RETRY_MS,
  DELIVERY_STALL_RESENDS,
  ECHO_TIMEOUT_MS,
  GAP_TIMEOUT_MS,
  MAX_PAYLOAD,
  MAX_QUEUED_BATCHES,
  MAX_VV,
  PUT_TIMEOUT_MS,
  OUTAGE_NOTICE_MS,
  QUOTA_BACKOFF_MS,
  RATE_LIMIT_WAIT_MAX_MS,
  SYNC_EPOCH,
  SYNC_PROTO,
} from './limits';
import { isDataOpType } from './model-bridge';
import type { PersistedSync, RelayErrorCode, SyncBatch, SyncCloseReason } from './ports';
import type { ReceiveOutcome, StopReason } from './receive';
import { parseWire } from './seal';

// ---- timers ----

/** The reconnect timer (backoff, a `rate_limited` wait). One at a time. */
export const RECONNECT_TIMER = 'reconnect';
/** The retry timer for a failed commit. One at a time. */
export const COMMIT_RETRY_TIMER = 'commit_retry';
/** The gap timer of one author is `GAP_TIMER_PREFIX` followed by the hex device id. */
export const GAP_TIMER_PREFIX = 'gap:';
/**
 * The outbox timer: the earliest of a relay-ordered wait (`rate_limited`, `quota_full`), a `put`
 * with no `ack`, and an acked op with no echo. One at a time; the reducer re-arms it as needed.
 */
export const OUTBOX_TIMER = 'outbox';

// ---- public types ----

export type SyncStatus = 'offline' | 'connecting' | 'catching_up' | 'live';

/**
 * A closed set. `clock_skew` carries the relay's time, `update_required` (also without a device,
 * for a relay that refuses our envelope version), `equivocation`, `bad_item` and `gap` name a
 * device (hex author id). The write path adds `quota_full` (the relay's daily cap: later ops wait
 * behind the refused one), `write_too_large` (the relay refused an op as too big and it stays at
 * the head of the queue), `write_conflict` (the log holds a different op at a counter our outbox
 * used: the outbox entry is dropped) and `delivery_stalled` (an op was sent again
 * `DELIVERY_STALL_RESENDS` times without an ack or an echo).
 */
export type SyncNoticeCode =
  | 'clock_skew'
  | 'update_required'
  | 'equivocation'
  | 'bad_item'
  | 'gap'
  | 'cannot_reach'
  | 'space_deleted'
  | 'storage_failed'
  | 'quota_full'
  | 'write_too_large'
  | 'write_conflict'
  | 'delivery_stalled';

/** Why a `write` produced no outbox entry. A closed set. */
export type WriteRejectReason =
  'not_started' | 'space_deleted' | 'payload_too_large' | 'invalid_draft' | 'seal_failed';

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
 * `firstUnretained`, `lastAppliedSeq` and the outbox changes (an echo removes its entry) itself,
 * so a driver cannot persist a cursor or touch the outbox and the local counter on its own.
 */
export type ProcessedParts = Omit<
  SyncBatch,
  'coupleId' | 'since' | 'firstUnretained' | 'lastAppliedSeq' | 'outbox' | 'localCounter'
>;

/** Where an outbox entry stands on the current connection. */
export type OutboxStatus =
  /** Not sent on this connection (or to be sent again). */
  | 'pending'
  /** A `put` is out; no `ack` or `nack` yet. */
  | 'inflight'
  /** The relay accepted it (`ack`, or `counter_gap` with `expected` above it); awaiting its echo. */
  | 'sent';

/**
 * An own op sealed and waiting for its echo. `persisted` is false for a wire the driver loaded
 * from the log after a relay rollback: the log is its retained copy, so nothing is stored for it.
 */
export type OutboxEntry = {
  readonly counter: bigint;
  /** The exact sealed wire. Never re-sealed. */
  readonly wire: Uint8Array;
  readonly persisted: boolean;
  readonly status: OutboxStatus;
  /** When it became `inflight` (put sent) or `sent` (acked), in ms. */
  readonly at: bigint;
  /** When a put of it was first sent in this run (ms), or 0 if none was. Cleared by a log re-read. */
  readonly firstSentAt: bigint;
  /** Times it was sent again for a missing ack or echo. */
  readonly resends: number;
};

/** A write that was accepted and waits for its turn to be sealed. */
type QueuedWrite = {
  readonly id: number;
  readonly opType: number;
  readonly hlc: bigint;
  readonly payload: Uint8Array;
};

type Hold = {
  readonly untilMs: bigint;
  readonly reason: 'rate_limited' | 'quota_full' | 'error';
};

/** A `load_own_wires` that has not been answered. */
type WiresRequest = { readonly reqId: number; readonly after: bigint; readonly upTo: bigint };

/** What `onOps` found out about one frame item before the receiver saw it. */
type OwnItem = { readonly counter: bigint; readonly echo: boolean };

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
  readonly hlc: bigint;
  readonly ownSeen: bigint;
  readonly ackedHigh: bigint;
  readonly applied: Readonly<Record<string, bigint>>;
  /** Counters this commit removes from the outbox (echoed, or dropped as conflicting). */
  readonly gone: readonly bigint[];
};

type Work =
  | {
      readonly stage: 'processing';
      readonly batchId: number;
      readonly seqs: readonly bigint[];
      /** Per item: our own op in the header (and whether its bytes equal an outbox wire), or null. */
      readonly own: readonly (OwnItem | null)[];
    }
  | {
      readonly stage: 'committing';
      readonly batchId: number;
      readonly batch: SyncBatch;
      readonly next: Next;
      readonly retries: number;
      /** A cursor reset: open a fresh connection once it is saved. */
      readonly reconnect: boolean;
    }
  /** The driver is sealing `write` at `counter`. */
  | { readonly stage: 'sealing'; readonly write: QueuedWrite; readonly counter: bigint }
  | {
      readonly stage: 'write_committing';
      readonly batchId: number;
      readonly opId: number;
      readonly batch: SyncBatch;
      readonly counter: bigint;
      readonly wire: Uint8Array;
      readonly hlc: bigint;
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
  /**
   * When the current run of failed connection attempts began (a `network`, `bad_request` or `ended`
   * close, or an open that failed), or null. Cleared by `ready`. Memory only: a launch starts again.
   * After `OUTAGE_NOTICE_MS` of it the app shows `cannot_reach`; unlike `unreachable` it never counts
   * toward the end of a space.
   */
  readonly outageSinceMs: bigint | null;
  readonly halt: 'clock_skew' | 'unsupported_version' | null;
  /** The relay's `ready` for the current connection. */
  readonly ready: SyncReady | null;
  /** `ready.headSeq` was below the committed cursor: a relay rollback. Task 7 acts on it. */
  readonly rollbackSuspected: boolean;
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
  // The write path.
  /** Our device id, lowercase hex (from `start`). Writes are refused without it. */
  readonly selfDevice: string | null;
  /** The highest counter allocated and committed (`PersistedSync.localCounter`). */
  readonly localCounter: bigint;
  /** The last hlc value committed (`PersistedSync.hlc`). */
  readonly hlcValue: bigint;
  /** Hex author id to the highest counter applied or consumed for it; the source of `vv`. Committed. */
  readonly appliedCounters: Readonly<Record<string, bigint>>;
  /** The highest own counter seen verified in the log (the receiver applied or consumed it). Committed. */
  readonly ownSeen: bigint;
  /** The highest own counter the relay is known to hold (acked, or echoed). In memory. */
  readonly ackedHigh: bigint;
  /** Own ops sealed and committed, awaiting their echo, ascending by counter. */
  readonly outbox: readonly OutboxEntry[];
  readonly writeQueue: readonly QueuedWrite[];
  /** The relay told us to wait (`rate_limited`, `quota_full`) or a put failed. */
  readonly hold: Hold | null;
  /** The head of the queue was refused for good on this connection; retried on the next one. */
  readonly blocked: 'too_large' | 'unsupported_version' | null;
  /** Failed puts since the last ack; the backoff exponent for a refusal that gives no wait. */
  readonly putFailures: number;
  /** When the outbox timer is set for, or null. */
  readonly outboxTimerAt: bigint | null;
  /** A rollback was found and the cursor reset is waiting for its commit. */
  readonly resetPending: boolean;
  /**
   * The log was re-read from 0 because a renumbered log hid our echo (see `onNack`). Set once, so a
   * lying relay cannot make the client loop; cleared when an echo removes an outbox entry.
   */
  readonly logRereadDone: boolean;
  readonly wiresReq: WiresRequest | null;
  /** `load_own_wires` was already asked on this connection (once per connection). */
  readonly wiresRequested: boolean;
  readonly nextReqId: number;
  /** `stream_resumed` events that arrived while a batch was being processed; applied after its commit. */
  readonly pendingResumes: readonly string[];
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
      /** Our device id, lowercase hex. Without it every `write` is rejected. */
      selfDevice?: string;
      /**
       * The loaded receiver's `applied` (hex device id to the highest counter applied or consumed).
       * It seeds the `vv` and the highest own counter seen verified in the log.
       */
      applied?: Readonly<Record<string, bigint>>;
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
  /**
   * The relay says the couple left. The frame has no `leave_sig`, so it is only a hint: the client
   * reconnects through the backoff and counts it like a `not_found` handshake.
   */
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
  | { type: 'retry' }
  /**
   * The app wrote something. `id` is the caller's, unique per write; it comes back on
   * `seal_op`, `write_committed` and `write_rejected`. The draft is not kept as given.
   */
  | { type: 'write'; id: number; draft: OpDraft }
  /** The answer to `seal_op`: the exact sealed wire. */
  | { type: 'op_sealed'; opId: number; wire: Uint8Array }
  /** The driver could not seal (a key or entropy fault). The write is dropped, its counter freed. */
  | { type: 'seal_failed'; opId: number }
  /** The relay accepted a `put` (also a repeat of one it already holds). */
  | { type: 'ack'; conn: number; id: string; seq: bigint }
  /** The relay refused a `put`; `id` is absent when it could not read one. */
  | {
      type: 'nack';
      conn: number;
      id?: string;
      code: RelayErrorCode;
      retryAfterMs?: number;
      expected?: bigint;
    }
  /** The answer to `load_own_wires`: our own ops from the log with their exact wires. */
  | {
      type: 'own_wires_loaded';
      reqId: number;
      wires: readonly { readonly counter: bigint; readonly wire: Uint8Array }[];
    }
  /** The Store could not read them; the client reconnects and asks again at the next `ready`. */
  | { type: 'own_wires_failed'; reqId: number };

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
  /**
   * Seal one op: `sealOpWith({ coupleKey, coupleId, deviceId: self, counter, hlc, opType, flags,
   * vv (device ids as bytes), payload, nonce: Random 24 bytes }, Keys.sign)`, then answer
   * `op_sealed { opId, wire }` (or `seal_failed`). `vv` holds hex device ids.
   */
  | {
      type: 'seal_op';
      opId: number;
      counter: bigint;
      hlc: bigint;
      opType: number;
      flags: number;
      vv: readonly { device: string; counter: bigint }[];
      payload: Uint8Array;
    }
  /** The sealed op is in the Store (outbox): apply it to the model now, with this counter. */
  | { type: 'write_committed'; opId: number; counter: bigint }
  | { type: 'write_rejected'; opId: number; reason: WriteRejectReason }
  /** `connection.put(id, wire)` with the exact wire; the answer is an `ack` or `nack` event. */
  | { type: 'send_put'; conn: number; id: string; wire: Uint8Array }
  /**
   * Read our own ops with a counter above `after` and up to `upTo` from the Store's log
   * (`loadSync` ops of this device) and answer `own_wires_loaded` with their exact wires.
   */
  | { type: 'load_own_wires'; reqId: number; after: bigint; upTo: bigint }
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
    outageSinceMs: null,
    halt: null,
    ready: null,
    rollbackSuspected: false,
    connSince: 0n,
    lastFrameSeq: 0n,
    maxSeen: 0n,
    holeMin: null,
    caughtUpPending: false,
    queue: [],
    work: null,
    nextBatchId: 1,
    selfDevice: null,
    localCounter: 0n,
    hlcValue: 0n,
    appliedCounters: {},
    ownSeen: 0n,
    ackedHigh: 0n,
    outbox: [],
    writeQueue: [],
    hold: null,
    blocked: null,
    putFailures: 0,
    outboxTimerAt: null,
    resetPending: false,
    logRereadDone: false,
    wiresReq: null,
    wiresRequested: false,
    nextReqId: 1,
    pendingResumes: [],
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

const maxOf = (a: bigint, b: bigint): bigint => (a > b ? a : b);

/** The header of a wire, or null when it is too short or does not decode. */
function headerOf(wire: Uint8Array): Hdr | null {
  if (wire.length < HDR_LEN) return null;
  try {
    return decodeHdr(wire.subarray(0, HDR_LEN));
  } catch (e) {
    if (e instanceof DecodeError) return null;
    throw e;
  }
}

/** Inserts keeping ascending counter order; an existing counter is replaced. */
function withEntry(outbox: readonly OutboxEntry[], entry: OutboxEntry): OutboxEntry[] {
  return [...outbox.filter((o) => o.counter !== entry.counter), entry].sort((a, b) =>
    a.counter < b.counter ? -1 : a.counter > b.counter ? 1 : 0,
  );
}

/** Applies a patch to the entry at `counter`. */
function patchEntry(
  outbox: readonly OutboxEntry[],
  counter: bigint,
  patch: Partial<OutboxEntry>,
): OutboxEntry[] {
  return outbox.map((o) => (o.counter === counter ? { ...o, ...patch } : o));
}

/** The highest counter this device may have used: nothing allocated may reuse one of these. */
function counterFloor(state: SyncClientState): bigint {
  let top = maxOf(state.localCounter, state.ownSeen);
  for (const o of state.outbox) top = maxOf(top, o.counter);
  return top;
}

/**
 * The highest own counter that may exist: what the driver passes to the receiver as
 * `highestSentCounter` (an op of the partner whose `vv` names more of ours than this is a bad
 * item). It includes counters seen verified in the log, so a Store that lost commits does not
 * make the partner's ops look forged.
 */
export function highestSentCounter(state: SyncClientState): bigint {
  return counterFloor(state);
}

/**
 * The `vv` of a new op: the highest counters we applied for the other devices (at most `MAX_VV`,
 * highest first). Only counters the receiver verified, so the partner's own check (our entry for
 * it is at most what it sent) holds. Lower is always safe, so the committed map is enough.
 */
function vvOf(state: SyncClientState): { device: string; counter: bigint }[] {
  return Object.entries(state.appliedCounters)
    .filter(([device, counter]) => device !== state.selfDevice && counter > 0n)
    .sort(([da, ca], [db, cb]) => (ca === cb ? (da < db ? -1 : 1) : ca > cb ? -1 : 1))
    .slice(0, MAX_VV)
    .map(([device, counter]) => ({ device, counter }));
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
function stopSpace(state: SyncClientState, fx: Fx): SyncClientState {
  cancelGapTimers(state, fx);
  fx.push({ type: 'cancel_timer', id: RECONNECT_TIMER });
  // Writes that never reached the outbox are told so; the sealed ones stay in the Store.
  for (const w of state.writeQueue) {
    fx.push({ type: 'write_rejected', opId: w.id, reason: 'space_deleted' });
  }
  const next = move(
    state,
    {
      phase: 'stopped',
      queue: [],
      writeQueue: [],
      caughtUpPending: false,
      ready: null,
      resetPending: false,
      wiresReq: null,
    },
    fx,
  );
  return raise(next, fx, 'space_deleted');
}

/** Our own op in a frame item's header, and whether its bytes equal a stored wire. */
function ownItemOf(state: SyncClientState, env: Uint8Array): OwnItem | null {
  if (state.selfDevice === null) return null;
  const hdr = headerOf(env);
  if (hdr === null || bytesToHex(hdr.deviceId) !== state.selfDevice) return null;
  const echo = state.outbox.some((o) => o.counter === hdr.counter && equalBytes(o.wire, env));
  return { counter: hdr.counter, echo };
}

/** Sends the next op if nothing stops it: live, saved, no wait, nothing in flight. One at a time. */
function flush(state: SyncClientState, now: bigint, fx: Fx): SyncClientState {
  if (state.phase !== 'live' || state.wiresReq !== null || state.blocked !== null) return state;
  let s = state;
  if (s.hold !== null) {
    if (s.hold.untilMs > now) return s;
    s = { ...s, hold: null };
  }
  if (s.outbox.some((o) => o.status === 'inflight')) return s;
  const next = s.outbox.find((o) => o.status === 'pending');
  if (next === undefined) return s;
  fx.push({ type: 'send_put', conn: s.conn, id: String(next.counter), wire: next.wire.slice() });
  return {
    ...s,
    outbox: patchEntry(s.outbox, next.counter, {
      status: 'inflight',
      at: now,
      firstSentAt: next.firstSentAt === 0n ? now : next.firstSentAt,
    }),
  };
}

/** The first thing a free worker does: save a cursor reset, seal a write, process a batch. */
function startWork(state: SyncClientState, fx: Fx): SyncClientState {
  if (state.resetPending) {
    // A relay rollback: forget where the old relay's numbers stood. The retained wires and the
    // receiver state are untouched; every frame comes again from seq 0 and dedupes.
    const batchId = state.nextBatchId;
    const batch: SyncBatch = {
      coupleId: state.coupleId,
      since: 0n,
      firstUnretained: {},
      lastAppliedSeq: {},
    };
    fx.push({ type: 'commit', batchId, batch });
    return {
      ...state,
      resetPending: false,
      nextBatchId: batchId + 1,
      work: {
        stage: 'committing',
        batchId,
        batch,
        retries: 0,
        reconnect: true,
        next: {
          since: 0n,
          firstUnretained: {},
          lastAppliedSeq: {},
          stoppedStreams: state.stoppedStreams,
          gapSince: state.gapSince,
          notices: [],
          hlc: state.hlcValue,
          ownSeen: state.ownSeen,
          ackedHigh: state.ackedHigh,
          applied: state.appliedCounters,
          gone: [],
        },
      },
    };
  }
  const write = state.writeQueue[0];
  if (write !== undefined) {
    // The counter is read from committed state only, so a write that never commits leaves no hole.
    const counter = counterFloor(state) + 1n;
    fx.push({
      type: 'seal_op',
      opId: write.id,
      counter,
      hlc: write.hlc,
      opType: write.opType,
      flags: 0,
      vv: vvOf(state),
      payload: write.payload.slice(),
    });
    return {
      ...state,
      writeQueue: state.writeQueue.slice(1),
      work: { stage: 'sealing', write, counter },
    };
  }
  const first = state.queue[0];
  if (first !== undefined && RECEIVING.has(state.phase)) {
    const batchId = state.nextBatchId;
    fx.push({ type: 'process_ops', batchId, items: first });
    return {
      ...state,
      queue: state.queue.slice(1),
      nextBatchId: batchId + 1,
      work: {
        stage: 'processing',
        batchId,
        seqs: first.map((i) => i.seq),
        own: first.map((i) => ownItemOf(state, i.env)),
      },
    };
  }
  return state;
}

/**
 * Starts the next piece of work, goes live once catch-up is fully saved, and sends the next op
 * if the client is live.
 */
function pump(state: SyncClientState, now: bigint, fx: Fx): SyncClientState {
  let s = state;
  if (s.work === null) {
    s = startWork(s, fx);
    if (s.work === null && s.caughtUpPending && s.queue.length === 0 && s.phase === 'catching_up') {
      const live = move(s, { phase: 'live', caughtUpPending: false }, fx);
      // A clean catch-up ends the failure streak; an open gap means the session is not clean yet.
      s = Object.keys(live.gapSince).length === 0 ? { ...live, attempt: 0 } : live;
    }
  }
  return flush(s, now, fx);
}

/** The next moment the outbox needs the clock, or null. Only a live connection sends. */
function outboxDeadline(state: SyncClientState): bigint | null {
  if (state.phase !== 'live') return null;
  let at: bigint | null = null;
  const take = (t: bigint) => {
    if (at === null || t < at) at = t;
  };
  if (state.hold !== null) take(state.hold.untilMs);
  for (const o of state.outbox) {
    if (o.status === 'inflight') take(o.at + BigInt(PUT_TIMEOUT_MS));
    if (o.status === 'sent') take(o.at + BigInt(ECHO_TIMEOUT_MS));
  }
  return at;
}

/** After every step: show or clear the stall notice, and keep the outbox timer in step. */
function settle(state: SyncClientState, fx: Fx): SyncClientState {
  let s = state;
  const stalled = s.outbox.some((o) => o.resends >= DELIVERY_STALL_RESENDS);
  s = stalled ? raise(s, fx, 'delivery_stalled') : clear(s, fx, 'delivery_stalled');
  const at = outboxDeadline(s);
  if (at === s.outboxTimerAt) return s;
  fx.push(
    at === null
      ? { type: 'cancel_timer', id: OUTBOX_TIMER }
      : { type: 'set_timer', id: OUTBOX_TIMER, atMs: at },
  );
  return { ...s, outboxTimerAt: at };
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
  const selfDevice = e.selfDevice ?? null;
  const appliedCounters = { ...(e.applied ?? {}) };
  let outbox: OutboxEntry[] = [];
  // An entry marked echoed is already done; only the ones still waiting for their echo are kept.
  for (const o of p?.outbox ?? []) {
    if (o.echoed) continue;
    outbox = withEntry(outbox, {
      counter: o.counter,
      wire: o.wire.slice(),
      persisted: true,
      status: 'pending',
      at: 0n,
      firstSentAt: 0n,
      resends: 0,
    });
  }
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
    selfDevice,
    localCounter: p?.localCounter ?? 0n,
    hlcValue: p?.hlc ?? 0n,
    appliedCounters,
    ownSeen: selfDevice === null ? 0n : (appliedCounters[selfDevice] ?? 0n),
    outbox,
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

/** Counts one refused handshake (or its stand-in) toward the end-of-space record and shows `cannot_reach`. */
function countUnreachable(
  state: SyncClientState,
  kind: 'not_found' | 'unauthenticated',
  now: bigint,
  fx: Fx,
): SyncClientState {
  fx.push({ type: 'unreachable_attempt', kind, atMs: now });
  const unreachable = {
    sinceMs: state.unreachable?.sinceMs ?? now,
    attempts: (state.unreachable?.attempts ?? 0) + 1,
  };
  return raise({ ...state, unreachable }, fx, 'cannot_reach');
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
      return stopSpace(state, fx);
    case 'not_found':
    case 'unauthenticated':
      // One of these alone never ends a space (sync protocol 5.2): count it, show it, keep trying.
      return backOff(countUnreachable(state, reason.kind, now, fx), now, fx, false);
    case 'bad_request':
    case 'ended':
    case 'network':
      return backOff(countOutage(state, now, fx), now, fx, false);
  }
}

/** One failed attempt of a plain outage: the hour is counted from the first one since the last `ready`. */
function countOutage(state: SyncClientState, now: bigint, fx: Fx): SyncClientState {
  const since = state.outageSinceMs ?? now;
  const next = { ...state, outageSinceMs: since };
  return now - since >= BigInt(OUTAGE_NOTICE_MS) ? raise(next, fx, 'cannot_reach') : next;
}

function onReady(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'ready' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  if (state.phase !== 'hello') return state;
  let next = move(state, { phase: 'catching_up' }, fx);
  // Rollback: the relay's head is below our cursor, or it holds fewer of our counters than the
  // highest it acked or we saw verified in the log. A claim of MORE counters than we know of is
  // not a rollback and moves nothing here: it only counts once those ops verify in the log.
  const sentHigh = maxOf(state.ownSeen, state.ackedHigh);
  const behind = e.yourLastCounter < sentHigh;
  const rollback = e.headSeq < state.since || behind;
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
    // A new connection: whatever was sent on the old one is sent again after the catch-up (the
    // echoes in the catch-up remove the ones the relay really holds first). A refusal that
    // blocked the head is tried once more.
    outbox: next.outbox.map((o) => (o.status === 'pending' ? o : { ...o, status: 'pending' })),
    blocked: null,
    wiresReq: null,
    wiresRequested: false,
  };
  next = clear(next, fx, 'clock_skew');
  next = clear(next, fx, 'cannot_reach');
  next = { ...next, outageSinceMs: null };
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
  next = { ...next, gapSince };
  if (!rollback) return next;

  const clean =
    state.connSince === 0n &&
    state.since === 0n &&
    Object.keys(state.firstUnretained).length === 0 &&
    Object.keys(state.lastAppliedSeq).length === 0;
  if (!clean) {
    // Reset the cursor (one commit), then catch up again from the start on a fresh connection.
    // Nothing is sent from this one: the wires go out after the new catch-up.
    fx.push({ type: 'close_connection', conn: next.conn });
    cancelGapTimers(next, fx);
    return pump(
      move(
        next,
        { phase: 'offline', queue: [], caughtUpPending: false, ready: null, resetPending: true },
        fx,
      ),
      now,
      fx,
    );
  }
  // The retained wires of the ops the relay lacks, past its counter and up to what we saw in the log
  // (the outbox holds the ones after that). They are re-sent exactly as sealed.
  if (behind && state.ownSeen > e.yourLastCounter) {
    return requestWires(next, e.yourLastCounter, state.ownSeen, fx);
  }
  return next;
}

/** Asks the driver for our own ops with counters in (`after`, `upTo`]. Once per connection. */
function requestWires(
  state: SyncClientState,
  after: bigint,
  upTo: bigint,
  fx: Fx,
): SyncClientState {
  if (state.wiresRequested || state.wiresReq !== null) return state;
  const reqId = state.nextReqId;
  fx.push({ type: 'load_own_wires', reqId, after, upTo });
  return {
    ...state,
    wiresReq: { reqId, after, upTo },
    wiresRequested: true,
    nextReqId: reqId + 1,
  };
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
  return pump(queued, now, fx);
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
  // The write path: counters the receiver verified, and what that does to the outbox.
  const applied: Record<string, bigint> = { ...state.appliedCounters };
  let ownSeen = state.ownSeen;
  let ackedHigh = state.ackedHigh;
  const echoed = new Set<bigint>();
  const conflicts = new Set<bigint>();

  for (const [i, item] of e.items.entries()) {
    if (item.seq > maxSeen) maxSeen = item.seq;
    const c = classify(item, e.stopped);
    const own = w.own[i] ?? null;
    if (own !== null) {
      if (own.echo) {
        // Our exact wire came back. It counts only when the receiver kept the item (applied,
        // buffered, parked, consumed): a frame it dropped or turned away will come again.
        if (c.kind === 'ok') {
          echoed.add(own.counter);
          ackedHigh = maxOf(ackedHigh, own.counter);
        }
      } else if (
        isVerifiedOwn(item.outcome, state.selfDevice, own.counter) &&
        state.outbox.some((o) => o.counter === own.counter)
      ) {
        // The log holds a different op at a counter our outbox used (a Store that lost commits):
        // the entry can never be accepted, so it is dropped and the user is told.
        conflicts.add(own.counter);
        note({ code: 'write_conflict' });
      }
    }
    for (const o of [item.outcome, ...item.followUps]) {
      const v = verifiedOf(o);
      if (v === null) continue;
      if (v.fresh) applied[v.device] = maxOf(applied[v.device] ?? 0n, v.counter);
      if (v.device === state.selfDevice) ownSeen = maxOf(ownSeen, v.counter);
    }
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

  const gone = [...new Set([...echoed, ...conflicts])];
  // The driver's parts never carry the outbox or the local counter (the type omits them; a
  // driver that sends them anyway is not obeyed). The clock never goes backwards.
  const { outbox: _outbox, localCounter: _localCounter, ...parts } = e.parts as SyncBatch;
  void _outbox;
  void _localCounter;
  const hlc = parts.hlc === undefined ? state.hlcValue : maxOf(parts.hlc, state.hlcValue);
  const batch: SyncBatch = {
    ...parts,
    coupleId: state.coupleId,
    since,
    firstUnretained,
    lastAppliedSeq,
    ...(parts.hlc === undefined ? {} : { hlc }),
    ...(gone.length === 0
      ? {}
      : {
          outbox: {
            ...(echoed.size === 0 ? {} : { echoed: [...echoed] }),
            remove: gone,
          },
        }),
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
        hlc,
        ownSeen,
        ackedHigh,
        applied,
        gone,
      },
      reconnect: false,
    },
  };
}

/**
 * The author and counter of an outcome that the receiver verified (signature and counter order)
 * and took in: applied, consumed or skipped (`fresh`), or already applied (a duplicate). The
 * counters of these are the "applied" counters of the `vv`, and our own are "seen verified in the
 * log". Buffered, parked, dropped and stopped items verify nothing yet.
 */
function verifiedOf(o: ReceiveOutcome): { device: string; counter: bigint; fresh: boolean } | null {
  switch (o.type) {
    case 'applied':
    case 'hlc_flagged':
    case 'consumed_bad_item':
    case 'skipped_unknown_type':
      return { device: o.device, counter: o.counter, fresh: true };
    case 'duplicate':
      return { device: o.device, counter: o.counter, fresh: false };
    default:
      return null;
  }
}

/** Did the receiver verify our own op at `counter` (applied, consumed or already applied)? */
function isVerifiedOwn(o: ReceiveOutcome, self: string | null, counter: bigint): boolean {
  const v = verifiedOf(o);
  return v !== null && self !== null && v.device === self && v.counter === counter;
}

function onCommitDone(
  state: SyncClientState,
  batchId: number,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const w = state.work;
  if (w === null) return state;
  if (w.stage === 'write_committing' && w.batchId === batchId)
    return onWriteCommitted(state, w, now, fx);
  if (w.stage !== 'committing' || w.batchId !== batchId) return state;
  const n = w.next;
  const connected = RECEIVING.has(state.phase);
  let next: SyncClientState = {
    ...state,
    since: n.since,
    firstUnretained: { ...n.firstUnretained },
    lastAppliedSeq: { ...n.lastAppliedSeq },
    stoppedStreams: { ...n.stoppedStreams },
    gapSince: { ...n.gapSince },
    hlcValue: n.hlc,
    ownSeen: n.ownSeen,
    ackedHigh: n.ackedHigh,
    appliedCounters: { ...n.applied },
    outbox:
      n.gone.length === 0 ? state.outbox : state.outbox.filter((o) => !n.gone.includes(o.counter)),
    // An echo is progress: a later renumbered log is handled again.
    logRereadDone: n.gone.length > 0 ? false : state.logRereadDone,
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
  next = applyPendingResumes(next, fx);
  if (w.reconnect) {
    // The cursor reset is saved: a fresh connection asks from the start.
    if (OPEN_PHASES.has(next.phase)) fx.push({ type: 'close_connection', conn: next.conn });
    fx.push({ type: 'cancel_timer', id: RECONNECT_TIMER });
    return openConnection({ ...next, phase: 'offline', nextSince: null }, fx);
  }
  return pump(next, now, fx);
}

function onCommitFailed(
  state: SyncClientState,
  batchId: number,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const w = state.work;
  if (w !== null && w.stage === 'write_committing' && w.batchId === batchId) {
    // The sealed op cannot be lost (it has a counter and the app has shown it): keep trying with
    // a growing wait, show the failure once, and send nothing until it is saved.
    const retries = w.retries + 1;
    fx.push({
      type: 'set_timer',
      id: COMMIT_RETRY_TIMER,
      atMs:
        now + BigInt(Math.min(BACKOFF_CAP_MS, COMMIT_RETRY_MS * 2 ** Math.min(retries - 1, 30))),
    });
    const shown = retries > COMMIT_MAX_RETRIES ? raise(state, fx, 'storage_failed') : state;
    return { ...shown, work: { ...w, retries } };
  }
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
  const dropped = applyPendingResumes({ ...state, work: null, resetPending: false }, fx);
  const shown = raise(dropped, fx, 'storage_failed');
  if (state.phase === 'stopped' || state.phase === 'halted' || state.phase === 'not_started') {
    return shown;
  }
  return backOff(shown, now, fx, true);
}

/** `stream_resumed` events held while a batch was processed apply once it is saved (or dropped). */
function applyPendingResumes(state: SyncClientState, fx: Fx): SyncClientState {
  let next: SyncClientState = { ...state, pendingResumes: [] };
  for (const device of state.pendingResumes) next = onStreamResumed(next, device, fx);
  return next;
}

function onTimer(state: SyncClientState, id: string, now: bigint, fx: Fx): SyncClientState {
  if (id === RECONNECT_TIMER) {
    // A cursor reset in progress opens its own connection once it is saved.
    const resetting =
      state.resetPending || (state.work?.stage === 'committing' && state.work.reconnect);
    return state.phase === 'offline' && !resetting ? openConnection(state, fx) : state;
  }
  if (id === COMMIT_RETRY_TIMER) {
    const w = state.work;
    if (w !== null && (w.stage === 'committing' || w.stage === 'write_committing')) {
      fx.push({ type: 'commit', batchId: w.batchId, batch: w.batch });
    }
    return state;
  }
  if (id === OUTBOX_TIMER) {
    return onOutboxTimer({ ...state, outboxTimerAt: null }, now, fx);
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
  // A batch is being processed: its answer was built before this resume and would pin the stop
  // again. Hold the resume until that batch is saved, then apply it.
  if (state.work !== null && state.work.stage === 'processing') {
    return state.pendingResumes.includes(device)
      ? state
      : { ...state, pendingResumes: [...state.pendingResumes, device] };
  }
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

// ---- the write path ----

function onWrite(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'write' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const reject = (reason: WriteRejectReason): SyncClientState => {
    fx.push({ type: 'write_rejected', opId: e.id, reason });
    return state;
  };
  if (state.phase === 'not_started' || state.selfDevice === null) return reject('not_started');
  if (state.phase === 'stopped') return reject('space_deleted');
  const d = e.draft;
  if (
    !Number.isInteger(d.type) ||
    !isDataOpType(d.type) ||
    !isHlc(d.hlc) ||
    typeof d.payload !== 'object' ||
    d.payload === null
  ) {
    return reject('invalid_draft');
  }
  let text: string | undefined;
  try {
    text = JSON.stringify(d.payload);
  } catch {
    return reject('invalid_draft');
  }
  if (typeof text !== 'string') return reject('invalid_draft');
  // The bytes are fixed now, so a draft the app changes later cannot change what is sealed.
  const payload = utf8ToBytes(text);
  if (payload.length > MAX_PAYLOAD) return reject('payload_too_large');
  const queued: QueuedWrite = { id: e.id, opType: d.type, hlc: d.hlc, payload };
  return pump({ ...state, writeQueue: [...state.writeQueue, queued] }, now, fx);
}

function onOpSealed(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'op_sealed' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const w = state.work;
  if (w === null || w.stage !== 'sealing' || w.write.id !== e.opId) return state;
  const free: SyncClientState = { ...state, work: null };
  if (state.phase === 'stopped') {
    fx.push({ type: 'write_rejected', opId: e.opId, reason: 'space_deleted' });
    return free;
  }
  // The driver's wire must be an op of ours at the counter we asked for, in one envelope.
  let ours = false;
  try {
    const parsed = parseWire(e.wire);
    ours = bytesToHex(parsed.hdr.deviceId) === state.selfDevice && parsed.hdr.counter === w.counter;
  } catch (err) {
    if (!(err instanceof DecodeError)) throw err;
  }
  if (!ours) {
    fx.push({ type: 'write_rejected', opId: e.opId, reason: 'seal_failed' });
    return pump(free, now, fx);
  }
  const hlc = maxOf(state.hlcValue, w.write.hlc);
  const batchId = state.nextBatchId;
  // Everything the Store must hold before a put: the exact wire, the counter, the clock.
  const batch: SyncBatch = {
    coupleId: state.coupleId,
    outbox: { add: [{ counter: w.counter, wire: e.wire.slice() }] },
    localCounter: w.counter,
    hlc,
  };
  fx.push({ type: 'commit', batchId, batch });
  return {
    ...state,
    nextBatchId: batchId + 1,
    work: {
      stage: 'write_committing',
      batchId,
      opId: e.opId,
      batch,
      counter: w.counter,
      wire: e.wire.slice(),
      hlc,
      retries: 0,
    },
  };
}

function onSealFailed(state: SyncClientState, opId: number, now: bigint, fx: Fx): SyncClientState {
  const w = state.work;
  if (w === null || w.stage !== 'sealing' || w.write.id !== opId) return state;
  fx.push({ type: 'write_rejected', opId, reason: 'seal_failed' });
  return pump({ ...state, work: null }, now, fx);
}

function onWriteCommitted(
  state: SyncClientState,
  w: Extract<Work, { stage: 'write_committing' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  fx.push({ type: 'cancel_timer', id: COMMIT_RETRY_TIMER });
  let next: SyncClientState = {
    ...state,
    work: null,
    localCounter: maxOf(state.localCounter, w.counter),
    hlcValue: maxOf(state.hlcValue, w.hlc),
    outbox: withEntry(state.outbox, {
      counter: w.counter,
      wire: w.wire,
      persisted: true,
      status: 'pending',
      at: 0n,
      firstSentAt: 0n,
      resends: 0,
    }),
  };
  next = clear(next, fx, 'storage_failed');
  fx.push({ type: 'write_committed', opId: w.opId, counter: w.counter });
  return pump(next, now, fx);
}

/** Clears what an accepted put proves is no longer true. */
function accepted(state: SyncClientState, fx: Fx): SyncClientState {
  let next: SyncClientState = { ...state, putFailures: 0, hold: null, blocked: null };
  next = clear(next, fx, 'quota_full');
  next = clear(next, fx, 'write_too_large');
  return clear(next, fx, 'update_required');
}

function onAck(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'ack' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  if (!RECEIVING.has(state.phase)) return state;
  const entry = state.outbox.find((o) => String(o.counter) === e.id);
  if (entry === undefined) return state;
  const next = entry.status === 'sent' ? state : markSent(state, entry, now);
  return flush(accepted(next, fx), now, fx);
}

/** The relay holds this op: it waits for its echo. Nothing is deleted. */
function markSent(state: SyncClientState, entry: OutboxEntry, now: bigint): SyncClientState {
  return {
    ...state,
    outbox: patchEntry(state.outbox, entry.counter, { status: 'sent', at: now }),
    ackedHigh: maxOf(state.ackedHigh, entry.counter),
  };
}

function onNack(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'nack' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  if (!RECEIVING.has(state.phase)) return state;
  // One put is in flight, so a nack without an id can only be for it.
  const target =
    e.id === undefined
      ? state.outbox.find((o) => o.status === 'inflight')
      : state.outbox.find((o) => String(o.counter) === e.id);
  if (target === undefined || target.status !== 'inflight') return state;
  const back = (extra: Partial<SyncClientState> = {}): SyncClientState => ({
    ...state,
    outbox: patchEntry(state.outbox, target.counter, { status: 'pending' }),
    ...extra,
  });
  /** A refusal that gives no wait: ask again after a growing delay, never in a tight loop. */
  const failed = (): SyncClientState => {
    const putFailures = state.putFailures + 1;
    return back({
      putFailures,
      hold: { untilMs: now + BigInt(backoffMs(putFailures - 1)), reason: 'error' },
    });
  };

  switch (e.code) {
    case 'counter_gap': {
      const expected = e.expected;
      if (expected === undefined || expected === target.counter) return flush(failed(), now, fx);
      if (expected > target.counter) {
        // The relay already holds this counter: an ack for sending purposes. The op stays in the
        // outbox until its echo returns.
        if (renumbered(state, target, now)) return rereadLog(state, now, fx);
        return flush(accepted(markSent(state, target, now), fx), now, fx);
      }
      // The relay is behind: send again from `expected`, in order, exactly as sealed. A wire that
      // is no longer in the outbox is in the log (we saw it echoed): ask for it.
      let next = failed();
      next = {
        ...next,
        outbox: next.outbox.map((o) =>
          o.counter >= expected
            ? {
                ...o,
                status: 'pending',
                resends: o.counter === target.counter ? o.resends + 1 : o.resends,
              }
            : o,
        ),
        // `failed` backs off; the first few are not worth waiting for.
        hold: next.putFailures > 3 ? next.hold : null,
      };
      if (!next.outbox.some((o) => o.counter === expected) && expected <= next.ownSeen) {
        next = requestWires(next, expected - 1n, next.ownSeen, fx);
      }
      return flush(next, now, fx);
    }
    case 'rate_limited': {
      // The relay's wait, bounded both ways like the hello wait. The same op goes first again.
      const wait = Math.min(Math.max(e.retryAfterMs ?? 0, BACKOFF_BASE_MS), RATE_LIMIT_WAIT_MAX_MS);
      return back({ hold: { untilMs: now + BigInt(wait), reason: 'rate_limited' } });
    }
    case 'quota_full': {
      const next = back({
        hold: { untilMs: now + BigInt(QUOTA_BACKOFF_MS), reason: 'quota_full' },
      });
      return raise(next, fx, 'quota_full');
    }
    case 'too_large': {
      // It stays the head: counters are contiguous, so nothing behind it can go first.
      return raise(back({ blocked: 'too_large' }), fx, 'write_too_large');
    }
    case 'unsupported_version': {
      return raise(back({ blocked: 'unsupported_version' }), fx, 'update_required');
    }
    default:
      return flush(failed(), now, fx);
  }
}

/**
 * The relay holds our op (`counter_gap` with `expected` above it) yet its echo is overdue, and this
 * connection read the log from a cursor above 0. After a relay reset and refill the log is
 * renumbered, so the echo can sit below our cursor and a catch-up from there never delivers it.
 * Once per run, until an echo lands (a lying relay cannot loop us).
 */
function renumbered(state: SyncClientState, target: OutboxEntry, now: bigint): boolean {
  return (
    !state.logRereadDone &&
    state.connSince > 0n &&
    target.firstSentAt !== 0n &&
    now >= target.firstSentAt + BigInt(ECHO_TIMEOUT_MS)
  );
}

/**
 * Forget the cursor and read the log again from 0 on a fresh connection, like a rollback (one
 * commit, nothing re-sealed, the retained wires and the receiver state untouched). The overdue
 * clocks restart, so the next try waits a full echo timeout.
 */
function rereadLog(state: SyncClientState, now: bigint, fx: Fx): SyncClientState {
  fx.push({ type: 'close_connection', conn: state.conn });
  cancelGapTimers(state, fx);
  return pump(
    move(
      {
        ...state,
        logRereadDone: true,
        outbox: state.outbox.map((o) => ({ ...o, status: 'pending', firstSentAt: 0n })),
      },
      {
        phase: 'offline',
        queue: [],
        caughtUpPending: false,
        ready: null,
        resetPending: true,
      },
      fx,
    ),
    now,
    fx,
  );
}

function onOwnWires(
  state: SyncClientState,
  e: Extract<SyncEvent, { type: 'own_wires_loaded' }>,
  now: bigint,
  fx: Fx,
): SyncClientState {
  const req = state.wiresReq;
  if (req === null || req.reqId !== e.reqId) return state;
  let outbox = state.outbox;
  for (const w of e.wires) {
    if (w.counter <= req.after || w.counter > req.upTo) continue;
    if (outbox.some((o) => o.counter === w.counter)) continue;
    // Only a wire that is ours at that counter, in one envelope: the log is the relay's to
    // tamper with in transit, the Store's copy is not, but a driver bug must not send junk.
    const hdr = headerOf(w.wire);
    if (
      hdr === null ||
      bytesToHex(hdr.deviceId) !== state.selfDevice ||
      hdr.counter !== w.counter
    ) {
      continue;
    }
    outbox = withEntry(outbox, {
      counter: w.counter,
      wire: w.wire.slice(),
      persisted: false,
      status: 'pending',
      at: 0n,
      firstSentAt: 0n,
      resends: 0,
    });
  }
  return flush({ ...state, wiresReq: null, outbox }, now, fx);
}

/** The outbox timer fired: a wait is over, or a put or an echo is overdue. */
function onOutboxTimer(state: SyncClientState, now: bigint, fx: Fx): SyncClientState {
  if (state.phase !== 'live') return state;
  let s = state;
  if (s.hold !== null && s.hold.untilMs <= now) s = { ...s, hold: null };
  const overdue = (o: OutboxEntry): boolean =>
    (o.status === 'inflight' && now >= o.at + BigInt(PUT_TIMEOUT_MS)) ||
    (o.status === 'sent' && now >= o.at + BigInt(ECHO_TIMEOUT_MS));
  s = {
    ...s,
    outbox: s.outbox.map((o) =>
      overdue(o) ? { ...o, status: 'pending', resends: o.resends + 1 } : o,
    ),
  };
  return flush(s, now, fx);
}

/** One event in, the next state and the effects out. Never mutates `state` or `event`. */
export function step(state: SyncClientState, event: SyncEvent, now: bigint): SyncStepResult {
  const fx: Fx = [];
  const done = (s: SyncClientState): SyncStepResult => ({ state: settle(s, fx), effects: fx });
  if (typeof now !== 'bigint') throw new Error('now must be bigint');

  if (event.type === 'start') return done(onStart(state, event, now, fx));
  if (event.type === 'write') return done(onWrite(state, event, now, fx));
  if (state.phase === 'not_started') return done(state);

  // Work that is already running finishes whatever happened to the connection.
  switch (event.type) {
    case 'ops_processed':
      return done(onOpsProcessed(state, event, now, fx));
    case 'commit_done':
      return done(onCommitDone(state, event.batchId, now, fx));
    case 'op_sealed':
      return done(onOpSealed(state, event, now, fx));
    case 'seal_failed':
      return done(onSealFailed(state, event.opId, now, fx));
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
      // A cursor reset in progress opens its own connection once it is saved.
      if (state.resetPending || (state.work?.stage === 'committing' && state.work.reconnect)) {
        return done(state);
      }
      if (state.phase === 'offline') fx.push({ type: 'cancel_timer', id: RECONNECT_TIMER });
      return done(openConnection({ ...state, attempt: 0 }, fx));
    }
    case 'stream_resumed':
      return done(onStreamResumed(state, event.device, fx));
    case 'own_wires_loaded':
      return done(onOwnWires(state, event, now, fx));
    case 'own_wires_failed':
      if (state.wiresReq === null || state.wiresReq.reqId !== event.reqId) return done(state);
      return done(backOff({ ...state, wiresReq: null }, now, fx, true));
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
    case 'ack':
      return done(onAck(state, event, now, fx));
    case 'nack':
      return done(onNack(state, event, now, fx));
    case 'caught_up':
      if (state.phase !== 'catching_up') return done(state);
      return done(pump({ ...state, caughtUpPending: true }, now, fx));
    case 'space_deleted':
      // The frame carries no `leave_sig`, so it proves nothing (the tombstone check is the app's,
      // a known limit). It is a hint that the space may be gone: drop the connection and go through
      // the normal backoff, counting it like a `not_found` handshake. Only a handshake that really
      // fails repeatedly (sync protocol 5.2) can end the space, and the app decides that.
      if (!OPEN_PHASES.has(state.phase)) return done(state);
      return done(backOff(countUnreachable(state, 'not_found', now, fx), now, fx, true));
    case 'closed':
      if (!OPEN_PHASES.has(state.phase)) return done(state);
      return done(onClosed(state, event.reason, now, fx));
    default:
      return done(state);
  }
}
