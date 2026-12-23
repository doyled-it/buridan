import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import { HlcClock } from '../../src/hlc';
import { KNOWN_OP_TYPES, OP } from '../../src/payloads';
import { createState } from '../../src/state';
import { equalBytes } from '../../src/sync/bytes';
import { initialSyncForJoiner } from '../../src/sync/initial-sync';
import { coupleIdOf } from '../../src/sync/kdf';
import { makeDeviceRecord } from '../../src/sync/layouts';
import type { DeviceRecord, RosterEntry } from '../../src/sync/layouts';
import type { Keys, PersistedJoiner, PersistedSync } from '../../src/sync/ports';
import { createPrePairingOutbox } from '../../src/sync/prepairing-outbox';
import { receiveOp } from '../../src/sync/receive';
import type { ReceiverState } from '../../src/sync/receive';
import { decodeReceiverState } from '../../src/sync/receiver-codec';
import { encodeDeviceAdd } from '../../src/sync/roster';
import { openInner, parseWire, verifyWireSig } from '../../src/sync/seal';
import { createSoloWriter } from '../../src/sync/solo-writer';
import { createSyncClient } from '../../src/sync/sync-driver';
import type { OpDraft } from '../../src/writer';
import { flush } from './driver-helpers';
import {
  FakeClock,
  FakeKeys,
  FakeRandom,
  FakeStore,
  FakeSyncTransport,
  FakeTimer,
  ReferenceStore,
} from './fakes';

// Spy on the seal calls: which buffers the outbox handed to `sealOpWith`.
const sealed = vi.hoisted(() => ({
  calls: [] as Array<{ coupleKey: Uint8Array; nonce: Uint8Array; payload: Uint8Array }>,
}));
vi.mock('../../src/sync/seal', async (orig) => {
  const real = await orig<typeof import('../../src/sync/seal')>();
  return {
    ...real,
    sealOpWith: (p: Parameters<typeof real.sealOpWith>[0], sign: (m: Uint8Array) => Uint8Array) => {
      sealed.calls.push({ coupleKey: p.coupleKey, nonce: p.nonce, payload: p.payload });
      return real.sealOpWith(p, sign);
    },
  };
});

// ---- identities ----

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const NOW = 1_800_000_000_000n;
const hlcAt = (ms: bigint, logical = 0n): bigint => (ms << 16n) | logical;

type Phone = { keys: FakeKeys; dr: DeviceRecord; id: Uint8Array; hex: string };
async function phone(n: number, slot: 0 | 1): Promise<Phone> {
  const keys = new FakeKeys();
  const { signPk, kemPk } = await keys.generateDevice({ sign: seed(n), kem: seed(n + 50) });
  const dr = makeDeviceRecord({ slot, signPk, kemPk });
  return { keys, dr, id: dr.deviceId, hex: bytesToHex(dr.deviceId) };
}

const CK1 = seed(3);
const CK2 = seed(4);
const NONCE_A = seed(10);
const NONCE_B = seed(11);
const COUPLE1 = coupleIdOf(NONCE_A);
const COUPLE2 = coupleIdOf(NONCE_B);

class SpyKeys implements Keys {
  signs = 0;
  constructor(private readonly inner: FakeKeys) {}
  generateDevice(s: { sign: Uint8Array; kem: Uint8Array }) {
    return this.inner.generateDevice(s);
  }
  signPk() {
    return this.inner.signPk();
  }
  sign(m: Uint8Array) {
    this.signs += 1;
    return this.inner.sign(m);
  }
  kemSecret() {
    return this.inner.kemSecret();
  }
  discard() {
    return this.inner.discard();
  }
}

class SpyRandom extends FakeRandom {
  readonly drawn: Uint8Array[] = [];
  override bytes(n: number): Uint8Array {
    const b = super.bytes(n);
    this.drawn.push(b);
    return b;
  }
}

