import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { HlcClock } from '../../src/hlc';
import { KNOWN_OP_TYPES, OP } from '../../src/payloads';
import { canonicalState, createState } from '../../src/state';
import type { ModelState } from '../../src/state';
import type { OpDraft } from '../../src/writer';
import { deviceIdOf } from '../../src/sync/kdf';
import { makeDeviceRecord, sigWsInput } from '../../src/sync/layouts';
import type { RosterEntry } from '../../src/sync/layouts';
import { STALL_WINDOW_MS } from '../../src/sync/limits';
import type { Keys, Random, StoreBatch, SyncFrame } from '../../src/sync/ports';
import { createReceiverState } from '../../src/sync/receive';
import { encodeReceiverState } from '../../src/sync/receiver-codec';
import { sealOp } from '../../src/sync/seal';
import { createSyncClient } from '../../src/sync/sync-driver';
import type {
  SyncClient,
  SyncDriverConfig,
  SyncUi,
  SyncUiNotice,
} from '../../src/sync/sync-driver';
import type { SyncStatus } from '../../src/sync/sync-client';
import { flush } from './driver-helpers';
import {
  FakeClock,
  FakeKeys,
  FakeRandom,
  FakeStore,
  FakeSyncConnection,
  FakeSyncTransport,
  FakeTimer,
  ReferenceStore,
} from './fakes';

// ---- identities and wires ----

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Who = { sk: Uint8Array; pk: Uint8Array; id: Uint8Array; hex: string };
function who(n: number): Who {
  const sk = seed(n);
  const pk = ed25519.getPublicKey(sk);
  const id = deviceIdOf(pk);
  return { sk, pk, id, hex: bytesToHex(id) };
}
// ME is this phone (slot 0), PARTNER the other (slot 1); both are on the roster.
const ME = who(1);
const PARTNER = who(2);
const COUPLE_KEY = seed(3);
const COUPLE = ramp(16, 100);
const NOW = 1_800_000_000_000n;
const HOUR = 3_600_000n;
const hlcAt = (ms: bigint, logical = 0n): bigint => (ms << 16n) | logical;

const entry = (w: Who, slot: 0 | 1): RosterEntry => ({
  dr: makeDeviceRecord({
    slot,
    signPk: w.pk,
    kemPk: new Uint8Array(1216),
  }),
  status: 0,
  finalCounter: 0n,
  authority: slot === 0 ? 0 : 1,
});
const ROSTER = [entry(ME, 0), entry(PARTNER, 1)];

const receiverText = (): string =>
  encodeReceiverState(
    createReceiverState({ coupleId: COUPLE, selfDeviceId: ME.id, roster: ROSTER }),
  );

const json = (v: unknown): Uint8Array => utf8ToBytes(JSON.stringify(v));
const create = (name: string) => ({ kind: 'eat', fields: { name } });

function wireOf(
  w: Who,
  counter: bigint,
  over: {
    opType?: number;
    payload?: Uint8Array;
    flags?: number;
    vv?: { deviceId: Uint8Array; counter: bigint }[];
    hlc?: bigint;
    nonceByte?: number;
  } = {},
): Uint8Array {
  return sealOp({
    coupleKey: COUPLE_KEY,
    signSk: w.sk,
    coupleId: COUPLE,
    deviceId: w.id,
    counter,
    hlc: over.hlc ?? hlcAt(NOW),
    opType: over.opType ?? OP.IDEA_CREATE,
    flags: over.flags ?? 0,
    vv: over.vv ?? [],
    payload: over.payload ?? json(create(`idea ${counter}`)),
    nonce: ramp(24, (Number(counter) + (over.nonceByte ?? 0) + w.id[0]!) & 255),
  });
}

const partnerWire = (counter: bigint, over: Parameters<typeof wireOf>[2] = {}) =>
  wireOf(PARTNER, counter, over);
const ownWire = (counter: bigint, over: Parameters<typeof wireOf>[2] = {}) =>
  wireOf(ME, counter, over);

const draftOf = (name: string, hlc = hlcAt(NOW, 5n)): OpDraft => ({
  type: OP.IDEA_CREATE,
  payload: create(name),
  hlc,
});

const ideaName = (m: ModelState, device: string, counter: number): unknown =>
  m.ideas.get(`${device}:${counter}`)?.fields.get('name')?.value;

// ---- fakes with eyes ----

/** Keys over one shared FakeKeys that records what it was asked to sign and what else it was asked. */
class SpyKeys implements Keys {
  readonly signed: Uint8Array[] = [];
  readonly others: string[] = [];
  failSign = false;
  /** While set, `sign` waits for it before it answers. */
  gate: Promise<void> | null = null;

  constructor(private readonly inner: FakeKeys) {}

  generateDevice(seeds: { sign: Uint8Array; kem: Uint8Array }) {
    this.others.push('generateDevice');
    return this.inner.generateDevice(seeds);
  }

  signPk() {
    this.others.push('signPk');
    return this.inner.signPk();
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    this.signed.push(message.slice());
    if (this.gate) await this.gate;
    if (this.failSign) throw new Error('sign failed');
    return this.inner.sign(message);
  }

  kemSecret() {
    this.others.push('kemSecret');
    return this.inner.kemSecret();
  }

  discard() {
    this.others.push('discard');
    return this.inner.discard();
  }
}

const sharedKeys: Promise<FakeKeys> = (async () => {
  const k = new FakeKeys();
  await k.generateDevice({ sign: ME.sk, kem: seed(9) });
  return k;
})();

/** Random that records the size of every draw and can be told to throw. */
class SpyRandom implements Random {
  readonly sizes: number[] = [];
  throwOn: ((n: number) => boolean) | null = null;
  constructor(private readonly inner: FakeRandom) {}
  bytes(n: number): Uint8Array {
    this.sizes.push(n);
    if (this.throwOn?.(n)) throw new Error('entropy failed');
    return this.inner.bytes(n);
  }
}

/** A Store whose commits can be made to fail. */
class FlakyStore extends FakeStore {
  rejectRemaining = 0;
  attempts = 0;
  override commit(batch: StoreBatch): Promise<void> {
    this.attempts += 1;
    if (this.rejectRemaining > 0) {
      this.rejectRemaining -= 1;
      return Promise.reject(new Error('disk full'));
    }
    return super.commit(batch);
  }
}

