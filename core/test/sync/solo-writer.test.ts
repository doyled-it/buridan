import { describe, expect, it } from 'vitest';
import { OP } from '../../src/payloads';
import { MAX_PAYLOAD } from '../../src/sync/limits';
import { createSoloWriter } from '../../src/sync/solo-writer';
import type { OpDraft } from '../../src/writer';
import { FakeStore, ReferenceStore } from './fakes';

const DEVICE = new Uint8Array(16).fill(0xd1);
const COUPLE = new Uint8Array(16).fill(0xc1);

const draft = (n: number, over: Partial<OpDraft> = {}): OpDraft => ({
  type: OP.IDEA_CREATE,
  payload: { kind: 'eat', fields: { name: `idea ${n}` } },
  hlc: (1_800_000_000_000n + BigInt(n)) << 16n,
  ...over,
});

function writerOver(store: FakeStore) {
  return createSoloWriter({ store }, { deviceId: DEVICE });
}

describe('solo writer', () => {
  it('solo writes number counters 1..n and store them unsealed', async () => {
    const store = new FakeStore();
    const w = writerOver(store);
    const results = [];
    for (let i = 1; i <= 3; i++) results.push(await w.write(draft(i)));
    expect(results).toEqual([
      { ok: true, counter: 1n },
      { ok: true, counter: 2n },
      { ok: true, counter: 3n },
    ]);
    const rec = await store.loadSolo(DEVICE);
    expect(rec?.deviceId).toEqual(DEVICE);
    expect(rec?.localCounter).toBe(3n);
    expect(rec?.sealedInto).toBeUndefined();
    expect(rec?.ops.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
    // Unsealed: the payload JSON exactly as written, the hlc and type fixed at write time.
    expect(rec?.ops[1]).toEqual({
      counter: 2n,
      hlc: draft(2).hlc,
      opType: OP.IDEA_CREATE,
      payload: JSON.stringify(draft(2).payload),
    });
    expect(rec?.hlc).toBe(draft(3).hlc);
    // One commit per write and nothing under any couple.
    expect(store.commits).toBe(3);
    expect(await store.loadSync(COUPLE)).toBeNull();
  });

  it('the payload is fixed at write time', async () => {
    const store = new FakeStore();
    const d = draft(1);
    await writerOver(store).write(d);
    (d.payload.fields as { name: string }).name = 'changed after';
    expect((await store.loadSolo(DEVICE))?.ops[0]?.payload).toContain('idea 1');
  });

  it('the stored hlc is the draft hlc, and the record hlc never goes down', async () => {
    const store = new FakeStore();
    const w = writerOver(store);
    await w.write(draft(5));
    await w.write(draft(1));
    const rec = await store.loadSolo(DEVICE);
    expect(rec?.ops.map((o) => o.hlc)).toEqual([draft(5).hlc, draft(1).hlc]);
    expect(rec?.hlc).toBe(draft(5).hlc);
  });

  it('a solo write is restart safe', async () => {
    const store = new FakeStore();
    await writerOver(store).write(draft(1));
    await writerOver(store).write(draft(2));
    // A new writer over the same Store (a restart) continues at 3 and never reuses a counter.
    const again = writerOver(store);
    expect(await again.write(draft(3))).toEqual({ ok: true, counter: 3n });
    expect((await store.loadSolo(DEVICE))?.ops.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
  });

  it('concurrent writes get distinct consecutive counters', async () => {
    const store = new FakeStore();
    const w = writerOver(store);
    const all = await Promise.all([w.write(draft(1)), w.write(draft(2)), w.write(draft(3))]);
    expect(all.map((r) => (r.ok ? r.counter : null))).toEqual([1n, 2n, 3n]);
  });

  it('a solo write is refused after sealing', async () => {
    const store = new FakeStore();
    const w = writerOver(store);
    await w.write(draft(1));
    const rec = await store.loadSolo(DEVICE);
    if (!rec) throw new Error('no record');
    await store.commit({ solo: { ...rec, sealedInto: COUPLE.slice() } });
    expect(await w.write(draft(2))).toEqual({ ok: false, reason: 'closed' });
    expect(await writerOver(store).write(draft(3))).toEqual({ ok: false, reason: 'closed' });
    const after = await store.loadSolo(DEVICE);
    expect(after?.ops).toHaveLength(1);
    expect(after?.localCounter).toBe(1n);
  });

  it('refuses a draft that is not a data op, has no u64 hlc or is too big, and uses no counter', async () => {
    const store = new FakeStore();
    const w = writerOver(store);
    expect(await w.write(draft(1, { type: 0x0001 }))).toEqual({
      ok: false,
      reason: 'invalid_draft',
    });
    expect(await w.write(draft(1, { hlc: -1n }))).toEqual({ ok: false, reason: 'invalid_draft' });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(await w.write(draft(1, { payload: cyclic }))).toEqual({
      ok: false,
      reason: 'invalid_draft',
    });
    expect(
      await w.write(
        draft(1, { payload: { kind: 'eat', fields: { name: 'x'.repeat(MAX_PAYLOAD) } } }),
      ),
    ).toEqual({ ok: false, reason: 'payload_too_large' });
    expect(store.commits).toBe(0);
    expect(await w.write(draft(2))).toEqual({ ok: true, counter: 1n });
  });

  it('a rejected commit says not_started and the counter is reused', async () => {
    const store = new FakeStore();
    const w = writerOver(store);
    await w.write(draft(1));
    store.failNextCommit(new Error('disk full'));
    expect(await w.write(draft(2))).toEqual({ ok: false, reason: 'not_started' });
    expect(await w.write(draft(2))).toEqual({ ok: true, counter: 2n });
    expect((await store.loadSolo(DEVICE))?.ops.map((o) => o.counter)).toEqual([1n, 2n]);
  });

  it('a commit that landed but reported failure is found, not written twice', async () => {
    class LandsThenThrows extends FakeStore {
      armed = false;
      override async commit(batch: Parameters<FakeStore['commit']>[0]): Promise<void> {
        await super.commit(batch);
        if (this.armed) {
          this.armed = false;
          throw new Error('connection lost');
        }
      }
    }
    const store = new LandsThenThrows();
    const w = writerOver(store);
    store.armed = true;
    expect(await w.write(draft(1))).toEqual({ ok: true, counter: 1n });
    expect((await store.loadSolo(DEVICE))?.ops).toHaveLength(1);
  });

  it('says maybe_saved when the commit failed and the record cannot be read back', async () => {
    class Dark extends FakeStore {
      dark = false;
      loads = 0;
      override async commit(batch: Parameters<FakeStore['commit']>[0]): Promise<void> {
        await super.commit(batch);
        if (this.dark) throw new Error('lost');
      }
      override loadSolo(d: Uint8Array) {
        this.loads += 1;
        // The read before the write works; every read after the commit fails.
        if (this.dark && this.loads > 2) return Promise.reject(new Error('lost'));
        return super.loadSolo(d);
      }
    }
    const store = new Dark();
    const w = writerOver(store);
    await w.write(draft(1));
    store.dark = true;
    expect(await w.write(draft(2))).toEqual({ ok: false, reason: 'maybe_saved', counter: 2n });
  });

  it('works over a Store that keeps references (it copies what it keeps)', async () => {
    const store = new ReferenceStore();
    const w = createSoloWriter({ store }, { deviceId: DEVICE });
    await w.write(draft(1));
    await w.write(draft(2));
    expect((await store.loadSolo(DEVICE))?.ops.map((o) => o.counter)).toEqual([1n, 2n]);
  });

  it('checks its inputs', () => {
    const store = new FakeStore();
    expect(() => createSoloWriter({ store }, { deviceId: new Uint8Array(15) })).toThrow();
  });
});