const draft = (n: number, hlc = hlcAt(NOW - 1000n * BigInt(10 - n))): OpDraft => ({
  type: OP.IDEA_CREATE,
  payload: { kind: 'eat', fields: { name: `idea ${n}` } },
  hlc,
});

async function setup(
  over: {
    store?: FakeStore;
    hlc?: HlcClock;
    clockMs?: bigint;
    random?: SpyRandom;
  } = {},
) {
  const a = await phone(1, 0);
  const b = await phone(2, 1);
  const store = over.store ?? new FakeStore();
  const keys = new SpyKeys(a.keys);
  const random = over.random ?? new SpyRandom(5);
  const clock = new FakeClock(over.clockMs ?? NOW);
  const hlc = over.hlc ?? new HlcClock(0n);
  const make = () =>
    createPrePairingOutbox({ keys, clock, random, store }, { selfRecord: a.dr, hlc });
  const writer = createSoloWriter({ store }, { deviceId: a.id });
  return { a, b, store, keys, random, clock, hlc, make, writer, outbox: make() };
}

/** Opens a stored wire under `key` after checking its signature against `signPk`. */
function open(wire: Uint8Array, key: Uint8Array, signPk: Uint8Array) {
  const w = parseWire(wire);
  expect(verifyWireSig(w, signPk)).toBe(true);
  return { w, inner: openInner(w, key) };
}

const outboxOf = async (store: FakeStore, c: Uint8Array) => (await store.loadSync(c))?.outbox ?? [];

