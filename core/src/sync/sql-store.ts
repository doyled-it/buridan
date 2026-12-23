// The SQLite Store (app-runtime design 6.3). It runs over a small `SqlDb` port that the app
// fills with `expo-sqlite` and the tests with `node:sqlite`, so this file has no platform code.
//
// A commit is one `db.transaction`, and every statement of it runs on the transaction object the
// port hands in, never on the shared connection. The pairing row holds the couple key `CK`, so
// no error or message made here carries a stored value.

import type {
  PersistedOp,
  PersistedOutboxEntry,
  PersistedPairing,
  PersistedPrePairingOp,
  PersistedSolo,
  PersistedSoloHead,
  PersistedSync,
  Store,
  SoloAppend,
  StoreBatch,
} from './ports';
import { MIGRATIONS, SCHEMA_VERSION, StoreSchemaError } from './sql-schema';
import {
  decodePairing,
  decodeSeqMap,
  decodeUnreachable,
  deviceFromBytes,
  deviceToBytes,
  encodePairing,
  encodeSeqMap,
  encodeUnreachable,
  u64FromText,
  u64ToText,
} from './store-codec';

export { StoreSchemaError } from './sql-schema';

export type SqlParam = string | number | Uint8Array | null;

/** What a statement can run on: the connection, or the transaction object of `transaction`. */
export interface SqlTx {
  run(sql: string, params?: SqlParam[]): Promise<void>;
  all<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
}

/**
 * The platform port. `transaction` is `BEGIN IMMEDIATE`, then `fn` on a transaction object, then
 * `COMMIT`, or `ROLLBACK` when `fn` throws (the error is rethrown). Transactions are serialized,
 * and nothing else runs on the connection while one is open.
 */
export interface SqlDb extends SqlTx {
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>;
}

const MAX_NAME_CHARS = 256;
const U64_MAX = 0xffffffffffffffffn;
/** `<decimal u64>:<self|partner>`, no leading zeros. */
const ENDED_RE = /^(0|[1-9][0-9]{0,19}):(self|partner)$/;
/** Every table but `meta`, whose `schema_version` row stays. */
const WIPE_TABLES = ['pairing', 'sync_op', 'outbox', 'sync_set', 'solo_op', 'solo'] as const;

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export type SqlStore = {
  store: Store;
  /** The device id kept in `meta`, or null before `setDeviceId`. */
  deviceId(): Promise<Uint8Array | null>;
  setDeviceId(id: Uint8Array): Promise<void>;
  /** The display name the person gave this phone, or null before `setName`. */
  name(): Promise<string | null>;
  setName(name: string): Promise<void>;
  /**
   * When and by whom the couple's space ended (a verified tombstone or the person's own leave), or
   * null while it has not. `by` is relative to this phone. Kept so a restart shows the read-only
   * copy without asking the relay.
   */
  ended(): Promise<{ atMs: bigint; by: 'self' | 'partner' } | null>;
  setEnded(e: { atMs: bigint; by: 'self' | 'partner' }): Promise<void>;
  /** The partner's display name as it was at pairing, or null when none was kept. */
  partnerName(): Promise<string | null>;
  setPartnerName(name: string): Promise<void>;
  /** The devices that have a solo record, in device id order. Copies. */
  soloDeviceIds(): Promise<Uint8Array[]>;
  /**
   * Deletes every row of every table in one transaction and keeps the schema version, so the same
   * handle (or a reopen) is an empty current-version store. A failure in that transaction leaves
   * the old data whole. Afterwards it rewrites the file (`VACUUM`) and truncates the log, so no
   * stored value stays in free pages or log frames; a failure there rejects with the rows already
   * gone (the caller repeats the wipe).
   */
  wipe(): Promise<void>;
  /**
   * Rewrites the file (`VACUUM`) and truncates the log, so no deleted value stays in free pages or
   * log frames. Rejects with `ScrubIncompleteError` when the truncating checkpoint stays busy (a
   * reader holds the log); it never reports success then. On success it clears `meta.scrub_pending`.
   * A commit that deletes the pairing record or a sync set sets that flag in its own transaction
   * and scrubs after it; `createSqlStore` finishes an interrupted scrub at the next open. `wipe`
   * needs no flag, it scrubs itself.
   */
  scrub(): Promise<void>;
  /** Removes the `ended` row (also an old build's `0:self`). Sets the scrub flag; does not scrub. */
  clearEnded(): Promise<void>;
  /** Removes the kept partner name. Sets the scrub flag; does not scrub. */
  clearPartnerName(): Promise<void>;
};

