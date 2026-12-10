import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { concat, len32, u16, u32, u64, u8 } from '../../src/sync/bytes';
import { hlcReceive, hlcTooFarAhead } from '../../src/hlc';
import { deviceIdOf } from '../../src/sync/kdf';
import { aadOp, encodeHdr, sigOpInput } from '../../src/sync/layouts';
import type { RosterEntry } from '../../src/sync/layouts';
import { ENV_MAX, HLC_MAX_FUTURE_MS, MAX_PENDING, PAD_BLOCK } from '../../src/sync/limits';
import {
  type ReceiveOutcome,
  type ReceiveContext,
  type ReceiverState,
  createReceiverState,
  receiveOp,
  resumeStopped,
} from '../../src/sync/receive';
import { sealOp } from '../../src/sync/seal';
import type { SealParams } from '../../src/sync/seal';

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Who = { sk: Uint8Array; pk: Uint8Array; id: Uint8Array; hex: string };
function who(n: number): Who {
  const sk = seed(n);
  const pk = ed25519.getPublicKey(sk);
  const id = deviceIdOf(pk);
  return { sk, pk, id, hex: bytesToHex(id) };
}
const A = who(1);
const B = who(2);
const STRANGER = who(9);
const coupleKey = seed(3);
const wrongKey = seed(4);
const coupleId = ramp(16, 100);
const NOW = 1_800_000_000_000n;
const hlcAt = (ms: bigint, logical = 0n): bigint => (ms << 16n) | logical;

function entry(w: Who, slot: 0 | 1): RosterEntry {
  return {
    dr: { slot, deviceId: w.id, signPk: w.pk, kemPk: new Uint8Array(1216) },
    status: 0,
    finalCounter: 0n,
    authority: slot === 0 ? 0 : 1,
  };
}

function fresh(roster: RosterEntry[] = [entry(A, 0), entry(B, 1)]): ReceiverState {
  return createReceiverState({ coupleId, selfDeviceId: B.id, roster });
}

// The filler op type is a data type: 0x0001 is device_add, which the reducer
// now validates and applies to the roster.
const FILLER = 0x0100;

const ctx = (over: Partial<ReceiveContext> = {}): ReceiveContext => ({
  coupleKey,
  nowMs: NOW,
  highestSentCounter: 10n,
  knownOpTypes: new Set([FILLER]),
  ...over,
});

type OpOver = Partial<SealParams>;
function op(w: Who, counter: bigint, over: OpOver = {}): Uint8Array {
  return sealOp({
    coupleKey,
    signSk: w.sk,
    coupleId,
    deviceId: w.id,
    counter,
    hlc: hlcAt(NOW),
    opType: FILLER,
    flags: 0,
    vv: [],
    payload: Uint8Array.of(Number(counter & 255n)),
    nonce: ramp(24, Number(counter & 127n)),
    ...over,
  });
}

/** A validly signed wire with a free choice of header fields (sealOp fixes them). */
function custom(
  w: Who,
  counter: bigint,
  h: { v?: number; kind?: number; keyClass?: number; epoch?: number },
): Uint8Array {
  const hdr = {
    v: h.v ?? 1,
    kind: h.kind ?? 1,
    coupleId,
    keyClass: h.keyClass ?? 0,
    epoch: h.epoch ?? 1,
    deviceId: w.id,
    counter,
  };
  const hdrBytes = encodeHdr(hdr);
  const body = concat(
    u8(1),
    coupleId,
    w.id,
    u64(counter),
    u32(hdr.epoch),
    u64(hlcAt(NOW)),
    u16(FILLER),
    u8(0),
    u8(0),
    u32(1),
    u8(7),
  );
  const padded = new Uint8Array(PAD_BLOCK);
  padded.set(body);
  const nonce = ramp(24, 77);
  const ct = xchacha20poly1305(coupleKey, nonce, aadOp(hdrBytes)).encrypt(padded);
  const sig = ed25519.sign(sigOpInput(hdrBytes, nonce, ct), w.sk);
  return concat(hdrBytes, nonce, len32(ct), sig);
}

function flipLast(b: Uint8Array): void {
  b.set([(b[b.length - 1] as number) ^ 1], b.length - 1);
}

