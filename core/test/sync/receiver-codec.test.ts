import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import * as fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { concat, len32 } from '../../src/sync/bytes';
import { deviceIdOf, sha256 } from '../../src/sync/kdf';
import { DR_LEN, HDR_LEN, encodeHdr } from '../../src/sync/layouts';
import type { RosterEntry } from '../../src/sync/layouts';
import { ENV_MAX, MAX_PENDING } from '../../src/sync/limits';
import { receiveOp } from '../../src/sync/receive';
import type { ReceiverState, StopReason } from '../../src/sync/receive';
import {
  ReceiverCodecError,
  decodeReceiverState,
  encodeReceiverState,
} from '../../src/sync/receiver-codec';
import { receiverFrom } from './vectors-build';
import type { Doc } from './vectors-build';

const U64_MAX = 0xffffffffffffffffn;
const STOP_REASONS: StopReason[] = [
  'equivocation',
  'version',
  'kind',
  'key_class',
  'epoch',
  'unknown_critical_type',
];

// ---- generators ----

const bytesN = (n: number) => fc.uint8Array({ minLength: n, maxLength: n });
const u64Arb = fc.bigInt({ min: 0n, max: U64_MAX });
const counterArb = fc.bigInt({ min: 1n, max: U64_MAX });
const hex32 = bytesN(16).map(bytesToHex);
const hash64 = bytesN(32).map(bytesToHex);
const wireArb = fc.uint8Array({ minLength: HDR_LEN, maxLength: 400 });

const COUPLE = new Uint8Array(16).fill(1);

/** A structurally valid op wire (the codec parses, it does not verify signatures). */
function wireFor(
  device: string,
  counter: bigint,
  nonce: Uint8Array,
  ct: Uint8Array,
  sig: Uint8Array = new Uint8Array(64).fill(3),
): Uint8Array {
  const hdr = encodeHdr({
    v: 1,
    kind: 1,
    coupleId: COUPLE,
    keyClass: 0,
    epoch: 1,
    deviceId: hexToBytes(device),
    counter,
  });
  return concat(hdr, nonce, len32(ct), sig);
}

const hashOf = (nonce: Uint8Array, ct: Uint8Array): string => bytesToHex(sha256(nonce, ct));

const bodyArb = fc.record({
  nonce: bytesN(24),
  ct: fc.uint8Array({ minLength: 16, maxLength: 100 }),
  sig: bytesN(64),
});

const pendingArb = fc
  .record({ device: hex32, counter: counterArb, body: bodyArb })
  .map(({ device, counter, body }) => ({
    device,
    counter,
    hash: hashOf(body.nonce, body.ct),
    wire: wireFor(device, counter, body.nonce, body.ct, body.sig),
  }));

const parkedArb = fc
  .record({ device: hex32, counter: counterArb, body: bodyArb })
  .map(({ device, counter, body }) => ({
    device,
    counter,
    wire: wireFor(device, counter, body.nonce, body.ct, body.sig),
  }));

const entryArb = (slot: 0 | 1): fc.Arbitrary<RosterEntry> =>
  fc
    .record({
      signPk: bytesN(32),
      kemByte: fc.nat(255),
      status: fc.constantFrom<0 | 1>(0, 1),
      finalCounter: u64Arb,
      authority: fc.constantFrom<0 | 1>(0, 1),
    })
    .map((r) => ({
      dr: {
        slot,
        deviceId: deviceIdOf(r.signPk),
        signPk: r.signPk,
        kemPk: new Uint8Array(1216).fill(r.kemByte),
      },
      status: r.status,
      finalCounter: r.finalCounter,
      authority: r.authority,
    }));

const rosterArb: fc.Arbitrary<RosterEntry[]> = fc.oneof(
  fc.constant<RosterEntry[]>([]),
  entryArb(0).map((e) => [e]),
  entryArb(1).map((e) => [e]),
  fc.tuple(entryArb(0), entryArb(1)).map(([a, b]) => [a, b]),
);

/** Counter keys of one device's hash map: each counter lives in bucket counter / 256. */
const bucketsArb = fc.array(fc.tuple(counterArb, hash64), { maxLength: 6 }).map((items) => {
  const out: Record<string, Record<string, string>> = {};
  for (const [counter, hash] of items) {
    const bucket = (counter / 256n).toString();
    out[bucket] = { ...out[bucket], [counter.toString()]: hash };
  }
  return out;
});

