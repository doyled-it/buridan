// The sync client's driver (sync-client design, "Ports", "Writing", "Selectors"): runs the pure
// `step` reducer of `sync-client.ts` against the ports, with the receive path of `receive-path.ts`
// behind `process_ops`. It mirrors the pairing drivers. It owns a serial queue: every event (a
// relay frame, a timer, an app call, the answer to an effect) goes through it one at a time:
// `step`, then the returned effects strictly in order, each awaited, with the answers fed back as
// events before the next outside event runs.
//
// What the driver guarantees, and the tests prove:
//   - an op is saved with its counter before a `put` leaves (the reducer orders the effects; the
//     driver awaits `Store.commit` and answers `commit_done` or `commit_failed` only after it);
//   - the answers to effects (`ops_processed`, `commit_done`, `op_sealed`, ...) and the relay's
//     frames are built only by driver code: `dispatch` accepts `retry` and nothing else, at run
//     time and in its type;
//   - the signing key never enters: `hello` and every op are signed through `Keys.sign`, the
//     couple key is a copy the driver zero-fills on `stop`, nonces and payload buffers are
//     zero-filled after use, nothing is logged and no notice carries text from a peer or an error;
//   - the model is changed in place by `applyOp` before its batch is saved. After a rolled-back
//     commit (`rollback_memory`) or ANY throw (from `processOps`, `resumeAndApply`,
//     `reapplyUnknown`, the reducer, a port) the driver reloads the receiver, the model and the
//     clock from the Store (a fresh model, the app is told through `onModelChanged`). A throw also
//     restarts the whole client from the Store after a backoff, because the reducer may be waiting
//     for an answer that will never come;
//   - `stop` cancels every timer, closes the socket and no event reaches the reducer afterwards.
//
// Not here: the pairing `Outbox` and the unsealed pre-pairing writes. They are
// `prepairing-outbox.ts` and `solo-writer.ts`; this driver starts after pairing, with a receiver
// state in the Store (the Outbox and `initialSyncForJoiner` create it) or the roster in the
// config, and it uploads what the Outbox put in the couple's outbox.
//
// Selectors read memory only. `partnerStalled` is defined at its method.

import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { HlcClock, hlcMs } from '../hlc';
import { KNOWN_OP_TYPES } from '../payloads';
import { applyOp, createState } from '../state';
import type { ModelState } from '../state';
import type { OpDraft } from '../writer';
import { DecodeError, cloneData, equalBytes } from './bytes';
import { sigWsInput } from './layouts';
import type { RosterEntry } from './layouts';
import {
  CLOCK_SKEW_LIMIT_MS,
  END_OF_SPACE_LAUNCHES,
  END_OF_SPACE_MS,
  STALL_WINDOW_MS,
} from './limits';
import { isDataOpType, rosterOf, toModelOp } from './model-bridge';
import type {
  Clock,
  Keys,
  PersistedOp,
  PersistedSync,
  PersistedUnreachable,
  Random,
  Store,
  SyncBatch,
  SyncCloseReason,
  SyncConnection,
  SyncFrame,
  SyncTransport,
  Timer,
} from './ports';
import { createReceiverState } from './receive';
import type { ReceiveOutcome, ReceiverState } from './receive';
import { openGapsOf, processOps, reapplyUnknown, resumeAndApply, stoppedOf } from './receive-path';
import type { ReceiveNotice } from './receive-path';
import { decodeReceiverState } from './receiver-codec';
import { OpenError, openInner, parseWire, sealOpWith } from './seal';
import { backoffMs, highestSentCounter, initialSyncState, statusOf, step } from './sync-client';
import type {
  ProcessedItem,
  SyncClientState,
  SyncEffect,
  SyncEvent,
  SyncNoticeCode,
  SyncStatus,
  WriteRejectReason,
} from './sync-client';

// ---- the UI sink and the public shapes ----

/** The driver's own notice, next to the reducer's closed set. A code only; wording is the screens'. */
export type SyncUiNoticeCode = SyncNoticeCode | 'internal_error';

/** A notice for the screens: a closed code, a public device id for the codes that name one. */
export type SyncUiNotice = {
  readonly code: SyncUiNoticeCode;
  readonly device?: string;
  /** For `clock_skew`: the relay's time, in ms. */
  readonly serverTimeMs?: bigint;
};

/**
 * Where the driver shows things. Plain callbacks, no return value is read, and an exception
 * thrown by one is swallowed so a screen bug cannot break the sync. Each is called inside the
 * driver's queue, after the state it reports is stored.
 */
export type SyncUi = {
  onStatus(status: SyncStatus): void;
  /** Not called twice for the same code and device until `onNoticeCleared` for it. */
  onNotice(notice: SyncUiNotice): void;
  onNoticeCleared(notice: { readonly code: SyncUiNoticeCode; readonly device?: string }): void;
  /**
   * The model changed: ops from the partner were saved, an own write was applied, or the model
   * was rebuilt from the Store (a different object then; read `SyncClient.model()` again).
   */
  onModelChanged(model: ModelState): void;
};

export type SyncPorts = {
  transport: SyncTransport;
  keys: Keys;
  clock: Clock;
  timer: Timer;
  random: Random;
  store: Store;
};

export type SyncDriverConfig = {
  /** 16 bytes. */
  coupleId: Uint8Array;
  /** CK, 32 bytes. The driver keeps a copy and zero-fills it on `stop`. */
  coupleKey: Uint8Array;
  /** This phone's device id, 16 bytes. */
  selfDeviceId: Uint8Array;
  /** This phone's Ed25519 public key (the secret stays in `Keys`); used to check what `Keys.sign` returns. */
  signPk: Uint8Array;
  /**
   * The model to fill: a fresh `createState()`. The driver replays the Store's log into it at
   * start. After a reload it builds a new one and says so through `onModelChanged`.
   */
  model: ModelState;
  /**
   * The clock the app's `DraftWriter` stamps drafts with. The driver feeds it every committed
   * clock value and every op it applies, so a skewed phone does not lose last-writer-wins.
   */
  hlc: HlcClock;
  /** The roster for a first start when the Store holds no receiver state yet. */
  roster?: RosterEntry[];
  /** The op types this build understands. Default: the data model's `KNOWN_OP_TYPES`. */
  knownOpTypes?: ReadonlySet<number>;
};

