import { bytesToHex } from '@noble/hashes/utils.js';
import { DecodeError, equalBytes } from './bytes';
import { hlcTooFarAhead } from '../hlc';
import { deviceIdOf, sha256 } from './kdf';
import { HDR_LEN, decodeHdr } from './layouts';
import type { Hdr, RosterEntry } from './layouts';
import { ENV_MAX, MAX_PENDING } from './limits';
import { OpenError, openInner, parseWire, verifyWireSig } from './seal';
import type { ParsedWire, VvEntry } from './seal';
import { addDevice, hasFreeSlot } from './roster';

// The receiver reducer for rules 1 to 9 of section 3.3 of the sync protocol,
// as the envelope design's "Outcome table" clarifies rules 6 to 8:
//
//   - classify the item by the signed header counter first;
//   - open only the item that is next in line (applied + 1);
//   - a duplicate (counter <= applied) is never opened: its ciphertext hash is
//     compared with the one we accepted (same: ignored, different: equivocation);
//   - a gap (counter > applied + 1) is buffered unopened, bounded by MAX_PENDING,
//     and checked when it becomes next.
//
// The reducer is pure. The state is plain data (records keyed by lowercase hex
// device id, bigint counters, Uint8Array bytes). A persistence layer must encode
// bigint and Uint8Array itself; nothing else needs conversion. `receiveOp`
// never mutates the state it is given.
//
// Counter 0 is never valid (a new space starts at 1). Counter 2^64 - 1 is the
// last position; bigint arithmetic cannot overflow, and after it every counter
// is a duplicate.
//
// Pending policy: gap-buffered items and parked items share one bound,
// MAX_PENDING in total. When it is full the NEWEST arrival is dropped
// (`rejected pending_full`) and the older items stay. Dropped items are not
// lost: the relay still holds them and the phone re-requests them once the
// hole is filled or the roster has changed.
//
// The roster grows only from `device_add` ops (0x0001), validated in roster.ts
// when the op is next in line. An invalid one is a validly signed bad item: it
// consumes the author's counter, applies nothing and leaves the roster alone
// (`consumed_bad_item`, reason from `addDevice`). A signer outside the roster is `parked` (raw bytes kept,
// signature unchecked, nothing applied) while a slot is still free, and is
// retried after every roster change. With both slots held no unknown device
// can ever become valid, so such an item is `rejected unknown_device`.

const WIRE_V = 1;
const KIND_OP = 1;
const KEY_CLASS_COUPLE = 0;
const EPOCH_1A = 1;
const KEY_LEN = 32;
const ID_LEN = 16;
const FLAG_CRITICAL = 0x01;
const OP_DEVICE_ADD = 0x0001;
const OP_DATA_MIN = 0x0100;
const BUCKET = 256n;

export type UpdateReason = 'version' | 'kind' | 'key_class' | 'epoch' | 'unknown_critical_type';
export type StopReason = 'equivocation' | UpdateReason;
export type ConsumedReason =
  | 'aead'
  | 'malformed'
  | 'inner_mismatch'
  | 'padding'
  | 'vv_ahead'
  | 'flags'
  // device_add checks (roster.ts)
  | 'bad_device_id'
  | 'bad_signer'
  | 'same_slot'
  | 'occupied';
export type RejectReason =
  | 'malformed'
  | 'wrong_couple'
  | 'unknown_device'
  | 'counter_zero'
  | 'stream_stopped'
  | 'not_stopped'
  | 'pending_full';

/** An item from a gap, signature verified, kept unopened until it is next. */
export type PendingItem = {
  readonly device: string;
  readonly counter: bigint;
  /** Hex SHA-256 over nonce || ct. */
  readonly hash: string;
  readonly wire: Uint8Array;
};

/** An item from a signer not on the roster yet. Unverified; applied nothing. */
export type ParkedItem = {
  readonly device: string;
  readonly counter: bigint;
  readonly wire: Uint8Array;
};

