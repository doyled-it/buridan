// The shipped core transport (`createRelayTransport`) over the real relay. The simulation's own
// transports (transport.ts) are an independent reading of the protocol; this file wires the code
// the app will actually run to the same Worker and Space Durable Object, so the two readings are
// checked against each other and against the relay.
//
// Three platform ports are implemented here, the way the app implements them over `fetch`,
// `WebSocket` and timers:
//
//   - `RelayHttp` over the Worker's `fetch` (the contract in core's relay-http.ts: reject on a
//     timeout, an oversized body, any redirect and any network fault);
//   - `OpenSocket` over the same upgrade the independent transport uses (a `WebSocketPair` client
//     from `worker.fetch`);
//   - `Scheduler` over the simulation's test clock: a timer is armed on a `SimTimer`, so `advance`
//     fires it in deadline order with every other phone's timers.
//
// `SimNetwork` is the phone's network: offline, a dropped socket, a killed process, and two hooks
// for a bad relay (rewrite an HTTP answer, rewrite what a socket delivers). The relay itself is
// never modified.
//
// `CoreSimTransport` and `CoreSimSyncTransport` expose the surface the simulation phones and the
// scenarios use (`calls`, `frames`, `opens`, `puts`, `setOffline`, `kill`, ...) over the core
// transport. They extend the independent classes only so that `Phone` and `SyncPhone` keep their
// types; every public member a scenario reads or calls is overridden, and the base class's own
// state is unused.

import { createRelayTransport } from '@buridan/core';
import type {
  Clock,
  CreateSpaceRequest,
  DeleteSpaceRequest,
  InviterCall,
  JoinerCall,
  Keys,
  OpenSocket,
  PostConfirmRequest,
  PostJoinRequest,
  PutDecisionRequest,
  PutInviteRequest,
  RelayHttp,
  RelayMessage,
  RelaySocket,
  Scheduler,
  SyncConnection,
  SyncFrame,
  Tombstone,
} from '@buridan/core';
import { exports } from 'cloudflare:workers';
import { HOST } from '../fixtures';
import { RelaySyncTransport, RelayTransport } from './transport';
import type { SentPut, TransportDeps } from './transport';
import { SimClock, SimTimer, simNowMs, touch, tracked } from './world';

const worker = exports.default;

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

// ---- which transport the phones of this test file use ----

export type TransportMode = 'independent' | 'core';

let mode: TransportMode = 'independent';

/** Selects the transport new phones are built with. A test file that runs the core transport calls this once. */
export function setTransportMode(m: TransportMode): void {
  mode = m;
}

export function transportMode(): TransportMode {
  return mode;
}

// ---- the scheduler on the test clock ----

/** `Scheduler` over a `SimTimer`: `advance` fires the timers it holds, in deadline order. */
export class SimScheduler implements Scheduler {
  private readonly timer = new SimTimer();
  private readonly fns = new Map<string, () => void>();
  private serial = 0;

  constructor() {
    this.timer.onFire((id) => {
      const fn = this.fns.get(id);
      this.fns.delete(id);
      fn?.();
    });
  }

  after(ms: number, fn: () => void): () => void {
    const id = `net-${this.serial++}`;
    this.fns.set(id, fn);
    this.timer.set(id, BigInt(simNowMs() + ms));
    return () => {
      this.fns.delete(id);
      this.timer.cancel(id);
    };
  }

  /** How many timers are armed. */
  pending(): number {
    return this.timer.pending().length;
  }

  /** The process died: nothing fires and nothing can be armed. */
  kill(): void {
    this.fns.clear();
    this.timer.kill();
  }
}

// ---- HTTP ----

export type RawReply = { status: number; body: Uint8Array };
export type HttpCall = { method: string; url: string; path: string };
/** A bad relay between the phone and the real one: sees the call and may answer for it. */
export type HttpHook = (call: HttpCall, real: () => Promise<RawReply>) => Promise<RawReply>;