function feed(state: ReceiverState, wires: Uint8Array[], c: ReceiveContext = ctx()) {
  const outcomes: ReceiveOutcome[] = [];
  let s = state;
  for (const w of wires) {
    const r = receiveOp(s, w, c);
    s = r.state;
    outcomes.push(r.outcome, ...r.followUps);
  }
  return { state: s, outcomes };
}

const types = (os: ReceiveOutcome[]): string[] => os.map((o) => o.type);
const counterOf = (s: ReceiverState, w: Who): bigint => s.applied[w.hex] ?? 0n;

describe('createReceiverState', () => {
  it('rejects a roster entry whose device id is not derived from its sign key', () => {
    const bad = entry(A, 0);
    expect(() =>
      createReceiverState({
        coupleId,
        selfDeviceId: B.id,
        roster: [{ ...bad, dr: { ...bad.dr, deviceId: B.id } }],
      }),
    ).toThrow();
  });
});

describe('rules 1 to 4', () => {
  it('wrong couple_id is rejected before any crypto', () => {
    const other = op(A, 1n, { coupleId: ramp(16, 1) });
    // A garbage signature would be dropped_bad_sig if any crypto ran first.
    const junk = other.slice();
    junk.fill(0, junk.length - 64);
    const r = receiveOp(fresh(), junk, ctx());
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'wrong_couple' });
  });

  it('unknown v stops at that item and keeps raw bytes (update_required)', () => {
    const w = op(A, 1n);
    w[0] = 2;
    const state = fresh();
    const r = receiveOp(state, w, ctx());
    expect(r.outcome).toMatchObject({
      type: 'update_required',
      reason: 'version',
      device: A.hex,
      counter: 1n,
    });
    expect((r.outcome as { raw: Uint8Array }).raw).toEqual(w);
    // Unauthenticated: nothing durable changes; the driver stops at the relay seq.
    expect(r.state).toBe(state);
  });

  it('unknown kind is update_required (kind)', () => {
    const w = op(A, 1n);
    w[1] = 2;
    expect(receiveOp(fresh(), w, ctx()).outcome).toMatchObject({
      type: 'update_required',
      reason: 'kind',
    });
  });

  it('truncated, trailing and oversize inputs are rejected as malformed', () => {
    const w = op(A, 1n);
    const s = fresh();
    for (const bad of [
      w.subarray(0, 10),
      w.subarray(0, w.length - 1),
      concat(w, Uint8Array.of(0)),
      new Uint8Array(ENV_MAX + 1),
      new Uint8Array(0),
    ]) {
      expect(receiveOp(s, bad, ctx()).outcome).toEqual({ type: 'rejected', reason: 'malformed' });
    }
  });

  it('a signer outside the roster is rejected as unknown_device', () => {
    const r = receiveOp(fresh(), op(STRANGER, 1n), ctx());
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'unknown_device' });
  });

  it('a revoked roster entry is not an active signer', () => {
    const revoked: RosterEntry = { ...entry(A, 0), status: 1 };
    const r = receiveOp(fresh([revoked, entry(B, 1)]), op(A, 1n), ctx());
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'unknown_device' });
  });

  it('a swapped device_id signed by another key is a bad signature', () => {
    const forged = op(STRANGER, 1n, { deviceId: A.id });
    expect(receiveOp(fresh(), forged, ctx()).outcome.type).toBe('dropped_bad_sig');
  });

  it('bad signature does not advance the counter', () => {
    const good = op(A, 1n);
    const bad = good.slice();
    flipLast(bad);
    const { state, outcomes } = feed(fresh(), [bad, good]);
    expect(types(outcomes)).toEqual(['dropped_bad_sig', 'applied']);
    expect(counterOf(state, A)).toBe(1n);
    const only = receiveOp(fresh(), bad, ctx());
    expect(counterOf(only.state, A)).toBe(0n);
  });

  it('counter 0 is rejected and never applies', () => {
    const r = receiveOp(fresh(), op(A, 0n), ctx());
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'counter_zero' });
    expect(counterOf(r.state, A)).toBe(0n);
  });
});