type UiLog = {
  statuses: SyncStatus[];
  notices: SyncUiNotice[];
  cleared: Array<{ code: string; device?: string }>;
  models: number;
  all: unknown[];
};

function uiLog(): { ui: SyncUi; log: UiLog } {
  const log: UiLog = { statuses: [], notices: [], cleared: [], models: 0, all: [] };
  const ui: SyncUi = {
    onStatus: (s) => {
      log.statuses.push(s);
      log.all.push(s);
    },
    onNotice: (n) => {
      log.notices.push(n);
      log.all.push(n);
    },
    onNoticeCleared: (n) => {
      log.cleared.push(n);
      log.all.push(n);
    },
    onModelChanged: () => {
      log.models += 1;
    },
  };
  return { ui, log };
}

type Harness = {
  client: SyncClient;
  store: FakeStore;
  transport: FakeSyncTransport;
  timer: FakeTimer;
  clock: FakeClock;
  random: SpyRandom;
  keys: SpyKeys;
  hlc: HlcClock;
  model: ModelState;
  log: UiLog;
  /** The relay's side of the next connection: ready, a catch-up of `ops`, caught_up. */
  script(o?: {
    head?: bigint;
    yourLast?: bigint;
    ops?: Array<{ seq: bigint; env: Uint8Array }>;
  }): void;
  /** Acks every put (and echoes it as the next seq when `echo`). */
  relay(o?: { echo?: boolean; ack?: boolean }): void;
  tick(ms: bigint): Promise<void>;
  conn(i?: number): FakeSyncConnection;
  frame(...items: Array<{ seq: bigint; env: Uint8Array }>): Promise<void>;
};

type HarnessOpts = {
  store?: FakeStore;
  withReceiver?: boolean;
  roster?: boolean;
  known?: ReadonlySet<number>;
  seed?: number;
  clockMs?: bigint;
};

async function harness(o: HarnessOpts = {}): Promise<Harness> {
  const store = o.store ?? new FakeStore();
  if (o.withReceiver !== false && o.roster !== true) {
    // The Store already holds the receiver state (a phone that was paired earlier).
    const has = await store.loadSync(COUPLE);
    if (has === null) {
      await store.commit({ sync: { coupleId: COUPLE, receiver: receiverText() } });
    }
  }
  const clock = new FakeClock(o.clockMs ?? NOW);
  const timer = new FakeTimer(clock);
  const random = new SpyRandom(new FakeRandom(o.seed ?? 1));
  const keys = new SpyKeys(await sharedKeys);
  const transport = new FakeSyncTransport();
  // The relay's clock is this phone's, unless a test says otherwise.
  transport.relayTimeMs = clock.now();
  let scripted: ((c: FakeSyncConnection) => void) | null = null;
  let relayed: ((c: FakeSyncConnection) => void) | null = null;
  transport.onOpen = (c) => {
    scripted?.(c);
    relayed?.(c);
  };
  const { ui, log } = uiLog();
  const hlc = new HlcClock(0n);
  const model = createState();
  const config: SyncDriverConfig = {
    coupleId: COUPLE.slice(),
    coupleKey: COUPLE_KEY.slice(),
    selfDeviceId: ME.id.slice(),
    signPk: ME.pk.slice(),
    model,
    hlc,
    ...(o.roster ? { roster: ROSTER } : {}),
    ...(o.known ? { knownOpTypes: o.known } : {}),
  };
  const client = createSyncClient({ transport, keys, clock, timer, random, store }, ui, config);
  const h: Harness = {
    client,
    store,
    transport,
    timer,
    clock,
    random,
    keys,
    hlc,
    model,
    log,
    script(s = {}) {
      const head = s.head ?? BigInt(s.ops?.length ?? 0);
      scripted = (c) => {
        const frames: SyncFrame[] = [
          {
            t: 'ready',
            headSeq: head,
            yourLastCounter: s.yourLast ?? 0n,
            expiresAtMs: 0n,
            partnerOnline: true,
          },
        ];
        if (s.ops && s.ops.length > 0) frames.push({ t: 'ops', items: s.ops });
        frames.push({ t: 'caught_up', headSeq: head });
        c.push(...frames);
      };
    },
    relay(r = {}) {
      let seq = 1000n;
      relayed = (c) => {
        c.onPut = (id, wire, conn) => {
          seq += 1n;
          if (r.ack !== false) conn.push({ t: 'ack', id, seq });
          if (r.echo) conn.push({ t: 'ops', items: [{ seq, env: wire }] });
        };
      };
    },
    async tick(ms) {
      timer.advanceTo(clock.now() + ms);
      await settle();
    },
    conn: (i = 0) => {
      const c = transport.connections[i];
      if (!c) throw new Error('no connection');
      return c;
    },
    async frame(...items) {
      h.conn(transport.connections.length - 1).push({ t: 'ops', items });
      await settle();
    },
  };
  return h;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await flush();
}

/** Starts the client over an empty relay and waits until it is live. */
async function live(h: Harness): Promise<void> {
  h.script();
  await h.client.start();
  await settle();
  expect(h.client.status()).toBe('live');
}

const containsBytes = (hay: Uint8Array, needle: Uint8Array): boolean => {
  const n = bytesToHex(needle);
  return bytesToHex(hay).includes(n);
};

const SELF_HEX = ME.hex;

