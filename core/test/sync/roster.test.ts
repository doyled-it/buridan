import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DecodeError, concat } from '../../src/sync/bytes';
import { deviceIdOf, fpOf } from '../../src/sync/kdf';
import { DR_LEN, encodeDR, encodeRoster } from '../../src/sync/layouts';
import type { DeviceRecord, RosterEntry } from '../../src/sync/layouts';
import { MAX_PENDING } from '../../src/sync/limits';
import { createReceiverState, receiveOp } from '../../src/sync/receive';
import type { ReceiveContext, ReceiveOutcome, ReceiverState } from '../../src/sync/receive';
import {
  DEVICE_ADD_LEN,
  addDevice,
  decodeDeviceAdd,
  encodeDeviceAdd,
  rosterFromWelcome,
} from '../../src/sync/roster';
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
const C = who(5);
const coupleKey = seed(3);
const coupleId = ramp(16, 100);
const NOW = 1_800_000_000_000n;
const FILLER = 0x0100;
const OP_DEVICE_ADD = 0x0001;

const dr = (w: Who, slot: 0 | 1): DeviceRecord => ({
  slot,
  deviceId: w.id,
  signPk: w.pk,
  kemPk: new Uint8Array(1216),
});
const entry = (w: Who, slot: 0 | 1, over: Partial<RosterEntry> = {}): RosterEntry => ({
  dr: dr(w, slot),
  status: 0,
  finalCounter: 0n,
  authority: slot === 0 ? 0 : 1,
  ...over,
});

/** B's side before the pairing: the roster holds only the inviter A. */
function joiner(roster: RosterEntry[] = [entry(A, 0)]): ReceiverState {
  return createReceiverState({ coupleId, selfDeviceId: B.id, roster });
}

const ctx = (): ReceiveContext => ({
  coupleKey,
  nowMs: NOW,
  highestSentCounter: 10n,
  knownOpTypes: new Set([FILLER]),
});

function op(w: Who, counter: bigint, over: Partial<SealParams> = {}): Uint8Array {
  return sealOp({
    coupleKey,
    signSk: w.sk,
    coupleId,
    deviceId: w.id,
    counter,
    hlc: NOW << 16n,
    opType: FILLER,
    flags: 0,
    vv: [],
    payload: Uint8Array.of(Number(counter & 255n)),
    nonce: ramp(24, Number(counter & 127n)),
    ...over,
  });
}

/** A device_add op from `from` adding `added`. */
function addOp(from: Who, counter: bigint, added: DeviceRecord, payload?: Uint8Array) {
  return op(from, counter, {
    opType: OP_DEVICE_ADD,
    payload: payload ?? encodeDeviceAdd(added),
  });
}

function feed(state: ReceiverState, wires: Uint8Array[]) {
  const outcomes: ReceiveOutcome[] = [];
  let s = state;
  for (const w of wires) {
    const r = receiveOp(s, w, ctx());
    s = r.state;
    outcomes.push(r.outcome, ...r.followUps);
  }
  return { state: s, outcomes };
}

const types = (os: ReceiveOutcome[]): string[] => os.map((o) => o.type);
const counterOf = (s: ReceiverState, w: Who): bigint => s.applied[w.hex] ?? 0n;
const rosterIds = (s: ReceiverState): string[] => s.roster.map((e) => bytesToHex(e.dr.deviceId));

describe('rosterFromWelcome', () => {
  it('returns exactly the inviter entry when its fingerprint matches', () => {
    const inviter = entry(A, 0);
    const bytes = encodeRoster([inviter]);
    const roster = rosterFromWelcome(bytes, fpOf(encodeDR(inviter.dr)));
    expect(roster).toEqual([inviter]);
  });

  it('rejects a wrong fingerprint, two entries and a non-creator entry', () => {
    const inviter = entry(A, 0);
    const fp = fpOf(encodeDR(inviter.dr));
    expect(() => rosterFromWelcome(encodeRoster([inviter]), fpOf(encodeDR(dr(B, 1))))).toThrow(
      DecodeError,
    );
    expect(() => rosterFromWelcome(encodeRoster([inviter, entry(B, 1)]), fp)).toThrow(DecodeError);
    expect(() => rosterFromWelcome(encodeRoster([entry(A, 0, { authority: 1 })]), fp)).toThrow(
      DecodeError,
    );
  });

  it('seeds a receiver that then accepts the inviter ops', () => {
    const inviter = entry(A, 0);
    const roster = rosterFromWelcome(encodeRoster([inviter]), fpOf(encodeDR(inviter.dr)));
    const s = createReceiverState({ coupleId, selfDeviceId: B.id, roster });
    expect(receiveOp(s, op(A, 1n), ctx()).outcome.type).toBe('applied');
  });
});

