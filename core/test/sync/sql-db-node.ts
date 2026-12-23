// A `SqlDb` over `node:sqlite`, for tests only (core/src has no Node code). It follows the port:
// transactions are `BEGIN IMMEDIATE` ... `COMMIT` or `ROLLBACK`, and everything runs one at a
// time. It also injects a failure into a chosen statement of the next transaction and records
// what ran, so the Store tests can cut a commit off at any point.

import { DatabaseSync } from 'node:sqlite';
import type { SqlDb, SqlParam, SqlTx } from '../../src/sync/sql-store';

export class NodeSqlDb implements SqlDb {
  readonly raw: DatabaseSync;
  /** Every `run`, `exec` and `transaction` call, in order. Reads (`all` outside one) are not listed. */
  readonly writeLog: string[] = [];
  /** How many statements the last transaction ran (injected failures included). */
  lastTransactionStatements = 0;
  /**
   * Every call that would cross the native bridge on a phone: each `run`, `all` and `exec`, in or
   * out of a transaction, plus the BEGIN and COMMIT (or ROLLBACK) of each transaction.
   */
  totalStatements = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private failAt: number | null = null;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
  }

  /**
   * The next transaction throws an Error whose message contains "disk full" right after its
   * `statement`-th statement (1-based) ran, so the rollback has that statement to undo. One shot.
   */
  failNextStatement(statement: number): void {
    this.failAt = statement;
  }

  close(): void {
    this.raw.close();
  }

  private enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private runRaw(sql: string, params: SqlParam[] | undefined): void {
    this.raw.prepare(sql).run(...(params ?? []));
  }

  private allRaw<T>(sql: string, params: SqlParam[] | undefined): T[] {
    return this.raw.prepare(sql).all(...(params ?? [])) as T[];
  }

  run(sql: string, params?: SqlParam[]): Promise<void> {
    return this.enqueue(() => {
      this.totalStatements += 1;
      this.writeLog.push(sql);
      this.runRaw(sql, params);
    });
  }

  all<T>(sql: string, params?: SqlParam[]): Promise<T[]> {
    return this.enqueue(() => {
      this.totalStatements += 1;
      return this.allRaw<T>(sql, params);
    });
  }

  exec(sql: string): Promise<void> {
    return this.enqueue(() => {
      this.totalStatements += 1;
      this.writeLog.push(sql);
      this.raw.exec(sql);
    });
  }

  transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.writeLog.push('transaction');
      this.totalStatements += 2;
      this.lastTransactionStatements = 0;
      const afterStatement = (): void => {
        this.lastTransactionStatements += 1;
        if (this.failAt === this.lastTransactionStatements) {
          this.failAt = null;
          throw new Error(`disk full (injected after statement ${this.lastTransactionStatements})`);
        }
      };
      const tx: SqlTx = {
        run: async (sql, params) => {
          this.totalStatements += 1;
          this.runRaw(sql, params);
          afterStatement();
        },
        all: async <R>(sql: string, params?: SqlParam[]) => {
          this.totalStatements += 1;
          const rows = this.allRaw<R>(sql, params);
          afterStatement();
          return rows;
        },
      };
      this.raw.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(tx);
        this.raw.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.raw.exec('ROLLBACK');
        } catch {
          // The original error is the one to report.
        }
        throw error;
      } finally {
        this.failAt = null;
      }
    });
  }
}