/** The truncating checkpoint stayed busy, so old bytes may remain. The message holds no value. */
export class ScrubIncompleteError extends Error {
  constructor() {
    super('scrub incomplete');
    this.name = 'ScrubIncompleteError';
  }
}

const SCRUB_FLAG_SQL = "INSERT OR REPLACE INTO meta (k, v) VALUES ('scrub_pending', '1')";

type Row = Record<string, unknown>;

// ---- reading rows: strict, and nothing from a row reaches an error ----

function corrupt(where: string): never {
  throw new StoreSchemaError('corrupt_row', where);
}

/** Runs a decoder over rows already read; any failure is a corrupt row of `where`. */
function decoded<T>(where: string, fn: () => T): T {
  try {
    return fn();
  } catch {
    return corrupt(where);
  }
}

function textOf(v: unknown): string {
  if (typeof v !== 'string') throw new Error('not text');
  return v;
}

function blobOf(v: unknown): Uint8Array {
  if (!(v instanceof Uint8Array)) throw new Error('not a blob');
  // A copy that is a plain Uint8Array, also when the driver hands out a Buffer view.
  return new Uint8Array(v);
}

function intOf(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new Error('not an integer');
  return v;
}

function copyIn(b: Uint8Array): Uint8Array {
  if (!(b instanceof Uint8Array)) throw new TypeError('expected bytes');
  return new Uint8Array(b);
}

const byCounter = (a: { counter: bigint }, b: { counter: bigint }): number =>
  a.counter < b.counter ? -1 : a.counter > b.counter ? 1 : 0;

// ---- open and migrate ----

const VERSION_TEXT = /^[1-9][0-9]{0,8}$/;

/** The stored schema version, or null for a database that has none yet. Reads only. */
async function readVersion(q: SqlTx): Promise<number | null> {
  const tables = await q.all<Row>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
  );
  if (tables.length === 0) return null;
  const rows = await q.all<Row>("SELECT v FROM meta WHERE k = 'schema_version'");
  const text = rows[0]?.v;
  if (typeof text !== 'string' || !VERSION_TEXT.test(text)) return corrupt('meta');
  return Number(text);
}

async function openAndMigrate(db: SqlDb): Promise<void> {
  // The version is read before anything is written, so a newer database is left untouched.
  const found = await readVersion(db);
  if (found !== null && found > SCHEMA_VERSION) throw new StoreSchemaError('newer_than_build');

  await db.all('PRAGMA journal_mode = WAL');
  await db.run('PRAGMA synchronous = FULL');
  if (found === SCHEMA_VERSION) return;

  await db.transaction(async (tx) => {
    // Read again under the write lock: another opener may have migrated meanwhile.
    const current = (await readVersion(tx)) ?? 0;
    if (current > SCHEMA_VERSION) throw new StoreSchemaError('newer_than_build');
    for (let i = current; i < MIGRATIONS.length; i++) {
      for (const sql of MIGRATIONS[i] ?? []) await tx.run(sql);
      await tx.run('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', [
        'schema_version',
        String(i + 1),
      ]);
    }
  });
}

// ---- writing a batch ----

type Step = (tx: SqlTx) => Promise<void>;

const stmt =
  (sql: string, params: SqlParam[]): Step =>
  (tx) =>
    tx.run(sql, params);