describe('device_add payload', () => {
  it('round trips and is DR || authority || req_id || rec_sig', () => {
    const bytes = encodeDeviceAdd(dr(B, 1));
    expect(bytes).toHaveLength(DEVICE_ADD_LEN);
    expect(DEVICE_ADD_LEN).toBe(DR_LEN + 1 + 16 + 64);
    expect(bytes[DR_LEN]).toBe(1);
    expect(bytes.subarray(DR_LEN + 1).every((x) => x === 0)).toBe(true);
    const back = decodeDeviceAdd(bytes);
    expect(back.authority).toBe(1);
    expect(encodeDR(back.dr)).toEqual(encodeDR(dr(B, 1)));
  });

  it('rejects wrong length, trailing bytes, bad slot, wrong authority and non-zero tails', () => {
    const good = encodeDeviceAdd(dr(B, 1));
    const withByte = (i: number, v: number) => {
      const b = good.slice();
      b[i] = v;
      return b;
    };
    for (const bad of [
      good.subarray(0, good.length - 1),
      concat(good, Uint8Array.of(0)),
      new Uint8Array(0),
      withByte(0, 2),
      withByte(DR_LEN, 0),
      withByte(DR_LEN, 2),
      withByte(DR_LEN + 1, 1),
      withByte(DR_LEN + 17, 1),
      withByte(good.length - 1, 1),
    ]) {
      expect(() => decodeDeviceAdd(bad)).toThrow(DecodeError);
    }
  });

  it('does not alias the input bytes', () => {
    const bytes = encodeDeviceAdd(dr(B, 1));
    const back = decodeDeviceAdd(bytes);
    bytes.fill(0xaa);
    expect(back.dr.signPk).toEqual(B.pk);
  });
});

describe('addDevice (pure roster step)', () => {
  const payload = encodeDeviceAdd(dr(B, 1));

  it('adds an authority 1 active entry from an active device of the other slot', () => {
    const r = addDevice([entry(A, 0)], A.id, payload);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.roster).toHaveLength(2);
      expect(r.roster[1]).toMatchObject({ status: 0, finalCounter: 0n, authority: 1 });
      expect(r.roster[1]?.dr.slot).toBe(1);
    }
  });

  it('refuses a revoked signer, an unknown signer and a failing checkDR', () => {
    expect(addDevice([entry(A, 0, { status: 1 })], A.id, payload).ok).toBe(false);
    expect(addDevice([entry(C, 0)], A.id, payload).ok).toBe(false);
    const badDr = encodeDeviceAdd({ ...dr(B, 1), deviceId: C.id });
    expect(addDevice([entry(A, 0)], A.id, badDr).ok).toBe(false);
  });

  it('refuses a device id already on the roster, in either slot', () => {
    expect(addDevice([entry(A, 0), entry(B, 1, { status: 1 })], A.id, payload).ok).toBe(false);
    // B is the signer's own id in the other slot.
    expect(addDevice([entry(A, 0)], A.id, encodeDeviceAdd(dr(A, 1))).ok).toBe(false);
  });
});