const recordOf = <T>(value: fc.Arbitrary<T>) =>
  fc
    .array(fc.tuple(hex32, value), { maxLength: 3 })
    .map((pairs) => Object.fromEntries(pairs) as Record<string, T>);

/** A record keyed by a subset of the roster's device ids: the receiver's own invariant. */
const onRoster = <T>(ids: string[], value: fc.Arbitrary<T>) =>
  fc
    .subarray(ids)
    .chain((keys) =>
      fc
        .array(value, { minLength: keys.length, maxLength: keys.length })
        .map(
          (vals) => Object.fromEntries(keys.map((k, i) => [k, vals[i] as T])) as Record<string, T>,
        ),
    );

const stateArb: fc.Arbitrary<ReceiverState> = rosterArb.chain((roster) => {
  const ids = roster.map((e) => bytesToHex(e.dr.deviceId));
  return fc
    .record({
      coupleId: bytesN(16),
      selfDeviceId: bytesN(16),
      applied: onRoster(ids, counterArb),
      hashes: recordOf(bucketsArb),
      pending: fc.array(pendingArb, { maxLength: 4 }),
      parked: fc.array(parkedArb, { maxLength: 4 }),
      stopped: onRoster(
        ids,
        fc.record({ reason: fc.constantFrom(...STOP_REASONS), counter: counterArb, raw: wireArb }),
      ),
    })
    .map((s): ReceiverState => ({ roster, ...s }));
});

// ---- helpers ----

function codeOf(text: string): { code: string; path: string } {
  try {
    decodeReceiverState(text);
  } catch (e) {
    if (e instanceof ReceiverCodecError) return { code: e.code, path: e.path };
    throw e;
  }
  throw new Error('decodeReceiverState accepted the text');
}

type Json = Record<string, unknown>;

const N = new Uint8Array(24).fill(2);
const CT = new Uint8Array(40).fill(8);
const PARKED = 'ee'.repeat(16);

/** A fixed, fully populated state: every field kind appears at least once. */
function sample(): ReceiverState {
  const sign0 = new Uint8Array(32).fill(7);
  const sign1 = new Uint8Array(32).fill(9);
  const entry = (signPk: Uint8Array, slot: 0 | 1, authority: 0 | 1): RosterEntry => ({
    dr: { slot, deviceId: deviceIdOf(signPk), signPk, kemPk: new Uint8Array(1216).fill(slot + 1) },
    status: 0,
    finalCounter: 0n,
    authority,
  });
  const a = bytesToHex(deviceIdOf(sign0));
  const b = bytesToHex(deviceIdOf(sign1));
  return {
    coupleId: new Uint8Array(16).fill(1),
    selfDeviceId: deviceIdOf(sign1),
    roster: [entry(sign0, 0, 0), entry(sign1, 1, 1)],
    applied: { [a]: 3n, [b]: 1n },
    hashes: { [a]: { '0': { '1': 'ab'.repeat(32), '3': 'cd'.repeat(32) } } },
    pending: [{ device: a, counter: 5n, hash: hashOf(N, CT), wire: wireFor(a, 5n, N, CT) }],
    parked: [{ device: PARKED, counter: 2n, wire: wireFor(PARKED, 2n, N, CT) }],
    stopped: { [b]: { reason: 'version', counter: 2n, raw: new Uint8Array(60).fill(6) } },
  };
}

const parsed = (s: ReceiverState = sample()): Json => JSON.parse(encodeReceiverState(s)) as Json;
const text = (j: unknown): string => JSON.stringify(j);

// ---- round trips ----

