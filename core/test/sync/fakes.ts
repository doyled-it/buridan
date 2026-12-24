// In-memory fakes of the pairing ports (core/src/sync/ports.ts). Deterministic and synchronous
// where the port allows, so session and driver tests never depend on real time or real storage.

import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DeviceRecord } from '../../src/sync/layouts';
import { originOf } from '../../src/sync/layouts';
import { xwingKeypair } from '../../src/sync/hybrid';
import type {
  Clock,
  Keys,
  Outbox,
  PersistedOutboxEntry,
  PersistedPairing,
  PersistedSolo,
  PersistedSoloHead,
  PersistedSync,
  Random,
  Store,
  StoreBatch,
  SyncBatch,
  SyncChallenge,
  SyncCloseReason,
  SyncConnection,
  SyncFrame,
  SyncTransport,
  Timer,
} from '../../src/sync/ports';

/** A deep copy of plain data: bytes, bigints, arrays and objects. */
function copy<T>(value: T): T {
  if (value instanceof Uint8Array) return value.slice() as T;
  if (Array.isArray(value)) return value.map((v) => copy(v)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = copy(v);
    return out as T;
  }
  return value;
}

export class FakeClock implements Clock {
  private ms: bigint;

  constructor(startMs = 0n) {
    this.ms = startMs;
  }

  now(): bigint {
    return this.ms;
  }

  set(ms: bigint): void {
    this.ms = ms;
  }

  advance(ms: bigint): void {
    this.ms += ms;
  }
}

/** The sync set of a couple with nothing committed: the defaults `SyncBatch` documents. */
function emptySync(): PersistedSync {
  return {
    receiver: null,
    ops: [],
    outbox: [],
    since: 0n,
    localCounter: 0n,
    hlc: 0n,
    firstUnretained: {},
    lastAppliedSeq: {},
  };
}

/**
 * Applies one `SyncBatch` to a set and returns the new set; `prev` is not changed. `dup` makes
 * the copies of everything taken from the batch (identity in `ReferenceStore`).
 */
function applySync(
  prev: PersistedSync | undefined,
  b: SyncBatch,
  dup: <T>(v: T) => T,
): PersistedSync {
  const next: PersistedSync = prev ? { ...prev } : emptySync();
  if (b.receiver !== undefined) next.receiver = b.receiver;
  if (b.appliedOps) next.ops = [...next.ops, ...dup(b.appliedOps)];
  if (b.outbox) {
    let outbox: PersistedOutboxEntry[] = [...next.outbox];
    for (const add of dup(b.outbox.add ?? [])) {
      outbox = outbox.filter((e) => e.counter !== add.counter);
      outbox.push({ counter: add.counter, wire: add.wire, echoed: false });
    }
    const echoed = new Set(b.outbox.echoed ?? []);
    outbox = outbox.map((e) => (echoed.has(e.counter) ? { ...e, echoed: true } : e));
    const removed = new Set(b.outbox.remove ?? []);
    outbox = outbox.filter((e) => !removed.has(e.counter));
    next.outbox = outbox.sort((a, c) =>
      a.counter < c.counter ? -1 : a.counter > c.counter ? 1 : 0,
    );
  }
  if (b.since !== undefined) next.since = b.since;
  if (b.localCounter !== undefined) next.localCounter = b.localCounter;
  if (b.hlc !== undefined) next.hlc = b.hlc;
  if (b.firstUnretained) next.firstUnretained = dup(b.firstUnretained);
  if (b.lastAppliedSeq) next.lastAppliedSeq = dup(b.lastAppliedSeq);
  if (b.unreachable === null) delete next.unreachable;
  else if (b.unreachable !== undefined) next.unreachable = dup(b.unreachable);
  return next;
}

/**
 * Keeps one pairing record and one sync set per couple. It stores and returns copies, so a driver
 * that zero-fills its own buffers on wipe cannot change what is stored, and a caller cannot edit
 * the store through a loaded record.
 */
export class FakeStore implements Store {
  protected record: PersistedPairing | null = null;
  protected syncSets = new Map<string, PersistedSync>();
  protected solos = new Map<string, PersistedSolo>();
  private failure: Error | null = null;
  /** Number of commits that applied. */
  commits = 0;

  /** What the store does with data crossing its boundary (both directions). */
  protected dup<T>(value: T): T {
    return copy(value);
  }

  /** The next commit rejects with `error` after staging its change, and applies nothing. */
  failNextCommit(error: Error): void {
    this.failure = error;
  }