describe('device_add in the reducer', () => {
  it('an applied device_add from the other slot adds the joiner', () => {
    const r = receiveOp(joiner(), addOp(A, 1n, dr(B, 1)), ctx());
    expect(r.outcome).toMatchObject({ type: 'applied', opType: OP_DEVICE_ADD, counter: 1n });
    expect(r.state.roster).toHaveLength(2);
    expect(r.state.roster[1]).toEqual(entry(B, 1));
    expect(counterOf(r.state, A)).toBe(1n);
  });

  /** An invalid device_add consumes the counter, applies nothing, leaves the roster alone. */
  const consumed = (
    before: ReceiverState,
    r: ReturnType<typeof receiveOp>,
    counter: bigint,
    reason: string,
  ) => {
    expect(r.outcome).toEqual({ type: 'consumed_bad_item', device: A.hex, counter, reason });
    expect(r.state.roster).toEqual(before.roster);
    expect(counterOf(r.state, A)).toBe(counter);
  };

  it('device_add into an occupied slot is rejected', () => {
    const s = joiner([entry(A, 0), entry(B, 1)]);
    consumed(s, receiveOp(s, addOp(A, 1n, dr(C, 1)), ctx()), 1n, 'occupied');

    // A revoked occupant still holds the slot.
    const revoked = joiner([entry(A, 0), entry(B, 1, { status: 1 })]);
    consumed(revoked, receiveOp(revoked, addOp(A, 1n, dr(C, 1)), ctx()), 1n, 'occupied');

    // After a first add, a second add into the same slot is invalid.
    const first = receiveOp(joiner(), addOp(A, 1n, dr(B, 1)), ctx());
    const second = receiveOp(first.state, addOp(A, 2n, dr(C, 1)), ctx());
    consumed(first.state, second, 2n, 'occupied');
    expect(rosterIds(second.state)).toEqual([A.hex, B.hex]);
  });

  it('device_add from the same slot is rejected', () => {
    const s = joiner();
    consumed(s, receiveOp(s, addOp(A, 1n, dr(C, 0)), ctx()), 1n, 'same_slot');
    // The signer is the slot 1 device adding another slot 1 device.
    const s1 = joiner([entry(A, 0), entry(B, 1)]);
    const r1 = receiveOp(s1, addOp(B, 1n, dr(C, 1)), ctx());
    expect(r1.outcome).toEqual({
      type: 'consumed_bad_item',
      device: B.hex,
      counter: 1n,
      reason: 'same_slot',
    });
    expect(r1.state.roster).toEqual(s1.roster);
  });

  it('rejects a device_add whose payload, authority or zero fields are wrong', () => {
    const good = encodeDeviceAdd(dr(B, 1));
    const withByte = (i: number, v: number) => {
      const b = good.slice();
      b[i] = v;
      return b;
    };
    const s = joiner();
    for (const payload of [
      Uint8Array.of(1),
      good.subarray(0, good.length - 1),
      withByte(DR_LEN, 0),
      withByte(DR_LEN + 5, 9),
      withByte(DR_LEN + 40, 9),
    ]) {
      consumed(s, receiveOp(s, addOp(A, 1n, dr(B, 1), payload), ctx()), 1n, 'malformed');
    }
    // checkDR failing: device id not derived from the sign key.
    const forged = encodeDeviceAdd({ ...dr(B, 1), deviceId: C.id });
    consumed(s, receiveOp(s, addOp(A, 1n, dr(B, 1), forged), ctx()), 1n, 'bad_device_id');
  });

  it('an author next data op applies after an invalid device_add', () => {
    const s = joiner([entry(A, 0), entry(B, 1)]);
    const bad = addOp(A, 1n, dr(C, 1));
    const next = op(A, 2n, { payload: Uint8Array.of(4, 2) });
    // In order, and with the data op buffered before the bad device_add.
    for (const order of [
      [bad, next],
      [next, bad],
    ]) {
      const { state, outcomes } = feed(s, order);
      expect(outcomes.filter((o) => o.type === 'consumed_bad_item')).toHaveLength(1);
      expect(outcomes.filter((o) => o.type === 'applied')).toHaveLength(1);
      expect(counterOf(state, A)).toBe(2n);
      expect(state.pending).toHaveLength(0);
      expect(state.roster).toEqual(s.roster);
    }
    // A replay of the bad item is a duplicate, not a second consumption.
    const done = feed(s, [bad, next]).state;
    expect(receiveOp(done, bad, ctx()).outcome.type).toBe('duplicate');
  });

  it('a device_add from an unknown or revoked device never changes the roster', () => {
    // Unknown signer C on a roster with a free slot: parked, nothing applied.
    const s = joiner();
    const r = receiveOp(s, addOp(C, 1n, dr(B, 1)), ctx());
    expect(r.outcome).toEqual({ type: 'parked', device: C.hex });
    expect(r.state.roster).toEqual(s.roster);
    expect(counterOf(r.state, C)).toBe(0n);
    // Revoked signer: rule 3 refuses it.
    const rev = joiner([entry(A, 0, { status: 1 })]);
    const r2 = receiveOp(rev, addOp(A, 1n, dr(B, 1)), ctx());
    expect(r2.outcome).toEqual({ type: 'rejected', reason: 'unknown_device' });
    expect(r2.state.roster).toEqual(rev.roster);
  });
});

