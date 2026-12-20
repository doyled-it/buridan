import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import { createMemorySkippedStore, createSqliteSkippedStore } from '../../src/ideas/skipped-store';

describe('memory skipped store', () => {
  it('save then load round trips and is per device id', async () => {
    const store = createMemorySkippedStore();
    expect(await store.load('a')).toEqual([]);
    await store.save('a', ['ramen', 'bowling', 'ramen']);
    expect([...(await store.load('a'))].sort()).toEqual(['bowling', 'ramen']);
    expect(await store.load('b')).toEqual([]);
    await store.save('a', ['curry-takeout']);
    expect(await store.load('a')).toEqual(['curry-takeout']);
  });

  it('does not share state with the array it was given or returned', async () => {
    const store = createMemorySkippedStore();
    const keys = ['ramen'];
    await store.save('a', keys);
    keys.push('bowling');
    const loaded = await store.load('a');
    loaded.push('x');
    expect(await store.load('a')).toEqual(['ramen']);
  });
});

/** A fake of just the statements the store issues. */
function createFakeDb(): { db: SqlDb; log: string[]; rows: Map<string, Set<string>> } {
  const log: string[] = [];
  const rows = new Map<string, Set<string>>();
  let created = false;
  const tx: SqlTx = {
    async run(sql: string, params: SqlParam[] = []): Promise<void> {
      log.push(sql);
      if (/^\s*CREATE TABLE IF NOT EXISTS starter_skipped/i.test(sql)) {
        created = true;
      } else if (/^\s*DELETE FROM starter_skipped/i.test(sql)) {
        if (!created) throw new Error('no such table');
        rows.delete(String(params[0]));
      } else if (/^\s*INSERT\b.*starter_skipped/i.test(sql)) {
        if (!created) throw new Error('no such table');
        const device = String(params[0]);
        const set = rows.get(device) ?? new Set<string>();
        set.add(String(params[1]));
        rows.set(device, set);
      } else {
        throw new Error(`unexpected statement ${sql}`);
      }
    },
    async all<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      log.push(sql);
      if (!created) throw new Error('no such table');
      if (!/^\s*SELECT key FROM starter_skipped WHERE device_id/i.test(sql)) {
        throw new Error(`unexpected query ${sql}`);
      }
      return [...(rows.get(String(params[0])) ?? [])].map((key) => ({ key })) as T[];
    },
  };
  const db: SqlDb = {
    run: tx.run,
    all: tx.all,
    async exec(sql: string): Promise<void> {
      log.push(sql);
      if (/CREATE TABLE IF NOT EXISTS starter_skipped/i.test(sql)) created = true;
    },
    async transaction<T>(fn: (t: SqlTx) => Promise<T>): Promise<T> {
      log.push('BEGIN');
      const snapshot = new Map([...rows].map(([k, v]) => [k, new Set(v)]));
      try {
        const out = await fn(tx);
        log.push('COMMIT');
        return out;
      } catch (e) {
        rows.clear();
        for (const [k, v] of snapshot) rows.set(k, v);
        log.push('ROLLBACK');
        throw e;
      }
    },
  };
  return { db, log, rows };
}

describe('sqlite skipped store', () => {
  it('creates its table once, saves a set and loads it, and a second device id sees none', async () => {
    const { db, log } = createFakeDb();
    const store = createSqliteSkippedStore(db);
    expect(log).toEqual([]); // lazy: nothing runs until the first call

    await Promise.all([store.load('a'), store.load('a')]);
    await store.save('a', ['ramen', 'bowling', 'ramen']);
    expect([...(await store.load('a'))].sort()).toEqual(['bowling', 'ramen']);
    expect(await store.load('b')).toEqual([]);

    const creates = log.filter((s) => /CREATE TABLE IF NOT EXISTS starter_skipped/i.test(s));
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatch(/PRIMARY KEY \(device_id, key\)/i);
    // The save was one transaction with a delete and two inserts (the duplicate is dropped).
    const begin = log.indexOf('BEGIN');
    const commit = log.indexOf('COMMIT');
    const inside = log.slice(begin + 1, commit);
    expect(inside.filter((s) => /^\s*DELETE/i.test(s))).toHaveLength(1);
    expect(inside.filter((s) => /^\s*INSERT/i.test(s))).toHaveLength(2);
  });

  it('a save replaces the whole set for that device only', async () => {
    const { db } = createFakeDb();
    const store = createSqliteSkippedStore(db);
    await store.save('a', ['ramen', 'bowling']);
    await store.save('b', ['ramen']);
    await store.save('a', ['curry-takeout']);
    expect(await store.load('a')).toEqual(['curry-takeout']);
    expect(await store.load('b')).toEqual(['ramen']);
    await store.save('a', []);
    expect(await store.load('a')).toEqual([]);
  });

  it('retries creating the table after a failure', async () => {
    const { db } = createFakeDb();
    const real = db.exec.bind(db);
    let fail = true;
    db.exec = async (sql: string): Promise<void> => {
      if (fail) {
        fail = false;
        throw new Error('disk busy');
      }
      return real(sql);
    };
    const store = createSqliteSkippedStore(db);
    await expect(store.load('a')).rejects.toThrow('disk busy');
    expect(await store.load('a')).toEqual([]);
  });
});
