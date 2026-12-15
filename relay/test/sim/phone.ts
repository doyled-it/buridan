// A simulated phone: the real pairing drivers, wired to the real relay.
//
// The ports are the ones core defines. `Transport` talks to the Worker through `fetch` and a real
// WebSocket (transport.ts). `Clock` and `Timer` share the relay's test clock (world.ts). `Keys`,
// `Store` and `Random` are core's in-memory fakes, which hold real Ed25519 and X-Wing keys. The
// `Outbox` is the real `createPrePairingOutbox` (sync-client Task 8b): it seals the ops the phone
// wrote before pairing and a `device_add` for the joiner, in one commit to the store's outbox.
// `SimOutbox` is a thin adapter: it builds the real one once the phone has its device record and
// keeps the wires it queued for a test to read.
//
// After pairing, a phone can open a raw sync socket (`openSync`), upload what its outbox holds,
// seal and send an op of its own, and open what the other phone sent with `receive.ts`. The sync
// client simulation (sync-phone.ts) starts the real `SyncClient` over the same keys and store.

import {
  DraftWriter,
  HlcClock,
  addDevice,
  coupleIdOf,
  createInviterDriver,
  createJoinerDriver,
  createPrePairingOutbox,
  createReceiverState,
  createSoloWriter,
  decodeDR,
  deviceIdOf,
  encodeDeviceAdd,
  hlcPack,
  makeDeviceRecord,
  receiveOp,
  sealOp,
} from '@buridan/core';
import type {
  DeviceRecord,
  OpDraft,
  SoloWriteResult,
  SoloWriter,
  InviterDriver,
  InviterUi,
  JoinerDriver,
  JoinerUi,
  Outbox,
  PersistedInviter,
  PersistedJoiner,
  ReceiveOutcome,
  ReceiverState,
  RosterEntry,
} from '@buridan/core';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import type { Space } from '../../src/space';
import { type Frame, decodeB64u } from '../client';
import { b64u, toHex } from '../fixtures';
import { FakeKeys, FakeRandom, FakeStore } from '../../../core/test/sync/fakes';
import { makePairingTransport } from './core-adapters';
import { PhoneSocket, RelayTransport, Refused, authenticate } from './transport';
import { SimClock, SimTimer, simNowMs, tracked } from './world';

/** A data op type of the stub outbox: 0x0100 is the first type outside the system space. */
export const SIM_DATA_OP = 0x0101;
/** The data op types a build that knows the sim's data op passes to `receive`. */
export const SIM_KNOWN_OPS: ReadonlySet<number> = new Set([SIM_DATA_OP]);

const text = new TextEncoder();
const textOf = (b: Uint8Array): string => new TextDecoder().decode(b);

