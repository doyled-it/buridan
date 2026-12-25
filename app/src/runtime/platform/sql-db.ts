// The SqlDb port over expo-sqlite (app-runtime design 6.3). Core's SQL store holds the rules; this
// file only maps its port onto the library.
//
// - Every call goes through one queue, so nothing runs on the shared connection while a
//   transaction is open and transactions never overlap. The port promises that and
//   `withExclusiveTransactionAsync` alone does not (it opens a second connection).
// - `transaction` runs `withExclusiveTransactionAsync`; every statement of `fn` runs on the
//   transaction object that call passes in, never on the shared connection. expo-sqlite begins it
//   with a plain BEGIN, not BEGIN IMMEDIATE. That is safe here because the queue admits one
//   writer at a time and the app is the only process with the file; the first write takes the
//   write lock without contention. The on-device atomicity gate (plan task 16) covers the rest.
// - Blob parameters are bound as a standalone copy (a view into a larger buffer could otherwise
//   bind its whole backing store), and blobs come back as `Uint8Array` whichever form the
//   platform produced (Android hands out an ArrayBuffer for some paths).
// - Errors pass through unchanged. Core's store never puts a stored value in a message, and the
//   log gets an event name only.

import * as SQLite from 'expo-sqlite';
import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import { log } from './log';

const DB_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type Bindable = string | number | null | Uint8Array;

function bindable(params: SqlParam[] | undefined): Bindable[] {
  return (params ?? []).map((p) => (p instanceof Uint8Array ? new Uint8Array(p) : p));
}

function normalizeRow<T>(row: T): T {
  if (typeof row !== 'object' || row === null) return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    out[k] = v instanceof ArrayBuffer ? new Uint8Array(v) : v;
  }
  return out as T;
}

/** What a connection offers that the port needs (shared connection and transaction object alike). */
type Conn = Pick<SQLite.SQLiteDatabase, 'runAsync' | 'getAllAsync'>;

function txOn(conn: Conn): SqlTx {
  return {
    async run(sql, params) {
      await conn.runAsync(sql, bindable(params));
    },
    async all<T>(sql: string, params?: SqlParam[]) {
      const rows = await conn.getAllAsync<T>(sql, bindable(params));
      return rows.map(normalizeRow);
    },
  };
}

export async function expoSqlDb(name: string): Promise<SqlDb> {
  if (typeof name !== 'string' || !DB_NAME.test(name)) throw new TypeError('bad database name');
  let db: SQLite.SQLiteDatabase;
  try {
    db = await SQLite.openDatabaseAsync(name);
  } catch (error) {
    log('sql_open_failed');
    throw error;
  }

  let tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = tail.then(fn);
    tail = result.catch(() => undefined);
    return result;
  }

  const shared = txOn(db);

  return {
    run: (sql, params) => enqueue(() => shared.run(sql, params)),
    all: <T>(sql: string, params?: SqlParam[]) => enqueue(() => shared.all<T>(sql, params)),
    exec: (sql) => enqueue(() => db.execAsync(sql)),
    transaction: <T>(fn: (tx: SqlTx) => Promise<T>) =>
      enqueue(async () => {
        let result: T | undefined;
        try {
          await db.withExclusiveTransactionAsync(async (txn) => {
            result = await fn(txOn(txn));
          });
        } catch (error) {
          log('sql_transaction_failed');
          throw error;
        }
        return result as T;
      }),
  };
}

/**
 * The logical image of a database's main file, from a fresh connection that is always closed.
 * Only the runtime check's Scrub check reads it, on the scratch database. Once the log is empty the
 * image equals the file on disk.
 */
export async function expoDatabaseImage(name: string): Promise<Uint8Array> {
  if (typeof name !== 'string' || !DB_NAME.test(name)) throw new TypeError('bad database name');
  const db = await SQLite.openDatabaseAsync(name);
  try {
    return await db.serializeAsync();
  } finally {
    await db.closeAsync();
  }
}
