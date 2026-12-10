import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { DecodeError } from './bytes';
import { sha256 } from './kdf';
import { DR_LEN, HDR_LEN, checkDR, decodeDR, encodeDR } from './layouts';
import type { RosterEntry } from './layouts';
import { ENV_MAX, MAX_PENDING } from './limits';
import type { ParkedItem, PendingItem, ReceiverState, StopReason, StoppedStream } from './receive';
import { parseWire } from './seal';
import type { ParsedWire } from './seal';

// The persisted form of a ReceiverState: one JSON text, version 1.
//
// Disk is not trusted, so `decodeReceiverState` validates every field and throws
// `ReceiverCodecError` (a closed code plus a field path) on the first problem.
// Neither the code nor the path ever carries a value from the input: map keys
// show as `*`, array positions as `[]`.
//
// Shape (all keys required, none extra):
//   v 1, coupleId and selfDeviceId (32 hex), roster (at most two entries, each
//   the 1265-byte device record in hex plus status, finalCounter, authority),
//   applied (device to counter), hashes (device to bucket to counter to 64 hex),
//   pending, parked, stopped (device to reason, counter, raw).
// Cross checks: every `applied` and `stopped` key is a roster device (the receiver
// only advances or stops active roster devices); every `pending` wire parses, its
// header names the item's device and counter, and the stored hash is SHA-256 over
// its nonce and ciphertext, so a drain can never trust a hash that is not the
// wire's; every `parked` wire parses and its header names the item's device and
// counter (parked content is otherwise untrusted: the signature is unchecked).
// Not checked: that `hashes` only holds counters at or below `applied`.
// Counters are canonical decimal strings (no sign, no leading zero, at most
// u64), bytes are lowercase hex of the exact length. The output is
// deterministic: map keys are written in sorted order, arrays keep their order.

const VERSION = 1;
const ID_LEN = 16;
const HASH_LEN = 32;
const U64_MAX = 0xffffffffffffffffn;
const BUCKET = 256n;
const MAX_ROSTER = 2;
const STOP_REASONS: ReadonlySet<string> = new Set<StopReason>([
  'equivocation',
  'version',
  'kind',
  'key_class',
  'epoch',
  'unknown_critical_type',
]);

export type ReceiverCodecCode =
  /** The text is not JSON, or not a string. */
  | 'syntax'
  /** `v` is missing or is not 1. */
  | 'version'
  /** A wrong type, a missing or extra key, bad hex, or a non-canonical number. */
  | 'field'
  /** A hex string of the wrong length. */
  | 'length'
  /** A number outside its bound, or a hash filed under the wrong bucket. */
  | 'range'
  /** A roster entry that fails the device record checks, or a duplicate slot or device. */
  | 'roster'
  /** More buffered items than MAX_PENDING. */
  | 'limit';

export class ReceiverCodecError extends Error {
  readonly code: ReceiverCodecCode;
  readonly path: string;

  constructor(code: ReceiverCodecCode, path: string) {
    super(`receiver state: ${code} at ${path === '' ? '(root)' : path}`);
    this.name = 'ReceiverCodecError';
    this.code = code;
    this.path = path;
  }
}

// ---- encode ----

/** Numeric order of canonical decimal strings: shorter first, then lexicographic. */
function byNumber(a: string, b: string): number {
  return a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sortedEntries<V>(
  rec: Readonly<Record<string, V>>,
  cmp: (a: string, b: string) => number,
): [string, V][] {
  return Object.keys(rec)
    .sort(cmp)
    .map((k) => [k, rec[k] as V]);
}

function mapOf<V, W>(
  rec: Readonly<Record<string, V>>,
  cmp: (a: string, b: string) => number,
  f: (v: V) => W,
): Record<string, W> {
  const out: Record<string, W> = {};
  for (const [k, v] of sortedEntries(rec, cmp)) out[k] = f(v);
  return out;
}

/** Deterministic JSON text for a receiver state. Equal states give equal text. */
export function encodeReceiverState(s: ReceiverState): string {
  const doc = {
    v: VERSION,
    coupleId: bytesToHex(s.coupleId),
    selfDeviceId: bytesToHex(s.selfDeviceId),
    roster: s.roster.map((e) => ({
      dr: bytesToHex(encodeDR(e.dr)),
      status: e.status,
      finalCounter: e.finalCounter.toString(),
      authority: e.authority,
    })),
    applied: mapOf(s.applied, byText, (c) => c.toString()),
    hashes: mapOf(s.hashes, byText, (buckets) =>
      mapOf(buckets, byNumber, (counters) => mapOf(counters, byNumber, (h) => h)),
    ),
    pending: s.pending.map((p) => ({
      device: p.device,
      counter: p.counter.toString(),
      hash: p.hash,
      wire: bytesToHex(p.wire),
    })),
    parked: s.parked.map((p) => ({
      device: p.device,
      counter: p.counter.toString(),
      wire: bytesToHex(p.wire),
    })),
    stopped: mapOf(s.stopped, byText, (x) => ({
      reason: x.reason,
      counter: x.counter.toString(),
      raw: bytesToHex(x.raw),
    })),
  };
  return JSON.stringify(doc);
}

// ---- decode ----

const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const HEX = /^[0-9a-f]*$/;

function fail(code: ReceiverCodecCode, path: string): never {
  throw new ReceiverCodecError(code, path);
}

/** A plain JSON object with exactly the given keys. */
function record(x: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) fail('field', path);
  const o = x as Record<string, unknown>;
  const have = Object.keys(o);
  if (have.length !== keys.length || !keys.every((k) => Object.hasOwn(o, k))) fail('field', path);
  return o;
}

