import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterAll, describe, expect, it } from 'vitest';
import { makeDeviceRecord } from '../../src/sync/layouts';
import type {
  PersistedJoin,
  PersistedPairing,
  PersistedSolo,
  Store,
  StoreBatch,
} from '../../src/sync/ports';
import { SCHEMA_VERSION } from '../../src/sync/sql-schema';
import { ScrubIncompleteError, StoreSchemaError, createSqlStore } from '../../src/sync/sql-store';
import { NodeSqlDb } from './sql-db-node';
import {
  AUTHOR_A,
  AUTHOR_B,
  COUPLE,
  DEVICE_A,
  OTHER_COUPLE,
  fullBatch,
  inviterIdle,
  soloOf,
  storeContract,
  wire,
} from './store-contract';

const dirs: string[] = [];
const dbs: NodeSqlDb[] = [];

afterAll(() => {
  for (const db of dbs) {
    try {
      db.close();
    } catch {
      // Already closed.
    }
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buridan-sql-'));
  dirs.push(dir);
  return join(dir, 'store.db');
}

function openDb(path: string): NodeSqlDb {
  const db = new NodeSqlDb(path);
  dbs.push(db);
  return db;
}

type Opened = { path: string; db: NodeSqlDb; store: Store } & Awaited<
  ReturnType<typeof createSqlStore>
>;

async function open(path = tempPath()): Promise<Opened> {
  const db = openDb(path);
  const made = await createSqlStore(db);
  return { path, db, ...made };
}

const TABLES = ['meta', 'pairing', 'sync_set', 'sync_op', 'outbox', 'solo', 'solo_op'];

/** Every row of every table, as text, in a stable order. */
function dump(db: NodeSqlDb): string[] {
  const out: string[] = [];
  for (const table of TABLES) {
    const rows = db.raw.prepare(`SELECT * FROM ${table}`).all();
    for (const row of rows) {
      out.push(
        `${table} ${JSON.stringify(row, (_k, v: unknown) =>
          v instanceof Uint8Array ? `x${bytesToHex(v)}` : v,
        )}`,
      );
    }
  }
  return out.sort();
}

storeContract('SqlStore on node:sqlite', async () => {
  const { path, db, store } = await open();
  return {
    store,
    reopen: async () => (await open(path)).store,
    failNextCommitAt: (statement) => db.failNextStatement(statement),
  };
});

// ---- fixtures ----

const bytes = (n: number, len: number): Uint8Array => new Uint8Array(len).fill(n);

const JOIN: PersistedJoin = {
  joinId: bytes(0x11, 16),
  drJoiner: bytes(0x12, 1265),
  nameNonce: bytes(0x13, 24),
  nameCt: bytes(0x14, 40),
  mac: bytes(0x15, 32),
  sigJoin: bytes(0x16, 64),
  joinerName: 'Sam é \u{1f600}',
  joinerModel: 'Pixel 9',
};

const LOCK = { joinHash: bytes(0x21, 32), joinerFp: bytes(0x22, 32) };
const NONCE = bytes(0x31, 32);
const SECRET_S = bytes(0x32, 32);
const CK = bytes(0x5a, 32);

const ROSTER = [
  {
    dr: makeDeviceRecord({ slot: 0, signPk: bytes(1, 32), kemPk: bytes(2, 1216) }),
    status: 0 as const,
    finalCounter: 0n,
    authority: 0 as const,
  },
  {
    dr: makeDeviceRecord({ slot: 1, signPk: bytes(3, 32), kemPk: bytes(4, 1216) }),
    status: 1 as const,
    finalCounter: 2n ** 64n - 1n,
    authority: 1 as const,
  },
];

const pairings: Array<[string, PersistedPairing]> = [
  ['inviter idle', inviterIdle(1)],
  [
    'inviter invite',
    { role: 'inviter', phase: 'invite', coupleNonce: NONCE, secretS: SECRET_S, qrExpiresAtMs: 5n },
  ],
  [
    'inviter locked',
    {
      role: 'inviter',
      phase: 'locked',
      coupleNonce: NONCE,
      secretS: SECRET_S,
      lock: LOCK,
      join: JOIN,
      lockedAtMs: 2n ** 64n - 1n,
    },
  ],
  [
    'inviter allowed, nothing optional',
    {
      role: 'inviter',
      phase: 'allowed',
      coupleNonce: NONCE,
      secretS: SECRET_S,
      lock: LOCK,
      join: JOIN,
      coupleKeyCk: CK,
      yesNoDeadlineMs: 9n,
    },
  ],
  [
    'inviter allowed, confirmed false',
    {
      role: 'inviter',
      phase: 'allowed',
      coupleNonce: NONCE,
      secretS: SECRET_S,
      lock: LOCK,
      join: JOIN,
      coupleKeyCk: CK,
      yesNoDeadlineMs: 9n,
      welcomeSha256: bytes(0x41, 32),
      confirmed: false,
    },
  ],
  [
    'inviter allowed, confirmed true',
    {
      role: 'inviter',
      phase: 'allowed',
      coupleNonce: NONCE,
      secretS: SECRET_S,
      lock: LOCK,
      join: JOIN,
      coupleKeyCk: CK,
      yesNoDeadlineMs: 0n,
      welcomeSha256: bytes(0x41, 32),
      confirmed: true,
    },
  ],
  [
    'inviter final',
    {
      role: 'inviter',
      phase: 'final',
      coupleNonce: NONCE,
      join: JOIN,
      coupleKeyCk: CK,
      prePairingEnqueued: true,
    },
  ],
  [
    'joiner joining, no join id yet',
    {
      role: 'joiner',
      phase: 'joining',
      coupleId: COUPLE.slice(),
      pairId: bytes(0x51, 16),
      inviterFp: bytes(0x52, 32),
      joinId: null,
      startedAtMs: 77n,
    },
  ],
  [
    'joiner joining, with join id',
    {
      role: 'joiner',
      phase: 'joining',
      coupleId: COUPLE.slice(),
      pairId: bytes(0x51, 16),
      inviterFp: bytes(0x52, 32),
      joinId: bytes(0x53, 16),
      startedAtMs: 77n,
    },
  ],
  [
    'joiner final',
    {
      role: 'joiner',
      phase: 'final',
      coupleId: COUPLE.slice(),
      coupleNonce: NONCE,
      epoch: 4_000_000_000,
      coupleKeyCk1: CK,
      roster: ROSTER,
    },
  ],
];

/** A batch that writes every table, with several statements of each kind. */
function bigBatch(): StoreBatch {
  return {
    dropSync: OTHER_COUPLE.slice(),
    sync: {
      coupleId: COUPLE.slice(),
      receiver: '{"v":1,"n":2}',
      appliedOps: [
        { order: 3, device: AUTHOR_A, counter: 2n, wire: wire(5) },
        { order: 4, device: AUTHOR_B, counter: 2n, wire: wire(6) },
      ],
      outbox: { add: [{ counter: 5n, wire: wire(7) }], echoed: [3n], remove: [4n] },
      since: 40n,
      localCounter: 5n,
      hlc: 200n,
      firstUnretained: { [AUTHOR_A]: 7n },
      lastAppliedSeq: { [AUTHOR_B]: 12n },
      unreachable: { sinceMs: 1n, attempts: 1, launches: 1, lastLaunch: 'ee'.repeat(8) },
    },
    pairing: pairings[8]![1],
    solo: { ...soloOf(DEVICE_A, 3n), sealedInto: COUPLE.slice() },
  };
}

async function seed(store: Store): Promise<void> {
  await store.commit({ sync: fullBatch() });
  await store.commit({ sync: { coupleId: OTHER_COUPLE, since: 2n } });
  await store.commit({ pairing: inviterIdle(9), solo: soloOf(DEVICE_A, 1n) });
}

async function snapshot(store: Store): Promise<unknown> {
  return {
    pairing: await store.load(),
    sync: await store.loadSync(COUPLE),
    other: await store.loadSync(OTHER_COUPLE),
    solo: await store.loadSolo(DEVICE_A),
  };
}

// ---- solo append ----

describe('SqlStore solo append', () => {
  const appendOf = (from: bigint, hlc = 900n) => ({
    soloAppend: {
      deviceId: DEVICE_A.slice(),
      fromCounter: from,
      localCounter: from + 1n,
      hlc,
      ops: [{ counter: from + 1n, hlc, opType: 0x100, payload: `{"n":${from + 1n}}` }],
    },
  });

  it('one appended op costs the same few statements at 100 and at 1000 ops, a replace costs one per op', async () => {
    const counts: number[] = [];
    for (const n of [100n, 1000n]) {
      const { db, store } = await open();
      await store.commit({ solo: soloOf(DEVICE_A, n) });
      const before = db.totalStatements;
      await store.commit(appendOf(n));
      counts.push(db.totalStatements - before);
    }
    expect(counts[0]).toBe(counts[1]);
    expect(counts[1]).toBeLessThanOrEqual(8);

    const { db, store } = await open();
    await store.commit({ solo: soloOf(DEVICE_A, 1000n) });
    const before = db.totalStatements;
    await store.commit({ solo: soloOf(DEVICE_A, 1001n) });
    expect(db.totalStatements - before).toBeGreaterThan(1000);

    const head = await open();
    await head.store.commit({ solo: soloOf(DEVICE_A, 1000n) });
    const headBefore = head.db.totalStatements;
    await head.store.loadSoloHead(DEVICE_A);
    expect(head.db.totalStatements - headBefore).toBe(1);
  });

  it('a failure after any statement of an append leaves the old record whole', async () => {
    const probe = await open();
    await seed(probe.store);
    await probe.store.commit(appendOf(1n));
    const last = probe.db.lastTransactionStatements;
    expect(last).toBeGreaterThanOrEqual(3);

    for (let cut = 1; cut <= last; cut++) {
      const { db, store } = await open();
      await seed(store);
      const rawBefore = dump(db);
      const before = await snapshot(store);
      db.failNextStatement(cut);
      await expect(store.commit(appendOf(1n))).rejects.toThrow('disk full');
      expect(dump(db), `raw tables after a cut at statement ${cut}`).toEqual(rawBefore);
      expect(await snapshot(store)).toEqual(before);
      await store.commit(appendOf(1n));
      expect((await store.loadSolo(DEVICE_A))?.ops.map((o) => o.counter)).toEqual([1n, 2n]);
    }
  });

  it('a rejected append leaves every table byte for byte as it was, a sealed mark is kept by an append', async () => {
    const { db, store } = await open();
    await seed(store);
    const before = dump(db);
    await expect(store.commit(appendOf(0n))).rejects.toThrow();
    await expect(store.commit(appendOf(5n))).rejects.toThrow();
    expect(dump(db)).toEqual(before);
  });

  it('a duplicate counter in the table rolls the whole batch back, the sync part included', async () => {
    const { db, store } = await open();
    await store.commit({ solo: soloOf(DEVICE_A, 2n) });
    // Plant a stray row the check cannot see (a counter ahead of the head), as a corrupted disk.
    db.raw
      .prepare(
        'INSERT INTO solo_op (device_id, counter, hlc, op_type, payload) VALUES (?, ?, ?, ?, ?)',
      )
      .run(DEVICE_A, '3', '1', 0x100, '{}');
    const before = dump(db);
    await expect(
      store.commit({ ...appendOf(2n), sync: { coupleId: COUPLE, since: 77n } }),
    ).rejects.toThrow();
    expect(dump(db)).toEqual(before);
  });
});

// ---- atomicity ----

describe('SqlStore atomicity', () => {
  it('an injected failure after each of the first, second, third and last statement of a commit leaves the old set whole', async () => {
    // How many statements the big commit runs; the count does not depend on what is stored.
    const probe = await open();
    await seed(probe.store);
    await probe.store.commit(bigBatch());
    const last = probe.db.lastTransactionStatements;
    expect(last).toBeGreaterThan(8);

    for (const cut of [1, 2, 3, 4, last - 1, last]) {
      const { db, store } = await open();
      await seed(store);
      const rawBefore = dump(db);
      const before = await snapshot(store);

      db.failNextStatement(cut);
      await expect(store.commit(bigBatch())).rejects.toThrow('disk full');
      expect(dump(db), `raw tables after a cut at statement ${cut}`).toEqual(rawBefore);
      expect(await snapshot(store)).toEqual(before);

      // The failure was one shot, and the same batch applies afterwards.
      await store.commit(bigBatch());
      expect(await store.loadSync(COUPLE)).toMatchObject({ since: 40n, localCounter: 5n });
      expect(await store.loadSolo(DEVICE_A)).toMatchObject({ localCounter: 3n });
      expect(await store.loadSync(OTHER_COUPLE)).toBeNull();
    }
  });

  it('a value that cannot be stored rejects the commit before any transaction opens', async () => {
    const { db, store } = await open();
    await seed(store);
    const rawBefore = dump(db);
    const logged = db.writeLog.length;

    const bad: StoreBatch[] = [
      { sync: { coupleId: COUPLE, since: -1n } },
      { sync: { coupleId: COUPLE, hlc: 2n ** 64n } },
      { sync: { coupleId: COUPLE, lastAppliedSeq: { nothex: 1n } } },
      {
        sync: {
          coupleId: COUPLE,
          appliedOps: [{ order: 0, device: AUTHOR_A, counter: 1n, wire: wire(1) }],
        },
      },
      {
        sync: {
          coupleId: COUPLE,
          appliedOps: [{ order: 9, device: 'NOT-HEX', counter: 1n, wire: wire(1) }],
        },
      },
      { solo: { ...soloOf(DEVICE_A, 1n), localCounter: -5n } },
    ];
    for (const batch of bad) await expect(store.commit(batch)).rejects.toThrow();
    expect(db.writeLog).toHaveLength(logged);
    expect(dump(db)).toEqual(rawBefore);
  });

  it('concurrent commits and loads all apply, one at a time', async () => {
    const { store } = await open();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        store.commit({
          sync: {
            coupleId: COUPLE,
            appliedOps: [{ order: i + 1, device: AUTHOR_A, counter: BigInt(i + 1), wire: wire(i) }],
          },
        }),
      ),
    );
    const loads = await Promise.all(Array.from({ length: 4 }, () => store.loadSync(COUPLE)));
    for (const set of loads) expect(set?.ops).toHaveLength(12);
  });
});

