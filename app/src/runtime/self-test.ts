// The on-device checks of the runtime check screen (app-runtime design 6.3 and 10). Every function
// takes what it needs (a database, a clock, a vault) so Jest can fake the platform; none of them
// touches the real store, which keeps the owner's data safe while the checks run.
//
// The SQL checks run on a scratch database file, never the real one. The atomicity and kill tests
// prove what the real `SqlDb` adapter does on a real engine: a transaction that fails after its
// third statement leaves the old rows whole. Nothing here puts a seed, a key or an id in a message.

import { OP, createSqlStore, modelFromSolo } from '@buridan/core';
import type {
  FieldName,
  FieldValue,
  Keys,
  Kind,
  PersistedJoin,
  PersistedPairing,
  PersistedSolo,
  SecretVault,
  SqlDb,
} from '@buridan/core';
import type { AppSession } from './app-session';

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

// -- Test ideas ---------------------------------------------------------------------------------
// The "Add 500 test ideas" and "Add 5000 test ideas" buttons of the runtime check. They write real
// ideaCreate drafts through the session, so the list, the filters and the store see what a couple's
// list would hold. Only a flagged build ever reaches this code (the route is blocked otherwise).

const TEST_KINDS: readonly Kind[] = ['eat', 'do', 'watch', 'chore'];
const TIMES_OF_DAY = ['morning', 'afternoon', 'evening', 'any'] as const;
const DAY_TYPES = ['weekday', 'weekend', 'any'] as const;
const CUISINES = ['Thai', 'Italian', 'Mexican', 'Indian', 'Korean'];
const GENRES = ['Comedy', 'Thriller', 'Drama', 'Documentary'];

/** The writes of one chunk. The chunks are awaited one after the other so the UI keeps painting. */
export const TEST_IDEA_CHUNK = 25;

/** Fields for test idea `n` (1 based). Kinds, times of day and day types cycle at different rates. */
export function testIdeaDraftArgs(
  n: number,
  nameNumber: number,
): { kind: Kind; fields: Partial<Record<FieldName, FieldValue>> } {
  const i = n - 1;
  const kind = TEST_KINDS[i % 4] ?? 'eat';
  const fields: Partial<Record<FieldName, FieldValue>> = {
    name: `Test idea ${String(nameNumber).padStart(4, '0')}`,
    timeOfDay: TIMES_OF_DAY[Math.floor(i / 4) % 4] ?? 'any',
    dayType: DAY_TYPES[i % 3] ?? 'any',
  };
  if (kind === 'eat') {
    fields['how'] = (['cook', 'order_in', 'go_out'] as const)[i % 3] ?? 'go_out';
    fields['cost'] = (['free', '$', '$$', '$$$'] as const)[i % 4] ?? '$$';
    fields['cuisine'] = CUISINES[i % CUISINES.length] ?? null;
  } else if (kind === 'do') {
    fields['energy'] = (['low', 'some', 'lots'] as const)[i % 3] ?? 'some';
    fields['place'] = i % 2 === 0 ? 'out' : 'home';
    fields['cost'] = (['free', '$', '$$'] as const)[i % 3] ?? '$';
  } else if (kind === 'watch') {
    fields['format'] = i % 2 === 0 ? 'movie' : 'show';
    fields['genre'] = GENRES[i % GENRES.length] ?? null;
  } else {
    fields['choreEffort'] = (['light', 'medium', 'heavy'] as const)[i % 3] ?? 'medium';
  }
  return { kind, fields };
}

export type AddTestIdeasResult =
  { ok: true; written: number } | { ok: false; written: number; code: string };

/**
 * Writes `count` test ideas through the session, `TEST_IDEA_CHUNK` at a time, awaiting each write
 * and each chunk. A refused write or a thrown error stops at once and returns its code; nothing
 * continues past a failure. `firstNameNumber` numbers the names so a second run does not repeat them.
 */
export async function addTestIdeas(p: {
  session: Pick<AppSession, 'drafts' | 'write' | 'nowMs'>;
  count: number;
  firstNameNumber: number;
  onProgress(written: number, total: number): void;
  pause?: () => Promise<void>;
}): Promise<AddTestIdeasResult> {
  const pause = p.pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  let written = 0;
  while (written < p.count) {
    const chunkEnd = Math.min(written + TEST_IDEA_CHUNK, p.count);
    while (written < chunkEnd) {
      const { kind, fields } = testIdeaDraftArgs(written + 1, p.firstNameNumber + written);
      try {
        const draft = p.session.drafts().ideaCreate(Number(p.session.nowMs()), kind, fields);
        const r = await p.session.write(draft);
        if (!r.ok) return { ok: false, written, code: r.reason };
      } catch (e) {
        return { ok: false, written, code: e instanceof Error ? e.name : 'error' };
      }
      written += 1;
    }
    p.onProgress(written, p.count);
    if (written < p.count) await pause();
  }
  return { ok: true, written };
}

// -- Scrub check --------------------------------------------------------------------------------
// The in-app proof that "Start a new list" and a wipe leave no old couple key, partner name or log
// frame behind. It runs the production sequence on the scratch database only. Markers and names are
// random per run and never leave this function: not in the result, a message or a log line.

