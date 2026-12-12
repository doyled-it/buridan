import { bytesToHex } from '@noble/hashes/utils.js';
import { HlcClock } from '../hlc';
import { KNOWN_OP_TYPES } from '../payloads';
import { applyOp } from '../state';
import type { ModelState } from '../state';
import type { Roster } from '../ops';
import { DecodeError } from './bytes';
import { sha256 } from './kdf';
import { isDataOpType, rosterOf, toModelOp } from './model-bridge';
import type { ModelOpFailure } from './model-bridge';
import type { PersistedOp } from './ports';
import { receiveOp, resumeStopped } from './receive';
import type {
  OpFields,
  ReceiveContext,
  ReceiveOutcome,
  ReceiveResult,
  ReceiverState,
  StopReason,
} from './receive';
import { encodeReceiverState } from './receiver-codec';
import { OpenError, openInner, parseWire, verifyWireSig } from './seal';
import type { ParsedWire } from './seal';
import type { FrameItem, ProcessedItem } from './sync-client';

// The receive path into the data model (design "Receive path"). Pure functions the
// driver calls; the reducer in sync-client.ts never holds keys, the receiver or the model.
//
// `processOps` answers the reducer's `process_ops {batchId, items}` effect: its `items`,
// `parts`, `stopped` and `openGaps` are exactly the `ops_processed` payload. Every item
// runs `parseWire` (to read the author from the header) and `receiveOp`, then
// `[outcome, ...followUps]` is handled alike: an `applied` or `hlc_flagged` op goes to
// the model with the author's raw hlc and to `HlcClock.receive`; gap-drained and
// parked-retried ops arrive only in `followUps` and are applied the same way.
//
// A payload that is not UTF-8 JSON, or that the model's validator refuses, is a notice and
// nothing else: the receiver already consumed the counter, the op stays in the log, and
// replaying it rejects it again. No path here throws on peer-controlled bytes.
//
// The log (`parts.appliedOps`) holds every op the receiver applied or skipped, with its
// exact wire: applied ops (system ops such as device_add too, which the model never sees),
// hlc_flagged ops, and `skipped_unknown_type` ops. A skipped op already consumed its
// counter, so after an app update widens the known types `reapplyUnknown` opens the stored
// wire and applies it directly; it never goes back through `receiveOp`.
//
// The model is the one input that is changed in place, because `applyOp` is in place by
// design. The receiver state, the items, the keys and every set are never mutated.
// RELOAD CONTRACT: `processOps`, `resumeAndApply` and `reapplyUnknown` change the model
// before anything is committed, so the driver must reload the model, the receiver and the
// hlc from the Store after a failed commit AND after any throw from these functions (a
// throw can come after earlier ops of the batch already changed the model).
//
// Notices. The reducer already raises `update_required`, `equivocation` and `bad_item` for
// consumed bad items from the outcomes in `items`. This layer returns only what the reducer
// cannot see: payloads the model could not use.

/** The reducer's `bad_item` code: the driver raises it for each notice returned here. */
export type ReceiveNoticeCode = 'bad_item';

/** A closed set of reasons. Never carries payload text or relay text. */
export type ReceiveNoticeReason =
  | ModelOpFailure
  /** The model's validator refused a payload that was valid JSON. */
  | 'payload_invalid'
  /** The model has no slot for the author (cannot happen for a receiver-verified author). */
  | 'unknown_author';

export type ReceiveNotice = {
  readonly code: ReceiveNoticeCode;
  /** The author's device id, lowercase hex. */
  readonly device: string;
  readonly counter: bigint;
  readonly reason: ReceiveNoticeReason;
};

/** What a batch changes that only this layer can build; assignable to `ProcessedParts`. */
export type ReceivePathParts = {
  /** `encodeReceiverState` of the new receiver. */
  receiver: string;
  /** Ops applied or skipped by this call, in the order they ran, with `order` from `nextOrder`. */
  appliedOps: PersistedOp[];
  /** The clock value after observing every applied op's hlc. */
  hlc: bigint;
};

/** What the receiver needs besides the state. */
export type ReceiveEnv = {
  /** CK, 32 bytes. */
  coupleKey: Uint8Array;
  nowMs: bigint;
  /** Our own highest sent counter (`PersistedSync.localCounter`). */
  highestSentCounter: bigint;
  /** Defaults to the data model's `KNOWN_OP_TYPES`. */
  knownOpTypes?: ReadonlySet<number>;
};

