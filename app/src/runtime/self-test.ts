// The on-device checks of the runtime check screen (app-runtime design 6.3 and 10). Every function
// takes what it needs (a database, a clock, a vault) so Jest can fake the platform; none of them
// touches the real store, which keeps the owner's data safe while the checks run.
//
// The SQL checks run on a scratch database file, never the real one. The atomicity and kill tests
// prove what the real `SqlDb` adapter does on a real engine: a transaction that fails after its
// third statement leaves the old rows whole. Nothing here puts a seed, a key or an id in a message.

import { OP, createSqlStore, modelFromSolo } from '@buridan/core';
import type { Keys, PersistedSolo, SecretVault, SqlDb } from '@buridan/core';

/** The scratch database file of the checks (a separate file from the real database). */
export const SCRATCH_DB_NAME = 'buridan-selftest.db';

export type AtomicityResult = 'whole' | 'torn';
export type KillReport = 'not_run' | AtomicityResult;

type Row = { k: number; v: string };

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS rt_atomic (k INTEGER PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS rt_kill (k INTEGER PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS rt_marker (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
];

const OLD_SET: readonly Row[] = [
  { k: 1, v: 'old one' },
  { k: 2, v: 'old two' },
  { k: 3, v: 'old three' },
];

/** The same engine settings as the real store, then the scratch tables. */
async function prepare(db: SqlDb): Promise<void> {
  await db.all('PRAGMA journal_mode = WAL');
  await db.run('PRAGMA synchronous = FULL');
  for (const sql of SCHEMA) await db.run(sql);
}

async function rowsOf(db: SqlDb, table: 'rt_atomic' | 'rt_kill'): Promise<Row[]> {
  return db.all<Row>(`SELECT k, v FROM ${table} ORDER BY k`);
}

function isOldSet(rows: readonly Row[]): boolean {
  return (
    rows.length === OLD_SET.length &&
    OLD_SET.every((o, i) => rows[i]?.k === o.k && rows[i]?.v === o.v)
  );
}

// ---- atomicity ----

/**
 * Commits a batch of three statements in which the third throws, on a table that held three rows,
 * then reads the table back. `whole` when the three old rows are all there (the transaction rolled
 * back), `torn` when the first two statements stayed (or the batch did not fail at all).
 */
export async function runAtomicityTest(db: SqlDb): Promise<AtomicityResult> {
  await prepare(db);
  await db.transaction(async (tx) => {
    await tx.run('DELETE FROM rt_atomic');
    for (const row of OLD_SET) {
      await tx.run('INSERT INTO rt_atomic (k, v) VALUES (?, ?)', [row.k, row.v]);
    }
  });

  let threw = false;
  try {
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM rt_atomic');
      await tx.run("INSERT INTO rt_atomic (k, v) VALUES (1, 'new one')");
      // The primary key 1 exists after the second statement, so the engine itself throws here.
      await tx.run("INSERT INTO rt_atomic (k, v) VALUES (1, 'this statement fails')");
    });
  } catch {
    threw = true;
  }
  return threw && isOldSet(await rowsOf(db, 'rt_atomic')) ? 'whole' : 'torn';
}

// ---- the kill test ----

/** Rows of 2 KiB each: enough that the engine writes pages of the open transaction to its log. */
const BULK_ROWS = 4000;
const BULK_INSERT =
  `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ${BULK_ROWS}) ` +
  'INSERT INTO rt_kill (k, v) SELECT n + 1000, hex(zeroblob(1024)) FROM c';

/**
 * Stages the kill test: resets the old set and a "staged" marker in one committed transaction,
 * then opens a second transaction (delete, insert, a large third statement) and calls `kill`.
 * `kill` is expected not to return, because the process dies; `hold` then keeps the transaction
 * open, and in production it never settles. If `kill` returns and `hold` settles, the process was
 * not killed after all: the transaction is rolled back and this rejects.
 *
 * On the next boot `readKillTestReport` tells whether the old set is whole.
 */
