import { createState, listIdeas } from '@buridan/core';
import type { ModelState, OpDraft } from '@buridan/core';
import { CHUNK } from '../../src/pairing/add-all';
import {
  createAddAllStore,
  isQuotaFull,
  runAddAll,
  type AddAllResult,
  type AddAllStore,
} from '../../src/pairing/add-all-store';
import { adaptSession } from '../../src/ideas/session';
import type { IdeasSession, WriteOutcome } from '../../src/ideas/session';
import { adaptUs } from '../../src/pairing/us-session';
import { createFakeSession, modelWith, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { NodeSqlDb } from '../runtime/session-fixtures';

const DEVICE = SELF_DEVICE;
const T0 = 1_600_000_000_000;

/** An earlier copy of `names` (oldest first), all `eat` ideas. */
function earlierOf(names: readonly string[]): ModelState {
  return modelWith((w) => names.map((n, i) => w.ideaCreate(T0 + i, 'eat', { name: n })));
}

function names(n: number): string[] {
  return Array.from({ length: n }, (_v, i) => `Idea ${String(i + 1).padStart(3, '0')}`);
}

function sharedNames(fake: FakeSession): string[] {
  return listIdeas(fake.model()).map((i) => String(i.fields['name']));
}

interface Rig {
  fake: FakeSession;
  ideas: IdeasSession;
  db: NodeSqlDb;
  store: () => AddAllStore;
  run: (
    o?: Partial<{
      earlier: ModelState;
      skipDuplicates: boolean;
      store: AddAllStore;
      ideas: IdeasSession;
      quotaFull: () => boolean;
      signal: { cancelled: boolean };
      onProgress: (done: number, total: number) => void;
    }>,
  ) => Promise<AddAllResult>;
}

function rig(earlierNames: readonly string[], mode: 'solo' | 'paired' = 'solo'): Rig {
  const fake = createFakeSession({ mode, partnerName: mode === 'paired' ? 'Alex' : undefined });
  const ideas = adaptSession(fake);
  const db = new NodeSqlDb();
  const earlier = earlierOf(earlierNames);
  const store = (): AddAllStore => createAddAllStore(db, DEVICE);
  return {
    fake,
    ideas,
    db,
    store,
    run: (o = {}) =>
      runAddAll({
        skipDuplicates: o.skipDuplicates ?? false,
        ideas: o.ideas ?? ideas,
        earlier: o.earlier ?? earlier,
        store: o.store ?? store(),
        quotaFull: o.quotaFull ?? (() => false),
        onProgress: o.onProgress ?? (() => undefined),
        signal: o.signal ?? { cancelled: false },
      }),
  };
}

/** A session whose Nth write (1-based) runs `fn` instead of the real write. */
function interceptWrite(
  ideas: IdeasSession,
  fn: (n: number, draft: OpDraft, real: () => Promise<WriteOutcome>) => Promise<WriteOutcome>,
): { session: IdeasSession; calls: () => number } {
  let n = 0;
  const session: IdeasSession = {
    ...ideas,
    write(draft) {
      n += 1;
      return fn(n, draft, () => ideas.write(draft));
    },
  };
  return { session, calls: () => n };
}

const KILLED = new Error('process killed');

describe('add all store', () => {
  it('marks ids only after an ok write', async () => {
    const r = rig(names(3));
    const store = r.store();
    const seen: number[] = [];
    const { session } = interceptWrite(r.ideas, async (_n, _d, real) => {
      seen.push((await store.load()).size); // before the write lands: nothing newer is marked
      const out = await real();
      return out;
    });
    const result = await r.run({ ideas: session, store });
    expect(result).toMatchObject({ status: 'done', added: 3, skipped: 0 });
    expect(seen).toEqual([0, 1, 2]);
    expect((await store.load()).size).toBe(3);
  });

  it('a failed write is never marked', async () => {
    const r = rig(names(3));
    const store = r.store();
    const { session } = interceptWrite(r.ideas, async (n, _d, real) =>
      n === 2 ? { kind: 'invalid_draft' } : real(),
    );
    const result = await r.run({ ideas: session, store });
    expect(result).toMatchObject({ status: 'done', added: 2, skipped: 1 });
    expect((await store.load()).size).toBe(2);
    expect(sharedNames(r.fake)).toEqual(['Idea 001', 'Idea 003']);
  });

  it('a maybe_saved write is not marked and the next run does not add a duplicate once the idea appears', async () => {
    const r = rig(names(3));
    const store = r.store();
    r.fake.scriptWhere((d) => JSON.stringify(d.payload).includes('Idea 003'), {
      ok: false,
      reason: 'maybe_saved',
      counter: 3n,
    });
    const first = await r.run({ store });
    // The run did not retry it inside itself and it is not claimed as added.
    expect(first).toMatchObject({ status: 'done', added: 2, unconfirmed: 1 });
    expect((await store.load()).size).toBe(2);
    expect(r.fake.writes).toHaveLength(3);
    // The write had landed after all: a reload shows it. The next run reconciles and adds nothing.
    r.fake.loadSaved((w) => [w.ideaCreate(T0 + 99, 'eat', { name: 'Idea 003' })]);
    const second = await r.run({ store: r.store() });
    expect(second).toMatchObject({ status: 'done', added: 3, unconfirmed: 0 });
    expect(r.fake.writes).toHaveLength(3);
    expect(sharedNames(r.fake).filter((n) => n === 'Idea 003')).toHaveLength(1);
  });

  it('a maybe_saved write that never landed is written once by the next run', async () => {
    const r = rig(names(3));
    r.fake.scriptWhere((d) => JSON.stringify(d.payload).includes('Idea 002'), {
      ok: false,
      reason: 'maybe_saved',
      counter: 2n,
    });
    await r.run();
    expect(sharedNames(r.fake)).toEqual(['Idea 001', 'Idea 003']);
    const second = await r.run({ store: r.store() });
    expect(second).toMatchObject({ status: 'done', added: 3 });
    expect(sharedNames(r.fake).sort()).toEqual(['Idea 001', 'Idea 002', 'Idea 003']);
    const third = await r.run({ store: r.store() });
    expect(third).toMatchObject({ status: 'done', added: 3 });
    expect(sharedNames(r.fake)).toHaveLength(3);
  });

  it('writes oldest first, so the shared list keeps its newest first order', async () => {
    const r = rig(['First', 'Second', 'Third']);
    await r.run();
    expect(sharedNames(r.fake)).toEqual(['First', 'Second', 'Third']);
    expect(r.fake.writes).toHaveLength(3);
  });

  it('a kill after chunk 2 resumes at chunk 3', async () => {
    const total = CHUNK * 2 + 10;
    const r = rig(names(total));
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      if (n === CHUNK * 2 + 1) throw KILLED; // dies before the write lands
      return real();
    });
    await expect(r.run({ ideas: session })).rejects.toBe(KILLED);
    expect(sharedNames(r.fake)).toHaveLength(CHUNK * 2);

    // A new runner over the same database file: the plan and progress survived.
    const progress: [number, number][] = [];
    const second = await r.run({
      store: r.store(),
      onProgress: (d, t) => progress.push([d, t]),
    });
    expect(second).toMatchObject({ status: 'done', added: total, skipped: 0 });
    expect(r.fake.writes).toHaveLength(total); // the killed write never reached the session
    expect(sharedNames(r.fake)).toEqual(names(total));
    expect(progress.at(-1)).toEqual([total, total]);
  });

  it('a kill after the write landed but before it was saved does not duplicate on resume', async () => {
    const r = rig(names(5));
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      const out = await real();
      if (n === 3) throw KILLED; // the third copy landed, the run died before marking it
      return out;
    });
    await expect(r.run({ ideas: session })).rejects.toBe(KILLED);
    expect(sharedNames(r.fake)).toEqual(names(3));
    const second = await r.run({ store: r.store() });
    expect(second).toMatchObject({ status: 'done', added: 5 });
    expect(sharedNames(r.fake)).toEqual(names(5));
  });

  it('a store failure after a landed write stops the run and resume does not duplicate', async () => {
    const r = rig(names(4));
    const store = r.store();
    await store.load(); // create the tables
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      const out = await real();
      if (n === 2) r.db.failNextStatement(1); // the settle transaction after this write fails
      return out;
    });
    const first = await r.run({ ideas: session, store });
    expect(first).toEqual({ status: 'failed', reason: 'store_failed', added: 1 });
    expect(sharedNames(r.fake)).toEqual(names(2));
    const second = await r.run({ store: r.store() });
    expect(second).toMatchObject({ status: 'done', added: 4 });
    expect(sharedNames(r.fake)).toEqual(names(4));
  });

  it('a resume applies the first run duplicate choice to the plan, not to the copies it already made', async () => {
    // Two earlier ideas with the same kind and name. Keeping duplicates copies both; a crash and
    // resume must still copy both, not skip the second as a duplicate of the first copy.
    const r = rig(['Ramen', 'Ramen', 'Tacos']);
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      if (n === 2) throw KILLED;
      return real();
    });
    await expect(r.run({ ideas: session, skipDuplicates: false })).rejects.toBe(KILLED);
    const second = await r.run({ store: r.store(), skipDuplicates: true });
    expect(second).toMatchObject({ status: 'done', added: 3 });
    expect(sharedNames(r.fake).sort()).toEqual(['Ramen', 'Ramen', 'Tacos']);
  });

  it('duplicates of the shared list are skipped on the first run when asked, and stay skipped on resume', async () => {
    const r = rig(['Ramen', 'Tacos', 'Pho']);
    r.fake.loadSaved((w) => [w.ideaCreate(T0 + 50, 'eat', { name: 'Ramen' })]);
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      if (n === 2) throw KILLED;
      return real();
    });
    await expect(r.run({ ideas: session, skipDuplicates: true })).rejects.toBe(KILLED);
    const second = await r.run({ store: r.store(), skipDuplicates: false });
    expect(second).toMatchObject({ status: 'done', added: 2, skipped: 1 });
    expect(sharedNames(r.fake).sort()).toEqual(['Pho', 'Ramen', 'Tacos']);
  });

  it('cancel stops between chunks', async () => {
    const r = rig(names(CHUNK * 2));
    const signal = { cancelled: false };
    const result = await r.run({
      signal,
      onProgress: (done) => {
        if (done >= CHUNK) signal.cancelled = true;
      },
    });
    expect(result).toEqual({ status: 'cancelled', added: CHUNK });
    expect(r.fake.writes).toHaveLength(CHUNK);
    // And the resume carries on from there.
    const rest = await r.run({ store: r.store() });
    expect(rest).toMatchObject({ status: 'done', added: CHUNK * 2 });
    expect(sharedNames(r.fake)).toEqual(names(CHUNK * 2));
  });

  it('cancel stops between writes', async () => {
    const r = rig(names(10));
    const signal = { cancelled: false };
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      const out = await real();
      if (n === 4) signal.cancelled = true;
      return out;
    });
    const result = await r.run({ ideas: session, signal });
    expect(result).toEqual({ status: 'cancelled', added: 4 });
    expect(r.fake.writes).toHaveLength(4);
  });

  it('a signal already cancelled writes nothing', async () => {
    const r = rig(names(3));
    const result = await r.run({ signal: { cancelled: true } });
    expect(result).toEqual({ status: 'cancelled', added: 0 });
    expect(r.fake.writes).toHaveLength(0);
  });

  it('read_only stops with the added count and the rest stays for later', async () => {
    const r = rig(names(6));
    const { session } = interceptWrite(r.ideas, async (n, _d, real) =>
      n === 3 ? { kind: 'read_only' } : real(),
    );
    const result = await r.run({ ideas: session });
    expect(result).toEqual({ status: 'failed', reason: 'read_only', added: 2 });
    expect(r.fake.writes).toHaveLength(2);
    const resumed = await r.run({ store: r.store() });
    expect(resumed).toMatchObject({ status: 'done', added: 6 });
    expect(sharedNames(r.fake)).toEqual(names(6));
  });

  it('not_started stops at once', async () => {
    const r = rig(names(4));
    const { session } = interceptWrite(r.ideas, async (n, _d, real) =>
      n === 2 ? { kind: 'not_started' } : real(),
    );
    const result = await r.run({ ideas: session });
    expect(result).toEqual({ status: 'failed', reason: 'not_started', added: 1 });
    expect(r.fake.writes).toHaveLength(1);
  });

  it('a double tap runs once: the second call returns the same promise', async () => {
    const r = rig(names(5));
    const store = r.store();
    const a = r.run({ store });
    const b = r.run({ store });
    expect(b).toBe(a);
    await a;
    expect(r.fake.writes).toHaveLength(5);
    // Once it has finished a new call runs again (and finds nothing left to do).
    const c = r.run({ store });
    expect(c).not.toBe(a);
    expect(await c).toMatchObject({ status: 'done', added: 5 });
    expect(r.fake.writes).toHaveLength(5);
  });

  it('two store objects for the same file and device share one guard, so a double tap never duplicates', async () => {
    const r = rig(names(5));
    const a = r.run({ store: r.store() });
    const b = r.run({ store: r.store() });
    expect(b).toBe(a);
    await Promise.all([a, b]);
    expect(sharedNames(r.fake)).toEqual(names(5));
  });

  it('a quota pause is reported as paused_quota and resumes later', async () => {
    const r = rig(names(10));
    let full = false;
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      const out = await real();
      if (n === 4) full = true; // the notice arrives after the fourth put
      return out;
    });
    const result = await r.run({ ideas: session, quotaFull: () => full });
    expect(result).toEqual({ status: 'paused_quota', added: 4 });
    expect(r.fake.writes).toHaveLength(4);
    // Still full: a retry writes nothing.
    expect(await r.run({ store: r.store(), quotaFull: () => full })).toEqual({
      status: 'paused_quota',
      added: 4,
    });
    expect(r.fake.writes).toHaveLength(4);
    full = false;
    const done = await r.run({ store: r.store(), quotaFull: () => full });
    expect(done).toMatchObject({ status: 'done', added: 10 });
    expect(sharedNames(r.fake)).toEqual(names(10));
  });

  it('isQuotaFull reads the quota_full notice from the Us snapshot', () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    const us = adaptUs(fake);
    expect(isQuotaFull(us.snapshot())).toBe(false);
    fake.setNotices([{ code: 'gap' } as never]);
    expect(isQuotaFull(us.snapshot())).toBe(false);
    fake.setNotices([{ code: 'quota_full' } as never]);
    expect(isQuotaFull(us.snapshot())).toBe(true);
  });

  it('a partner editing the list meanwhile does not break the run or the resume', async () => {
    const r = rig(['Ramen', 'Tacos', 'Pho', 'Soup'], 'paired');
    const { session } = interceptWrite(r.ideas, async (n, _d, real) => {
      if (n === 2) {
        // The partner adds the same name as a later earlier idea, and deletes nothing of ours.
        r.fake.partnerWrites((w) => [w.ideaCreate(T0 + 77, 'eat', { name: 'Pho' })]);
      }
      if (n === 3) throw KILLED;
      return real();
    });
    await expect(r.run({ ideas: session })).rejects.toBe(KILLED);
    const second = await r.run({ store: r.store() });
    expect(second).toMatchObject({ status: 'done', added: 4 });
    const shared = sharedNames(r.fake);
    // The plan was fixed when the run began: Pho is copied, next to the partner's own.
    expect(shared.filter((n) => n === 'Pho')).toHaveLength(2);
    expect(shared.filter((n) => n === 'Ramen')).toHaveLength(1);
    expect(shared.filter((n) => n === 'Soup')).toHaveLength(1);
  });

  it('a finished run with nothing left to copy adds nothing and reports the same counts', async () => {
    const r = rig(names(3));
    await r.run();
    const again = await r.run({ store: r.store() });
    expect(again).toMatchObject({ status: 'done', added: 3, skipped: 0 });
    expect(r.fake.writes).toHaveLength(3);
  });

  it('an empty earlier copy is done at once', async () => {
    const r = rig([]);
    expect(await r.run({ earlier: createState() })).toMatchObject({
      status: 'done',
      added: 0,
      skipped: 0,
    });
    expect(r.fake.writes).toHaveLength(0);
  });

  it('clear wipes the set at Delete this copy', async () => {
    const r = rig(names(4));
    const store = r.store();
    await r.run({ store });
    expect((await store.load()).size).toBe(4);
    await store.clear();
    expect((await store.load()).size).toBe(0);
    expect(await r.store().load()).toEqual(new Set());
    // Nothing is left that could hide a copy: a fresh run plans everything again.
    const rows = r.db.raw.prepare('SELECT COUNT(*) AS n FROM add_all_item').all();
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('is kept per device id', async () => {
    const r = rig(names(3));
    await r.run();
    const other = createAddAllStore(r.db, 'someone-else');
    expect((await other.load()).size).toBe(0);
    await other.clear();
    expect((await r.store().load()).size).toBe(3);
  });

  it('holds earlier ids and nothing of the ideas themselves', async () => {
    const r = rig(['Secret dinner plan', 'Surprise party']);
    await r.run();
    const text = JSON.stringify([
      ...r.db.raw.prepare('SELECT * FROM add_all_item').all(),
      ...r.db.raw.prepare('SELECT * FROM add_all_run').all(),
    ]);
    expect(text).not.toMatch(/Secret|Surprise|dinner|party/i);
  });

  it('mark and load round trip as a set, and mark is idempotent', async () => {
    const r = rig([]);
    const store = r.store();
    await store.mark(['x:1', 'x:2']);
    await store.mark(['x:2', 'x:3']);
    expect(await store.load()).toEqual(new Set(['x:1', 'x:2', 'x:3']));
  });

  it('reports progress per chunk with the plan total', async () => {
    const total = CHUNK + 3;
    const r = rig(names(total));
    const calls: [number, number][] = [];
    await r.run({ onProgress: (d, t) => calls.push([d, t]) });
    expect(calls).toContainEqual([CHUNK, total]);
    expect(calls.at(-1)).toEqual([total, total]);
    expect(calls.every(([d, t]) => d <= t)).toBe(true);
  });

  it('a throwing progress callback does not stop the run', async () => {
    const r = rig(names(3));
    const result = await r.run({
      onProgress: () => {
        throw new Error('ui went away');
      },
    });
    expect(result).toMatchObject({ status: 'done', added: 3 });
  });
});