/** One request straight to the Worker (no hooks, no timer). Rejects on a redirect or an oversized body. */
export async function rawFetch(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: Uint8Array } = {},
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<RawReply> {
  const res = await worker.fetch(
    new Request(url, {
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      redirect: 'manual',
      ...(init.body === undefined ? {} : { body: init.body.slice().buffer as ArrayBuffer }),
    }),
  );
  if (res.status >= 300 && res.status < 400) throw new Error('redirect');
  const body = new Uint8Array(await res.arrayBuffer());
  if (body.length > maxBytes) throw new Error('response too large');
  return { status: res.status, body };
}

// ---- sockets ----

export type SocketEvent =
  { k: 'message'; text: string } | { k: 'close'; code: number; reason: string };

/**
 * One relay socket as the core `RelaySocket`. The upgrade is the independent transport's own
 * (`worker.fetch` with `Upgrade: websocket`); a refused upgrade that names `not_found` or `gone` is
 * reported with `onclose(code, name)` and any other refusal with `onerror`, as the port says.
 */
class SimSocket implements RelaySocket {
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((code: number, reason: string) => void) | null = null;
  onerror: (() => void) | null = null;
  private ws: WebSocket | null = null;
  private over = false;

  constructor(
    url: string,
    private readonly net: SimNetwork,
  ) {
    net.sockets.add(this);
    void this.connect(url.replace(/^ws/, 'http'));
  }

  private async connect(url: string): Promise<void> {
    // The transport sets its handlers after this constructor returns.
    await Promise.resolve();
    if (this.over || this.net.isDead) return;
    if (this.net.isOffline) return this.fail();
    let res: Response;
    try {
      res = await tracked(worker.fetch(new Request(url, { headers: { Upgrade: 'websocket' } })));
    } catch {
      return this.fail();
    }
    const ws = res.webSocket;
    if (this.over || this.net.isDead) {
      ws?.accept();
      ws?.close(1000, 'done');
      return;
    }
    if (res.status !== 101 || !ws) {
      let code = '';
      try {
        const j = (await res.json()) as { error?: unknown };
        code = typeof j.error === 'string' ? j.error : '';
      } catch {
        // no body
      }
      if (code === 'not_found' || code === 'gone') {
        this.net.sockets.delete(this);
        this.over = true;
        touch();
        this.onclose?.(1006, code);
        return;
      }
      return this.fail();
    }
    ws.accept();
    this.ws = ws;
    this.net.opened++;
    ws.addEventListener('message', (e) => {
      touch();
      if (typeof e.data === 'string') this.deliver({ k: 'message', text: e.data });
    });
    ws.addEventListener('close', (e) => {
      touch();
      this.deliver({ k: 'close', code: e.code, reason: e.reason });
    });
    touch();
    this.onopen?.();
  }

  private deliver(ev: SocketEvent): void {
    if (this.over) return;
    const events = this.net.socketHook ? this.net.socketHook(ev) : [ev];
    for (const e of events) {
      if (this.over) return;
      if (e.k === 'message') {
        this.onmessage?.(e.text);
      } else {
        this.over = true;
        this.net.sockets.delete(this);
        this.onclose?.(e.code, e.reason);
      }
    }
  }

  private fail(): void {
    this.over = true;
    this.net.sockets.delete(this);
    touch();
    this.onerror?.();
  }

  send(text: string): void {
    if (this.over || !this.ws) throw new Error('socket is not open');
    this.ws.send(text);
  }

  close(): void {
    this.over = true;
    this.net.sockets.delete(this);
    try {
      this.ws?.close(1000, 'done');
    } catch {
      // already closed
    }
  }

  /** The network drops the socket: the phone is told it closed, the relay sees a close. */
  drop(): void {
    if (this.over) return;
    this.over = true;
    this.net.sockets.delete(this);
    try {
      this.ws?.close(1001, 'drop');
    } catch {
      // already closed
    }
    touch();
    this.onclose?.(1006, '');
  }