/** An author whose stream is stopped. `raw` is the item that stopped it. */
export type StoppedStream = {
  readonly reason: StopReason;
  readonly counter: bigint;
  readonly raw: Uint8Array;
};

type HashBuckets = Readonly<Record<string, Readonly<Record<string, string>>>>;

export type ReceiverState = {
  readonly coupleId: Uint8Array;
  readonly selfDeviceId: Uint8Array;
  readonly roster: readonly RosterEntry[];
  /** Hex device id to the highest counter applied or consumed. Absent means 0. */
  readonly applied: Readonly<Record<string, bigint>>;
  /**
   * Hex device id to bucketed hashes of every accepted or consumed ciphertext:
   * bucket (counter / 256, decimal) to counter (decimal) to hex SHA-256. The
   * buckets keep a copy per op small on a long log.
   */
  readonly hashes: Readonly<Record<string, HashBuckets>>;
  readonly pending: readonly PendingItem[];
  /** Items from unknown signers, in arrival order, retried after a roster change. */
  readonly parked: readonly ParkedItem[];
  /** Hex device id to the reason its stream is stopped. */
  readonly stopped: Readonly<Record<string, StoppedStream>>;
};

export type OpFields = {
  device: string;
  counter: bigint;
  hlc: bigint;
  opType: number;
  flags: number;
  vv: VvEntry[];
  payload: Uint8Array;
};

export type ReceiveOutcome =
  | ({ type: 'applied' } & OpFields)
  | ({ type: 'hlc_flagged'; flagged: true } & OpFields)
  | { type: 'duplicate'; device: string; counter: bigint }
  | { type: 'equivocation'; device: string; counter: bigint }
  | { type: 'gap'; device: string; expected: bigint }
  | { type: 'parked'; device: string }
  | { type: 'dropped_bad_sig' }
  | { type: 'consumed_bad_item'; device: string; counter: bigint; reason: ConsumedReason }
  | {
      type: 'update_required';
      device: string;
      counter: bigint;
      reason: UpdateReason;
      raw: Uint8Array;
    }
  | {
      type: 'skipped_unknown_type';
      device: string;
      counter: bigint;
      opType: number;
      raw: Uint8Array;
    }
  | { type: 'rejected'; reason: RejectReason };

export type ReceiveContext = {
  coupleKey: Uint8Array;
  nowMs: bigint;
  /** Our own highest sent counter; a vv entry for us above it is a bad item. */
  highestSentCounter: bigint;
  /**
   * Op types this build understands, beyond device_add (0x0001). The envelope
   * layer treats payloads as opaque, so the data model supplies its types.
   * Omitted: every type but 0x0001 is unknown.
   */
  knownOpTypes?: ReadonlySet<number>;
};

export type ReceiveResult = {
  state: ReceiverState;
  /** What happened to the item passed in. */
  outcome: ReceiveOutcome;
  /**
   * Buffered items that became next as a result, then parked items retried
   * after a roster change, in the order they ran.
   */
  followUps: ReceiveOutcome[];
};

export function createReceiverState(p: {
  coupleId: Uint8Array;
  selfDeviceId: Uint8Array;
  roster: RosterEntry[];
}): ReceiverState {
  if (!(p.coupleId instanceof Uint8Array) || p.coupleId.length !== ID_LEN) {
    throw new Error('coupleId must be 16 bytes');
  }
  if (!(p.selfDeviceId instanceof Uint8Array) || p.selfDeviceId.length !== ID_LEN) {
    throw new Error('selfDeviceId must be 16 bytes');
  }
  for (const e of p.roster) {
    if (!equalBytes(deviceIdOf(e.dr.signPk), e.dr.deviceId)) {
      throw new Error('roster entry device id is not derived from its sign key');
    }
  }
  return {
    coupleId: p.coupleId.slice(),
    selfDeviceId: p.selfDeviceId.slice(),
    roster: [...p.roster],
    applied: {},
    hashes: {},
    pending: [],
    parked: [],
    stopped: {},
  };
}