describe('pre-pairing outbox', () => {
  it('nothing is sealed under CK_1 before enqueuePrePairing', async () => {
    sealed.calls.length = 0;
    const s = await setup();
    await s.writer.write(draft(1));
    await s.writer.write(draft(2));
    expect(sealed.calls).toHaveLength(0);
    expect(s.keys.signs).toBe(0);
    expect(await s.store.loadSync(COUPLE1)).toBeNull();
    const solo = await s.store.loadSolo(s.a.id);
    expect(solo?.sealedInto).toBeUndefined();
    expect(solo?.ops).toHaveLength(2);
    // The Outbox exists (it was built) and is still idle.
    expect(s.random.drawn).toHaveLength(0);
  });

  it('enqueuePrePairing seals unsealed ops in order and device_add lands at n+1, in one commit', async () => {
    const s = await setup();
    for (let i = 1; i <= 3; i++) await s.writer.write(draft(i));
    const before = s.store.commits;
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    expect(s.store.commits).toBe(before + 1);

    const set = await s.store.loadSync(COUPLE1);
    expect(set?.outbox.map((e) => e.counter)).toEqual([1n, 2n, 3n, 4n]);
    expect(set?.outbox.every((e) => !e.echoed)).toBe(true);
    expect(set?.localCounter).toBe(4n);
    expect(set?.since).toBe(0n);

    const nonces = new Set<string>();
    const hlcs: bigint[] = [];
    for (const [i, entry] of (set?.outbox ?? []).entries()) {
      const { w, inner } = open(entry.wire, CK1, s.a.dr.signPk);
      expect(bytesToHex(w.hdr.deviceId)).toBe(s.a.hex);
      expect(equalBytes(w.hdr.coupleId, COUPLE1)).toBe(true);
      expect(inner.counter).toBe(BigInt(i + 1));
      expect(inner.vv).toEqual([]);
      expect(inner.flags).toBe(0);
      nonces.add(bytesToHex(w.nonce));
      hlcs.push(inner.hlc);
      if (i < 3) {
        expect(inner.opType).toBe(OP.IDEA_CREATE);
        expect(inner.hlc).toBe(draft(i + 1).hlc);
        expect(new TextDecoder().decode(inner.payload)).toBe(JSON.stringify(draft(i + 1).payload));
      } else {
        expect(inner.opType).toBe(0x0001);
        expect(inner.payload).toEqual(encodeDeviceAdd(s.b.dr));
        // From the HlcClock at that moment: after the clock reading, above every sealed op.
        expect(inner.hlc).toBe(hlcAt(NOW));
      }
    }
    expect(nonces.size).toBe(4);
    expect(hlcs[3]).toBeGreaterThan(hlcs[2] as bigint);
    expect(set?.hlc).toBe(hlcs[3]);

    // The receiver state starts with our own record in slot 0.
    const rx = decodeReceiverState(set?.receiver ?? '');
    expect(rx.roster.map((e) => e.dr.slot)).toEqual([0]);
    expect(equalBytes(rx.selfDeviceId, s.a.id)).toBe(true);
    expect(equalBytes(rx.coupleId, COUPLE1)).toBe(true);

    // The solo record keeps the ops and marks the couple.
    const solo = await s.store.loadSolo(s.a.id);
    expect(solo?.sealedInto).toEqual(COUPLE1);
    expect(solo?.ops).toHaveLength(3);
    expect(solo?.localCounter).toBe(3n);
  });

  it('pairing after many appended solo writes seals the same wires as a record written whole', async () => {
    const N = 120;
    const drafts = Array.from({ length: N }, (_, i) =>
      draft(i + 1, hlcAt(NOW - 100_000n + BigInt(i))),
    );

    // The write path of this version: one appended op per write.
    const appended = await setup();
    for (const d of drafts) expect((await appended.writer.write(d)).ok).toBe(true);

    // The old write path left this record: every op in one whole-record replace.
    const whole = await setup();
    await whole.store.commit({
      solo: {
        deviceId: whole.a.id.slice(),
        localCounter: BigInt(N),
        hlc: drafts[N - 1]!.hlc,
        ops: drafts.map((d, i) => ({
          counter: BigInt(i + 1),
          hlc: d.hlc,
          opType: d.type,
          payload: JSON.stringify(d.payload),
        })),
      },
    });

    expect(await appended.store.loadSolo(appended.a.id)).toEqual(
      await whole.store.loadSolo(whole.a.id),
    );
    for (const s of [appended, whole]) {
      await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    }
    const left = await appended.store.loadSync(COUPLE1);
    const right = await whole.store.loadSync(COUPLE1);
    expect(left?.outbox).toHaveLength(N + 1);
    expect(left).toEqual(right);
    expect(await appended.store.loadSolo(appended.a.id)).toEqual(
      await whole.store.loadSolo(whole.a.id),
    );
  });

  it('the device_add hlc stays above the solo ops even when the phone clock is behind them', async () => {
    const s = await setup({ clockMs: NOW - 3_600_000n });
    await s.writer.write(draft(1, hlcAt(NOW + 5_000n)));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const wires = await outboxOf(s.store, COUPLE1);
    const op = open((wires[0] as { wire: Uint8Array }).wire, CK1, s.a.dr.signPk).inner;
    const add = open((wires[1] as { wire: Uint8Array }).wire, CK1, s.a.dr.signPk).inner;
    expect(op.hlc).toBe(hlcAt(NOW + 5_000n));
    expect(add.hlc).toBeGreaterThan(op.hlc);
  });

  it('with no solo ops the device_add is counter 1', async () => {
    const s = await setup();
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const set = await s.store.loadSync(COUPLE1);
    expect(set?.outbox.map((e) => e.counter)).toEqual([1n]);
    expect(set?.localCounter).toBe(1n);
    expect((await s.store.loadSolo(s.a.id))?.sealedInto).toEqual(COUPLE1);
    // The record now closes the solo writer.
    expect(await s.writer.write(draft(1))).toEqual({ ok: false, reason: 'closed' });
  });

  it('enqueuePrePairing twice does not duplicate', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const first = await s.store.loadSync(COUPLE1);
    const commits = s.store.commits;
    const signs = s.keys.signs;
    const draws = s.random.drawn.length;
    // The same call again, and from a new Outbox (a restart after a crash before the pairing
    // record noted it).
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    await s.make().enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    expect(await s.store.loadSync(COUPLE1)).toEqual(first);
    expect(s.store.commits).toBe(commits);
    expect(s.keys.signs).toBe(signs);
    expect(s.random.drawn.length).toBe(draws);
    expect(first?.outbox).toHaveLength(2);
  });

  it('two calls at once seal once', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    const call = () =>
      s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    await Promise.all([call(), call()]);
    expect(await outboxOf(s.store, COUPLE1)).toHaveLength(2);
  });

  it('ops written during the Yes wait are sealed too', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    await s.writer.write(draft(2));
    // The human is deciding. More writes come in, then Yes. The writes are in flight (not
    // awaited) when Yes arrives: they are ahead of it in the lane, so they are in the record the
    // Outbox reads.
    const w3 = s.writer.write(draft(3));
    const w4 = s.writer.write(draft(4));
    const yes = s.outbox.enqueuePrePairing({
      coupleId: COUPLE1,
      coupleKey: CK1,
      deviceAddFor: s.b.dr,
    });
    // A write that starts after Yes is behind the enqueue in the lane: refused, not lost.
    const late = s.writer.write(draft(5));
    expect(await w3).toEqual({ ok: true, counter: 3n });
    expect(await w4).toEqual({ ok: true, counter: 4n });
    await yes;
    expect(await late).toEqual({ ok: false, reason: 'closed' });

    const set = await s.store.loadSync(COUPLE1);
    expect(set?.outbox.map((e) => e.counter)).toEqual([1n, 2n, 3n, 4n, 5n]);
    const add = open((set?.outbox[4] as { wire: Uint8Array }).wire, CK1, s.a.dr.signPk).inner;
    expect(add.opType).toBe(0x0001);
    expect(add.counter).toBe(5n);
    expect(set?.localCounter).toBe(5n);
  });

  it('a write cannot slip between the Outbox read and its commit, even over a slow Store', async () => {
    class SlowStore extends FakeStore {
      override async loadSolo(d: Uint8Array) {
        const r = await super.loadSolo(d);
        await new Promise((res) => setTimeout(res, 5));
        return r;
      }
    }
    const s = await setup({ store: new SlowStore() });
    await s.writer.write(draft(1));
    const yes = s.outbox.enqueuePrePairing({
      coupleId: COUPLE1,
      coupleKey: CK1,
      deviceAddFor: s.b.dr,
    });
    const late = s.writer.write(draft(2));
    await yes;
    expect(await late).toEqual({ ok: false, reason: 'closed' });
    const solo = await s.store.loadSolo(s.a.id);
    expect(solo?.sealedInto).toEqual(COUPLE1);
    expect(solo?.ops).toHaveLength(1);
    expect((await outboxOf(s.store, COUPLE1)).map((e) => e.counter)).toEqual([1n, 2n]);
  });

  it('counters and ids of pre-pairing ops are stable across an aborted pairing and a second pairing', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    await s.writer.write(draft(2));
    // First pairing aborts before Yes: no Outbox call. Nothing durable under that couple.
    expect(await s.store.loadSync(COUPLE1)).toBeNull();
    // A second pairing, new space, new key: the same counters.
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE2, coupleKey: CK2, deviceAddFor: s.b.dr });
    const set = await s.store.loadSync(COUPLE2);
    expect(set?.outbox.map((e) => e.counter)).toEqual([1n, 2n, 3n]);
    const ids = (set?.outbox ?? []).map((e) => {
      const { w } = open(e.wire, CK2, s.a.dr.signPk);
      return `${bytesToHex(w.hdr.deviceId)}:${w.hdr.counter}`;
    });
    expect(ids).toEqual([`${s.a.hex}:1`, `${s.a.hex}:2`, `${s.a.hex}:3`]);
    // Under CK2 only: CK1 does not open them.
    expect(() => open((set?.outbox[0] as { wire: Uint8Array }).wire, CK1, s.a.dr.signPk)).toThrow();
  });

  it('a different couple after a sealed one re-seals the same counters and leaves the old outbox alone', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    await s.writer.write(draft(2));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const old = await s.store.loadSync(COUPLE1);

    await s.outbox.enqueuePrePairing({ coupleId: COUPLE2, coupleKey: CK2, deviceAddFor: s.b.dr });
    expect(await s.store.loadSync(COUPLE1)).toEqual(old);
    const fresh = await s.store.loadSync(COUPLE2);
    expect(fresh?.outbox.map((e) => e.counter)).toEqual([1n, 2n, 3n]);
    // Same ops (hlc, payload), new key, new nonces, so different wires.
    for (const i of [0, 1]) {
      const o = open((old?.outbox[i] as { wire: Uint8Array }).wire, CK1, s.a.dr.signPk);
      const n = open((fresh?.outbox[i] as { wire: Uint8Array }).wire, CK2, s.a.dr.signPk);
      expect(n.inner.hlc).toBe(o.inner.hlc);
      expect(n.inner.payload).toEqual(o.inner.payload);
      expect(equalBytes(n.w.nonce, o.w.nonce)).toBe(false);
    }
    expect((await s.store.loadSolo(s.a.id))?.sealedInto).toEqual(COUPLE2);
    // And a repeat for the new couple is still a no-op.
    const commits = s.store.commits;
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE2, coupleKey: CK2, deviceAddFor: s.b.dr });
    expect(s.store.commits).toBe(commits);
  });

  it('a commit failure seals nothing durable and a retry succeeds', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    s.store.failNextCommit(new Error('disk full'));
    await expect(
      s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr }),
    ).rejects.toThrow('disk full');
    expect(await s.store.loadSync(COUPLE1)).toBeNull();
    const solo = await s.store.loadSolo(s.a.id);
    expect(solo?.sealedInto).toBeUndefined();
    expect(solo?.ops).toHaveLength(1);
    // The writer is still open and the retry works, with the late op in it.
    expect(await s.writer.write(draft(2))).toEqual({ ok: true, counter: 2n });
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    expect((await outboxOf(s.store, COUPLE1)).map((e) => e.counter)).toEqual([1n, 2n, 3n]);
  });

  it('refuses a device_add that is not for slot 1 or for ourselves, and a bad key, and seals nothing', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    await expect(
      s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.a.dr }),
    ).rejects.toThrow();
    await expect(
      s.outbox.enqueuePrePairing({
        coupleId: COUPLE1,
        coupleKey: CK1.slice(0, 31),
        deviceAddFor: s.b.dr,
      }),
    ).rejects.toThrow();
    await expect(
      s.outbox.enqueuePrePairing({
        coupleId: COUPLE1.slice(0, 15),
        coupleKey: CK1,
        deviceAddFor: s.b.dr,
      }),
    ).rejects.toThrow();
    expect(await s.store.loadSync(COUPLE1)).toBeNull();
    expect(s.keys.signs).toBe(0);
  });

  it('refuses to seal into a couple that already has ops of ours', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    await s.store.commit({ sync: { coupleId: COUPLE2, localCounter: 7n } });
    await expect(
      s.outbox.enqueuePrePairing({ coupleId: COUPLE2, coupleKey: CK2, deviceAddFor: s.b.dr }),
    ).rejects.toThrow();
    expect((await s.store.loadSolo(s.a.id))?.sealedInto).toBeUndefined();
  });

  it('a signature the Keys port got wrong aborts the whole commit', async () => {
    const s = await setup();
    await s.writer.write(draft(1));
    const liar = new SpyKeys(s.a.keys);
    liar.sign = () => Promise.resolve(new Uint8Array(64));
    const outbox = createPrePairingOutbox(
      { keys: liar, clock: s.clock, random: s.random, store: s.store },
      { selfRecord: s.a.dr, hlc: s.hlc },
    );
    await expect(
      outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr }),
    ).rejects.toThrow();
    expect(await s.store.loadSync(COUPLE1)).toBeNull();
    expect((await s.store.loadSolo(s.a.id))?.sealedInto).toBeUndefined();
  });

  it('the sealed wires verify and open under the couple key on the partner receiver', async () => {
    const s = await setup();
    for (let i = 1; i <= 3; i++) await s.writer.write(draft(i));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const wires = (await outboxOf(s.store, COUPLE1)).map((e) => e.wire);

    // B's side: the welcome roster holds A only. B's record is the joiner's final record.
    const joiner: Extract<PersistedJoiner, { phase: 'final' }> = {
      role: 'joiner',
      coupleId: COUPLE1.slice(),
      phase: 'final',
      coupleNonce: NONCE_A.slice(),
      epoch: 1,
      coupleKeyCk1: CK1.slice(),
      roster: [rosterEntry(s.a.dr, 0)],
    };
    const start = initialSyncForJoiner({ joiner, selfDeviceId: s.b.id });
    let rx: ReceiverState = start.receiver;
    const kinds: string[] = [];
    for (const w of wires) {
      const r = receiveOp(rx, w, {
        coupleKey: CK1,
        nowMs: NOW,
        highestSentCounter: 0n,
        knownOpTypes: KNOWN_OP_TYPES,
      });
      rx = r.state;
      kinds.push(r.outcome.type);
    }
    // A's three ops, then the device_add, in order.
    expect(kinds).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(rx.applied[s.a.hex]).toBe(4n);
    // B's roster gains B in slot 1 (authority 1).
    expect(rx.roster.map((e) => [e.dr.slot, bytesToHex(e.dr.deviceId), e.authority])).toEqual([
      [0, s.a.hex, 0],
      [1, s.b.hex, 1],
    ]);

    // A's own receiver accepts its own echoes the same way.
    const own = decodeReceiverState((await s.store.loadSync(COUPLE1))?.receiver ?? '');
    let mine: ReceiverState = own;
    for (const w of wires) {
      const r = receiveOp(mine, w, {
        coupleKey: CK1,
        nowMs: NOW,
        highestSentCounter: 4n,
        knownOpTypes: KNOWN_OP_TYPES,
      });
      mine = r.state;
      expect(r.outcome.type).toBe('applied');
    }
    expect(mine.roster.map((e) => e.dr.slot)).toEqual([0, 1]);
  });

  it('A starts its sync driver from the enqueued state and uploads in counter order', async () => {
    const s = await setup();
    for (let i = 1; i <= 2; i++) await s.writer.write(draft(i));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const stored = (await outboxOf(s.store, COUPLE1)).map((e) => e.wire);

    const transport = new FakeSyncTransport();
    transport.onOpen = (c) => {
      let seq = 0n;
      c.onPut = (id, _w, conn) => {
        seq += 1n;
        conn.push({ t: 'ack', id, seq });
      };
      c.push(
        { t: 'ready', headSeq: 0n, yourLastCounter: 0n, expiresAtMs: 0n, partnerOnline: false },
        { t: 'caught_up', headSeq: 0n },
      );
    };
    const clock = new FakeClock(NOW);
    const client = createSyncClient(
      {
        transport,
        keys: s.a.keys,
        clock,
        timer: new FakeTimer(clock),
        random: new FakeRandom(9),
        store: s.store,
      },
      {
        onStatus() {},
        onNotice() {},
        onNoticeCleared() {},
        onModelChanged() {},
      },
      {
        coupleId: COUPLE1.slice(),
        coupleKey: CK1.slice(),
        selfDeviceId: s.a.id.slice(),
        signPk: s.a.dr.signPk.slice(),
        model: createState(),
        hlc: new HlcClock(0n),
      },
    );
    await client.start();
    for (let i = 0; i < 6; i++) await flush();
    const puts = transport.connections[0]?.puts ?? [];
    expect(puts.map((p) => p.id)).toEqual(['1', '2', '3']);
    expect(puts.map((p) => p.wire)).toEqual(stored);
    // The next write continues at counter 4.
    await client.stop();
  });

  it('buffers are zeroed', async () => {
    sealed.calls.length = 0;
    const s = await setup();
    await s.writer.write(draft(1));
    const key = CK1.slice();
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: key, deviceAddFor: s.b.dr });
    // The caller's key is the caller's: untouched. Our copy and every nonce and payload we
    // handled are zero.
    expect(equalBytes(key, CK1)).toBe(true);
    expect(sealed.calls.length).toBeGreaterThan(0);
    for (const c of sealed.calls) {
      expect(c.coupleKey).not.toBe(key);
      expect(c.coupleKey.every((x) => x === 0)).toBe(true);
      expect(c.nonce.every((x) => x === 0)).toBe(true);
      expect(c.payload.every((x) => x === 0)).toBe(true);
    }
    for (const n of s.random.drawn) expect(n.every((x) => x === 0)).toBe(true);
  });

  it('buffers are zeroed after a failed commit too', async () => {
    sealed.calls.length = 0;
    const s = await setup();
    await s.writer.write(draft(1));
    s.store.failNextCommit(new Error('disk full'));
    await expect(
      s.outbox.enqueuePrePairing({
        coupleId: COUPLE1,
        coupleKey: CK1.slice(),
        deviceAddFor: s.b.dr,
      }),
    ).rejects.toThrow();
    expect(sealed.calls.length).toBeGreaterThan(0);
    for (const c of sealed.calls) {
      expect(c.coupleKey.every((x) => x === 0)).toBe(true);
      expect(c.nonce.every((x) => x === 0)).toBe(true);
    }
  });

  it('works over a Store that keeps references and over the copy contract', async () => {
    const s = await setup({ store: new ReferenceStore() });
    await s.writer.write(draft(1));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const set = await s.store.loadSync(COUPLE1);
    // Wires are not zeroed by anything the Outbox holds.
    for (const e of set?.outbox ?? []) expect(e.wire.some((x) => x !== 0)).toBe(true);
    expect(set?.localCounter).toBe(2n);
  });
});