  /** The process died: the phone is told nothing, the relay sees a close. */
  silence(): void {
    this.over = true;
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    try {
      this.ws?.close(1001, 'killed');
    } catch {
      // already closed
    }
  }
}

/** A phone's network: what reaches the relay and what comes back. */
export class SimNetwork {
  readonly sockets = new Set<SimSocket>();
  /** How many sockets were upgraded (101). */
  opened = 0;
  /** Rewrites a relay answer to an HTTP call (a lying relay). */
  httpHook: HttpHook | null = null;
  /** Rewrites what a socket delivers: events in, events out (an empty list drops the event). */
  socketHook: ((ev: SocketEvent) => SocketEvent[]) | null = null;
  private offline = false;
  private dead = false;

  get isOffline(): boolean {
    return this.offline;
  }

  get isDead(): boolean {
    return this.dead;
  }

  /** No network: calls fail, sockets cannot open, live sockets drop. Back online with `false`. */
  setOffline(offline: boolean): void {
    this.offline = offline;
    if (offline) this.dropAll();
  }

  /** Every live socket drops, as a lost connection does. */
  dropAll(): void {
    for (const s of [...this.sockets]) s.drop();
  }

  /** The process died: sockets go silently, calls and opens never settle. */
  kill(): void {
    this.dead = true;
    for (const s of [...this.sockets]) s.silence();
    this.sockets.clear();
  }
}

/** `RelayHttp` over the Worker, with the phone's client IP (the relay limits `POST /spaces` per IP). */
export function simHttp(p: { net: SimNetwork; scheduler: Scheduler; ip: string }): RelayHttp {
  return {
    async request(r) {
      const { net } = p;
      if (net.isDead) return never();
      if (net.isOffline) throw new Error('offline');
      const path = new URL(r.url).pathname;
      const real = (): Promise<RawReply> =>
        rawFetch(
          r.url,
          {
            method: r.method,
            headers: { ...r.headers, 'cf-connecting-ip': p.ip },
            ...(r.body === undefined ? {} : { body: r.body }),
          },
          r.maxResponseBytes,
        );
      let cancel = (): void => undefined;
      const timeout = new Promise<never>((_, reject) => {
        cancel = p.scheduler.after(r.timeoutMs, () => reject(new Error('timeout')));
      });
      let out: RawReply;
      try {
        const work = tracked(
          net.httpHook ? net.httpHook({ method: r.method, url: r.url, path }, real) : real(),
        );
        work.catch(() => undefined);
        out = await Promise.race([work, timeout]);
      } finally {
        cancel();
      }
      if (net.isDead) return never();
      if (out.body.length > r.maxResponseBytes) throw new Error('response too large');
      return out;
    },
  };
}

/** `OpenSocket` over the Worker's upgrade. */
export function simOpenSocket(net: SimNetwork): OpenSocket {
  return (url) => new SimSocket(url, net);
}

const CONFIG = { baseUrl: `https://${HOST}`, allowInsecure: false } as const;

function coreOver(p: {
  keys: Keys;
  clock: Clock;
  ip: string;
  net: SimNetwork;
  scheduler: SimScheduler;
}) {
  return createRelayTransport({
    config: CONFIG,
    http: simHttp(p),
    openSocket: simOpenSocket(p.net),
    keys: p.keys,
    clock: p.clock,
    scheduler: p.scheduler,
  });
}

// ---- the pairing transport ----

type Item = { k: 'msg'; m: RelayMessage } | { k: 'end' } | { k: 'err'; e: unknown };

/** The inviter's frame stream with a log of what the relay sent and a way to inject a frame. */
class RecordedStream implements AsyncIterableIterator<RelayMessage> {
  private readonly queue: Item[] = [];
  private waiter: (() => void) | null = null;
  private started = false;
  private ended = false;

