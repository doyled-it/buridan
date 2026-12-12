// A `Transport` over the real relay: HTTP through the Worker's `fetch` and the inviter's frames
// over a real WebSocket to the Space Durable Object. It signs through the phone's `Keys` port
// with core's SIG_CREATE, SIG_HTTP, SIG_WS and SIG_LEAVE builders, and the relay (an independent
// reading of the spec) checks every signature, so a layout bug in either side fails a request.
// Encoding of bodies and frames uses the relay tests' own helpers (fixtures.ts, client.ts).

import {
  deviceIdOf,
  encodeDR,
  originOf,
  sigCreateInput,
  sigHttpInput,
  sigLeaveInput,
  sigWsInput,
} from '@buridan/core';
import type {
  Clock,
  CreateSpaceRequest,
  DeleteSpaceRequest,
  InviterCall,
  JoinStatus,
  JoinerCall,
  Keys,
  PostConfirmRequest,
  PostJoinRequest,
  PutDecisionRequest,
  PutInviteRequest,
  RelayErrorCode,
  RelayFailure,
  RelayMessage,
  SyncCloseReason,
  SyncConnection,
  SyncFrame,
  SyncTransport,
  Transport,
} from '@buridan/core';
import { exports } from 'cloudflare:workers';
import { type Frame, decodeB64u, jsonBytes } from '../client';
import { HOST, b64u } from '../fixtures';
import { delay, touch, tracked } from './world';

const worker = exports.default;

const ERROR_CODES: ReadonlySet<string> = new Set([
  'bad_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'exists',
  'gone',
  'expired',
  'used',
  'rate_limited',
  'quota_full',
  'too_large',
  'counter_gap',
  'unsupported_version',
  'clock_skew',
  'pair_aborted',
  'stale_epoch',
  'future_epoch',
  'epoch_conflict',
  'final_counter_stale',
  'frozen',
  'personal_full',
  'revoked',
  'not_confirmed',
] satisfies RelayErrorCode[]);

/** The relay refused a WebSocket upgrade or a hello with this code. */
export class Refused extends Error {
  constructor(readonly code: string) {
    super(`relay refused: ${code}`);
    this.name = 'Refused';
  }
}

const bytesOf = (v: unknown): Uint8Array => {
  if (typeof v !== 'string') throw new Error('expected a base64url string');
  return decodeB64u(v);
};

// ---- the WebSocket, phone side ----

/** One accepted client WebSocket: parsed JSON frames queue up, `next` waits for the following. */
export class PhoneSocket {
  private readonly frames: Frame[] = [];
  private waiters: Array<() => void> = [];
  closed = false;
  /** The close code and reason the relay (or the network) ended the socket with, once closed. */
  closeCode: number | null = null;
  closeReason = '';

  private constructor(private readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener('message', (event) => {
      touch();
      if (typeof event.data !== 'string') return;
      try {
        this.frames.push(JSON.parse(event.data) as Frame);
      } catch {
        return; // not JSON (the pong)
      }
      this.wake();
    });
    ws.addEventListener('close', (event) => {
      touch();
      this.closeCode ??= event.code;
      if (this.closeReason === '') this.closeReason = event.reason;
      this.closed = true;
      this.wake();
    });
  }

  /** Opens the upgrade for a couple. Throws `Refused` when the relay answers with an error. */
  static async open(c: string): Promise<PhoneSocket> {
    const res = await worker.fetch(
      new Request(`https://${HOST}/v1/spaces/${c}/ws`, { headers: { Upgrade: 'websocket' } }),
    );
    if (res.status !== 101 || !res.webSocket) {
      let code = `http_${res.status}`;
      try {
        code = String(((await res.json()) as Frame).error ?? code);
      } catch {
        // keep the status code
      }
      throw new Refused(code);
    }
    return new PhoneSocket(res.webSocket);
  }