/** A small stable number from a name, to seed each phone's randomness differently. */
function seedOf(name: string): number {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** Real keys, plus the signing seed, which the stub outbox needs because `sealOp` takes it. */
export class SimKeys extends FakeKeys {
  private seed: Uint8Array | null = null;

  override async generateDevice(seeds: { sign: Uint8Array; kem: Uint8Array }) {
    const out = await super.generateDevice(seeds);
    this.seed = seeds.sign.slice();
    return out;
  }

  override discard(): Promise<void> {
    this.seed?.fill(0);
    this.seed = null;
    return super.discard();
  }

  /** Test only. The app's `Keys` never hands out the signing key. */
  signingSeedForTests(): Uint8Array {
    if (!this.seed) throw new Error('no device keys');
    return this.seed.slice();
  }

  private kemGate: Promise<void> | null = null;

  /**
   * A slow key store: `kemSecret()` waits until the returned `release` is called. Used to keep a
   * welcome from opening while the clock moves.
   */
  holdKemSecret(): () => void {
    let release!: () => void;
    this.kemGate = new Promise<void>((resolve) => {
      release = () => {
        this.kemGate = null;
        resolve();
      };
    });
    return release;
  }

  override async kemSecret(): Promise<Uint8Array> {
    if (this.kemGate) await this.kemGate;
    return super.kemSecret();
  }
}

// ---- what a phone's screens would have shown ----

export type InviterLog = {
  qrs: Uint8Array[];
  allow: Array<[string, string]>;
  yesno: Array<[string, string]>;
  notices: string[];
  paired: Array<[string, string]>;
};

export type JoinerLog = {
  /** `showConfirming`: "Paired with <inviter>" before the inviter's Yes (protocol 6.2 step 6). */
  confirming: string[];
  paired: string[];
  startOver: Array<[string, string | undefined]>;
  notices: string[];
};

// ---- the relay's side, read from the Durable Object ----

/** One row of the relay's `joins` table, as a test reads it. */
export type RelayJoin = {
  joinId: Uint8Array;
  status: string;
  hasWelcome: boolean;
  hasConfirm: boolean;
  hasExtra: boolean;
  expiresAt: number;
};

export type RelayProbe = {
  devices(): Promise<Array<{ slot: number; deviceId: Uint8Array }>>;
  pairedAt(): Promise<number | null>;
  joinStatuses(): Promise<string[]>;
  hasInvite(): Promise<boolean>;
  /** The join rows, oldest first. */
  joins(): Promise<RelayJoin[]>;
  /** The invite row, or null when there is none. */
  invite(): Promise<{
    verifier: Uint8Array;
    expiresAt: number;
    wrongTokens: number;
    burned: boolean;
  } | null>;
  /** The seq of the newest op in the relay's log (0 when empty). */
  headSeq(): Promise<number>;
  /** How many ops the relay's log holds. */
  opCount(): Promise<number>;
  /** The log as the relay holds it: seq, author device id (hex) and author counter, by seq. */
  opLog(): Promise<Array<{ seq: number; device: string; counter: number }>>;
  /** The envelopes the relay holds, by seq. */
  envs(): Promise<Uint8Array[]>;
  /** Per registered device (hex id): the highest counter the relay accepted from it. */
  lastCounters(): Promise<Record<string, number>>;
  /** True once the space is gone (deleted, so only a tombstone is left, or never there). */
  ended(): Promise<boolean>;
  /** The Durable Object's alarm time, or null when none is set. */
  alarmAt(): Promise<number | null>;
  /** Runs the relay's alarm now (the sim moves time itself, so the real alarm never fires). */
  runAlarm(): Promise<boolean>;
  /** How many sockets the space holds open right now. */
  sockets(): Promise<number>;
};

export function probeOf(env: SimEnv, coupleId: Uint8Array): RelayProbe {
  const stub = env.SPACE.getByName(b64u(coupleId));
  const rows = (query: string) =>
    runInDurableObject(stub, (_i, state) => state.storage.sql.exec(query).toArray());
  return {
    async devices() {
      return (await rows('SELECT slot, device_id FROM devices ORDER BY slot')).map((r) => ({
        slot: Number(r.slot),
        deviceId: new Uint8Array(r.device_id as ArrayBuffer),
      }));
    },
    async pairedAt() {
      const r = (await rows('SELECT paired_at FROM space WHERE id = 1'))[0];
      return r && r.paired_at !== null ? Number(r.paired_at) : null;
    },
    async joinStatuses() {
      return (await rows('SELECT status FROM joins')).map((r) => String(r.status));
    },
    async hasInvite() {
      return (await rows('SELECT 1 FROM invite')).length > 0;
    },
    async joins() {
      return (
        await rows(
          `SELECT join_id, status, welcome IS NOT NULL AS w, confirm IS NOT NULL AS c,
             extra IS NOT NULL AS x, expires_at FROM joins ORDER BY created_at, rowid`,
        )
      ).map((r) => ({
        joinId: new Uint8Array(r.join_id as ArrayBuffer),
        status: String(r.status),
        hasWelcome: Number(r.w) === 1,
        hasConfirm: Number(r.c) === 1,
        hasExtra: Number(r.x) === 1,
        expiresAt: Number(r.expires_at),
      }));
    },
    async invite() {
      const r = (
        await rows('SELECT verifier, expires_at, wrong_tokens, burned FROM invite WHERE id = 1')
      )[0];
      if (!r) return null;
      return {
        verifier: new Uint8Array(r.verifier as ArrayBuffer),
        expiresAt: Number(r.expires_at),
        wrongTokens: Number(r.wrong_tokens),
        burned: Number(r.burned) === 1,
      };
    },
    async headSeq() {
      const r = (await rows('SELECT seq FROM ops ORDER BY seq DESC LIMIT 1'))[0];
      return Number(r?.seq ?? 0);
    },
    async opCount() {
      return Number((await rows('SELECT COUNT(*) AS n FROM ops'))[0]?.n ?? 0);
    },
    async opLog() {
      return (await rows('SELECT seq, device_id, counter FROM ops ORDER BY seq')).map((r) => ({
        seq: Number(r.seq),
        device: toHex(new Uint8Array(r.device_id as ArrayBuffer)),
        counter: Number(r.counter),
      }));
    },
    async envs() {
      return (await rows('SELECT env FROM ops ORDER BY seq')).map(
        (r) => new Uint8Array(r.env as ArrayBuffer),
      );
    },
    async lastCounters() {
      const out: Record<string, number> = {};
      for (const r of await rows('SELECT device_id, last_counter FROM devices')) {
        out[toHex(new Uint8Array(r.device_id as ArrayBuffer))] = Number(r.last_counter);
      }
      return out;
    },
    async ended() {
      return (await rows("SELECT 1 FROM sqlite_master WHERE name = 'devices'")).length === 0;
    },
    alarmAt() {
      return runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    },
    runAlarm() {
      return runDurableObjectAlarm(stub);
    },
    sockets() {
      return runInDurableObject(stub, (_i, state) => state.getWebSockets().length);
    },
  };
}

export type SimEnv = { SPACE: DurableObjectNamespace<Space> };

// ---- the sync socket ----

/** A phone's authenticated sync socket: uploads ops and collects what the relay sends. */
export class SyncLink {
  /** `ready`, as the relay sent it. */
  ready: Frame = {};
  /** Every op the relay delivered (catch-up and live), in arrival order. */
  readonly ops: Array<{ seq: bigint; env: Uint8Array }> = [];
  caughtUp = false;
  private readonly pending = new Map<
    string,
    { resolve: (seq: bigint) => void; reject: (e: Error) => void }
  >();
  private nextId = 1;

  private constructor(private readonly sock: PhoneSocket) {}

  static async open(keys: SimKeys, coupleId: Uint8Array, since = 0n): Promise<SyncLink> {
    const sock = await PhoneSocket.open(b64u(coupleId));
    const link = new SyncLink(sock);
    link.ready = await authenticate(sock, keys, coupleId, since);
    void link.pump();
    return link;
  }

  private async pump(): Promise<void> {
    for (;;) {
      const f = await this.sock.next();
      if (f === null) break;
      if (f.t === 'ops' && Array.isArray(f.items)) {
        for (const item of f.items as Array<{ seq: string; env: string }>) {
          this.ops.push({ seq: BigInt(item.seq), env: decodeB64u(item.env) });
        }
      } else if (f.t === 'caught_up') {
        this.caughtUp = true;
      } else if (f.t === 'ack' || f.t === 'nack') {
        const waiter = this.pending.get(String(f.id));
        if (!waiter) continue;
        this.pending.delete(String(f.id));
        if (f.t === 'ack') waiter.resolve(BigInt(String(f.seq)));
        else waiter.reject(new Refused(String(f.code)));
      }
    }
    for (const w of this.pending.values()) w.reject(new Refused('closed'));
    this.pending.clear();
  }

  /** Uploads one sealed op and resolves with its seq once the relay acknowledged it. */
  put(env: Uint8Array): Promise<bigint> {
    const id = String(this.nextId++);
    return tracked(
      new Promise<bigint>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.sock.send({ t: 'put', id, env: b64u(env) });
      }),
    );
  }

  close(): void {
    this.sock.close();
  }
}

