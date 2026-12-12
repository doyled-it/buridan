import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import { deviceIdOf, sigWsInput } from '../../src/sync';
import type {
  PersistedSolo,
  PersistedSync,
  Store,
  SyncBatch,
  SyncFrame,
  SyncTransport,
} from '../../src/sync/ports';
import { FakeKeys, FakeStore, FakeSyncTransport, ReferenceStore } from './fakes';

const COUPLE = new Uint8Array(16).fill(7);
const OTHER_COUPLE = new Uint8Array(16).fill(8);
const AUTHOR_A = 'aa'.repeat(16);
const AUTHOR_B = 'bb'.repeat(16);

const DEVICE_A = new Uint8Array(16).fill(0xa1);
const DEVICE_B = new Uint8Array(16).fill(0xb2);

/** A solo record of `n` unsealed ops, counters 1..n. */
function soloOf(deviceId: Uint8Array, n: bigint): PersistedSolo {
  const ops = Array.from({ length: Number(n) }, (_, i) => ({
    counter: BigInt(i + 1),
    hlc: BigInt(100 + i),
    opType: 0x100,
    payload: `{"n":${i + 1}}`,
  }));
  return { deviceId: deviceId.slice(), localCounter: n, hlc: BigInt(99 + Number(n)), ops };
}

const wire = (n: number, len = 8): Uint8Array => new Uint8Array(len).fill(n);

/** A batch that sets every field of the sync part. */
function fullBatch(): SyncBatch {
  return {
    coupleId: COUPLE.slice(),
    receiver: '{"v":1}',
    appliedOps: [
      { order: 1, device: AUTHOR_A, counter: 1n, wire: wire(1) },
      { order: 2, device: AUTHOR_B, counter: 1n, wire: wire(2) },
    ],
    outbox: {
      add: [
        { counter: 3n, wire: wire(3) },
        { counter: 4n, wire: wire(4) },
      ],
    },
    since: 12n,
    localCounter: 4n,
    hlc: 99n,
    firstUnretained: { [AUTHOR_B]: 14n },
    lastAppliedSeq: { [AUTHOR_A]: 10n, [AUTHOR_B]: 11n },
  };
}