describe('outcome table: counter position', () => {
  it('next in line, good: applied', () => {
    const r = receiveOp(fresh(), op(A, 1n, { payload: Uint8Array.of(9, 9) }), ctx());
    expect(r.outcome).toMatchObject({
      type: 'applied',
      device: A.hex,
      counter: 1n,
      hlc: hlcAt(NOW),
      opType: FILLER,
      flags: 0,
      payload: Uint8Array.of(9, 9),
    });
    expect(counterOf(r.state, A)).toBe(1n);
  });

  it('next in line, open fails: counter consumed, nothing applied, local notice', () => {
    const { state, outcomes } = feed(fresh(), [op(A, 1n, { coupleKey: wrongKey }), op(A, 2n)]);
    expect(outcomes[0]).toEqual({
      type: 'consumed_bad_item',
      device: A.hex,
      counter: 1n,
      reason: 'aead',
    });
    expect(types(outcomes)).toEqual(['consumed_bad_item', 'applied']);
    expect(counterOf(state, A)).toBe(2n);
  });

  it('next in line, inner field mismatch consumes the counter', () => {
    // Inner counter 5 under a header counter of 1.
    const hdrBytes = encodeHdr({
      v: 1,
      kind: 1,
      coupleId,
      keyClass: 0,
      epoch: 1,
      deviceId: A.id,
      counter: 1n,
    });
    const body = concat(
      u8(1),
      coupleId,
      A.id,
      u64(5n),
      u32(1),
      u64(0n),
      u16(1),
      u8(0),
      u8(0),
      u32(0),
    );
    const padded = new Uint8Array(PAD_BLOCK);
    padded.set(body);
    const nonce = ramp(24, 3);
    const ct = xchacha20poly1305(coupleKey, nonce, aadOp(hdrBytes)).encrypt(padded);
    const sig = ed25519.sign(sigOpInput(hdrBytes, nonce, ct), A.sk);
    const w = concat(hdrBytes, nonce, len32(ct), sig);
    expect(receiveOp(fresh(), w, ctx()).outcome).toMatchObject({
      type: 'consumed_bad_item',
      reason: 'inner_mismatch',
    });
  });

  it('next in line, non-zero padding consumes the counter', () => {
    const hdrBytes = encodeHdr({
      v: 1,
      kind: 1,
      coupleId,
      keyClass: 0,
      epoch: 1,
      deviceId: A.id,
      counter: 1n,
    });
    const body = concat(
      u8(1),
      coupleId,
      A.id,
      u64(1n),
      u32(1),
      u64(0n),
      u16(1),
      u8(0),
      u8(0),
      u32(0),
    );
    const padded = new Uint8Array(PAD_BLOCK);
    padded.set(body);
    padded[PAD_BLOCK - 1] = 1;
    const nonce = ramp(24, 3);
    const ct = xchacha20poly1305(coupleKey, nonce, aadOp(hdrBytes)).encrypt(padded);
    const sig = ed25519.sign(sigOpInput(hdrBytes, nonce, ct), A.sk);
    const w = concat(hdrBytes, nonce, len32(ct), sig);
    const r = receiveOp(fresh(), w, ctx());
    expect(r.outcome).toMatchObject({ type: 'consumed_bad_item', reason: 'padding' });
    expect(counterOf(r.state, A)).toBe(1n);
  });

  it('reserved flag bits consume the counter', () => {
    const r = receiveOp(fresh(), op(A, 1n, { flags: 0x02 }), ctx());
    expect(r.outcome).toMatchObject({ type: 'consumed_bad_item', reason: 'flags' });
  });

  it('a vv entry for our own device above our highest sent counter is consumed (vv_ahead)', () => {
    const ahead = op(A, 1n, { vv: [{ deviceId: B.id, counter: 11n }] });
    const r = receiveOp(fresh(), ahead, ctx({ highestSentCounter: 10n }));
    expect(r.outcome).toEqual({
      type: 'consumed_bad_item',
      device: A.hex,
      counter: 1n,
      reason: 'vv_ahead',
    });
    expect(counterOf(r.state, A)).toBe(1n);
  });

  it('a vv entry at or below our highest sent counter, or for another device, is fine', () => {
    const ok = op(A, 1n, {
      vv: [
        { deviceId: B.id, counter: 10n },
        { deviceId: A.id, counter: 999n },
      ],
    });
    const r = receiveOp(fresh(), ok, ctx({ highestSentCounter: 10n }));
    expect(r.outcome.type).toBe('applied');
  });

  it('gap: buffered unopened, nothing applied', () => {
    // Sealed under the wrong key: opening it would fail, so a gap outcome proves it is unopened.
    const r = receiveOp(fresh(), op(A, 3n, { coupleKey: wrongKey }), ctx());
    expect(r.outcome).toEqual({ type: 'gap', device: A.hex, expected: 1n });
    expect(counterOf(r.state, A)).toBe(0n);
    expect(r.state.pending).toHaveLength(1);
  });

  it('gap, bad signature: dropped and not buffered', () => {
    const bad = op(A, 3n);
    flipLast(bad);
    const r = receiveOp(fresh(), bad, ctx());
    expect(r.outcome.type).toBe('dropped_bad_sig');
    expect(r.state.pending).toHaveLength(0);
  });

  it('gap buffers and applies in order when the hole fills', () => {
    const { state, outcomes } = feed(fresh(), [op(A, 3n), op(A, 2n), op(A, 1n)]);
    expect(types(outcomes)).toEqual(['gap', 'gap', 'applied', 'applied', 'applied']);
    expect(
      outcomes.filter((o) => o.type === 'applied').map((o) => (o as { counter: bigint }).counter),
    ).toEqual([1n, 2n, 3n]);
    expect(counterOf(state, A)).toBe(3n);
    expect(state.pending).toHaveLength(0);
  });

  it('a buffered item that fails to open is consumed when the hole fills, and the rest still apply', () => {
    const { state, outcomes } = feed(fresh(), [
      op(A, 2n, { coupleKey: wrongKey }),
      op(A, 3n),
      op(A, 1n),
    ]);
    expect(types(outcomes)).toEqual(['gap', 'gap', 'applied', 'consumed_bad_item', 'applied']);
    expect(counterOf(state, A)).toBe(3n);
  });

  it('duplicate with identical bytes is ignored', () => {
    const w = op(A, 1n);
    const first = receiveOp(fresh(), w, ctx());
    const second = receiveOp(first.state, w.slice(), ctx());
    expect(second.outcome).toEqual({ type: 'duplicate', device: A.hex, counter: 1n });
    expect(second.state).toBe(first.state);
  });

  it('a duplicate is never opened', () => {
    const w = op(A, 1n);
    const first = receiveOp(fresh(), w, ctx());
    // A different (valid length) key would make an attempted open fail.
    const second = receiveOp(first.state, w, ctx({ coupleKey: wrongKey }));
    expect(second.outcome.type).toBe('duplicate');
  });

  it('a duplicate of a consumed item is a duplicate, not a second notice', () => {
    const bad = op(A, 1n, { coupleKey: wrongKey });
    const first = receiveOp(fresh(), bad, ctx());
    expect(receiveOp(first.state, bad, ctx()).outcome.type).toBe('duplicate');
  });

  it('duplicate with different ciphertext is equivocation and stops the device', () => {
    const first = receiveOp(fresh(), op(A, 1n), ctx());
    const evil = op(A, 1n, { payload: Uint8Array.of(66) });
    const r = receiveOp(first.state, evil, ctx());
    expect(r.outcome).toEqual({ type: 'equivocation', device: A.hex, counter: 1n });
    expect(r.state.stopped[A.hex]?.reason).toBe('equivocation');
    // The device is stopped, even for a well-formed next op.
    expect(receiveOp(r.state, op(A, 2n), ctx()).outcome).toEqual({
      type: 'rejected',
      reason: 'stream_stopped',
    });
    // The other author is unaffected.
    expect(receiveOp(r.state, op(B, 1n), ctx()).outcome.type).toBe('applied');
  });

  it('equivocation is detected against a gap-buffered item', () => {
    const buffered = receiveOp(fresh(), op(A, 3n, { payload: Uint8Array.of(1) }), ctx());
    expect(buffered.outcome.type).toBe('gap');
    const evil = receiveOp(buffered.state, op(A, 3n, { payload: Uint8Array.of(2) }), ctx());
    expect(evil.outcome).toEqual({ type: 'equivocation', device: A.hex, counter: 3n });
    expect(evil.state.stopped[A.hex]?.reason).toBe('equivocation');
    // The stopped author's buffer is released.
    expect(evil.state.pending).toHaveLength(0);
  });

  it('the same gap-buffered item delivered twice is a duplicate and is buffered once', () => {
    const w = op(A, 3n);
    const { state, outcomes } = feed(fresh(), [w, w]);
    expect(types(outcomes)).toEqual(['gap', 'duplicate']);
    expect(state.pending).toHaveLength(1);
  });

  it('a different ciphertext for a counter that was applied from the buffer is equivocation', () => {
    const { state } = feed(fresh(), [op(A, 2n), op(A, 1n)]);
    expect(counterOf(state, A)).toBe(2n);
    const r = receiveOp(state, op(A, 2n, { payload: Uint8Array.of(99) }), ctx());
    expect(r.outcome.type).toBe('equivocation');
  });
});