// ---- state helpers (copy on write) ----

function appliedOf(state: ReceiverState, dev: string): bigint {
  return state.applied[dev] ?? 0n;
}

/** Gap-buffered and parked items share the MAX_PENDING bound. */
function heldCount(state: ReceiverState): number {
  return state.pending.length + state.parked.length;
}

function getHash(state: ReceiverState, dev: string, counter: bigint): string | undefined {
  return state.hashes[dev]?.[(counter / BUCKET).toString()]?.[counter.toString()];
}

function putHash(hashes: ReceiverState['hashes'], dev: string, counter: bigint, hash: string) {
  const bucket = (counter / BUCKET).toString();
  const perDevice = hashes[dev] ?? {};
  return {
    ...hashes,
    [dev]: {
      ...perDevice,
      [bucket]: { ...perDevice[bucket], [counter.toString()]: hash },
    },
  };
}

/** The counter at `counter` is applied or consumed: advance and remember the hash. */
function advance(state: ReceiverState, dev: string, counter: bigint, hash: string): ReceiverState {
  return {
    ...state,
    applied: { ...state.applied, [dev]: counter },
    hashes: putHash(state.hashes, dev, counter, hash),
  };
}

function stop(
  state: ReceiverState,
  dev: string,
  reason: StopReason,
  counter: bigint,
  wire: Uint8Array,
): ReceiverState {
  return {
    ...state,
    stopped: { ...state.stopped, [dev]: { reason, counter, raw: wire.slice() } },
    // The relay keeps the log; the author's buffered items are replayed after the update.
    pending: state.pending.filter((p) => p.device !== dev),
  };
}

function findActive(state: ReceiverState, deviceId: Uint8Array): RosterEntry | undefined {
  for (const e of state.roster) {
    if (e.status !== 0) continue;
    if (!equalBytes(e.dr.deviceId, deviceId)) continue;
    // Rule 3: the id must equal the derivation from the entry's sign_pk.
    if (!equalBytes(deviceIdOf(e.dr.signPk), deviceId)) continue;
    return e;
  }
  return undefined;
}

function rosterHas(state: ReceiverState, deviceId: Uint8Array): boolean {
  return state.roster.some((e) => equalBytes(e.dr.deviceId, deviceId));
}

/**
 * Rule 3 for an id not on the roster: keep the raw bytes. The signature
 * cannot be checked without the key, so nothing here is trusted or applied.
 */
function park(state: ReceiverState, wire: Uint8Array, hdr: Hdr): ReceiveResult {
  const dev = bytesToHex(hdr.deviceId);
  if (hdr.counter === 0n) return rejected(state, 'counter_zero');
  const outcome: ReceiveOutcome = { type: 'parked', device: dev };
  // Compare whole wires: the signature is unchecked, so a junk copy with the
  // same ciphertext must not shadow the genuine item.
  if (state.parked.some((x) => equalBytes(x.wire, wire))) {
    return { state, outcome, followUps: [] };
  }
  if (heldCount(state) >= MAX_PENDING) return rejected(state, 'pending_full');
  const item: ParkedItem = { device: dev, counter: hdr.counter, wire: wire.slice() };
  return { state: { ...state, parked: [...state.parked, item] }, outcome, followUps: [] };
}

function ciphertextHash(p: ParsedWire): string {
  return bytesToHex(sha256(p.nonce, p.ct));
}

function isKnownType(opType: number, ctx: ReceiveContext): boolean {
  return opType === OP_DEVICE_ADD || (ctx.knownOpTypes?.has(opType) ?? false);
}

// ---- the next-in-line item ----