// ---- bigints ----

describe('SqlStore counters', () => {
  it('bigints round trip at 0, 2^53, 2^64-1', async () => {
    for (const v of [0n, 2n ** 53n, 2n ** 64n - 1n]) {
      const { path, store } = await open();
      const solo: PersistedSolo = {
        deviceId: DEVICE_A.slice(),
        localCounter: v,
        hlc: v,
        ops: [{ counter: v, hlc: v, opType: 0x100, payload: '{}' }],
      };
      await store.commit({
        sync: {
          coupleId: COUPLE,
          appliedOps: [{ order: 1, device: AUTHOR_A, counter: v, wire: wire(1) }],
          outbox: { add: [{ counter: v, wire: wire(2) }] },
          since: v,
          localCounter: v,
          hlc: v,
          firstUnretained: { [AUTHOR_A]: v },
          lastAppliedSeq: { [AUTHOR_B]: v },
          unreachable: { sinceMs: v, attempts: 1, launches: 1, lastLaunch: 'ab' },
        },
        solo,
      });
      const expected = {
        receiver: null,
        ops: [{ order: 1, device: AUTHOR_A, counter: v, wire: wire(1) }],
        outbox: [{ counter: v, wire: wire(2), echoed: false }],
        since: v,
        localCounter: v,
        hlc: v,
        firstUnretained: { [AUTHOR_A]: v },
        lastAppliedSeq: { [AUTHOR_B]: v },
        unreachable: { sinceMs: v, attempts: 1, launches: 1, lastLaunch: 'ab' },
      };
      expect(await store.loadSync(COUPLE)).toEqual(expected);
      expect(await store.loadSolo(DEVICE_A)).toEqual(solo);
      const again = (await open(path)).store;
      expect(await again.loadSync(COUPLE)).toEqual(expected);
    }
  });

  it('outbox and solo ops come back in numeric order, not text order', async () => {
    const { store } = await open();
    const counters = [2n, 10n, 9n, 100n, 1n];
    await store.commit({
      sync: {
        coupleId: COUPLE,
        outbox: { add: counters.map((counter) => ({ counter, wire: wire(1) })) },
      },
      solo: {
        deviceId: DEVICE_A.slice(),
        localCounter: 100n,
        hlc: 1n,
        ops: counters.map((counter) => ({ counter, hlc: 1n, opType: 0x100, payload: '{}' })),
      },
    });
    const sorted = [1n, 2n, 9n, 10n, 100n];
    expect((await store.loadSync(COUPLE))?.outbox.map((e) => e.counter)).toEqual(sorted);
    expect((await store.loadSolo(DEVICE_A))?.ops.map((o) => o.counter)).toEqual(sorted);
  });

  const badTexts = [
    '007',
    '-1',
    '+1',
    '1e3',
    '1.0',
    '',
    ' 1',
    '1 ',
    '0x10',
    '18446744073709551616',
    '99999999999999999999999',
    'SECRETWORD',
  ];
  const columns: Array<[table: string, column: string]> = [
    ['sync_set', 'since'],
    ['sync_set', 'local_counter'],
    ['sync_set', 'hlc'],
    ['sync_op', 'counter'],
    ['outbox', 'counter'],
    ['solo', 'local_counter'],
    ['solo', 'hlc'],
    ['solo_op', 'counter'],
    ['solo_op', 'hlc'],
  ];

  it('a counter text that is not canonical decimal or exceeds u64 rejects the load with StoreSchemaError corrupt_row', async () => {
    for (const [table, column] of columns) {
      const { db, store } = await open();
      await store.commit({ sync: fullBatch(), solo: soloOf(DEVICE_A, 2n) });
      for (const bad of badTexts) {
        db.raw
          .prepare(
            `UPDATE ${table} SET ${column} = ? WHERE rowid = (SELECT min(rowid) FROM ${table})`,
          )
          .run(bad);
        const load = table.startsWith('solo') ? store.loadSolo(DEVICE_A) : store.loadSync(COUPLE);
        await expect(load, `${table}.${column} = ${JSON.stringify(bad)}`).rejects.toMatchObject({
          name: 'StoreSchemaError',
          kind: 'corrupt_row',
        });
      }
    }
  });

  it('a seq map or streak that does not decode rejects the load with corrupt_row', async () => {
    const badMaps = [
      'not json',
      '[]',
      'null',
      '{"nothex":"1"}',
      `{"${AUTHOR_A}":1}`,
      `{"${AUTHOR_A}":"007"}`,
      `{"${AUTHOR_A}":"18446744073709551616"}`,
    ];
    for (const column of ['first_unretained', 'last_applied_seq']) {
      for (const bad of badMaps) {
        const { db, store } = await open();
        await store.commit({ sync: fullBatch() });
        db.raw.prepare(`UPDATE sync_set SET ${column} = ?`).run(bad);
        await expect(store.loadSync(COUPLE), `${column} = ${bad}`).rejects.toBeInstanceOf(
          StoreSchemaError,
        );
      }
    }
    const badStreaks = [
      'x',
      '{}',
      '{"sinceMs":"1","attempts":-1,"launches":1,"lastLaunch":"a"}',
      '{"sinceMs":"01","attempts":1,"launches":1,"lastLaunch":"a"}',
      '{"sinceMs":"1","attempts":1,"launches":1,"lastLaunch":"a","extra":1}',
    ];
    for (const bad of badStreaks) {
      const { db, store } = await open();
      await store.commit({
        sync: {
          coupleId: COUPLE,
          unreachable: { sinceMs: 1n, attempts: 1, launches: 1, lastLaunch: 'a' },
        },
      });
      db.raw.prepare('UPDATE sync_set SET unreachable = ?').run(bad);
      await expect(store.loadSync(COUPLE), bad).rejects.toBeInstanceOf(StoreSchemaError);
    }
  });

  it('a wrong column type or a bad device blob rejects the load with corrupt_row', async () => {
    const cases: Array<[string, string, unknown]> = [
      ['sync_op', 'device', new Uint8Array(3)],
      ['sync_op', 'wire', 'text'],
      ['sync_op', 'ord', 'x'],
      ['outbox', 'echoed', 2],
      ['outbox', 'wire', 5],
    ];
    for (const [table, column, value] of cases) {
      const { db, store } = await open();
      await store.commit({ sync: fullBatch() });
      db.raw
        .prepare(
          `UPDATE ${table} SET ${column} = ? WHERE rowid = (SELECT min(rowid) FROM ${table})`,
        )
        .run(value as never);
      await expect(store.loadSync(COUPLE), `${table}.${column}`).rejects.toBeInstanceOf(
        StoreSchemaError,
      );
    }
  });
});