  load(): Promise<PersistedPairing | null> {
    return Promise.resolve(this.dup(this.record));
  }

  loadSync(coupleId: Uint8Array): Promise<PersistedSync | null> {
    const set = this.syncSets.get(bytesToHex(coupleId));
    return Promise.resolve(set ? this.dup(set) : null);
  }

  loadSolo(deviceId: Uint8Array): Promise<PersistedSolo | null> {
    const rec = this.solos.get(bytesToHex(deviceId));
    return Promise.resolve(rec ? this.dup(rec) : null);
  }

  loadSoloHead(deviceId: Uint8Array): Promise<PersistedSoloHead | null> {
    const rec = this.solos.get(bytesToHex(deviceId));
    if (!rec) return Promise.resolve(null);
    const head: PersistedSoloHead = {
      deviceId: rec.deviceId,
      localCounter: rec.localCounter,
      hlc: rec.hlc,
    };
    if (rec.sealedInto !== undefined) head.sealedInto = rec.sealedInto;
    return Promise.resolve(this.dup(head));
  }

  commit(batch: StoreBatch): Promise<void> {
    // Stage everything on copies and swap in one step: the stored state is never half-written.
    let nextRecord = this.record;
    if (batch.pairing !== undefined) nextRecord = this.dup(batch.pairing);
    const nextSets = new Map(this.syncSets);
    if (batch.dropSync) nextSets.delete(bytesToHex(batch.dropSync));
    if (batch.sync) {
      const key = bytesToHex(batch.sync.coupleId);
      nextSets.set(
        key,
        applySync(nextSets.get(key), batch.sync, (v) => this.dup(v)),
      );
    }
    let nextSolos = this.solos;
    if (batch.solo) {
      nextSolos = new Map(this.solos);
      nextSolos.set(bytesToHex(batch.solo.deviceId), this.dup(batch.solo));
    }
    if (batch.solo && batch.soloAppend) {
      return Promise.reject(new TypeError('a batch carries a solo record or a solo append'));
    }
    if (batch.soloAppend) {
      const a = batch.soloAppend;
      const key = bytesToHex(a.deviceId);
      const rec = this.solos.get(key);
      if (rec?.sealedInto !== undefined) return Promise.reject(new Error('solo record is sealed'));
      if ((rec?.localCounter ?? 0n) !== a.fromCounter) {
        return Promise.reject(new Error('solo record is not at the append counter'));
      }
      const ordered =
        a.ops.length > 0 &&
        a.fromCounter + BigInt(a.ops.length) === a.localCounter &&
        a.ops.every((o, i) => o.counter === a.fromCounter + BigInt(i + 1));
      if (!ordered)
        return Promise.reject(new RangeError('solo append does not match its counters'));
      nextSolos = new Map(this.solos);
      nextSolos.set(key, {
        deviceId: this.dup(a.deviceId),
        localCounter: a.localCounter,
        hlc: a.hlc,
        ops: [...(rec?.ops ?? []), ...this.dup(a.ops)],
      });
    }
    const failure = this.failure;
    if (failure) {
      this.failure = null;
      return Promise.reject(failure);
    }
    this.record = nextRecord;
    this.syncSets = nextSets;
    this.solos = nextSolos;
    this.commits += 1;
    return Promise.resolve();
  }
}

/**
 * A deliberately bad Store: it keeps the very objects it is given and returns the very objects it
 * holds. It breaks the copy-in, copy-out contract of `Store`, so a driver that zero-fills a buffer
 * it also committed or loaded shows up as a corrupted record.
 */
export class ReferenceStore extends FakeStore {
  protected override dup<T>(value: T): T {
    return value;
  }
}

/**
 * Armed deadlines, fired by `advanceTo`. Time only moves when a test says so. Each firing sets
 * the clock to that timer's deadline first, so a callback reads the time it was due.
 */
export class FakeTimer implements Timer {
  private readonly armed = new Map<string, { atMs: bigint; order: number }>();
  private callbacks: Array<(id: string) => void> = [];
  private order = 0;

  constructor(private readonly clock: FakeClock) {}

  set(id: string, atMs: bigint): void {
    this.armed.set(id, { atMs, order: this.order++ });
  }

  cancel(id: string): void {
    this.armed.delete(id);
  }

  onFire(cb: (id: string) => void): void {
    this.callbacks.push(cb);
  }

