// The alarm sheet's memory (pairing-screens plan, Task 26; Appendix 9): one row per (device id, code)
// the sheet has already opened for, kept in the UI-only database so a relaunch does not open it again.
// It holds a public device id and a closed code, nothing else.

import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import {
  createMemoryAlarmSeenStore,
  createResilientAlarmSeenStore,
  createSqliteAlarmSeenStore,
} from '../../src/pairing/alarm-seen';
import type { AlarmSeenStore } from '../../src/pairing/alarm-seen';

const DEVICE = 'b2'.repeat(16);
const OTHER = 'c3'.repeat(16);

/** A fake of just the statements the store issues; its rows outlive a store made over it. */
function createFakeDb(opts: { failExec?: boolean; failWrite?: boolean } = {}): {
  db: SqlDb;
  rows: Set<string>;
  log: string[];
} {
  const rows = new Set<string>();
  const log: string[] = [];
  const tx: SqlTx = {
    async run(sql: string, params: SqlParam[] = []): Promise<void> {
      log.push(sql);
      if (opts.failWrite) throw new Error('disk full');
      if (/^\s*INSERT\b.*alarm_seen/i.test(sql))
        rows.add(`${String(params[0])}|${String(params[1])}`);
    },
    async all<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      log.push(sql);
      return (rows.has(`${String(params[0])}|${String(params[1])}`) ? [{ one: 1 }] : []) as T[];
    },
  };
  const db: SqlDb = {
    run: tx.run,
    all: tx.all,
    async exec(sql: string): Promise<void> {
      log.push(sql);
      if (opts.failExec) throw new Error('cannot create table');
    },
    transaction: (fn) => fn(tx),
  };
  return { db, rows, log };
}

describe('memory alarm seen store', () => {
  it('records a pair and tells pairs apart by device and by code', async () => {
    const store = createMemoryAlarmSeenStore();
    expect(await store.has(DEVICE, 'equivocation')).toBe(false);
    await store.mark(DEVICE, 'equivocation');
    expect(await store.has(DEVICE, 'equivocation')).toBe(true);
    expect(await store.has(OTHER, 'equivocation')).toBe(false);
    expect(await store.has(DEVICE, 'second_party_alarm')).toBe(false);
  });
});

describe('sqlite alarm seen store', () => {
  it('survives a relaunch: a second store over the same file still knows the pair', async () => {
    const { db } = createFakeDb();
    await createSqliteAlarmSeenStore(db).mark(DEVICE, 'equivocation');
    const relaunched = createSqliteAlarmSeenStore(db);
    expect(await relaunched.has(DEVICE, 'equivocation')).toBe(true);
    expect(await relaunched.has(OTHER, 'equivocation')).toBe(false);
  });

  it('creates its table once per store and stores only the device id and the code', async () => {
    const { db, log, rows } = createFakeDb();
    const store = createSqliteAlarmSeenStore(db);
    await store.mark(DEVICE, 'equivocation');
    await store.has(DEVICE, 'equivocation');
    expect(log.filter((s) => /CREATE TABLE IF NOT EXISTS alarm_seen/i.test(s))).toHaveLength(1);
    expect([...rows]).toEqual([`${DEVICE}|equivocation`]);
  });

  it('marking twice is not an error', async () => {
    const { db } = createFakeDb();
    const store = createSqliteAlarmSeenStore(db);
    await store.mark(DEVICE, 'equivocation');
    await expect(store.mark(DEVICE, 'equivocation')).resolves.toBeUndefined();
  });
});

describe('resilient alarm seen store', () => {
  it('uses the file when it opens', async () => {
    const { db, rows } = createFakeDb();
    const store: AlarmSeenStore = createResilientAlarmSeenStore(async () =>
      createSqliteAlarmSeenStore(db),
    );
    await store.mark(DEVICE, 'equivocation');
    expect(rows.size).toBe(1);
    expect(await store.has(DEVICE, 'equivocation')).toBe(true);
  });

  it('falls back to memory for the run when the file cannot be opened', async () => {
    const store = createResilientAlarmSeenStore(() => Promise.reject(new Error('no file')));
    expect(await store.has(DEVICE, 'equivocation')).toBe(false);
    await store.mark(DEVICE, 'equivocation');
    expect(await store.has(DEVICE, 'equivocation')).toBe(true);
  });

  it('keeps the mark in memory when the write fails, and never rejects', async () => {
    const { db } = createFakeDb({ failWrite: true });
    const store = createResilientAlarmSeenStore(async () => createSqliteAlarmSeenStore(db));
    await expect(store.mark(DEVICE, 'equivocation')).resolves.toBeUndefined();
    expect(await store.has(DEVICE, 'equivocation')).toBe(true);
  });

  it('a read that fails answers "not seen" for a pair never marked, without rejecting', async () => {
    const { db } = createFakeDb({ failExec: true });
    const store = createResilientAlarmSeenStore(async () => createSqliteAlarmSeenStore(db));
    expect(await store.has(DEVICE, 'equivocation')).toBe(false);
  });
});
