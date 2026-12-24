import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import { createMemoryPromptStore, createSqlitePromptStore } from '../../src/ideas/prompt-store';

describe('memory prompt store', () => {
  it('starts unshown, remembers the mark and is per device id', async () => {
    const store = createMemoryPromptStore();
    expect(await store.wasShown('a')).toBe(false);
    await store.markShown('a');
    await store.markShown('a');
    expect(await store.wasShown('a')).toBe(true);
    expect(await store.wasShown('b')).toBe(false);
  });
});

function createFakeDb(): { db: SqlDb; log: string[]; rows: Set<string> } {
  const log: string[] = [];
  const rows = new Set<string>();
  let created = false;
  const tx: SqlTx = {
    async run(sql: string, params: SqlParam[] = []): Promise<void> {
      log.push(sql);
      if (/^\s*CREATE TABLE IF NOT EXISTS starter_prompt/i.test(sql)) created = true;
      else if (/^\s*INSERT\b.*starter_prompt/i.test(sql)) {
        if (!created) throw new Error('no such table');
        rows.add(String(params[0]));
      } else throw new Error(`unexpected statement ${sql}`);
    },
    async all<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      log.push(sql);
      if (!created) throw new Error('no such table');
      if (!/^\s*SELECT device_id FROM starter_prompt WHERE device_id/i.test(sql)) {
        throw new Error(`unexpected query ${sql}`);
      }
      return (rows.has(String(params[0])) ? [{ device_id: String(params[0]) }] : []) as T[];
    },
  };
  const db: SqlDb = {
    run: tx.run,
    all: tx.all,
    async exec(sql: string): Promise<void> {
      await tx.run(sql);
    },
    transaction: (fn) => fn(tx),
  };
  return { db, log, rows };
}

describe('sqlite prompt store', () => {
  it('creates its table once, reads the mark and writes only a device id', async () => {
    const { db, log, rows } = createFakeDb();
    const store = createSqlitePromptStore(db);
    expect(await store.wasShown('dev')).toBe(false);
    await store.markShown('dev');
    expect(await store.wasShown('dev')).toBe(true);
    expect(await store.wasShown('other')).toBe(false);
    expect([...rows]).toEqual(['dev']);
    expect(log.filter((l) => /^\s*CREATE TABLE/i.test(l))).toHaveLength(1);
  });

  it('retries creating the table after a failure', async () => {
    const { db } = createFakeDb();
    let fail = true;
    const exec = db.exec.bind(db);
    db.exec = async (sql: string) => {
      if (fail) throw new Error('locked');
      return exec(sql);
    };
    const store = createSqlitePromptStore(db);
    await expect(store.wasShown('dev')).rejects.toThrow('locked');
    fail = false;
    expect(await store.wasShown('dev')).toBe(false);
  });
});