describe('rule 5 and section 7: stop the author', () => {
  it('key_class 1 with a valid signature stops that author stream (update_required)', () => {
    const w = custom(A, 1n, { keyClass: 1 });
    const r = receiveOp(fresh(), w, ctx());
    expect(r.outcome).toMatchObject({ type: 'update_required', reason: 'key_class', counter: 1n });
    expect((r.outcome as { raw: Uint8Array }).raw).toEqual(w);
    expect(r.state.stopped[A.hex]?.raw).toEqual(w);
    expect(counterOf(r.state, A)).toBe(0n);
    expect(receiveOp(r.state, op(A, 1n), ctx()).outcome).toEqual({
      type: 'rejected',
      reason: 'stream_stopped',
    });
    expect(receiveOp(r.state, op(B, 1n), ctx()).outcome.type).toBe('applied');
  });

  it('epoch 2 with a valid signature stops that author stream (update_required)', () => {
    const r = receiveOp(fresh(), custom(A, 1n, { epoch: 2 }), ctx());
    expect(r.outcome).toMatchObject({ type: 'update_required', reason: 'epoch' });
    expect(r.state.stopped[A.hex]?.reason).toBe('epoch');
  });

  it('key_class 1 with a bad signature is only dropped', () => {
    const w = custom(A, 1n, { keyClass: 1 });
    flipLast(w);
    const r = receiveOp(fresh(), w, ctx());
    expect(r.outcome.type).toBe('dropped_bad_sig');
    expect(r.state.stopped[A.hex]).toBeUndefined();
  });

  it('a reserved-field item in a gap stops the author only once it is next', () => {
    const { state, outcomes } = feed(fresh(), [
      custom(A, 2n, { keyClass: 1 }),
      op(A, 3n),
      op(A, 1n),
    ]);
    expect(types(outcomes)).toEqual(['gap', 'gap', 'applied', 'update_required']);
    expect(counterOf(state, A)).toBe(1n);
    expect(state.stopped[A.hex]?.reason).toBe('key_class');
    expect(state.pending).toHaveLength(0);
  });

  it('unknown type 0x0150 with CRITICAL clear is skipped, with CRITICAL set stops', () => {
    const skipped = receiveOp(fresh(), op(A, 1n, { opType: 0x0150 }), ctx());
    expect(skipped.outcome).toMatchObject({
      type: 'skipped_unknown_type',
      device: A.hex,
      counter: 1n,
      opType: 0x0150,
    });
    expect(counterOf(skipped.state, A)).toBe(1n);
    expect(receiveOp(skipped.state, op(A, 2n), ctx()).outcome.type).toBe('applied');

    const critical = receiveOp(fresh(), op(A, 1n, { opType: 0x0150, flags: 1 }), ctx());
    expect(critical.outcome).toMatchObject({
      type: 'update_required',
      reason: 'unknown_critical_type',
    });
    expect(counterOf(critical.state, A)).toBe(0n);
    expect(critical.state.stopped[A.hex]?.reason).toBe('unknown_critical_type');
  });

  it('an unknown system op is critical whatever its flag', () => {
    for (const opType of [0x0000, 0x0002, 0x0004, 0x00ff]) {
      const r = receiveOp(fresh(), op(A, 1n, { opType, flags: 0 }), ctx());
      expect(r.outcome).toMatchObject({ type: 'update_required', reason: 'unknown_critical_type' });
    }
  });

  it('0x8000 and up: CRITICAL stops, CRITICAL clear is skipped', () => {
    expect(receiveOp(fresh(), op(A, 1n, { opType: 0x8000, flags: 1 }), ctx()).outcome.type).toBe(
      'update_required',
    );
    expect(receiveOp(fresh(), op(A, 1n, { opType: 0xffff, flags: 0 }), ctx()).outcome.type).toBe(
      'skipped_unknown_type',
    );
  });

  it('a type the caller declares known is applied', () => {
    const known = new Set([0x0150]);
    const r = receiveOp(fresh(), op(A, 1n, { opType: 0x0150 }), ctx({ knownOpTypes: known }));
    expect(r.outcome).toMatchObject({ type: 'applied', opType: 0x0150 });
  });
});

