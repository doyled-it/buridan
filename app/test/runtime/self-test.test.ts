import { DraftWriter, HlcClock, createDeviceKeys } from '@buridan/core';
import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import { FakeVault } from '../../../core/test/sync/fake-vault';
import {
  containsBytes,
  readKillTestReport,
  runAtomicityTest,
  runColdStartTest,
  runScrubCheck,
  stageKillTest,
  testIdeaDraftArgs,
  timeSignatures,
} from '../../src/runtime/self-test';
import { NodeSqlDb } from './session-fixtures';

// The app package has no Node typings; the real modules come in through requireActual.
const fs = jest.requireActual<{
  mkdtempSync(prefix: string): string;
  existsSync(p: string): boolean;
  readFileSync(p: string): Uint8Array;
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

describe('containsBytes', () => {
  const hay = Uint8Array.from([1, 2, 3, 4, 5, 6]);
  it('finds a needle at the start, the middle and the end', () => {
    expect(containsBytes(hay, Uint8Array.from([1, 2]))).toBe(true);
    expect(containsBytes(hay, Uint8Array.from([3, 4]))).toBe(true);
    expect(containsBytes(hay, Uint8Array.from([5, 6]))).toBe(true);
  });
  it('does not find a missing needle, a partial overlap or a needle longer than the haystack', () => {
    expect(containsBytes(hay, Uint8Array.from([2, 4]))).toBe(false);
    expect(containsBytes(hay, Uint8Array.from([6, 7]))).toBe(false);
    expect(containsBytes(hay, Uint8Array.from([1, 2, 3, 4, 5, 6, 7]))).toBe(false);
  });
  it('treats an empty needle as not found', () => {
    expect(containsBytes(hay, new Uint8Array(0))).toBe(false);
  });
});

describe('runScrubCheck', () => {
  /** Distinct bytes on every call, so each marker, name and couple id differs. */
  function counterRandom(): (n: number) => Uint8Array {
    let c = 1;
    return (n) => Uint8Array.from({ length: n }, () => (c++ * 7919 + 13) & 0xff);
  }

  /** The main file followed by its log: what is on disk, which the check searches. */
  function imageOf(file: string): () => Promise<Uint8Array> {
    return async () => {
      const parts = [file, `${file}-wal`]
        .filter((f) => fs.existsSync(f))
        .map((f) => new Uint8Array(fs.readFileSync(f)));
      const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
      let at = 0;
      for (const a of parts) {
        out.set(a, at);
        at += a.length;
      }
      return out;
    };
  }

  /** A database whose VACUUM does nothing and whose truncating checkpoint claims success. */
  class NoScrubDb implements SqlDb {
    constructor(readonly inner: NodeSqlDb) {}
    run(sql: string, params?: SqlParam[]): Promise<void> {
      return this.inner.run(sql, params);
    }
    all<T>(sql: string, params?: SqlParam[]): Promise<T[]> {
      if (sql.includes('wal_checkpoint(TRUNCATE)')) {
        return Promise.resolve([{ busy: 0, log: 0, checkpointed: 0 }] as unknown as T[]);
      }
      return this.inner.all<T>(sql, params);
    }
    exec(sql: string): Promise<void> {
      return sql === 'VACUUM' ? Promise.resolve() : this.inner.exec(sql);
    }
    transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
      return this.inner.transaction(fn);
    }
  }

  /** A database that names the checkpoint and free page columns differently, as a platform may. */
  class RenamedColumnsDb implements SqlDb {
    constructor(readonly inner: NodeSqlDb) {}
    run(sql: string, params?: SqlParam[]): Promise<void> {
      return this.inner.run(sql, params);
    }
    async all<T>(sql: string, params?: SqlParam[]): Promise<T[]> {
      const rows = await this.inner.all<Record<string, unknown>>(sql, params);
      if (sql.includes('wal_checkpoint')) {
        return rows.map((r) => {
          const [busy, log, done] = Object.values(r);
          return { c0: busy, c1: log, c2: done };
        }) as unknown as T[];
      }
      if (sql.includes('freelist_count')) {
        return rows.map((r) => ({ pages: Object.values(r)[0] })) as unknown as T[];
      }
      return rows as unknown as T[];
    }
    exec(sql: string): Promise<void> {
      return this.inner.exec(sql);
    }
    transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
      return this.inner.transaction(fn);
    }
  }

  it('reads the log frame count and free pages by position when the columns are named differently', async () => {
    const file = filePath();
    const db = new RenamedColumnsDb(open(file));
    const r = await runScrubCheck({
      openDb: async () => db,
      image: imageOf(file),
      random: counterRandom(),
      now: () => 0,
      ideas: 20,
    });
    expect(r.archive.walFramesAfter).toBe(0);
    expect(r.wipe.walFramesAfter).toBe(0);
    expect(r.pass).toBe(true);
  });

  it('passes when the production sequence leaves nothing behind, with the control found first', async () => {
    const file = filePath();
    const db = open(file);
    const r = await runScrubCheck({
      openDb: async () => db,
      image: imageOf(file),
      random: counterRandom(),
      now: () => 0,
      ideas: 50,
    });
    for (const stage of [r.archive, r.wipe]) {
      expect(stage.markerInImageBefore).toBe(true);
      expect(stage.markerInImageAfter).toBe(false);
      expect(stage.nameInImageAfter).toBe(false);
      expect(stage.walFramesAfter).toBe(0);
    }
    expect(r.ideas).toBe(50);
    expect(r.pass).toBe(true);
  });

  it('fails when the scrub does nothing (the check can fail)', async () => {
    const file = filePath();
    const db = new NoScrubDb(open(file));
    const r = await runScrubCheck({
      openDb: async () => db,
      image: imageOf(file),
      random: counterRandom(),
      now: () => 0,
      ideas: 50,
    });
    expect(r.archive.markerInImageBefore).toBe(true);
    expect(r.pass).toBe(false);
  });

  it('fails when the control does not find the marker before the delete', async () => {
    const file = filePath();
    const db = open(file);
    const r = await runScrubCheck({
      openDb: async () => db,
      image: async () => new Uint8Array(16),
      random: counterRandom(),
      now: () => 0,
      ideas: 5,
    });
    expect(r.archive.markerInImageBefore).toBe(false);
    expect(r.pass).toBe(false);
  });

  it('does not put the marker or the name in the result', async () => {
    const file = filePath();
    const db = open(file);
    const r = await runScrubCheck({
      openDb: async () => db,
      image: imageOf(file),
      random: counterRandom(),
      now: () => 0,
      ideas: 5,
    });
    const text = JSON.stringify(r);
    expect(Object.keys(r).sort()).toEqual(
      ['archive', 'freelistPagesAfter', 'ideas', 'pass', 'scrubMs', 'wipe'].sort(),
    );
    expect(text).not.toMatch(/[0-9a-f]{24}/);
  });
});
