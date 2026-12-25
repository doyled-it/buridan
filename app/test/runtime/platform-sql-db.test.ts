import { createSqlStore } from '@buridan/core';
import * as SQLite from 'expo-sqlite';
import { expoDatabaseImage, expoSqlDb } from '../../src/runtime/platform/sql-db';

// A fake expo-sqlite. The shared connection and each transaction connection log what ran on them,
// so the tests can see that a commit's statements all ran on the transaction object.
type Entry = { conn: string; op: string; sql: string; params?: unknown };
const mockLog: Entry[] = [];
const mockRows: Record<string, unknown[]> = {};
let mockInTransaction = false;
let mockTransactionCount = 0;
let mockOverlap = false;
let mockGate: Promise<void> | null = null;
const mockSerialize = jest.fn(async () => new Uint8Array([1, 2, 3]));
const mockClose = jest.fn(async () => undefined);

function mockMakeConn(name: string) {
  const record = (op: string, sql: string, params?: unknown): void => {
    mockLog.push({ conn: name, op, sql, ...(params === undefined ? {} : { params }) });
    // The shared connection must stay idle while a transaction connection is open.
    if (name === 'shared' && mockInTransaction) mockOverlap = true;
  };
  return {
    execAsync: jest.fn(async (sql: string) => {
      record('exec', sql);
    }),
    runAsync: jest.fn(async (sql: string, params?: unknown) => {
      record('run', sql, params);
      if (sql.includes('FAIL')) throw new Error('disk full');
      return { changes: 1, lastInsertRowId: 1 };
    }),
    getAllAsync: jest.fn(async (sql: string, params?: unknown) => {
      record('all', sql, params);
      return (mockRows[sql] ?? []) as unknown[];
    }),
  };
}

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async () => {
    const shared = mockMakeConn('shared');
    return {
      ...shared,
      serializeAsync: mockSerialize,
      closeAsync: mockClose,
      withExclusiveTransactionAsync: jest.fn(async (task: (txn: unknown) => Promise<void>) => {
        mockTransactionCount += 1;
        const txn = mockMakeConn(`txn${mockTransactionCount}`);
        mockInTransaction = true;
        try {
          await txn.execAsync('BEGIN');
          if (mockGate) await mockGate;
          try {
            await task(txn);
            await txn.execAsync('COMMIT');
          } catch (e) {
            await txn.execAsync('ROLLBACK');
            throw e;
          }
        } finally {
          mockInTransaction = false;
        }
      }),
    };
  }),
}));

beforeEach(() => {
  mockLog.length = 0;
  for (const k of Object.keys(mockRows)) delete mockRows[k];
  mockInTransaction = false;
  mockTransactionCount = 0;
  mockOverlap = false;
  mockGate = null;
  (SQLite.openDatabaseAsync as jest.Mock).mockClear();
});