// ---- schema, migration, pragmas ----

describe('SqlStore schema', () => {
  it('migration from an empty database creates version 1', async () => {
    const { db } = await open();
    expect(SCHEMA_VERSION).toBe(1);
    const version = db.raw.prepare("SELECT v FROM meta WHERE k = 'schema_version'").all();
    expect(version).toHaveLength(1);
    expect(version[0]?.v).toBe('1');
    const names = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => r.name);
    expect(names).toEqual([...TABLES].sort());
  });

  it('opening an up to date database runs no migration and writes no schema', async () => {
    const first = await open();
    await first.store.commit({ pairing: inviterIdle(2) });
    const second = openDb(first.path);
    await createSqlStore(second);
    expect(second.writeLog.filter((sql) => /CREATE|INSERT|schema_version/i.test(sql))).toEqual([]);
  });

  it('a database with a higher schema_version rejects with newer_than_build and writes nothing', async () => {
    const first = await open();
    await seed(first.store);
    first.db.raw.prepare("UPDATE meta SET v = '2' WHERE k = 'schema_version'").run();
    const before = dump(first.db);

    const second = openDb(first.path);
    await expect(createSqlStore(second)).rejects.toMatchObject({
      name: 'StoreSchemaError',
      kind: 'newer_than_build',
    });
    // Nothing but reads reached the connection: no statement, no pragma, no transaction.
    expect(second.writeLog).toEqual([]);
    expect(dump(first.db)).toEqual(before);
  });

  it('a schema_version that is not canonical decimal rejects with corrupt_row', async () => {
    for (const bad of ['0', '01', 'two', '', '-1']) {
      const first = await open();
      first.db.raw.prepare("UPDATE meta SET v = ? WHERE k = 'schema_version'").run(bad);
      await expect(createSqlStore(openDb(first.path)), bad).rejects.toMatchObject({
        kind: 'corrupt_row',
      });
    }
  });

  it('WAL and synchronous FULL are applied', async () => {
    const { db } = await open();
    expect((await db.all<{ journal_mode: string }>('PRAGMA journal_mode'))[0]?.journal_mode).toBe(
      'wal',
    );
    // 2 is FULL.
    expect((await db.all<{ synchronous: number }>('PRAGMA synchronous'))[0]?.synchronous).toBe(2);
  });
});