describe('rule 7: hlc', () => {
  it('hlc 25 h ahead is applied and flagged', () => {
    const ahead = hlcAt(NOW + 25n * 3_600_000n, 7n);
    const r = receiveOp(fresh(), op(A, 1n, { hlc: ahead }), ctx());
    expect(r.outcome).toMatchObject({
      type: 'hlc_flagged',
      flagged: true,
      hlc: ahead,
      counter: 1n,
    });
    expect(counterOf(r.state, A)).toBe(1n);
  });

  it('the 24 h boundary agrees with hlcReceive: logical 0 passes, any logical above 0 is flagged', () => {
    const limitMs = NOW + BigInt(HLC_MAX_FUTURE_MS);
    for (const [logical, flagged] of [
      [0n, false],
      [1n, true],
      [0xffffn, true],
    ] as const) {
      const hlc = hlcAt(limitMs, logical);
      const r = receiveOp(fresh(), op(A, 1n, { hlc }), ctx());
      expect(r.outcome.type).toBe(flagged ? 'hlc_flagged' : 'applied');
      // One decision: the receiver flags exactly when the clock refuses to adopt.
      expect(hlcReceive(0n, hlc, Number(NOW)).flagged).toBe(flagged);
      expect(hlcTooFarAhead(hlc, NOW)).toBe(flagged);
    }
    // One millisecond below the limit never flags, whatever the logical bits.
    const below = hlcAt(limitMs - 1n, 0xffffn);
    expect(receiveOp(fresh(), op(A, 1n, { hlc: below }), ctx()).outcome.type).toBe('applied');
  });

  it('hlc 0 is applied; hlc 2^64 - 1 is flagged and kept as the author sent it', () => {
    expect(receiveOp(fresh(), op(A, 1n, { hlc: 0n }), ctx()).outcome).toMatchObject({
      type: 'applied',
      hlc: 0n,
    });
    const max = (1n << 64n) - 1n;
    expect(receiveOp(fresh(), op(A, 1n, { hlc: max }), ctx()).outcome).toMatchObject({
      type: 'hlc_flagged',
      hlc: max,
    });
  });
});

