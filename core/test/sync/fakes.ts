// In-memory fakes of the pairing ports (core/src/sync/ports.ts). Deterministic and synchronous
// where the port allows, so session and driver tests never depend on real time or real storage.

import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { DeviceRecord } from '../../src/sync/layouts';
import { xwingKeypair } from '../../src/sync/hybrid';
import type {
  Clock,
  Keys,
  Outbox,
  PersistedPairing,
  Random,
  Store,
  StoreBatch,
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

/**
 * Keeps one pairing record. It stores and returns copies, so a driver that zero-fills its own
 * buffers on wipe cannot change what is stored, and a caller cannot edit the store through a
 * loaded record.
 */
export class FakeStore implements Store {
  protected record: PersistedPairing | null = null;
  private failure: Error | null = null;
  /** Number of commits that applied. */
  commits = 0;

  /** The next commit rejects with `error` after staging its change, and applies nothing. */
  failNextCommit(error: Error): void {
    this.failure = error;
  }

  load(): Promise<PersistedPairing | null> {
    return Promise.resolve(copy(this.record));
  }

  commit(batch: StoreBatch): Promise<void> {
    // Stage on a copy and swap in one step: the stored record is never half-written.
    let next = this.record;
    if (batch.pairing !== undefined) next = copy(batch.pairing);
    const failure = this.failure;
    if (failure) {
      this.failure = null;
      return Promise.reject(failure);
    }
    this.record = next;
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
  override load(): Promise<PersistedPairing | null> {
    return Promise.resolve(this.record);
  }

  override commit(batch: StoreBatch): Promise<void> {
    if (batch.pairing !== undefined) this.record = batch.pairing;
    this.commits += 1;
    return Promise.resolve();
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
  readonly calls: Array<{ coupleKey: Uint8Array; deviceAddFor: DeviceRecord }> = [];

  enqueuePrePairing(p: { coupleKey: Uint8Array; deviceAddFor: DeviceRecord }): Promise<void> {
    this.calls.push({ coupleKey: p.coupleKey.slice(), deviceAddFor: copy(p.deviceAddFor) });
    return Promise.resolve();
  }
}
