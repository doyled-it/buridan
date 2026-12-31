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
  applySoloOp,
  createSoloWriter,
  createState,
  createSyncClient,
  decodeDR,
  decodeReceiverState,
  deviceIdOf,
  equalBytes,
  initialSyncForJoiner,
  modelFromSolo,
  reapplyUnknown,
  relayConfigFor,
  withTombstoneCheck,
} from '@buridan/core';
import type {
  Keys,
  ModelState,
  OpDraft,
  PersistedPairing,
  PersistedSolo,
  RelayConfig,
  RosterEntry,
  SoloWriteResult,
  SoloWriter,
  SqlStore,
  SyncClient,
  SyncConnection,
  SyncFrame,
  SyncStatus,
  SyncTransport,
  SyncUiNotice,
  WriteResult,
} from '@buridan/core';
import { classifyNow, hexOf, openStore } from './boot';
import { archiveRecord } from './archive-ended';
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
  /** This phone's slot in the couple: 0 when solo and for the inviter, 1 for the joiner. */
  slot(): 0 | 1;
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
  /**
   * "Start a new list" on an ended copy: its live ideas become this phone's solo record (the "your ideas
   * from before" the next pairing offers), the old space's pairing record and sync set are removed in the
   * same commit, and the session goes solo. Rejects `not_available` unless the copy is read-only with an
   * ended record, and `failed` when nothing could be written (the ended copy is then untouched).
   */
  archiveEndedAndStartSolo(keep?: 'all' | 'own' | 'before'): Promise<void>;
  /**
   * "Not this phone? Start over" on the paired screen: the signed leave (it deletes the relay space), then
   * a solo list with nothing from the other phone. A joiner gets its ideas from before pairing back; an
   * inviter keeps only the ideas this device wrote. `network` and `refused` are the leave's own failures
   * (nothing changed); `failed` means the space ended but the new list could not be written (the ended copy
   * is left, and "Start a new list" still works); `not_available` when this is not a paired phone.
   */
  startOverAfterPairing(): Promise<
    { ok: true } | { ok: false; reason: 'network' | 'refused' | 'failed' | 'not_available' }
  >;
  /** Keys present, database empty, `last-couple` set: sign `leave` with the old key, then wipe. */
  leaveOldThenStartNew(): Promise<{ ok: boolean }>;
  /** `keys_unreadable`: read the vault again. */
  retryKeys(): Promise<void>;
  keysRetryFailures(): number;
  /**
   * True when the vault still holds the couple id of a space this phone was in (`last-couple`). With
   * keys present and an empty database it is what tells a reinstall (leave the old list first) from an
   * interrupted first setup. Read-only; changes arrive through `subscribe`.
   */
  oldListRecorded(): boolean;
  /** The drafts builder over the session's clock. Call it per use; it follows a writer switch. */
  drafts(): DraftWriter;

  // ---- paired mode (app-runtime design 6.7, 6.10; pairing-screens 7 and 8) ----

  /** The sync client's connection status; `offline` when there is no client. */
  status(): SyncStatus;
  /** The other phone, from the stored roster and the name it gave at pairing. Null when solo. */
  partner(): { deviceId: string; name: string } | null;
  /** A joiner's ideas from before it joined, under its old device id. Null for anyone else. */
  soloCopy(): ModelState | null;
  /** The copy of an ended or left space, the other partner's reactions removed. Null otherwise. */
  endedCopy(): { model: ModelState; endedAtMs: bigint; by: 'self' | 'partner' } | null;
  /** Signs and sends the delete. On success (or `gone`) the copy turns read-only. */
  leave(): Promise<{ ok: true } | { ok: false; reason: 'network' | 'refused' }>;
  /** The platform clock, for screens that show "since" and "ended on" dates. */
  nowMs(): bigint;
  /**
   * The sync client's current notices (closed codes, a public device id for the codes that name
   * one, the relay's time for `clock_skew`). A copy, so a screen cannot change the client's state.
   * Empty when solo, read-only or without a client. Changes arrive through `subscribe`.
   */
  notices(): readonly SyncUiNotice[];
  /** The one banner the screens show. The unproven ones come from a tombstone that did not verify. */
  banner(): Banner;
  /** When the relay first refused the handshake in the current streak, or null. */
  unreachableSince(): bigint | null;
  /**
   * Offered while the banner is `cannot_reach`: the list stays editable and the retry continues
   * until this is called. It sends the leave (the relay answering `not_found` counts) and, on
   * success, the copy turns read-only so a new space can start. Throws `not_available` when the
   * banner is not `cannot_reach`, and `network` or `refused` when the leave failed.
   */
  startNewSpace(): Promise<void>;
  /**
   * "Try again" on the unreachable banner: asks the sync client to connect now (the same call the app
   * makes when it returns to the foreground). A no-op when solo, read-only or without a client. Never
   * rejects.
   */
  retrySync(): Promise<void>;
}