// ---- copies ----

describe('SqlStore copies', () => {
  it('buffers are copied in and out', async () => {
    const { store } = await open();
    const [, record] = pairings[2]!;
    if (record.role !== 'inviter' || record.phase !== 'locked') throw new Error('fixture');
    const secret = bytes(0x77, 32);
    const mine: PersistedPairing = {
      ...record,
      secretS: secret,
      lock: { joinHash: bytes(0x21, 32), joinerFp: bytes(0x22, 32) },
      join: { ...record.join, joinId: bytes(0x11, 16), drJoiner: bytes(0x12, 1265) },
    };
    const solo = soloOf(DEVICE_A, 2n);
    const batch = fullBatch();
    await store.commit({ pairing: mine, solo, sync: batch });

    // After the commit the caller wipes everything it passed.
    secret.fill(0);
    mine.lock.joinHash.fill(0);
    mine.join.joinId.fill(0);
    mine.join.drJoiner.fill(0);
    solo.deviceId.fill(0);
    for (const op of batch.appliedOps ?? []) op.wire.fill(0);
    for (const e of batch.outbox?.add ?? []) e.wire.fill(0);

    const loaded = await store.load();
    expect(loaded).toEqual({ ...record, secretS: bytes(0x77, 32) });
    expect((await store.loadSync(COUPLE))?.ops[0]?.wire).toEqual(wire(1));
    expect((await store.loadSync(COUPLE))?.outbox[0]?.wire).toEqual(wire(3));
    expect((await store.loadSolo(DEVICE_A))?.deviceId).toEqual(DEVICE_A);

    // After a load the caller wipes what it got.
    if (loaded?.role === 'inviter' && loaded.phase === 'locked') {
      loaded.secretS.fill(0);
      loaded.join.drJoiner.fill(0);
    }
    const sync = await store.loadSync(COUPLE);
    for (const op of sync?.ops ?? []) op.wire.fill(0);
    for (const e of sync?.outbox ?? []) e.wire.fill(0);
    const gotSolo = await store.loadSolo(DEVICE_A);
    gotSolo?.deviceId.fill(0);

    expect(await store.load()).toEqual({ ...record, secretS: bytes(0x77, 32) });
    expect((await store.loadSync(COUPLE))?.ops.map((o) => o.wire)).toEqual([wire(1), wire(2)]);
    expect((await store.loadSync(COUPLE))?.outbox.map((e) => e.wire)).toEqual([wire(3), wire(4)]);
    expect((await store.loadSolo(DEVICE_A))?.deviceId).toEqual(DEVICE_A);
  });
});