/** The SQL of a sync batch's own set row: an upsert that names only the columns it sets. */
function syncSetStep(b: NonNullable<StoreBatch['sync']>, coupleId: Uint8Array): Step {
  const cols: Array<[column: string, value: string | null]> = [];
  if (b.receiver !== undefined) {
    if (typeof b.receiver !== 'string') throw new TypeError('receiver must be text');
    cols.push(['receiver', b.receiver]);
  }
  if (b.since !== undefined) cols.push(['since', u64ToText(b.since)]);
  if (b.localCounter !== undefined) cols.push(['local_counter', u64ToText(b.localCounter)]);
  if (b.hlc !== undefined) cols.push(['hlc', u64ToText(b.hlc)]);
  if (b.firstUnretained !== undefined) {
    cols.push(['first_unretained', encodeSeqMap(b.firstUnretained)]);
  }
  if (b.lastAppliedSeq !== undefined)
    cols.push(['last_applied_seq', encodeSeqMap(b.lastAppliedSeq)]);
  if (b.unreachable !== undefined) {
    cols.push(['unreachable', b.unreachable === null ? null : encodeUnreachable(b.unreachable)]);
  }
  const value = (column: string, fallback: string | null): string | null => {
    const hit = cols.find(([c]) => c === column);
    return hit ? hit[1] : fallback;
  };
  // A first commit starts from the defaults of `PersistedSync`; later ones touch only what they name.
  const sql =
    'INSERT INTO sync_set (couple_id, receiver, since, local_counter, hlc, first_unretained, ' +
    'last_applied_seq, unreachable) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
    (cols.length === 0
      ? 'ON CONFLICT (couple_id) DO NOTHING'
      : `ON CONFLICT (couple_id) DO UPDATE SET ${cols
          .map(([c]) => `${c} = excluded.${c}`)
          .join(', ')}`);
  const params: SqlParam[] = [
    coupleId,
    value('receiver', null),
    value('since', '0'),
    value('local_counter', '0'),
    value('hlc', '0'),
    value('first_unretained', '{}'),
    value('last_applied_seq', '{}'),
    value('unreachable', null),
  ];
  return stmt(sql, params);
}

function syncSteps(b: NonNullable<StoreBatch['sync']>): Step[] {
  const coupleId = copyIn(b.coupleId);
  const steps: Step[] = [syncSetStep(b, coupleId)];
  for (const op of b.appliedOps ?? []) {
    if (!Number.isSafeInteger(op.order) || op.order < 1) throw new RangeError('bad op order');
    steps.push(
      stmt('INSERT INTO sync_op (couple_id, ord, device, counter, wire) VALUES (?, ?, ?, ?, ?)', [
        coupleId,
        op.order,
        deviceToBytes(op.device),
        u64ToText(op.counter),
        copyIn(op.wire),
      ]),
    );
  }
  // The outbox changes apply in the order add, echoed, remove.
  for (const e of b.outbox?.add ?? []) {
    steps.push(
      stmt('INSERT OR REPLACE INTO outbox (couple_id, counter, wire, echoed) VALUES (?, ?, ?, 0)', [
        coupleId,
        u64ToText(e.counter),
        copyIn(e.wire),
      ]),
    );
  }
  for (const counter of b.outbox?.echoed ?? []) {
    steps.push(
      stmt('UPDATE outbox SET echoed = 1 WHERE couple_id = ? AND counter = ?', [
        coupleId,
        u64ToText(counter),
      ]),
    );
  }
  for (const counter of b.outbox?.remove ?? []) {
    steps.push(
      stmt('DELETE FROM outbox WHERE couple_id = ? AND counter = ?', [
        coupleId,
        u64ToText(counter),
      ]),
    );
  }
  return steps;
}

function checkSoloOp(op: PersistedPrePairingOp): void {
  if (!Number.isSafeInteger(op.opType) || typeof op.payload !== 'string') {
    throw new TypeError('bad solo op');
  }
}