export type Banner =
  | 'none'
  | 'cannot_reach'
  | 'not_reaching_partner'
  | 'relay_unproven_end'
  | 'relay_unproven_end_clock';

/** What the pairing session (Task 15) uses and screens never see. */
export type SessionControl = {
  /** The space ended: closes the sync client and refuses writes, keeping the model to read. */
  markReadonly(): Promise<void>;
};

/** React Native hides the HTTP status of a refused upgrade, so a deleted space can read as `network`. */
const NETWORK_CLOSES_BEFORE_CHECK = 3;
/**
 * A backoff grows to 5 minutes, so "every third close" can take 15 minutes to notice a space that
 * ended during an outage. A network close this long after the last check asks at once.
 */
const NETWORK_CHECK_GAP_MS = 60_000n;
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
type Tomb = SyncTransport & { checkNow(coupleId: Uint8Array): Promise<void> };
type Ended = { atMs: bigint; by: 'self' | 'partner' };

/**
 * What `meta['ended']` held after "Start a new list" in builds before the scrub: no end recorded. No real
 * end has time 0, so this value means "none". It is only read now (an old database may still hold it);
 * `clearEnded()` deletes the row. Everything that reads the row goes through `enterEndedIfRecorded`.
 */
const ENDED_CLEARED: Ended = { atMs: 0n, by: 'self' };
const isEndedCleared = (e: Ended): boolean =>
  e.atMs === ENDED_CLEARED.atMs && e.by === ENDED_CLEARED.by;

/**
 * A copy of `model` without the other partner's reactions (product design 7.9: each phone keeps its
 * own answers and drops the partner's). `selfSlot` is this phone's slot. The input is not changed.
 * Private decision answers are not in the model yet; when they are, they are removed here too.
 */
export function stripOtherReactions(model: ModelState, selfSlot: 0 | 1): ModelState {
  const keep = `|${selfSlot}`;
  const reactions: ModelState['reactions'] = new Map();
  // The one place that must read the raw map: it removes the partner's side of every answer.
  // eslint-disable-next-line no-restricted-syntax
  for (const [key, value] of model.reactions) if (key.endsWith(keep)) reactions.set(key, value);
  return { ...model, reactions };
}

/** What the pairing session uses and screens never see. Reached only through `internalsOf`. */
export type SessionInternals = {
  /** The store, or null when the database could not be opened. */
  store(): SqlStore | null;
  /** The name this phone gave itself, or null before it has one. */
  name(): string | null;
  /** The session's HLC, which the pre-pairing outbox and the drafts share. */
  hlc(): HlcClock;
  /** A pairing record or key slot changed: classify again (promotes, starts the client). */
  pairingChanged(): Promise<void>;
  /** Keeps the partner's name from the pairing screen (the joiner's record has none). */
  setPartnerName(name: string): Promise<void>;
  /** Every app state change, in order. Returns the unsubscribe. */
  onAppState(l: (s: 'active' | 'inactive' | 'background') => void): () => void;
  /**
   * Every time the pairing state on disk was thrown away (Delete this copy, Start a new list, the
   * archive, a fresh start after lost keys): in-memory pairing screens must not outlive it.
   */
  onWiped(l: () => void): () => void;
};

