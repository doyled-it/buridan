import { toB64u } from './bytes';
import type {
  SyncChallenge,
  SyncCloseReason,
  SyncConnection,
  SyncFrame,
  SyncTransport,
} from './ports';
import { decodeSyncFrame } from './relay-frames';
import type { Scheduler } from './relay-http';
import { openLink } from './relay-link';
import type { Link, LinkEvent, LinkRegistry } from './relay-link';
import type { OpenSocket } from './relay-socket';

// `SyncTransport` over the injected socket (app-runtime design 6.6, sync protocol 5.1): `open`
// waits for the relay's challenge, `hello` answers it, and `frames` is the relay's frames decoded
// and checked. Frames are queued here, so one that arrives before the consumer reads is not lost.

const ID_LEN = 16;
const SIG_LEN = 64;
const PUT_ID_MAX = 64;
const U64_MAX = 0xffffffffffffffffn;

const isBytes = (v: unknown, n: number): v is Uint8Array =>
  v instanceof Uint8Array && v.length === n;
const isByte = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255;
const isU32 = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

/** The hello frame (sync protocol 5.1 step 2) for exactly these fields. */
export function helloText(p: {
  deviceId: Uint8Array;
  proto: number;
  epoch: number;
  since: bigint;
  sig: Uint8Array;
}): string {
  return JSON.stringify({
    t: 'hello',
    device_id: toB64u(p.deviceId),
    proto: p.proto,
    epoch: p.epoch,
    since: p.since.toString(),
    sig: toB64u(p.sig),
  });
}

class RelaySyncConnection implements SyncConnection {
  private readonly queue: SyncFrame[] = [];
  private waiters: Array<(r: IteratorResult<SyncFrame>) => void> = [];
  private over = false;
  private helloSent = false;
  private readonly iterator: AsyncIterator<SyncFrame>;

  constructor(
    private readonly link: Link,
    readonly challenge: SyncChallenge,
    private readonly open: { coupleId: Uint8Array; deviceId: Uint8Array; since: bigint },
  ) {
    this.iterator = {
      next: () => this.next(),
      return: () => {
        this.close();
        return Promise.resolve({ done: true as const, value: undefined });
      },
    };
    link.attach((e) => this.onEvent(e));
  }

  get frames(): AsyncIterable<SyncFrame> {
    return { [Symbol.asyncIterator]: () => this.iterator };
  }

  private onEvent(e: LinkEvent): void {
    if (this.over) return;
    if (e.k === 'end') {
      this.push({ t: 'closed', reason: e.reason });
      this.finish();
      return;
    }
    let frame: SyncFrame | undefined;
    try {
      frame = decodeSyncFrame(e.json);
    } catch {
      this.link.markBad();
      return;
    }
    this.link.markGood();
    if (frame !== undefined) this.push(frame);
  }

  private push(frame: SyncFrame): void {
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter({ done: false, value: frame });
    else this.queue.push(frame);
  }

  private next(): Promise<IteratorResult<SyncFrame>> {
    const frame = this.queue.shift();
    if (frame !== undefined) return Promise.resolve({ done: false, value: frame });
    if (this.over) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** No more frames will come; whoever is waiting is told. */
  private finish(): void {
    this.over = true;
    if (this.queue.length > 0) return;
    const waiting = this.waiters;
    this.waiters = [];
    for (const w of waiting) w({ done: true, value: undefined });
  }

  hello(p: { proto: number; epoch: number; sig: Uint8Array }): void {
    if (this.helloSent || this.over) return;
    this.helloSent = true;
    if (!isByte(p?.proto) || !isU32(p.epoch) || !isBytes(p.sig, SIG_LEN)) {
      // A caller bug: nothing is sent and the connection is of no use.
      this.link.end({ kind: 'bad_request' });
      return;
    }
    const text = helloText({ ...this.open, proto: p.proto, epoch: p.epoch, sig: p.sig });
    if (!this.link.send(text)) this.link.end({ kind: 'network' });
  }

  put(id: string, wire: Uint8Array): void {
    if (!this.helloSent || this.over) return;
    let text: string;
    try {
      if (typeof id !== 'string' || id.length < 1 || id.length > PUT_ID_MAX) return;
      if (!(wire instanceof Uint8Array)) return;
      text = JSON.stringify({ t: 'put', id, env: toB64u(wire) });
    } catch {
      return;
    }
    this.link.send(text);
  }

  hint(): void {
    if (!this.helloSent || this.over) return;
    this.link.send('{"t":"hint"}');
  }

  close(): void {
    this.queue.length = 0;
    this.link.close();
    this.over = true;
    this.finish();
  }
}

export function createSyncOpen(p: {
  openSocket: OpenSocket;
  scheduler: Scheduler;
  registry: LinkRegistry;
  wsBase: string;
  origin: Uint8Array;
}): SyncTransport['open'] {
  const badRequest: { ok: false; reason: SyncCloseReason } = {
    ok: false,
    reason: { kind: 'bad_request' },
  };
  return async (r) => {
    if (
      !isBytes(r?.coupleId, ID_LEN) ||
      !isBytes(r.deviceId, ID_LEN) ||
      typeof r.since !== 'bigint' ||
      r.since < 0n ||
      r.since > U64_MAX
    ) {
      return { ...badRequest };
    }
    const sel = { coupleId: r.coupleId.slice(), deviceId: r.deviceId.slice(), since: r.since };
    const url = `${p.wsBase}/v1/spaces/${toB64u(sel.coupleId)}/ws`;
    const opened = await openLink({
      openSocket: p.openSocket,
      scheduler: p.scheduler,
      registry: p.registry,
      url,
    }).result;
    if (!opened.ok) return opened;
    const challenge: SyncChallenge = {
      nonce: opened.challenge.nonce,
      origin: p.origin,
      timeMs: opened.challenge.timeMs,
      protoMin: opened.challenge.protoMin,
      protoMax: opened.challenge.protoMax,
    };
    return { ok: true, connection: new RelaySyncConnection(opened.link, challenge, sel) };
  };
}