/**
 * An append to the solo record: the precondition read, the head upsert and one insert per new op,
 * a constant number of statements for one op however long the record is. The upsert leaves
 * `sealed_into` alone. A duplicate counter fails on the primary key and rolls the batch back.
 */
function soloAppendSteps(a: SoloAppend): Step[] {
  const deviceId = copyIn(a.deviceId);
  const from = u64ToText(a.fromCounter);
  const to = u64ToText(a.localCounter);
  const hlc = u64ToText(a.hlc);
  if (a.ops.length === 0 || a.fromCounter + BigInt(a.ops.length) !== a.localCounter) {
    throw new RangeError('solo append does not match its counters');
  }
  const inserts = a.ops.map((op, i) => {
    checkSoloOp(op);
    if (op.counter !== a.fromCounter + BigInt(i + 1)) {
      throw new RangeError('solo append ops are not in counter order');
    }
    return stmt(
      'INSERT INTO solo_op (device_id, counter, hlc, op_type, payload) VALUES (?, ?, ?, ?, ?)',
      [deviceId, u64ToText(op.counter), u64ToText(op.hlc), op.opType, op.payload],
    );
  });
  const check: Step = async (tx) => {
    const rows = await tx.all<Row>(
      'SELECT local_counter, sealed_into FROM solo WHERE device_id = ?',
      [deviceId],
    );
    const row = rows[0];
    const at = row === undefined ? '0' : row.local_counter;
    if (at !== from) throw new Error('solo record is not at the append counter');
    if (row !== undefined && row.sealed_into !== null) throw new Error('solo record is sealed');
  };
  return [
    check,
    stmt(
      'INSERT INTO solo (device_id, local_counter, hlc, sealed_into) VALUES (?, ?, ?, NULL) ' +
        'ON CONFLICT (device_id) DO UPDATE SET local_counter = excluded.local_counter, ' +
        'hlc = excluded.hlc',
      [deviceId, to, hlc],
    ),
    ...inserts,
  ];
}

function soloSteps(s: PersistedSolo): Step[] {
  const deviceId = copyIn(s.deviceId);
  const steps: Step[] = [
    stmt('DELETE FROM solo_op WHERE device_id = ?', [deviceId]),
    stmt(
      'INSERT OR REPLACE INTO solo (device_id, local_counter, hlc, sealed_into) VALUES (?, ?, ?, ?)',
      [
        deviceId,
        u64ToText(s.localCounter),
        u64ToText(s.hlc),
        s.sealedInto === undefined ? null : copyIn(s.sealedInto),
      ],
    ),
  ];
  for (const op of s.ops) {
    checkSoloOp(op);
    steps.push(
      stmt(
        'INSERT INTO solo_op (device_id, counter, hlc, op_type, payload) VALUES (?, ?, ?, ?, ?)',
        [deviceId, u64ToText(op.counter), u64ToText(op.hlc), op.opType, op.payload],
      ),
    );
  }
  return steps;
}

/**
 * Everything a batch writes, encoded before the first await: a bad value rejects the commit
 * without touching the database, and the buffers the caller passed are copied before it can
 * wipe them. The order is the `StoreBatch` doc: dropSync, sync, pairing, solo.
 */
function planBatch(batch: StoreBatch): Step[] {
  const steps: Step[] = [];
  if (batch.dropSync !== undefined) {
    const id = copyIn(batch.dropSync);
    steps.push(
      stmt('DELETE FROM sync_op WHERE couple_id = ?', [id]),
      stmt('DELETE FROM outbox WHERE couple_id = ?', [id]),
      stmt('DELETE FROM sync_set WHERE couple_id = ?', [id]),
    );
  }
  if (batch.sync !== undefined) steps.push(...syncSteps(batch.sync));
  if (batch.pairing !== undefined) {
    steps.push(
      batch.pairing === null
        ? stmt('DELETE FROM pairing WHERE id = 1', [])
        : stmt('INSERT OR REPLACE INTO pairing (id, body) VALUES (1, ?)', [
            encodePairing(batch.pairing),
          ]),
    );
  }
  if (batch.solo !== undefined && batch.soloAppend !== undefined) {
    throw new TypeError('a batch carries a solo record or a solo append, not both');
  }
  if (batch.solo !== undefined) steps.push(...soloSteps(batch.solo));
  if (batch.soloAppend !== undefined) steps.push(...soloAppendSteps(batch.soloAppend));
  return steps;
}