describe('encode and decode', () => {
  it('round trips random states, including hashes, pending, parked and stopped', () => {
    fc.assert(
      fc.property(stateArb, (s) => {
        expect(decodeReceiverState(encodeReceiverState(s))).toEqual(s);
      }),
      { numRuns: 100 },
    );
  });

  it('round trips the fixed sample', () => {
    expect(decodeReceiverState(encodeReceiverState(sample()))).toEqual(sample());
  });

  it('encodes equal states to equal text whatever the insertion order', () => {
    const s = sample();
    const reversed: ReceiverState = {
      ...s,
      applied: Object.fromEntries(Object.entries(s.applied).reverse()),
      hashes: Object.fromEntries(Object.entries(s.hashes).reverse()),
    };
    expect(encodeReceiverState(reversed)).toBe(encodeReceiverState(s));
    fc.assert(
      fc.property(stateArb, (st) => {
        const flipped: ReceiverState = {
          ...st,
          applied: Object.fromEntries(Object.entries(st.applied).reverse()),
          stopped: Object.fromEntries(Object.entries(st.stopped).reverse()),
        };
        expect(encodeReceiverState(flipped)).toBe(encodeReceiverState(st));
      }),
      { numRuns: 50 },
    );
  });

  it('accepts the largest counters and the largest legal wire', () => {
    const s = sample();
    const a = Object.keys(s.applied)[0] as string;
    const big: ReceiverState = {
      ...s,
      applied: { ...s.applied, [a]: U64_MAX },
      parked: [
        {
          device: a,
          counter: U64_MAX,
          // The largest legal envelope: 47 header + 24 nonce + 4 length + ct + 64 signature.
          wire: wireFor(a, U64_MAX, N, new Uint8Array(ENV_MAX - HDR_LEN - 24 - 4 - 64).fill(1)),
        },
      ],
    };
    expect(decodeReceiverState(encodeReceiverState(big))).toEqual(big);
  });

  it('does not alias the encoded text or hand back shared buffers', () => {
    const s = sample();
    const back = decodeReceiverState(encodeReceiverState(s));
    back.coupleId.fill(0);
    expect(s.coupleId[0]).toBe(1);
  });

  it('decode of encode of a real receiver state from the 1a vectors equals the original', () => {
    const file = decodeURIComponent(new URL('../vectors/sync-1a.json', import.meta.url).pathname);
    const doc = JSON.parse(readFileSync(file, 'utf8')) as Doc;
    const setup = doc.negative_setups['recv.paired'];
    if (setup === undefined) throw new Error('missing setup');
    const wire = (id: string): Uint8Array => {
      const w = doc.vectors[id]?.['wire'];
      if (typeof w !== 'string') throw new Error(`missing vector ${id}`);
      return hexToBytes(w);
    };
    const { state: start, ctx } = receiverFrom(setup);

    // The creator's counter 2 arrives first: buffered as a gap.
    const gap = receiveOp(start, wire('op.empty'), ctx);
    expect(gap.outcome.type).toBe('gap');
    expect(gap.state.pending).toHaveLength(1);
    expect(decodeReceiverState(encodeReceiverState(gap.state))).toEqual(gap.state);

    // Then counter 1 arrives: both drain, and the joiner's own op applies.
    let state = gap.state;
    for (const id of ['op.device-add', 'op.idea-add']) {
      state = receiveOp(state, wire(id), ctx).state;
    }
    expect(Object.keys(state.applied).length).toBeGreaterThan(0);
    expect(Object.keys(state.hashes).length).toBeGreaterThan(0);
    expect(decodeReceiverState(encodeReceiverState(state))).toEqual(state);

    // A fresh state with the same setup, no ops.
    expect(decodeReceiverState(encodeReceiverState(start))).toEqual(start);
  });
});

// ---- rejections ----