/** What `write` resolves to: the counter the op got, or why it was not accepted. */
export type WriteResult =
  | { readonly ok: true; readonly counter: bigint }
  | { readonly ok: false; readonly reason: WriteRejectReason }
  | { readonly ok: false; readonly reason: 'maybe_saved'; readonly counter: bigint };

/** What `dispatch` accepts: only the app's own signal. Every other event is built by the driver. */
export type SyncDriverEvent = Extract<SyncEvent, { type: 'retry' }>;

export interface SyncClient {
  /** Loads the Store, rebuilds the model and connects. Once; later calls do nothing. */
  start(): Promise<void>;
  /** Stops timers, closes the socket, zero-fills the couple key. Nothing runs afterwards. */
  stop(): Promise<void>;
  /** Reloads everything from the Store and reconnects from the saved cursor. */
  restart(): Promise<void>;
  /**
   * Seals, saves and (when live) sends one op. Resolves:
   *   - `{ ok: true, counter }` when it is saved and applied to the model;
   *   - `{ ok: false, reason }` when it was refused (the reducer's closed set);
   *   - `{ ok: false, reason: 'not_started' }` when a fault, `restart()` or `stop()` dropped it
   *     before any commit holding it was handed to `Store.commit`: nothing was saved, the app may
   *     write it again;
   *   - `{ ok: false, reason: 'maybe_saved', counter }` when the commit was issued and the answer
   *     was lost to a fault, `restart()` or `stop()`. The op may be saved (the commit may have
   *     landed) or not (the commit may have failed). Check the outbox and the log for that counter
   *     before writing it again: if it is there it is saved once, and if it is not it is unsaved
   *     and the app may write it again.
   */
  write(draft: OpDraft): Promise<WriteResult>;
  /** Sends a hint to the partner when connected and live. */
  hint(): Promise<void>;
  /** The app is in the foreground, the network is back or the user asked: connect now. */
  retry(): Promise<void>;
  /**
   * After an app update widened the op types: opens the ops skipped as unknown, resumes the
   * streams stopped for an update (never while a batch is being processed or saved), commits
   * what that changed and tells the reducer. `needsUpdate()` clears for a stream that resumed.
   */
  resumeAfterUpdate(knownOpTypes: ReadonlySet<number>): Promise<void>;
  /** Feeds the one event the app may send (`retry`). Anything else is ignored. */
  dispatch(event: SyncDriverEvent): Promise<void>;
  status(): SyncStatus;
  /** An `update_required` notice is showing. */
  needsUpdate(): boolean;
  notices(): readonly SyncUiNotice[];
  /**
   * D9 (sync protocol 3.4): the partner's newest op has `vv[me] < c` for an op of ours (counter
   * `c`) that was sent at least `STALL_WINDOW_MS` before `nowMs`. Data used:
   *   - the partner's newest op: the highest counter the receiver applied or skipped from the
   *     partner, and the `vv` entry for our device in it (0 when it has none); with no partner op
   *     there is no evidence and the answer is false (a partner who never wrote cannot show a
   *     `vv`, so a silent partner is not reported, and one who wrote long ago is, as D9 accepts);
   *   - our own ops with a counter above that entry, each with the time it was sent: the first
   *     `put` of this process, or for an op already in the log from an earlier launch the
   *     physical time of its HLC (when it was written). An op still waiting in the outbox from an
   *     earlier launch has no send time until its first `put`, so it never counts before that.
   * The partner's `vv` and the log are rebuilt from the Store at start.
   */
  partnerStalled(nowMs: bigint): boolean;
  /**
   * Sync protocol 5.2: the relay has refused the handshake with `not_found` for 24 hours of
   * attempts across at least 3 distinct launches and none got through since. Only a hint for
   * the app: ending the space is the app's decision. `unauthenticated` refusals do not count.
   */
  endOfSpaceSuspected(nowMs: bigint): boolean;
  /** The current model. A different object after a reload. */
  model(): ModelState;
}

// ---- helpers ----

/** The timer the driver arms to restart itself after a fault. */
const RESTART_TIMER = 'driver_restart';

/** Every kind of `SyncCloseReason`; the `satisfies` makes a new or removed kind a compile error. */
const CLOSE_KIND_FLAGS = {
  clock_skew: true,
  rate_limited: true,
  not_found: true,
  gone: true,
  unauthenticated: true,
  unsupported_version: true,
  bad_request: true,
  ended: true,
  network: true,
} as const satisfies Record<SyncCloseReason['kind'], true>;
const CLOSE_KINDS: ReadonlySet<string> = new Set(Object.keys(CLOSE_KIND_FLAGS));

/** A close reason from a transport, or `network` when it is not one of the closed set. */
function closeReason(r: unknown): SyncCloseReason {
  if (typeof r !== 'object' || r === null) return { kind: 'network' };
  const reason = r as { kind?: unknown; retryAfterMs?: unknown; serverTimeMs?: unknown };
  if (typeof reason.kind !== 'string' || !CLOSE_KINDS.has(reason.kind)) return { kind: 'network' };
  if (reason.kind === 'rate_limited') {
    const wait = reason.retryAfterMs;
    return { kind: 'rate_limited', retryAfterMs: typeof wait === 'number' ? wait : 0 };
  }
  if (reason.kind === 'clock_skew') {
    return typeof reason.serverTimeMs === 'bigint'
      ? { kind: 'clock_skew', serverTimeMs: reason.serverTimeMs }
      : { kind: 'clock_skew' };
  }
  return { kind: reason.kind } as SyncCloseReason;
}