describe('expoSqlDb', () => {
  it('opens the named database', async () => {
    await expoSqlDb('buridan.db');
    expect(SQLite.openDatabaseAsync).toHaveBeenCalledWith('buridan.db');
  });

  it('refuses a name with a path in it', async () => {
    await expect(expoSqlDb('../x.db')).rejects.toBeInstanceOf(Error);
    await expect(expoSqlDb('')).rejects.toBeInstanceOf(Error);
    expect(SQLite.openDatabaseAsync).not.toHaveBeenCalled();
  });

  it('runs exec, run and all on the shared connection, params as an array', async () => {
    mockRows['SELECT 1'] = [{ a: 1 }];
    const db = await expoSqlDb('t.db');
    await db.exec('CREATE TABLE t (a)');
    await db.run('INSERT INTO t VALUES (?)', ['x']);
    await expect(db.all('SELECT 1')).resolves.toEqual([{ a: 1 }]);
    expect(mockLog).toEqual([
      { conn: 'shared', op: 'exec', sql: 'CREATE TABLE t (a)' },
      { conn: 'shared', op: 'run', sql: 'INSERT INTO t VALUES (?)', params: ['x'] },
      { conn: 'shared', op: 'all', sql: 'SELECT 1', params: [] },
    ]);
  });

  it('runs every statement of a transaction on the transaction object', async () => {
    mockRows['SELECT v'] = [{ v: '1' }];
    const db = await expoSqlDb('t.db');
    const out = await db.transaction(async (tx) => {
      await tx.run('INSERT a', [1]);
      await tx.run('INSERT b', [2]);
      return tx.all('SELECT v');
    });
    expect(out).toEqual([{ v: '1' }]);
    const inside = mockLog.filter((e) => e.conn === 'txn1').map((e) => e.sql);
    expect(inside).toEqual(['BEGIN', 'INSERT a', 'INSERT b', 'SELECT v', 'COMMIT']);
    expect(mockLog.filter((e) => e.conn === 'shared')).toEqual([]);
  });

  it('rolls back and rethrows the original error', async () => {
    const db = await expoSqlDb('t.db');
    await expect(
      db.transaction(async (tx) => {
        await tx.run('INSERT a');
        await tx.run('INSERT FAIL');
        await tx.run('INSERT never');
      }),
    ).rejects.toThrow('disk full');
    const sqls = mockLog.filter((e) => e.conn === 'txn1').map((e) => e.sql);
    expect(sqls).toEqual(['BEGIN', 'INSERT a', 'INSERT FAIL', 'ROLLBACK']);
  });

  it('keeps the shared connection idle while a transaction is open and serializes transactions', async () => {
    const db = await expoSqlDb('t.db');
    let release: () => void = () => undefined;
    mockGate = new Promise<void>((r) => {
      release = r;
    });
    const order: string[] = [];
    const first = db.transaction(async (tx) => {
      order.push('first start');
      await tx.run('INSERT first');
      order.push('first end');
    });
    // Queued behind the open transaction, in call order.
    const read = db.all('SELECT queued').then(() => order.push('read'));
    const second = db.transaction(async (tx) => {
      order.push('second start');
      await tx.run('INSERT second');
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(mockTransactionCount).toBe(1);
    release();
    mockGate = null;
    await Promise.all([first, read, second]);
    expect(order).toEqual(['first start', 'first end', 'read', 'second start']);
    expect(mockOverlap).toBe(false);
  });

  it('keeps working after a transaction fails', async () => {
    const db = await expoSqlDb('t.db');
    await expect(
      db.transaction(async (tx) => {
        await tx.run('INSERT FAIL');
      }),
    ).rejects.toThrow('disk full');
    await expect(
      db.transaction(async (tx) => {
        await tx.run('INSERT ok');
      }),
    ).resolves.toBeUndefined();
  });

  it('binds a standalone copy of a blob parameter', async () => {
    const db = await expoSqlDb('t.db');
    const backing = new Uint8Array([9, 1, 2, 3, 9]);
    const view = backing.subarray(1, 4);
    await db.run('INSERT blob', [view]);
    const bound = (mockLog[0]?.params as unknown[])[0] as Uint8Array;
    expect(bound).toEqual(new Uint8Array([1, 2, 3]));
    expect(bound.buffer.byteLength).toBe(3);
    // Zero-filling the caller's copy afterwards does not reach what was bound.
    view.fill(0);
    expect(bound).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('hands blobs back as Uint8Array whatever the platform returned', async () => {
    mockRows['SELECT blob'] = [{ b: new Uint8Array([4, 5]).buffer }, { b: new Uint8Array([6]) }];
    const db = await expoSqlDb('t.db');
    const rows = await db.all<{ b: unknown }>('SELECT blob');
    expect(rows[0]?.b).toBeInstanceOf(Uint8Array);
    expect(rows[0]?.b).toEqual(new Uint8Array([4, 5]));
    expect(rows[1]?.b).toEqual(new Uint8Array([6]));
  });
});

describe('wipe through the expo adapter', () => {
  it('scrubs inside the transaction connection, then rewrites the file and truncates the log on the shared one', async () => {
    const db = await expoSqlDb('t.db');
    const sql = await createSqlStore(db);
    mockLog.length = 0;
    mockTransactionCount = 0;

    await sql.wipe();

    const inside = mockLog.filter((e) => e.conn === 'txn1').map((e) => e.sql);
    // The pragma runs on the connection that deletes: expo-sqlite's transaction connection is a new
    // one, so a pragma set on the shared connection would not apply to it.
    expect(inside[0]).toBe('BEGIN');
    expect(inside[1]).toBe('PRAGMA secure_delete = ON');
    expect(inside.at(-1)).toBe('COMMIT');
    expect(inside.filter((q) => q.startsWith('DELETE FROM')).length).toBeGreaterThan(5);

    // After the commit, on the shared connection and outside any transaction.
    const after = mockLog.filter((e) => e.conn === 'shared').map((e) => e.sql);
    expect(after).toEqual(['VACUUM', 'PRAGMA wal_checkpoint(TRUNCATE)']);
    expect(mockLog.findIndex((e) => e.sql === 'VACUUM')).toBeGreaterThan(
      mockLog.findIndex((e) => e.sql === 'COMMIT'),
    );
    expect(mockOverlap).toBe(false);
  });
});

describe('expoDatabaseImage', () => {
  beforeEach(() => {
    mockSerialize.mockClear();
    mockClose.mockClear();
  });

  it('opens a fresh connection, serializes it and closes it', async () => {
    await expect(expoDatabaseImage('t.db')).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(SQLite.openDatabaseAsync).toHaveBeenCalledWith('t.db');
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('closes the connection even when serializing throws', async () => {
    mockSerialize.mockRejectedValueOnce(new Error('boom'));
    await expect(expoDatabaseImage('t.db')).rejects.toThrow('boom');
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('refuses a bad name before opening anything', async () => {
    await expect(expoDatabaseImage('../x.db')).rejects.toBeInstanceOf(Error);
    expect(SQLite.openDatabaseAsync).not.toHaveBeenCalled();
  });
});