// ---- the phone ----

/** What a paired phone knows about its couple. */
export type PairedState = {
  coupleId: Uint8Array;
  coupleKey: Uint8Array;
  deviceId: Uint8Array;
  roster: RosterEntry[];
};

export type Phone = {
  readonly name: string;
  readonly keys: SimKeys;
  readonly store: FakeStore;
  readonly timer: SimTimer;
  readonly transport: RelayTransport;
  readonly outbox: SimOutbox;
  readonly inviterLog: InviterLog;
  readonly joinerLog: JoinerLog;
  /** The app's clock and draft builder for this phone (the Outbox stamps with the same clock). */
  readonly hlc: HlcClock;
  readonly writer: DraftWriter;
  /** A write before pairing: the real `SoloWriter` over this phone's store. Needs device keys. */
  soloWrite(draft: OpDraft): Promise<SoloWriteResult>;
  /** This phone's device id, once it holds device keys. */
  deviceId(): Promise<Uint8Array>;
  /** The inviter's own device record (slot 0), once `startInviter` generated the keys. */
  inviterDr(): DeviceRecord;
  /**
   * The app is killed: its timers stop, its drivers are dropped without being awaited (one may be
   * blocked on a write that never finishes), and `stop()` has nothing left to wait for. The keys
   * and the store stay, so a new phone can be built over them.
   */
  kill(): void;
  /**
   * Generates the device keys and builds the inviter driver. Called again, it builds a new driver
   * over the same keys and store, as a restarted app does.
   */
  startInviter(opts?: { name?: string }): Promise<InviterDriver>;
  /** Builds the joiner driver; it generates its keys when it scans. */
  startJoiner(opts?: { name?: string; model?: string }): JoinerDriver;
  /** The couple as the stored final record has it. Rejects before the pairing is final. */
  paired(): Promise<PairedState>;
  /** The couple id of the stored pairing record (any phase). */
  coupleId(): Promise<Uint8Array>;
  /** The relay's rows for this phone's couple. */
  relay(): Promise<RelayProbe>;
  /** The relay's rows for another couple id (an earlier space of this phone, for example). */
  relayFor(coupleId: Uint8Array): RelayProbe;
  /** Opens this phone's sync socket (`since` 0). */
  openSync(): Promise<SyncLink>;
  /** Seals a data op with the next counter. */
  sealData(message: string): Promise<Uint8Array>;
  /** Uploads every op the stub outbox holds, in order, and resolves with their seqs. */
  uploadOutbox(link: SyncLink): Promise<bigint[]>;
  /** Feeds one envelope to this phone's receiver, as `receive.ts` does. */
  receive(env: Uint8Array, knownOpTypes?: ReadonlySet<number>): Promise<ReceiveOutcome>;
  /** The receiver's state (roster, applied counters), after pairing. */
  receiver(): Promise<ReceiverState>;
  /** Stops drivers and closes sockets. */
  stop(): Promise<void>;
};