describe('decode rejects', () => {
  it('a wrong version', () => {
    for (const v of [0, 2, '1', null, 1.5, -1]) {
      expect(codeOf(text({ ...parsed(), v }))).toEqual({ code: 'version', path: 'v' });
    }
    const noVersion = parsed();
    delete noVersion['v'];
    expect(codeOf(text(noVersion))).toEqual({ code: 'version', path: 'v' });
  });

  it('text that is not JSON, or not an object', () => {
    for (const t of ['', '{', 'null', '[]', '1', '"x"', 'true', '{"v":1}x']) {
      expect(codeOf(t).code).toMatch(/^(syntax|field)$/);
    }
    expect(codeOf('{')).toEqual({ code: 'syntax', path: '' });
    expect(codeOf(undefined as unknown as string).code).toBe('syntax');
  });

  it('a negative or non-decimal counter', () => {
    const bad = ['-1', '+1', '01', '1.5', '1e3', ' 1', '1 ', '0x10', '', 'abc', '١'];
    for (const c of bad) {
      const j = parsed() as { applied: Record<string, unknown> };
      const key = Object.keys(j.applied)[0] as string;
      j.applied[key] = c;
      expect(codeOf(text(j))).toEqual({ code: 'field', path: 'applied.*' });
    }
    for (const c of [5, -1, null, 7.5, true, {}, []]) {
      const j = parsed() as { applied: Record<string, unknown> };
      j.applied[Object.keys(j.applied)[0] as string] = c;
      expect(codeOf(text(j)).code).toBe('field');
    }
  });

  it('a counter of zero where the protocol never stores one', () => {
    const j = parsed() as { applied: Record<string, unknown> };
    j.applied[Object.keys(j.applied)[0] as string] = '0';
    expect(codeOf(text(j))).toEqual({ code: 'range', path: 'applied.*' });
    const p = parsed() as { pending: { counter: unknown }[] };
    (p.pending[0] as { counter: unknown }).counter = '0';
    expect(codeOf(text(p))).toEqual({ code: 'range', path: 'pending[].counter' });
  });

  it('a counter past u64', () => {
    const over = (U64_MAX + 1n).toString();
    const j = parsed() as { applied: Record<string, unknown> };
    j.applied[Object.keys(j.applied)[0] as string] = over;
    expect(codeOf(text(j))).toEqual({ code: 'range', path: 'applied.*' });
    j.applied[Object.keys(j.applied)[0] as string] = '9'.repeat(5000);
    expect(codeOf(text(j)).code).toBe('field');
    const r = parsed() as { roster: { finalCounter: unknown }[] };
    (r.roster[0] as { finalCounter: unknown }).finalCounter = over;
    expect(codeOf(text(r))).toEqual({ code: 'range', path: 'roster[].finalCounter' });
  });

  it('bad hex and wrong byte lengths', () => {
    const fieldCases: [string, (j: Json) => void][] = [
      ['coupleId', (j) => (j['coupleId'] = 'zz'.repeat(16))],
      ['coupleId', (j) => (j['coupleId'] = 'AB'.repeat(16))],
      ['coupleId', (j) => (j['coupleId'] = 7)],
      ['selfDeviceId', (j) => (j['selfDeviceId'] = ' '.repeat(32))],
    ];
    for (const [path, mutate] of fieldCases) {
      const j = parsed();
      mutate(j);
      expect(codeOf(text(j))).toEqual({ code: 'field', path });
    }
    const lengthCases: [string, (j: Json) => void][] = [
      ['coupleId', (j) => (j['coupleId'] = 'ab'.repeat(15))],
      ['coupleId', (j) => (j['coupleId'] = 'ab'.repeat(17))],
      ['coupleId', (j) => (j['coupleId'] = '')],
      ['selfDeviceId', (j) => (j['selfDeviceId'] = 'a'.repeat(31))],
      ['pending[].hash', (j) => (((j['pending'] as Json[])[0] as Json)['hash'] = 'ab'.repeat(31))],
      [
        'pending[].wire',
        (j) => (((j['pending'] as Json[])[0] as Json)['wire'] = 'ab'.repeat(HDR_LEN - 1)),
      ],
      [
        'pending[].wire',
        (j) => (((j['pending'] as Json[])[0] as Json)['wire'] = 'ab'.repeat(ENV_MAX + 1)),
      ],
      [
        'parked[].wire',
        (j) => (((j['parked'] as Json[])[0] as Json)['wire'] = 'a'.repeat(HDR_LEN * 2 + 1)),
      ],
      [
        'stopped.*.raw',
        (j) =>
          (((j['stopped'] as Json)[Object.keys(j['stopped'] as Json)[0] as string] as Json)['raw'] =
            ''),
      ],
      [
        'roster[].dr',
        (j) => (((j['roster'] as Json[])[0] as Json)['dr'] = 'ab'.repeat(DR_LEN - 1)),
      ],
    ];
    for (const [path, mutate] of lengthCases) {
      const j = parsed();
      mutate(j);
      expect(codeOf(text(j))).toEqual({ code: 'length', path });
    }
  });

  it('bad device ids as map keys, and bucket and counter keys that are not decimal', () => {
    for (const k of ['', 'ab', 'AB'.repeat(16), 'zz'.repeat(16), 'ab'.repeat(17), '__proto__']) {
      for (const field of ['applied', 'stopped', 'hashes'] as const) {
        const j = parsed();
        const m = j[field] as Json;
        // fromEntries defines own properties, so '__proto__' stays a key.
        j[field] = Object.fromEntries(Object.entries(m).map(([, v]) => [k, v]));
        expect(codeOf(text(j)).code).toMatch(/^(field|length)$/);
      }
    }
    for (const k of ['01', '-1', 'x', '', '1.0', '99999999999999999999999']) {
      const j = parsed() as { hashes: Record<string, Record<string, unknown>> };
      const dev = Object.keys(j.hashes)[0] as string;
      const buckets = j.hashes[dev] as Record<string, unknown>;
      buckets[k] = buckets['0'];
      delete buckets['0'];
      expect(['field', 'range']).toContain(codeOf(text(j)).code);
    }
    // A counter filed under the wrong bucket.
    const j = parsed() as { hashes: Record<string, Record<string, Record<string, unknown>>> };
    const dev = Object.keys(j.hashes)[0] as string;
    const inner = (j.hashes[dev] as Record<string, Record<string, unknown>>)['0'] as Record<
      string,
      unknown
    >;
    inner['256'] = inner['1'];
    delete inner['1'];
    expect(codeOf(text(j))).toEqual({ code: 'range', path: 'hashes.*.*.*' });
  });

  it('an unknown stop reason', () => {
    for (const reason of ['', 'Version', 'other', 'constructor', 'toString', 1, null]) {
      const j = parsed() as { stopped: Record<string, Json> };
      (j.stopped[Object.keys(j.stopped)[0] as string] as Json)['reason'] = reason;
      expect(codeOf(text(j))).toEqual({ code: 'field', path: 'stopped.*.reason' });
    }
  });

  it('extra or missing fields at every level', () => {
    const topKeys = Object.keys(parsed());
    expect(topKeys.sort()).toEqual(
      [
        'applied',
        'coupleId',
        'hashes',
        'parked',
        'pending',
        'roster',
        'selfDeviceId',
        'stopped',
        'v',
      ].sort(),
    );
    for (const k of topKeys.filter((x) => x !== 'v')) {
      const j = parsed();
      delete j[k];
      expect(codeOf(text(j))).toEqual({ code: 'field', path: '' });
    }
    expect(codeOf(text({ ...parsed(), extra: 1 }))).toEqual({ code: 'field', path: '' });

    const nested: [string, (j: Json) => Json][] = [
      ['pending[]', (j) => (j['pending'] as Json[])[0] as Json],
      ['parked[]', (j) => (j['parked'] as Json[])[0] as Json],
      ['roster[]', (j) => (j['roster'] as Json[])[0] as Json],
      [
        'stopped.*',
        (j) => (j['stopped'] as Json)[Object.keys(j['stopped'] as Json)[0] as string] as Json,
      ],
    ];
    for (const [path, pick] of nested) {
      const extra = parsed();
      pick(extra)['extra'] = 'x';
      expect(codeOf(text(extra))).toEqual({ code: 'field', path });
      const missing = parsed();
      const target = pick(missing);
      delete target[Object.keys(target)[0] as string];
      expect(codeOf(text(missing))).toEqual({ code: 'field', path });
    }
  });

  it('a pending item whose hash does not match its wire', () => {
    const j = parsed() as { pending: { hash: string }[] };
    const item = j.pending[0] as { hash: string };
    item.hash = (item.hash[0] === '0' ? '1' : '0') + item.hash.slice(1);
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'pending[].hash' });
  });

  it('a pending wire that does not parse', () => {
    const j = parsed() as { pending: { wire: string }[] };
    const item = j.pending[0] as { wire: string };
    const good = item.wire;
    // Declared ciphertext length disagrees with the bytes present.
    item.wire = good.slice(0, -2);
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'pending[].wire' });
    // Long enough to hold a header but nothing else.
    item.wire = good.slice(0, HDR_LEN * 2);
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'pending[].wire' });
    // Trailing bytes.
    item.wire = `${good}00`;
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'pending[].wire' });
  });

  it('a pending header that disagrees with the item', () => {
    const j = parsed() as { pending: { device: string; counter: string }[] };
    const item = j.pending[0] as { device: string; counter: string };
    const { device, counter } = item;
    item.counter = '6';
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'pending[].counter' });
    item.counter = counter;
    item.device = 'aa'.repeat(16);
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'pending[].device' });
    item.device = device;
    expect(decodeReceiverState(text(j)).pending).toHaveLength(1);
  });

  it('a parked wire that does not parse, or whose header disagrees', () => {
    const j = parsed() as { parked: { wire: string; counter: string; device: string }[] };
    const item = j.parked[0] as { wire: string; counter: string; device: string };
    const good = item.wire;
    item.wire = good.slice(0, -2);
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'parked[].wire' });
    item.wire = good;
    item.counter = '3';
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'parked[].counter' });
    item.counter = '2';
    item.device = 'aa'.repeat(16);
    expect(codeOf(text(j))).toEqual({ code: 'field', path: 'parked[].device' });
  });

  it('an applied or stopped key that is not on the roster', () => {
    const j = parsed() as { applied: Record<string, unknown> };
    j.applied['aa'.repeat(16)] = '1';
    expect(codeOf(text(j))).toEqual({ code: 'roster', path: 'applied.*' });
    const k = parsed() as { stopped: Record<string, unknown> };
    k.stopped['aa'.repeat(16)] = Object.values(k.stopped)[0];
    expect(codeOf(text(k))).toEqual({ code: 'roster', path: 'stopped.*' });
    // An empty roster admits no keys.
    const m = parsed() as { roster: unknown[] };
    m.roster = [];
    expect(codeOf(text(m))).toEqual({ code: 'roster', path: 'applied.*' });
  });

  it('arrays and objects in the wrong places', () => {
    for (const k of ['roster', 'pending', 'parked']) {
      expect(codeOf(text({ ...parsed(), [k]: {} })).code).toBe('field');
    }
    for (const k of ['applied', 'hashes', 'stopped']) {
      expect(codeOf(text({ ...parsed(), [k]: [] })).code).toBe('field');
      expect(codeOf(text({ ...parsed(), [k]: null })).code).toBe('field');
    }
  });

  it('a tampered roster device record', () => {
    // Flip one hex digit inside the sign key: the device id no longer derives from it.
    const j = parsed() as { roster: { dr: string }[] };
    const dr = (j.roster[0] as { dr: string }).dr;
    const at = 2 + 32 + 4; // slot byte, device id, then into the sign key
    (j.roster[0] as { dr: string }).dr =
      dr.slice(0, at) + (dr[at] === '0' ? '1' : '0') + dr.slice(at + 1);
    expect(codeOf(text(j))).toEqual({ code: 'roster', path: 'roster[].dr' });

    // A slot byte of 2.
    const k = parsed() as { roster: { dr: string }[] };
    (k.roster[0] as { dr: string }).dr = `02${(k.roster[0] as { dr: string }).dr.slice(2)}`;
    expect(codeOf(text(k))).toEqual({ code: 'roster', path: 'roster[].dr' });
  });

  it('a roster that repeats a slot or a device, or has too many entries', () => {
    const j = parsed() as { roster: unknown[] };
    j.roster = [j.roster[0], j.roster[0]];
    expect(codeOf(text(j)).code).toBe('roster');
    const k = parsed() as { roster: unknown[] };
    k.roster = [k.roster[0], k.roster[1], k.roster[0]];
    expect(codeOf(text(k))).toEqual({ code: 'length', path: 'roster' });
    const m = parsed() as { roster: { status: unknown; authority: unknown }[] };
    (m.roster[0] as { status: unknown }).status = 2;
    expect(codeOf(text(m))).toEqual({ code: 'field', path: 'roster[].status' });
    const n = parsed() as { roster: { authority: unknown }[] };
    (n.roster[0] as { authority: unknown }).authority = '0';
    expect(codeOf(text(n))).toEqual({ code: 'field', path: 'roster[].authority' });
  });

  it('more buffered items than MAX_PENDING', () => {
    const j = parsed() as { pending: unknown[]; parked: unknown[] };
    const item = j.pending[0];
    j.parked = [];
    j.pending = Array.from({ length: MAX_PENDING }, () => item);
    expect(decodeReceiverState(text(j)).pending).toHaveLength(MAX_PENDING);
    j.parked = [(parsed() as { parked: unknown[] }).parked[0]];
    expect(codeOf(text(j))).toEqual({ code: 'limit', path: 'pending' });
  });

  it('errors never carry the offending value', () => {
    const j = parsed() as { applied: Record<string, unknown> };
    j.applied[Object.keys(j.applied)[0] as string] = 'SECRETVALUE';
    j['coupleId' as never] = 'LEAKME' as never;
    try {
      decodeReceiverState(text(j));
    } catch (e) {
      expect(e).toBeInstanceOf(ReceiverCodecError);
      expect(String((e as Error).message)).not.toMatch(/SECRET|LEAKME/);
      expect((e as ReceiverCodecError).path).not.toMatch(/SECRET|LEAKME/);
    }
  });
});

