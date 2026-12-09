import { DurableObject } from 'cloudflare:workers';
import { now } from './clock';
import { readBodyLimited } from './body';
import { errorBody, errorResponse, type ErrorCode, type ErrorExtra } from './errors';
import {
  CATCHUP_BATCH_BYTES,
  CATCHUP_BATCH_OPS,
  CATCHUP_MIN_INTERVAL,
  CLOCK_SKEW_MAX,
  ENV_MAX,
  HELLO_DEADLINE,
  INACTIVITY_TTL,
  JSON_BODY_MAX,
  OPS_BURST,
  OPS_PER_DAY,
  OPS_REFILL,
  PROTO_MAX,
  PROTO_MIN,
  PUBLIC_LIMITS,
  SPACE_QUOTA,
  UNPAIRED_QUOTA_BYTES,
  UNPAIRED_QUOTA_OPS,
  UNPAIRED_TTL,
} from './limits';
import { SCHEMA_VERSION, createSchema, migrate } from './schema';
import {
  b64u,
  coupleIdOf,
  deviceIdOf,
  fromB64u,
  originOf,
  parseDr,
  parseEnvelope,
  parseU64,
  sigCreateInput,
  sigHttpInput,
  sigOpInput,
  sigWsInput,
  verifyStrict,
} from './wire';

/** A device registered in this space. */
export interface AuthedDevice {
  slot: number;
  deviceId: Uint8Array;
  signPk: Uint8Array;
}

export type AuthResult = { ok: true; device: AuthedDevice } | { ok: false; response: Response };

type SqlValue = ArrayBuffer | string | number | null;

