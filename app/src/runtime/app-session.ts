// The AppSession: one object over boot, identity, the solo writer and the sync client (app-runtime
// design 6.8 and 6.10). Screens talk to it and never to keys, the vault or the database.
//
// Rules that hold everywhere in this file:
//   - Every session-level transition and every write runs on one serial queue, so a wipe never
//     overlaps a write and a retry never overlaps a boot.
//   - A state that is not `normal` never starts a sync client and never writes. `lost_keys`,
//     `mismatch`, `keys_unreadable`, `db_unreadable` and `update_needed` show what the database
//     holds (when it can be read) and refuse every write with `read_only`.
//   - An unreadable vault wipes nothing and offers no fresh start until three retries failed.
//   - `last-couple` is written at pairing (the pairing session), never here.
//   - No message, log or error here carries a seed, a key, a couple id or a path.

import {
  DraftWriter,
  HlcClock,
  coupleIdOf,
  createDeviceKeys,
  createRelayTransport,
  createSoloWriter,
  createState,
  createSyncClient,
  decodeReceiverState,
  deviceIdOf,
  initialSyncForJoiner,
  modelFromSolo,
  reapplyUnknown,
  relayConfigFor,
} from '@buridan/core';
import type {
  Keys,
  ModelState,
  OpDraft,
  PersistedPairing,
  RelayConfig,
  RosterEntry,
  SoloWriteResult,
  SoloWriter,
  SqlStore,
  SyncClient,
  SyncTransport,
  WriteResult,
} from '@buridan/core';
import { classifyNow, hexOf, openStore } from './boot';
import type { BootState, Classified, Mode } from './boot';
import type { RuntimeConfig } from './config';
import type { Platform } from './platform/compose';

export type { BootState, Mode } from './boot';
export type { RuntimeConfig } from './config';

export type AppWriteResult = WriteResult | SoloWriteResult | { ok: false; reason: 'read_only' };

export interface AppSession {
  readonly mode: Mode;
  readonly boot: BootState;
  model(): ModelState;
  self(): { deviceId: string; name: string | null };
  write(draft: OpDraft): Promise<AppWriteResult>;
  subscribe(l: () => void): () => void;
  /** First launch (new keys) or an interrupted setup (existing keys): saves the name and finishes. */
  createIdentity(name: string): Promise<void>;
  /** Wipes the database and the vault and returns to first launch. Behind its own confirmation. */
  deleteThisCopy(): Promise<void>;
  onAppState(s: 'active' | 'inactive' | 'background'): void;
  stop(): Promise<void>;
  /** Lost keys, mismatch, or unreadable keys after three failed tries: wipe both, first launch. */
  startNewList(): Promise<void>;
  /** Keys present, database empty, `last-couple` set: sign `leave` with the old key, then wipe. */
  leaveOldThenStartNew(): Promise<{ ok: boolean }>;
  /** `keys_unreadable`: read the vault again. */
  retryKeys(): Promise<void>;
  keysRetryFailures(): number;
  /** The drafts builder over the session's clock. Call it per use; it follows a writer switch. */
  drafts(): DraftWriter;
}

/** What the pairing session (Task 15) uses and screens never see. */
export type SessionControl = {
  /** The space ended: closes the sync client and refuses writes, keeping the model to read. */
  markReadonly(): Promise<void>;
};

const FAILURES_BEFORE_NEW_LIST = 3;
const MAX_NAME_CHARS = 40;
const MAX_NAME_BYTES = 64;
const SEED_BYTES = 32;

const offlineTransport: SyncTransport = {
  open: () => Promise.resolve({ ok: false, reason: { kind: 'network' } }),
};

function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** A trimmed name of 1 to 40 characters within the protocol's 64 UTF-8 bytes, or null. */
function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  if (name.length === 0 || [...name].length > MAX_NAME_CHARS) return null;
  if (utf8Length(name) > MAX_NAME_BYTES) return null;
  for (const ch of name) {
    const cp = ch.codePointAt(0) ?? 0;
    // Control characters and lone surrogates (a surrogate left alone is not text).
    if (cp < 0x20 || cp === 0x7f || (cp >= 0xd800 && cp <= 0xdfff)) return null;
  }
  return name;
}

type CoupleOfRecord = { coupleId: Uint8Array; coupleKey: Uint8Array };

/** The couple a `final` record names, with copies of its id and key. Null for any other record. */
function coupleOf(p: PersistedPairing | null): CoupleOfRecord | null {
  if (p === null || p.phase !== 'final') return null;
  if (p.role === 'inviter') {
    return { coupleId: coupleIdOf(p.coupleNonce), coupleKey: p.coupleKeyCk.slice() };
  }
  return { coupleId: p.coupleId.slice(), coupleKey: p.coupleKeyCk1.slice() };
}