export type ProcessOpsInput = ReceiveEnv & {
  receiver: ReceiverState;
  /** Changed in place by `applyOp`. */
  model: ModelState;
  /** The stored clock value (`PersistedSync.hlc`). */
  hlc: bigint;
  items: readonly FrameItem[];
  /** The `order` of the first op this call logs (the number of logged ops so far, plus one). */
  nextOrder: number;
};

export type ReceiveBatch = {
  receiver: ReceiverState;
  hlc: bigint;
  parts: ReceivePathParts;
  /** The new receiver's stopped streams (the `ops_processed.stopped` field). */
  stopped: Record<string, StopReason>;
  /** Authors with a gap-buffered item in the new receiver (the `ops_processed.openGaps` field). */
  openGaps: string[];
  /** Payload-level notices only (see the header); stream stops and consumed items are in `items`. */
  notices: ReceiveNotice[];
};

/** `items` is the `ops_processed.items` field: one entry per input item, same order. */
export type ProcessOpsResult = ReceiveBatch & { items: ProcessedItem[] };

export type ResumeInput = ReceiveEnv & {
  receiver: ReceiverState;
  model: ModelState;
  hlc: bigint;
  /** The stopped author's device id, lowercase hex. */
  device: string;
  nextOrder: number;
};

export type ResumeResult = ReceiveBatch & {
  /** What `resumeStopped` reported for the re-fed item. */
  outcome: ReceiveOutcome;
  followUps: ReceiveOutcome[];
};

/** A stored wire to open again. `PersistedOp` fits. */
export type StoredWire = { device: string; counter: bigint; wire: Uint8Array };

export type ReapplyStatus =
  | 'applied'
  /** The type is still not in `knownOpTypes`. */
  | 'still_unknown'
  /** A system op (device_add): in the log, not for the model. */
  | 'skipped_system'
  /** The model refused the payload; a notice says why. */
  | 'rejected'
  /** The stored wire did not open or did not match its record. */
  | 'unreadable';

export type ReapplyInput = {
  receiver: ReceiverState;
  /** Changed in place. */
  model: ModelState;
  /** The stored clock value (`PersistedSync.hlc`). */
  hlc: bigint;
  nowMs: bigint;
  coupleKey: Uint8Array;
  knownOpTypes?: ReadonlySet<number>;
  ops: readonly StoredWire[];
};

export type ReapplyResult = {
  /** The clock value after observing the hlc of every op that reached the model. */
  hlc: bigint;
  results: { device: string; counter: bigint; status: ReapplyStatus }[];
  notices: ReceiveNotice[];
};

// ---- derived views of a receiver state ----

/** The receiver's stopped streams, as the reducer's `stopped` and `start.stopped` expect. */
export function stoppedOf(state: ReceiverState): Record<string, StopReason> {
  const out: Record<string, StopReason> = {};
  for (const [device, s] of Object.entries(state.stopped)) out[device] = s.reason;
  return out;
}

/** Authors with a gap-buffered item, as the reducer's `openGaps` and `start.openGaps` expect. */
export function openGapsOf(state: ReceiverState): string[] {
  return [...new Set(state.pending.map((p) => p.device))];
}

// ---- applying one outcome ----

type Failure = { status: 'failed'; reason: ReceiveNoticeReason };
type Applied = { status: 'applied' } | { status: 'skipped_system' } | Failure;

/** One op's fields into the model. System ops (device_add) are not for the model. */
function applyFields(model: ModelState, f: OpFields, roster: Roster): Applied {
  if (!isDataOpType(f.opType)) return { status: 'skipped_system' };
  const m = toModelOp(f);
  if (!m.ok) return { status: 'failed', reason: m.reason };
  const r = applyOp(model, m.op, roster);
  switch (r.status) {
    case 'applied':
    case 'unsupported':
      return { status: 'applied' };
    case 'rejected':
      return { status: 'failed', reason: 'payload_invalid' };
    case 'ignored':
      return r.reason === 'unknown_device'
        ? { status: 'failed', reason: 'unknown_author' }
        : { status: 'skipped_system' };
  }
}

/** Compile-time exhaustiveness: the argument is `never` once every case is handled. */
export function assertNever(x: never): never {
  throw new Error(
    `receive path: unhandled outcome ${JSON.stringify(x, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`,
  );
}

const BUCKET = 256n;

/** The ciphertext hash the receiver recorded when it accepted (device, counter). */
function acceptedHash(state: ReceiverState, device: string, counter: bigint): string | undefined {
  return state.hashes[device]?.[(counter / BUCKET).toString()]?.[counter.toString()];
}

