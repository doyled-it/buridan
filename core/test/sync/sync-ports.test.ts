import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import { deviceIdOf, sigWsInput } from '../../src/sync';
import type { Store, SyncFrame, SyncTransport } from '../../src/sync/ports';
import { FakeKeys, FakeStore, FakeSyncTransport, ReferenceStore } from './fakes';
import { COUPLE, DEVICE_A, fullBatch, soloOf, wire } from './store-contract';

// The Store cases run against every Store through storeContract (store-contract.ts, run in
// ports.test.ts). Only the ReferenceStore cases, which check the bad Store the drivers are tested
// against, stay here.
describe('sync ports: ReferenceStore', () => {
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

  it('ReferenceStore keeps the caller solo record (the bad Store the drivers are tested against)', async () => {
    const store = new ReferenceStore();
    const rec = soloOf(DEVICE_A, 1n);
    await store.commit({ solo: rec });
    expect(await store.loadSolo(DEVICE_A)).toBe(rec);
  });
});

describe('sync ports: fakes', () => {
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