function frameEvent(conn: number, f: SyncFrame): SyncEvent | 'bad' | null {
  const frame: unknown = f;
  if (typeof frame !== 'object' || frame === null) return 'bad';
  switch (f.t) {
    case 'ready':
      return typeof f.headSeq === 'bigint' &&
        typeof f.yourLastCounter === 'bigint' &&
        typeof f.expiresAtMs === 'bigint'
        ? {
            type: 'ready',
            conn,
            headSeq: f.headSeq,
            yourLastCounter: f.yourLastCounter,
            expiresAtMs: f.expiresAtMs,
            partnerOnline: f.partnerOnline === true,
          }
        : 'bad';
    case 'ops':
      return Array.isArray(f.items) &&
        f.items.every((i) => typeof i.seq === 'bigint' && i.env instanceof Uint8Array)
        ? { type: 'ops', conn, items: f.items.map((i) => ({ seq: i.seq, env: i.env })) }
        : 'bad';
    case 'caught_up':
      return typeof f.headSeq === 'bigint'
        ? { type: 'caught_up', conn, headSeq: f.headSeq }
        : 'bad';
    case 'ack':
      return typeof f.id === 'string' && typeof f.seq === 'bigint'
        ? { type: 'ack', conn, id: f.id, seq: f.seq }
        : 'bad';
    case 'nack':
      return typeof f.code === 'string'
        ? {
            type: 'nack',
            conn,
            code: f.code,
            ...(typeof f.id === 'string' ? { id: f.id } : {}),
            ...(typeof f.retryAfterMs === 'number' ? { retryAfterMs: f.retryAfterMs } : {}),
            ...(typeof f.expected === 'bigint' ? { expected: f.expected } : {}),
          }
        : 'bad';
    case 'space_deleted':
      return typeof f.deletedAtMs === 'bigint'
        ? { type: 'space_deleted', conn, deletedAtMs: f.deletedAtMs }
        : 'bad';
    case 'closed':
      return { type: 'closed', conn, reason: closeReason(f.reason) };
    case 'hint':
      // Advisory: the connection is live already, ops arrive on their own.
      return null;
    default:
      return 'bad';
  }
}

const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b);

function zero(...buffers: Uint8Array[]): void {
  for (const b of buffers) b.fill(0);
}

function unreachableEffect(e: never): never {
  throw new Error(
    `sync driver: unhandled effect ${JSON.stringify(e, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`,
  );
}

/** The `vv` entry for `self` in an op's `vv` (0 when it names no counter of ours). */
function vvFor(vv: readonly { deviceId: Uint8Array; counter: bigint }[], self: string): bigint {
  let top = 0n;
  for (const e of vv) if (bytesToHex(e.deviceId) === self) top = maxBig(top, e.counter);
  return top;
}

type OwnOp = { writtenMs: bigint; sentMs: bigint | null };
type Partner = { counter: bigint; vvMe: bigint };

/** What the driver holds in memory beside the reducer; rebuilt from the Store, never trusted over it. */
type Mem = {
  receiver: ReceiverState;
  model: ModelState;
  /** The `order` of the last op in the log. */
  lastOrder: number;
  /** The clock after every op the model has seen (committed or not). */
  hlc: bigint;
  partner: Partner | null;
  own: Map<bigint, OwnOp>;
};

type Sealed = {
  counter: bigint;
  hlc: bigint;
  opType: number;
  payload: Uint8Array;
  /** A commit holding this op's wire was handed to `Store.commit` (it may have landed). */
  issued: boolean;
};

type Idle = { run: () => Promise<void>; cancel: () => void };

// ---- the driver ----