/** Rules 5 to 9 for the item at applied + 1. The signature is already verified. */
function processNext(
  state: ReceiverState,
  p: ParsedWire,
  wire: Uint8Array,
  hash: string,
  ctx: ReceiveContext,
): { state: ReceiverState; outcome: ReceiveOutcome } {
  const hdr: Hdr = p.hdr;
  const dev = bytesToHex(hdr.deviceId);
  const counter = hdr.counter;

  const stopWith = (reason: UpdateReason) => ({
    state: stop(state, dev, reason, counter, wire),
    outcome: {
      type: 'update_required',
      device: dev,
      counter,
      reason,
      raw: wire.slice(),
    } as ReceiveOutcome,
  });
  const consume = (reason: ConsumedReason) => ({
    state: advance(state, dev, counter, hash),
    outcome: { type: 'consumed_bad_item', device: dev, counter, reason } as ReceiveOutcome,
  });

  // Rule 5: reserved for 1b. Validly signed, so keep the bytes and stop.
  if (hdr.keyClass !== KEY_CLASS_COUPLE) return stopWith('key_class');
  if (hdr.epoch !== EPOCH_1A) return stopWith('epoch');

  // Rules 6 and 7: open, then the inner checks. A failure consumes the counter.
  let inner;
  try {
    inner = openInner(p, ctx.coupleKey);
  } catch (e) {
    if (e instanceof OpenError) return consume(e.code);
    throw e;
  }
  // Flag bits other than CRITICAL must be zero (section 3.2).
  if ((inner.flags & ~FLAG_CRITICAL) !== 0) return consume('flags');
  // Rule 8: our own vv entry must not exceed what we have sent.
  for (const e of inner.vv) {
    if (equalBytes(e.deviceId, state.selfDeviceId) && e.counter > ctx.highestSentCounter) {
      return consume('vv_ahead');
    }
  }

  // Rule 9: type known? Else section 7.
  if (!isKnownType(inner.opType, ctx)) {
    const critical = (inner.flags & FLAG_CRITICAL) !== 0;
    // 0x0000 to 0x00FF is system space: an unknown system op is always CRITICAL.
    if (critical || inner.opType < OP_DATA_MIN) return stopWith('unknown_critical_type');
    return {
      state: advance(state, dev, counter, hash),
      outcome: {
        type: 'skipped_unknown_type',
        device: dev,
        counter,
        opType: inner.opType,
        raw: wire.slice(),
      },
    };
  }

  // A device_add must be valid against the roster now. Otherwise it is a bad
  // item like any other: the counter is consumed, nothing is applied.
  let roster = state.roster;
  if (inner.opType === OP_DEVICE_ADD) {
    const added = addDevice(state.roster, hdr.deviceId, inner.payload);
    if (!added.ok) return consume(added.reason);
    roster = added.roster;
  }

  const fields: OpFields = {
    device: dev,
    counter,
    hlc: inner.hlc,
    opType: inner.opType,
    flags: inner.flags,
    vv: inner.vv,
    payload: inner.payload,
  };
  // Rule 7: too far ahead of local time is flagged; the stored hlc stays the author's.
  const flagged = hlcTooFarAhead(inner.hlc, ctx.nowMs);
  return {
    state: advance({ ...state, roster }, dev, counter, hash),
    outcome: flagged
      ? { type: 'hlc_flagged', flagged: true, ...fields }
      : { type: 'applied', ...fields },
  };
}

/** Runs buffered items of one author that have become next. */
function drain(
  start: ReceiverState,
  dev: string,
  ctx: ReceiveContext,
): { state: ReceiverState; outcomes: ReceiveOutcome[] } {
  let state = start;
  const outcomes: ReceiveOutcome[] = [];
  for (;;) {
    if (state.stopped[dev] !== undefined) break;
    const want = appliedOf(state, dev) + 1n;
    const item = state.pending.find((p) => p.device === dev && p.counter === want);
    if (item === undefined) break;
    state = { ...state, pending: state.pending.filter((p) => p !== item) };
    // Stored items were parsed and signature-verified when they were buffered.
    const parsed = parseWire(item.wire);
    const step = processNext(state, parsed, item.wire, item.hash, ctx);
    state = step.state;
    outcomes.push(step.outcome);
  }
  return { state, outcomes };
}