/**
 * The exact wire of an op that arrived as a follow-up: a gap-buffered or parked item of the
 * state before the call. Several parked wires can share (device, counter), so the one whose
 * ciphertext hash the receiver recorded and whose signature verifies is the one that ran.
 */
function followUpWire(before: ReceiverState, after: ReceiverState, o: OpFields): Uint8Array {
  const candidates = [
    ...before.pending.filter((p) => p.device === o.device && p.counter === o.counter),
    ...before.parked.filter((p) => p.device === o.device && p.counter === o.counter),
  ];
  const signer = after.roster.find((e) => bytesToHex(e.dr.deviceId) === o.device);
  const want = acceptedHash(after, o.device, o.counter);
  for (const c of candidates) {
    let parsed: ParsedWire;
    try {
      parsed = parseWire(c.wire);
    } catch (e) {
      if (e instanceof DecodeError) continue;
      throw e;
    }
    if (want !== undefined && bytesToHex(sha256(parsed.nonce, parsed.ct)) !== want) continue;
    if (signer !== undefined && !verifyWireSig(parsed, signer.dr.signPk)) continue;
    return c.wire;
  }
  // Receiver contract: a follow-up only comes from the buffered or parked items. A miss is a bug.
  throw new Error('receive path: no stored wire for an applied follow-up');
}

class Accumulator {
  readonly clock: HlcClock;
  readonly appliedOps: PersistedOp[] = [];
  readonly notices: ReceiveNotice[] = [];
  private order: number;
  private readonly nowNumber: number;

  constructor(
    readonly model: ModelState,
    hlc: bigint,
    nowMs: bigint,
    nextOrder: number,
  ) {
    this.clock = new HlcClock(hlc);
    this.order = nextOrder;
    this.nowNumber = Number(nowMs);
  }

  private log(device: string, counter: bigint, wire: Uint8Array): void {
    this.appliedOps.push({ order: this.order, device, counter, wire: wire.slice() });
    this.order += 1;
  }

  private note(device: string, counter: bigint, reason: ReceiveNoticeReason) {
    this.notices.push({ code: 'bad_item', device, counter, reason });
  }

  /** Handles `[outcome, ...followUps]` of one receiver call. `mainWire` is the item that ran. */
  absorb(before: ReceiverState, r: ReceiveResult, mainWire: Uint8Array): void {
    const roster = rosterOf(r.state);
    [r.outcome, ...r.followUps].forEach((o, i) => {
      switch (o.type) {
        case 'applied':
        case 'hlc_flagged': {
          this.log(o.device, o.counter, i === 0 ? mainWire : followUpWire(before, r.state, o));
          // A flagged hlc is not adopted by the clock; the op still keeps the author's value.
          this.clock.receive(o.hlc, this.nowNumber);
          const a = applyFields(this.model, o, roster);
          if (a.status === 'failed') this.note(o.device, o.counter, a.reason);
          break;
        }
        case 'skipped_unknown_type':
          this.log(o.device, o.counter, o.raw);
          break;
        // No notice from here: the reducer raises these from `items` (stream stops, consumed
        // bad items). Others kept nothing: the receiver holds them or they are never valid.
        // All are listed so that a new ReceiveOutcome kind is a compile error, not a drop.
        case 'update_required':
        case 'equivocation':
        case 'consumed_bad_item':
        case 'duplicate':
        case 'gap':
        case 'parked':
        case 'dropped_bad_sig':
        case 'rejected':
          break;
        default:
          assertNever(o);
      }
    });
  }

  batch(receiver: ReceiverState): ReceiveBatch {
    const hlc = this.clock.value;
    return {
      receiver,
      hlc,
      parts: { receiver: encodeReceiverState(receiver), appliedOps: this.appliedOps, hlc },
      stopped: stoppedOf(receiver),
      openGaps: openGapsOf(receiver),
      notices: this.notices,
    };
  }
}

const contextOf = (env: ReceiveEnv): ReceiveContext => ({
  coupleKey: env.coupleKey,
  nowMs: env.nowMs,
  highestSentCounter: env.highestSentCounter,
  knownOpTypes: env.knownOpTypes ?? KNOWN_OP_TYPES,
});

/** The author in the (unauthenticated) header, or null when the wire does not parse. */
function headerDevice(wire: Uint8Array): string | null {
  try {
    return bytesToHex(parseWire(wire).hdr.deviceId);
  } catch (e) {
    if (e instanceof DecodeError) return null;
    throw e;
  }
}