  constructor(
    private readonly inner: AsyncIterator<RelayMessage>,
    private readonly log: RelayMessage[],
  ) {}

  private wake(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  private async pump(): Promise<void> {
    try {
      for (;;) {
        const r = await this.inner.next();
        if (this.ended) return;
        if (r.done === true) break;
        this.log.push(r.value);
        this.queue.push({ k: 'msg', m: r.value });
        this.wake();
      }
      this.queue.push({ k: 'end' });
    } catch (e) {
      this.queue.push({ k: 'err', e });
    }
    this.wake();
  }

  inject(m: RelayMessage): void {
    this.queue.push({ k: 'msg', m });
    this.wake();
  }

  async next(): Promise<IteratorResult<RelayMessage>> {
    if (!this.started) {
      this.started = true;
      void this.pump();
    }
    for (;;) {
      const item = this.queue.shift();
      if (item?.k === 'msg') return { done: false, value: item.m };
      if (item?.k === 'err') throw item.e;
      if (item?.k === 'end' || (this.ended && item === undefined)) {
        return { done: true, value: undefined };
      }
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
  }

  async return(): Promise<IteratorResult<RelayMessage>> {
    this.ended = true;
    this.queue.length = 0;
    this.wake();
    await this.inner.return?.();
    return { done: true, value: undefined };
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<RelayMessage> {
    return this;
  }
}

/** The `Transport` of a simulated phone: core's `createRelayTransport` over the real relay. */
export class CoreSimTransport extends RelayTransport {
  readonly net = new SimNetwork();
  readonly scheduler = new SimScheduler();
  readonly core: ReturnType<typeof createRelayTransport>;
  private recorded: RecordedStream | null = null;
  private killed = false;

  constructor(deps: TransportDeps) {
    super(deps);
    this.core = coreOver({ ...deps, net: this.net, scheduler: this.scheduler });
  }

  override createSpace(r: CreateSpaceRequest) {
    this.calls.push('createSpace');
    return this.core.transport.createSpace(r);
  }

  override putInvite(r: PutInviteRequest) {
    this.calls.push('putInvite');
    return this.core.transport.putInvite(r);
  }

  override putDecision(r: PutDecisionRequest) {
    this.calls.push('putDecision');
    return this.core.transport.putDecision(r);
  }

  override finalize(r: InviterCall) {
    this.calls.push('finalize');
    return this.core.transport.finalize(r);
  }

  override abort(r: InviterCall) {
    this.calls.push('abort');
    return this.core.transport.abort(r);
  }

  override deleteSpace(r: DeleteSpaceRequest) {
    this.calls.push('deleteSpace');
    return this.core.transport.deleteSpace(r);
  }

  override postJoin(r: PostJoinRequest) {
    this.calls.push('postJoin');
    return this.core.transport.postJoin(r);
  }

  override async getJoin(r: JoinerCall) {
    this.calls.push('getJoin');
    const out = await this.core.transport.getJoin(r);
    if (out.ok) this.joinStatuses.push(out.join.status);
    return out;
  }

  override deleteWelcome(r: JoinerCall) {
    this.calls.push('deleteWelcome');
    return this.core.transport.deleteWelcome(r);
  }

  override postConfirm(r: PostConfirmRequest) {
    this.calls.push('postConfirm');
    return this.core.transport.postConfirm(r);
  }

  override messages(coupleId: Uint8Array): AsyncIterable<RelayMessage> {
    this.recorded?.return().catch(() => undefined);
    const inner = this.core.transport.messages(coupleId)[Symbol.asyncIterator]();
    this.recorded = new RecordedStream(inner, this.frames);
    return this.recorded;
  }

  override streamConnections(): number {
    return this.net.opened;
  }

  /** The phone's side drops the frame socket. It reconnects on its own backoff, unless held. */
  override dropStream(opts: { hold?: boolean } = {}): void {
    if (opts.hold === true) this.net.setOffline(true);
    else this.net.dropAll();
  }

  override resumeStream(): void {
    this.net.setOffline(false);
  }

  override injectFrame(m: RelayMessage): void {
    this.recorded?.inject(m);
  }

  /** The app process dies: nothing it holds reaches the relay again. */
  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.net.kill();
    this.scheduler.kill();
  }

  /** The core transport's tombstone fetch over this phone's network. */
  fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null> {
    return this.core.fetchTombstone(coupleId);
  }
}

// ---- the sync transport ----

/** One wrapped core connection: the hooks of `RelaySyncTransport` (split, intercept, hold, inject, put hook). */
class HookedConnection implements SyncConnection {
  readonly challenge: SyncConnection['challenge'];
  /** Frames the `intercept` hook is holding, in the order they came. */
  readonly held: SyncFrame[] = [];
  private readonly queue: SyncFrame[] = [];
  private waiter: ((r: IteratorResult<SyncFrame>) => void) | null = null;
  private innerDone = false;
  private closedByUs = false;

  constructor(
    private readonly inner: SyncConnection,
    private readonly owner: CoreSimSyncTransport,
    readonly index: number,
  ) {
    this.challenge = inner.challenge;
    void this.pump();
  }

  private async pump(): Promise<void> {
    try {
      for await (const f of this.inner.frames) {
        if (this.closedByUs) return;
        this.owner.fromRelay(this, f);
      }
    } catch {
      // a connection that errors is over
    }
    this.innerDone = true;
    this.settle();
  }

  /** The frame the client will see (or not), after the hooks. */
  deliver(frame: SyncFrame): void {
    if (this.closedByUs) return;
    touch();
    const w = this.waiter;
    if (w) {
      this.waiter = null;
      w({ done: false, value: frame });
    } else {
      this.queue.push(frame);
    }
  }

  get isOpen(): boolean {
    return !this.closedByUs && !this.innerDone;
  }

  private settle(): void {
    const w = this.waiter;
    if (w && this.queue.length === 0) {
      this.waiter = null;
      w({ done: true, value: undefined });
    }
  }

  get frames(): AsyncIterable<SyncFrame> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<SyncFrame>> => {
          const f = this.queue.shift();
          if (f) return Promise.resolve({ done: false, value: f });
          if (this.closedByUs || this.innerDone)
            return Promise.resolve({ done: true, value: undefined });
          return new Promise((resolve) => {
            this.waiter = resolve;
          });
        },
        return: () => {
          this.close();
          return Promise.resolve({ done: true as const, value: undefined });
        },
      }),
    };
  }

  hello(p: Parameters<SyncConnection['hello']>[0]): void {
    this.inner.hello(p);
  }

  put(id: string, wire: Uint8Array): void {
    if (this.closedByUs) return;
    const sent = wire.slice();
    this.owner.puts.push({ conn: this.index, id, wire: sent });
    if (this.owner.putHook?.(id, sent) === 'ack_and_drop') {
      this.owner.fromRelay(this, { t: 'ack', id, seq: this.owner.nextSeqGuess() });
      return;
    }
    this.inner.put(id, wire);
  }

  hint(): void {
    if (this.closedByUs) return;
    this.owner.hints++;
    this.inner.hint();
  }

  close(): void {
    if (this.closedByUs) return;
    this.closedByUs = true;
    this.queue.length = 0;
    this.inner.close();
    this.settle();
  }
}