/**
 * The pairing `Outbox` of a simulated inviter: a thin adapter over the real
 * `createPrePairingOutbox`, which needs the phone's device record and so is built at the first call.
 * It counts the calls and keeps the wires the real outbox put in the store, for tests.
 */
export class SimOutbox implements Outbox {
  /** The wires the real outbox queued for the couple, in counter order (as of the last call). */
  queued: Uint8Array[] = [];
  /** How many times the driver asked. */
  calls = 0;
  private real: Outbox | null = null;

  constructor(private readonly phone: SimPhone) {}

  async enqueuePrePairing(p: Parameters<Outbox['enqueuePrePairing']>[0]): Promise<void> {
    this.calls++;
    this.real ??= createPrePairingOutbox(
      {
        keys: this.phone.keys,
        clock: this.phone.clock,
        random: this.phone.opRandom,
        store: this.phone.store,
      },
      { selfRecord: this.phone.inviterDr(), hlc: this.phone.hlc },
    );
    await this.real.enqueuePrePairing(p);
    this.queued = ((await this.phone.store.loadSync(p.coupleId))?.outbox ?? []).map((e) =>
      e.wire.slice(),
    );
  }
}

class SimPhone implements Phone {
  readonly keys: SimKeys;
  readonly store: FakeStore;
  readonly clock = new SimClock();
  readonly timer = new SimTimer();
  readonly transport: RelayTransport;
  readonly outbox: SimOutbox;
  readonly inviterLog: InviterLog = { qrs: [], allow: [], yesno: [], notices: [], paired: [] };
  readonly joinerLog: JoinerLog = { confirming: [], paired: [], startOver: [], notices: [] };
  readonly hlc = new HlcClock(0n);
  readonly writer = new DraftWriter(this.hlc);
  private solo: SoloWriter | null = null;

  private readonly driverRandom: FakeRandom;
  private readonly keyRandom: FakeRandom;
  readonly opRandom: FakeRandom;
  private inviter: InviterDriver | null = null;
  private joiner: JoinerDriver | null = null;
  private dr: DeviceRecord | null = null;
  private counter = 0n;
  private rx: ReceiverState | null = null;
  private readonly links: SyncLink[] = [];

  private dead = false;

