import { DraftWriter, HlcClock, createDeviceKeys } from '@buridan/core';
import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import { FakeVault } from '../../../core/test/sync/fake-vault';
import {
  readKillTestReport,
  runAtomicityTest,
  runColdStartTest,
  stageKillTest,
  testIdeaDraftArgs,
  timeSignatures,
} from '../../src/runtime/self-test';
import { NodeSqlDb } from './session-fixtures';

// The app package has no Node typings; the real modules come in through requireActual.
const fs = jest.requireActual<{
  mkdtempSync(prefix: string): string;
  rmSync(p: string, o: { recursive: true; force: true }): void;
}>('fs');
const os = jest.requireActual<{ tmpdir(): string }>('os');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');

const dirs: string[] = [];
const dbs: NodeSqlDb[] = [];

afterAll(() => {
  for (const db of dbs) {
    try {
      db.raw.close();
    } catch {
      // Already closed.
    }
  }
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function filePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buridan-selftest-'));
  dirs.push(dir);
  return path.join(dir, 'scratch.db');
}

function open(path = ':memory:'): NodeSqlDb {
  const db = new NodeSqlDb(path);
  dbs.push(db);
  return db;
}

/**
 * A database whose `transaction` does what a broken bridge would: no BEGIN, no ROLLBACK. Every
 * statement commits as it runs, so a throw in the middle leaves the earlier statements in place.
 */
class AutocommitDb implements SqlDb {
  constructor(readonly inner: NodeSqlDb) {}
  run(sql: string, params?: SqlParam[]): Promise<void> {
    return this.inner.run(sql, params);
  }
  all<T>(sql: string, params?: SqlParam[]): Promise<T[]> {
    return this.inner.all<T>(sql, params);
  }
  exec(sql: string): Promise<void> {
    return this.inner.exec(sql);
  }
  async transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
    return fn({
      run: (sql, params) => this.inner.run(sql, params),
      all: <R>(sql: string, params?: SqlParam[]) => this.inner.all<R>(sql, params),
    });
  }
}

const never = (): Promise<void> => new Promise<void>(() => undefined);

describe('runAtomicityTest', () => {
  it('reports whole on a database whose transaction rolls back', async () => {
    expect(await runAtomicityTest(open())).toBe('whole');
  });

  it('reports torn on one whose transaction does not roll back', async () => {
    expect(await runAtomicityTest(new AutocommitDb(open()))).toBe('torn');
  });

  it('can run twice on the same database', async () => {
    const db = open();
    expect(await runAtomicityTest(db)).toBe('whole');
    expect(await runAtomicityTest(db)).toBe('whole');
  });
});

describe('the kill test', () => {
  /** Stages the kill on `db`, resolves when the "process" was killed mid-transaction. */
  async function stageUntilKilled(db: SqlDb): Promise<void> {
    await new Promise<void>((killed, failed) => {
      stageKillTest(db, () => killed(), never).catch(failed);
    });
  }

  it('reports not_run before it was staged', async () => {
    expect(await readKillTestReport(open())).toBe('not_run');
  });

  it('a process killed after the third statement leaves the old set whole', async () => {
    const path = filePath();
    const first = open(path);
    await stageUntilKilled(first);
    // The next boot: a new connection to the same file while the first transaction never ended.
    const reopened = open(path);
    expect(await readKillTestReport(reopened)).toBe('whole');
  });

  it('reports torn when the statements before the kill had been committed', async () => {
    const path = filePath();
    const first = open(path);
    await stageUntilKilled(new AutocommitDb(first));
    expect(await readKillTestReport(open(path))).toBe('torn');
  });

  it('rolls back and rejects when the process was not killed after all', async () => {
    const db = open();
    await expect(
      stageKillTest(
        db,
        () => undefined,
        () => Promise.resolve(),
      ),
    ).rejects.toThrow('kill test was not interrupted');
    expect(await readKillTestReport(db)).toBe('whole');
  });
});

describe('runColdStartTest', () => {
  it('seeds the ideas, then times opening the store and building the model on a fresh connection', async () => {
    const path = filePath();
    const opened: NodeSqlDb[] = [];
    const clock = [100, 100, 100, 112.5];
    const result = await runColdStartTest({
      openDb: async () => {
        const db = open(path);
        opened.push(db);
        return db;
      },
      now: () => clock.shift() ?? 0,
      count: 300,
    });
    expect(result.ideas).toBe(300);
    expect(result.skipped).toBe(0);
    expect(result.coldStartMs).toBeCloseTo(12.5);
    // One connection to seed, a second for the timed part.
    expect(opened).toHaveLength(2);
  });

  it('seeding twice does not double the ideas', async () => {
    const path = filePath();
    const args = { openDb: async () => open(path), now: () => 0, count: 50 };
    await runColdStartTest(args);
    expect((await runColdStartTest(args)).ideas).toBe(50);
  });
});

describe('timeSignatures', () => {
  it('times n signatures and n bare seed reads, and never keeps a seed', async () => {
    const vault = new FakeVault();
    const keys = createDeviceKeys(vault, 'device');
    await keys.generateDevice({
      sign: new Uint8Array(32).fill(3),
      kem: new Uint8Array(32).fill(4),
    });
    let t = 0;
    const result = await timeSignatures({ keys, vault, now: () => (t += 5), count: 20 });
    expect(result.count).toBe(20);
    // Two timed loops, each read between two `now` calls five apart.
    expect(result.signMs).toBe(5);
    expect(result.readMs).toBe(5);
    expect(result.perSignatureMs).toBeCloseTo(0.25);
  });

  it('rejects when there are no keys, so the screen can say so', async () => {
    const vault = new FakeVault();
    const keys = createDeviceKeys(vault, 'device');
    await expect(timeSignatures({ keys, vault, now: () => 0, count: 3 })).rejects.toThrow();
  });
});

describe('the test idea fields', () => {
  it('are all accepted by the real DraftWriter, across 5000 ideas', () => {
    const writer = new DraftWriter(new HlcClock());
    const kinds = new Set<string>();
    for (let n = 1; n <= 5000; n += 1) {
      const { kind, fields } = testIdeaDraftArgs(n, n);
      kinds.add(kind);
      expect(() => writer.ideaCreate(1_800_000_000_000, kind, fields)).not.toThrow();
    }
    expect(kinds.size).toBe(4);
  });
});
