import { deviceIdOf } from './kdf';
import { sigWsInput } from './layouts';
import { SYNC_PROTO } from './limits';
import type { Keys, RelayMessage, SyncCloseReason } from './ports';
import { decodePairingFrame } from './relay-frames';
import { RelayTransportError } from './relay-http';
import type { Scheduler } from './relay-http';
import { openLink } from './relay-link';
import type { Link, LinkEvent, LinkRegistry } from './relay-link';
import type { OpenSocket } from './relay-socket';
import { helloText } from './relay-sync';

// The inviter's pairing frames over a socket of their own (app-runtime design 6.6), the same
// handshake and reconnect-with-resume as the simulation's `FrameStream`. It connects when the
// consumer first reads, authenticates with `Keys`, yields the four pairing frames, and connects
// again after a drop with a new challenge and a new hello. It ends when the space is deleted, when
// the relay says the space is gone, or when the consumer returns. A refusal that keeps coming
// ends it with a `protocol` error, so the driver is told rather than left waiting.

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const RATE_LIMIT_MIN_MS = 1_000;
const RATE_LIMIT_MAX_MS = 60_000;
/** A refusal that is not the network's fault (a rejected hello, a protocol mismatch) is retried this often in a row. */
const HARD_REFUSAL_RETRIES = 3;
const EPOCH = 1;

type Attempt = { reason: SyncCloseReason; ready: boolean };

export class PairingStream implements AsyncIterableIterator<RelayMessage> {
  private readonly queue: RelayMessage[] = [];
  private waiters: Array<{
    resolve: (r: IteratorResult<RelayMessage>) => void;
    reject: (e: unknown) => void;
  }> = [];
  private started = false;
  /** No more frames will be produced; what is queued is still delivered. */
  private over = false;
  /** The consumer returned: nothing more is delivered. */
  private stopped = false;
  private failure: Error | null = null;
  private link: Link | null = null;
  private abortOpen: (() => void) | null = null;
  private wake: (() => void) | null = null;
  private cancelWait: (() => void) | null = null;

  constructor(
    private readonly p: {
      openSocket: OpenSocket;
      scheduler: Scheduler;
      registry: LinkRegistry;
      keys: Keys;
      coupleId: Uint8Array;
      url: string;
      origin: Uint8Array;
    },
  ) {}

  [Symbol.asyncIterator](): AsyncIterableIterator<RelayMessage> {
    return this;
  }

  next(): Promise<IteratorResult<RelayMessage>> {
    if (!this.started && !this.over) {
      this.started = true;
      void this.run();
    }
    const m = this.queue.shift();
    if (m !== undefined) return Promise.resolve({ done: false, value: m });
    if (this.failure !== null) {
      const e = this.failure;
      this.failure = null;
      return Promise.reject(e);
    }
    if (this.over) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  return(): Promise<IteratorResult<RelayMessage>> {
    this.stopped = true;
    this.queue.length = 0;
    this.failure = null;
    this.abortOpen?.();
    this.link?.close();
    this.cancelWait?.();
    this.wake?.();
    this.finish();
    return Promise.resolve({ done: true, value: undefined });
  }

  private push(m: RelayMessage): void {
    if (this.over) return;
    const w = this.waiters.shift();
    if (w !== undefined) w.resolve({ done: false, value: m });
    else this.queue.push(m);
  }

  /** The stream is over (cleanly, or with `failure`). Waiting readers are answered. */
  private finish(failure?: Error): void {
    this.over = true;
    if (failure !== undefined && !this.stopped) this.failure = failure;
    if (this.queue.length > 0) return;
    const waiting = this.waiters;
    this.waiters = [];
    for (const w of waiting) {
      if (this.failure !== null) {
        const e = this.failure;
        this.failure = null;
        w.reject(e);
      } else {
        w.resolve({ done: true, value: undefined });
      }
    }
  }

  private async run(): Promise<void> {
    let failures = 0;
    let hard = 0;
    while (!this.stopped && !this.over) {
      const out = await this.attempt();
      if (this.stopped || this.over) break;
      if (out.ready) {
        failures = 0;
        hard = 0;
      }
      let delay: number;
      switch (out.reason.kind) {
        case 'gone':
        case 'not_found':
          this.finish();
          return;
        case 'rate_limited':
          delay = Math.min(Math.max(out.reason.retryAfterMs, RATE_LIMIT_MIN_MS), RATE_LIMIT_MAX_MS);
          break;
        case 'unauthenticated':
        case 'bad_request':
        case 'unsupported_version':
        case 'clock_skew':
          hard += 1;
          if (hard > HARD_REFUSAL_RETRIES) {
            this.finish(new RelayTransportError('protocol'));
            return;
          }
          delay = backoff(failures++);
          break;
        default:
          delay = backoff(failures++);
      }
      await this.sleep(delay);
    }
    this.finish();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.wake = resolve;
      this.cancelWait = this.p.scheduler.after(ms, () => {
        this.cancelWait = null;
        resolve();
      });
    });
  }

  /** One connection: open, authenticate, read until it ends. */
  private async attempt(): Promise<Attempt> {
    const network: Attempt = { reason: { kind: 'network' }, ready: false };
    const opening = openLink({
      openSocket: this.p.openSocket,
      scheduler: this.p.scheduler,
      registry: this.p.registry,
      url: this.p.url,
    });
    this.abortOpen = opening.abort;
    const opened = await opening.result;
    this.abortOpen = null;
    if (!opened.ok) return { reason: opened.reason, ready: false };
    const link = opened.link;
    this.link = link;
    if (this.stopped) {
      link.close();
      return network;
    }

    let hello: string;
    try {
      const deviceId = deviceIdOf(await this.p.keys.signPk());
      const sig = await this.p.keys.sign(
        sigWsInput({
          coupleId: this.p.coupleId,
          origin: this.p.origin,
          nonce: opened.challenge.nonce,
          deviceId,
          proto: SYNC_PROTO,
          epoch: EPOCH,
          since: 0n,
        }),
      );
      hello = helloText({ deviceId, proto: SYNC_PROTO, epoch: EPOCH, since: 0n, sig });
    } catch {
      link.close();
      return network;
    }
    if (this.stopped) {
      link.close();
      return network;
    }

    return new Promise<Attempt>((resolve) => {
      let ready = false;
      link.attach((e: LinkEvent) => {
        if (e.k === 'end') {
          resolve({ reason: e.reason, ready });
          return;
        }
        let decoded: ReturnType<typeof decodePairingFrame>;
        try {
          decoded = decodePairingFrame(e.json);
        } catch {
          link.markBad();
          return;
        }
        link.markGood();
        if (decoded === undefined) return;
        if ('ready' in decoded) {
          ready = true;
          return;
        }
        this.push(decoded.message);
        if (decoded.message.t === 'space_deleted') {
          // The relay closes the socket after this frame; the stream ends with it.
          this.over = true;
          link.close();
          resolve({ reason: { kind: 'ended' }, ready });
        }
      });
      if (!link.send(hello)) link.end({ kind: 'network' });
    });
  }
}

/** 1 s, 2 s, 4 s, ... up to 30 s. */
function backoff(failures: number): number {
  return Math.min(RECONNECT_BASE_MS * 2 ** Math.min(failures, 10), RECONNECT_MAX_MS);
}