function rosterEntry(dr: DeviceRecord, authority: 0 | 1): RosterEntry {
  return { dr, status: 0, finalCounter: 0n, authority };
}

describe('initialSyncForJoiner', () => {
  it('builds the first sync set and receiver from the welcome roster', async () => {
    const a = await phone(1, 0);
    const b = await phone(2, 1);
    const joiner: Extract<PersistedJoiner, { phase: 'final' }> = {
      role: 'joiner',
      coupleId: COUPLE1.slice(),
      phase: 'final',
      coupleNonce: NONCE_A.slice(),
      epoch: 1,
      coupleKeyCk1: CK1.slice(),
      roster: [rosterEntry(a.dr, 0)],
    };
    const start = initialSyncForJoiner({ joiner, selfDeviceId: b.id });
    expect(start.coupleId).toEqual(COUPLE1);
    expect(start.coupleKey).toEqual(CK1);
    expect(start.receiver.roster.map((e) => e.dr.slot)).toEqual([0]);
    expect(equalBytes(start.receiver.selfDeviceId, b.id)).toBe(true);
    expect(start.batch.coupleId).toEqual(COUPLE1);
    expect(decodeReceiverState(start.batch.receiver ?? '')).toEqual(start.receiver);
    // The batch alone is the whole first commit: counters, cursor and outbox are the defaults.
    const store = new FakeStore();
    await store.commit({ sync: start.batch });
    const got = (await store.loadSync(COUPLE1)) as PersistedSync;
    expect(got.since).toBe(0n);
    expect(got.localCounter).toBe(0n);
    expect(got.outbox).toEqual([]);
    expect(got.ops).toEqual([]);

    // Nothing aliases the joiner record: wiping it changes nothing.
    joiner.coupleKeyCk1.fill(0);
    joiner.roster.length = 0;
    expect(start.coupleKey).toEqual(CK1);
    expect(start.roster).toHaveLength(1);
  });

  it('refuses a roster that is not exactly the inviter, and a self id that is in it', async () => {
    const a = await phone(1, 0);
    const b = await phone(2, 1);
    const base = {
      role: 'joiner' as const,
      coupleId: COUPLE1.slice(),
      phase: 'final' as const,
      coupleNonce: NONCE_A.slice(),
      epoch: 1,
      coupleKeyCk1: CK1.slice(),
    };
    expect(() =>
      initialSyncForJoiner({
        joiner: { ...base, roster: [rosterEntry(a.dr, 0), rosterEntry(b.dr, 1)] },
        selfDeviceId: b.id,
      }),
    ).toThrow();
    expect(() =>
      initialSyncForJoiner({
        joiner: { ...base, roster: [rosterEntry(a.dr, 0)] },
        selfDeviceId: a.id,
      }),
    ).toThrow();
  });

  it("B's sync driver starts from it, catches up on A's ops and learns B from the device_add", async () => {
    const s = await setup();
    for (let i = 1; i <= 2; i++) await s.writer.write(draft(i));
    await s.outbox.enqueuePrePairing({ coupleId: COUPLE1, coupleKey: CK1, deviceAddFor: s.b.dr });
    const wires = (await outboxOf(s.store, COUPLE1)).map((e) => e.wire);

    const joiner: Extract<PersistedJoiner, { phase: 'final' }> = {
      role: 'joiner',
      coupleId: COUPLE1.slice(),
      phase: 'final',
      coupleNonce: NONCE_A.slice(),
      epoch: 1,
      coupleKeyCk1: CK1.slice(),
      roster: [rosterEntry(s.a.dr, 0)],
    };
    const start = initialSyncForJoiner({ joiner, selfDeviceId: s.b.id });
    const storeB = new FakeStore();
    await storeB.commit({ sync: start.batch });

    const transport = new FakeSyncTransport();
    transport.onOpen = (c) => {
      c.push(
        { t: 'ready', headSeq: 3n, yourLastCounter: 0n, expiresAtMs: 0n, partnerOnline: true },
        { t: 'ops', items: wires.map((env, i) => ({ seq: BigInt(i + 1), env })) },
        { t: 'caught_up', headSeq: 3n },
      );
    };
    const clock = new FakeClock(NOW);
    const model = createState();
    const client = createSyncClient(
      {
        transport,
        keys: s.b.keys,
        clock,
        timer: new FakeTimer(clock),
        random: new FakeRandom(3),
        store: storeB,
      },
      { onStatus() {}, onNotice() {}, onNoticeCleared() {}, onModelChanged() {} },
      {
        coupleId: start.coupleId,
        coupleKey: start.coupleKey,
        selfDeviceId: s.b.id.slice(),
        signPk: s.b.dr.signPk.slice(),
        model,
        hlc: new HlcClock(0n),
      },
    );
    await client.start();
    for (let i = 0; i < 8; i++) await flush();
    expect(client.status()).toBe('live');
    const names = [...client.model().ideas.values()].map((i) => i.fields.get('name')?.value);
    expect(names).toEqual(['idea 1', 'idea 2']);
    // Ids are device:counter, unchanged by the pairing.
    expect([...client.model().ideas.keys()]).toEqual([`${s.a.hex}:1`, `${s.a.hex}:2`]);
    const saved = await storeB.loadSync(COUPLE1);
    expect(saved?.ops.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
    expect(decodeReceiverState(saved?.receiver ?? '').roster.map((e) => e.dr.slot)).toEqual([0, 1]);
    await client.stop();
  });
});