/** An exact ArrayBuffer for a SQL binding, whatever view the bytes live in. */
function ab(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function bytesOf(value: unknown): Uint8Array {
  return new Uint8Array(value as ArrayBuffer);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** The longest Host the relay keeps in a socket attachment (attachments hold 2 KiB). */
const HOST_MAX = 253;
/** A frame from a socket that has not said hello is at most this many characters. */
const HELLO_FRAME_MAX = 2048;
/** Close code for a refused session (RFC 6455 policy violation). */
const CLOSE_POLICY = 1008;

/** One UTC day, in ms. The daily op count and the once-a-day activity write follow it. */
const DAY_MS = 86_400_000;
/** The longest base64url `env` a put can carry: the text of ENV_MAX bytes. */
const ENV_B64_MAX = Math.ceil((ENV_MAX * 4) / 3);
/** The longest text frame the relay parses as a put: the longest `env` and the JSON around it. */
const PUT_FRAME_MAX = ENV_B64_MAX + 512;
/** The longest string `id` a put may carry. */
const PUT_ID_MAX = 64;
/** JSON bytes around one item and around one `ops` frame, for the catch-up size cap. */
const ITEM_OVERHEAD = 40;
const FRAME_OVERHEAD = 32;

/** A device's token bucket for `put`: it lives in the socket attachment, not in storage. */
export interface Bucket {
  tokens: number;
  at: number;
}

/**
 * What a socket carries across hibernation. A socket that has not said hello holds the pending
 * challenge (`nonce`), its deadline and the Host it connected to, which the SIG_WS origin needs.
 * After hello it holds the device and its token bucket.
 */
export type Attachment =
  | { authed: false; nonce: string; deadline: number; host: string }
  | { authed: true; deviceId: string; bucket: Bucket };

type AuthedAttachment = Extract<Attachment, { authed: true }>;

/** The id of a put as the phone sent it, or undefined when it is not usable. */
function putIdOf(value: unknown): string | number | undefined {
  if (typeof value === 'string' && value.length > 0 && value.length <= PUT_ID_MAX) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  return undefined;
}

/** The Host the caller used: the header, else the request URL's host (which keeps a port). */
export function hostOf(request: Request): string {
  return request.headers.get('host') ?? new URL(request.url).host;
}

/**
 * One couple. Every state change of the couple runs here, so the object serializes them.
 *
 * The schema is lazy. A Space that was never created holds no tables, and a request to it reads
 * at most sqlite_master and writes nothing. Tables appear only in a valid `POST /v1/spaces`.
 */
export class Space extends DurableObject {
  /** Whether this couple has been created (its tables exist). */
  private created: boolean;
  /** Rows written and read by this instance's SQL, for the cost tests. */
  rowsWritten = 0;
  rowsRead = 0;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // The pong comes from the runtime without waking the object: no handler, no storage.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.created = this.probeCreated();
    if (this.created) this.migrateIfNeeded();
  }

  /** Run one statement to completion and count its rows. */
  private sql(query: string, ...bindings: SqlValue[]): Record<string, SqlValue>[] {
    const cursor = this.ctx.storage.sql.exec<Record<string, SqlValue>>(query, ...bindings);
    const rows = cursor.toArray();
    this.rowsWritten += cursor.rowsWritten;
    this.rowsRead += cursor.rowsRead;
    return rows;
  }

  /** The only thing an unknown couple ever costs: one look at sqlite_master. */
  private probeCreated(): boolean {
    return (
      this.sql("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'space'")
        .length > 0
    );
  }

  private migrateIfNeeded(): void {
    const row = this.sql('SELECT schema_version FROM space WHERE id = 1')[0];
    const from = Number(row?.schema_version ?? SCHEMA_VERSION);
    if (from >= SCHEMA_VERSION) return;
    this.ctx.storage.transactionSync(() => {
      migrate((statement) => void this.sql(statement), from);
      this.sql('UPDATE space SET schema_version = ? WHERE id = 1', SCHEMA_VERSION);
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/v1/spaces') {
      return this.create(request);
    }
    const ws = /^\/v1\/spaces\/[A-Za-z0-9_-]+\/ws$/.exec(url.pathname);
    if (request.method === 'GET' && ws) return this.upgrade(request);
    // The other routes arrive with the later tasks. Until then, and for a couple that was never
    // created, the answer comes from memory: no storage is touched.
    return errorResponse('not_found');
  }

  /** `|ts - now|` must be within the window, else clock_skew with the relay's time. */
  private checkSkew(ts: bigint): Response | null {
    const t = now();
    const diff = ts > BigInt(t) ? ts - BigInt(t) : BigInt(t) - ts;
    if (diff > BigInt(CLOCK_SKEW_MAX)) {
      return errorResponse('clock_skew', { server_time: String(t) });
    }
    return null;
  }

  /**
   * Check `Authorization: Buridan device=<id>, ts=<ms>, sig=<b64u>` against SIG_HTTP and the
   * registered device. Not a route yet: later tasks call it for every authenticated HTTP call.
   * The host and path come from the request as the object received it, which the router
   * forwarded unchanged.
   */
  async authenticateHttp(request: Request, body: Uint8Array): Promise<AuthResult> {
    const fail = (response: Response): AuthResult => ({ ok: false, response });
    if (!this.created) return fail(errorResponse('not_found'));
    const header = request.headers.get('authorization') ?? '';
    const match = /^Buridan device=([A-Za-z0-9_-]+), ts=([0-9]+), sig=([A-Za-z0-9_-]+)$/.exec(
      header,
    );
    if (!match) return fail(errorResponse('unauthenticated'));
    const deviceId = fromB64u(match[1]!);
    const ts = parseU64(match[2]!);
    const sig = fromB64u(match[3]!);
    if (!deviceId || deviceId.length !== 16 || ts === null || !sig) {
      return fail(errorResponse('unauthenticated'));
    }
    const skew = this.checkSkew(ts);
    if (skew) return fail(skew);
    const row = this.sql('SELECT slot, sign_pk FROM devices WHERE device_id = ?', ab(deviceId))[0];
    if (!row) return fail(errorResponse('unauthenticated'));
    const signPk = bytesOf(row.sign_pk);
    const input = sigHttpInput(
      originOf(hostOf(request)),
      request.method,
      new URL(request.url).pathname,
      ts,
      body,
    );
    if (!verifyStrict(sig, input, signPk)) return fail(errorResponse('unauthenticated'));
    return { ok: true, device: { slot: Number(row.slot), deviceId, signPk } };
  }

  // ---------------------------------------------------------------------------------------
  // WebSocket session (spec 5.1). Hibernation API: the object may be rebuilt before any message,
  // so everything a handler needs is in the socket attachment or in SQLite.
  // ---------------------------------------------------------------------------------------

  private attachmentOf(ws: WebSocket): Attachment | null {
    return (ws.deserializeAttachment() as Attachment | null) ?? null;
  }

  /** Send an error frame (the same body as an HTTP error) and close the socket. */
  private reject(ws: WebSocket, code: ErrorCode, extra: ErrorExtra = {}): void {
    try {
      ws.send(JSON.stringify(errorBody(code, extra)));
      ws.close(CLOSE_POLICY, code);
    } catch {
      // The socket is already gone.
    }
  }

  /** `GET /v1/spaces/{c}/ws`: accept the socket, hand the phone a challenge, arm the deadline. */
  private async upgrade(request: Request): Promise<Response> {
    if (!this.created) return errorResponse('not_found');
    if (this.sql('SELECT 1 AS found FROM tombstone LIMIT 1').length > 0) {
      return errorResponse('gone');
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return errorResponse('bad_request');
    }
    const host = hostOf(request).toLowerCase();
    if (host.length > HOST_MAX) return errorResponse('bad_request');

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const t = now();
    const deadline = t + HELLO_DEADLINE;
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      authed: false,
      nonce: b64u(nonce),
      deadline,
      host,
    } satisfies Attachment);
    server.send(
      JSON.stringify({
        t: 'challenge',
        nonce: b64u(nonce),
        time: String(t),
        proto_min: PROTO_MIN,
        proto_max: PROTO_MAX,
      }),
    );
    await this.scheduleAlarm(deadline);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = this.attachmentOf(ws);
    if (!attachment) return this.reject(ws, 'unauthenticated');
    if (!attachment.authed) {
      if (typeof message !== 'string' || message.length > HELLO_FRAME_MAX) {
        return this.reject(ws, 'bad_request');
      }
      return this.hello(ws, attachment, message);
    }
    // Authenticated: later tasks add hint and the join messages. Binary frames and unknown `t`
    // are ignored.
    if (typeof message !== 'string') return;
    this.authedFrame(ws, attachment, message);
  }

  /** Verify the hello against the challenge and the registered device, then answer `ready`. */
  private hello(
    ws: WebSocket,
    pending: Extract<Attachment, { authed: false }>,
    message: string,
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return this.reject(ws, 'bad_request');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return this.reject(ws, 'bad_request');
    }
    const frame = parsed as Record<string, unknown>;
    // Anything but hello first is a phone that skipped authentication.
    if (frame.t !== 'hello') return this.reject(ws, 'unauthenticated');

    const deviceId = typeof frame.device_id === 'string' ? fromB64u(frame.device_id) : null;
    const sig = typeof frame.sig === 'string' ? fromB64u(frame.sig) : null;
    const since = typeof frame.since === 'string' ? parseU64(frame.since) : null;
    if (
      !deviceId ||
      deviceId.length !== 16 ||
      !sig ||
      sig.length !== 64 ||
      since === null ||
      typeof frame.proto !== 'number' ||
      !Number.isInteger(frame.proto) ||
      typeof frame.epoch !== 'number' ||
      !Number.isInteger(frame.epoch)
    ) {
      return this.reject(ws, 'bad_request');
    }
    if (frame.proto < PROTO_MIN || frame.proto > PROTO_MAX) {
      return this.reject(ws, 'unsupported_version', { min: PROTO_MIN, max: PROTO_MAX });
    }
    if (frame.epoch !== 1) return this.reject(ws, 'bad_request');
    // A hello that arrives after its deadline is as late as a silent socket.
    if (now() >= pending.deadline) return this.reject(ws, 'unauthenticated');

    const nonce = fromB64u(pending.nonce);
    const space = this.sql('SELECT couple_id, last_activity FROM space WHERE id = 1')[0];
    const device = this.sql(
      'SELECT slot, sign_pk, last_counter FROM devices WHERE device_id = ?',
      ab(deviceId),
    )[0];
    if (!nonce || !space || !device) return this.reject(ws, 'unauthenticated');
    const input = sigWsInput(
      bytesOf(space.couple_id),
      originOf(pending.host),
      nonce,
      deviceId,
      frame.proto,
      frame.epoch,
      since,
    );
    if (!verifyStrict(sig, input, bytesOf(device.sign_pk))) {
      return this.reject(ws, 'unauthenticated');
    }

    const id = b64u(deviceId);
    const partnerOnline = this.ctx.getWebSockets().some((other) => {
      if (other === ws) return false;
      const a = this.attachmentOf(other);
      return a !== null && a.authed && a.deviceId !== id;
    });
    const t = now();
    const head = this.headSeq();
    // A replay of more than one batch is a "full" catch-up: one per device per minute, counted in
    // SQLite so a reconnect loop cannot make the relay read the whole log again and again. The
    // signature above is already verified, so only the device itself can spend its allowance.
    if (since < BigInt(head) && head - Number(since) > CATCHUP_BATCH_OPS) {
      const name = `last_catchup:${id}`;
      const last = this.sql('SELECT value FROM counters WHERE name = ?', name)[0];
      if (last && t - Number(last.value) < CATCHUP_MIN_INTERVAL) {
        const wait = Math.min(CATCHUP_MIN_INTERVAL, Number(last.value) + CATCHUP_MIN_INTERVAL - t);
        return this.reject(ws, 'rate_limited', { retry_after_ms: wait });
      }
      this.setCounter(name, t);
    }

    ws.serializeAttachment({
      authed: true,
      deviceId: id,
      bucket: { tokens: OPS_BURST, at: t },
    } satisfies Attachment);
    ws.send(
      JSON.stringify({
        t: 'ready',
        head_seq: String(head),
        your_last_counter: String(device.last_counter),
        epoch: 1,
        expires_at: String(Number(space.last_activity) + INACTIVITY_TTL),
        partner_online: partnerOnline,
      }),
    );
    // Everything from `ready` to `caught_up` runs without yielding, so a live op cannot slip in
    // between two catch-up batches: it follows `caught_up`, in seq order.
    this.catchUp(ws, since, head);
  }

  /** The seq of the newest op, or 0 for an empty log. One row read. */
  private headSeq(): number {
    const row = this.sql('SELECT seq FROM ops ORDER BY seq DESC LIMIT 1')[0];
    return Number(row?.seq ?? 0);
  }

  /**
   * Send every op after `since` in `ops` frames of at most CATCHUP_BATCH_OPS items and
   * CATCHUP_BATCH_BYTES of text, then `caught_up`. One cursor reads the log once, in order.
   */
  private catchUp(ws: WebSocket, since: bigint, head: number): void {
    let items: Array<{ seq: string; env: string }> = [];
    let size = FRAME_OVERHEAD;
    const flush = (): void => {
      if (items.length === 0) return;
      ws.send(JSON.stringify({ t: 'ops', items }));
      items = [];
      size = FRAME_OVERHEAD;
    };
    if (since < BigInt(head)) {
      const cursor = this.ctx.storage.sql.exec<Record<string, SqlValue>>(
        'SELECT seq, env FROM ops WHERE seq > ? ORDER BY seq',
        Number(since),
      );
      try {
        for (const row of cursor) {
          const env = b64u(bytesOf(row.env));
          const cost = env.length + ITEM_OVERHEAD;
          if (
            items.length >= CATCHUP_BATCH_OPS ||
            (items.length > 0 && size + cost > CATCHUP_BATCH_BYTES)
          ) {
            flush();
          }
          items.push({ seq: String(row.seq), env });
          size += cost;
        }
      } finally {
        this.rowsRead += cursor.rowsRead;
        this.rowsWritten += cursor.rowsWritten;
      }
      flush();
    }
    ws.send(JSON.stringify({ t: 'caught_up', head_seq: String(head) }));
  }

  // ---------------------------------------------------------------------------------------
  // The operation log (spec 3.3, 3.4, 5.1). `put` is the only way an op enters it.
  // ---------------------------------------------------------------------------------------

  private nack(
    ws: WebSocket,
    id: string | number | undefined,
    code: ErrorCode,
    extra: ErrorExtra = {},
  ): void {
    ws.send(JSON.stringify({ t: 'nack', id, code, ...extra }));
  }

  /**
   * Take one token from the socket's bucket (OPS_BURST tokens, OPS_REFILL a second). Returns null
   * when a token was taken, else the ms until one is available. The bucket is written back to the
   * attachment, which survives hibernation and costs no storage write.
   */
  private spend(ws: WebSocket, at: AuthedAttachment, t: number): number | null {
    const elapsed = Math.max(0, t - at.bucket.at);
    const tokens = Math.min(OPS_BURST, at.bucket.tokens + (elapsed * OPS_REFILL) / 1000);
    if (tokens < 1) {
      ws.serializeAttachment({ ...at, bucket: { tokens, at: t } } satisfies Attachment);
      return Math.ceil(((1 - tokens) * 1000) / OPS_REFILL);
    }
    ws.serializeAttachment({ ...at, bucket: { tokens: tokens - 1, at: t } } satisfies Attachment);
    return null;
  }

  /** A frame from an authenticated phone. Only `put` is handled here. */
  private authedFrame(ws: WebSocket, at: AuthedAttachment, message: string): void {
    const t = now();
    // Junk costs a token like any put, so a phone cannot make the relay parse it for free.
    const refuse = (id: string | number | undefined, code: ErrorCode): void => {
      const wait = this.spend(ws, at, t);
      if (wait !== null) this.nack(ws, id, 'rate_limited', { retry_after_ms: wait });
      else this.nack(ws, id, code);
    };
    if (message.length > PUT_FRAME_MAX) {
      // Too long to be a put and not worth parsing. The id, if the frame starts like a put, is
      // within its first bytes.
      const head = /"id"\s*:\s*("[^"\\]{1,64}"|[0-9]{1,15})/.exec(message.slice(0, 256));
      let id: string | number | undefined;
      try {
        id = head ? putIdOf(JSON.parse(head[1]!)) : undefined;
      } catch {
        id = undefined;
      }
      return refuse(id, 'too_large');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return refuse(undefined, 'bad_request');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return refuse(undefined, 'bad_request');
    }
    const frame = parsed as Record<string, unknown>;
    if (frame.t !== 'put') return;

    const id = putIdOf(frame.id);
    const wait = this.spend(ws, at, t);
    if (wait !== null) return this.nack(ws, id, 'rate_limited', { retry_after_ms: wait });
    if (id === undefined || typeof frame.env !== 'string') {
      return this.nack(ws, id, 'bad_request');
    }
    const result = this.put(frame.env, t);
    if (!result.ok) return this.nack(ws, id, result.code, result.extra);
    ws.send(JSON.stringify({ t: 'ack', id, seq: String(result.seq) }));
    if (result.stored) {
      this.broadcast(
        JSON.stringify({ t: 'ops', items: [{ seq: String(result.seq), env: frame.env }] }),
      );
    }
  }

  /**
   * Check and store one op. The checks run in this order, cheapest first, and the counter is
   * read only after the signature has verified, so an unsigned frame learns nothing about it:
   * size, header, couple, signer registered, strict SIG_OP, counter, quotas. No await from the
   * first read to the last write, so two phones cannot interleave.
   */
  private put(
    envText: string,
    t: number,
  ):
    | { ok: true; seq: number; stored: boolean }
    | { ok: false; code: ErrorCode; extra?: ErrorExtra } {
    const fail = (code: ErrorCode, extra?: ErrorExtra) =>
      extra ? ({ ok: false, code, extra } as const) : ({ ok: false, code } as const);
    if (envText.length > ENV_B64_MAX) return fail('too_large');
    const bytes = fromB64u(envText);
    if (!bytes) return fail('bad_request');
    if (bytes.length > ENV_MAX) return fail('too_large');
    const envelope = parseEnvelope(bytes);
    if (!envelope) return fail('bad_request');
    const { hdr } = envelope;
    // The relay checks the suite and kind it speaks, the reserved 1b fields and counter 0.
    if (
      hdr.v !== 1 ||
      hdr.kind !== 1 ||
      hdr.keyClass !== 0 ||
      hdr.epoch !== 1 ||
      hdr.counter === 0n
    ) {
      return fail('bad_request');
    }

    const space = this.sql('SELECT couple_id, paired_at, last_activity FROM space WHERE id = 1')[0];
    if (!space) return fail('not_found');
    if (!sameBytes(hdr.coupleId, bytesOf(space.couple_id))) return fail('bad_request');
    // The signer is any registered device, not only the one on this socket: a phone may upload
    // an op it holds that the relay lacks (a rolled back relay), whoever wrote it.
    const device = this.sql(
      'SELECT slot, sign_pk, last_counter, last_seq FROM devices WHERE device_id = ?',
      ab(hdr.deviceId),
    )[0];
    if (!device) return fail('forbidden');
    const input = sigOpInput(envelope.hdrBytes, envelope.nonce, envelope.ct);
    if (!verifyStrict(envelope.sig, input, bytesOf(device.sign_pk))) return fail('unauthenticated');

    const last = BigInt(Number(device.last_counter));
    if (hdr.counter !== last + 1n) {
      // The newest accepted op, sent again byte for byte, is acked with its original seq. Any
      // other counter is a gap or an older duplicate; `expected > counter` tells a phone that
      // it was already accepted.
      if (hdr.counter === last) {
        const seq = Number(device.last_seq);
        const stored = this.sql('SELECT env FROM ops WHERE seq = ?', seq)[0];
        if (stored && sameBytes(bytesOf(stored.env), bytes))
          return { ok: true, seq, stored: false };
      }
      return fail('counter_gap', { expected: String(last + 1n) });
    }

    const today = Math.floor(t / DAY_MS);
    const counters = new Map<string, number>();
    for (const row of this.sql(
      "SELECT name, value FROM counters WHERE name IN ('ops_day', 'ops_today', 'stored_bytes')",
    )) {
      counters.set(String(row.name), Number(row.value));
    }
    const sameDay = counters.get('ops_day') === today;
    const opsToday = sameDay ? (counters.get('ops_today') ?? 0) : 0;
    const storedBytes = counters.get('stored_bytes') ?? 0;
    const head = this.headSeq();
    const size = bytes.length;
    if (opsToday >= OPS_PER_DAY) return fail('quota_full');
    if (space.paired_at === null) {
      // Before pairing is final nothing is uploaded, so the space is tiny. The log is never
      // compacted in 1a, so its head seq is its op count.
      if (head >= UNPAIRED_QUOTA_OPS || storedBytes + size > UNPAIRED_QUOTA_BYTES) {
        return fail('quota_full');
      }
    } else if (storedBytes + size > SPACE_QUOTA) {
      return fail('quota_full');
    }

    const seq = head + 1;
    this.ctx.storage.transactionSync(() => {
      this.sql(
        'INSERT INTO ops (seq, device_id, counter, env, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        seq,
        ab(hdr.deviceId),
        Number(hdr.counter),
        ab(bytes),
        size,
        t,
      );
      this.addToCounter('stored_bytes', size);
      if (sameDay) {
        this.addToCounter('ops_today', 1);
      } else {
        this.setCounter('ops_day', today);
        this.setCounter('ops_today', 1);
      }
      this.sql(
        'UPDATE devices SET last_counter = ?, last_seq = ? WHERE slot = ?',
        Number(hdr.counter),
        seq,
        Number(device.slot),
      );
      // Activity is only ever compared with a day, so it is written at most once a day.
      if (Math.floor(Number(space.last_activity) / DAY_MS) < today) {
        this.sql('UPDATE space SET last_activity = ? WHERE id = 1', t);
      }
    });
    return { ok: true, seq, stored: true };
  }

  /** Set a named counter. One row written. */
  private setCounter(name: string, value: number): void {
    this.sql(
      'INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value',
      name,
      value,
    );
  }

  /** Add to a named counter, creating it at `by`. One row written. */
  private addToCounter(name: string, by: number): void {
    this.sql(
      'INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = value + excluded.value',
      name,
      by,
    );
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // 1005 and 1006 cannot be echoed; the runtime closes those itself.
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {
      // already closed
    }
  }

  /**
   * Send a text frame to every authenticated socket, the sender's included. A socket that has
   * not completed hello is skipped. `put` and the other fan-outs go through here.
   */
  broadcast(frame: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.attachmentOf(ws);
      if (attachment?.authed) ws.send(frame);
    }
  }

  // ---------------------------------------------------------------------------------------
  // The single alarm. It always targets the earliest deadline of everything that needs one.
  // Today that is the hello deadline of an unauthenticated socket. Later tasks add the unpaired
  // TTL, join TTL, invite expiry, inactivity and tombstone TTL to `nextDeadline`.
  // ---------------------------------------------------------------------------------------

  /** The earliest pending deadline after `after`, or null when nothing waits. */
  private nextDeadline(after: number): number | null {
    let earliest: number | null = null;
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachmentOf(ws);
      if (!a || a.authed || a.deadline <= after) continue;
      if (earliest === null || a.deadline < earliest) earliest = a.deadline;
    }
    return earliest;
  }

  /** Make sure the alarm fires no later than `at`. Never moves it later, writes only if needed. */
  private async scheduleAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }

  async alarm(): Promise<void> {
    const t = now();
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachmentOf(ws);
      if (a && !a.authed && a.deadline <= t) this.reject(ws, 'unauthenticated');
    }
    // Sockets whose deadline has passed were just closed. Point the alarm at what is left; with
    // nothing left, the alarm that just ran is spent and none stays set.
    const next = this.nextDeadline(t);
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  /** `POST /v1/spaces`: register slot 0 and create the tables. Idempotent for the same body. */
  private async create(request: Request): Promise<Response> {
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      return errorResponse('bad_request');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return errorResponse('bad_request');
    }
    const body = parsed as Record<string, unknown>;

    const bytesField = (name: string, length: number): Uint8Array | null => {
      const value = body[name];
      if (typeof value !== 'string') return null;
      const bytes = fromB64u(value);
      return bytes && bytes.length === length ? bytes : null;
    };
    const coupleId = bytesField('couple_id', 16);
    const coupleNonce = bytesField('couple_nonce', 32);
    const drBytes = bytesField('DR', 1265);
    const sig = bytesField('sig', 64);
    const ts = typeof body.ts === 'string' ? parseU64(body.ts) : null;
    if (!coupleId || !coupleNonce || !drBytes || !sig || ts === null) {
      return errorResponse('bad_request');
    }
    if (typeof body.proto !== 'number' || !Number.isInteger(body.proto)) {
      return errorResponse('bad_request');
    }
    if (body.proto < PROTO_MIN || body.proto > PROTO_MAX) {
      return errorResponse('unsupported_version', { min: PROTO_MIN, max: PROTO_MAX });
    }

    const skew = this.checkSkew(ts);
    if (skew) return skew;

    if (!sameBytes(coupleId, coupleIdOf(coupleNonce))) return errorResponse('bad_request');
    const dr = parseDr(drBytes);
    if (!dr || dr.slot !== 0 || !sameBytes(dr.deviceId, deviceIdOf(dr.signPk))) {
      return errorResponse('bad_request');
    }
    const input = sigCreateInput(coupleId, coupleNonce, drBytes, ts, originOf(hostOf(request)));
    if (!verifyStrict(sig, input, dr.signPk)) return errorResponse('unauthenticated');

    // No await from here to the end: the check and the writes cannot interleave with another call.
    if (this.created) return this.createAgain(coupleNonce, drBytes);

    const t = now();
    const expires = t + UNPAIRED_TTL;
    this.ctx.storage.transactionSync(() => {
      createSchema((statement) => void this.sql(statement));
      this.sql(
        `INSERT INTO space (id, schema_version, couple_id, couple_nonce, created_at,
           unpaired_expires_at, last_activity) VALUES (1, ?, ?, ?, ?, ?, ?)`,
        SCHEMA_VERSION,
        ab(coupleId),
        ab(coupleNonce),
        t,
        expires,
        t,
      );
      this.sql(
        `INSERT INTO devices (slot, device_id, sign_pk, dr, last_counter, registered_at)
         VALUES (0, ?, ?, ?, 0, ?)`,
        ab(dr.deviceId),
        ab(dr.signPk),
        ab(drBytes),
        t,
      );
    });
    this.created = true;
    return this.createdResponse(expires);
  }

  /** A second create for an existing couple: 201 again for the same nonce and DR, else exists. */
  private createAgain(coupleNonce: Uint8Array, drBytes: Uint8Array): Response {
    const space = this.sql(
      'SELECT couple_nonce, unpaired_expires_at, paired_at FROM space WHERE id = 1',
    )[0];
    const device = this.sql('SELECT dr FROM devices WHERE slot = 0')[0];
    const tombstone = this.sql('SELECT 1 AS found FROM tombstone LIMIT 1');
    if (
      !space ||
      !device ||
      tombstone.length > 0 ||
      space.paired_at !== null ||
      !sameBytes(bytesOf(space.couple_nonce), coupleNonce) ||
      !sameBytes(bytesOf(device.dr), drBytes)
    ) {
      return errorResponse('exists');
    }
    return this.createdResponse(Number(space.unpaired_expires_at));
  }

  private createdResponse(unpairedExpiresAt: number): Response {
    return new Response(
      JSON.stringify({ limits: PUBLIC_LIMITS, unpaired_expires_at: String(unpairedExpiresAt) }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  }
}