  /** The ids of the armed timers, in firing order. */
  pending(): string[] {
    return this.sorted().map(([id]) => id);
  }

  /** Fires every timer due at or before `ms` in deadline order, then leaves the clock at `ms`. */
  advanceTo(ms: bigint): void {
    for (;;) {
      const next = this.sorted()[0];
      if (!next || next[1].atMs > ms) break;
      const [id, due] = next;
      this.armed.delete(id);
      if (due.atMs > this.clock.now()) this.clock.set(due.atMs);
      for (const cb of this.callbacks) cb(id);
    }
    if (ms > this.clock.now()) this.clock.set(ms);
  }

  private sorted(): Array<[string, { atMs: bigint; order: number }]> {
    return [...this.armed.entries()].sort(([, a], [, b]) =>
      a.atMs < b.atMs ? -1 : a.atMs > b.atMs ? 1 : a.order - b.order,
    );
  }
}

/** Counter-based bytes: block i of call k is SHA-256(seed || k || i), so a seed fixes the stream. */
export class FakeRandom implements Random {
  private calls = 0;

  constructor(private readonly seed = 0) {}

  bytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    const call = this.calls++;
    for (let block = 0; block * 32 < n; block++) {
      const input = new Uint8Array(12);
      const view = new DataView(input.buffer);
      view.setUint32(0, this.seed >>> 0);
      view.setUint32(4, call);
      view.setUint32(8, block);
      out.set(sha256(input).subarray(0, Math.min(32, n - block * 32)), block * 32);
    }
    return out;
  }
}

/** Real Ed25519 and X-Wing keys from the seeds, with the secret halves held in memory. */
export class FakeKeys implements Keys {
  private signSeed: Uint8Array | null = null;
  private signPublic: Uint8Array | null = null;
  private kemSk: Uint8Array | null = null;

  generateDevice(seeds: {
    sign: Uint8Array;
    kem: Uint8Array;
  }): Promise<{ signPk: Uint8Array; kemPk: Uint8Array }> {
    try {
      const signPk = ed25519.getPublicKey(seeds.sign);
      const { kemPk, kemSk } = xwingKeypair(seeds.kem);
      this.signSeed = seeds.sign.slice();
      this.signPublic = signPk;
      this.kemSk = kemSk;
      return Promise.resolve({ signPk: signPk.slice(), kemPk });
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error('generateDevice failed'));
    }
  }

  signPk(): Promise<Uint8Array> {
    return this.signPublic
      ? Promise.resolve(this.signPublic.slice())
      : Promise.reject(new Error('no device keys'));
  }

  sign(message: Uint8Array): Promise<Uint8Array> {
    return this.signSeed
      ? Promise.resolve(ed25519.sign(message, this.signSeed))
      : Promise.reject(new Error('no device keys'));
  }

  kemSecret(): Promise<Uint8Array> {
    return this.kemSk
      ? Promise.resolve(this.kemSk.slice())
      : Promise.reject(new Error('no device keys'));
  }

  discard(): Promise<void> {
    this.signSeed?.fill(0);
    this.kemSk?.fill(0);
    this.signSeed = null;
    this.signPublic = null;
    this.kemSk = null;
    return Promise.resolve();
  }
}

/** Records each `enqueuePrePairing` call. */
export class FakeOutbox implements Outbox {
  readonly calls: Array<{
    coupleId: Uint8Array;
    coupleKey: Uint8Array;
    deviceAddFor: DeviceRecord;
  }> = [];

  enqueuePrePairing(p: Parameters<Outbox['enqueuePrePairing']>[0]): Promise<void> {
    this.calls.push({
      coupleId: p.coupleId.slice(),
      coupleKey: p.coupleKey.slice(),
      deviceAddFor: copy(p.deviceAddFor),
    });
    return Promise.resolve();
  }
}

/**
 * One scripted WebSocket. A test pushes the frames the relay would send (`push`), ends the
 * connection the way the relay or the network would (`fail`), and reads what the client sent
 * (`hellos`, `puts`, `hints`). Like a real socket it drops a `put` or `hint` after the end.
 */
export class FakeSyncConnection implements SyncConnection {
  readonly challenge: SyncChallenge;
  /** Every `hello`, in order, with the signature copied. */
  readonly hellos: Array<{ proto: number; epoch: number; sig: Uint8Array }> = [];
  /** Every `put` sent while the connection was up, in order, with the wire copied. */
  readonly puts: Array<{ id: string; wire: Uint8Array }> = [];
  /** The number of `hint` frames sent while the connection was up. */
  hints = 0;
  /** `close()` was called. */
  closedByClient = false;
  /** Runs for each `put` (for example to answer with an `ack`). */
  onPut: ((id: string, wire: Uint8Array, conn: FakeSyncConnection) => void) | null = null;