// ---- reading sets ----

function decodeSync(head: Row, opRows: Row[], outboxRows: Row[]): PersistedSync {
  return decoded('sync_set', () => {
    const ops: PersistedOp[] = opRows.map((r) => ({
      order: intOf(r.ord),
      device: deviceFromBytes(r.device),
      counter: u64FromText(r.counter),
      wire: blobOf(r.wire),
    }));
    const outbox: PersistedOutboxEntry[] = outboxRows
      .map((r) => {
        const echoed = intOf(r.echoed);
        if (echoed !== 0 && echoed !== 1) throw new Error('bad flag');
        return { counter: u64FromText(r.counter), wire: blobOf(r.wire), echoed: echoed === 1 };
      })
      .sort(byCounter);
    const set: PersistedSync = {
      receiver: head.receiver === null ? null : textOf(head.receiver),
      ops,
      outbox,
      since: u64FromText(head.since),
      localCounter: u64FromText(head.local_counter),
      hlc: u64FromText(head.hlc),
      firstUnretained: decodeSeqMap(head.first_unretained),
      lastAppliedSeq: decodeSeqMap(head.last_applied_seq),
    };
    if (head.unreachable !== null) set.unreachable = decodeUnreachable(head.unreachable);
    return set;
  });
}

function decodeSoloHead(head: Row): PersistedSoloHead {
  return decoded('solo', () => {
    const solo: PersistedSoloHead = {
      deviceId: blobOf(head.device_id),
      localCounter: u64FromText(head.local_counter),
      hlc: u64FromText(head.hlc),
    };
    if (head.sealed_into !== null) solo.sealedInto = blobOf(head.sealed_into);
    return solo;
  });
}

function decodeSolo(head: Row, opRows: Row[]): PersistedSolo {
  return decoded('solo', () => {
    const ops: PersistedPrePairingOp[] = opRows
      .map((r) => ({
        counter: u64FromText(r.counter),
        hlc: u64FromText(r.hlc),
        opType: intOf(r.op_type),
        payload: textOf(r.payload),
      }))
      .sort(byCounter);
    const solo: PersistedSolo = {
      deviceId: blobOf(head.device_id),
      localCounter: u64FromText(head.local_counter),
      hlc: u64FromText(head.hlc),
      ops,
    };
    if (head.sealed_into !== null) solo.sealedInto = blobOf(head.sealed_into);
    return solo;
  });
}

// ---- the store ----

/**
 * Opens the database: the version check, WAL and `synchronous = FULL`, then the forward-only
 * migrations. Rejects with `StoreSchemaError` when the database is newer than this build.
 */