function rejected(state: ReceiverState, reason: RejectReason): ReceiveResult {
  return { state, outcome: { type: 'rejected', reason }, followUps: [] };
}

/** One wire envelope through rules 1 to 9, without the parked retry. */
function receiveOne(state: ReceiverState, wire: Uint8Array, ctx: ReceiveContext): ReceiveResult {
  if (!(wire instanceof Uint8Array) || wire.length < HDR_LEN || wire.length > ENV_MAX) {
    return rejected(state, 'malformed');
  }

  let hdr: Hdr;
  try {
    hdr = decodeHdr(wire.subarray(0, HDR_LEN));
  } catch (e) {
    if (e instanceof DecodeError) return rejected(state, 'malformed');
    throw e;
  }

  // Rule 1. Unauthenticated, so the reducer does not change state: the driver
  // stops at this relay seq and keeps the bytes (section 7).
  if (hdr.v !== WIRE_V || hdr.kind !== KIND_OP) {
    return {
      state,
      outcome: {
        type: 'update_required',
        device: bytesToHex(hdr.deviceId),
        counter: hdr.counter,
        reason: hdr.v !== WIRE_V ? 'version' : 'kind',
        raw: wire.slice(),
      },
      followUps: [],
    };
  }

  // Rule 2, before any crypto.
  if (!equalBytes(hdr.coupleId, state.coupleId)) return rejected(state, 'wrong_couple');

  let parsed: ParsedWire;
  try {
    parsed = parseWire(wire);
  } catch (e) {
    if (e instanceof DecodeError) return rejected(state, 'malformed');
    throw e;
  }

  // Rule 3.
  const entry = findActive(state, hdr.deviceId);
  if (entry === undefined) {
    // Revoked, or unknown with no free slot: it can never become valid.
    if (rosterHas(state, hdr.deviceId) || !hasFreeSlot(state.roster)) {
      return rejected(state, 'unknown_device');
    }
    return park(state, wire, hdr);
  }

  // Rule 4: drop relay junk; the counter does not move.
  if (!verifyWireSig(parsed, entry.dr.signPk)) {
    return { state, outcome: { type: 'dropped_bad_sig' }, followUps: [] };
  }

  const dev = bytesToHex(hdr.deviceId);
  if (state.stopped[dev] !== undefined) return rejected(state, 'stream_stopped');
  const counter = hdr.counter;
  if (counter === 0n) return rejected(state, 'counter_zero');

  const hash = ciphertextHash(parsed);
  const applied = appliedOf(state, dev);
  const equivocation = (): ReceiveResult => ({
    state: stop(state, dev, 'equivocation', counter, wire),
    outcome: { type: 'equivocation', device: dev, counter },
    followUps: [],
  });
  const duplicate = (): ReceiveResult => ({
    state,
    outcome: { type: 'duplicate', device: dev, counter },
    followUps: [],
  });

  // Rule 8, from the signed header counter. A duplicate is never opened.
  if (counter <= applied) {
    const seen = getHash(state, dev, counter);
    return seen === undefined || seen === hash ? duplicate() : equivocation();
  }

  const buffered = state.pending.find((p) => p.device === dev && p.counter === counter);
  if (buffered !== undefined && buffered.hash !== hash) return equivocation();

  if (counter > applied + 1n) {
    if (buffered !== undefined) return duplicate();
    if (heldCount(state) >= MAX_PENDING) return rejected(state, 'pending_full');
    const item: PendingItem = { device: dev, counter, hash, wire: wire.slice() };
    return {
      state: { ...state, pending: [...state.pending, item] },
      outcome: { type: 'gap', device: dev, expected: applied + 1n },
      followUps: [],
    };
  }

  // Next in line. A buffered copy of the same bytes is replaced by this arrival.
  const base: ReceiverState =
    buffered === undefined
      ? state
      : { ...state, pending: state.pending.filter((p) => p !== buffered) };
  const step = processNext(base, parsed, wire, hash, ctx);
  const rest = drain(step.state, dev, ctx);
  return { state: rest.state, outcome: step.outcome, followUps: rest.outcomes };
}

