// The Store contract (core/src/sync/ports.ts). Every Store runs this suite: FakeStore now, the
// SQLite Store later. The cases use only the Store port. A case that needs a fault or a reopen
// runs only when `make` provides that hook and is skipped otherwise. This file is a helper, not a
// test file: Vitest runs it through `storeContract` calls from the test files.

import { describe, expect, it } from 'vitest';
import type { PersistedPairing, PersistedSolo, Store, SyncBatch } from '../../src/sync/ports';

/**
 * What `make` returns for one test. `failNextCommitAt` makes the next commit reject with an
 * Error whose message contains "disk full" and apply nothing; `statement` is the 1-based statement
 * that fails, and an implementation without statements may ignore it. `reopen` opens the same
 * storage as a new Store, to check that a commit survives a restart.
 */
export type StoreUnderTest = {
  store: Store;
  reopen?: () => Promise<Store>;
  failNextCommitAt?: (statement: number) => void;
};

export const COUPLE = new Uint8Array(16).fill(7);
export const OTHER_COUPLE = new Uint8Array(16).fill(8);
export const AUTHOR_A = 'aa'.repeat(16);
export const AUTHOR_B = 'bb'.repeat(16);

export const DEVICE_A = new Uint8Array(16).fill(0xa1);
export const DEVICE_B = new Uint8Array(16).fill(0xb2);

export const inviterIdle = (nonceByte: number): PersistedPairing => ({
  role: 'inviter',
  phase: 'idle',
  coupleNonce: new Uint8Array(32).fill(nonceByte),
});

/** A solo record of `n` unsealed ops, counters 1..n. */
export function soloOf(deviceId: Uint8Array, n: bigint): PersistedSolo {
  const ops = Array.from({ length: Number(n) }, (_, i) => ({
    counter: BigInt(i + 1),
    hlc: BigInt(100 + i),
    opType: 0x100,
    payload: `{"n":${i + 1}}`,
  }));
  return { deviceId: deviceId.slice(), localCounter: n, hlc: BigInt(99 + Number(n)), ops };
}

export const wire = (n: number, len = 8): Uint8Array => new Uint8Array(len).fill(n);