// ---- garbage ----

/** Every [path] to a leaf or container in a parsed document. */
function paths(v: unknown, at: (string | number)[] = []): (string | number)[][] {
  const out: (string | number)[][] = [at];
  if (Array.isArray(v)) v.forEach((x, i) => out.push(...paths(x, [...at, i])));
  else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) out.push(...paths(x, [...at, k]));
  }
  return out;
}

function setAt(root: unknown, path: (string | number)[], value: unknown): unknown {
  if (path.length === 0) return value;
  const copy = JSON.parse(JSON.stringify(root)) as Record<string | number, unknown>;
  let node = copy;
  for (const k of path.slice(0, -1)) node = node[k] as Record<string | number, unknown>;
  node[path[path.length - 1] as string | number] = value;
  return copy;
}

function onlyCodecErrors(t: string): void {
  try {
    const s = decodeReceiverState(t);
    // Whatever decodes must re-encode and decode to the same thing.
    expect(decodeReceiverState(encodeReceiverState(s))).toEqual(s);
  } catch (e) {
    expect(e).toBeInstanceOf(ReceiverCodecError);
  }
}

describe('garbage input', () => {
  it('decode never throws anything but ReceiverCodecError on garbage input', () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), onlyCodecErrors), { numRuns: 300 });
    fc.assert(fc.property(fc.string({ unit: 'binary', maxLength: 200 }), onlyCodecErrors), {
      numRuns: 200,
    });
    fc.assert(
      fc.property(
        fc.jsonValue().map((v) => JSON.stringify(v)),
        onlyCodecErrors,
      ),
      { numRuns: 300 },
    );

    const valid = encodeReceiverState(sample());
    // Character-level damage to a valid encoding.
    fc.assert(
      fc.property(
        fc.nat(valid.length - 1),
        fc.constantFrom('replace', 'delete', 'insert', 'truncate'),
        fc.string({ minLength: 1, maxLength: 3 }),
        (at, how, junk) => {
          const mutated =
            how === 'replace'
              ? valid.slice(0, at) + junk + valid.slice(at + 1)
              : how === 'delete'
                ? valid.slice(0, at) + valid.slice(at + 1)
                : how === 'insert'
                  ? valid.slice(0, at) + junk + valid.slice(at)
                  : valid.slice(0, at);
          onlyCodecErrors(mutated);
        },
      ),
      { numRuns: 500 },
    );

    // Structure-level damage: one node of the parsed document swapped for arbitrary JSON.
    const doc = JSON.parse(valid) as unknown;
    const all = paths(doc);
    fc.assert(
      fc.property(fc.nat(all.length - 1), fc.jsonValue(), (i, value) => {
        onlyCodecErrors(JSON.stringify(setAt(doc, all[i] as (string | number)[], value)));
      }),
      { numRuns: 500 },
    );
  });

  it('survives hostile shapes', () => {
    const deep = `${'['.repeat(100000)}${']'.repeat(100000)}`;
    onlyCodecErrors(deep);
    onlyCodecErrors('{"__proto__":{"v":1},"v":1}');
    onlyCodecErrors('{"v":1,"v":1}');
    onlyCodecErrors(`{"v":1,"applied":{"__proto__":"1"}}`);
  });
});