export function createSyncClient(
  ports: SyncPorts,
  ui: SyncUi,
  config: SyncDriverConfig,
): SyncClient {
  const { transport, keys, clock, timer, random, store } = ports;
  if (config.coupleId.length !== 16) throw new Error('coupleId must be 16 bytes');
  if (config.coupleKey.length !== 32) throw new Error('coupleKey must be 32 bytes');
  if (config.selfDeviceId.length !== 16) throw new Error('selfDeviceId must be 16 bytes');
  if (config.signPk.length !== 32) throw new Error('signPk must be 32 bytes');
  const coupleId = config.coupleId.slice();
  const coupleKey = config.coupleKey.slice();
  const selfId = config.selfDeviceId.slice();
  const signPk = config.signPk.slice();
  const selfHex = bytesToHex(selfId);
  const appClock = config.hlc;

  let known: ReadonlySet<number> = config.knownOpTypes ?? KNOWN_OP_TYPES;
  let firstModel: ModelState | null = config.model;

  let rs: SyncClientState = initialSyncState();
  let mem: Mem | null = null;
  let started = false;
  let stopped = false;
  let launchId = '';
  let faults = 0;
  let tail: Promise<void> = Promise.resolve();
  let active: { id: number; connection: SyncConnection } | null = null;
  let connGen = 0;
  /**
   * The phone's clock agreed with the relay's at the last challenge (within `CLOCK_SKEW_LIMIT_MS`).
   * False until one connection has said so, and again after one that did not.
   */
  let clockTrusted = false;
  let lastStatus: SyncStatus = 'offline';
  let fedHlc = 0n;
  let unreachable: PersistedUnreachable | null = null;
  /** The batch whose `process_ops` ran and whose commit has not finished. */
  let inflight: { batchId: number; items: ProcessedItem[]; notices: ReceiveNotice[] } | null = null;
  const armed = new Set<string>();
  const shown = new Map<string, SyncUiNotice>();
  const writes = new Map<number, (r: WriteResult) => void>();
  const sealed = new Map<number, Sealed>();
  const idle: Idle[] = [];
  let nextWriteId = 1;

  const callUi = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // A screen bug must not break the sync; nothing here echoes a secret anyway.
    }
  };

  // ---- queue and timers ----

  /** Runs `fn` after everything queued before it, then any work that waited for an idle reducer. */
  function enqueue(fn: () => Promise<void>): Promise<void> {
    const run = tail.then(async () => {
      await fn();
      await runIdle();
    });
    tail = run.catch(() => undefined);
    return run.catch(() => undefined);
  }

  async function runIdle(): Promise<void> {
    while (!stopped && idle.length > 0 && rs.work === null) {
      const task = idle.shift();
      if (task) await task.run();
    }
  }

  function setTimer(id: string, atMs: bigint): void {
    timer.set(id, atMs);
    armed.add(id);
  }

  function cancelTimer(id: string): void {
    timer.cancel(id);
    armed.delete(id);
  }

  timer.onFire((id) => {
    armed.delete(id);
    if (stopped) return;
    void enqueue(() => (id === RESTART_TIMER ? bringUp() : process({ type: 'timer_fired', id })));
  });

  // ---- notices and status ----

  const noticeKey = (code: string, device?: string): string => `${code}|${device ?? ''}`;

  function showNotice(n: SyncUiNotice): void {
    const key = noticeKey(n.code, n.device);
    if (shown.has(key)) return;
    shown.set(key, n);
    callUi(() => ui.onNotice(n));
  }

  function clearNotice(code: SyncUiNoticeCode, device?: string): void {
    if (!shown.delete(noticeKey(code, device))) return;
    callUi(() => ui.onNoticeCleared(device === undefined ? { code } : { code, device }));
  }

  function clearAllNotices(): void {
    for (const n of [...shown.values()]) clearNotice(n.code, n.device);
  }

  function showStatus(status: SyncStatus): void {
    if (status === lastStatus) return;
    lastStatus = status;
    callUi(() => ui.onStatus(status));
  }

  /** Payload-level notices from the receive path: one `bad_item` per author, through the same path. */
  function raisePayloadNotices(list: readonly ReceiveNotice[]): void {
    for (const n of list) showNotice({ code: 'bad_item', device: n.device });
  }

  function raiseConsumed(outcomes: readonly ReceiveOutcome[]): void {
    for (const o of outcomes) {
      if (o.type === 'consumed_bad_item') showNotice({ code: 'bad_item', device: o.device });
    }
  }

  /** The app's clock sees what the committed clock saw. */
  function feedClock(value: bigint): void {
    try {
      appClock.receive(value, Number(clock.now()));
    } catch {
      // A value or a time outside the clock's range changes nothing.
    }
  }

  function syncAppClock(): void {
    if (rs.hlcValue > fedHlc) {
      fedHlc = rs.hlcValue;
      feedClock(rs.hlcValue);
    }
  }

  // ---- the model, the receiver and what is derived from the log ----

  /** Opens a stored wire of ours or the partner's. Null when it does not open. */
  function readWire(wire: Uint8Array) {
    try {
      return openInner(parseWire(wire), coupleKey);
    } catch (e) {
      if (e instanceof DecodeError || e instanceof OpenError) return null;
      throw e;
    }
  }

  /** One own op's fields into the model (a system op is not for the model). */
  function applyOwnToModel(
    m: Mem,
    f: { counter: bigint; hlc: bigint; opType: number; flags: number; payload: Uint8Array },
  ): boolean {
    if (!isDataOpType(f.opType)) return true;
    const op = toModelOp({
      device: selfHex,
      counter: f.counter,
      hlc: f.hlc,
      opType: f.opType,
      flags: f.flags,
      vv: [],
      payload: f.payload,
    });
    if (!op.ok) return false;
    const r = applyOp(m.model, op.op, rosterOf(m.receiver));
    return r.status === 'applied' || r.status === 'unsupported';
  }

  /**
   * Rebuilds the memory from the Store's set: the receiver, a model replayed from the log, own
   * unechoed outbox wires applied on top (they are not in the log until their echo returns), the
   * partner's newest op and our own ops' times. Throws on a bad record: the disk is not trusted.
   */
  function loadMem(
    p: PersistedSync | null,
    model: ModelState,
  ): { mem: Mem; notices: ReceiveNotice[] } {
    let receiver: ReceiverState;
    if (p !== null && p.receiver !== null) {
      receiver = decodeReceiverState(p.receiver);
    } else {
      if (config.roster === undefined) throw new Error('no receiver state and no roster');
      receiver = createReceiverState({ coupleId, selfDeviceId: selfId, roster: config.roster });
    }
    if (!equalBytes(receiver.coupleId, coupleId) || !equalBytes(receiver.selfDeviceId, selfId)) {
      throw new Error('receiver state belongs to another couple or device');
    }
    const now = clock.now();
    const ops: readonly PersistedOp[] = p?.ops ?? [];
    const replay = reapplyUnknown({
      receiver,
      model,
      hlc: p?.hlc ?? 0n,
      nowMs: now,
      coupleKey,
      knownOpTypes: known,
      ops,
    });
    const m: Mem = {
      receiver,
      model,
      lastOrder: ops.length > 0 ? Math.max(...ops.map((o) => o.order)) : 0,
      hlc: maxBig(p?.hlc ?? 0n, replay.hlc),
      partner: null,
      own: new Map(),
    };

    // The partner's newest op: the highest counter in the log, as far as it opens.
    const theirs = ops
      .filter((o) => o.device !== selfHex)
      .sort((a, b) => (a.counter < b.counter ? 1 : a.counter > b.counter ? -1 : 0));
    for (const o of theirs.slice(0, 8)) {
      const inner = readWire(o.wire);
      if (inner === null) continue;
      m.partner = { counter: inner.counter, vvMe: vvFor(inner.vv, selfHex) };
      break;
    }
    const floor = m.partner?.vvMe ?? 0n;

    // Our own ops the partner may still be missing, with the time each one was written.
    for (const o of ops) {
      if (o.device !== selfHex || o.counter <= floor) continue;
      const inner = readWire(o.wire);
      if (inner === null) continue;
      const writtenMs = BigInt(hlcMs(inner.hlc));
      m.own.set(o.counter, { writtenMs, sentMs: writtenMs });
    }

    // Own ops not yet echoed: apply them so the last edits show before the echo, feed the clock.
    for (const o of p?.outbox ?? []) {
      if (o.echoed) continue;
      const inner = readWire(o.wire);
      if (inner === null || bytesToHex(inner.deviceId) !== selfHex || inner.counter !== o.counter) {
        continue;
      }
      m.hlc = maxBig(m.hlc, inner.hlc);
      applyOwnToModel(m, inner);
      if (o.counter > floor)
        m.own.set(o.counter, { writtenMs: BigInt(hlcMs(inner.hlc)), sentMs: null });
    }
    return { mem: m, notices: replay.notices };
  }

  /** Reloads receiver, model and clock from the Store. The app is told the model is a new one. */
  async function reloadMemory(): Promise<void> {
    const p = await store.loadSync(coupleId);
    const loaded = loadMem(p, createState());
    mem = loaded.mem;
    inflight = null;
    raisePayloadNotices(loaded.notices);
    feedClock(loaded.mem.hlc);
    const model = loaded.mem.model;
    callUi(() => ui.onModelChanged(model));
  }

  // ---- Store ----

  /** One commit of the sync set, with copies; the log position follows what was saved. */
  async function commitToStore(batch: SyncBatch): Promise<void> {
    await store.commit({ sync: cloneData(batch) });
    const last = batch.appliedOps?.at(-1);
    if (mem !== null && last !== undefined) mem.lastOrder = Math.max(mem.lastOrder, last.order);
  }

  /** A saved batch: bookkeeping for the selectors, the notices of its payloads, the model change. */
  function afterCommit(batch: SyncBatch, batchId: number): void {
    faults = 0;
    clearNotice('internal_error');
    if (inflight !== null && inflight.batchId === batchId) {
      const done = inflight;
      inflight = null;
      for (const it of done.items) notePartner(it);
      raisePayloadNotices(done.notices);
    }
    if (batch.appliedOps !== undefined && batch.appliedOps.length > 0 && mem !== null) {
      const model = mem.model;
      callUi(() => ui.onModelChanged(model));
    }
  }

  function notePartner(item: ProcessedItem): void {
    if (mem === null) return;
    for (const o of [item.outcome, ...item.followUps]) {
      let counter: bigint;
      let vvMe: bigint;
      if ((o.type === 'applied' || o.type === 'hlc_flagged') && o.device !== selfHex) {
        counter = o.counter;
        vvMe = vvFor(o.vv, selfHex);
      } else if (o.type === 'skipped_unknown_type' && o.device !== selfHex) {
        const inner = readWire(o.raw);
        if (inner === null) continue;
        counter = o.counter;
        vvMe = vvFor(inner.vv, selfHex);
      } else {
        continue;
      }
      if (mem.partner !== null && counter <= mem.partner.counter) continue;
      mem.partner = { counter, vvMe };
      for (const c of [...mem.own.keys()]) if (c <= vvMe) mem.own.delete(c);
    }
  }

  async function clearUnreachable(): Promise<void> {
    if (unreachable === null) return;
    try {
      await store.commit({ sync: { coupleId: coupleId.slice(), unreachable: null } });
      unreachable = null;
    } catch {
      // Kept: the next `ready` tries again.
    }
  }

  async function recordUnreachable(atMs: bigint): Promise<void> {
    const prev = unreachable;
    const next: PersistedUnreachable = {
      sinceMs: prev?.sinceMs ?? atMs,
      attempts: (prev?.attempts ?? 0) + 1,
      launches: (prev?.launches ?? 0) + (prev?.lastLaunch === launchId ? 0 : 1),
      lastLaunch: launchId,
    };
    // The count in memory moves only once the Store holds it, so the evidence the app reads is
    // never ahead of what survives a restart. A refused commit loses this one attempt.
    try {
      await store.commit({ sync: { coupleId: coupleId.slice(), unreachable: { ...next } } });
      unreachable = next;
    } catch {
      // Counted again with the next attempt.
    }
  }

  // ---- connection ----

  function closeQuietly(c: SyncConnection): void {
    try {
      c.close();
    } catch {
      // Already down.
    }
  }

  function closeActive(): void {
    const a = active;
    active = null;
    if (a !== null) closeQuietly(a.connection);
  }

  /** Feeds the frames of one connection to the queue, one at a time, until it ends. */
  function consume(conn: number, connection: SyncConnection, gen: number): void {
    void (async () => {
      try {
        for await (const f of connection.frames) {
          if (stopped || gen !== connGen) break;
          const ev = frameEvent(conn, f);
          if (ev === null) continue;
          if (ev === 'bad') {
            // A relay that sends what the protocol does not allow is dropped and waited out.
            closeQuietly(connection);
            await enqueue(() =>
              gen !== connGen
                ? Promise.resolve()
                : process({ type: 'closed', conn, reason: { kind: 'bad_request' } }),
            );
            break;
          }
          await enqueue(() => (gen !== connGen ? Promise.resolve() : process(ev)));
        }
      } catch {
        if (!stopped && gen === connGen) {
          await enqueue(() => process({ type: 'closed', conn, reason: { kind: 'network' } }));
        }
      }
    })();
  }

  // ---- bring up, fault, teardown ----

  /**
   * The reducer is gone (fault, restart, stop): every write still waiting resolves. One whose
   * commit was already handed to the Store may have landed, so it says `maybe_saved` with its
   * counter; the rest never reached the Store and say `not_started`.
   */
  function dropWrites(): void {
    for (const [id, resolve] of writes) {
      const s = sealed.get(id);
      resolve(
        s !== undefined && s.issued
          ? { ok: false, reason: 'maybe_saved', counter: s.counter }
          : { ok: false, reason: 'not_started' },
      );
    }
    writes.clear();
    for (const s of sealed.values()) zero(s.payload);
    sealed.clear();
  }

  /** Cancels every timer, closes the socket and invalidates frames and opens still in flight. */
  function teardown(): void {
    connGen += 1;
    closeActive();
    for (const id of [...armed]) cancelTimer(id);
    inflight = null;
  }

  /** Loads the Store, rebuilds the memory and starts the reducer from it. */
  async function bringUp(): Promise<void> {
    if (stopped) return;
    let p: PersistedSync | null;
    let notices: ReceiveNotice[];
    try {
      p = await store.loadSync(coupleId);
      const model = firstModel ?? createState();
      firstModel = null;
      const loaded = loadMem(p, model);
      mem = loaded.mem;
      notices = loaded.notices;
    } catch {
      await fault();
      return;
    }
    if (stopped) return;
    unreachable = p?.unreachable === undefined ? null : cloneData(p.unreachable);
    rs = initialSyncState();
    fedHlc = 0n;
    clearAllNotices();
    const m = mem;
    feedClock(m.hlc);
    callUi(() => ui.onModelChanged(m.model));
    raisePayloadNotices(notices);
    await process({
      type: 'start',
      coupleId: coupleId.slice(),
      persisted: p,
      stopped: stoppedOf(m.receiver),
      openGaps: openGapsOf(m.receiver),
      selfDevice: selfHex,
      applied: { ...m.receiver.applied },
    });
  }

  /**
   * Something threw. The reducer may wait for an answer that will not come and the model may be
   * ahead of the Store, so: drop the connection, forget the reducer, reload the memory from the
   * Store, and come back after a backoff (a poison input must not make a tight loop).
   */
  async function fault(): Promise<void> {
    if (stopped) return;
    faults += 1;
    teardown();
    rs = initialSyncState();
    fedHlc = 0n;
    dropWrites();
    try {
      await reloadMemory();
    } catch {
      // Nothing better is known; the restart reads the Store again.
    }
    showStatus('offline');
    showNotice({ code: 'internal_error' });
    setTimer(RESTART_TIMER, clock.now() + BigInt(backoffMs(faults - 1)));
  }

  // ---- processing ----

  async function process(first: SyncEvent): Promise<void> {
    const events: SyncEvent[] = [first];
    while (events.length > 0) {
      if (stopped) return;
      const ev = events.shift() as SyncEvent;
      try {
        const result = step(rs, ev, clock.now());
        rs = result.state;
        for (const effect of result.effects) {
          if (stopped) return;
          await execute(effect, events);
        }
        if (ev.type === 'ready' && rs.phase === 'catching_up') await clearUnreachable();
        syncAppClock();
      } catch {
        await fault();
        return;
      }
    }
  }

  async function execute(effect: SyncEffect, answers: SyncEvent[]): Promise<void> {
    switch (effect.type) {
      case 'open_connection': {
        const conn = effect.conn;
        const gen = ++connGen;
        // The socket opens in the background: a slow handshake must not block writes or stop.
        void (async () => {
          let res: Awaited<ReturnType<SyncTransport['open']>>;
          try {
            res = await transport.open({
              coupleId: coupleId.slice(),
              deviceId: selfId.slice(),
              since: effect.since,
            });
          } catch {
            res = { ok: false, reason: { kind: 'network' } };
          }
          await enqueue(async () => {
            if (stopped || gen !== connGen) {
              if (res.ok) closeQuietly(res.connection);
              return;
            }
            if (!res.ok) {
              await process({ type: 'closed', conn, reason: closeReason(res.reason) });
              return;
            }
            active = { id: conn, connection: res.connection };
            consume(conn, res.connection, gen);
            await process({ type: 'connection_opened', conn });
          });
        })();
        return;
      }

      case 'send_hello': {
        const a = active;
        if (a === null || a.id !== effect.conn) return;
        let sig: Uint8Array;
        try {
          const challenge = a.connection.challenge;
          // The relay's clock is in its challenge. A phone clock far from it would make every
          // wall-clock judgement (a stalled op, a notice's age) wrong, so the client stops here
          // with `clock_skew` instead of syncing on a clock it cannot trust.
          const skew = challenge.timeMs - clock.now();
          if ((skew < 0n ? -skew : skew) > BigInt(CLOCK_SKEW_LIMIT_MS)) {
            clockTrusted = false;
            closeActive();
            answers.push({
              type: 'closed',
              conn: effect.conn,
              reason: { kind: 'clock_skew', serverTimeMs: challenge.timeMs },
            });
            return;
          }
          clockTrusted = true;
          const message = sigWsInput({
            coupleId,
            origin: challenge.origin,
            nonce: challenge.nonce,
            deviceId: selfId,
            proto: effect.proto,
            epoch: effect.epoch,
            since: effect.since,
          });
          sig = await keys.sign(message);
        } catch {
          // Not a socket problem, but the connection cannot be used: back off and try again.
          if (active === a) {
            closeActive();
            answers.push({ type: 'closed', conn: effect.conn, reason: { kind: 'network' } });
          }
          return;
        }
        if (stopped || active !== a) return;
        a.connection.hello({ proto: effect.proto, epoch: effect.epoch, sig });
        return;
      }

      case 'close_connection':
        // A socket still opening is closed when it arrives: the bump makes its answer stale.
        connGen += 1;
        if (active !== null && active.id === effect.conn) closeActive();
        return;

      case 'process_ops': {
        if (mem === null) throw new Error('process_ops before the memory was loaded');
        const r = processOps({
          receiver: mem.receiver,
          model: mem.model,
          hlc: maxBig(mem.hlc, rs.hlcValue),
          items: effect.items,
          coupleKey,
          nowMs: clock.now(),
          // Our highest sent counter: the reducer's, which includes the log and the outbox, and
          // not the stored local counter (a Store that lost commits would call the partner's
          // vv for us forged).
          highestSentCounter: highestSentCounter(rs),
          knownOpTypes: known,
          nextOrder: mem.lastOrder + 1,
        });
        mem.receiver = r.receiver;
        mem.hlc = r.hlc;
        inflight = { batchId: effect.batchId, items: r.items, notices: r.notices };
        answers.push({
          type: 'ops_processed',
          batchId: effect.batchId,
          items: r.items,
          parts: r.parts,
          stopped: r.stopped,
          openGaps: r.openGaps,
        });
        return;
      }

      case 'commit': {
        // From here the Store may hold the op, whatever the answer turns out to be.
        for (const add of effect.batch.outbox?.add ?? []) {
          for (const s of sealed.values()) if (s.counter === add.counter) s.issued = true;
        }
        try {
          await commitToStore(effect.batch);
        } catch {
          answers.push({ type: 'commit_failed', batchId: effect.batchId });
          return;
        }
        afterCommit(effect.batch, effect.batchId);
        answers.push({ type: 'commit_done', batchId: effect.batchId });
        return;
      }

      case 'rollback_memory':
        // The commit retries ran out: the receiver and the model are ahead of the Store.
        await reloadMemory();
        return;

      case 'seal_op': {
        const payload = effect.payload;
        let nonce: Uint8Array | null = null;
        try {
          nonce = random.bytes(24);
          const params = {
            coupleKey,
            coupleId,
            deviceId: selfId,
            counter: effect.counter,
            hlc: effect.hlc,
            opType: effect.opType,
            flags: effect.flags,
            vv: effect.vv.map((e) => ({ deviceId: hexToBytes(e.device), counter: e.counter })),
            payload,
            nonce,
          };
          // The first pass only learns SIG_OP (the signature input); the key never leaves `Keys`.
          let message: Uint8Array | null = null;
          sealOpWith(params, (m) => {
            message = m.slice();
            return new Uint8Array(64);
          });
          if (message === null) throw new Error('no signature input');
          const sig = await keys.sign(message);
          if (!ed25519.verify(sig, message, signPk, { zip215: false })) {
            throw new Error('signature does not verify');
          }
          const wire = sealOpWith(params, () => sig);
          // A stop, restart or fault while the key was signing already resolved this write and
          // cleared `sealed`: keep no copy of its payload in a client that is gone.
          if (!writes.has(effect.opId)) return;
          sealed.set(effect.opId, {
            counter: effect.counter,
            hlc: effect.hlc,
            opType: effect.opType,
            payload: payload.slice(),
            issued: false,
          });
          answers.push({ type: 'op_sealed', opId: effect.opId, wire });
        } catch {
          answers.push({ type: 'seal_failed', opId: effect.opId });
        } finally {
          if (nonce !== null) zero(nonce);
          zero(payload);
        }
        return;
      }

      case 'write_committed': {
        const s = sealed.get(effect.opId);
        sealed.delete(effect.opId);
        if (mem !== null && s !== undefined) {
          mem.hlc = maxBig(mem.hlc, s.hlc);
          mem.own.set(effect.counter, { writtenMs: BigInt(hlcMs(s.hlc)), sentMs: null });
          if (!applyOwnToModel(mem, { ...s, flags: 0 })) {
            showNotice({ code: 'bad_item', device: selfHex });
          }
          zero(s.payload);
          const model = mem.model;
          callUi(() => ui.onModelChanged(model));
        }
        writes.get(effect.opId)?.({ ok: true, counter: effect.counter });
        writes.delete(effect.opId);
        return;
      }

      case 'write_rejected': {
        const s = sealed.get(effect.opId);
        if (s !== undefined) zero(s.payload);
        sealed.delete(effect.opId);
        writes.get(effect.opId)?.({ ok: false, reason: effect.reason });
        writes.delete(effect.opId);
        return;
      }

      case 'send_put': {
        const a = active;
        if (a === null || a.id !== effect.conn) return;
        a.connection.put(effect.id, effect.wire);
        if (mem !== null && /^[0-9]+$/.test(effect.id)) {
          const own = mem.own.get(BigInt(effect.id));
          if (own !== undefined && own.sentMs === null) own.sentMs = clock.now();
        }
        return;
      }

      case 'load_own_wires': {
        try {
          const p = await store.loadSync(coupleId);
          const wires = (p?.ops ?? [])
            .filter(
              (o) => o.device === selfHex && o.counter > effect.after && o.counter <= effect.upTo,
            )
            .sort((a, b) => (a.counter < b.counter ? -1 : a.counter > b.counter ? 1 : 0))
            .map((o) => ({ counter: o.counter, wire: o.wire.slice() }));
          answers.push({ type: 'own_wires_loaded', reqId: effect.reqId, wires });
        } catch {
          answers.push({ type: 'own_wires_failed', reqId: effect.reqId });
        }
        return;
      }

      case 'set_timer':
        setTimer(effect.id, effect.atMs);
        return;

      case 'cancel_timer':
        cancelTimer(effect.id);
        return;

      case 'set_status':
        showStatus(effect.status);
        return;

      case 'notice':
        showNotice({
          code: effect.code,
          ...(effect.device === undefined ? {} : { device: effect.device }),
          ...(effect.serverTimeMs === undefined ? {} : { serverTimeMs: effect.serverTimeMs }),
        });
        return;

      case 'clear_notice':
        clearNotice(effect.code, effect.device);
        return;

      case 'unreachable_attempt':
        // Only `not_found` counts toward the end of a space (sync protocol 5.2).
        if (effect.kind === 'not_found') await recordUnreachable(effect.atMs);
        return;

      case 'reachable':
        await clearUnreachable();
        return;

      default:
        return unreachableEffect(effect);
    }
  }

  // ---- resume after an app update ----

  async function doResume(set: ReadonlySet<number>): Promise<void> {
    if (mem === null) return;
    known = set;
    const m = mem;
    try {
      const p = await store.loadSync(coupleId);
      const now = clock.now();
      const re = reapplyUnknown({
        receiver: m.receiver,
        model: m.model,
        hlc: m.hlc,
        nowMs: now,
        coupleKey,
        knownOpTypes: set,
        ops: p?.ops ?? [],
      });
      m.hlc = re.hlc;
      raisePayloadNotices(re.notices);
      let committedHlc = maxBig(p?.hlc ?? 0n, rs.hlcValue);
      const resumed: string[] = [];
      for (const [device, reason] of Object.entries(stoppedOf(m.receiver))) {
        if (reason === 'equivocation') continue;
        const r = resumeAndApply({
          receiver: m.receiver,
          model: m.model,
          hlc: m.hlc,
          device,
          coupleKey,
          nowMs: clock.now(),
          highestSentCounter: highestSentCounter(rs),
          knownOpTypes: set,
          nextOrder: m.lastOrder + 1,
        });
        await commitToStore({ coupleId, ...r.parts });
        committedHlc = maxBig(committedHlc, r.hlc);
        m.receiver = r.receiver;
        m.hlc = r.hlc;
        raisePayloadNotices(r.notices);
        raiseConsumed([r.outcome, ...r.followUps]);
        for (const o of [r.outcome, ...r.followUps])
          notePartner({ seq: 0n, device, outcome: o, followUps: [] });
        if (r.stopped[device] === undefined) resumed.push(device);
      }
      if (m.hlc > committedHlc) await commitToStore({ coupleId, hlc: m.hlc });
      feedClock(m.hlc);
      callUi(() => ui.onModelChanged(m.model));
      // The reducer clears the stop and reopens the connection from the committed cursor.
      for (const device of resumed) await process({ type: 'stream_resumed', device });
    } catch {
      await fault();
    }
  }

  // ---- the public client ----

  const snapshot = (draft: OpDraft): OpDraft => {
    let payload = draft.payload;
    try {
      const text = JSON.stringify(payload);
      if (typeof text === 'string') payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // The reducer refuses a payload that cannot be encoded.
    }
    return { type: draft.type, hlc: draft.hlc, payload };
  };

  const refusedWrite: WriteResult = { ok: false, reason: 'not_started' };

  return {
    start: () =>
      enqueue(async () => {
        if (stopped || started) return;
        started = true;
        launchId = bytesToHex(random.bytes(8));
        await bringUp();
      }),

    restart: () =>
      enqueue(async () => {
        if (stopped) return;
        if (!started) {
          started = true;
          launchId = bytesToHex(random.bytes(8));
        }
        teardown();
        dropWrites();
        faults = 0;
        await bringUp();
      }),

    async stop() {
      if (stopped) return;
      stopped = true;
      teardown();
      dropWrites();
      for (const t of idle.splice(0)) t.cancel();
      await tail;
      zero(coupleKey);
    },

    write(draft) {
      if (stopped) return Promise.resolve(refusedWrite);
      const id = nextWriteId++;
      const snap = snapshot(draft);
      return new Promise<WriteResult>((resolve) => {
        writes.set(id, resolve);
        void enqueue(() => process({ type: 'write', id, draft: snap }));
      });
    },

    hint: () =>
      enqueue(() => {
        if (!stopped && active !== null && rs.phase === 'live') {
          try {
            active.connection.hint();
          } catch {
            // A connection that is down drops it.
          }
        }
        return Promise.resolve();
      }),

    retry: () => enqueue(() => process({ type: 'retry' })),

    resumeAfterUpdate(set) {
      return new Promise<void>((resolve) => {
        void enqueue(() => {
          if (stopped || !started) {
            resolve();
            return Promise.resolve();
          }
          idle.push({
            run: async () => {
              try {
                await doResume(set);
              } finally {
                resolve();
              }
            },
            cancel: resolve,
          });
          return Promise.resolve();
        });
      });
    },

    dispatch(event) {
      // Answers to effects and relay frames are built by this driver only.
      if ((event as { type?: unknown }).type !== 'retry') return Promise.resolve();
      return enqueue(() => process({ type: 'retry' }));
    },

    status: () => statusOf(rs.phase),
    needsUpdate: () => [...shown.values()].some((n) => n.code === 'update_required'),
    notices: () => [...shown.values()],

    partnerStalled(nowMs) {
      // Elapsed time is judged on the phone's clock, so it counts only while the relay's last
      // challenge agreed with it. A clock moved ahead would otherwise age every op by the jump.
      if (!clockTrusted) return false;
      if (mem === null || mem.partner === null) return false;
      const { vvMe } = mem.partner;
      for (const [counter, own] of mem.own) {
        if (
          counter > vvMe &&
          own.sentMs !== null &&
          nowMs - own.sentMs >= BigInt(STALL_WINDOW_MS)
        ) {
          return true;
        }
      }
      return false;
    },

    endOfSpaceSuspected(nowMs) {
      const u = unreachable;
      return (
        u !== null &&
        u.launches >= END_OF_SPACE_LAUNCHES &&
        nowMs - u.sinceMs >= BigInt(END_OF_SPACE_MS)
      );
    },

    model: () => mem?.model ?? config.model,
  };
}