/** A plain JSON object with arbitrary keys; the caller validates each key. */
function map(x: unknown, path: string): Record<string, unknown> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) fail('field', path);
  return x as Record<string, unknown>;
}

function list(x: unknown, path: string): unknown[] {
  if (!Array.isArray(x)) fail('field', path);
  return x;
}

/** Lowercase hex of the bytes' exact length. A non-string or bad digit is `field`. */
function hexExact(x: unknown, path: string, bytes: number): string {
  if (typeof x !== 'string' || !HEX.test(x)) fail('field', path);
  if (x.length !== bytes * 2) fail('length', path);
  return x;
}

/** Lowercase hex whose byte length is within [min, max]. */
function hexBounded(x: unknown, path: string, min: number, max: number): string {
  if (typeof x !== 'string' || !HEX.test(x)) fail('field', path);
  if (x.length % 2 !== 0 || x.length < min * 2 || x.length > max * 2) fail('length', path);
  return x;
}

function decimal(x: unknown, path: string, min: bigint, max: bigint = U64_MAX): bigint {
  if (typeof x !== 'string' || !DECIMAL.test(x)) fail('field', path);
  const n = BigInt(x);
  if (n < min || n > max) fail('range', path);
  return n;
}

function bit(x: unknown, path: string): 0 | 1 {
  if (x !== 0 && x !== 1) fail('field', path);
  return x;
}

function decodeRoster(x: unknown): RosterEntry[] {
  const items = list(x, 'roster');
  if (items.length > MAX_ROSTER) fail('length', 'roster');
  const out: RosterEntry[] = [];
  for (const item of items) {
    const o = record(item, 'roster[]', ['dr', 'status', 'finalCounter', 'authority']);
    const dr = hexExact(o['dr'], 'roster[].dr', DR_LEN);
    const status = bit(o['status'], 'roster[].status');
    const finalCounter = decimal(o['finalCounter'], 'roster[].finalCounter', 0n);
    const authority = bit(o['authority'], 'roster[].authority');
    let entry: RosterEntry;
    try {
      const device = decodeDR(hexToBytes(dr));
      checkDR(device);
      entry = { dr: device, status, finalCounter, authority };
    } catch (e) {
      if (e instanceof DecodeError) fail('roster', 'roster[].dr');
      throw e;
    }
    out.push(entry);
  }
  const [a, b] = out;
  if (a !== undefined && b !== undefined) {
    if (a.dr.slot === b.dr.slot || bytesToHex(a.dr.deviceId) === bytesToHex(b.dr.deviceId)) {
      fail('roster', 'roster');
    }
  }
  return out;
}

function rosterIds(roster: readonly RosterEntry[]): ReadonlySet<string> {
  return new Set(roster.map((e) => bytesToHex(e.dr.deviceId)));
}

function decodeApplied(x: unknown, ids: ReadonlySet<string>): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const [k, v] of Object.entries(map(x, 'applied'))) {
    hexExact(k, 'applied.*', ID_LEN);
    if (!ids.has(k)) fail('roster', 'applied.*');
    out[k] = decimal(v, 'applied.*', 1n);
  }
  return out;
}

function decodeHashes(x: unknown): Record<string, Record<string, Record<string, string>>> {
  const out: Record<string, Record<string, Record<string, string>>> = {};
  for (const [dev, buckets] of Object.entries(map(x, 'hashes'))) {
    hexExact(dev, 'hashes.*', ID_LEN);
    const perDevice: Record<string, Record<string, string>> = {};
    for (const [bucketKey, counters] of Object.entries(map(buckets, 'hashes.*'))) {
      const bucket = decimal(bucketKey, 'hashes.*.*', 0n, U64_MAX / BUCKET);
      const perBucket: Record<string, string> = {};
      for (const [counterKey, hash] of Object.entries(map(counters, 'hashes.*.*'))) {
        const counter = decimal(counterKey, 'hashes.*.*.*', 1n);
        if (counter / BUCKET !== bucket) fail('range', 'hashes.*.*.*');
        perBucket[counterKey] = hexExact(hash, 'hashes.*.*.*', HASH_LEN);
      }
      perDevice[bucketKey] = perBucket;
    }
    out[dev] = perDevice;
  }
  return out;
}