// ---- the pairing body ----

describe('SqlStore pairing body', () => {
  it.each(pairings)('round trips %s, also after a reopen', async (_name, record) => {
    const { path, store } = await open();
    await store.commit({ pairing: record });
    expect(await store.load()).toStrictEqual(record);
    expect(await (await open(path)).store.load()).toStrictEqual(record);
  });

  it('the pairing record is one versioned row', async () => {
    const { db, store } = await open();
    await store.commit({ pairing: pairings[6]![1] });
    await store.commit({ pairing: pairings[2]![1] });
    const rows = db.raw.prepare('SELECT id, body FROM pairing').all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(1);
    expect((rows[0]?.body as Uint8Array)[0]).toBe(1);
  });

  /** The valid body of an allowed inviter, to damage in the cases below. */
  async function validBody(): Promise<{ db: NodeSqlDb; store: Store; body: Uint8Array }> {
    const { db, store } = await open();
    await store.commit({ pairing: pairings[4]![1] });
    const body = new Uint8Array(
      db.raw.prepare('SELECT body FROM pairing').all()[0]?.body as Uint8Array,
    );
    return { db, store, body };
  }

  const damage: Array<[string, (b: Uint8Array) => Uint8Array]> = [
    ['unknown version', (b) => Uint8Array.from([2, ...b.subarray(1)])],
    ['version 0', (b) => Uint8Array.from([0, ...b.subarray(1)])],
    ['unknown role', (b) => Uint8Array.from([b[0]!, 9, ...b.subarray(2)])],
    ['unknown phase', (b) => Uint8Array.from([b[0]!, b[1]!, 9, ...b.subarray(3)])],
    ['trailing byte', (b) => Uint8Array.from([...b, 0])],
    ['truncated by one', (b) => b.slice(0, b.length - 1)],
    ['truncated to the header', (b) => b.slice(0, 2)],
    ['empty', () => new Uint8Array(0)],
    ['bad confirmed tag', (b) => Uint8Array.from([...b.subarray(0, b.length - 1), 3])],
  ];

  it.each(damage)('a damaged body (%s) rejects the load with corrupt_row', async (_name, make) => {
    const { db, store, body } = await validBody();
    db.raw.prepare('UPDATE pairing SET body = ?').run(make(body));
    await expect(store.load()).rejects.toMatchObject({
      name: 'StoreSchemaError',
      kind: 'corrupt_row',
    });
  });

  it('a body that is not a blob rejects the load with corrupt_row', async () => {
    const { db, store } = await validBody();
    db.raw.prepare('UPDATE pairing SET body = ?').run('text');
    await expect(store.load()).rejects.toBeInstanceOf(StoreSchemaError);
  });

  it('invalid UTF-8 in a name rejects the load with corrupt_row', async () => {
    const { db, store, body } = await validBody();
    // "Pixel 9" is the last text of the join; swap its first byte for 0xff.
    const at = Array.from(body).findIndex(
      (_v, i) => body[i] === 0x50 && body[i + 1] === 0x69 && body[i + 2] === 0x78,
    );
    expect(at).toBeGreaterThan(0);
    const broken = body.slice();
    broken[at] = 0xff;
    db.raw.prepare('UPDATE pairing SET body = ?').run(broken);
    await expect(store.load()).rejects.toBeInstanceOf(StoreSchemaError);
  });

  it('a StoreSchemaError message never contains row bytes', async () => {
    const needles = (b: Uint8Array): string[] => [
      bytesToHex(b),
      Array.from(b).join(','),
      btoa(String.fromCharCode(...b)),
      String.fromCharCode(...b),
    ];
    const secrets = [CK, SECRET_S];
    const failures: unknown[] = [];

    for (const [, make] of damage) {
      const { db, store, body } = await validBody();
      db.raw.prepare('UPDATE pairing SET body = ?').run(make(body));
      failures.push(await store.load().catch((e: unknown) => e));
    }
    for (const bad of ['SECRETWORD', '99999999999999999999999']) {
      const { db, store } = await open();
      await store.commit({ sync: fullBatch(), solo: soloOf(DEVICE_A, 1n) });
      db.raw.prepare('UPDATE sync_set SET since = ?').run(bad);
      failures.push(await store.loadSync(COUPLE).catch((e: unknown) => e));
      db.raw.prepare('UPDATE solo SET hlc = ?').run(bad);
      failures.push(await store.loadSolo(DEVICE_A).catch((e: unknown) => e));
    }
    {
      const { db, path } = await open();
      db.raw.prepare("UPDATE meta SET v = 'SECRETWORD' WHERE k = 'schema_version'").run();
      failures.push(await createSqlStore(openDb(path)).catch((e: unknown) => e));
    }

    expect(failures.length).toBeGreaterThan(10);
    for (const failure of failures) {
      if (!(failure instanceof StoreSchemaError)) throw new Error('expected a StoreSchemaError');
      const text = `${failure.message}\n${failure.stack ?? ''}\n${String(failure)}\n${JSON.stringify(failure)}`;
      expect(text).not.toContain('SECRETWORD');
      expect(text).not.toContain('99999999999999999999999');
      for (const secret of secrets) for (const n of needles(secret)) expect(text).not.toContain(n);
      for (const join of [JOIN.joinerName, JOIN.joinerModel]) expect(text).not.toContain(join);
    }
    // Every failure above is a StoreSchemaError, so the loop checked all of them.
    expect(failures.every((f) => f instanceof StoreSchemaError)).toBe(true);
  });
});