/**
 * The sync client's transport in the simulation, with core's `createRelayTransport(...).syncTransport`
 * underneath. It honours the hooks the independent `RelaySyncTransport` has (`splitOps`,
 * `intercept`, `putHook`, `inject`, `releaseHeld`, `setOffline`, `dropConnection`, `kill`) so a
 * scenario reads the same on either.
 */
export class CoreSimSyncTransport extends RelaySyncTransport {
  readonly net = new SimNetwork();
  readonly scheduler = new SimScheduler();
  readonly core: ReturnType<typeof createRelayTransport>;
  private top = 0n;
  private serial = 0;
  private live: HookedConnection | null = null;
  private killed = false;

  constructor(deps: { keys: Keys; ip?: string }) {
    super();
    this.core = coreOver({
      keys: deps.keys,
      clock: new SimClock(),
      ip: deps.ip ?? '10.99.0.1',
      net: this.net,
      scheduler: this.scheduler,
    });
  }

  override async open(p: { coupleId: Uint8Array; deviceId: Uint8Array; since: bigint }) {
    if (this.killed) return never<never>();
    if (this.net.isOffline) {
      this.opens.push({ since: p.since, ok: false });
      return { ok: false as const, reason: { kind: 'network' } as const };
    }
    const r = await this.core.syncTransport.open(p);
    if (this.killed) return never<never>();
    this.opens.push({ since: p.since, ok: r.ok });
    if (!r.ok) return r;
    const conn = new HookedConnection(r.connection, this, this.serial++);
    this.live = conn;
    return { ok: true as const, connection: conn as SyncConnection };
  }