  constructor(
    readonly name: string,
    private readonly env: SimEnv,
    ip: string,
    existing: { keys?: SimKeys; store?: FakeStore; boot?: number } = {},
  ) {
    this.keys = existing.keys ?? new SimKeys();
    this.store = existing.store ?? new FakeStore();
    const seed = seedOf(name);
    // A phone that starts again gets entropy of its own (`boot` counts the starts): a real
    // device's random source never replays what an earlier process drew. The key stream stays
    // keyed by name alone, because the restarted app derives the same device keys.
    const bootSeed = Math.imul(existing.boot ?? 0, 0x6c8e9cf5);
    this.driverRandom = new FakeRandom(seed ^ bootSeed);
    this.keyRandom = new FakeRandom(seed ^ 0x9e3779b9);
    this.opRandom = new FakeRandom(seed ^ 0x85ebca6b ^ bootSeed);
    // The independent test transport, or core's shipped one over the same relay (core-adapters.ts).
    this.transport = makePairingTransport({ keys: this.keys, clock: this.clock, ip });
    this.outbox = new SimOutbox(this);
  }

  async deviceId(): Promise<Uint8Array> {
    return deviceIdOf(await this.keys.signPk());
  }

  async soloWrite(draft: OpDraft): Promise<SoloWriteResult> {
    this.solo ??= createSoloWriter({ store: this.store }, { deviceId: await this.deviceId() });
    return this.solo.write(draft);
  }

  inviterDr(): DeviceRecord {
    if (!this.dr) throw new Error('the inviter has no device record');
    return this.dr;
  }

  kill(): void {
    this.dead = true;
    this.timer.kill();
    (this.transport as { kill?: () => void }).kill?.();
    for (const l of this.links) l.close();
    this.inviter = null;
    this.joiner = null;
  }

  async startInviter(opts: { name?: string } = {}): Promise<InviterDriver> {
    // A second call is a restart of the app: the device keys are the ones already generated.
    if (!this.dr) {
      const { signPk, kemPk } = await this.keys.generateDevice({
        sign: this.keyRandom.bytes(32),
        kem: this.keyRandom.bytes(32),
      });
      this.dr = makeDeviceRecord({ slot: 0, signPk, kemPk });
    }
    const dr = this.dr;
    const log = this.inviterLog;
    const ui: InviterUi = {
      showQr: (qr) => log.qrs.push(qr.slice()),
      promptAllow: (n, m) => log.allow.push([n, m]),
      promptYesNo: (n, m) => log.yesno.push([n, m]),
      notice: (c) => log.notices.push(c),
      paired: (n, m) => log.paired.push([n, m]),
    };
    this.inviter = createInviterDriver(
      {
        transport: this.transport,
        keys: this.keys,
        clock: this.clock,
        timer: this.timer,
        random: this.driverRandom,
        store: this.store,
        outbox: this.outbox,
      },
      ui,
      { self: { dr, name: opts.name ?? this.name, relayId: 0 } },
    );
    return this.inviter;
  }

  startJoiner(opts: { name?: string; model?: string } = {}): JoinerDriver {
    const log = this.joinerLog;
    const ui: JoinerUi = {
      showConfirming: (n) => log.confirming.push(n),
      showPaired: (n) => log.paired.push(n),
      showStartOver: (r, w) => log.startOver.push([r, w]),
      notice: (c) => log.notices.push(c),
    };
    this.joiner = createJoinerDriver(
      {
        transport: this.transport,
        keys: this.keys,
        clock: this.clock,
        timer: this.timer,
        random: this.driverRandom,
        store: this.store,
      },
      ui,
      { self: { name: opts.name ?? this.name, model: 'Pixel 9' } },
    );
    return this.joiner;
  }

  async paired(): Promise<PairedState> {
    const rec = await this.store.load();
    if (rec?.role === 'inviter' && rec.phase === 'final') return this.inviterPaired(rec);
    if (rec?.role === 'joiner' && rec.phase === 'final') return this.joinerPaired(rec);
    throw new Error('not paired yet');
  }