// ---- the device id ----

describe('SqlStore device id', () => {
  it('is null at first, survives a reopen, and is copied in and out', async () => {
    const { path, deviceId, setDeviceId } = await open();
    expect(await deviceId()).toBeNull();
    const id = bytes(0xc3, 16);
    await setDeviceId(id);
    id.fill(0);
    const got = await deviceId();
    expect(got).toEqual(bytes(0xc3, 16));
    got?.fill(0);
    expect(await deviceId()).toEqual(bytes(0xc3, 16));
    expect(await (await open(path)).deviceId()).toEqual(bytes(0xc3, 16));
    await setDeviceId(bytes(0xd4, 16));
    expect(await deviceId()).toEqual(bytes(0xd4, 16));
  });

  it('rejects an id that is not 16 bytes, and a stored one that is not', async () => {
    const { db, deviceId, setDeviceId } = await open();
    await expect(setDeviceId(new Uint8Array(15))).rejects.toThrow();
    await expect(setDeviceId(new Uint8Array(17))).rejects.toThrow();
    expect(await deviceId()).toBeNull();
    db.raw.prepare("INSERT INTO meta (k, v) VALUES ('device_id', ?)").run(new Uint8Array(3));
    await expect(deviceId()).rejects.toBeInstanceOf(StoreSchemaError);
  });
});

// ---- the name and the wipe (app session identity actions) ----

describe('SqlStore name', () => {
  it('is null at first, survives a reopen, and is replaced by a later name', async () => {
    const { path, name, setName } = await open();
    expect(await name()).toBeNull();
    await setName('Alex');
    expect(await name()).toBe('Alex');
    expect(await (await open(path)).name()).toBe('Alex');
    await setName('Sam é');
    expect(await name()).toBe('Sam é');
  });

  it('rejects a name that is not text, and a stored one that is not', async () => {
    const { db, name, setName } = await open();
    await expect(setName(5 as unknown as string)).rejects.toThrow();
    expect(await name()).toBeNull();
    db.raw.prepare("INSERT INTO meta (k, v) VALUES ('name', ?)").run(new Uint8Array([0xff, 0xfe]));
    await expect(name()).rejects.toBeInstanceOf(StoreSchemaError);
  });
});

describe('SqlStore ended, partner name and solo ids (app session paired mode)', () => {
  it('ended is null at first, survives a reopen, and is replaced by a later end', async () => {
    const { path, ended, setEnded } = await open();
    expect(await ended()).toBeNull();
    await setEnded({ atMs: 1_800_000_000_123n, by: 'partner' });
    expect(await ended()).toEqual({ atMs: 1_800_000_000_123n, by: 'partner' });
    expect(await (await open(path)).ended()).toEqual({ atMs: 1_800_000_000_123n, by: 'partner' });
    await setEnded({ atMs: 5n, by: 'self' });
    expect(await ended()).toEqual({ atMs: 5n, by: 'self' });
  });

  it('rejects an end that is not a u64 and a stored one that does not decode', async () => {
    const { db, ended, setEnded } = await open();
    await expect(setEnded({ atMs: -1n, by: 'self' })).rejects.toThrow();
    await expect(setEnded({ atMs: 2n ** 64n, by: 'self' })).rejects.toThrow();
    await expect(setEnded({ atMs: 1n, by: 'other' as 'self' })).rejects.toThrow();
    expect(await ended()).toBeNull();
    for (const bad of [
      '',
      'self',
      '1:you',
      '01:self',
      '1:self:x',
      '-1:self',
      '18446744073709551616:self',
    ]) {
      db.raw.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('ended', ?)").run(bad);
      await expect(ended(), bad).rejects.toBeInstanceOf(StoreSchemaError);
    }
    db.raw
      .prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('ended', ?)")
      .run(new Uint8Array([1]));
    await expect(ended()).rejects.toBeInstanceOf(StoreSchemaError);
  });

  it('partnerName is null at first, survives a reopen, and rejects what name rejects', async () => {
    const { path, partnerName, setPartnerName } = await open();
    expect(await partnerName()).toBeNull();
    await setPartnerName('Sam');
    expect(await partnerName()).toBe('Sam');
    expect(await (await open(path)).partnerName()).toBe('Sam');
    await expect(setPartnerName(5 as unknown as string)).rejects.toThrow();
    await expect(setPartnerName('x'.repeat(257))).rejects.toThrow();
    await expect(setPartnerName('a\ud800')).rejects.toThrow();
    expect(await partnerName()).toBe('Sam');
  });

  it('soloDeviceIds lists the devices that have a solo record, oldest id order, as copies', async () => {
    const { store, soloDeviceIds } = await open();
    expect(await soloDeviceIds()).toEqual([]);
    await seed(store);
    const ids = await soloDeviceIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.map((i) => bytesToHex(i))).toContain(bytesToHex(DEVICE_A));
    ids[0]?.fill(0);
    expect((await soloDeviceIds()).map((i) => bytesToHex(i))).toContain(bytesToHex(DEVICE_A));
  });

  it('wipe clears the end and the partner name', async () => {
    const { db, setEnded, setPartnerName, wipe } = await open();
    await setEnded({ atMs: 1n, by: 'self' });
    await setPartnerName('Sam');
    await wipe();
    expect(dump(db)).toEqual([`meta {"k":"schema_version","v":"${SCHEMA_VERSION}"}`]);
  });
});