describe('createSyncClient: connect, catch up, apply, write, echo', () => {
  for (const [name, make] of [
    ['FakeStore', () => new FakeStore()],
    ['ReferenceStore', () => new ReferenceStore()],
  ] as const) {
    it(`a full happy path: connect, catch up, receive an op into the model, write one, see its echo remove it from the outbox (${name})`, async () => {
      const h = await harness({ store: make() });
      h.script({ ops: [{ seq: 1n, env: partnerWire(1n) }] });
      h.relay({ echo: true });
      await h.client.start();
      await settle();

      // Connected, caught up, and the partner's idea is in the model and the Store.
      expect(h.client.status()).toBe('live');
      expect(h.log.statuses).toEqual(['connecting', 'catching_up', 'live']);
      expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
      const afterCatchUp = await h.store.loadSync(COUPLE);
      expect(afterCatchUp?.since).toBe(1n);
      expect(afterCatchUp?.ops.map((x) => x.counter)).toEqual([1n]);
      expect(h.log.models).toBeGreaterThan(0);

      // A local write: sealed, stored with its counter, shown at once, put on the wire.
      const r = await h.client.write(draftOf('mine'));
      expect(r).toEqual({ ok: true, counter: 1n });
      await settle();
      expect(ideaName(h.client.model(), SELF_HEX, 1)).toBe('mine');
      const puts = h.conn().puts;
      expect(puts).toHaveLength(1);
      expect(puts[0]?.id).toBe('1');

      // The echo returned in an ops frame: the entry left the outbox, the op is in the log.
      const after = await h.store.loadSync(COUPLE);
      expect(after?.outbox).toEqual([]);
      expect(after?.localCounter).toBe(1n);
      expect(after?.ops.map((x) => `${x.device === SELF_HEX ? 'me' : 'p'}${x.counter}`)).toEqual([
        'p1',
        'me1',
      ]);
      expect(h.client.notices()).toEqual([]);
      await h.client.stop();
    });
  }

  it('a write before any connection is stored and uploaded after catch-up', async () => {
    const h = await harness();
    // The relay never answers `open` until we say so: the phone is offline.
    h.transport.refuseNext({ kind: 'network' });
    await h.client.start();
    await settle();
    expect(h.client.status()).toBe('offline');
    const r = await h.client.write(draftOf('offline'));
    expect(r).toEqual({ ok: true, counter: 1n });
    expect((await h.store.loadSync(COUPLE))?.outbox).toHaveLength(1);
    expect(ideaName(h.client.model(), SELF_HEX, 1)).toBe('offline');

    h.script();
    h.relay();
    await h.tick(1000n);
    expect(h.client.status()).toBe('live');
    expect(h.conn().puts.map((p) => p.id)).toEqual(['1']);
    await h.client.stop();
  });

  it('starts from an empty Store with the roster from the config', async () => {
    const h = await harness({ roster: true, withReceiver: false });
    h.script({ ops: [{ seq: 1n, env: partnerWire(1n) }] });
    await h.client.start();
    await settle();
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    expect((await h.store.loadSync(COUPLE))?.receiver).not.toBeNull();
    await h.client.stop();
  });

  it('hint sends a hint only on a live connection', async () => {
    const h = await harness();
    await h.client.hint();
    await live(h);
    await h.client.hint();
    expect(h.conn().hints).toBe(1);
    await h.client.stop();
  });

  it('a payload the model cannot use raises one bad_item notice after the commit, through the notice path', async () => {
    const h = await harness();
    h.script({
      ops: [
        { seq: 1n, env: partnerWire(1n, { payload: utf8ToBytes('{"kind":') }) },
        { seq: 2n, env: partnerWire(2n, { payload: utf8ToBytes('{"kind":') }) },
      ],
    });
    await h.client.start();
    await settle();
    const bad = h.log.notices.filter((n) => n.code === 'bad_item');
    expect(bad).toEqual([{ code: 'bad_item', device: PARTNER.hex }]);
    expect(h.client.notices().filter((n) => n.code === 'bad_item')).toHaveLength(1);
    // Nothing of the payload text leaks into a notice.
    expect(
      JSON.stringify(h.log.all, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}` : v)),
    ).not.toContain('kind');
    await h.client.stop();
  });
});

describe('createSyncClient: persistence and failure', () => {
  it('commit rejects: no put is sent', async () => {
    const store = new FlakyStore();
    const h = await harness({ store });
    h.relay();
    await live(h);
    store.rejectRemaining = Infinity;
    const pending = h.client.write(draftOf('x'));
    await settle();
    for (let i = 0; i < 6; i++) await h.tick(2n ** BigInt(i) * 1000n);
    expect(h.conn().puts).toHaveLength(0);
    expect((await h.store.loadSync(COUPLE))?.outbox).toEqual([]);
    expect((await h.store.loadSync(COUPLE))?.localCounter ?? 0n).toBe(0n);
    expect(h.client.notices().map((n) => n.code)).toContain('storage_failed');
    expect(store.attempts).toBeGreaterThan(3);

    // The Store recovers: the same write is saved and only then sent.
    store.rejectRemaining = 0;
    await h.tick(300_000n);
    expect(await pending).toEqual({ ok: true, counter: 1n });
    expect((await h.store.loadSync(COUPLE))?.outbox.map((e) => e.counter)).toEqual([1n]);
    expect(h.conn().puts.map((p) => p.id)).toEqual(['1']);
    await h.client.stop();
  });

  it('a throwing effect leaves the persisted state unchanged', async () => {
    const h = await harness();
    await live(h);
    const before = await h.store.loadSync(COUPLE);
    const commits = h.store.commits;
    // The nonce draw throws inside the seal effect.
    h.random.throwOn = (n) => n === 24;
    expect(await h.client.write(draftOf('boom'))).toEqual({ ok: false, reason: 'seal_failed' });
    await settle();
    expect(await h.store.loadSync(COUPLE)).toEqual(before);
    expect(h.store.commits).toBe(commits);
    expect(h.conn().puts).toHaveLength(0);
    expect(ideaName(h.client.model(), SELF_HEX, 1)).toBeUndefined();

    // The counter was not burned.
    h.random.throwOn = null;
    expect(await h.client.write(draftOf('fine'))).toEqual({ ok: true, counter: 1n });

    // A signing failure behaves the same.
    h.keys.failSign = true;
    expect(await h.client.write(draftOf('nosig'))).toEqual({ ok: false, reason: 'seal_failed' });
    h.keys.failSign = false;
    expect(await h.client.write(draftOf('again'))).toEqual({ ok: true, counter: 2n });
    await h.client.stop();
  });

  it('a write whose commit answer is lost resolves maybe_saved with its counter', async () => {
    const h = await harness();
    await live(h);
    // The commit lands, then the next effect throws: the driver faults before it can say so.
    let boom = true;
    const realCancel = h.timer.cancel.bind(h.timer);
    h.timer.cancel = (id) => {
      if (boom && id === 'commit_retry') {
        boom = false;
        throw new Error('timer port failed');
      }
      realCancel(id);
    };
    const r = await h.client.write(draftOf('lost answer'));
    expect(r).toEqual({ ok: false, reason: 'maybe_saved', counter: 1n });
    // It did land.
    expect((await h.store.loadSync(COUPLE))?.outbox.map((e) => e.counter)).toEqual([1n]);
    await h.client.stop();
  });

  it('a write dropped before commit resolves not_started', async () => {
    const h = await harness();
    await live(h);
    let open: () => void = () => undefined;
    h.keys.gate = new Promise<void>((r) => {
      open = r;
    });
    const commits = h.store.commits;
    const p = h.client.write(draftOf('never saved'));
    await settle();
    // Sealing waits on the key; stop drops the write before any commit exists.
    const stopped = h.client.stop();
    expect(await p).toEqual({ ok: false, reason: 'not_started' });
    open();
    await stopped;
    expect(h.store.commits).toBe(commits);
    expect((await h.store.loadSync(COUPLE))?.outbox).toEqual([]);
  });

  it('stop during an in-flight seal leaves no payload copy that is not zero-filled', async () => {
    const h = await harness();
    await live(h);
    let open: () => void = () => undefined;
    h.keys.gate = new Promise<void>((r) => {
      open = r;
    });
    // Every copy the driver makes of a buffer that holds the draft's text.
    const copies: Uint8Array[] = [];
    const realSlice = Uint8Array.prototype.slice;
    Uint8Array.prototype.slice = function (this: Uint8Array, ...args: [number?, number?]) {
      const out = realSlice.apply(this, args);
      if (new TextDecoder().decode(out).includes('secret words')) copies.push(out);
      return out;
    };
    try {
      const p = h.client.write(draftOf('secret words'));
      await settle();
      const stopped = h.client.stop();
      expect(await p).toEqual({ ok: false, reason: 'not_started' });
      open();
      await stopped;
      await settle();
    } finally {
      Uint8Array.prototype.slice = realSlice;
    }
    expect(copies.length).toBeGreaterThan(0);
    for (const c of copies) expect(c.every((b) => b === 0)).toBe(true);
  });

  it('after restart the maybe_saved op is in the outbox exactly once', async () => {
    const h = await harness();
    h.relay();
    await live(h);
    let boom = true;
    const realCancel = h.timer.cancel.bind(h.timer);
    h.timer.cancel = (id) => {
      if (boom && id === 'commit_retry') {
        boom = false;
        throw new Error('timer port failed');
      }
      realCancel(id);
    };
    expect(await h.client.write(draftOf('once'))).toEqual({
      ok: false,
      reason: 'maybe_saved',
      counter: 1n,
    });
    // The fault restarts the client from the Store after a short wait.
    await settle();
    await h.tick(1000n);
    await settle();
    expect(h.client.status()).toBe('live');
    const saved = await h.store.loadSync(COUPLE);
    expect(saved?.outbox.map((e) => e.counter)).toEqual([1n]);
    expect(saved?.localCounter).toBe(1n);
    // Shown once, sent once, under the counter the app was told.
    expect(h.client.model().ideas.size).toBe(1);
    expect(ideaName(h.client.model(), SELF_HEX, 1)).toBe('once');
    expect(h.conn(1).puts.map((x) => x.id)).toEqual(['1']);
    // The next write does not reuse the counter.
    expect(await h.client.write(draftOf('next'))).toEqual({ ok: true, counter: 2n });
    await h.client.stop();
  });

  it('a space_deleted frame is a hint: the client reconnects, counts it and keeps working', async () => {
    const h = await harness();
    await live(h);
    h.conn().push({ t: 'space_deleted', deletedAtMs: 5n });
    await settle();
    expect(h.client.status()).toBe('offline');
    expect(h.conn().closedByClient).toBe(true);
    const codes = h.client.notices().map((n) => n.code);
    expect(codes).toContain('cannot_reach');
    expect(codes).not.toContain('space_deleted');
    expect((await h.store.loadSync(COUPLE))?.unreachable).toMatchObject({
      attempts: 1,
      launches: 1,
    });
    // Writes are still taken while it reconnects; the normal backoff opens a new socket.
    expect(await h.client.write(draftOf('still here'))).toEqual({ ok: true, counter: 1n });
    h.script();
    await h.tick(1000n);
    expect(h.transport.opens).toHaveLength(2);
    expect(h.client.status()).toBe('live');
    // A relay that is really there clears the evidence.
    expect((await h.store.loadSync(COUPLE))?.unreachable).toBeUndefined();
    expect(h.client.notices().map((n) => n.code)).not.toContain('cannot_reach');
    await h.client.stop();
  });

  it('dispatch refuses answer events', async () => {
    const h = await harness();
    await live(h);
    const opens = h.transport.opens.length;
    const commits = h.store.commits;
    const forged = [
      { type: 'closed', conn: 1, reason: { kind: 'network' } },
      { type: 'commit_done', batchId: 1 },
      { type: 'commit_failed', batchId: 1 },
      {
        type: 'ops_processed',
        batchId: 1,
        items: [],
        parts: {},
        stopped: {},
        openGaps: [],
      },
      { type: 'op_sealed', opId: 1, wire: new Uint8Array(10) },
      { type: 'seal_failed', opId: 1 },
      { type: 'own_wires_loaded', reqId: 1, wires: [] },
      { type: 'own_wires_failed', reqId: 1 },
      { type: 'connection_opened', conn: 1 },
      { type: 'timer_fired', id: 'reconnect' },
      { type: 'stream_resumed', device: PARTNER.hex },
      { type: 'space_deleted', conn: 1, deletedAtMs: 1n },
      {
        type: 'ready',
        conn: 1,
        headSeq: 0n,
        yourLastCounter: 0n,
        expiresAtMs: 0n,
        partnerOnline: true,
      },
      { type: 'start', coupleId: COUPLE, persisted: null },
      { type: 'nonsense' },
    ];
    for (const e of forged) await h.client.dispatch(e as never);
    await settle();
    expect(h.client.status()).toBe('live');
    expect(h.timer.pending()).not.toContain('reconnect');
    expect(h.transport.opens).toHaveLength(opens);
    expect(h.store.commits).toBe(commits);
    expect(h.client.notices()).toEqual([]);

    // @ts-expect-error an answer event is not a driver event
    await h.client.dispatch({ type: 'commit_done', batchId: 1 });

    // `retry` is the one event the app may send.
    h.conn().fail({ kind: 'network' });
    await settle();
    expect(h.client.status()).toBe('offline');
    h.script();
    await h.client.dispatch({ type: 'retry' });
    await settle();
    expect(h.transport.opens).toHaveLength(opens + 1);
    expect(h.client.status()).toBe('live');
    await h.client.stop();
  });

  it('restart resumes from Store: cursor, outbox and receiver are reloaded', async () => {
    const store = new FakeStore();
    const first = await harness({ store });
    first.script({ ops: [{ seq: 1n, env: partnerWire(1n) }] });
    await first.client.start();
    await settle();
    await first.client.write(draftOf('unsent'));
    await first.client.stop();
    const saved = await store.loadSync(COUPLE);
    expect(saved?.since).toBe(1n);
    expect(saved?.outbox.map((e) => e.counter)).toEqual([1n]);

    // A new launch over the same Store opens from the saved cursor.
    const second = await harness({ store, seed: 2 });
    second.script({ head: 1n });
    await second.client.start();
    await settle();
    expect(second.transport.opens[0]?.since).toBe(1n);
    // The receiver was reloaded: the same op again is a duplicate, not applied twice.
    await second.frame({ seq: 2n, env: partnerWire(1n) });
    expect(
      (await store.loadSync(COUPLE))?.ops.filter((o) => o.device === PARTNER.hex),
    ).toHaveLength(1);
    // The model was rebuilt from the log.
    expect(ideaName(second.client.model(), PARTNER.hex, 1)).toBe('idea 1');

    // restart() on a live client reloads again and reconnects from the committed cursor.
    second.script({ head: 2n });
    await second.client.restart();
    await settle();
    expect(second.transport.opens).toHaveLength(2);
    expect(second.transport.opens[1]?.since).toBe(2n);
    expect(second.conn(0).closedByClient).toBe(true);
    expect(second.client.status()).toBe('live');
    await second.client.stop();
  });

  it('restart re-sends an unechoed outbox wire after catch-up and never re-seals', async () => {
    const store = new FakeStore();
    const first = await harness({ store });
    await live(first);
    expect(await first.client.write(draftOf('keep'))).toEqual({ ok: true, counter: 1n });
    const stored = (await store.loadSync(COUPLE))?.outbox[0]?.wire;
    expect(stored).toBeDefined();
    await first.client.stop();

    const second = await harness({ store, seed: 77 });
    second.script();
    await second.client.start();
    await settle();
    expect(second.client.status()).toBe('live');
    const puts = second.conn().puts;
    expect(puts).toHaveLength(1);
    expect(puts[0]?.wire).toEqual(stored);
    // Only the launch id was drawn: no 24 byte nonce, so nothing was sealed again.
    expect(second.random.sizes.filter((n) => n === 24)).toEqual([]);
    expect((await store.loadSync(COUPLE))?.outbox.map((e) => e.counter)).toEqual([1n]);
    await second.client.stop();
  });

  it('restart re-applies unechoed outbox wires to the model', async () => {
    const store = new FakeStore();
    const first = await harness({ store });
    await live(first);
    await first.client.write(draftOf('edit before the echo', hlcAt(NOW + 5000n)));
    await first.client.stop();

    const second = await harness({ store, seed: 5 });
    // No relay frames at all: the phone is offline after the restart.
    second.transport.refuseNext({ kind: 'network' });
    await second.client.start();
    await settle();
    expect(second.client.status()).toBe('offline');
    expect(ideaName(second.client.model(), SELF_HEX, 1)).toBe('edit before the echo');
    // The clock saw the op, so the next local edit sorts after it.
    expect(second.hlc.value).toBeGreaterThanOrEqual(hlcAt(NOW + 5000n));
    await second.client.stop();
  });

  it('a failed commit reloads model, receiver and hlc from the Store', async () => {
    const store = new FlakyStore();
    const h = await harness({ store });
    h.script();
    await h.client.start();
    await settle();
    expect(h.client.status()).toBe('live');
    const idea = hlcAt(NOW + 9000n, 3n);
    store.rejectRemaining = Infinity;
    await h.frame({ seq: 1n, env: partnerWire(1n, { hlc: idea }) });
    // The model ran ahead of the Store while the commit was retried.
    for (let i = 0; i < 8; i++) await h.tick(2n ** BigInt(i) * 1000n);
    expect((await store.loadSync(COUPLE))?.ops).toEqual([]);
    // Rolled back: the in-memory model forgot the batch and the app's clock never saw it.
    expect(h.client.model().ideas.size).toBe(0);
    expect(h.hlc.value).toBe(0n);

    // The relay sends it again after the Store is back. A receiver that had kept the batch would
    // call it a duplicate and the model would stay empty.
    store.rejectRemaining = 0;
    await h.tick(300_000n);
    expect(h.client.status()).toBe('live');
    await h.frame({ seq: 1n, env: partnerWire(1n, { hlc: idea }) });
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    const saved = await store.loadSync(COUPLE);
    expect(saved?.ops).toHaveLength(1);
    expect(saved?.hlc).toBe(idea);
    expect(saved?.since).toBe(1n);
    await h.client.stop();
  });

  it('a throw from processOps reloads from the Store', async () => {
    const POISON = 0x0777;
    let armed = true;
    const known = new Set<number>([...KNOWN_OP_TYPES, POISON]);
    const guarded: ReadonlySet<number> = {
      ...known,
      has: (t: number) => {
        if (armed && t === POISON) throw new Error('poisoned');
        return known.has(t);
      },
    } as unknown as ReadonlySet<number>;
    const h = await harness({ known: guarded });
    h.script({
      ops: [
        { seq: 1n, env: partnerWire(1n) },
        { seq: 2n, env: partnerWire(2n, { opType: POISON, payload: json({}) }) },
      ],
    });
    await h.client.start();
    await settle();

    // The first op changed the model in place before the second one threw; nothing was saved.
    expect(h.client.model().ideas.size).toBe(0);
    expect((await h.store.loadSync(COUPLE))?.ops).toEqual([]);
    expect((await h.store.loadSync(COUPLE))?.since).toBe(0n);
    expect(h.client.status()).toBe('offline');
    expect(h.log.notices.map((n) => n.code)).toContain('internal_error');
    expect(h.timer.pending().length).toBeGreaterThan(0);

    // After the wait the phone reconnects from the Store and the same frame goes through.
    armed = false;
    await h.tick(1000n);
    await h.tick(1000n);
    expect(h.transport.opens.length).toBe(2);
    expect(h.client.status()).toBe('live');
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    expect((await h.store.loadSync(COUPLE))?.since).toBe(2n);
    expect(h.client.notices().map((n) => n.code)).not.toContain('internal_error');
    await h.client.stop();
  });

  it('highestSentCounter is what processOps receives', async () => {
    // The Store lost the local counter (1) but the outbox still holds counter 3: our highest
    // sent counter is 3, so the partner's vv entry for 3 is not forged.
    const store = new FakeStore();
    await store.commit({
      sync: {
        coupleId: COUPLE,
        receiver: receiverText(),
        localCounter: 1n,
        outbox: { add: [{ counter: 3n, wire: ownWire(3n) }] },
      },
    });
    const h = await harness({ store });
    h.script({
      ops: [
        {
          seq: 1n,
          env: partnerWire(1n, { vv: [{ deviceId: ME.id, counter: 3n }] }),
        },
      ],
    });
    await h.client.start();
    await settle();
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    expect(h.client.notices().map((n) => n.code)).not.toContain('bad_item');

    // And a vv entry above it is still a bad item.
    await h.frame({
      seq: 2n,
      env: partnerWire(2n, { vv: [{ deviceId: ME.id, counter: 4n }] }),
    });
    expect(h.client.notices().map((n) => n.code)).toContain('bad_item');
    await h.client.stop();
  });
});

describe('createSyncClient: secrets and shutdown', () => {
  it('hello is signed over the challenge with Keys.sign and the secret never appears', async () => {
    const store = new FakeStore();
    const h = await harness({ store });
    h.script({ ops: [{ seq: 1n, env: partnerWire(1n, { payload: utf8ToBytes('{"x":') }) }] });
    h.relay();
    await h.client.start();
    await settle();
    await h.client.write(draftOf('secret check'));
    await settle();

    const c = h.conn();
    expect(c.hellos).toHaveLength(1);
    const hello = c.hellos[0];
    const message = sigWsInput({
      coupleId: COUPLE,
      origin: c.challenge.origin,
      nonce: c.challenge.nonce,
      deviceId: ME.id,
      proto: hello?.proto ?? 0,
      epoch: hello?.epoch ?? 0,
      since: 0n,
    });
    expect(hello?.sig).toBeDefined();
    expect(ed25519.verify(hello?.sig ?? new Uint8Array(), message, ME.pk, { zip215: false })).toBe(
      true,
    );
    expect(h.keys.signed[0]).toEqual(message);
    // Only `sign` was used: the signing seed, the KEM key and key generation never crossed the port.
    expect(h.keys.others).toEqual([]);

    // The seed is in no wire, hello, Store record or notice.
    const stored = await store.loadSync(COUPLE);
    const blobs: Uint8Array[] = [
      ...c.puts.map((p) => p.wire),
      ...c.hellos.map((x) => x.sig),
      ...(stored?.ops.map((o) => o.wire) ?? []),
      ...(stored?.outbox.map((o) => o.wire) ?? []),
      utf8ToBytes(stored?.receiver ?? ''),
      utf8ToBytes(
        JSON.stringify(h.log.all, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}` : v)),
      ),
    ];
    for (const b of blobs) {
      expect(containsBytes(b, ME.sk)).toBe(false);
      expect(containsBytes(b, COUPLE_KEY)).toBe(false);
    }
    await h.client.stop();
  });

  it('stop cancels timers and closes with no further events', async () => {
    const h = await harness();
    h.script();
    await h.client.start();
    await settle();
    // Leave an unacked put so the outbox timer is armed too.
    await h.client.write(draftOf('pending'));
    await settle();
    expect(h.timer.pending().length).toBeGreaterThan(0);

    await h.client.stop();
    expect(h.timer.pending()).toEqual([]);
    expect(h.conn().closedByClient).toBe(true);

    const commits = h.store.commits;
    const opens = h.transport.opens.length;
    const seen = h.log.all.length;
    const puts = h.conn().puts.length;
    h.conn().push({ t: 'ops', items: [{ seq: 5n, env: partnerWire(1n) }] });
    await h.tick(10n * 60n * 60n * 1000n);
    await h.client.hint();
    expect(await h.client.write(draftOf('late'))).toEqual({ ok: false, reason: 'not_started' });
    await h.client.restart();
    await settle();
    expect(h.store.commits).toBe(commits);
    expect(h.transport.opens).toHaveLength(opens);
    expect(h.log.all).toHaveLength(seen);
    expect(h.conn().puts).toHaveLength(puts);
    expect(h.conn().hints).toBe(0);
  });

  it('a frame the protocol does not allow drops the connection and waits', async () => {
    const h = await harness();
    await live(h);
    h.conn().push({ t: 'ops', items: [{ seq: 1, env: partnerWire(1n) }] } as never);
    await settle();
    expect(h.conn().closedByClient).toBe(true);
    expect(h.client.status()).toBe('offline');
    expect(h.timer.pending()).toContain('reconnect');
    expect(h.client.model().ideas.size).toBe(0);
    await h.client.stop();
  });

  it('stop while the socket is still opening closes it when it arrives', async () => {
    const h = await harness();
    const gate: { open: () => void; wait: Promise<void> } = (() => {
      let open: () => void = () => undefined;
      const wait = new Promise<void>((r) => {
        open = r;
      });
      return { open, wait };
    })();
    const realOpen = h.transport.open.bind(h.transport);
    h.transport.open = async (p) => {
      await gate.wait;
      return realOpen(p);
    };
    await h.client.start();
    await settle();
    expect(h.transport.connections).toHaveLength(0);
    await h.client.stop();
    gate.open();
    await settle();
    expect(h.transport.connections).toHaveLength(1);
    expect(h.conn().closedByClient).toBe(true);
    expect(h.conn().hellos).toHaveLength(0);
  });
});