describe('sync ports: Store', () => {
  it('loadSync returns null before the first commit', async () => {
    const store = new FakeStore();
    expect(await store.loadSync(COUPLE)).toBeNull();
    await store.commit({ pairing: null });
    expect(await store.loadSync(COUPLE)).toBeNull();
    await store.commit({ sync: fullBatch() });
    expect(await store.loadSync(OTHER_COUPLE)).toBeNull();
    expect(await store.loadSync(COUPLE)).not.toBeNull();
  });

  it('a first commit with a few fields fills the rest with defaults', async () => {
    const store = new FakeStore();
    await store.commit({ sync: { coupleId: COUPLE, since: 3n } });
    expect(await store.loadSync(COUPLE)).toEqual({
      receiver: null,
      ops: [],
      outbox: [],
      since: 3n,
      localCounter: 0n,
      hlc: 0n,
      firstUnretained: {},
      lastAppliedSeq: {},
    } satisfies PersistedSync);
  });

  it('a full batch reads back as the persisted record', async () => {
    const store = new FakeStore();
    await store.commit({ sync: fullBatch() });
    expect(await store.loadSync(COUPLE)).toEqual({
      receiver: '{"v":1}',
      ops: [
        { order: 1, device: AUTHOR_A, counter: 1n, wire: wire(1) },
        { order: 2, device: AUTHOR_B, counter: 1n, wire: wire(2) },
      ],
      outbox: [
        { counter: 3n, wire: wire(3), echoed: false },
        { counter: 4n, wire: wire(4), echoed: false },
      ],
      since: 12n,
      localCounter: 4n,
      hlc: 99n,
      firstUnretained: { [AUTHOR_B]: 14n },
      lastAppliedSeq: { [AUTHOR_A]: 10n, [AUTHOR_B]: 11n },
    } satisfies PersistedSync);
  });

  it('later batches append ops, change the outbox and replace the maps', async () => {
    const store = new FakeStore();
    await store.commit({ sync: fullBatch() });
    await store.commit({
      sync: {
        coupleId: COUPLE,
        receiver: '{"v":1,"n":2}',
        appliedOps: [{ order: 3, device: AUTHOR_A, counter: 2n, wire: wire(5) }],
        outbox: { add: [{ counter: 5n, wire: wire(6) }], echoed: [3n, 99n], remove: [4n] },
        since: 13n,
        firstUnretained: {},
        lastAppliedSeq: { [AUTHOR_A]: 13n },
      },
    });
    const got = await store.loadSync(COUPLE);
    expect(got?.receiver).toBe('{"v":1,"n":2}');
    expect(got?.ops.map((o) => o.order)).toEqual([1, 2, 3]);
    expect(got?.outbox).toEqual([
      { counter: 3n, wire: wire(3), echoed: true },
      { counter: 5n, wire: wire(6), echoed: false },
    ]);
    expect(got?.since).toBe(13n);
    // Not named in the second batch: kept.
    expect(got?.localCounter).toBe(4n);
    expect(got?.hlc).toBe(99n);
    // Named: replaced.
    expect(got?.firstUnretained).toEqual({});
    expect(got?.lastAppliedSeq).toEqual({ [AUTHOR_A]: 13n });
  });

  it('dropSync deletes one couple set, in the same commit as a new one', async () => {
    const store = new FakeStore();
    await store.commit({ sync: fullBatch() });
    await store.commit({
      dropSync: COUPLE,
      sync: { coupleId: OTHER_COUPLE, since: 1n },
    });
    expect(await store.loadSync(COUPLE)).toBeNull();
    expect((await store.loadSync(OTHER_COUPLE))?.since).toBe(1n);
  });

  it('the end-of-space attempts are stored, replaced, copied and cleared with null', async () => {
    const store = new FakeStore();
    const streak = { sinceMs: 1000n, attempts: 2, launches: 1, lastLaunch: 'ab'.repeat(8) };
    await store.commit({ sync: { coupleId: COUPLE, since: 1n, unreachable: streak } });
    expect((await store.loadSync(COUPLE))?.unreachable).toEqual(streak);

    // A batch that does not name it leaves it alone.
    await store.commit({ sync: { coupleId: COUPLE, since: 2n } });
    expect((await store.loadSync(COUPLE))?.unreachable).toEqual(streak);

    // Copy in and out.
    streak.attempts = 99;
    const loaded = await store.loadSync(COUPLE);
    if (loaded?.unreachable) loaded.unreachable.attempts = 77;
    expect((await store.loadSync(COUPLE))?.unreachable?.attempts).toBe(2);

    await store.commit({
      sync: {
        coupleId: COUPLE,
        unreachable: { sinceMs: 1000n, attempts: 3, launches: 2, lastLaunch: 'cd'.repeat(8) },
      },
    });
    expect((await store.loadSync(COUPLE))?.unreachable?.launches).toBe(2);

    await store.commit({ sync: { coupleId: COUPLE, unreachable: null } });
    expect((await store.loadSync(COUPLE))?.unreachable).toBeUndefined();
  });

  it('every new Store field is copied in and out', async () => {
    const store = new FakeStore();
    const batch = fullBatch();
    await store.commit({ sync: batch });

    // Copy in: wiping every buffer the caller passed changes nothing that is stored.
    for (const op of batch.appliedOps ?? []) op.wire.fill(0);
    for (const e of batch.outbox?.add ?? []) e.wire.fill(0);
    batch.coupleId.fill(0);
    if (batch.firstUnretained) batch.firstUnretained[AUTHOR_B] = 0n;
    if (batch.lastAppliedSeq) batch.lastAppliedSeq[AUTHOR_A] = 0n;
    batch.appliedOps?.push({ order: 9, device: AUTHOR_A, counter: 9n, wire: wire(9) });

    const first = await store.loadSync(COUPLE);
    expect(first?.ops).toHaveLength(2);
    expect(first?.ops[0]?.wire).toEqual(wire(1));
    expect(first?.outbox[1]?.wire).toEqual(wire(4));
    expect(first?.firstUnretained).toEqual({ [AUTHOR_B]: 14n });
    expect(first?.lastAppliedSeq).toEqual({ [AUTHOR_A]: 10n, [AUTHOR_B]: 11n });

    // Copy out: wiping or editing a loaded record changes nothing that is stored.
    if (first) {
      for (const op of first.ops) op.wire.fill(0);
      for (const e of first.outbox) e.wire.fill(0);
      first.firstUnretained[AUTHOR_B] = 0n;
      first.lastAppliedSeq[AUTHOR_A] = 0n;
      first.ops.length = 0;
      first.outbox.length = 0;
    }
    const second = await store.loadSync(COUPLE);
    expect(second?.ops.map((o) => o.wire)).toEqual([wire(1), wire(2)]);
    expect(second?.outbox.map((e) => e.wire)).toEqual([wire(3), wire(4)]);
    expect(second?.firstUnretained).toEqual({ [AUTHOR_B]: 14n });
    expect(second?.lastAppliedSeq).toEqual({ [AUTHOR_A]: 10n, [AUTHOR_B]: 11n });
  });

  it('ReferenceStore keeps the caller buffers, so a driver that wipes one is caught', async () => {
    const store = new ReferenceStore();
    const batch = fullBatch();
    await store.commit({ sync: batch });
    batch.appliedOps?.[0]?.wire.fill(0);
    batch.outbox?.add?.[0]?.wire.fill(0);
    const got = await store.loadSync(COUPLE);
    expect(got?.ops[0]?.wire).toEqual(wire(0));
    expect(got?.outbox[0]?.wire).toEqual(wire(0));
    // And what it returns is what it holds.
    got?.ops[1]?.wire.fill(0);
    expect((await store.loadSync(COUPLE))?.ops[1]?.wire).toEqual(wire(0));
  });

  it('a failing commit leaves the old sync set', async () => {
    const store = new FakeStore();
    await store.commit({ sync: fullBatch() });
    await store.commit({ pairing: { role: 'inviter', phase: 'idle', coupleNonce: wire(1, 32) } });
    const before = await store.loadSync(COUPLE);
    const pairingBefore = await store.load();
    const commitsBefore = store.commits;

    store.failNextCommit(new Error('disk full'));
    await expect(
      store.commit({
        pairing: null,
        dropSync: OTHER_COUPLE,
        sync: {
          coupleId: COUPLE,
          receiver: 'changed',
          appliedOps: [{ order: 3, device: AUTHOR_A, counter: 2n, wire: wire(9) }],
          outbox: { add: [{ counter: 9n, wire: wire(9) }], remove: [3n] },
          since: 500n,
          localCounter: 500n,
          hlc: 500n,
          firstUnretained: {},
          lastAppliedSeq: {},
        },
      }),
    ).rejects.toThrow('disk full');

    expect(await store.loadSync(COUPLE)).toEqual(before);
    expect(await store.load()).toEqual(pairingBefore);
    expect(store.commits).toBe(commitsBefore);

    // The failure is one-shot: the same batch applies afterwards.
    await store.commit({ sync: { coupleId: COUPLE, since: 500n } });
    expect((await store.loadSync(COUPLE))?.since).toBe(500n);
  });

  it('loadSolo is null for a device that never wrote, and keyed by device id', async () => {
    const store = new FakeStore();
    expect(await store.loadSolo(DEVICE_A)).toBeNull();
    await store.commit({ solo: soloOf(DEVICE_A, 2n) });
    expect(await store.loadSolo(DEVICE_B)).toBeNull();
    expect((await store.loadSolo(DEVICE_A))?.localCounter).toBe(2n);
  });

  it('a solo batch replaces the whole record, and an absent one leaves it alone', async () => {
    const store = new FakeStore();
    await store.commit({ solo: soloOf(DEVICE_A, 2n) });
    await store.commit({ sync: { coupleId: COUPLE, since: 1n } });
    expect((await store.loadSolo(DEVICE_A))?.ops).toHaveLength(2);
    await store.commit({ solo: { ...soloOf(DEVICE_A, 3n), sealedInto: COUPLE.slice() } });
    const got = await store.loadSolo(DEVICE_A);
    expect(got?.ops.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
    expect(got?.sealedInto).toEqual(COUPLE);
    await store.commit({ solo: soloOf(DEVICE_A, 1n) });
    expect((await store.loadSolo(DEVICE_A))?.sealedInto).toBeUndefined();
  });

  it('the solo record is copied in and out, also in the same commit as a sync set', async () => {
    const store = new FakeStore();
    const rec = { ...soloOf(DEVICE_A, 2n), sealedInto: COUPLE.slice() };
    await store.commit({ solo: rec, sync: { coupleId: COUPLE, since: 4n } });
    rec.deviceId.fill(0);
    rec.sealedInto?.fill(0);
    rec.ops[0]!.payload = 'changed';
    rec.ops.length = 0;
    const first = await store.loadSolo(DEVICE_A);
    expect(first?.sealedInto).toEqual(COUPLE);
    expect(first?.ops).toHaveLength(2);
    expect(first?.ops[0]?.payload).not.toBe('changed');
    first?.deviceId.fill(0);
    first?.sealedInto?.fill(0);
    first?.ops.splice(0);
    const second = await store.loadSolo(DEVICE_A);
    expect(second?.deviceId).toEqual(DEVICE_A);
    expect(second?.sealedInto).toEqual(COUPLE);
    expect(second?.ops).toHaveLength(2);
    expect((await store.loadSync(COUPLE))?.since).toBe(4n);
  });

  it('a failed commit leaves the solo record as it was', async () => {
    const store = new FakeStore();
    await store.commit({ solo: soloOf(DEVICE_A, 1n) });
    store.failNextCommit(new Error('disk full'));
    await expect(store.commit({ solo: soloOf(DEVICE_A, 5n) })).rejects.toThrow('disk full');
    expect((await store.loadSolo(DEVICE_A))?.localCounter).toBe(1n);
  });

  it('ReferenceStore keeps the caller solo record (the bad Store the drivers are tested against)', async () => {
    const store = new ReferenceStore();
    const rec = soloOf(DEVICE_A, 1n);
    await store.commit({ solo: rec });
    expect(await store.loadSolo(DEVICE_A)).toBe(rec);
  });

  it('each Fake satisfies its port interface', () => {
    const asStore: Store = new FakeStore();
    const asTransport: SyncTransport = new FakeSyncTransport();
    expect([asStore, asTransport]).toHaveLength(2);
  });
});

async function take(it: AsyncIterator<SyncFrame>, n: number): Promise<SyncFrame[]> {
  const out: SyncFrame[] = [];
  for (let i = 0; i < n; i++) {
    const r = await it.next();
    if (r.done) break;
    out.push(r.value);
  }
  return out;
}

const OPEN = { coupleId: COUPLE, deviceId: new Uint8Array(16).fill(1), since: 5n };

describe('sync ports: FakeSyncTransport', () => {
  it('FakeSyncTransport records puts in order and replays scripted frames', async () => {
    const transport = new FakeSyncTransport();
    const opened = await transport.open(OPEN);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const conn = opened.connection;
    expect(transport.opens).toEqual([OPEN]);

    const w1 = wire(1);
    conn.put('a', w1);
    conn.put('b', wire(2));
    conn.hint();
    w1.fill(0); // the transport must have copied
    conn.put('c', wire(3));
    expect(transport.connections[0]?.puts).toEqual([
      { id: 'a', wire: wire(1) },
      { id: 'b', wire: wire(2) },
      { id: 'c', wire: wire(3) },
    ]);
    expect(transport.connections[0]?.hints).toBe(1);

    const script: SyncFrame[] = [
      {
        t: 'ready',
        headSeq: 3n,
        yourLastCounter: 0n,
        expiresAtMs: 1000n,
        partnerOnline: true,
      },
      { t: 'ops', items: [{ seq: 1n, env: wire(5) }] },
      { t: 'caught_up', headSeq: 3n },
      { t: 'ack', id: 'a', seq: 4n },
      { t: 'nack', id: 'b', code: 'counter_gap', expected: 7n },
      { t: 'nack', id: 'c', code: 'rate_limited', retryAfterMs: 250 },
      { t: 'hint', tsMs: 77n },
      { t: 'space_deleted', deletedAtMs: 88n },
    ];
    transport.connections[0]?.push(...script);
    transport.connections[0]?.fail({ kind: 'rate_limited', retryAfterMs: 1500 });
    const it = conn.frames[Symbol.asyncIterator]();
    const got = await take(it, script.length + 1);
    expect(got).toEqual([
      ...script,
      { t: 'closed', reason: { kind: 'rate_limited', retryAfterMs: 1500 } },
    ]);
    expect((await it.next()).done).toBe(true);

    // A closed connection takes no more puts.
    conn.put('d', wire(4));
    expect(transport.connections[0]?.puts).toHaveLength(3);
  });

  it('frames pushed after the consumer waits are delivered, and close() ends the stream silently', async () => {
    const transport = new FakeSyncTransport();
    const opened = await transport.open(OPEN);
    if (!opened.ok) throw new Error('refused');
    const it = opened.connection.frames[Symbol.asyncIterator]();
    const pending = it.next();
    transport.connections[0]?.push({ t: 'caught_up', headSeq: 1n });
    expect(await pending).toEqual({ done: false, value: { t: 'caught_up', headSeq: 1n } });
    const waiting = it.next();
    opened.connection.close();
    expect((await waiting).done).toBe(true);
    expect(transport.connections[0]?.closedByClient).toBe(true);
  });

  it('open can be scripted to refuse, and onOpen runs per connection', async () => {
    const transport = new FakeSyncTransport();
    transport.refuseNext({ kind: 'network' });
    expect(await transport.open(OPEN)).toEqual({ ok: false, reason: { kind: 'network' } });
    expect(transport.connections).toHaveLength(0);
    transport.onOpen = (conn) => conn.push({ t: 'caught_up', headSeq: 9n });
    const opened = await transport.open(OPEN);
    if (!opened.ok) throw new Error('refused');
    const it = opened.connection.frames[Symbol.asyncIterator]();
    expect(await take(it, 1)).toEqual([{ t: 'caught_up', headSeq: 9n }]);
  });

  it('a hello signed from the challenge verifies under the device key', async () => {
    const keys = new FakeKeys();
    const { signPk } = await keys.generateDevice({
      sign: new Uint8Array(32).fill(3),
      kem: new Uint8Array(32).fill(4),
    });
    const deviceId = deviceIdOf(signPk);
    const transport = new FakeSyncTransport();
    const opened = await transport.open({ coupleId: COUPLE, deviceId, since: 12n });
    if (!opened.ok) throw new Error('refused');
    const { challenge } = opened.connection;

    const input = sigWsInput({
      coupleId: COUPLE,
      origin: challenge.origin,
      nonce: challenge.nonce,
      deviceId,
      proto: 1,
      epoch: 1,
      since: 12n,
    });
    const sig = await keys.sign(input);
    opened.connection.hello({ proto: 1, epoch: 1, sig });

    const hello = transport.connections[0]?.hellos[0];
    expect(hello?.proto).toBe(1);
    expect(ed25519.verify(hello?.sig ?? new Uint8Array(), input, signPk)).toBe(true);
    expect(challenge.nonce).toHaveLength(32);
  });
});