export async function stageKillTest(
  db: SqlDb,
  kill: () => void | Promise<void>,
  hold: () => Promise<void> = () => new Promise<void>(() => undefined),
): Promise<void> {
  await prepare(db);
  await db.transaction(async (tx) => {
    await tx.run('DELETE FROM rt_kill');
    for (const row of OLD_SET) {
      await tx.run('INSERT INTO rt_kill (k, v) VALUES (?, ?)', [row.k, row.v]);
    }
    await tx.run("INSERT OR REPLACE INTO rt_marker (k, v) VALUES ('kill', 'staged')");
  });

  await db.transaction(async (tx) => {
    await tx.run('DELETE FROM rt_kill');
    await tx.run("INSERT INTO rt_kill (k, v) VALUES (1, 'new one')");
    await tx.run(BULK_INSERT);
    await kill();
    await hold();
    throw new Error('kill test was not interrupted');
  });
}

/**
 * What the last staged kill left behind: `not_run` when none was staged, `whole` when the old set
 * is intact, `torn` otherwise. Reading changes nothing.
 */
export async function readKillTestReport(db: SqlDb): Promise<KillReport> {
  await prepare(db);
  const marker = await db.all<{ v: string }>("SELECT v FROM rt_marker WHERE k = 'kill'");
  if (marker.length === 0) return 'not_run';
  return isOldSet(await rowsOf(db, 'rt_kill')) ? 'whole' : 'torn';
}

// ---- timings ----

const SEED_DEVICE = new Uint8Array(16).fill(0x5e);
const BASE_MS = 1_800_000_000_000n;

function seededRecord(count: number): PersistedSolo {
  const ops = Array.from({ length: count }, (_, i) => ({
    counter: BigInt(i + 1),
    hlc: (BASE_MS + BigInt(i)) << 16n,
    opType: OP.IDEA_CREATE as number,
    payload: JSON.stringify({ kind: 'eat', fields: { name: `Seed idea ${i + 1}` } }),
  }));
  const last = ops.at(-1)?.hlc ?? 0n;
  return { deviceId: SEED_DEVICE.slice(), localCounter: BigInt(count), hlc: last, ops };
}

export type ColdStartResult = {
  /** Ideas in the model after the cold start (equals `count` when nothing was skipped). */
  ideas: number;
  /** Ops the model refused, expected 0. */
  skipped: number;
  /** Writing the seed record. Not part of the budget. */
  seedMs: number;
  /** Opening the store on a fresh connection and building the model. The 1.5 s budget. */
  coldStartMs: number;
};

/**
 * Seeds `count` ideas as one solo record in the scratch database, then times what a launch does
 * with them: a fresh connection, the store open (version check and WAL), the record read and the
 * model built from it. The JS bundle load and the vault reads of a real launch are not in it.
 */
export async function runColdStartTest(p: {
  openDb: () => Promise<SqlDb>;
  now: () => number;
  count?: number;
}): Promise<ColdStartResult> {
  const count = p.count ?? 5000;
  const seedStart = p.now();
  const seedDb = await p.openDb();
  const seedStore = await createSqlStore(seedDb);
  await seedStore.store.commit({ solo: seededRecord(count) });
  const seedMs = p.now() - seedStart;

  const start = p.now();
  const db = await p.openDb();
  const sql = await createSqlStore(db);
  const record = await sql.store.loadSolo(SEED_DEVICE);
  const built = modelFromSolo(record, SEED_DEVICE);
  const coldStartMs = p.now() - start;
  return { ideas: built.model.ideas.size, skipped: built.skipped, seedMs, coldStartMs };
}

export type SignatureTiming = {
  count: number;
  /** `count` calls of `Keys.sign`: the vault read plus the signature. */
  signMs: number;
  /** `count` bare vault reads of the device entry, so the read cost can be told from the signing. */
  readMs: number;
  perSignatureMs: number;
};

/** Signs a fixed 32-byte message `count` times, then reads the device entry `count` times. */
export async function timeSignatures(p: {
  keys: Keys;
  vault: SecretVault;
  now: () => number;
  count?: number;
}): Promise<SignatureTiming> {
  const count = p.count ?? 100;
  const message = new Uint8Array(32);

  const signStart = p.now();
  for (let i = 0; i < count; i++) await p.keys.sign(message);
  const signMs = p.now() - signStart;

  const readStart = p.now();
  for (let i = 0; i < count; i++) {
    const seed = await p.vault.get('device');
    seed?.fill(0);
  }
  const readMs = p.now() - readStart;
  return { count, signMs, readMs, perSignatureMs: signMs / count };
}