describe('createSyncClient: selectors', () => {
  it('partnerStalled fires at 24 hours and not before', async () => {
    const h = await harness();
    h.relay();
    await live(h);
    // No partner op yet: nothing says they missed anything, however old our op is.
    expect(await h.client.write(draftOf('old'))).toEqual({ ok: true, counter: 1n });
    expect(h.client.partnerStalled(NOW + 72n * HOUR)).toBe(false);

    // The partner writes without having seen our op (vv[me] = 0).
    await h.frame({ seq: 2n, env: partnerWire(1n) });
    expect(STALL_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    expect(h.client.partnerStalled(NOW + BigInt(STALL_WINDOW_MS) - 1n)).toBe(false);
    expect(h.client.partnerStalled(NOW + BigInt(STALL_WINDOW_MS))).toBe(true);

    // The partner's next op names our counter 1: it received it.
    await h.frame({
      seq: 3n,
      env: partnerWire(2n, { vv: [{ deviceId: ME.id, counter: 1n }] }),
    });
    expect(h.client.partnerStalled(NOW + 72n * HOUR)).toBe(false);
    await h.client.stop();
  });

  it('a clock a day ahead of the relay stops the client with clock_skew, and no stall is claimed (finding 4)', async () => {
    const h = await harness();
    // The relay says it is a day earlier than this phone thinks.
    h.transport.relayTimeMs = NOW - 24n * HOUR;
    h.script();
    await h.client.start();
    await settle();
    expect(h.client.status()).toBe('offline');
    expect(h.conn().hellos).toEqual([]);
    expect(h.log.notices.map((n) => n.code)).toContain('clock_skew');
    const skew = h.log.notices.find((n) => n.code === 'clock_skew');
    expect(skew?.serverTimeMs).toBe(NOW - 24n * HOUR);
    // An op sent just now is "a day old" on the skewed clock; that alone proves nothing.
    expect(await h.client.write(draftOf('fresh'))).toEqual({ ok: true, counter: 1n });
    await h.frame({ seq: 2n, env: partnerWire(1n) });
    expect(h.client.partnerStalled(NOW + 25n * HOUR)).toBe(false);
    await h.client.stop();
  });

  it('a clock within five minutes of the relay is trusted', async () => {
    const h = await harness();
    h.transport.relayTimeMs = NOW + 4n * 60_000n;
    await live(h);
    expect(h.log.notices.map((n) => n.code)).not.toContain('clock_skew');
    await h.client.stop();
  });

  it('no stall is claimed before one connection has shown the clock agrees with the relay', async () => {
    const h = await harness();
    h.script();
    // Not started: nothing has been checked against the relay.
    expect(h.client.partnerStalled(NOW + 72n * HOUR)).toBe(false);
  });

  it('partnerStalled uses the partner newest logged op after a restart', async () => {
    const store = new FakeStore();
    const first = await harness({ store });
    first.relay({ echo: true });
    await live(first);
    await first.client.write(draftOf('mine'));
    await first.frame({ seq: 2000n, env: partnerWire(1n) });
    await first.client.stop();

    const second = await harness({ store, seed: 4 });
    second.script({ head: 2000n });
    await second.client.start();
    await settle();
    expect(second.client.partnerStalled(NOW + BigInt(STALL_WINDOW_MS) - 1n)).toBe(false);
    expect(second.client.partnerStalled(NOW + BigInt(STALL_WINDOW_MS))).toBe(true);
    await second.client.stop();
  });

  it('needsUpdate follows update_required and clears after resumeAfterUpdate', async () => {
    const without = new Set([...KNOWN_OP_TYPES].filter((t) => t !== OP.IDEA_CREATE));
    const h = await harness({ known: without });
    h.script({
      ops: [
        // Critical flag on a type this build does not know: the stream stops.
        { seq: 1n, env: partnerWire(1n, { flags: 1 }) },
      ],
    });
    await h.client.start();
    await settle();
    expect(h.client.needsUpdate()).toBe(true);
    expect(h.client.notices()).toContainEqual({ code: 'update_required', device: PARTNER.hex });
    expect(h.client.model().ideas.size).toBe(0);

    // The app was updated: the new build knows the type. The relay serves the rest again.
    h.script({ head: 1n });
    await h.client.resumeAfterUpdate(KNOWN_OP_TYPES);
    await settle();
    expect(h.client.needsUpdate()).toBe(false);
    expect(h.log.cleared).toContainEqual({ code: 'update_required', device: PARTNER.hex });
    // The raw item that stopped the stream was applied.
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    const saved = await h.store.loadSync(COUPLE);
    expect(saved?.ops.map((o) => o.counter)).toEqual([1n]);
    await h.client.stop();
  });

  it('resumeAfterUpdate waits while a batch is still being saved, then runs', async () => {
    const store = new FlakyStore();
    const without = new Set([...KNOWN_OP_TYPES].filter((t) => t !== OP.IDEA_CREATE));
    const h = await harness({ store, known: without });
    h.script({ ops: [{ seq: 1n, env: partnerWire(1n, { flags: 1 }) }] });
    await h.client.start();
    await settle();
    expect(h.client.needsUpdate()).toBe(true);

    // A later frame is being saved when the app asks to resume: the commit keeps failing.
    store.rejectRemaining = Infinity;
    await h.frame({ seq: 2n, env: partnerWire(2n) });
    let done = false;
    const resumed = h.client.resumeAfterUpdate(KNOWN_OP_TYPES).then(() => {
      done = true;
    });
    await settle();
    expect(done).toBe(false);
    expect(h.client.model().ideas.size).toBe(0);

    store.rejectRemaining = 0;
    await h.tick(10_000n);
    await resumed;
    expect(done).toBe(true);
    expect(h.client.needsUpdate()).toBe(false);
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    await h.client.stop();
  });

  it('a notice from the resume path is raised, not lost', async () => {
    const without = new Set([...KNOWN_OP_TYPES].filter((t) => t !== OP.IDEA_CREATE));
    const h = await harness({ known: without });
    h.script({
      ops: [{ seq: 1n, env: partnerWire(1n, { flags: 1, payload: utf8ToBytes('{"kind":') }) }],
    });
    await h.client.start();
    await settle();
    expect(h.client.needsUpdate()).toBe(true);
    expect(h.client.notices().map((n) => n.code)).not.toContain('bad_item');

    h.script({ head: 1n });
    await h.client.resumeAfterUpdate(KNOWN_OP_TYPES);
    await settle();
    expect(h.client.notices()).toContainEqual({ code: 'bad_item', device: PARTNER.hex });
    expect(h.client.needsUpdate()).toBe(false);
    await h.client.stop();
  });

  it('resumeAfterUpdate opens ops skipped as unknown and applies them', async () => {
    const without = new Set([...KNOWN_OP_TYPES].filter((t) => t !== OP.IDEA_CREATE));
    const h = await harness({ known: without });
    h.script({ ops: [{ seq: 1n, env: partnerWire(1n) }] });
    await h.client.start();
    await settle();
    expect(h.client.needsUpdate()).toBe(false);
    expect(h.client.model().ideas.size).toBe(0);
    // The op is in the log with its wire.
    expect((await h.store.loadSync(COUPLE))?.ops).toHaveLength(1);

    await h.client.resumeAfterUpdate(KNOWN_OP_TYPES);
    await settle();
    expect(ideaName(h.client.model(), PARTNER.hex, 1)).toBe('idea 1');
    expect(h.hlc.value).toBeGreaterThanOrEqual(hlcAt(NOW));
    expect((await h.store.loadSync(COUPLE))?.hlc).toBeGreaterThanOrEqual(hlcAt(NOW));
    await h.client.stop();
  });

  it('endOfSpaceSuspected needs 24 hours across 3 launches', async () => {
    const store = new FakeStore();
    const attempt = async (seedN: number, at: bigint) => {
      const h = await harness({ store, seed: seedN, clockMs: at });
      h.transport.refuseNext({ kind: 'not_found' });
      await h.client.start();
      await settle();
      const out = {
        suspected: (ms: bigint) => h.client.endOfSpaceSuspected(ms),
        notices: h.client.notices().map((n) => n.code),
      };
      await h.client.stop();
      return out;
    };
    const t0 = NOW;
    const l1 = await attempt(11, t0);
    expect(l1.notices).toContain('cannot_reach');
    expect((await store.loadSync(COUPLE))?.unreachable).toMatchObject({
      sinceMs: t0,
      attempts: 1,
      launches: 1,
    });
    // One launch alone never ends a space, however long it has been.
    expect(l1.suspected(t0 + 100n * HOUR)).toBe(false);

    await attempt(12, t0 + HOUR);
    expect((await store.loadSync(COUPLE))?.unreachable).toMatchObject({ attempts: 2, launches: 2 });
    const l3 = await attempt(13, t0 + 2n * HOUR);
    expect((await store.loadSync(COUPLE))?.unreachable).toMatchObject({ attempts: 3, launches: 3 });
    // Three launches in two hours is not 24 hours of attempts.
    expect(l3.suspected(t0 + 2n * HOUR)).toBe(false);
    expect(l3.suspected(t0 + 24n * HOUR - 1n)).toBe(false);
    expect(l3.suspected(t0 + 24n * HOUR)).toBe(true);

    // A later launch that gets through clears the record.
    const ok = await harness({ store, seed: 14, clockMs: t0 + 30n * HOUR });
    ok.script();
    await ok.client.start();
    await settle();
    expect(ok.client.status()).toBe('live');
    expect((await store.loadSync(COUPLE))?.unreachable).toBeUndefined();
    expect(ok.client.endOfSpaceSuspected(t0 + 100n * HOUR)).toBe(false);
    await ok.client.stop();
  });

  it('two launches over 30 hours are not enough', async () => {
    const store = new FakeStore();
    for (const [seedN, at] of [
      [21, NOW],
      [22, NOW + 30n * HOUR],
    ] as const) {
      const h = await harness({ store, seed: seedN, clockMs: at });
      h.transport.refuseNext({ kind: 'not_found' });
      await h.client.start();
      await settle();
      expect(h.client.endOfSpaceSuspected(NOW + 40n * HOUR)).toBe(false);
      await h.client.stop();
    }
    expect((await store.loadSync(COUPLE))?.unreachable).toMatchObject({ launches: 2 });
  });

  it('the unreachable count moves only after the Store holds it', async () => {
    const store = new FlakyStore();
    const attempt = async (seedN: number, at: bigint, failCommit: boolean) => {
      const h = await harness({ store, seed: seedN, clockMs: at });
      h.transport.refuseNext({ kind: 'not_found' });
      store.rejectRemaining = failCommit ? 1 : 0;
      await h.client.start();
      await settle();
      const out = (ms: bigint) => h.client.endOfSpaceSuspected(ms);
      await h.client.stop();
      return out;
    };
    await attempt(41, NOW, false);
    await attempt(42, NOW + HOUR, false);
    const third = await attempt(43, NOW + 2n * HOUR, true);
    // The third launch's attempt was not saved, so it is not counted either in memory or on disk.
    expect((await store.loadSync(COUPLE))?.unreachable).toMatchObject({ attempts: 2, launches: 2 });
    expect(third(NOW + 24n * HOUR)).toBe(false);
  });

  it('unauthenticated refusals do not count toward the end of the space', async () => {
    const store = new FakeStore();
    for (const seedN of [31, 32, 33]) {
      const h = await harness({ store, seed: seedN, clockMs: NOW + BigInt(seedN) * 20n * HOUR });
      h.transport.refuseNext({ kind: 'unauthenticated' });
      await h.client.start();
      await settle();
      expect(h.client.endOfSpaceSuspected(NOW + 1000n * HOUR)).toBe(false);
      await h.client.stop();
    }
    expect((await store.loadSync(COUPLE))?.unreachable).toBeUndefined();
  });
});

describe('createSyncClient: canonical state', () => {
  it('the model after restart equals the model that was live', async () => {
    const store = new FakeStore();
    const first = await harness({ store });
    first.relay({ echo: true });
    first.script({ ops: [{ seq: 1n, env: partnerWire(1n) }] });
    await first.client.start();
    await settle();
    await first.client.write(draftOf('a'));
    await first.client.write(draftOf('b', hlcAt(NOW, 9n)));
    await settle();
    const live = canonicalState(first.client.model());
    await first.client.stop();

    const second = await harness({ store, seed: 8 });
    second.script({ head: 1002n });
    await second.client.start();
    await settle();
    expect(canonicalState(second.client.model())).toBe(live);
    await second.client.stop();
  });
});