/** The same structural parse the receiver runs. Any failure is a `field` error on the wire. */
function parseItemWire(wire: Uint8Array, path: string): ParsedWire {
  try {
    return parseWire(wire);
  } catch {
    return fail('field', path);
  }
}

/** The wire's signed header must name the item's device and counter. */
function checkHeader(p: ParsedWire, device: string, counter: bigint, path: string): void {
  if (bytesToHex(p.hdr.deviceId) !== device) fail('field', `${path}.device`);
  if (p.hdr.counter !== counter) fail('field', `${path}.counter`);
}

function decodePending(x: unknown): PendingItem[] {
  return list(x, 'pending').map((item) => {
    const o = record(item, 'pending[]', ['device', 'counter', 'hash', 'wire']);
    const device = hexExact(o['device'], 'pending[].device', ID_LEN);
    const counter = decimal(o['counter'], 'pending[].counter', 1n);
    const hash = hexExact(o['hash'], 'pending[].hash', HASH_LEN);
    const wire = hexToBytes(hexBounded(o['wire'], 'pending[].wire', HDR_LEN, ENV_MAX));
    const parsed = parseItemWire(wire, 'pending[].wire');
    checkHeader(parsed, device, counter, 'pending[]');
    // Exactly as receive.ts computes it: hex SHA-256 over nonce || ct.
    if (bytesToHex(sha256(parsed.nonce, parsed.ct)) !== hash) fail('field', 'pending[].hash');
    return { device, counter, hash, wire };
  });
}

function decodeParked(x: unknown): ParkedItem[] {
  return list(x, 'parked').map((item) => {
    const o = record(item, 'parked[]', ['device', 'counter', 'wire']);
    const device = hexExact(o['device'], 'parked[].device', ID_LEN);
    const counter = decimal(o['counter'], 'parked[].counter', 1n);
    const wire = hexToBytes(hexBounded(o['wire'], 'parked[].wire', HDR_LEN, ENV_MAX));
    checkHeader(parseItemWire(wire, 'parked[].wire'), device, counter, 'parked[]');
    return { device, counter, wire };
  });
}

function decodeStopped(x: unknown, ids: ReadonlySet<string>): Record<string, StoppedStream> {
  const out: Record<string, StoppedStream> = {};
  for (const [dev, item] of Object.entries(map(x, 'stopped'))) {
    hexExact(dev, 'stopped.*', ID_LEN);
    if (!ids.has(dev)) fail('roster', 'stopped.*');
    const o = record(item, 'stopped.*', ['reason', 'counter', 'raw']);
    const reason = o['reason'];
    if (typeof reason !== 'string' || !STOP_REASONS.has(reason)) fail('field', 'stopped.*.reason');
    out[dev] = {
      reason: reason as StopReason,
      counter: decimal(o['counter'], 'stopped.*.counter', 1n),
      raw: hexToBytes(hexBounded(o['raw'], 'stopped.*.raw', HDR_LEN, ENV_MAX)),
    };
  }
  return out;
}

/**
 * Parses and validates a persisted receiver state. Throws only
 * `ReceiverCodecError`. The result shares nothing with the input text.
 */
export function decodeReceiverState(text: string): ReceiverState {
  if (typeof text !== 'string') fail('syntax', '');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail('syntax', '');
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) fail('field', '');
  if ((json as Record<string, unknown>)['v'] !== VERSION) fail('version', 'v');

  const o = record(json, '', [
    'v',
    'coupleId',
    'selfDeviceId',
    'roster',
    'applied',
    'hashes',
    'pending',
    'parked',
    'stopped',
  ]);
  const coupleId = hexToBytes(hexExact(o['coupleId'], 'coupleId', ID_LEN));
  const selfDeviceId = hexToBytes(hexExact(o['selfDeviceId'], 'selfDeviceId', ID_LEN));
  const roster = decodeRoster(o['roster']);
  const ids = rosterIds(roster);
  const state: ReceiverState = {
    coupleId,
    selfDeviceId,
    roster,
    applied: decodeApplied(o['applied'], ids),
    hashes: decodeHashes(o['hashes']),
    pending: decodePending(o['pending']),
    parked: decodeParked(o['parked']),
    stopped: decodeStopped(o['stopped'], ids),
  };
  if (state.pending.length + state.parked.length > MAX_PENDING) fail('limit', 'pending');
  return state;
}