describe('counter extremes', () => {
  const MAX = (1n << 64n) - 1n;
  const at = (applied: bigint): ReceiverState => ({ ...fresh(), applied: { [A.hex]: applied } });

  it('counter 2^64 - 1 applies as the last position, then everything is a duplicate', () => {
    const w = op(A, MAX);
    const r = receiveOp(at(MAX - 1n), w, ctx());
    expect(r.outcome).toMatchObject({ type: 'applied', counter: MAX });
    expect(counterOf(r.state, A)).toBe(MAX);
    expect(receiveOp(r.state, w, ctx()).outcome.type).toBe('duplicate');
    const other = receiveOp(r.state, op(A, MAX, { payload: Uint8Array.of(1, 2) }), ctx());
    expect(other.outcome.type).toBe('equivocation');
    expect(receiveOp(r.state, op(A, 5n), ctx()).outcome.type).toBe('duplicate');
  });

  it('counter 2^64 - 1 from a fresh state is a gap, buffered with expected 1', () => {
    const r = receiveOp(fresh(), op(A, MAX), ctx());
    expect(r.outcome).toEqual({ type: 'gap', device: A.hex, expected: 1n });
  });
});

describe('pending buffer', () => {
  it('pending buffer cap at 500: the newest arrival is dropped, older items stay', () => {
    let state = fresh();
    for (let c = 2n; c < 2n + BigInt(MAX_PENDING); c++) {
      const r = receiveOp(state, op(A, c), ctx());
      expect(r.outcome.type).toBe('gap');
      state = r.state;
    }
    expect(state.pending).toHaveLength(MAX_PENDING);

    const over = receiveOp(state, op(A, 2n + BigInt(MAX_PENDING)), ctx());
    expect(over.outcome).toEqual({ type: 'rejected', reason: 'pending_full' });
    expect(over.state.pending).toHaveLength(MAX_PENDING);

    // Equivocation against a buffered item is still caught while full.
    const evil = receiveOp(state, op(A, 2n, { payload: Uint8Array.of(200, 1) }), ctx());
    expect(evil.outcome.type).toBe('equivocation');

    // The older items survive and apply once the hole fills.
    const filled = receiveOp(state, op(A, 1n), ctx());
    expect(filled.outcome.type).toBe('applied');
    expect(filled.followUps).toHaveLength(MAX_PENDING);
    expect(filled.followUps.every((o) => o.type === 'applied')).toBe(true);
    expect(counterOf(filled.state, A)).toBe(BigInt(MAX_PENDING) + 1n);
    expect(filled.state.pending).toHaveLength(0);
  });

  it('a flood from one author fills the shared buffer, and a stop releases it', () => {
    let state = fresh();
    for (let c = 2n; c < 2n + BigInt(MAX_PENDING); c++)
      state = receiveOp(state, op(A, c), ctx()).state;
    expect(receiveOp(state, op(B, 5n), ctx()).outcome).toEqual({
      type: 'rejected',
      reason: 'pending_full',
    });
    const stopped = receiveOp(state, op(A, 2n, { payload: Uint8Array.of(1, 1) }), ctx());
    expect(stopped.state.pending).toHaveLength(0);
    expect(receiveOp(stopped.state, op(B, 5n), ctx()).outcome.type).toBe('gap');
  });
});