  override nextSeqGuess(): bigint {
    return this.top + 1n;
  }

  /** A frame came off a connection: split it, ask the hook, and hand it on. */
  fromRelay(conn: HookedConnection, frame: SyncFrame): void {
    if (this.killed) return;
    if (frame.t === 'ready' || frame.t === 'caught_up') {
      if (frame.headSeq > this.top) this.top = frame.headSeq;
    } else if (frame.t === 'ops') {
      for (const i of frame.items) if (i.seq > this.top) this.top = i.seq;
    }
    const parts: SyncFrame[] =
      frame.t === 'ops' && this.splitOps !== null && frame.items.length > this.splitOps
        ? chunks(frame.items, this.splitOps).map((items) => ({ t: 'ops' as const, items }))
        : [frame];
    for (const part of parts) {
      const fate = part.t === 'closed' ? 'pass' : (this.intercept?.(part, conn.index) ?? 'pass');
      if (fate === 'drop') continue;
      if (fate === 'hold') {
        conn.held.push(part);
        continue;
      }
      this.seen.push({ conn: conn.index, frame: part });
      conn.deliver(part);
    }
  }

  override releaseHeld(): number {
    const conn = this.live;
    if (!conn) return 0;
    const held = conn.held.splice(0);
    for (const f of held) {
      this.seen.push({ conn: conn.index, frame: f });
      conn.deliver(f);
    }
    return held.length;
  }

  override heldCount(): number {
    return this.live?.held.length ?? 0;
  }

  override setOffline(offline: boolean): void {
    this.net.setOffline(offline);
  }

  override dropConnection(): void {
    this.net.dropAll();
  }

  override inject(frame: SyncFrame): void {
    const conn = this.live;
    if (!conn?.isOpen) throw new Error('no live connection to inject into');
    this.seen.push({ conn: conn.index, frame });
    conn.deliver(frame);
  }

  override get opened(): number {
    return this.serial;
  }

  override get connected(): boolean {
    return this.live?.isOpen === true;
  }

  override kill(): void {
    this.killed = true;
    this.live?.close();
    this.net.kill();
    this.scheduler.kill();
  }

  /** The core tombstone fetch over this phone's network (what the app hands `withTombstoneCheck`). */
  fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null> {
    return this.core.fetchTombstone(coupleId);
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The sync transport of one boot of a simulated phone, per the mode. */
export function makeSyncTransport(keys: Keys): RelaySyncTransport {
  return mode === 'core' ? new CoreSimSyncTransport({ keys }) : new RelaySyncTransport();
}

/** The pairing transport of a simulated phone, per the mode. */
export function makePairingTransport(deps: TransportDeps): RelayTransport {
  return mode === 'core' ? new CoreSimTransport(deps) : new RelayTransport(deps);
}

export type { SentPut };