describe('parked items', () => {
  it('joiner op delivered before device_add is parked, then applied after', () => {
    const s0 = joiner();
    const early = op(B, 1n, { payload: Uint8Array.of(7, 7) });
    const parked = receiveOp(s0, early, ctx());
    expect(parked.outcome).toEqual({ type: 'parked', device: B.hex });
    expect(counterOf(parked.state, B)).toBe(0n);
    expect(parked.state.roster).toEqual(s0.roster);

    const added = receiveOp(parked.state, addOp(A, 1n, dr(B, 1)), ctx());
    expect(added.outcome).toMatchObject({ type: 'applied', opType: OP_DEVICE_ADD });
    expect(added.followUps).toHaveLength(1);
    expect(added.followUps[0]).toMatchObject({
      type: 'applied',
      device: B.hex,
      counter: 1n,
      payload: Uint8Array.of(7, 7),
    });
    expect(counterOf(added.state, B)).toBe(1n);
    expect(added.state.parked).toHaveLength(0);
    expect(rosterIds(added.state)).toEqual([A.hex, B.hex]);
  });

  it('parks the same bytes once and several items of one device in order', () => {
    const w1 = op(B, 1n);
    const w2 = op(B, 2n);
    const { state, outcomes } = feed(joiner(), [w2, w1, w1]);
    expect(types(outcomes)).toEqual(['parked', 'parked', 'parked']);
    expect(state.parked).toHaveLength(2);
    const added = receiveOp(state, addOp(A, 1n, dr(B, 1)), ctx());
    expect(types(added.followUps)).toEqual(['gap', 'applied', 'applied']);
    expect(counterOf(added.state, B)).toBe(2n);
    expect(added.state.pending).toHaveLength(0);
  });

  it('a parked item with a bad signature is dropped on retry and does not block the real one', () => {
    const real = op(B, 1n);
    const junk = real.slice();
    junk[junk.length - 1] = (junk[junk.length - 1] as number) ^ 1;
    const { state, outcomes } = feed(joiner(), [junk, real, addOp(A, 1n, dr(B, 1))]);
    expect(types(outcomes)).toEqual(['parked', 'parked', 'applied', 'dropped_bad_sig', 'applied']);
    expect(counterOf(state, B)).toBe(1n);
    expect(state.parked).toHaveLength(0);
  });

  it('equivocation among parked items is found after the roster change', () => {
    const one = op(B, 1n, { payload: Uint8Array.of(1) });
    const other = op(B, 1n, { payload: Uint8Array.of(2) });
    const { state, outcomes } = feed(joiner(), [one, other, addOp(A, 1n, dr(B, 1))]);
    expect(types(outcomes)).toEqual(['parked', 'parked', 'applied', 'applied', 'equivocation']);
    expect(counterOf(state, B)).toBe(1n);
    expect(state.stopped[B.hex]?.reason).toBe('equivocation');
  });

  it('an unknown signer on a roster with no free slot is rejected, not parked', () => {
    const s = joiner([entry(A, 0), entry(B, 1)]);
    const r = receiveOp(s, op(C, 1n), ctx());
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'unknown_device' });
    expect(r.state.parked).toHaveLength(0);
  });

  it('an unknown signer with counter 0 is rejected, not parked', () => {
    const r = receiveOp(joiner(), op(B, 0n), ctx());
    expect(r.outcome).toEqual({ type: 'rejected', reason: 'counter_zero' });
    expect(r.state.parked).toHaveLength(0);
  });

  it('parked items are bounded', () => {
    let state = joiner();
    for (let c = 1n; c <= BigInt(MAX_PENDING); c++) {
      state = receiveOp(state, op(B, c), ctx()).state;
    }
    expect(state.parked).toHaveLength(MAX_PENDING);
    // Newest arrival is dropped; the older parked items stay.
    const over = receiveOp(state, op(B, BigInt(MAX_PENDING) + 1n), ctx());
    expect(over.outcome).toEqual({ type: 'rejected', reason: 'pending_full' });
    expect(over.state).toEqual(state);
    // The same bound covers gap-buffered items.
    const gap = receiveOp(state, op(A, 5n), ctx());
    expect(gap.outcome).toEqual({ type: 'rejected', reason: 'pending_full' });
    // Re-sending an item that is already parked is not a new item.
    expect(receiveOp(state, op(B, 1n), ctx()).outcome).toEqual({ type: 'parked', device: B.hex });
  });

  it('parked and gap-buffered items share one bound', () => {
    let state = joiner();
    for (let c = 2n; c < 2n + 300n; c++) state = receiveOp(state, op(A, c), ctx()).state;
    expect(state.pending).toHaveLength(300);
    for (let c = 1n; c <= 200n; c++) state = receiveOp(state, op(B, c), ctx()).state;
    expect(state.parked).toHaveLength(200);
    expect(receiveOp(state, op(B, 201n), ctx()).outcome).toEqual({
      type: 'rejected',
      reason: 'pending_full',
    });
    expect(receiveOp(state, op(A, 400n), ctx()).outcome).toEqual({
      type: 'rejected',
      reason: 'pending_full',
    });
    // Filling the hole releases A's buffered items and, with the device_add,
    // B's parked items.
    const r = feed(state, [addOp(A, 1n, dr(B, 1))]);
    expect(counterOf(r.state, A)).toBe(301n);
    expect(counterOf(r.state, B)).toBe(200n);
    expect(r.state.pending).toHaveLength(0);
    expect(r.state.parked).toHaveLength(0);
  });

  it('a device_add that arrives as a buffered gap item still triggers the retry', () => {
    const s = feed(joiner(), [op(B, 1n), op(A, 2n), op(A, 3n)]);
    expect(s.state.parked).toHaveLength(1);
    const r = receiveOp(s.state, addOp(A, 1n, dr(B, 1)), ctx());
    expect(types([r.outcome, ...r.followUps])).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
    ]);
    expect(counterOf(r.state, B)).toBe(1n);
    expect(counterOf(r.state, A)).toBe(3n);
  });

  it('does not mutate its input and survives a structured clone', () => {
    const wires = [op(B, 1n), op(A, 2n), addOp(A, 1n, dr(B, 1)), op(B, 2n)];
    let state = joiner();
    const direct = feed(joiner(), wires);
    const outcomes: ReceiveOutcome[] = [];
    for (const w of wires) {
      const before = structuredClone(state);
      const r = receiveOp(structuredClone(state), w, ctx());
      expect(state).toEqual(before);
      const r2 = receiveOp(state, w, ctx());
      expect(state).toEqual(before);
      expect(r2.outcome).toEqual(r.outcome);
      state = r.state;
      outcomes.push(r.outcome, ...r.followUps);
    }
    expect(outcomes).toEqual(direct.outcomes);
    expect(state).toEqual(direct.state);
  });
});

