// Test support for the AppSession tests: a fake platform (every port the session needs), a
// `node:sqlite` SqlDb, and builders for the identity and pairing states of design 6.10.
//
// Reaching into core's test helpers by relative path is deliberate: the app's Jest transforms them
// like any other source, and they do not import Vitest. `node:sqlite` is not typed in the app
// package, so the adapter below is a local copy with a loose type for it.

import type { DeviceRecord, Keys, SecretVault, SqlDb, SqlParam, SqlTx } from '@buridan/core';
import {
  HlcClock,
  OP,
  coupleIdOf,
  createDeviceKeys,
  createPrePairingOutbox,
  createSoloWriter,
  createSqlStore,
  deviceIdOf,
  encodeDR,
  makeDeviceRecord,
} from '@buridan/core';
import type {
  Clock,
  Random,
  RelayHttp,
  Scheduler,
  SyncCloseReason,
  SyncTransport,
  Timer,
} from '@buridan/core';
import type { OpDraft } from '@buridan/core';
import { FakeRelayHttp } from '../../../core/test/sync/fake-relay-http';
import { FakeNet, FakeScheduler } from '../../../core/test/sync/fake-socket';
import { FakeVault } from '../../../core/test/sync/fake-vault';
import type { Platform } from '../../src/runtime/platform/compose';
import type { RuntimeConfig } from '../../src/runtime/config';

type RawDb = {
  exec(sql: string): void;
  prepare(sql: string): { run(...p: unknown[]): unknown; all(...p: unknown[]): unknown[] };
  close(): void;
};

/** Blobs come back as a Uint8Array of this realm (the engine's own class is another realm's). */
function normalize<T>(row: T): T {
  if (typeof row !== 'object' || row === null) return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    out[k] = ArrayBuffer.isView(v)
      ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice()
      : v;
  }
  return out as T;
}

/** A `SqlDb` over `node:sqlite` with one injectable failure, as core's test adapter does. */
export class NodeSqlDb implements SqlDb {
  readonly raw: RawDb;
  /** Every `run`, `exec` and `transaction`, in order. */
  readonly writeLog: string[] = [];
  /** Every call that crosses the bridge on a phone: run, all, exec, and BEGIN plus COMMIT. */
  statements = 0;
  /** Rows the queries returned: what a full read of the solo record costs on top of its statements. */
  rowsRead = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private failAt: number | null = null;

  constructor(path = ':memory:') {
    const { DatabaseSync } = jest.requireActual<{ DatabaseSync: new (p: string) => RawDb }>(
      'node:sqlite',
    );
    this.raw = new DatabaseSync(path);
  }

  failNextStatement(n: number): void {
    this.failAt = n;
  }

  private enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private runRaw(sql: string, params?: SqlParam[]): void {
    this.raw.prepare(sql).run(...(params ?? []));
  }

  private allRaw<T>(sql: string, params?: SqlParam[]): T[] {
    const rows = this.raw
      .prepare(sql)
      .all(...(params ?? []))
      .map((r) => normalize(r)) as T[];
    this.rowsRead += rows.length;
    return rows;
  }

  run(sql: string, params?: SqlParam[]): Promise<void> {
    return this.enqueue(() => {
      this.statements += 1;
      this.writeLog.push(sql);
      this.runRaw(sql, params);
    });
  }

  all<T>(sql: string, params?: SqlParam[]): Promise<T[]> {
    return this.enqueue(() => {
      this.statements += 1;
      return this.allRaw<T>(sql, params);
    });
  }

  exec(sql: string): Promise<void> {
    return this.enqueue(() => {
      this.statements += 1;
      this.writeLog.push(sql);
      this.raw.exec(sql);
    });
  }

  transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.writeLog.push('transaction');
      this.statements += 2;
      let count = 0;
      const after = (): void => {
        count += 1;
        if (this.failAt === count) {
          this.failAt = null;
          throw new Error('disk full (injected)');
        }
      };
      const tx: SqlTx = {
        run: async (sql, params) => {
          this.statements += 1;
          this.runRaw(sql, params);
          after();
        },
        all: async <R>(sql: string, params?: SqlParam[]) => {
          this.statements += 1;
          const rows = this.allRaw<R>(sql, params);
          after();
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

  /** Every row of every table as text, to compare "nothing changed". */
  dump(): string[] {
    const out: string[] = [];
    for (const table of ['meta', 'pairing', 'sync_set', 'sync_op', 'outbox', 'solo', 'solo_op']) {
      let rows: unknown[];
      try {
        rows = this.raw.prepare(`SELECT * FROM ${table}`).all();
      } catch {
        continue;
      }
      for (const row of rows) {
        out.push(
          `${table} ${JSON.stringify(row, (_k, v: unknown) =>
            ArrayBuffer.isView(v)
              ? `x${[...new Uint8Array(v.buffer, v.byteOffset, v.byteLength)].map((n) => n.toString(16).padStart(2, '0')).join('')}`
              : typeof v === 'bigint'
                ? v.toString()
                : v,
          )}`,
        );
      }
    }
    return out.sort();
  }
}

/** A Timer a test fires by hand. */
export class ManualTimer implements Timer {
  readonly armed = new Map<string, bigint>();
  private cb: ((id: string) => void) | null = null;
  set(id: string, atMs: bigint): void {
    this.armed.set(id, atMs);
  }
  cancel(id: string): void {
    this.armed.delete(id);
  }
  onFire(cb: (id: string) => void): void {
    this.cb = cb;
  }
  fire(id: string): void {
    this.armed.delete(id);
    this.cb?.(id);
  }
}

/** Deterministic bytes that differ draw to draw. A test double, not a source of randomness. */
export function counterRandom(seed = 1): Random {
  let n = seed;
  return {
    bytes(len: number): Uint8Array {
      const out = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        n = (n * 1103515245 + 12345) & 0x7fffffff;
        out[i] = (n >>> 16) & 255;
      }
      return out;
    },
  };
}

/** A SyncTransport that is never reachable: every open says `network`. */
export class OfflineSync implements SyncTransport {
  opens = 0;
  async open(): Promise<{ ok: false; reason: SyncCloseReason }> {
    this.opens += 1;
    return { ok: false, reason: { kind: 'network' } };
  }
}

export const DEV_CONFIG: RuntimeConfig = {
  relays: { 0: '', 255: 'http://localhost:8787' },
  dev: true,
  relayId: 255,
};

export const PROD_CONFIG: RuntimeConfig = { relays: { 0: '' }, dev: false, relayId: 0 };

export type Fixture = {
  vault: FakeVault;
  db: NodeSqlDb;
  http: FakeRelayHttp;
  net: FakeNet;
  scheduler: FakeScheduler;
  sync: OfflineSync;
  timers: ManualTimer[];
  /** Calls to the platform, in order: `exclude`, `open`. */
  order: string[];
  clockMs: { value: bigint };
  excludeFails: boolean;
  openFails: boolean;
  /** The phone's app state: `emit` is what React Native's AppState does. */
  appState: FakeAppState;
  platform: Platform;
};

export class FakeAppState {
  readonly listeners = new Set<(state: string) => void>();
  addEventListener(_type: 'change', listener: (state: string) => void): { remove(): void } {
    this.listeners.add(listener);
    return { remove: () => void this.listeners.delete(listener) };
  }
  emit(state: 'active' | 'inactive' | 'background'): void {
    for (const l of [...this.listeners]) l(state);
  }
}

export function makeFixture(dbPath?: string): Fixture {
  const vault = new FakeVault();
  const db = new NodeSqlDb(dbPath);
  const order: string[] = [];
  const clockMs = { value: 1_800_000_000_000n };
  const clock: Clock = { now: () => clockMs.value };
  const timers: ManualTimer[] = [];
  const http = new FakeRelayHttp();
  const net = new FakeNet();
  const scheduler = new FakeScheduler();
  const appState = new FakeAppState();
  const fx = {
    vault,
    db,
    http,
    net,
    scheduler,
    sync: new OfflineSync(),
    timers,
    order,
    clockMs,
    excludeFails: false,
    openFails: false,
    appState,
  } as Fixture;
  const random = counterRandom(7);
  const platform: Platform = {
    vault: vault as SecretVault,
    ensureBackupExcluded: async () => {
      order.push('exclude');
      if (fx.excludeFails) throw new Error('backup exclusion not applied');
    },
    openDb: async () => {
      order.push('open');
      if (fx.openFails) throw new Error('cannot open');
      return db;
    },
    random,
    clock,
    newTimer: () => {
      const t = new ManualTimer();
      timers.push(t);
      return t;
    },
    http: http as RelayHttp,
    openSocket: net.open,
    scheduler: scheduler as Scheduler,
    deviceModel: () => 'Test Phone',
    appState,
  };
  fx.platform = platform;
  return fx;
}

// ---- states of design 6.10 ----

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);

export type Identity = { deviceId: Uint8Array; signPk: Uint8Array; kemPk: Uint8Array };