/** A batch that sets every field of the sync part. */
export function fullBatch(): SyncBatch {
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

export function storeContract(name: string, make: () => Promise<StoreUnderTest>): void {
  describe(`Store contract: ${name}`, () => {
    it('load is null before the first commit, a null pairing deletes the record, and an empty batch changes nothing', async () => {
      const { store } = await make();
      expect(await store.load()).toBeNull();
      await store.commit({ pairing: inviterIdle(1) });
      expect(await store.load()).toEqual(inviterIdle(1));
      await store.commit({ pairing: null });
      expect(await store.load()).toBeNull();
      // An empty batch leaves the record alone.
      await store.commit({ pairing: inviterIdle(4) });
      await store.commit({});
      expect(await store.load()).toEqual(inviterIdle(4));
    });

    it('commit is atomic when it throws', async (ctx) => {
      const { store, failNextCommitAt } = await make();
      if (!failNextCommitAt) {
        ctx.skip();
        return;
      }
      await store.commit({ pairing: inviterIdle(1) });
      expect(await store.load()).toEqual(inviterIdle(1));

      failNextCommitAt(1);
      await expect(store.commit({ pairing: inviterIdle(2) })).rejects.toThrow('disk full');
      expect(await store.load()).toEqual(inviterIdle(1));

      // The failure is one-shot: the next commit applies.
      await store.commit({ pairing: inviterIdle(3) });
      expect(await store.load()).toEqual(inviterIdle(3));
    });

    it('keeps its own copy of the pairing record it stores and returns', async () => {
      const { store } = await make();
      const record = inviterIdle(7);
      await store.commit({ pairing: record });
      // A driver that zero-fills its buffer on wipe must not change what the store holds.
      if (record.role === 'inviter') record.coupleNonce.fill(0);
      const loaded = await store.load();
      expect(loaded).toEqual(inviterIdle(7));
      if (loaded?.role === 'inviter') loaded.coupleNonce.fill(0);
      expect(await store.load()).toEqual(inviterIdle(7));
    });

    it('loadSync returns null before the first commit', async () => {
      const { store } = await make();
      expect(await store.loadSync(COUPLE)).toBeNull();
      await store.commit({ pairing: null });
      expect(await store.loadSync(COUPLE)).toBeNull();
      await store.commit({ sync: fullBatch() });
      expect(await store.loadSync(OTHER_COUPLE)).toBeNull();
      expect(await store.loadSync(COUPLE)).not.toBeNull();
    });

    it('a first commit with a few fields fills the rest with defaults', async () => {
      const { store } = await make();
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
      });
    });

    it('a full batch reads back as the persisted record', async () => {
      const { store } = await make();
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
      });
    });

    it('a later batch naming only some fields keeps the rest', async () => {
      const { store } = await make();
      await store.commit({ sync: fullBatch() });
      const before = await store.loadSync(COUPLE);
      await store.commit({ sync: { coupleId: COUPLE, hlc: 100n } });
      expect(await store.loadSync(COUPLE)).toEqual({ ...before, hlc: 100n });
    });

    it('later batches append ops, change the outbox and replace the maps', async () => {
      const { store } = await make();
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
      const { store } = await make();
      await store.commit({ sync: fullBatch() });
      await store.commit({
        dropSync: COUPLE,
        sync: { coupleId: OTHER_COUPLE, since: 1n },
      });
      expect(await store.loadSync(COUPLE)).toBeNull();
      expect((await store.loadSync(OTHER_COUPLE))?.since).toBe(1n);
    });

    it('the end-of-space attempts are stored, replaced, copied and cleared with null', async () => {
      const { store } = await make();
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
      const { store } = await make();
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

    it('a failing commit leaves the old sync set', async (ctx) => {
      const { store, failNextCommitAt } = await make();
      if (!failNextCommitAt) {
        ctx.skip();
        return;
      }
      await store.commit({ sync: fullBatch() });
      await store.commit({ pairing: { role: 'inviter', phase: 'idle', coupleNonce: wire(1, 32) } });
      const before = await store.loadSync(COUPLE);
      const pairingBefore = await store.load();

      failNextCommitAt(1);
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

      // The failure is one-shot: the same batch applies afterwards.
      await store.commit({ sync: { coupleId: COUPLE, since: 500n } });
      expect((await store.loadSync(COUPLE))?.since).toBe(500n);
    });

    it('loadSolo is null for a device that never wrote, and keyed by device id', async () => {
      const { store } = await make();
      expect(await store.loadSolo(DEVICE_A)).toBeNull();
      await store.commit({ solo: soloOf(DEVICE_A, 2n) });
      expect(await store.loadSolo(DEVICE_B)).toBeNull();
      expect((await store.loadSolo(DEVICE_A))?.localCounter).toBe(2n);
    });

    it('a solo batch replaces the whole record, and an absent one leaves it alone', async () => {
      const { store } = await make();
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
      const { store } = await make();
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

    it('a failed commit leaves the solo record as it was', async (ctx) => {
      const { store, failNextCommitAt } = await make();
      if (!failNextCommitAt) {
        ctx.skip();
        return;
      }
      await store.commit({ solo: soloOf(DEVICE_A, 1n) });
      failNextCommitAt(1);
      await expect(store.commit({ solo: soloOf(DEVICE_A, 5n) })).rejects.toThrow('disk full');
      expect((await store.loadSolo(DEVICE_A))?.localCounter).toBe(1n);
    });

    it('loadSoloHead is the solo record without its ops, copied out, null before a write', async () => {
      const { store } = await make();
      expect(await store.loadSoloHead(DEVICE_A)).toBeNull();
      await store.commit({ solo: { ...soloOf(DEVICE_A, 3n), sealedInto: COUPLE.slice() } });
      const head = await store.loadSoloHead(DEVICE_A);
      const full = await store.loadSolo(DEVICE_A);
      expect(head).toEqual({
        deviceId: DEVICE_A,
        localCounter: 3n,
        hlc: full?.hlc,
        sealedInto: COUPLE,
      });
      expect(head).not.toHaveProperty('ops');
      head?.deviceId.fill(0);
      head?.sealedInto?.fill(0);
      expect((await store.loadSoloHead(DEVICE_A))?.deviceId).toEqual(DEVICE_A);
      expect((await store.loadSoloHead(DEVICE_A))?.sealedInto).toEqual(COUPLE);
      expect(await store.loadSoloHead(DEVICE_B)).toBeNull();
    });

    const append = (from: bigint, to: bigint, hlc = 500n) => ({
      soloAppend: {
        deviceId: DEVICE_A.slice(),
        fromCounter: from,
        localCounter: to,
        hlc,
        ops: soloOf(DEVICE_A, to).ops.slice(Number(from)),
      },
    });

    it('a soloAppend adds the new ops after the old ones and moves the head', async () => {
      const { store } = await make();
      await store.commit(append(0n, 2n, 300n));
      expect(await store.loadSolo(DEVICE_A)).toEqual({
        ...soloOf(DEVICE_A, 2n),
        hlc: 300n,
      });
      await store.commit(append(2n, 3n, 301n));
      const got = await store.loadSolo(DEVICE_A);
      expect(got?.ops.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
      expect(got?.ops[2]).toEqual(soloOf(DEVICE_A, 3n).ops[2]);
      expect(got?.localCounter).toBe(3n);
      expect(got?.hlc).toBe(301n);
      expect(got?.sealedInto).toBeUndefined();
    });

    it('a soloAppend stores the same record as a whole-record replace', async () => {
      const a = await make();
      const b = await make();
      await a.store.commit({ solo: { ...soloOf(DEVICE_A, 4n), hlc: 777n } });
      await b.store.commit(append(0n, 1n, 100n));
      await b.store.commit(append(1n, 3n, 200n));
      await b.store.commit(append(3n, 4n, 777n));
      expect(await b.store.loadSolo(DEVICE_A)).toEqual(await a.store.loadSolo(DEVICE_A));
    });

    it('a soloAppend is refused when the record is not at fromCounter, and changes nothing', async () => {
      const { store } = await make();
      await store.commit({ solo: soloOf(DEVICE_A, 2n) });
      const before = await store.loadSolo(DEVICE_A);
      await expect(store.commit(append(1n, 3n))).rejects.toThrow();
      await expect(store.commit(append(3n, 4n))).rejects.toThrow();
      await expect(store.commit(append(2n, 2n))).rejects.toThrow();
      expect(await store.loadSolo(DEVICE_A)).toEqual(before);
      const fresh = await make();
      await expect(fresh.store.commit(append(1n, 2n))).rejects.toThrow();
      expect(await fresh.store.loadSolo(DEVICE_A)).toBeNull();
    });

    it('a soloAppend is refused when its ops are not exactly fromCounter+1..localCounter', async () => {
      const { store } = await make();
      await store.commit({ solo: soloOf(DEVICE_A, 1n) });
      const good = append(1n, 3n).soloAppend;
      const bad = [
        { ...good, ops: [good.ops[0]!] },
        { ...good, ops: [good.ops[1]!, good.ops[0]!] },
        { ...good, ops: [{ ...good.ops[0]!, counter: 5n }, good.ops[1]!] },
        { ...good, localCounter: 4n },
      ];
      for (const soloAppend of bad) {
        await expect(store.commit({ soloAppend })).rejects.toThrow();
      }
      expect((await store.loadSolo(DEVICE_A))?.localCounter).toBe(1n);
    });

    it('a soloAppend to a sealed record is refused, and an append beside solo is refused', async () => {
      const { store } = await make();
      await store.commit({ solo: { ...soloOf(DEVICE_A, 2n), sealedInto: COUPLE.slice() } });
      await expect(store.commit(append(2n, 3n))).rejects.toThrow();
      const open = await make();
      await open.store.commit({ solo: soloOf(DEVICE_A, 2n) });
      await expect(
        open.store.commit({ solo: soloOf(DEVICE_A, 2n), ...append(2n, 3n) }),
      ).rejects.toThrow();
      expect((await open.store.loadSolo(DEVICE_A))?.localCounter).toBe(2n);
    });

    it('a soloAppend keeps the sync part of its batch atomic and copies its buffers in', async () => {
      const { store } = await make();
      await store.commit({ solo: soloOf(DEVICE_A, 1n) });
      const batch = { ...append(1n, 2n), sync: { coupleId: COUPLE, since: 9n } };
      await store.commit(batch);
      batch.soloAppend.deviceId.fill(0);
      batch.soloAppend.ops.length = 0;
      expect((await store.loadSolo(DEVICE_A))?.ops).toHaveLength(2);
      expect((await store.loadSync(COUPLE))?.since).toBe(9n);
      await expect(
        store.commit({ ...append(5n, 6n), sync: { coupleId: COUPLE, since: 50n } }),
      ).rejects.toThrow();
      expect((await store.loadSync(COUPLE))?.since).toBe(9n);
    });

    it('a failed soloAppend leaves the solo record as it was', async (ctx) => {
      const { store, failNextCommitAt } = await make();
      if (!failNextCommitAt) {
        ctx.skip();
        return;
      }
      await store.commit({ solo: soloOf(DEVICE_A, 2n) });
      const before = await store.loadSolo(DEVICE_A);
      failNextCommitAt(1);
      await expect(store.commit(append(2n, 3n))).rejects.toThrow('disk full');
      expect(await store.loadSolo(DEVICE_A)).toEqual(before);
      await store.commit(append(2n, 3n));
      expect((await store.loadSolo(DEVICE_A))?.localCounter).toBe(3n);
    });

    it('commit survives reopen', async (ctx) => {
      const { store, reopen } = await make();
      if (!reopen) {
        ctx.skip();
        return;
      }
      await store.commit({
        pairing: inviterIdle(5),
        sync: fullBatch(),
        solo: soloOf(DEVICE_A, 2n),
      });
      const before = await store.loadSync(COUPLE);
      const reopened = await reopen();
      expect(await reopened.load()).toEqual(inviterIdle(5));
      expect(before?.since).toBe(12n);
      expect(await reopened.loadSync(COUPLE)).toEqual(before);
      expect(await reopened.loadSolo(DEVICE_A)).toEqual(soloOf(DEVICE_A, 2n));
    });
  });
}