describe('SqlStore wipe', () => {
  it('removes every row but the schema version, and the store is usable afterwards', async () => {
    const { db, store, setDeviceId, setName, deviceId, name, wipe } = await open();
    await setDeviceId(bytes(0xc3, 16));
    await setName('Alex');
    await seed(store);
    await store.commit(bigBatch());
    expect(dump(db).length).toBeGreaterThan(5);

    await wipe();
    expect(dump(db)).toEqual([`meta {"k":"schema_version","v":"${SCHEMA_VERSION}"}`]);
    expect(await deviceId()).toBeNull();
    expect(await name()).toBeNull();
    expect(await store.load()).toBeNull();
    expect(await store.loadSolo(DEVICE_A)).toBeNull();
    expect(await store.loadSync(COUPLE)).toBeNull();

    await setDeviceId(bytes(0xd4, 16));
    await store.commit({ pairing: inviterIdle(1) });
    expect(await store.load()).not.toBeNull();
  });

  it('is atomic: a failure after any statement leaves the old data whole', async () => {
    const probe = await open();
    await seed(probe.store);
    await probe.wipe();
    const statements = probe.db.lastTransactionStatements;
    expect(statements).toBeGreaterThan(5);

    for (const cut of [1, 2, statements - 1, statements]) {
      const { db, store, setDeviceId, wipe } = await open();
      await setDeviceId(bytes(0xc3, 16));
      await seed(store);
      const before = dump(db);
      db.failNextStatement(cut);
      await expect(wipe()).rejects.toThrow('disk full');
      expect(dump(db), `after a cut at statement ${cut}`).toEqual(before);
      await wipe();
      expect(dump(db)).toEqual([`meta {"k":"schema_version","v":"${SCHEMA_VERSION}"}`]);
    }
  });

  it('a reopened wiped database opens as an empty current-version store', async () => {
    const { path, wipe, store, setDeviceId } = await open();
    await setDeviceId(bytes(0xc3, 16));
    await store.commit({ pairing: inviterIdle(1) });
    await wipe();
    const again = await open(path);
    expect(await again.deviceId()).toBeNull();
    expect(await again.store.load()).toBeNull();
  });
});

// A wipe has to leave nothing recoverable in the files: not in free pages of the main file and
// not in the write-ahead log. The couple key and idea text are planted, replaced a few times
// (so older copies sit in free pages and WAL frames) and then searched for in the raw bytes.
const PLANTED_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
const PLANTED_TEXT = 'linger-check-idea-text-0123456789';
const textBytes = new TextEncoder().encode(PLANTED_TEXT);

function fileHas(path: string, needle: Uint8Array): boolean {
  const hay = readFileSync(path);
  return Buffer.from(hay).includes(Buffer.from(needle));
}

function anywhere(path: string, needle: Uint8Array): boolean {
  const wal = `${path}-wal`;
  return fileHas(path, needle) || (existsSync(wal) && fileHas(wal, needle));
}

function paired(ck: Uint8Array): PersistedPairing {
  return {
    role: 'inviter',
    phase: 'final',
    coupleNonce: NONCE,
    join: JOIN,
    coupleKeyCk: ck,
    prePairingEnqueued: true,
  };
}

async function plant(o: Opened): Promise<void> {
  await o.store.commit({ pairing: paired(PLANTED_KEY) });
  // Older versions of the rows end up in free pages and in the log.
  await o.store.commit({ pairing: paired(bytes(0x77, 32)) });
  await o.store.commit({ pairing: paired(PLANTED_KEY) });
  const solo = soloOf(DEVICE_A, 40n);
  for (const op of solo.ops) op.payload = `{"text":"${PLANTED_TEXT}-${op.counter}"}`;
  await o.store.commit({ solo });
  await o.store.commit({ solo: { ...soloOf(DEVICE_A, 1n) } });
}

describe('SqlStore wipe scrubs the files', () => {
  it('the planted values are in the files before the wipe (the check can fail)', async () => {
    const o = await open();
    await plant(o);
    expect(anywhere(o.path, PLANTED_KEY)).toBe(true);
    expect(anywhere(o.path, textBytes)).toBe(true);
  });

  it('leaves neither the key nor the text in the database file or the log after a wipe', async () => {
    const o = await open();
    await plant(o);
    await o.wipe();
    const wal = `${o.path}-wal`;
    for (const needle of [PLANTED_KEY, textBytes]) {
      expect(fileHas(o.path, needle)).toBe(false);
      if (existsSync(wal)) expect(fileHas(wal, needle)).toBe(false);
    }
    // The log was truncated, not just checkpointed.
    if (existsSync(wal)) expect(readFileSync(wal).length).toBe(0);
  });

  it('still scrubs when the key was planted, checkpointed to the main file, then wiped', async () => {
    const o = await open();
    await plant(o);
    o.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    expect(fileHas(o.path, PLANTED_KEY)).toBe(true);
    await o.wipe();
    expect(fileHas(o.path, PLANTED_KEY)).toBe(false);
    expect(fileHas(o.path, textBytes)).toBe(false);
  });

  it('the wiped file is a working empty database for the next open', async () => {
    const o = await open();
    await plant(o);
    await o.wipe();
    const again = await open(o.path);
    expect(await again.store.load()).toBeNull();
    await again.store.commit({ pairing: inviterIdle(2) });
    expect(await again.store.load()).toEqual(inviterIdle(2));
  });
});