/**
 * Runs every item of one `ops` frame through the receiver and into the model. The result
 * holds the new receiver, the clock, the per-item results and the commit parts, in the
 * shape of the reducer's `ops_processed` event.
 *
 * `input.model` is changed in place, before anything is committed. The driver must reload
 * the model, the receiver and the hlc from the Store on a failed commit AND on any throw
 * from this function.
 */
export function processOps(input: ProcessOpsInput): ProcessOpsResult {
  const ctx = contextOf(input);
  const acc = new Accumulator(input.model, input.hlc, input.nowMs, input.nextOrder);
  const items: ProcessedItem[] = [];
  let state = input.receiver;
  for (const item of input.items) {
    const device = headerDevice(item.env);
    const r = receiveOp(state, item.env, ctx);
    acc.absorb(state, r, item.env);
    items.push({ seq: item.seq, device, outcome: r.outcome, followUps: r.followUps });
    state = r.state;
  }
  return { ...acc.batch(state), items };
}

/**
 * After an app update widened `knownOpTypes`: clears the update stop of `device` with
 * `resumeStopped`, re-feeds its stored raw item and applies what that runs, as `processOps`
 * does. The driver commits `parts`, then emits the reducer's `stream_resumed`. A stream that
 * is not stopped, or stopped for equivocation, comes back unchanged with a `rejected` outcome.
 *
 * `input.model` is changed in place, before the commit: reload the model, the receiver and
 * the hlc from the Store on a failed commit AND on any throw from this function.
 */
export function resumeAndApply(input: ResumeInput): ResumeResult {
  const ctx = contextOf(input);
  const acc = new Accumulator(input.model, input.hlc, input.nowMs, input.nextOrder);
  const stop = Object.prototype.hasOwnProperty.call(input.receiver.stopped, input.device)
    ? input.receiver.stopped[input.device]
    : undefined;
  const r = resumeStopped(input.receiver, input.device, ctx);
  acc.absorb(input.receiver, r, stop?.raw ?? new Uint8Array(0));
  return { ...acc.batch(r.state), outcome: r.outcome, followUps: r.followUps };
}

/**
 * Opens stored wires and applies the ones whose type is in `knownOpTypes` (default
 * `KNOWN_OP_TYPES`), with `parseWire`, `openInner`, `toModelOp` and `applyOp`; never
 * through `receiveOp`, because their counters are already consumed. Applying is idempotent,
 * so the whole log can be passed. The roster comes from `receiver` plus our own device, so
 * our own ops apply before our `device_add` lands.
 *
 * Every op that reaches the model also feeds `HlcClock.receive` (as in `processOps`), so an
 * op skipped as unknown and applied after an update cannot leave our clock behind it. A
 * flagged (too far ahead) hlc is not adopted. The new value is `result.hlc`; commit it.
 *
 * `input.model` is changed in place: reload the model, the receiver and the hlc from the
 * Store on a failed commit AND on any throw from this function.
 */
export function reapplyUnknown(input: ReapplyInput): ReapplyResult {
  const known = input.knownOpTypes ?? KNOWN_OP_TYPES;
  const roster = rosterOf(input.receiver);
  const notices: ReceiveNotice[] = [];
  const results: ReapplyResult['results'] = [];
  const clock = new HlcClock(input.hlc);
  const nowNumber = Number(input.nowMs);
  for (const stored of input.ops) {
    const { device, counter } = stored;
    const done = (status: ReapplyStatus) => results.push({ device, counter, status });
    let fields: OpFields;
    try {
      const inner = openInner(parseWire(stored.wire), input.coupleKey);
      if (bytesToHex(inner.deviceId) !== device || inner.counter !== counter) {
        done('unreadable');
        continue;
      }
      fields = {
        device,
        counter,
        hlc: inner.hlc,
        opType: inner.opType,
        flags: inner.flags,
        vv: inner.vv,
        payload: inner.payload,
      };
    } catch (e) {
      if (e instanceof DecodeError || e instanceof OpenError) {
        done('unreadable');
        continue;
      }
      throw e;
    }
    if (!isDataOpType(fields.opType)) {
      done('skipped_system');
      continue;
    }
    if (!known.has(fields.opType)) {
      done('still_unknown');
      continue;
    }
    clock.receive(fields.hlc, nowNumber);
    const a = applyFields(input.model, fields, roster);
    if (a.status === 'failed') {
      notices.push({ code: 'bad_item', device, counter, reason: a.reason });
      done('rejected');
    } else {
      done(a.status);
    }
  }
  return { hlc: clock.value, results, notices };
}