/** True when `needle` occurs in `hay`. An empty needle is never found. */
export function containsBytes(hay: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > hay.length) return false;
  const first = needle[0] as number;
  const last = hay.length - needle.length;
  let at = hay.indexOf(first, 0);
  while (at !== -1 && at <= last) {
    let i = 1;
    while (i < needle.length && hay[at + i] === needle[i]) i += 1;
    if (i === needle.length) return true;
    at = hay.indexOf(first, at + 1);
  }
  return false;
}

export type ScrubStage = {
  /** The control: the planted key marker and partner name were both found in the image before the delete. */
  markerInImageBefore: boolean;
  markerInImageAfter: boolean;
  nameInImageAfter: boolean;
  /** Frames left in the log (the `log` column of a passive checkpoint). */
  walFramesAfter: number;
};

export type ScrubCheckResult = {
  archive: ScrubStage;
  wipe: ScrubStage;
  /** The delete commit, the two clears and the scrub, in milliseconds. */
  scrubMs: number;
  freelistPagesAfter: number;
  ideas: number;
  pass: boolean;
};

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function standInJoin(): PersistedJoin {
  const fill = (n: number, len: number): Uint8Array => new Uint8Array(len).fill(n);
  return {
    joinId: fill(0x11, 16),
    drJoiner: fill(0x12, 1265),
    nameNonce: fill(0x13, 24),
    nameCt: fill(0x14, 40),
    mac: fill(0x15, 32),
    sigJoin: fill(0x16, 64),
    joinerName: 'Scratch',
    joinerModel: 'Scratch',
  };
}

function finalPairing(random: (n: number) => Uint8Array, ck: Uint8Array): PersistedPairing {
  return {
    role: 'inviter',
    phase: 'final',
    coupleNonce: random(32),
    join: standInJoin(),
    coupleKeyCk: ck,
    prePairingEnqueued: true,
  };
}

function stageOk(s: ScrubStage): boolean {
  return (
    s.markerInImageBefore && !s.markerInImageAfter && !s.nameInImageAfter && s.walFramesAfter === 0
  );
}

export async function runScrubCheck(p: {
  openDb: () => Promise<SqlDb>;
  image: () => Promise<Uint8Array>;
  random: (n: number) => Uint8Array;
  now: () => number;
  ideas?: number;
}): Promise<ScrubCheckResult> {
  const ideas = p.ideas ?? 5000;
  const db = await p.openDb();
  const sql = await createSqlStore(db);
  const store = sql.store;
  await sql.wipe();
  await store.commit({ solo: seededRecord(ideas) });

  async function walFrames(): Promise<number> {
    const rows = await db.all<Record<string, number | bigint>>('PRAGMA wal_checkpoint(PASSIVE)');
    const first = rows[0];
    if (first === undefined) return -1;
    // The columns are busy, log, checkpointed. Read `log` by position when a platform names them
    // differently, so a differently named column cannot make the check fail.
    return Number('log' in first ? first.log : Object.values(first)[1]);
  }

  /** Plants the key (rewritten three times), a sync set, a partner name and an end. */
  async function plant(): Promise<{ marker: Uint8Array; name: Uint8Array; coupleId: Uint8Array }> {
    const marker = p.random(32);
    const coupleId = p.random(16);
    const nameText = `n${hex(p.random(12))}`;
    await store.commit({ pairing: finalPairing(p.random, marker) });
    await store.commit({ pairing: finalPairing(p.random, p.random(32)) });
    await store.commit({ pairing: finalPairing(p.random, marker) });
    await store.commit({ sync: { coupleId, since: 5n, localCounter: 3n } });
    await sql.setPartnerName(nameText);
    await sql.setEnded({ atMs: 1_800_000_000_000n, by: 'partner' });
    return { marker, name: asciiBytes(nameText), coupleId };
  }

  /** The control: both the key marker and the partner name are in the image before the delete. */
  async function controlFound(planted: { marker: Uint8Array; name: Uint8Array }): Promise<boolean> {
    const image = await p.image();
    return containsBytes(image, planted.marker) && containsBytes(image, planted.name);
  }

  async function inspect(
    marker: Uint8Array,
    name: Uint8Array,
    before: boolean,
  ): Promise<ScrubStage> {
    const image = await p.image();
    return {
      markerInImageBefore: before,
      markerInImageAfter: containsBytes(image, marker),
      nameInImageAfter: containsBytes(image, name),
      walFramesAfter: await walFrames(),
    };
  }

  // Stage one: what "Start a new list" does.
  const a = await plant();
  const archiveBefore = await controlFound(a);
  const started = p.now();
  await store.commit({ pairing: null, dropSync: a.coupleId });
  await sql.clearEnded();
  await sql.clearPartnerName();
  await sql.scrub();
  const scrubMs = p.now() - started;
  const archive = await inspect(a.marker, a.name, archiveBefore);
  const freeRows = await db.all<Record<string, number | bigint>>('PRAGMA freelist_count');
  // One column; read it by position in case a platform names it differently.
  const freelistPagesAfter = Number(Object.values(freeRows[0] ?? {})[0] ?? 0);

  // Stage two: a full wipe.
  const w = await plant();
  const wipeBefore = await controlFound(w);
  await sql.wipe();
  const wipe = await inspect(w.marker, w.name, wipeBefore);

  return {
    archive,
    wipe,
    scrubMs,
    freelistPagesAfter,
    ideas,
    pass: stageOk(archive) && stageOk(wipe),
  };
}