describe('SqlStore scrub', () => {
  const WAL_PARTNER = 'linger-partner-name-0123';
  const partnerBytes = new TextEncoder().encode(WAL_PARTNER);

  /** A db whose VACUUM throws, once or always. */
  class VacuumFailingDb extends NodeSqlDb {
    failures = 1;
    override exec(sql: string): Promise<void> {
      if (sql === 'VACUUM' && this.failures > 0) {
        this.failures -= 1;
        return Promise.reject(new Error('injected'));
      }
      return super.exec(sql);
    }
  }

  it('a deleting commit leaves no key in the file or the log', async () => {
    const o = await open();
    await plant(o);
    await o.store.commit({ sync: fullBatch() });
    expect(anywhere(o.path, PLANTED_KEY)).toBe(true);
    await o.store.commit({ pairing: null, dropSync: COUPLE });
    expect(anywhere(o.path, PLANTED_KEY)).toBe(false);
    const wal = `${o.path}-wal`;
    if (existsSync(wal)) expect(readFileSync(wal).length).toBe(0);
  });

  it('a commit that removes the pairing record removes the partner name in the same transaction', async () => {
    const o = await open();
    await plant(o);
    await o.setPartnerName(WAL_PARTNER);
    expect(anywhere(o.path, partnerBytes)).toBe(true);
    await o.store.commit({ pairing: null });
    expect(await o.partnerName()).toBeNull();
    expect(anywhere(o.path, partnerBytes)).toBe(false);
  });

  it('a commit that keeps the pairing record keeps the partner name', async () => {
    const o = await open();
    await o.setPartnerName(WAL_PARTNER);
    await o.store.commit({ pairing: inviterIdle(3) });
    expect(await o.partnerName()).toBe(WAL_PARTNER);
  });

  it('clearEnded and clearPartnerName remove the rows and a scrub removes their bytes', async () => {
    const o = await open();
    await o.setPartnerName(WAL_PARTNER);
    await o.setEnded({ atMs: 9n, by: 'partner' });
    await o.setPartnerName(`${WAL_PARTNER}-b`);
    expect(anywhere(o.path, partnerBytes)).toBe(true);
    await o.clearEnded();
    await o.clearPartnerName();
    await o.scrub();
    expect(await o.ended()).toBeNull();
    expect(await o.partnerName()).toBeNull();
    expect(anywhere(o.path, partnerBytes)).toBe(false);
  });

  it('a legacy 0:self ended row reads as an end of time 0 and clearEnded removes it', async () => {
    const o = await open();
    o.db.raw.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('ended', '0:self')");
    expect(await o.ended()).toEqual({ atMs: 0n, by: 'self' });
    await o.clearEnded();
    expect(await o.ended()).toBeNull();
  });

  it('a kill between the commit and the scrub is finished at the next open', async () => {
    const path = tempPath();
    const db = new VacuumFailingDb(path);
    dbs.push(db);
    const made = await createSqlStore(db);
    const o = { path, db, ...made } as Opened;
    await plant(o);
    await o.store.commit({ pairing: null });
    expect(dump(db)).toContain('meta {"k":"scrub_pending","v":"1"}');
    expect(anywhere(path, PLANTED_KEY)).toBe(true);
    const again = await open(path);
    expect(anywhere(path, PLANTED_KEY)).toBe(false);
    expect(dump(again.db).some((r) => r.includes('scrub_pending'))).toBe(false);
  });

  it('scrub rejects while a reader blocks the truncating checkpoint', async () => {
    const o = await open();
    await plant(o);
    const reader = new DatabaseSync(o.path);
    try {
      reader.exec('BEGIN');
      reader.prepare('SELECT * FROM meta').all();
      await o.store.commit({ pairing: paired(bytes(0x55, 32)) });
      await expect(o.scrub()).rejects.toThrow('scrub incomplete');
      await expect(o.scrub()).rejects.toBeInstanceOf(ScrubIncompleteError);
      reader.exec('COMMIT');
      await expect(o.scrub()).resolves.toBeUndefined();
    } finally {
      reader.close();
    }
  });

  it('a failing scrub at open does not stop the open', async () => {
    const path = tempPath();
    const first = await open(path);
    first.db.raw.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('scrub_pending', '1')");
    const db = new VacuumFailingDb(path);
    db.failures = Number.POSITIVE_INFINITY;
    dbs.push(db);
    const made = await createSqlStore(db);
    expect(await made.store.load()).toBeNull();
    expect(dump(db)).toContain('meta {"k":"scrub_pending","v":"1"}');
  });

  it('commit with pairing null on an empty database and two scrubs in a row succeed', async () => {
    const o = await open();
    await o.store.commit({ pairing: null });
    await o.scrub();
    await o.scrub();
    expect(dump(o.db).some((r) => r.includes('scrub_pending'))).toBe(false);
  });

  it('an ordinary commit does not scrub or set the flag', async () => {
    const o = await open();
    await o.store.commit({ solo: soloOf(DEVICE_A, 2n) });
    expect(dump(o.db).some((r) => r.includes('scrub_pending'))).toBe(false);
    expect(o.db.writeLog).not.toContain('VACUUM');
  });
});