  private wake(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const w of waiting) w();
  }

  /** The next frame, or null once the socket is closed and every frame has been read. */
  async next(): Promise<Frame | null> {
    for (;;) {
      const frame = this.frames.shift();
      if (frame) return frame;
      if (this.closed) return null;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  send(frame: Frame): void {
    this.ws.send(JSON.stringify(frame));
  }

  close(): void {
    this.closed = true;
    try {
      this.ws.close(1000, 'done');
    } catch {
      // already closed
    }
    this.wake();
  }
}

/** Challenge, signed hello, `ready`. Returns the `ready` frame, or throws `Refused`. */
export async function authenticate(
  sock: PhoneSocket,
  keys: Keys,
  coupleId: Uint8Array,
  since = 0n,
): Promise<Frame> {
  const challenge = await sock.next();
  if (!challenge || challenge.t !== 'challenge') throw new Refused('no_challenge');
  const deviceId = deviceIdOf(await keys.signPk());
  const sig = await keys.sign(
    sigWsInput({
      coupleId,
      origin: originOf(HOST),
      nonce: bytesOf(challenge.nonce),
      deviceId,
      proto: 1,
      epoch: 1,
      since,
    }),
  );
  sock.send({
    t: 'hello',
    device_id: b64u(deviceId),
    proto: 1,
    epoch: 1,
    since: since.toString(),
    sig: b64u(sig),
  });
  const ready = await sock.next();
  if (!ready || ready.t !== 'ready') throw new Refused(String(ready?.error ?? 'closed'));
  return ready;
}

// ---- the inviter's frame stream ----

/** A relay frame as the core `RelayMessage`, or null for a frame the stream does not carry. */
function toMessage(f: Frame): RelayMessage | null {
  const join = () => ({
    joinId: bytesOf(f.join_id),
    drJoiner: bytesOf(f.DR_joiner),
    nameNonce: bytesOf(f.name_nonce),
    nameCt: bytesOf(f.name_ct),
    mac: bytesOf(f.mac),
    sigJoin: bytesOf(f.sig_join),
  });
  switch (f.t) {
    case 'join_request':
      return { t: 'join_request', ...join() };
    case 'join_extra':
      return { t: 'join_extra', ...join() };
    case 'join_confirm':
      return { t: 'join_confirm', joinId: bytesOf(f.join_id), confirm: bytesOf(f.confirm) };
    case 'space_deleted':
      return { t: 'space_deleted', deletedAtMs: BigInt(String(f.deleted_at)) };
    default:
      return null; // ready, caught_up, ops, ack, nack: the sync client's business
  }
}

/**
 * The pairing frames of one space. It connects, authenticates and reads until the socket drops,
 * then connects again (a new challenge, a new hello) and keeps yielding. It ends when the space
 * is deleted or the consumer returns.
 */
class FrameStream implements AsyncIterableIterator<RelayMessage> {
  private readonly queue: RelayMessage[] = [];
  private waiter: ((r: IteratorResult<RelayMessage>) => void) | null = null;
  private failure: Error | null = null;
  private stopped = false;
  private socket: PhoneSocket | null = null;
  /** While true a dropped socket is not replaced: the phone is offline. */
  private held = false;
  /** How many sockets this stream has opened and authenticated. */
  connections = 0;

  constructor(
    private readonly keys: Keys,
    private readonly coupleId: Uint8Array,
    /** Every pairing frame that reaches the stream, in arrival order (a test's view). */
    private readonly log: RelayMessage[],
  ) {
    void this.run();
  }

  private async run(): Promise<void> {
    const c = b64u(this.coupleId);
    let failures = 0;
    while (!this.stopped) {
      let sock: PhoneSocket;
      try {
        sock = await PhoneSocket.open(c);
        this.socket = sock;
        await authenticate(sock, this.keys, this.coupleId);
      } catch (e) {
        this.socket?.close();
        const gone = e instanceof Refused && (e.code === 'gone' || e.code === 'not_found');
        if (gone || this.stopped) return this.finish();
        if (++failures > 3) return this.finish(e instanceof Error ? e : new Error('stream failed'));
        await delay(10);
        continue;
      }
      failures = 0;
      this.connections++;
      for (;;) {
        const frame = await sock.next();
        if (frame === null) break;
        const message = toMessage(frame);
        if (message === null) continue;
        this.push(message);
        if (message.t === 'space_deleted') {
          sock.close();
          return this.finish();
        }
      }
      if (!this.stopped) await delay(10);
      while (this.held && !this.stopped) await delay(5);
    }
    this.finish();
  }

  /**
   * Closes the current socket from this side, as a dropped network would. It reconnects, unless
   * `hold` keeps the phone offline until `resume`.
   */
  drop(hold = false): void {
    this.held = hold;
    this.socket?.close();
  }

  /** The phone is back online: the next reconnect goes ahead. */
  resume(): void {
    this.held = false;
  }

  /** Hands the consumer a frame as if the relay had sent it (a hostile or buggy relay). */
  inject(m: RelayMessage): void {
    this.push(m, false);
  }

  private push(m: RelayMessage, real = true): void {
    if (real) this.log.push(m);
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve({ value: m, done: false });
    } else {
      this.queue.push(m);
    }
  }

  private finish(failure?: Error): void {
    this.stopped = true;
    if (failure) this.failure = failure;
    if (this.waiter && this.queue.length === 0) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve({ value: undefined, done: true });
    }
  }

  next(): Promise<IteratorResult<RelayMessage>> {
    const m = this.queue.shift();
    if (m) return Promise.resolve({ value: m, done: false });
    if (this.failure) {
      const e = this.failure;
      this.failure = null;
      return Promise.reject(e);
    }
    if (this.stopped) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  return(): Promise<IteratorResult<RelayMessage>> {
    this.stopped = true;
    this.socket?.close();
    this.finish();
    return Promise.resolve({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<RelayMessage> {
    return this;
  }
}

// ---- the HTTP calls ----

type Reply = { status: number; json: Record<string, unknown> };

export type TransportDeps = {
  keys: Keys;
  clock: Clock;
  /** The client IP the relay's per-IP limit sees on `POST /spaces`. One per phone. */
  ip: string;
};

export class RelayTransport implements Transport {
  /** Every call by name, for assertions on what went over the wire. */
  readonly calls: string[] = [];
  /** The status of every successful `getJoin`, as the port reports it. */
  readonly joinStatuses: string[] = [];
  /** Every pairing frame the inviter's stream received, across reconnects and streams. */
  readonly frames: RelayMessage[] = [];
  private stream: FrameStream | null = null;

  constructor(private readonly deps: TransportDeps) {}

  private path(coupleId: Uint8Array, rest = ''): string {
    return `/v1/spaces/${b64u(coupleId)}${rest}`;
  }

  /** Sends one request and reads the whole body (an unread body can keep a request open). */
  private async send(name: string, req: Request): Promise<Reply> {
    this.calls.push(name);
    return tracked(
      (async () => {
        const res = await worker.fetch(req);
        const text = await res.text();
        let json: Record<string, unknown> = {};
        try {
          const parsed: unknown = text === '' ? {} : JSON.parse(text);
          if (typeof parsed === 'object' && parsed !== null)
            json = parsed as Record<string, unknown>;
        } catch {
          throw new Error(`relay answered ${res.status} with a body that is not JSON`);
        }
        return { status: res.status, json };
      })(),
    );
  }

  private failure(r: Reply): RelayFailure {
    const code = r.json.error;
    if (typeof code !== 'string' || !ERROR_CODES.has(code)) {
      throw new Error(`relay answered ${r.status} without a known error code`);
    }
    const out: RelayFailure = { ok: false, error: code as RelayErrorCode };
    if (typeof r.json.retry_after_ms === 'number') out.retryAfterMs = r.json.retry_after_ms;
    if (typeof r.json.server_time === 'string') out.serverTimeMs = BigInt(r.json.server_time);
    return out;
  }

  /** `{ ok: true, ...build(json) }` for a 2xx, else the relay's refusal. */
  private result<T extends object>(r: Reply, build: (json: Record<string, unknown>) => T) {
    if (r.status >= 200 && r.status < 300) return { ok: true as const, ...build(r.json) };
    return this.failure(r);
  }

  /** A call signed per SIG_HTTP by the phone's device key. */
  private async signed(name: string, method: string, path: string, body: unknown): Promise<Reply> {
    const bytes = jsonBytes(body);
    const ts = this.deps.clock.now();
    const deviceId = deviceIdOf(await this.deps.keys.signPk());
    const sig = await this.deps.keys.sign(
      sigHttpInput({ origin: originOf(HOST), method, path, tsMs: ts, body: bytes }),
    );
    return this.send(
      name,
      new Request(`https://${HOST}${path}`, {
        method,
        headers: {
          authorization: `Buridan device=${b64u(deviceId)}, ts=${ts}, sig=${b64u(sig)}`,
          'content-type': 'application/json',
        },
        body: bytes.slice().buffer as ArrayBuffer,
      }),
    );
  }

  /** A joiner call: no signature, the token in the `jt` header (or the body, per the caller). */
  private joiner(
    name: string,
    method: string,
    path: string,
    jt: Uint8Array | null,
    body?: unknown,
  ): Promise<Reply> {
    const headers: Record<string, string> = {};
    if (jt) headers.jt = b64u(jt);
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return this.send(name, new Request(`https://${HOST}${path}`, init));
  }

  // ---- the inviter's calls ----

  async createSpace(r: CreateSpaceRequest) {
    const dr = encodeDR(r.dr);
    const ts = this.deps.clock.now();
    const sig = await this.deps.keys.sign(
      sigCreateInput({
        coupleId: r.coupleId,
        coupleNonce: r.coupleNonce,
        dr,
        tsMs: ts,
        origin: originOf(HOST),
      }),
    );
    const reply = await this.send(
      'createSpace',
      new Request(`https://${HOST}/v1/spaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': this.deps.ip },
        body: JSON.stringify({
          couple_id: b64u(r.coupleId),
          couple_nonce: b64u(r.coupleNonce),
          DR: b64u(dr),
          ts: ts.toString(),
          proto: 1,
          sig: b64u(sig),
        }),
      }),
    );
    return this.result(reply, (j) => {
      const limits: Record<string, number> = {};
      for (const [k, v] of Object.entries((j.limits ?? {}) as Record<string, unknown>)) {
        if (typeof v === 'number') limits[k] = v;
      }
      return { unpairedExpiresAtMs: BigInt(String(j.unpaired_expires_at)), limits };
    });
  }

  async putInvite(r: PutInviteRequest) {
    const reply = await this.signed('putInvite', 'PUT', this.path(r.coupleId, '/invite'), {
      verifier: b64u(r.verifier),
      kind: 1,
      expires_at: r.expiresAtMs.toString(),
    });
    return this.result(reply, () => ({}));
  }

  async putDecision(r: PutDecisionRequest) {
    const body = r.approve
      ? { approve: true, welcome: b64u(r.welcome), welcome_sig: b64u(r.welcomeSig) }
      : { approve: false };
    const reply = await this.signed(
      'putDecision',
      'POST',
      this.path(r.coupleId, `/joins/${b64u(r.joinId)}/decision`),
      body,
    );
    return this.result(reply, () => ({}));
  }

  async finalize(r: InviterCall) {
    const reply = await this.signed(
      'finalize',
      'POST',
      this.path(r.coupleId, `/joins/${b64u(r.joinId)}/finalize`),
      {},
    );
    return this.result(reply, () => ({}));
  }

  async abort(r: InviterCall) {
    const reply = await this.signed(
      'abort',
      'POST',
      this.path(r.coupleId, `/joins/${b64u(r.joinId)}/abort`),
      {},
    );
    return this.result(reply, () => ({}));
  }

  async deleteSpace(r: DeleteSpaceRequest) {
    const leaveSig = await this.deps.keys.sign(sigLeaveInput(r.coupleId, r.deletedAtMs));
    const reply = await this.signed('deleteSpace', 'DELETE', this.path(r.coupleId), {
      deleted_at: r.deletedAtMs.toString(),
      leave_sig: b64u(leaveSig),
    });
    return this.result(reply, () => ({}));
  }

  // ---- the joiner's calls ----

  async postJoin(r: PostJoinRequest) {
    const reply = await this.joiner('postJoin', 'POST', this.path(r.coupleId, '/joins'), null, {
      jt: b64u(r.jt),
      DR_joiner: b64u(r.drJoiner),
      name_nonce: b64u(r.nameNonce),
      name_ct: b64u(r.nameCt),
      mac: b64u(r.mac),
      sig_join: b64u(r.sigJoin),
    });
    return this.result(reply, (j) => ({ joinId: bytesOf(j.join_id) }));
  }

  async getJoin(r: JoinerCall) {
    const reply = await this.joiner(
      'getJoin',
      'GET',
      this.path(r.coupleId, `/joins/${b64u(r.joinId)}`),
      r.jt,
    );
    const out = this.result(reply, (j): { join: JoinStatus } => {
      const status = j.status;
      if (status === 'approved' && j.welcome !== undefined) {
        return {
          join: {
            status: 'approved',
            inviterId: bytesOf(j.inviter_id),
            welcome: bytesOf(j.welcome),
            welcomeSig: bytesOf(j.welcome_sig),
          },
        };
      }
      // An approved join whose welcome the joiner already deleted carries no welcome fields.
      if (status === 'approved') return { join: { status: 'approved_gone' } };
      if (
        status === 'pending' ||
        status === 'final' ||
        status === 'aborted' ||
        status === 'expired'
      ) {
        return { join: { status } };
      }
      throw new Error('relay answered a join status it does not define');
    });
    if (out.ok) this.joinStatuses.push(out.join.status);
    return out;
  }

  async deleteWelcome(r: JoinerCall) {
    const reply = await this.joiner(
      'deleteWelcome',
      'DELETE',
      this.path(r.coupleId, `/joins/${b64u(r.joinId)}/welcome`),
      r.jt,
    );
    return this.result(reply, () => ({}));
  }

  async postConfirm(r: PostConfirmRequest) {
    const reply = await this.joiner(
      'postConfirm',
      'POST',
      this.path(r.coupleId, `/joins/${b64u(r.joinId)}/confirm`),
      r.jt,
      { confirm: b64u(r.confirm) },
    );
    return this.result(reply, () => ({}));
  }

  // ---- the inviter's frames ----

  messages(coupleId: Uint8Array): AsyncIterable<RelayMessage> {
    this.stream?.return().catch(() => undefined);
    this.stream = new FrameStream(this.deps.keys, coupleId.slice(), this.frames);
    return this.stream;
  }

  /** How many sockets the current frame stream has opened (1 until it reconnects). */
  streamConnections(): number {
    return this.stream?.connections ?? 0;
  }

  /**
   * Drops the current frame socket from the phone's side. The stream reconnects by itself, unless
   * `hold` is set: then the phone stays offline until `resumeStream`.
   */
  dropStream(opts: { hold?: boolean } = {}): void {
    this.stream?.drop(opts.hold === true);
  }

  /** Lets a held stream reconnect. */
  resumeStream(): void {
    this.stream?.resume();
  }

  /** Delivers `m` to the inviter's stream as if the relay had sent it. Test only. */
  injectFrame(m: RelayMessage): void {
    this.stream?.inject(m);
  }
}

// ---- the sync WebSocket ----

/** What `RelaySyncTransport.intercept` does with a frame the relay sent to the phone. */
export type FrameFate = 'pass' | 'drop' | 'hold';

/** One `put` the phone sent, as a test reads it. */
export type SentPut = { conn: number; id: string; wire: Uint8Array };

function closeReasonOf(code: string, f: Frame): SyncCloseReason {
  switch (code) {
    case 'clock_skew':
      return typeof f.server_time === 'string'
        ? { kind: 'clock_skew', serverTimeMs: BigInt(f.server_time) }
        : { kind: 'clock_skew' };
    case 'rate_limited':
      return { kind: 'rate_limited', retryAfterMs: Number(f.retry_after_ms ?? 0) };
    case 'not_found':
    case 'gone':
    case 'unauthenticated':
    case 'unsupported_version':
    case 'bad_request':
      return { kind: code };
    default:
      return { kind: 'network' };
  }
}

/** A relay frame as the core `SyncFrame`, or null for a frame the sync stream does not carry. */
function toSyncFrame(f: Frame): SyncFrame | null {
  switch (f.t) {
    case 'ready':
      return {
        t: 'ready',
        headSeq: BigInt(String(f.head_seq)),
        yourLastCounter: BigInt(String(f.your_last_counter)),
        expiresAtMs: BigInt(String(f.expires_at)),
        partnerOnline: f.partner_online === true,
      };
    case 'ops':
      return {
        t: 'ops',
        items: (f.items as Array<{ seq: string; env: string }>).map((i) => ({
          seq: BigInt(i.seq),
          env: bytesOf(i.env),
        })),
      };
    case 'caught_up':
      return { t: 'caught_up', headSeq: BigInt(String(f.head_seq)) };
    case 'ack':
      return { t: 'ack', id: String(f.id), seq: BigInt(String(f.seq)) };
    case 'nack': {
      const code = f.code;
      if (typeof code !== 'string' || !ERROR_CODES.has(code)) throw new Error('unknown nack code');
      return {
        t: 'nack',
        ...(f.id !== undefined ? { id: String(f.id) } : {}),
        code: code as RelayErrorCode,
        ...(typeof f.retry_after_ms === 'number' ? { retryAfterMs: f.retry_after_ms } : {}),
        ...(typeof f.expected === 'string' ? { expected: BigInt(f.expected) } : {}),
      };
    }
    case 'hint':
      return { t: 'hint', tsMs: BigInt(String(f.ts)) };
    case 'space_deleted':
      return { t: 'space_deleted', deletedAtMs: BigInt(String(f.deleted_at)) };
    default:
      return null;
  }
}

/**
 * One authenticated-or-not sync socket as a `SyncConnection`. The relay's frames pass through the
 * transport's hooks (`intercept`, `splitOps`) before the driver sees them, so a scenario can
 * delay, drop or cut up what the relay sent without touching the relay.
 */
class RelaySyncConnection implements SyncConnection {
  private readonly queue: SyncFrame[] = [];
  private waiter: ((r: IteratorResult<SyncFrame>) => void) | null = null;
  private ended = false;
  /** Frames the hook is holding, in the order they came. */
  readonly held: SyncFrame[] = [];

  constructor(
    private readonly sock: PhoneSocket,
    readonly challenge: SyncConnection['challenge'],
    readonly index: number,
    private readonly owner: RelaySyncTransport,
    private readonly open: { coupleId: Uint8Array; deviceId: Uint8Array; since: bigint },
  ) {
    void this.pump();
  }

  private async pump(): Promise<void> {
    for (;;) {
      const raw = await this.sock.next();
      if (raw === null) break;
      if (this.ended) continue;
      // An error body (a refused hello, a closed space) ends the connection with its reason.
      if (raw.t === undefined && typeof raw.error === 'string') {
        this.finish(closeReasonOf(raw.error, raw));
        return;
      }
      const frame = toSyncFrame(raw);
      if (frame === null) continue;
      this.owner.arrived(this, frame);
    }
    if (this.ended) return;
    // The socket ended without an error frame: the relay closed it ('space ended') or the network
    // dropped it.
    this.finish(this.sock.closeReason === 'space ended' ? { kind: 'ended' } : { kind: 'network' });
  }

  /** The frame the driver will see (or not), after the hooks. Called by the transport. */
  deliver(frame: SyncFrame): void {
    if (this.ended) return;
    touch();
    const waiter = this.waiter;
    if (waiter) {
      this.waiter = null;
      waiter({ done: false, value: frame });
    } else {
      this.queue.push(frame);
    }
  }

  /** The relay or the network ends the connection: a `closed` frame, then the stream ends. */
  finish(reason: SyncCloseReason): void {
    if (this.ended) return;
    this.deliver({ t: 'closed', reason });
    this.ended = true;
    this.sock.close();
    this.settle();
  }

  /** The phone's side ends it (`close()`, a kill): no `closed` frame. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.queue.length = 0;
    this.sock.close();
    this.settle();
  }

  get isOpen(): boolean {
    return !this.ended;
  }

  private settle(): void {
    const waiter = this.waiter;
    if (waiter && this.queue.length === 0) {
      this.waiter = null;
      waiter({ done: true, value: undefined });
    }
  }

  get frames(): AsyncIterable<SyncFrame> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<SyncFrame>> => {
          const frame = this.queue.shift();
          if (frame) return Promise.resolve({ done: false, value: frame });
          if (this.ended) return Promise.resolve({ done: true, value: undefined });
          return new Promise((resolve) => {
            this.waiter = resolve;
          });
        },
        return: () => {
          this.end();
          return Promise.resolve({ done: true as const, value: undefined });
        },
      }),
    };
  }

  hello(p: { proto: number; epoch: number; sig: Uint8Array }): void {
    this.sock.send({
      t: 'hello',
      device_id: b64u(this.open.deviceId),
      proto: p.proto,
      epoch: p.epoch,
      since: this.open.since.toString(),
      sig: b64u(p.sig),
    });
  }

  put(id: string, wire: Uint8Array): void {
    if (this.ended) return;
    const sent = wire.slice();
    this.owner.puts.push({ conn: this.index, id, wire: sent });
    if (this.owner.putHook?.(id, sent) === 'ack_and_drop') {
      // A relay that says "stored" and keeps nothing: the phone gets an `ack` the relay never
      // backs. The seq is a plausible next one; it is never stored or echoed.
      this.owner.arrived(this, { t: 'ack', id, seq: this.owner.nextSeqGuess() });
      return;
    }
    this.sock.send({ t: 'put', id, env: b64u(sent) });
  }

  hint(): void {
    if (this.ended) return;
    this.owner.hints++;
    this.sock.send({ t: 'hint' });
  }

  close(): void {
    this.end();
  }
}

/**
 * The sync client's `SyncTransport` over a real WebSocket to the Space Durable Object. It speaks
 * the relay's frames faithfully (relay/src/space.ts) and adds the hooks a scenario needs to be a
 * bad network or a bad relay between two honest ends:
 *
 *   - `setOffline(true)` cuts the live socket (the driver sees `closed network`) and refuses new
 *     ones until `setOffline(false)`;
 *   - `intercept` decides per relay frame whether the phone sees it now (`pass`), never (`drop`)
 *     or later (`hold`, then `releaseHeld`);
 *   - `splitOps` cuts every `ops` frame into frames of at most that many items, so a catch-up
 *     arrives in several steps without the test having to write hundreds of ops;
 *   - `inject` hands the phone a frame the relay never sent (a lying relay);
 *   - `kill` is the phone's process dying: the socket is dropped silently and nothing new opens.
 */
export class RelaySyncTransport implements SyncTransport {
  /** Every `open`, in order. */
  readonly opens: Array<{ since: bigint; ok: boolean }> = [];
  /** Every `put` the phone sent, across connections. */
  readonly puts: SentPut[] = [];
  /** Every frame the phone was shown, with the connection it came on, in order. */
  readonly seen: Array<{ conn: number; frame: SyncFrame }> = [];
  hints = 0;
  /** Decides what happens to each frame the relay sends. Default: everything passes. */
  intercept: ((frame: SyncFrame, conn: number) => FrameFate) | null = null;
  /** Cut every `ops` frame into frames of at most this many items. */
  splitOps: number | null = null;
  /**
   * Decides what happens to each `put` the phone sends: `forward` (default) or `ack_and_drop`
   * (the phone is told the relay stored it, and the relay never hears of it).
   */
  putHook: ((id: string, wire: Uint8Array) => 'forward' | 'ack_and_drop') | null = null;
  /** The highest seq the relay has told this phone about. */
  private headSeen = 0n;
  private offline = false;
  private dead = false;
  private current: RelaySyncConnection | null = null;
  private connections = 0;

  async open(p: { coupleId: Uint8Array; deviceId: Uint8Array; since: bigint }) {
    if (this.dead) return new Promise<never>(() => undefined);
    if (this.offline) {
      this.opens.push({ since: p.since, ok: false });
      return { ok: false as const, reason: { kind: 'network' } as SyncCloseReason };
    }
    const coupleId = p.coupleId.slice();
    const deviceId = p.deviceId.slice();
    return tracked(
      (async () => {
        let sock: PhoneSocket;
        try {
          sock = await PhoneSocket.open(b64u(coupleId));
        } catch (e) {
          this.opens.push({ since: p.since, ok: false });
          if (e instanceof Refused) {
            return { ok: false as const, reason: closeReasonOf(e.code, {}) };
          }
          return { ok: false as const, reason: { kind: 'network' } as SyncCloseReason };
        }
        const challenge = await sock.next();
        if (this.dead) {
          sock.close();
          return new Promise<never>(() => undefined);
        }
        if (!challenge || challenge.t !== 'challenge') {
          sock.close();
          this.opens.push({ since: p.since, ok: false });
          return { ok: false as const, reason: { kind: 'network' } as SyncCloseReason };
        }
        this.opens.push({ since: p.since, ok: true });
        const conn = new RelaySyncConnection(
          sock,
          {
            nonce: bytesOf(challenge.nonce),
            origin: originOf(HOST),
            timeMs: BigInt(String(challenge.time)),
            protoMin: Number(challenge.proto_min),
            protoMax: Number(challenge.proto_max),
          },
          this.connections++,
          this,
          { coupleId, deviceId, since: p.since },
        );
        this.current = conn;
        return { ok: true as const, connection: conn as SyncConnection };
      })(),
    );
  }

  /** A seq a lying relay could name in an `ack`: one past the highest it has shown. */
  nextSeqGuess(): bigint {
    return this.headSeen + 1n;
  }

  /** A frame came off the socket of `conn`: split it, ask the hook, and hand it on. */
  arrived(conn: RelaySyncConnection, frame: SyncFrame): void {
    if (this.dead) return;
    if (frame.t === 'ready' || frame.t === 'caught_up') {
      if (frame.headSeq > this.headSeen) this.headSeen = frame.headSeq;
    } else if (frame.t === 'ops') {
      for (const i of frame.items) if (i.seq > this.headSeen) this.headSeen = i.seq;
    }
    const parts: SyncFrame[] =
      frame.t === 'ops' && this.splitOps !== null && frame.items.length > this.splitOps
        ? chunks(frame.items, this.splitOps).map((items) => ({ t: 'ops' as const, items }))
        : [frame];
    for (const part of parts) {
      const fate = this.intercept?.(part, conn.index) ?? 'pass';
      if (fate === 'drop') continue;
      if (fate === 'hold') {
        conn.held.push(part);
        continue;
      }
      this.seen.push({ conn: conn.index, frame: part });
      conn.deliver(part);
    }
  }

  /** Delivers every held frame to the connection it was held on, in order, if it is still open. */
  releaseHeld(): number {
    const conn = this.current;
    if (!conn) return 0;
    const held = conn.held.splice(0);
    for (const f of held) {
      this.seen.push({ conn: conn.index, frame: f });
      conn.deliver(f);
    }
    return held.length;
  }

  /** How many frames the hook is holding on the current connection. */
  heldCount(): number {
    return this.current?.held.length ?? 0;
  }

  /** The phone loses the network (or gets it back). The driver sees a normal drop. */
  setOffline(offline: boolean): void {
    this.offline = offline;
    if (offline) this.current?.finish({ kind: 'network' });
  }

  /** The relay's side ends the socket (a restart of the Worker, say); the driver sees `network`. */
  dropConnection(): void {
    this.current?.finish({ kind: 'network' });
  }

  /** Hands the phone `frame` on its live connection, as if the relay had sent it. */
  inject(frame: SyncFrame): void {
    const conn = this.current;
    if (!conn?.isOpen) throw new Error('no live connection to inject into');
    this.seen.push({ conn: conn.index, frame });
    conn.deliver(frame);
  }

  /** How many connections were opened (the socket was up). */
  get opened(): number {
    return this.connections;
  }

  /** True while the current connection is up. */
  get connected(): boolean {
    return this.current?.isOpen === true;
  }

  /** The process dies: the socket goes without a word, and nothing opens again. */
  kill(): void {
    this.dead = true;
    this.current?.end();
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