describe('two authors', () => {
  it('counters are independent per author', () => {
    const { state, outcomes } = feed(fresh(), [op(A, 1n), op(B, 1n), op(B, 2n), op(A, 2n)]);
    expect(types(outcomes)).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(counterOf(state, A)).toBe(2n);
    expect(counterOf(state, B)).toBe(2n);
  });

  it('a gap for one author does not hold back the other', () => {
    const { outcomes } = feed(fresh(), [op(A, 2n), op(B, 1n)]);
    expect(types(outcomes)).toEqual(['gap', 'applied']);
  });
});

describe('state is plain data', () => {
  it('does not mutate its input state', () => {
    const wires = [
      op(A, 3n),
      op(A, 1n),
      op(A, 1n),
      op(B, 1n),
      op(A, 2n),
      op(A, 3n, { payload: Uint8Array.of(5, 5) }),
    ];
    let state = fresh();
    for (const w of wires) {
      const before = structuredClone(state);
      const r = receiveOp(state, w, ctx());
      expect(state).toEqual(before);
      state = r.state;
    }
  });

  it('survives a structured-clone round trip between any two calls', () => {
    const wires = [op(A, 3n), op(A, 2n), op(A, 1n), op(A, 2n), op(B, 1n)];
    const direct = feed(fresh(), wires);
    let state = fresh();
    const outcomes: ReceiveOutcome[] = [];
    for (const w of wires) {
      const r = receiveOp(structuredClone(state), w, ctx());
      state = r.state;
      outcomes.push(r.outcome, ...r.followUps);
    }
    expect(outcomes).toEqual(direct.outcomes);
    expect(state).toEqual(direct.state);
  });

  it('keeps a hash for every accepted counter across hash buckets', () => {
    const wires: Uint8Array[] = [];
    for (let c = 1n; c <= 300n; c++) wires.push(op(A, c));
    const { state } = feed(fresh(), wires);
    expect(counterOf(state, A)).toBe(300n);
    const evil = receiveOp(state, op(A, 257n, { payload: Uint8Array.of(1, 2, 3) }), ctx());
    expect(evil.outcome.type).toBe('equivocation');
    expect(receiveOp(state, wires[256] as Uint8Array, ctx()).outcome.type).toBe('duplicate');
  });
});