export async function createSqlStore(db: SqlDb): Promise<SqlStore> {
  await openAndMigrate(db);

  async function checkpointTruncate(): Promise<boolean> {
    const rows = await db.all<Row>('PRAGMA wal_checkpoint(TRUNCATE)');
    const first = rows[0];
    if (first === undefined) return true;
    // The first column is `busy` (0 when the truncate ran). Read it by position when a platform
    // names the column differently, so a successful truncate is never reported as blocked.
    const busy = 'busy' in first ? first.busy : Object.values(first)[0];
    return Number(busy) === 0;
  }

  async function scrub(): Promise<void> {
    await db.exec('VACUUM');
    if (!(await checkpointTruncate()) && !(await checkpointTruncate())) {
      throw new ScrubIncompleteError();
    }
    await db.run("DELETE FROM meta WHERE k = 'scrub_pending'");
    // The flag delete itself leaves a log frame. It holds nothing sensitive, so a busy result here
    // is fine; this only leaves the log empty on the usual path.
    await checkpointTruncate().catch(() => false);
  }

  /** A scrub whose failure must not fail the caller; the flag stays for the next open. */
  async function scrubQuietly(): Promise<void> {
    try {
      await scrub();
    } catch {
      // The flag is still set, so the next open tries again.
    }
  }

  async function deleteMeta(key: string): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.run('PRAGMA secure_delete = ON');
      await tx.run('DELETE FROM meta WHERE k = ?', [key]);
      await tx.run(SCRUB_FLAG_SQL);
    });
  }

  const pending = await db.all<Row>("SELECT 1 AS x FROM meta WHERE k = 'scrub_pending'");
  if (pending.length > 0) await scrubQuietly();

  const store: Store = {
    async load(): Promise<PersistedPairing | null> {
      const rows = await db.all<Row>('SELECT body FROM pairing WHERE id = 1');
      const row = rows[0];
      if (row === undefined) return null;
      return decoded('pairing', () => decodePairing(blobOf(row.body)));
    },

    async loadSync(coupleId: Uint8Array): Promise<PersistedSync | null> {
      const id = copyIn(coupleId);
      // One transaction, so the three tables are read between two commits, never across one.
      const read = await db.transaction(async (tx) => {
        const heads = await tx.all<Row>(
          'SELECT receiver, since, local_counter, hlc, first_unretained, last_applied_seq, ' +
            'unreachable FROM sync_set WHERE couple_id = ?',
          [id],
        );
        const head = heads[0];
        if (head === undefined) return null;
        const ops = await tx.all<Row>(
          'SELECT ord, device, counter, wire FROM sync_op WHERE couple_id = ? ORDER BY ord',
          [id],
        );
        const outbox = await tx.all<Row>(
          'SELECT counter, wire, echoed FROM outbox WHERE couple_id = ?',
          [id],
        );
        return { head, ops, outbox };
      });
      return read === null ? null : decodeSync(read.head, read.ops, read.outbox);
    },

    async commit(batch: StoreBatch): Promise<void> {
      const steps = planBatch(batch);
      if (steps.length === 0) return;
      const sensitive = batch.dropSync !== undefined || batch.pairing === null;
      await db.transaction(async (tx) => {
        if (sensitive) await tx.run('PRAGMA secure_delete = ON');
        for (const step of steps) await step(tx);
        // The partner's name belongs to the pairing record: it goes in the same transaction, so a
        // kill after the commit cannot leave the old name as a live row that no scrub removes.
        if (batch.pairing === null) await tx.run("DELETE FROM meta WHERE k = 'partner_name'");
        if (sensitive) await tx.run(SCRUB_FLAG_SQL);
      });
      if (sensitive) await scrubQuietly();
    },

    async loadSoloHead(deviceId: Uint8Array): Promise<PersistedSoloHead | null> {
      const rows = await db.all<Row>(
        'SELECT device_id, local_counter, hlc, sealed_into FROM solo WHERE device_id = ?',
        [copyIn(deviceId)],
      );
      const head = rows[0];
      return head === undefined ? null : decodeSoloHead(head);
    },

    async loadSolo(deviceId: Uint8Array): Promise<PersistedSolo | null> {
      const id = copyIn(deviceId);
      const read = await db.transaction(async (tx) => {
        const heads = await tx.all<Row>(
          'SELECT device_id, local_counter, hlc, sealed_into FROM solo WHERE device_id = ?',
          [id],
        );
        const head = heads[0];
        if (head === undefined) return null;
        const ops = await tx.all<Row>(
          'SELECT counter, hlc, op_type, payload FROM solo_op WHERE device_id = ?',
          [id],
        );
        return { head, ops };
      });
      return read === null ? null : decodeSolo(read.head, read.ops);
    },
  };

  return {
    store,

    async deviceId(): Promise<Uint8Array | null> {
      const rows = await db.all<Row>("SELECT v FROM meta WHERE k = 'device_id'");
      const row = rows[0];
      if (row === undefined) return null;
      return decoded('meta', () => {
        const id = blobOf(row.v);
        if (id.length !== 16) throw new Error('bad device id');
        return id;
      });
    },

    async setDeviceId(id: Uint8Array): Promise<void> {
      if (!(id instanceof Uint8Array) || id.length !== 16) {
        throw new RangeError('device id must be 16 bytes');
      }
      await db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('device_id', ?)", [copyIn(id)]);
    },

    async name(): Promise<string | null> {
      const rows = await db.all<Row>("SELECT v FROM meta WHERE k = 'name'");
      const row = rows[0];
      if (row === undefined) return null;
      return decoded('meta', () => textOf(row.v));
    },

    async setName(name: string): Promise<void> {
      if (typeof name !== 'string' || name.length > MAX_NAME_CHARS || hasLoneSurrogate(name)) {
        throw new RangeError('name must be well-formed text');
      }
      await db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('name', ?)", [name]);
    },

    async ended(): Promise<{ atMs: bigint; by: 'self' | 'partner' } | null> {
      const rows = await db.all<Row>("SELECT v FROM meta WHERE k = 'ended'");
      const row = rows[0];
      if (row === undefined) return null;
      return decoded('meta', () => {
        const m = ENDED_RE.exec(textOf(row.v));
        if (m === null) throw new Error('bad end');
        const atMs = BigInt(m[1] as string);
        if (atMs > U64_MAX) throw new Error('bad end');
        return { atMs, by: m[2] as 'self' | 'partner' };
      });
    },

    async setEnded(e: { atMs: bigint; by: 'self' | 'partner' }): Promise<void> {
      if (
        typeof e?.atMs !== 'bigint' ||
        e.atMs < 0n ||
        e.atMs > U64_MAX ||
        (e.by !== 'self' && e.by !== 'partner')
      ) {
        throw new RangeError('the end must be a u64 time and self or partner');
      }
      await db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('ended', ?)", [
        `${e.atMs.toString()}:${e.by}`,
      ]);
    },

    async partnerName(): Promise<string | null> {
      const rows = await db.all<Row>("SELECT v FROM meta WHERE k = 'partner_name'");
      const row = rows[0];
      if (row === undefined) return null;
      return decoded('meta', () => textOf(row.v));
    },

    async setPartnerName(name: string): Promise<void> {
      if (typeof name !== 'string' || name.length > MAX_NAME_CHARS || hasLoneSurrogate(name)) {
        throw new RangeError('name must be well-formed text');
      }
      await db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('partner_name', ?)", [name]);
    },

    async soloDeviceIds(): Promise<Uint8Array[]> {
      const rows = await db.all<Row>('SELECT device_id FROM solo ORDER BY device_id');
      return decoded('solo', () =>
        rows.map((r) => {
          const id = blobOf(r.device_id);
          if (id.length !== 16) throw new Error('bad device id');
          return id;
        }),
      );
    },

    scrub,

    async clearEnded(): Promise<void> {
      await deleteMeta('ended');
    },

    async clearPartnerName(): Promise<void> {
      await deleteMeta('partner_name');
    },

    async wipe(): Promise<void> {
      await db.transaction(async (tx) => {
        // Zero the content of pages the deletes free. This holds for the connection that runs the
        // transaction, which on expo-sqlite is not the shared one, so it is set here.
        await tx.run('PRAGMA secure_delete = ON');
        for (const table of WIPE_TABLES) await tx.run(`DELETE FROM ${table}`);
        await tx.run("DELETE FROM meta WHERE k <> 'schema_version'");
      });
      // Deleting rows leaves older versions in free pages and in the log. VACUUM rewrites the file
      // from the (now empty) tables, and the truncating checkpoint empties the log. Both run on
      // the shared connection, outside a transaction, which the port serializes behind this one.
      await db.exec('VACUUM');
      await db.all('PRAGMA wal_checkpoint(TRUNCATE)');
    },
  };
}