const internalsByApp = new WeakMap<AppSession, SessionInternals>();

export function internalsOf(app: AppSession): SessionInternals | null {
  return internalsByApp.get(app) ?? null;
}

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
  /** True while `model` holds every op of the solo record, so a saved op can be added to it. */
  let soloModelFresh = false;
  let client: SyncClient | null = null;
  let relay: Relay | null = null;
  let failures = 0;
  let stopped = false;
  // Paired mode.
  let slot: 0 | 1 = 0;
  let coupleIdNow: Uint8Array | null = null;
  let tomb: Tomb | null = null;
  let partnerInfo: { deviceId: string; name: string } | null = null;
  let soloCopyModel: ModelState | null = null;
  let ended: Ended | null = null;
  let endedModel: ModelState | null = null;
  /** True while a stale `ended` row of an archived space could not be cleared in this process. */
  let endedStale = false;
  /** The banner a tombstone that did not verify raised; cleared when the connection is live. */
  let unproven: 'relay_unproven_end' | 'relay_unproven_end_clock' | null = null;
  let suspected = false;
  let checking = false;
  let unreachableSinceMs: bigint | null = null;
  /** False only while the app is in the background: the stand-in for "the device is online". */
  let foreground = true;
  const appStateListeners = new Set<(s: 'active' | 'inactive' | 'background') => void>();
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
    tomb = null;
    if (c !== null) {
      try {
        await c.stop();
      } catch {
        // Stopping is best effort; the client holds nothing the next boot needs.
      }
    }
  }

  /**
   * Counts consecutive `network` results of the relay socket (an open that failed, or a connection
   * that closed `network`). React Native does not tell a deleted space from a dead network at the
   * upgrade, so every third one in a row, or any one a minute after the last check, while the app is in the foreground asks
   * for the tombstone (backoff reaches 5 minutes, so waiting for three would take up to 15).
   * Anything else (a `ready`, any other close) starts the count again.
   */
  function countNetwork(inner: SyncTransport, onThird: () => void): SyncTransport {
    let run = 0;
    let lastCheckMs = platform.clock.now();
    const network = (): void => {
      run += 1;
      const now = platform.clock.now();
      const due =
        run % NETWORK_CLOSES_BEFORE_CHECK === 0 || now - lastCheckMs >= NETWORK_CHECK_GAP_MS;
      if (due && foreground) {
        lastCheckMs = now;
        onThird();
      }
    };
    const observe = (f: SyncFrame): void => {
      if (f.t === 'ready') run = 0;
      else if (f.t === 'closed') {
        if (f.reason.kind === 'network') network();
        else run = 0;
      }
    };
    const tap = (c: SyncConnection): SyncConnection => ({
      get challenge() {
        return c.challenge;
      },
      hello: (hp) => c.hello(hp),
      put: (id, wire) => c.put(id, wire),
      hint: () => c.hint(),
      close: () => c.close(),
      frames: {
        [Symbol.asyncIterator]: () => {
          const it = c.frames[Symbol.asyncIterator]();
          return {
            next: async () => {
              const r = await it.next();
              if (!r.done) observe(r.value);
              return r;
            },
            return: async (v?: unknown) =>
              it.return === undefined ? { done: true as const, value: undefined } : it.return(v),
          };
        },
      },
    });
    return {
      async open(args) {
        const r = await inner.open(args);
        if (r.ok) return { ok: true, connection: tap(r.connection) };
        if (r.reason.kind === 'network') network();
        else run = 0;
        return r;
      },
    };
  }

  /** The partner from the stored roster, with the name this phone was given. */
  async function partnerOf(
    pairing: PersistedPairing | null,
    receiver: string | null,
  ): Promise<{ deviceId: string; name: string } | null> {
    if (pairing === null || pairing.phase !== 'final' || selfId === null) return null;
    let id: Uint8Array | undefined;
    let partnerName = '';
    if (pairing.role === 'inviter') {
      // The roster holds this phone alone until the relay returns the device_add, so the joiner is
      // read from the stored join record (its device record and the name opened at the Allow step).
      try {
        id = decodeDR(pairing.join.drJoiner).deviceId;
      } catch {
        id = undefined;
      }
      partnerName = pairing.join.joinerName;
    } else {
      if (receiver !== null) {
        try {
          id = decodeReceiverState(receiver).roster.find(
            (e) => selfId !== null && !equalBytes(e.dr.deviceId, selfId),
          )?.dr.deviceId;
        } catch {
          id = undefined;
        }
      }
      if (sql !== null) {
        try {
          partnerName = (await sql.partnerName()) ?? '';
        } catch {
          partnerName = '';
        }
      }
    }
    if (id === undefined) return null;
    return { deviceId: hexOf(id), name: partnerName };
  }

  /**
   * A joiner's earlier ideas: the newest solo record of a device id this phone had before it joined.
   * A phone can hold several (its own from before the first space, and the one "Start a new list"
   * archived from an ended space), so the newest by HLC wins and an empty one never does.
   */
  async function loadSoloCopy(): Promise<ModelState | null> {
    if (sql === null || selfId === null) return null;
    try {
      let best: { rec: PersistedSolo; id: Uint8Array } | null = null;
      for (const id of await sql.soloDeviceIds()) {
        if (equalBytes(id, selfId)) continue;
        const rec = await sql.store.loadSolo(id);
        if (rec === null || rec.ops.length === 0) continue;
        if (best === null || rec.hlc > best.rec.hlc) best = { rec, id };
      }
      return best === null ? null : modelFromSolo(best.rec, best.id).model;
    } catch {
      // The copy is a convenience; the shared list does not depend on it.
    }
    return null;
  }

  /**
   * Ends the copy: records the end, keeps a copy of the model without the other partner's
   * reactions, clears `last-couple` and closes the client. Idempotent. Runs on the serial queue.
   */
  async function finishEnd(atMs: bigint, by: 'self' | 'partner'): Promise<void> {
    if (stopped || mode !== 'paired' || ended !== null) return;
    const live = client?.model() ?? model;
    // A genuine new end overwrites whatever row an archived space left.
    endedStale = false;
    try {
      // Recorded first: a kill after this boots read-only without asking the relay again.
      await sql?.setEnded({ atMs, by });
    } catch {
      // Read-only in memory still; the relay tells the next boot again.
    }
    try {
      await platform.vault.delete('last-couple');
    } catch {
      // A stale entry only costs a `not_found` leave later.
    }
    lastCouple = null;
    const copy = stripOtherReactions(live, slot);
    await dropClient();
    writer = null;
    ended = { atMs, by };
    endedModel = copy;
    model = copy;
    unproven = null;
    suspected = false;
    mode = 'readonly';
    notify();
  }

  /** `endOfSpaceSuspected` is a hint: raise the banner and ask for the tombstone, nothing more. */
  async function checkSuspicion(): Promise<void> {
    const c = client;
    const t = tomb;
    const couple = coupleIdNow;
    if (c === null || t === null || couple === null || mode !== 'paired') return;
    const now = platform.clock.now();
    let hit: boolean;
    try {
      hit = c.endOfSpaceSuspected(now);
    } catch {
      return;
    }
    if (hit !== suspected) {
      suspected = hit;
      notify();
    }
    if (!hit || checking) return;
    checking = true;
    try {
      await t.checkNow(couple.slice());
    } catch {
      // A failed fetch is silent; the next trigger asks again.
    } finally {
      checking = false;
    }
  }

  function noticesNow(): readonly SyncUiNotice[] {
    const c = client;
    if (mode !== 'paired' || c === null) return [];
    return c.notices().map((n) => ({ ...n }));
  }

  function bannerNow(): Banner {
    if (mode !== 'paired') return 'none';
    if (unproven !== null) return unproven;
    const c = client;
    if (c === null) return 'none';
    const codes = c.notices().map((n) => n.code);
    if (suspected || codes.includes('cannot_reach')) return 'cannot_reach';
    let stalled: boolean;
    try {
      stalled = c.partnerStalled(platform.clock.now());
    } catch {
      stalled = false;
    }
    return stalled || codes.includes('delivery_stalled') ? 'not_reaching_partner' : 'none';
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
      let persisted = await store.loadSync(couple.coupleId);
      if (persisted === null) {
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
        persisted = await store.loadSync(couple.coupleId);
      }
      const bundle = relayFor(keys);
      const clock = new HlcClock(0n);
      let wrapped: SyncTransport = offlineTransport;
      let guard: Tomb | null = null;
      if (bundle !== null) {
        const relayBundle = bundle;
        // withTombstoneCheck is a single-couple wrapper: it remembers the one couple it saw end.
        // A phone has one couple, so there is one wrapper per process; a new session or a new
        // pairing builds a new one with its client.
        guard = withTombstoneCheck(
          countNetwork(relayBundle.syncTransport, () => {
            const t = guard;
            if (gen === generation && t !== null) {
              t.checkNow(couple.coupleId.slice()).catch(() => undefined);
            }
          }),
          {
            async loadRoster(id) {
              const p = await store.loadSync(id);
              if (p === null || p.receiver === null) return null;
              return [...decodeReceiverState(p.receiver).roster];
            },
            fetchTombstone: (id) => relayBundle.fetchTombstone(id),
            clock: platform.clock,
            onEnded({ deletedAtMs, byDevice }) {
              if (gen !== generation) return;
              const by = equalBytes(byDevice, self) ? 'self' : 'partner';
              void serial(() => finishEnd(deletedAtMs, by));
            },
            // Fires on every failed verification; the banner is set once per reason.
            onUnverified(reason) {
              if (gen !== generation) return;
              const next =
                reason === 'from_the_future' ? 'relay_unproven_end_clock' : 'relay_unproven_end';
              if (unproven === next) return;
              unproven = next;
              notify();
            },
          },
        );
        wrapped = guard;
      }
      const next = createSyncClient(
        {
          transport: wrapped,
          keys,
          clock: platform.clock,
          timer: platform.newTimer(),
          random: platform.random,
          store,
        },
        {
          onStatus(status) {
            if (gen !== generation) return;
            if (status === 'live') {
              // The relay answered: whatever was unproven or suspected is over.
              unproven = null;
              suspected = false;
              unreachableSinceMs = null;
            }
            notify();
          },
          onNotice(n) {
            if (gen !== generation) return;
            if (n.code === 'cannot_reach' && unreachableSinceMs === null) {
              unreachableSinceMs = platform.clock.now();
            }
            notify();
            void checkSuspicion();
          },
          onNoticeCleared(n) {
            if (gen !== generation) return;
            if (n.code === 'cannot_reach') unreachableSinceMs = null;
            notify();
            void checkSuspicion();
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
      tomb = guard;
      coupleIdNow = couple.coupleId.slice();
      slot = pairing !== null && pairing.role === 'joiner' ? 1 : 0;
      unreachableSinceMs = persisted?.unreachable?.sinceMs ?? null;
      partnerInfo = await partnerOf(pairing, persisted?.receiver ?? null);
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
          // Our own ops still waiting for their echo are not in the log yet; they are on the list.
          ops: [
            ...persisted.ops,
            ...persisted.outbox
              .filter((o) => !o.echoed)
              .map((o) => ({
                order: 0,
                device: hexOf(c.dbDeviceId as Uint8Array),
                counter: o.counter,
                wire: o.wire,
              })),
          ],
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
      soloModelFresh = true;
    } catch {
      // Keep the model shown; the next load reads again.
    }
  }

  /** Deletes a stale `ended` row (also an old `0:self` one); a failure is remembered for this run. */
  async function clearEndedRow(): Promise<void> {
    if (sql === null) return;
    try {
      await sql.clearEnded();
      endedStale = false;
    } catch {
      // Retried at the next boot and at the next time the row is read.
      endedStale = true;
    }
  }

  /**
   * Shows a solo write that was just saved. The op goes into the model in place, as the sync driver
   * does for a paired phone, so a write costs one op and not a replay of the whole record. Only a
   * model built from the full record can take it: after a boot read that failed, or a write whose
   * outcome is not known (`maybe_saved`), the record is read again.
   */
  async function showSoloWrite(
    saved: { type: number; hlc: bigint; payload: string },
    counter: bigint,
  ): Promise<void> {
    if (!soloModelFresh || selfId === null) {
      await reloadSolo();
      return;
    }
    applySoloOp(model, selfId, {
      counter,
      hlc: saved.hlc,
      opType: saved.type,
      payload: saved.payload,
    });
  }

  /** The partner of an ended copy booted without a client: the banner and the Us sheet name them. */
  async function endedPartner(
    pairing: PersistedPairing,
  ): Promise<{ deviceId: string; name: string } | null> {
    let couple: CoupleOfRecord | null = null;
    try {
      couple = coupleOf(pairing);
      const persisted =
        couple === null || sql === null ? null : await sql.store.loadSync(couple.coupleId);
      return await partnerOf(pairing, persisted?.receiver ?? null);
    } catch {
      return null;
    } finally {
      couple?.coupleKey.fill(0);
    }
  }

  /** A space that ended on an earlier run boots read-only, without a client or a relay call. */
  async function enterEndedIfRecorded(c: Classified | null): Promise<boolean> {
    if (sql === null || c === null) return false;
    let recorded: Ended | null;
    try {
      recorded = await sql.ended();
    } catch {
      return false;
    }
    if (recorded === null) return false;
    if (isEndedCleared(recorded)) {
      // An old build's "no end" row: delete it so its bytes can be scrubbed.
      await clearEndedRow();
      return false;
    }
    if (c.pairing === null || c.pairing.phase !== 'final' || endedStale) {
      // An end is recorded only from a paired copy, so an end with no final pairing record is what
      // "Start a new list" left behind, and next to a later final pairing it belongs to the old space.
      await clearEndedRow();
      return false;
    }
    slot = c.pairing.role === 'joiner' ? 1 : 0;
    partnerInfo = await endedPartner(c.pairing);
    ended = recorded;
    mode = 'readonly';
    endedModel = stripOtherReactions(await readOnlyCopy(c), slot);
    model = endedModel;
    try {
      // The delete may have been missed when the end was recorded.
      await platform.vault.delete('last-couple');
    } catch {
      // Retried at the next boot.
    }
    lastCouple = null;
    return true;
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
    slot = 0;
    coupleIdNow = null;
    partnerInfo = null;
    soloCopyModel = null;
    ended = null;
    endedModel = null;
    unproven = null;
    suspected = false;
    unreachableSinceMs = null;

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
        if (await enterEndedIfRecorded(c)) break;
        if (await startClient(c?.pairing ?? null)) {
          soloCopyModel = c?.pairing?.role === 'joiner' ? await loadSoloCopy() : null;
        } else {
          mode = 'solo';
          try {
            const solo = modelFromSolo(await sql.store.loadSolo(selfId), selfId);
            model = solo.model;
            hlc = solo.hlc;
            soloModelFresh = true;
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
    try {
      await reclassify();
    } finally {
      // The disk is already wiped, so the screens must forget even if the classify failed.
      notifyWiped();
    }
  }

  const wipedListeners = new Set<() => void>();
  function notifyWiped(): void {
    for (const l of [...wipedListeners]) {
      try {
        l();
      } catch {
        // A listener bug must not undo a wipe.
      }
    }
  }

  /** Best effort after an archive whose reclassify failed: the committed solo record, in memory. */
  async function adoptArchivedSolo(solo: PersistedSolo, self: Uint8Array): Promise<void> {
    try {
      await dropClient();
    } catch {
      // Nothing to stop that a relaunch would not drop.
    }
    boot = 'normal';
    mode = 'solo';
    selfId = self;
    ended = null;
    endedModel = null;
    endedStale = false;
    partnerInfo = null;
    coupleIdNow = null;
    soloCopyModel = null;
    try {
      const next = modelFromSolo(solo, self);
      model = next.model;
      hlc = next.hlc;
    } catch {
      // Keep the ideas shown.
    }
    try {
      if (sql !== null) writer = createSoloWriter({ store: sql.store }, { deviceId: self });
    } catch {
      writer = null;
    }
    notify();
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

    slot: () => slot,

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
        // The writer stores the payload text as of this call; keep the same text for the model.
        let text = '';
        try {
          text = JSON.stringify(draft.payload) ?? '';
        } catch {
          // The writer refuses a draft it cannot serialize.
        }
        const saved = { type: draft.type, hlc: draft.hlc, payload: text };
        const r = await writer.write(draft);
        if (r.ok) {
          await showSoloWrite(saved, r.counter);
          notify();
          return r;
        }
        if (r.reason === 'maybe_saved') {
          // The op may or may not be in the record: read it, whatever the model held before.
          soloModelFresh = false;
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

    archiveEndedAndStartSolo(keep = 'all') {
      return serial(async () => {
        if (
          stopped ||
          boot !== 'normal' ||
          mode !== 'readonly' ||
          ended === null ||
          endedModel === null ||
          sql === null ||
          selfId === null
        ) {
          throw new Error('not_available');
        }
        const store = sql;
        const self = selfId.slice();
        let pairing: PersistedPairing | null = null;
        let coupleId: Uint8Array;
        try {
          pairing = await store.store.load();
          const couple = coupleOf(pairing);
          if (couple === null) throw new Error('not_available');
          coupleId = couple.coupleId;
          couple.coupleKey.fill(0);
        } finally {
          zeroPairing(pairing);
        }
        let solo: PersistedSolo;
        try {
          // `before`: the joiner's ideas from before it paired (its old record), not the shared copy.
          const source = keep === 'before' ? (soloCopyModel ?? createState()) : endedModel;
          solo = await archiveRecord(
            source,
            self,
            Number(platform.clock.now()),
            keep === 'own' ? { onlyAddedBy: slot } : {},
          );
        } catch {
          throw new Error('failed');
        }
        // One transaction: the new solo record in, the old space's pairing record and sync set out.
        try {
          await store.store.commit({ pairing: null, dropSync: coupleId, solo });
        } catch {
          // A rejection can hide a commit that landed. The pairing record is gone only if it did.
          const landed = await store.store.load().then(
            (p) => p === null,
            () => false,
          );
          if (!landed) throw new Error('failed');
        }
        // The rest is outside the commit (SqlStore keeps these in `meta`) and each step may fail
        // without undoing the archive: boot clears a stale end row itself (`enterEndedIfRecorded`).
        try {
          await clearEndedRow();
          try {
            await store.clearPartnerName();
          } catch {
            // The next pairing overwrites it, and the next scrub removes its bytes.
          }
          try {
            await store.scrub();
          } catch {
            // The archive landed. The pending flag the deleting calls set makes the next open scrub again.
          }
          try {
            await reclassify();
          } catch {
            // The archive landed, so the call succeeded. The disk is solo; make the session say so
            // as far as it can. A relaunch classifies the same record and fixes whatever is left.
            await adoptArchivedSolo(solo, self);
          }
        } finally {
          // The pairing record is gone, so the pairing screens must forget whatever happened above.
          notifyWiped();
        }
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

    oldListRecorded: () => lastCouple !== null,

    status: () => client?.status() ?? 'offline',
    partner: () => partnerInfo,
    soloCopy: () => soloCopyModel,
    endedCopy: () =>
      ended === null || endedModel === null
        ? null
        : { model: endedModel, endedAtMs: ended.atMs, by: ended.by },
    nowMs: () => platform.clock.now(),
    notices: noticesNow,
    banner: bannerNow,
    unreachableSince: () => (mode === 'paired' ? unreachableSinceMs : null),

    leave() {
      return serial(async () => {
        if (stopped || mode !== 'paired' || coupleIdNow === null) {
          return { ok: false, reason: 'refused' } as const;
        }
        if (relay === null) return { ok: false, reason: 'network' } as const;
        const deletedAtMs = platform.clock.now();
        try {
          // The transport signs SIG_LEAVE through Keys; nothing here sees a key.
          const res = await relay.transport.deleteSpace({
            coupleId: coupleIdNow.slice(),
            deletedAtMs,
          });
          const done = res.ok || res.error === 'gone' || res.error === 'not_found';
          if (!done) return { ok: false, reason: 'refused' } as const;
        } catch {
          return { ok: false, reason: 'network' } as const;
        }
        await finishEnd(deletedAtMs, 'self');
        return { ok: true } as const;
      });
    },

    async startOverAfterPairing() {
      if (stopped || mode !== 'paired') return { ok: false, reason: 'not_available' } as const;
      // Which phone this is decides what stays; read it before the leave drops the pairing screens.
      let keep: 'own' | 'before';
      let pairing: PersistedPairing | null = null;
      try {
        pairing = (await sql?.store.load()) ?? null;
        keep = pairing?.role === 'joiner' ? 'before' : 'own';
      } catch {
        return { ok: false, reason: 'failed' } as const;
      } finally {
        zeroPairing(pairing);
      }
      const left = await session.leave();
      if (!left.ok) return left;
      try {
        await session.archiveEndedAndStartSolo(keep);
      } catch {
        return { ok: false, reason: 'failed' } as const;
      }
      return { ok: true } as const;
    },

    async startNewSpace() {
      if (stopped || mode !== 'paired' || bannerNow() !== 'cannot_reach') {
        throw new Error('not_available');
      }
      const r = await session.leave();
      if (!r.ok) throw new Error(r.reason);
    },

    async retrySync() {
      const c = client;
      if (stopped || mode !== 'paired' || c === null) return;
      try {
        await c.retry();
      } catch {
        // The client reports its own failures as notices; a button press has nothing more to say.
      }
    },

    onAppState(s) {
      if (stopped) return;
      foreground = s !== 'background';
      for (const l of [...appStateListeners]) {
        try {
          l(s);
        } catch {
          // A listener bug must not stop the session.
        }
      }
      if (s !== 'active') return;
      // The banner reads the wall clock, which can have moved while the app was away: read again.
      notify();
      // The timer adapter sweeps its own deadlines on this same transition; the session asks the
      // client to connect now and the relay's open sockets to ping.
      relay?.notifyActive();
      const c = client;
      if (c !== null) {
        c.retry().catch(() => undefined);
      }
      void checkSuspicion();
    },

    stop() {
      return serial(async () => {
        stopped = true;
        appStateSub.remove();
        await dropClient();
        listeners.clear();
      });
    },
  };

  // The platform's app state drives `onAppState` for the whole life of the session. Nothing else
  // calls it: without this a backgrounded invite never hides its code and never shows it again.
  const appStateSub = platform.appState.addEventListener('change', (state) => {
    if (state === 'active' || state === 'inactive' || state === 'background') {
      session.onAppState(state);
    }
  });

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

  internalsByApp.set(session, {
    store: () => sql,
    name: () => name,
    hlc: () => hlc,
    pairingChanged: () =>
      serial(async () => {
        if (!stopped) await reclassify();
      }),
    setPartnerName: (partnerName) =>
      serial(async () => {
        if (sql === null || stopped) return;
        await sql.setPartnerName(partnerName);
        if (partnerInfo !== null) {
          partnerInfo = { ...partnerInfo, name: partnerName };
          notify();
        }
      }),
    onAppState: (l) => {
      appStateListeners.add(l);
      return () => {
        appStateListeners.delete(l);
      };
    },
    onWiped: (l) => {
      wipedListeners.add(l);
      return () => {
        wipedListeners.delete(l);
      };
    },
  });

  return { session, control };
}