/** Keys in the vault (and, with `inDb`, the device id and name in the database). */
export async function seedIdentity(
  fx: Fixture,
  p: { name?: string; inDb?: boolean; n?: number } = {},
): Promise<Identity> {
  const keys = createDeviceKeys(fx.vault, 'device');
  const { signPk, kemPk } = await keys.generateDevice({
    sign: seed(p.n ?? 1),
    kem: seed((p.n ?? 1) + 50),
  });
  const deviceId = deviceIdOf(signPk);
  if (p.inDb !== false) {
    const sql = await createSqlStore(fx.db);
    await sql.setName(p.name ?? 'Alex');
    await sql.setDeviceId(deviceId);
  }
  fx.vault.calls.length = 0;
  return { deviceId, signPk, kemPk };
}

export const draft = (n: number, name = `idea ${n}`): OpDraft => ({
  type: OP.IDEA_CREATE,
  payload: { kind: 'eat', fields: { name } },
  hlc: (1_800_000_000_000n + BigInt(n)) << 16n,
});

/** Solo ideas written directly through core's solo writer, as a previous run would have. */
export async function seedSoloOps(fx: Fixture, id: Identity, count: number): Promise<void> {
  const { store } = await createSqlStore(fx.db);
  const writer = createSoloWriter({ store }, { deviceId: id.deviceId });
  for (let i = 1; i <= count; i++) {
    const r = await writer.write(draft(i));
    if (!r.ok) throw new Error('seed write failed');
  }
}

export type Partner = { keys: Keys; dr: DeviceRecord };

export async function makePartner(n = 40, slot: 0 | 1 = 1): Promise<Partner> {
  const vault = new FakeVault();
  const keys = createDeviceKeys(vault, 'device');
  const { signPk, kemPk } = await keys.generateDevice({ sign: seed(n), kem: seed(n + 50) });
  return { keys, dr: makeDeviceRecord({ slot, signPk, kemPk }) };
}

export const COUPLE_NONCE = seed(77);
export const CK = seed(99);

/**
 * An inviter that paired: its solo ops sealed into the couple's outbox, the sync set created, and
 * the pairing record `final` with the pre-pairing ops enqueued.
 */
export async function seedPairedInviter(
  fx: Fixture,
  id: Identity,
  partner: Partner,
): Promise<{ coupleId: Uint8Array }> {
  const { store } = await createSqlStore(fx.db);
  const keys = createDeviceKeys(fx.vault, 'device');
  const selfRecord = makeDeviceRecord({ slot: 0, signPk: id.signPk, kemPk: id.kemPk });
  const coupleId = coupleIdOf(COUPLE_NONCE);
  const outbox = createPrePairingOutbox(
    { keys, clock: fx.platform.clock, random: fx.platform.random, store },
    { selfRecord, hlc: new HlcClock(0n) },
  );
  await outbox.enqueuePrePairing({
    coupleId,
    coupleKey: CK.slice(),
    deviceAddFor: partner.dr,
  });
  const join = {
    joinId: new Uint8Array(16).fill(1),
    drJoiner: encodeDR(partner.dr),
    nameNonce: new Uint8Array(24).fill(2),
    nameCt: new Uint8Array(32).fill(3),
    mac: new Uint8Array(32).fill(4),
    sigJoin: new Uint8Array(64).fill(5),
    joinerName: 'Sam',
    joinerModel: 'Phone',
  };
  await store.commit({
    pairing: {
      role: 'inviter',
      phase: 'final',
      coupleNonce: COUPLE_NONCE.slice(),
      join,
      coupleKeyCk: CK.slice(),
      prePairingEnqueued: true,
    },
  });
  fx.vault.calls.length = 0;
  return { coupleId };
}

/**
 * A joiner whose pairing is final: the record is stored and the new identity waits in the staged
 * slot. The database still names the old device id (call `seedIdentity` first for that).
 */
export async function seedStagedJoiner(
  fx: Fixture,
  n = 61,
): Promise<{ stagedDeviceId: Uint8Array; stagedSignPk: Uint8Array; creator: Partner }> {
  const creator = await makePartner(70, 0);
  const staged = createDeviceKeys(fx.vault, 'staged');
  const { signPk } = await staged.generateDevice({ sign: seed(n), kem: seed(n + 50) });
  const { store } = await createSqlStore(fx.db);
  await store.commit({
    pairing: {
      role: 'joiner',
      phase: 'final',
      coupleId: coupleIdOf(COUPLE_NONCE),
      coupleNonce: COUPLE_NONCE.slice(),
      epoch: 0,
      coupleKeyCk1: CK.slice(),
      roster: [{ dr: creator.dr, status: 0, finalCounter: 0n, authority: 0 }],
    },
  });
  fx.vault.calls.length = 0;
  return { stagedDeviceId: deviceIdOf(signPk), stagedSignPk: signPk, creator };
}