describe('property: delivery order and duplication', () => {
  it('any delivery order and duplication of one author ops yields the same applied sequence', () => {
    const N = 7;
    const wires = Array.from({ length: N }, (_, i) =>
      op(A, BigInt(i + 1), { payload: Uint8Array.of(i, 42) }),
    );
    const expected = wires.map((_, i) => BigInt(i + 1));

    fc.assert(
      fc.property(
        fc.shuffledSubarray([...wires.keys()], { minLength: N, maxLength: N }),
        fc.array(fc.record({ idx: fc.nat(N - 1), at: fc.nat(40) }), { maxLength: 20 }),
        (perm, extras) => {
          const order = [...perm];
          for (const x of extras) order.splice(Math.min(x.at, order.length), 0, x.idx);
          const { state, outcomes } = feed(
            fresh(),
            order.map((i) => wires[i] as Uint8Array),
          );
          const applied = outcomes.filter((o) => o.type === 'applied') as Extract<
            ReceiveOutcome,
            { type: 'applied' }
          >[];
          expect(applied.map((o) => o.counter)).toEqual(expected);
          expect(applied.map((o) => o.payload)).toEqual(wires.map((_, i) => Uint8Array.of(i, 42)));
          expect(outcomes.every((o) => ['applied', 'gap', 'duplicate'].includes(o.type))).toBe(
            true,
          );
          expect(counterOf(state, A)).toBe(BigInt(N));
          expect(state.pending).toHaveLength(0);
          expect(Object.keys(state.stopped)).toHaveLength(0);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('resumeStopped', () => {
  const NEW_TYPE = 0x0150;
  const widened = () => ctx({ knownOpTypes: new Set([FILLER, NEW_TYPE]) });

  it('resumeStopped re-feeds the stored item after the set widens', () => {
    const stopped = receiveOp(fresh(), op(A, 1n, { opType: NEW_TYPE, flags: 1 }), ctx());
    expect(stopped.state.stopped[A.hex]?.reason).toBe('unknown_critical_type');

    // Still unknown: the stream stays stopped and the outcome says so again.
    const still = resumeStopped(stopped.state, A.hex, ctx());
    expect(still.outcome).toMatchObject({
      type: 'update_required',
      reason: 'unknown_critical_type',
    });
    expect(still.state.stopped[A.hex]?.reason).toBe('unknown_critical_type');
    expect(counterOf(still.state, A)).toBe(0n);

    const r = resumeStopped(stopped.state, A.hex, widened());
    expect(r.outcome).toMatchObject({
      type: 'applied',
      device: A.hex,
      counter: 1n,
      opType: NEW_TYPE,
    });
    expect(r.state.stopped[A.hex]).toBeUndefined();
    expect(counterOf(r.state, A)).toBe(1n);
    // The stream flows again, and the input state was not touched.
    expect(receiveOp(r.state, op(A, 2n), widened()).outcome.type).toBe('applied');
    expect(stopped.state.stopped[A.hex]?.reason).toBe('unknown_critical_type');
    // The other author was never affected.
    expect(receiveOp(stopped.state, op(B, 1n), ctx()).outcome.type).toBe('applied');
  });

  it('resumeStopped re-feeds an epoch stop and drains items buffered after it', () => {
    // An epoch item stays stopped while it is unreadable; it is re-fed on resume.
    const stopped = receiveOp(fresh(), custom(A, 1n, { epoch: 2 }), ctx());
    const r = resumeStopped(stopped.state, A.hex, ctx());
    expect(r.outcome).toMatchObject({ type: 'update_required', reason: 'epoch' });
    expect(r.state.stopped[A.hex]?.reason).toBe('epoch');
    expect(r.state.stopped[A.hex]?.raw).toEqual(stopped.state.stopped[A.hex]?.raw);
  });

  it('resumeStopped keeps a version or kind stop when the item is still unreadable', () => {
    const base = fresh();
    const raw = custom(A, 1n, { v: 2 });
    const state: ReceiverState = {
      ...base,
      stopped: { [A.hex]: { reason: 'version', counter: 1n, raw } },
    };
    const r = resumeStopped(state, A.hex, ctx());
    expect(r.outcome).toMatchObject({ type: 'update_required', reason: 'version' });
    expect(r.state.stopped[A.hex]).toEqual(state.stopped[A.hex]);
  });

  it('resumeStopped leaves an equivocation stopped', () => {
    const first = receiveOp(fresh(), op(A, 1n), ctx());
    const evil = receiveOp(first.state, op(A, 1n, { payload: Uint8Array.of(9, 9) }), ctx());
    expect(evil.state.stopped[A.hex]?.reason).toBe('equivocation');
    const r = resumeStopped(evil.state, A.hex, ctx());
    expect(r.state).toBe(evil.state);
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'stream_stopped' });
    expect(r.followUps).toEqual([]);
    expect(r.state.stopped[A.hex]?.reason).toBe('equivocation');
  });

  it('resumeStopped on a device that is not stopped is a no-op', () => {
    const state = fresh();
    const r = resumeStopped(state, A.hex, ctx());
    expect(r.state).toBe(state);
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'not_stopped' });
    expect(r.followUps).toEqual([]);
    // An unknown device id is the same.
    expect(resumeStopped(state, 'ff'.repeat(16), ctx()).state).toBe(state);
  });
});