/**
 * Retries every parked item after the roster changed, in arrival order. An
 * item that is still unknown parks again. A device_add applied during the
 * retry changes the roster once more, so the loop runs again; the roster has
 * two slots, so it ends.
 */
function retryParked(
  start: ReceiverState,
  since: ReceiverState['roster'],
  ctx: ReceiveContext,
): { state: ReceiverState; outcomes: ReceiveOutcome[] } {
  let state = start;
  let seen = since;
  const outcomes: ReceiveOutcome[] = [];
  while (state.roster !== seen && state.parked.length > 0) {
    seen = state.roster;
    const items = state.parked;
    state = { ...state, parked: [] };
    for (const item of items) {
      const r = receiveOne(state, item.wire, ctx);
      state = r.state;
      outcomes.push(r.outcome, ...r.followUps);
    }
  }
  return { state, outcomes };
}

/** Receives one wire envelope. Never mutates `state`. */
export function receiveOp(
  state: ReceiverState,
  wire: Uint8Array,
  ctx: ReceiveContext,
): ReceiveResult {
  if (!(ctx.coupleKey instanceof Uint8Array) || ctx.coupleKey.length !== KEY_LEN) {
    throw new Error('coupleKey must be 32 bytes');
  }
  if (typeof ctx.nowMs !== 'bigint' || typeof ctx.highestSentCounter !== 'bigint') {
    throw new Error('nowMs and highestSentCounter must be bigint');
  }
  const first = receiveOne(state, wire, ctx);
  if (first.state.roster === state.roster) return first;
  const retry = retryParked(first.state, state.roster, ctx);
  return {
    state: retry.state,
    outcome: first.outcome,
    followUps: [...first.followUps, ...retry.outcomes],
  };
}

const UPDATE_REASONS: ReadonlySet<StopReason> = new Set<StopReason>([
  'version',
  'kind',
  'key_class',
  'epoch',
  'unknown_critical_type',
]);

/**
 * Resumes an author whose stream stopped for an update-required reason, after
 * an app update widened what this build understands. The stop is cleared and
 * the stored raw item runs through `receiveOp` again; the result is that call's.
 * If the item is still unreadable the stop returns with it.
 *
 * An equivocation stop is never cleared: the state comes back unchanged with
 * `rejected stream_stopped`. A device that is not stopped gets the state back
 * unchanged with `rejected not_stopped`. Never mutates `state`.
 *
 * Items the author sent after the stopped one were not kept by the reducer
 * (the relay still holds them), so the caller re-requests them from the relay.
 */
export function resumeStopped(
  state: ReceiverState,
  device: string,
  ctx: ReceiveContext,
): ReceiveResult {
  const stopped = Object.prototype.hasOwnProperty.call(state.stopped, device)
    ? state.stopped[device]
    : undefined;
  if (stopped === undefined) return rejected(state, 'not_stopped');
  if (!UPDATE_REASONS.has(stopped.reason)) return rejected(state, 'stream_stopped');

  const rest = Object.fromEntries(Object.entries(state.stopped).filter(([d]) => d !== device));
  const result = receiveOp({ ...state, stopped: rest }, stopped.raw, ctx);
  if (result.outcome.type !== 'update_required' || result.state.stopped[device] !== undefined) {
    return result;
  }
  // Rules 1 (version, kind) report without stopping, so put the stop back.
  return {
    ...result,
    state: { ...result.state, stopped: { ...result.state.stopped, [device]: stopped } },
  };
}