function zeroPairing(p: PersistedPairing | null): void {
  if (p === null) return;
  if (p.role === 'inviter') {
    if ('secretS' in p) p.secretS.fill(0);
    if ('coupleKeyCk' in p) p.coupleKeyCk.fill(0);
  } else if (p.phase === 'final') {
    p.coupleKeyCk1.fill(0);
  }
}

type Relay = ReturnType<typeof createRelayTransport>;

export async function createAppSession(p: {
  platform: Platform;
  config: RuntimeConfig;
}): Promise<AppSession> {
  return (await createControlledAppSession(p)).session;
}

/** The session and the control the pairing session needs. Screens get `createAppSession`. */
export async function createControlledAppSession(p: {
  platform: Platform;
  config: RuntimeConfig;
}): Promise<{ session: AppSession; control: SessionControl }> {
  const { platform, config } = p;

  // ---- state ----

  let boot: BootState = 'db_unreadable';
  let mode: Mode = 'lost';
  let model: ModelState = createState();
  let name: string | null = null;
  let selfId: Uint8Array | null = null;
  let signPk: Uint8Array | null = null;
  let lastCouple: Uint8Array | null = null;
  let keys: Keys | null = null;
  let sql: SqlStore | null = null;
  let hlc = new HlcClock(0n);
  let writer: SoloWriter | null = null;
  let client: SyncClient | null = null;
  let relay: Relay | null = null;
  let failures = 0;
  let stopped = false;
  /** Bumped whenever a client is dropped, so a late callback of the old one is ignored. */
  let generation = 0;
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const l of [...listeners]) {
      try {
        l();
      } catch {
        // A screen bug must not break the session.
      }
    }
  }

  // ---- the serial queue ----

  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  }

  // ---- pieces ----

  function relayFor(k: Keys): Relay | null {
    let cfg: RelayConfig | null;
    try {
      cfg = relayConfigFor(config.relayId, config.relays, config.dev);
    } catch {
      return null;
    }
    if (cfg === null) return null;
    try {
      return createRelayTransport({
        config: cfg,
        http: platform.http,
        openSocket: platform.openSocket,
        keys: k,
        clock: platform.clock,
        scheduler: platform.scheduler,
      });
    } catch {
      return null;
    }
  }

  async function dropClient(): Promise<void> {
    generation += 1;
    const c = client;
    client = null;
    relay = null;
    if (c !== null) {
      try {
        await c.stop();
      } catch {
        // Stopping is best effort; the client holds nothing the next boot needs.
      }
    }
  }

  /** Builds and starts the sync client from a `final` record. False when it cannot start yet. */
  async function startClient(pairing: PersistedPairing | null): Promise<boolean> {
    if (sql === null || keys === null || selfId === null || signPk === null) return false;
    const couple = coupleOf(pairing);
    if (couple === null) return false;
    const store = sql.store;
    const self = selfId;
    const gen = ++generation;
    try {
      let roster: RosterEntry[] | undefined;
      if ((await store.loadSync(couple.coupleId)) === null) {
        // A joiner's first state. An inviter's set exists once its pre-pairing enqueue ran; until
        // then the pairing session resumes the enqueue and this stays solo.
        if (pairing === null || pairing.role !== 'joiner' || pairing.phase !== 'final')
          return false;
        const start = initialSyncForJoiner({ joiner: pairing, selfDeviceId: self });
        try {
          await store.commit({ sync: start.batch });
          roster = start.roster;
        } finally {
          start.coupleKey.fill(0);
        }
      }
      const bundle = relayFor(keys);
      const clock = new HlcClock(0n);
      const next = createSyncClient(
        {
          transport: bundle?.syncTransport ?? offlineTransport,
          keys,
          clock: platform.clock,
          timer: platform.newTimer(),
          random: platform.random,
          store,
        },
        {
          onStatus() {
            if (gen !== generation) return;
            notify();
          },
          onNotice() {
            if (gen === generation) notify();
          },
          onNoticeCleared() {
            if (gen === generation) notify();
          },
          onModelChanged(m) {
            if (gen !== generation) return;
            model = m;
            notify();
          },
        },
        {
          coupleId: couple.coupleId,
          coupleKey: couple.coupleKey,
          selfDeviceId: self,
          signPk,
          model: createState(),
          hlc: clock,
          ...(roster === undefined ? {} : { roster }),
        },
      );
      client = next;
      relay = bundle;
      hlc = clock;
      writer = null;
      await next.start();
      if (gen !== generation) return false;
      mode = 'paired';
      model = next.model();
      return true;
    } catch {
      if (gen === generation) await dropClient();
      return false;
    } finally {
      couple.coupleKey.fill(0);
    }
  }

  /** A read-only copy of what the database holds, for the states that never write. */
  async function readOnlyCopy(c: Classified | null): Promise<ModelState> {
    if (sql === null || c === null || c.dbDeviceId === null) return createState();
    let couple: CoupleOfRecord | null = null;
    try {
      couple = coupleOf(c.pairing);
      if (couple !== null) {
        const persisted = await sql.store.loadSync(couple.coupleId);
        if (persisted === null || persisted.receiver === null) return createState();
        const copy = createState();
        reapplyUnknown({
          receiver: decodeReceiverState(persisted.receiver),
          model: copy,
          hlc: persisted.hlc,
          nowMs: platform.clock.now(),
          coupleKey: couple.coupleKey,
          ops: persisted.ops,
        });
        return copy;
      }
      return modelFromSolo(await sql.store.loadSolo(c.dbDeviceId), c.dbDeviceId).model;
    } catch {
      return createState();
    } finally {
      couple?.coupleKey.fill(0);
    }
  }

  async function reloadSolo(): Promise<void> {
    if (sql === null || selfId === null) return;
    try {
      model = modelFromSolo(await sql.store.loadSolo(selfId), selfId).model;
    } catch {
      // Keep the model shown; the next load reads again.
    }
  }

  /** Makes the session reflect `c`. Stops whatever ran before. */
  async function apply(state: BootState, c: Classified | null): Promise<void> {
    await dropClient();
    writer = null;
    boot = state;
    lastCouple = c?.lastCouple ?? null;
    selfId = null;
    signPk = null;
    keys = null;
    name = null;
    model = createState();
    hlc = new HlcClock(0n);

    if (sql !== null) {
      try {
        name = await sql.name();
      } catch {
        name = null;
      }
    }

    const probe = c?.probe;
    if (probe !== undefined && probe.state === 'present') {
      selfId = probe.deviceId;
      signPk = probe.signPk;
      // A fresh instance: the signing key is cached per instance, and a promotion changed it.
      keys = createDeviceKeys(platform.vault, 'device');
    }

    switch (state) {
      case 'first_launch':
      case 'keys_present_db_empty':
        mode = 'solo';
        break;
      case 'normal': {
        mode = 'solo';
        if (sql === null || selfId === null) break;
        if (!(await startClient(c?.pairing ?? null))) {
          mode = 'solo';
          try {
            const solo = modelFromSolo(await sql.store.loadSolo(selfId), selfId);
            model = solo.model;
            hlc = solo.hlc;
          } catch {
            model = createState();
          }
          writer = createSoloWriter({ store: sql.store }, { deviceId: selfId });
        }
        break;
      }
      case 'lost_keys':
      case 'mismatch':
      case 'keys_unreadable':
        mode = 'lost';
        model = await readOnlyCopy(c);
        // The device id shown is the database's: this phone's keys are not the ones that wrote it.
        if (c !== null && c.dbDeviceId !== null) selfId = c.dbDeviceId;
        break;
      case 'db_unreadable':
      case 'update_needed':
        mode = 'lost';
        break;
    }
    zeroPairing(c?.pairing ?? null);
    notify();
  }

  async function reclassify(): Promise<void> {
    if (sql === null) return;
    const c = await classifyNow(platform, sql);
    await apply(c.state, c);
  }

  // ---- first boot ----

  {
    const opened = await openStore(platform);
    if (!opened.ok) {
      boot = opened.state;
      mode = 'lost';
    } else {
      sql = opened.sql;
      await reclassify();
    }
  }

  // ---- wiping ----

  /** Database first, then the vault, `last-couple` last: a kill in between is a boot state, not a loss. */
  async function wipeAll(): Promise<void> {
    if (sql === null) throw new Error('not_available');
    await dropClient();
    writer = null;
    await sql.wipe();
    await platform.vault.delete('device');
    await platform.vault.delete('staged');
    await platform.vault.delete('last-couple');
    await reclassify();
  }

  function newListAllowed(): boolean {
    switch (boot) {
      case 'lost_keys':
      case 'mismatch':
      case 'keys_present_db_empty':
        return true;
      case 'keys_unreadable':
        return failures >= FAILURES_BEFORE_NEW_LIST;
      default:
        return false;
    }
  }

  // ---- the session ----

  const session: AppSession = {
    get mode() {
      return mode;
    },
    get boot() {
      return boot;
    },

    model: () => model,

    self: () => ({ deviceId: selfId === null ? '' : hexOf(selfId), name }),

    drafts: () => new DraftWriter(hlc),

    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },

    write(draft) {
      return serial(async (): Promise<AppWriteResult> => {
        if (stopped || boot !== 'normal' || (mode !== 'solo' && mode !== 'paired')) {
          return { ok: false, reason: 'read_only' };
        }
        if (client !== null) return client.write(draft);
        if (writer === null) return { ok: false, reason: 'not_started' };
        const r = await writer.write(draft);
        if (r.ok || r.reason === 'maybe_saved') {
          await reloadSolo();
          notify();
          return r;
        }
        if (r.reason !== 'closed') return r;

        // The ops were sealed into a space while the screen was open: write through the client.
        let pairing: PersistedPairing | null = null;
        try {
          pairing = sql === null ? null : await sql.store.load();
          if (!(await startClient(pairing)) || client === null) {
            return { ok: false, reason: 'not_started' };
          }
        } catch {
          return { ok: false, reason: 'not_started' };
        } finally {
          zeroPairing(pairing);
        }
        notify();
        const started: SyncClient = client;
        // Stamped by the old clock, which can sit below the device_add the seal issued.
        const stamped =
          draft.hlc <= hlc.value
            ? { ...draft, hlc: hlc.send(Number(platform.clock.now())) }
            : draft;
        return started.write(stamped);
      });
    },

    createIdentity(rawName) {
      return serial(async () => {
        const clean = cleanName(rawName);
        if (clean === null) throw new Error('invalid_name');
        if (sql === null || stopped) throw new Error('not_available');
        if (boot !== 'first_launch' && boot !== 'keys_present_db_empty') {
          throw new Error('not_available');
        }
        const store = sql;
        if (boot === 'first_launch') {
          // A stale `last-couple` from a kill during a wipe points at a space the new key cannot
          // leave. Nothing is written to it here.
          await platform.vault.delete('last-couple');
          const seeds = {
            sign: platform.random.bytes(SEED_BYTES),
            kem: platform.random.bytes(SEED_BYTES),
          };
          const fresh = createDeviceKeys(platform.vault, 'device');
          try {
            const made = await fresh.generateDevice(seeds);
            signPk = made.signPk;
          } finally {
            seeds.sign.fill(0);
            seeds.kem.fill(0);
          }
        }
        // The name first and the device id last: the device id is what makes the database "used".
        // A kill before it leaves keys and an empty database, which finishes here on the next run.
        await store.setName(clean);
        const id = signPk !== null ? deviceIdOf(signPk) : selfId;
        if (id === null) throw new Error('not_available');
        await store.setDeviceId(id);
        await reclassify();
      });
    },

    deleteThisCopy() {
      return serial(async () => {
        if (stopped) throw new Error('not_available');
        await wipeAll();
      });
    },

    startNewList() {
      return serial(async () => {
        if (stopped || !newListAllowed()) throw new Error('not_available');
        await wipeAll();
      });
    },

    leaveOldThenStartNew() {
      return serial(async () => {
        if (stopped || boot !== 'keys_present_db_empty' || lastCouple === null || keys === null) {
          return { ok: false };
        }
        const bundle = relayFor(keys);
        if (bundle === null) return { ok: false };
        try {
          const res = await bundle.transport.deleteSpace({
            coupleId: lastCouple.slice(),
            deletedAtMs: platform.clock.now(),
          });
          const gone = !res.ok && (res.error === 'gone' || res.error === 'not_found');
          if (!res.ok && !gone) return { ok: false };
        } catch {
          // Unreachable relay: nothing was left, so nothing is wiped.
          return { ok: false };
        }
        try {
          await wipeAll();
        } catch {
          return { ok: false };
        }
        return { ok: true };
      });
    },

    retryKeys() {
      return serial(async () => {
        if (stopped || boot !== 'keys_unreadable' || sql === null) return;
        const before = failures;
        await reclassify();
        if (boot === 'keys_unreadable') failures = before + 1;
        else failures = 0;
        notify();
      });
    },

    keysRetryFailures: () => failures,

    onAppState(s) {
      if (stopped || s !== 'active') return;
      // The timer adapter sweeps its own deadlines on this same transition; the session asks the
      // client to connect now and the relay's open sockets to ping.
      relay?.notifyActive();
      const c = client;
      if (c !== null) {
        c.retry().catch(() => undefined);
      }
    },

    stop() {
      return serial(async () => {
        stopped = true;
        await dropClient();
        listeners.clear();
      });
    },
  };

  const control: SessionControl = {
    markReadonly() {
      return serial(async () => {
        if (stopped) return;
        await dropClient();
        writer = null;
        mode = 'readonly';
        notify();
      });
    },
  };

  return { session, control };
}