  private async inviterPaired(rec: Extract<PersistedInviter, { phase: 'final' }>) {
    const deviceId = await this.deviceId();
    if (!this.dr) throw new Error('the inviter has no device record');
    const self: RosterEntry = {
      dr: this.dr,
      status: 0,
      finalCounter: 0n,
      authority: 0,
    };
    // A applies its own device_add for the joiner, so its roster has both devices.
    const added = addDevice([self], deviceId, encodeDeviceAdd(decodeDR(rec.join.drJoiner)));
    if (!added.ok) throw new Error(`device_add refused: ${added.reason}`);
    return {
      coupleId: coupleIdOf(rec.coupleNonce),
      coupleKey: rec.coupleKeyCk.slice(),
      deviceId,
      roster: added.roster,
    };
  }

  private async joinerPaired(rec: Extract<PersistedJoiner, { phase: 'final' }>) {
    return {
      coupleId: rec.coupleId.slice(),
      coupleKey: rec.coupleKeyCk1.slice(),
      deviceId: await this.deviceId(),
      roster: rec.roster,
    };
  }

  async coupleId(): Promise<Uint8Array> {
    const rec = await this.store.load();
    if (rec?.role === 'inviter') return coupleIdOf(rec.coupleNonce);
    if (rec?.role === 'joiner') return rec.coupleId;
    throw new Error('no pairing record');
  }

  async relay(): Promise<RelayProbe> {
    return probeOf(this.env, await this.coupleId());
  }

  relayFor(coupleId: Uint8Array): RelayProbe {
    return probeOf(this.env, coupleId);
  }

  /** Seals under `coupleKey` with this phone's device key and its next counter. */
  sealWith(
    coupleKey: Uint8Array,
    coupleId: Uint8Array,
    deviceId: Uint8Array,
    opType: number,
    payload: Uint8Array,
  ): Uint8Array {
    const counter = ++this.counter;
    const signSk = this.keys.signingSeedForTests();
    try {
      return sealOp({
        coupleKey,
        signSk,
        coupleId,
        deviceId,
        counter,
        hlc: hlcPack(simNowMs(), Number(counter)),
        opType,
        flags: 0,
        vv: [],
        payload,
        nonce: this.opRandom.bytes(24),
      });
    } finally {
      signSk.fill(0);
    }
  }

  async sealData(message: string): Promise<Uint8Array> {
    const p = await this.paired();
    try {
      return this.sealWith(p.coupleKey, p.coupleId, p.deviceId, SIM_DATA_OP, text.encode(message));
    } finally {
      p.coupleKey.fill(0);
    }
  }

  async uploadOutbox(link: SyncLink): Promise<bigint[]> {
    const seqs: bigint[] = [];
    for (const env of this.outbox.queued) seqs.push(await link.put(env));
    return seqs;
  }

  async openSync(): Promise<SyncLink> {
    const p = await this.paired();
    p.coupleKey.fill(0);
    const link = await SyncLink.open(this.keys, p.coupleId);
    this.links.push(link);
    return link;
  }

  async receiver(): Promise<ReceiverState> {
    if (this.rx) return this.rx;
    const p = await this.paired();
    p.coupleKey.fill(0);
    this.rx = createReceiverState({
      coupleId: p.coupleId,
      selfDeviceId: p.deviceId,
      roster: p.roster,
    });
    return this.rx;
  }

  async receive(env: Uint8Array, knownOpTypes?: ReadonlySet<number>): Promise<ReceiveOutcome> {
    const state = await this.receiver();
    const p = await this.paired();
    try {
      const result = receiveOp(state, env, {
        coupleKey: p.coupleKey,
        nowMs: BigInt(simNowMs()),
        highestSentCounter: this.counter,
        ...(knownOpTypes ? { knownOpTypes } : {}),
      });
      this.rx = result.state;
      return result.outcome;
    } finally {
      p.coupleKey.fill(0);
    }
  }

  async stop(): Promise<void> {
    if (this.dead) return;
    for (const l of this.links) l.close();
    await this.inviter?.stop();
    await this.joiner?.stop();
  }
}

let phones = 0;

/**
 * A phone with its own keys, store and timer, talking to the real relay through `env`. Pass
 * `existing` to build the phone of an app that was killed and started again: the same device keys
 * and the same stored record, everything else new.
 */
export function makePhone(
  name: string,
  env: SimEnv,
  existing: { keys?: SimKeys; store?: FakeStore; boot?: number } = {},
): Phone {
  phones++;
  // One client IP per phone: the relay limits `POST /spaces` per IP.
  return new SimPhone(name, env, `10.77.${(phones >> 8) & 255}.${phones & 255}`, existing);
}

export { textOf };