describe('roster is derived only from accepted ops', () => {
  it('a relay-claimed device (no op) is never on the roster', () => {
    const { state } = feed(joiner(), [op(B, 1n)]);
    expect(rosterIds(state)).toEqual([A.hex]);
  });

  it('roster is a pure function of the accepted op set (two delivery orders give an equal roster)', () => {
    const a1 = addOp(A, 1n, dr(B, 1));
    const a2 = op(A, 2n);
    const a3 = addOp(A, 3n, dr(C, 1)); // into the occupied slot: never accepted
    const b1 = op(B, 1n);
    const b2 = op(B, 2n);
    const all = [a1, a2, a3, b1, b2];
    const inOrder = feed(joiner(), all);
    expect(rosterIds(inOrder.state)).toEqual([A.hex, B.hex]);
    expect(counterOf(inOrder.state, B)).toBe(2n);

    const reversed = feed(joiner(), [...all].reverse());
    expect(reversed.state.roster).toEqual(inOrder.state.roster);
    expect(reversed.state.applied).toEqual(inOrder.state.applied);

    fc.assert(
      fc.property(
        fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 5, maxLength: 5 }),
        fc.array(fc.nat(4), { maxLength: 6 }),
        (perm, dups) => {
          const order = [...perm, ...dups].map((i) => all[i] as Uint8Array);
          const r = feed(joiner(), order);
          expect(r.state.roster).toEqual(inOrder.state.roster);
          expect(r.state.applied).toEqual(inOrder.state.applied);
          expect(r.state.parked).toHaveLength(0);
        },
      ),
      { numRuns: 100 },
    );
  });
});
