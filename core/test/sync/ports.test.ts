import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import type {
  Clock,
  Keys,
  Outbox,
  PersistedPairing,
  Random,
  Store,
  Timer,
} from '../../src/sync/ports';
import { makeDeviceRecord } from '../../src/sync';
import { FakeClock, FakeKeys, FakeOutbox, FakeRandom, FakeStore, FakeTimer } from './fakes';

const inviterIdle = (nonceByte: number): PersistedPairing => ({
  role: 'inviter',
  phase: 'idle',
  coupleNonce: new Uint8Array(32).fill(nonceByte),
});

describe('pairing ports and their fakes', () => {
  it('each Fake satisfies its port interface', () => {
    // A compile-time check: the assignments fail typecheck when a fake drifts from its port.
    const clock = new FakeClock();
    const asClock: Clock = clock;
    const asTimer: Timer = new FakeTimer(clock);
    const asRandom: Random = new FakeRandom();
    const asStore: Store = new FakeStore();
    const asKeys: Keys = new FakeKeys();
    const asOutbox: Outbox = new FakeOutbox();
    expect([asClock, asTimer, asRandom, asStore, asKeys, asOutbox]).toHaveLength(6);
  });

  it('FakeStore commit is atomic when it throws', async () => {
    const store = new FakeStore();
    expect(await store.load()).toBeNull();
    await store.commit({ pairing: inviterIdle(1) });
    expect(await store.load()).toEqual(inviterIdle(1));

    store.failNextCommit(new Error('disk full'));
    await expect(store.commit({ pairing: inviterIdle(2) })).rejects.toThrow('disk full');
    expect(await store.load()).toEqual(inviterIdle(1));

    // The failure is one-shot: the next commit applies, and null deletes the record.
    await store.commit({ pairing: inviterIdle(3) });
    expect(await store.load()).toEqual(inviterIdle(3));
    await store.commit({ pairing: null });
    expect(await store.load()).toBeNull();
    // An empty batch leaves the record alone.
    await store.commit({ pairing: inviterIdle(4) });
    await store.commit({});
    expect(await store.load()).toEqual(inviterIdle(4));
  });

  it('FakeStore keeps its own copy of what it stores and returns', async () => {
    const store = new FakeStore();
    const record = inviterIdle(7);
    await store.commit({ pairing: record });
    // A driver that zero-fills its buffer on wipe must not change what the store holds.
    if (record.role === 'inviter') record.coupleNonce.fill(0);
    const loaded = await store.load();
    expect(loaded).toEqual(inviterIdle(7));
    if (loaded?.role === 'inviter') loaded.coupleNonce.fill(0);
    expect(await store.load()).toEqual(inviterIdle(7));
    expect(store.commits).toBe(1);
  });

  it('FakeTimer fires in deadline order and cancel prevents firing', () => {
    const clock = new FakeClock();
    const timer = new FakeTimer(clock);
    const fired: string[] = [];
    timer.onFire((id) => fired.push(id));
    timer.set('c', 300n);
    timer.set('a', 100n);
    timer.set('b', 200n);
    timer.set('d', 250n);
    timer.cancel('d');
    timer.advanceTo(150n);
    expect(fired).toEqual(['a']);
    expect(clock.now()).toBe(150n);
    timer.advanceTo(1000n);
    expect(fired).toEqual(['a', 'b', 'c']);
    expect(clock.now()).toBe(1000n);
    // A fired timer does not fire again; re-arming replaces the deadline.
    timer.set('e', 1500n);
    timer.set('e', 1100n);
    timer.advanceTo(1200n);
    timer.advanceTo(2000n);
    expect(fired).toEqual(['a', 'b', 'c', 'e']);
  });

  it('FakeTimer reads the clock at each firing and runs timers armed by a callback', () => {
    const clock = new FakeClock();
    const timer = new FakeTimer(clock);
    const seen: Array<[string, bigint]> = [];
    timer.onFire((id) => {
      seen.push([id, clock.now()]);
      if (id === 'first') timer.set('second', clock.now() + 10n);
    });
    timer.set('first', 100n);
    timer.advanceTo(500n);
    expect(seen).toEqual([
      ['first', 100n],
      ['second', 110n],
    ]);
  });

  it('FakeRandom is deterministic for the same seed', () => {
    const a = new FakeRandom(5);
    const b = new FakeRandom(5);
    const c = new FakeRandom(6);
    const first = a.bytes(80);
    expect(first).toHaveLength(80);
    expect(b.bytes(80)).toEqual(first);
    expect(c.bytes(80)).not.toEqual(first);
    // The stream moves on: a second call differs from the first.
    const second = a.bytes(80);
    expect(second).not.toEqual(first);
    expect(b.bytes(80)).toEqual(second);
    expect(new FakeRandom(5).bytes(0)).toHaveLength(0);
  });

  it('FakeClock is settable and advances', () => {
    const clock = new FakeClock(10n);
    expect(clock.now()).toBe(10n);
    clock.advance(5n);
    expect(clock.now()).toBe(15n);
    clock.set(100n);
    expect(clock.now()).toBe(100n);
  });

  it('FakeKeys signs with the generated device key and hands out the KEM secret on request', async () => {
    const random = new FakeRandom(1);
    const keys = new FakeKeys();
    await expect(keys.sign(new Uint8Array(1))).rejects.toThrow();
    const pub = await keys.generateDevice({ sign: random.bytes(32), kem: random.bytes(32) });
    expect(pub.signPk).toHaveLength(32);
    expect(pub.kemPk).toHaveLength(1216);
    expect(await keys.signPk()).toEqual(pub.signPk);
    const message = new Uint8Array([1, 2, 3]);
    expect(ed25519.verify(await keys.sign(message), message, pub.signPk)).toBe(true);
    expect(await keys.kemSecret()).toHaveLength(32);
    // The public halves make a valid device record.
    expect(makeDeviceRecord({ slot: 1, ...pub }).slot).toBe(1);
    await keys.discard();
    await expect(keys.sign(message)).rejects.toThrow();
    await expect(keys.kemSecret()).rejects.toThrow();
  });

  it('FakeOutbox records its calls', async () => {
    const outbox = new FakeOutbox();
    const dr = makeDeviceRecord({
      slot: 1,
      signPk: new Uint8Array(32).fill(1),
      kemPk: new Uint8Array(1216).fill(2),
    });
    const coupleKey = new Uint8Array(32).fill(9);
    const coupleId = new Uint8Array(16).fill(4);
    await outbox.enqueuePrePairing({ coupleId, coupleKey, deviceAddFor: dr });
    expect(outbox.calls).toHaveLength(1);
    expect(outbox.calls[0]?.coupleId).toEqual(coupleId);
    expect(outbox.calls[0]?.deviceAddFor).toEqual(dr);
    expect(outbox.calls[0]?.coupleKey).toEqual(coupleKey);
  });
});