  private readonly queue: SyncFrame[] = [];
  private waiter: ((r: IteratorResult<SyncFrame>) => void) | null = null;
  private ended = false;

  constructor(challenge: SyncChallenge) {
    this.challenge = challenge;
  }

  get frames(): AsyncIterable<SyncFrame> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => this.next(),
        return: () => {
          this.end();
          return Promise.resolve({ done: true as const, value: undefined });
        },
      }),
    };
  }

  hello(p: { proto: number; epoch: number; sig: Uint8Array }): void {
    this.hellos.push({ proto: p.proto, epoch: p.epoch, sig: p.sig.slice() });
  }

  put(id: string, wire: Uint8Array): void {
    if (this.ended) return;
    const sent = wire.slice();
    this.puts.push({ id, wire: sent });
    this.onPut?.(id, sent.slice(), this);
  }

  hint(): void {
    if (!this.ended) this.hints += 1;
  }

  close(): void {
    this.closedByClient = true;
    this.end();
  }

  /** The relay sends these frames, in order. Ignored after the end. */
  push(...frames: SyncFrame[]): void {
    if (this.ended) return;
    for (const f of frames) {
      const waiter = this.waiter;
      if (waiter) {
        this.waiter = null;
        waiter({ done: false, value: f });
      } else {
        this.queue.push(f);
      }
    }
  }

  /** The relay or the network ends the connection: a `closed` frame, then the stream ends. */
  fail(reason: SyncCloseReason): void {
    this.push({ t: 'closed', reason });
    this.ended = true;
    this.settleIfDrained();
  }

  private end(): void {
    this.ended = true;
    this.queue.length = 0;
    this.settleIfDrained();
  }

  private settleIfDrained(): void {
    const waiter = this.waiter;
    if (waiter && this.queue.length === 0) {
      this.waiter = null;
      waiter({ done: true, value: undefined });
    }
  }

  private next(): Promise<IteratorResult<SyncFrame>> {
    const frame = this.queue.shift();
    if (frame) return Promise.resolve({ done: false, value: frame });
    if (this.ended) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }
}

/** The relay time of a fake challenge unless a test sets `relayTimeMs`; the clock most driver tests start at. */
export const FAKE_RELAY_TIME_MS = 1_800_000_000_000n;

/** The default challenge of a `FakeSyncTransport`: a fixed nonce and a fixed relay host. */
export function fakeChallenge(timeMs: bigint = FAKE_RELAY_TIME_MS): SyncChallenge {
  return {
    nonce: new Uint8Array(32).fill(0x42),
    origin: originOf('relay.test'),
    timeMs,
    protoMin: 1,
    protoMax: 1,
  };
}

/** Opens scripted connections and records every `open`. */
export class FakeSyncTransport implements SyncTransport {
  /** The arguments of every `open`, in order (copied). */
  readonly opens: Array<{ coupleId: Uint8Array; deviceId: Uint8Array; since: bigint }> = [];
  /** The connections handed out, in order. */
  readonly connections: FakeSyncConnection[] = [];
  /** Runs for each new connection, before `open` resolves (for example to queue frames). */
  onOpen: ((conn: FakeSyncConnection) => void) | null = null;
  /** The relay's clock in the challenge of the next connections. */
  relayTimeMs: bigint = FAKE_RELAY_TIME_MS;
  private readonly refusals: SyncCloseReason[] = [];

  /** The next `open` resolves `{ ok: false, reason }`. Queued: one refusal per call. */
  refuseNext(reason: SyncCloseReason): void {
    this.refusals.push(reason);
  }

  open(p: {
    coupleId: Uint8Array;
    deviceId: Uint8Array;
    since: bigint;
  }): Promise<{ ok: true; connection: SyncConnection } | { ok: false; reason: SyncCloseReason }> {
    this.opens.push(copy(p));
    const refusal = this.refusals.shift();
    if (refusal) return Promise.resolve({ ok: false, reason: refusal });
    const conn = new FakeSyncConnection(fakeChallenge(this.relayTimeMs));
    this.connections.push(conn);
    this.onOpen?.(conn);
    return Promise.resolve({ ok: true, connection: conn });
  }
}
