import { DurableObject } from 'cloudflare:workers';
import { now } from './clock';
import { readBodyLimited } from './body';
import { errorBody, errorResponse, type ErrorCode, type ErrorExtra } from './errors';
import {
  CATCHUP_BATCH_BYTES,
  CATCHUP_BATCH_OPS,
  CATCHUP_MIN_INTERVAL,
  CLOCK_SKEW_MAX,
  DECISION_BODY_MAX,
  ENV_MAX,
  HELLO_DEADLINE,
  HINT_MIN_INTERVAL,
  INACTIVITY_TTL,
  INVITE_MAX_TTL,
  JOIN_TTL,
  JSON_BODY_MAX,
  NAME_CT_MAX,
  OPS_BURST,
  OPS_PER_DAY,
  OPS_REFILL,
  PROTO_MAX,
  PROTO_MIN,
  PUBLIC_LIMITS,
  PUSH_BUDGET,
  PUSH_BUDGET_WINDOW,
  PUSH_RECEIPT_BATCH,
  PUSH_RECEIPT_DELAY,
  PUSH_RECEIPT_TTL,
  SPACE_QUOTA,
  TOMBSTONE_TTL,
  UNPAIRED_QUOTA_BYTES,
  UNPAIRED_QUOTA_OPS,
  UNPAIRED_TTL,
  WELCOME_MAX,
  WRONG_INVITE_TOKENS,
} from './limits';
import {
  inQuietRange,
  minuteOfDay,
  nextRangeEnd,
  parseRegistration,
  pushMessage,
  pushSender,
  type PushReceipt,
} from './push';
import { SCHEMA_VERSION, TABLES, createSchema, migrate } from './schema';
import {
  DR_LEN,
  b64u,
  coupleIdOf,
  deviceIdOf,
  fromB64u,
  originOf,
  parseDr,
  parseEnvelope,
  parseU64,
  sha256,
  sigCreateInput,
  sigHttpInput,
  sigLeaveInput,
  sigOpInput,
  sigWsInput,
  verifierOf,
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

/** A JSON object from request bytes, or null for anything else (invalid UTF-8, JSON, a non-object). */
function parseJsonObject(raw: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** A base64url string field that decodes to `min..max` bytes, or null. */
function bytesField(
  body: Record<string, unknown>,
  name: string,
  min: number,
  max = min,
): Uint8Array | null {
  const value = body[name];
  if (typeof value !== 'string') return null;
  const bytes = fromB64u(value);
  return bytes && bytes.length >= min && bytes.length <= max ? bytes : null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A join id in a path: 22 canonical base64url characters for 16 bytes. */
function parseJoinId(text: string | undefined): Uint8Array | null {
  const bytes = text !== undefined && text.length === 22 ? fromB64u(text) : null;
  return bytes && bytes.length === 16 ? bytes : null;
}

/** Where a join stands. `expired` also covers a pending or approved join past its deadline. */
type JoinStatus = 'pending' | 'approved' | 'final' | 'aborted' | 'expired';

/** The join of the current invite, as stored. */
interface JoinRow {
  id: Uint8Array;
  /** The status a caller sees: a pending or approved join past JOIN_TTL reads as `expired`. */
  status: JoinStatus;
  dr: Uint8Array;
  nameNonce: Uint8Array;
  nameCt: Uint8Array;
  mac: Uint8Array;
  sigJoin: Uint8Array;
  welcome: Uint8Array | null;
  welcomeSig: Uint8Array | null;
  decisionHash: Uint8Array | null;
  confirm: Uint8Array | null;
  extra: string | null;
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
 * After hello it holds the device, its token bucket and the time of its last hint (which costs no
 * storage write, so a hint to a connected partner writes no row).
 */
export type Attachment =
  | { authed: false; nonce: string; deadline: number; host: string }
  | { authed: true; deviceId: string; bucket: Bucket; lastHint?: number };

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
  /** Whether this couple has been created and is alive (its tables exist). */
  private created: boolean;
  /**
   * Whether the couple left: only the tombstone table is left, and every route but the tombstone
   * read answers `gone`. Kept in memory, set from the same probe as `created`, so a gone answer
   * reads nothing.
   */
  private tombstoned: boolean;
  /** Rows written and read by this instance's SQL, for the cost tests. */
  rowsWritten = 0;
  rowsRead = 0;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // The pong comes from the runtime without waking the object: no handler, no storage.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    const state = this.probeState();
    this.created = state === 'alive';
    this.tombstoned = state === 'tombstoned';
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

  /**
   * The only thing an unknown couple ever costs: one look at sqlite_master. A living couple has
   * the `space` table; one that left has only `tombstone`; one that never existed, or whose
   * tombstone ended, has neither.
   */
  private probeState(): 'alive' | 'tombstoned' | 'none' {
    const names = this.sql(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('space', 'tombstone')",
    ).map((row) => row.name);
    if (names.includes('space')) return 'alive';
    return names.includes('tombstone') ? 'tombstoned' : 'none';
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
    // ['', 'v1', 'spaces', {c}, ...rest]
    const rest = url.pathname.split('/').slice(4);
    if (request.method === 'GET' && rest.length === 1 && rest[0] === 'tombstone') {
      return this.getTombstone();
    }
    // A couple that left answers `gone` to everything else, before any body is read, any key is
    // looked up or any row is touched. The tombstone is public, so this reveals nothing new, and
    // a route added later is covered without its own check.
    if (this.tombstoned) return errorResponse('gone');
    if (request.method === 'DELETE' && rest.length === 0) return this.leave(request);
    const ws = /^\/v1\/spaces\/[A-Za-z0-9_-]+\/ws$/.exec(url.pathname);
    if (request.method === 'GET' && ws) return this.upgrade(request);
    const pairing = this.routePairing(request, url.pathname);
    if (pairing) return pairing;
    const push = this.routePush(request, url.pathname);
    if (push) return push;
    // Anything else, and every route of a couple that was never created, is answered from
    // memory: no storage is touched.
    return errorResponse('not_found');
  }

  /** The pairing routes of spec 5.2, or null when the request is not one of them. */
  private routePairing(request: Request, pathname: string): Promise<Response> | null {
    // ['', 'v1', 'spaces', {c}, ...rest]
    const rest = pathname.split('/').slice(4);
    const method = request.method;
    if (rest[0] === 'invite' && rest.length === 1) {
      return method === 'PUT' ? this.putInvite(request) : null;
    }
    if (rest[0] !== 'joins') return null;
    if (rest.length === 1) return method === 'POST' ? this.postJoin(request) : null;
    const joinId = rest[1];
    if (rest.length === 2) return method === 'GET' ? this.getJoin(request, joinId) : null;
    if (rest.length !== 3) return null;
    if (method === 'DELETE' && rest[2] === 'welcome') return this.deleteWelcome(request, joinId);
    if (method !== 'POST') return null;
    switch (rest[2]) {
      case 'decision':
        return this.decision(request, joinId);
      case 'confirm':
        return this.confirm(request, joinId);
      case 'finalize':
        return this.finalize(request, joinId);
      case 'abort':
        return this.abort(request, joinId);
      default:
        return null;
    }
  }

  /** The answer for a couple with no live space: `gone` if it left, else `not_found`. */
  private ended(): Response {
    return errorResponse(this.tombstoned ? 'gone' : 'not_found');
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
    if (!this.created) return fail(this.ended());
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
    if (!this.created) return this.ended();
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
    // A socket that outlived its space (the tables are gone) has nothing to talk to.
    if (!this.created) return this.reject(ws, this.tombstoned ? 'gone' : 'not_found');
    if (!attachment) return this.reject(ws, 'unauthenticated');
    if (!attachment.authed) {
      if (typeof message !== 'string' || message.length > HELLO_FRAME_MAX) {
        return this.reject(ws, 'bad_request');
      }
      return this.hello(ws, attachment, message);
    }
    // Authenticated: `put` and `hint`. Binary frames and unknown `t` are ignored.
    if (typeof message !== 'string') return;
    await this.authedFrame(ws, attachment, message);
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
    // The inviter learns of a join it missed while it was away.
    if (Number(device.slot) === 0) this.resendPairing(ws, t);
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

  /** A frame from an authenticated phone: `put` or `hint`. */
  private authedFrame(ws: WebSocket, at: AuthedAttachment, message: string): void | Promise<void> {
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
    if (frame.t === 'hint') return this.hint(ws, at, t);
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
  // Pairing (spec 5.2 and 6.2, design "Join state table"). One join per invite. Every handler
  // reads its body and authenticates first (the only awaits), then checks the state and writes
  // with no await in between, so the object serializes every transition. A refused or repeated
  // call writes nothing.
  // ---------------------------------------------------------------------------------------

  /** The join of the current invite (or the one with this id), with its status as of `t`. */
  private loadJoin(t: number, id?: Uint8Array): JoinRow | null {
    const row =
      id === undefined
        ? this.sql('SELECT * FROM joins LIMIT 1')[0]
        : this.sql('SELECT * FROM joins WHERE join_id = ?', ab(id))[0];
    if (!row) return null;
    const optional = (value: unknown): Uint8Array | null =>
      value === null ? null : bytesOf(value);
    const stored = String(row.status) as JoinStatus;
    const late = (stored === 'pending' || stored === 'approved') && Number(row.expires_at) <= t;
    return {
      id: bytesOf(row.join_id),
      status: late ? 'expired' : stored,
      dr: bytesOf(row.dr_joiner),
      nameNonce: bytesOf(row.name_nonce),
      nameCt: bytesOf(row.name_ct),
      mac: bytesOf(row.mac),
      sigJoin: bytesOf(row.sig_join),
      welcome: optional(row.welcome),
      welcomeSig: optional(row.welcome_sig),
      decisionHash: optional(row.decision_hash),
      confirm: optional(row.confirm),
      extra: row.extra === null ? null : String(row.extra),
    };
  }

  /** The join fields as the relay sends them to the inviter (spec 5.1). */
  private joinFields(join: JoinRow): Record<string, string> {
    return {
      join_id: b64u(join.id),
      DR_joiner: b64u(join.dr),
      name_nonce: b64u(join.nameNonce),
      name_ct: b64u(join.nameCt),
      mac: b64u(join.mac),
      sig_join: b64u(join.sigJoin),
    };
  }

  /** Send a frame to every authenticated socket of the inviter (slot 0). */
  private sendToInviter(frame: Record<string, unknown>): void {
    const inviter = this.sql('SELECT device_id FROM devices WHERE slot = 0')[0];
    if (!inviter) return;
    const id = b64u(bytesOf(inviter.device_id));
    const text = JSON.stringify(frame);
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.attachmentOf(ws);
      if (attachment?.authed && attachment.deviceId === id) ws.send(text);
    }
  }

  /** After `ready` and catch-up: what the inviter missed while it was away. */
  private resendPairing(ws: WebSocket, t: number): void {
    const join = this.loadJoin(t);
    if (!join || (join.status !== 'pending' && join.status !== 'approved')) return;
    ws.send(JSON.stringify({ t: 'join_request', ...this.joinFields(join) }));
    if (join.confirm) {
      ws.send(
        JSON.stringify({
          t: 'join_confirm',
          join_id: b64u(join.id),
          confirm: b64u(join.confirm),
        }),
      );
    }
    if (join.extra) ws.send(JSON.stringify({ t: 'join_extra', ...JSON.parse(join.extra) }));
  }

  /** The check of an inviter-only call: a valid SIG_HTTP over the body, from the slot 0 device. */
  private async authenticateInviter(request: Request, body: Uint8Array): Promise<Response | null> {
    const auth = await this.authenticateHttp(request, body);
    if (!auth.ok) return auth.response;
    return auth.device.slot === 0 ? null : errorResponse('forbidden');
  }

  /**
   * The join a joiner call names, when the `jt` header opens the invite it belongs to. Anything
   * else (no token, a wrong one, no such join) is the same `null`, so the answer is not_found for
   * all of them. Join calls do not count wrong tokens: the join id is a 128-bit secret, so there
   * is nothing to guess, and counting would let anyone who sees a call kill a live pairing.
   */
  private authenticateJoiner(request: Request, id: Uint8Array, t: number): JoinRow | null {
    const header = request.headers.get('jt');
    const jt = header ? fromB64u(header) : null;
    const join = this.loadJoin(t, id);
    const invite = this.sql('SELECT verifier FROM invite WHERE id = 1')[0];
    if (!jt || jt.length !== 32 || !join || !invite) return null;
    return sameBytes(verifierOf(jt), bytesOf(invite.verifier)) ? join : null;
  }

  /** `PUT /spaces/{c}/invite`: a new QR kills the old one. */
  private async putInvite(request: Request): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const denied = await this.authenticateInviter(request, raw);
    if (denied) return denied;

    const body = parseJsonObject(raw);
    const verifier = body ? bytesField(body, 'verifier', 32) : null;
    const expires = body && typeof body.expires_at === 'string' ? parseU64(body.expires_at) : null;
    const t = now();
    if (
      !body ||
      !verifier ||
      body.kind !== 1 ||
      expires === null ||
      expires > BigInt(t + INVITE_MAX_TTL)
    ) {
      return errorResponse('bad_request');
    }

    // No await from here to the end.
    const space = this.sql('SELECT paired_at FROM space WHERE id = 1')[0];
    if (!space || space.paired_at !== null) return errorResponse('quota_full');
    const join = this.loadJoin(t);
    if (join && (join.status === 'pending' || join.status === 'approved')) {
      return errorResponse('used');
    }
    const invite = this.sql('SELECT verifier FROM invite WHERE id = 1')[0];
    if (invite && sameBytes(bytesOf(invite.verifier), verifier)) {
      // The same secret again. With no join it is a repeat of the same call (a lost response or a
      // replay) and changes nothing, so it cannot clear a burned invite. After a join the secret is
      // spent: one `s` serves one join.
      return join ? errorResponse('used') : jsonResponse({});
    }
    this.ctx.storage.transactionSync(() => {
      this.sql(
        `INSERT INTO invite (id, verifier, kind, expires_at, wrong_tokens, burned)
         VALUES (1, ?, 1, ?, 0, 0)
         ON CONFLICT(id) DO UPDATE SET verifier = excluded.verifier, kind = excluded.kind,
           expires_at = excluded.expires_at, wrong_tokens = 0, burned = 0`,
        ab(verifier),
        Number(expires),
      );
      // Every join left is over (aborted or expired) and belongs to the invite that just died.
      this.sql('DELETE FROM joins');
    });
    // The unused invite is deleted when it expires.
    await this.scheduleAlarm(Number(expires));
    return jsonResponse({});
  }

  /** `POST /spaces/{c}/joins`: the joiner's request, authenticated by `jt` in the body. */
  private async postJoin(request: Request): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const body = parseJsonObject(raw);
    const jt = body ? bytesField(body, 'jt', 32) : null;
    if (!body || !jt) return errorResponse('bad_request');

    // The couple may have left while the body was read. No await up to the alarm at the end.
    if (!this.created) return this.ended();
    const t = now();
    const invite = this.sql(
      'SELECT verifier, expires_at, wrong_tokens, burned FROM invite WHERE id = 1',
    )[0];
    if (!invite) return errorResponse('not_found');
    if (Number(invite.burned) !== 0) return errorResponse('rate_limited');
    if (!sameBytes(verifierOf(jt), bytesOf(invite.verifier))) {
      const wrong = Number(invite.wrong_tokens) + 1;
      const burn = wrong >= WRONG_INVITE_TOKENS;
      this.sql('UPDATE invite SET wrong_tokens = ?, burned = ? WHERE id = 1', wrong, burn ? 1 : 0);
      return errorResponse(burn ? 'rate_limited' : 'not_found');
    }

    // The relay checks the shape of the join and nothing else; the phones check the MAC.
    const dr = bytesField(body, 'DR_joiner', DR_LEN);
    const nameNonce = bytesField(body, 'name_nonce', 24);
    const nameCt = bytesField(body, 'name_ct', 16, NAME_CT_MAX);
    const mac = bytesField(body, 'mac', 32);
    const sigJoin = bytesField(body, 'sig_join', 64);
    const parsed = dr ? parseDr(dr) : null;
    if (
      !dr ||
      !nameNonce ||
      !nameCt ||
      !mac ||
      !sigJoin ||
      !parsed ||
      parsed.slot !== 1 ||
      !sameBytes(parsed.deviceId, deviceIdOf(parsed.signPk))
    ) {
      return errorResponse('bad_request');
    }

    const existing = this.loadJoin(t);
    // The same join again (the joiner never saw the 202): the same answer, no second delivery.
    if (
      existing &&
      sameBytes(existing.dr, dr) &&
      sameBytes(existing.nameNonce, nameNonce) &&
      sameBytes(existing.nameCt, nameCt) &&
      sameBytes(existing.mac, mac) &&
      sameBytes(existing.sigJoin, sigJoin)
    ) {
      return jsonResponse({ join_id: b64u(existing.id) }, 202);
    }
    // One device per slot and one key per device: a key the space already holds cannot join.
    if (
      this.sql('SELECT 1 AS found FROM devices WHERE device_id = ?', ab(parsed.deviceId)).length
    ) {
      return errorResponse('bad_request');
    }

    if (existing) {
      // Anyone who sends a valid token and a valid-looking join knows the secret. The inviter is
      // told, now if it is connected and after its next `ready` otherwise (the first such join
      // is kept for that), and the join is refused.
      const fields = {
        join_id: b64u(existing.id),
        DR_joiner: b64u(dr),
        name_nonce: b64u(nameNonce),
        name_ct: b64u(nameCt),
        mac: b64u(mac),
        sig_join: b64u(sigJoin),
      };
      if (
        existing.extra === null &&
        (existing.status === 'pending' || existing.status === 'approved')
      ) {
        this.sql(
          'UPDATE joins SET extra = ? WHERE join_id = ?',
          JSON.stringify(fields),
          ab(existing.id),
        );
      }
      this.sendToInviter({ t: 'join_extra', ...fields });
      return errorResponse('used');
    }
    if (Number(invite.expires_at) <= t) return errorResponse('expired');

    const id = crypto.getRandomValues(new Uint8Array(16));
    const expiresAt = t + JOIN_TTL;
    this.sql(
      `INSERT INTO joins (join_id, status, dr_joiner, name_nonce, name_ct, mac, sig_join,
         created_at, expires_at) VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
      ab(id),
      ab(dr),
      ab(nameNonce),
      ab(nameCt),
      ab(mac),
      ab(sigJoin),
      t,
      expiresAt,
    );
    this.sendToInviter({
      t: 'join_request',
      join_id: b64u(id),
      DR_joiner: b64u(dr),
      name_nonce: b64u(nameNonce),
      name_ct: b64u(nameCt),
      mac: b64u(mac),
      sig_join: b64u(sigJoin),
    });
    // The invite had a deadline of its own and the join replaces it with a later one, so the
    // alarm is pointed at the earliest of what is left, not just moved earlier.
    await this.rearm();
    return jsonResponse({ join_id: b64u(id) }, 202);
  }

  /** `GET /spaces/{c}/joins/{j}`: the joiner's poll. */
  private async getJoin(request: Request, text: string | undefined): Promise<Response> {
    if (!this.created) return this.ended();
    const id = parseJoinId(text);
    if (!id) return errorResponse('bad_request');
    const join = this.authenticateJoiner(request, id, now());
    if (!join) return errorResponse('not_found');
    const inviter = this.sql('SELECT device_id FROM devices WHERE slot = 0')[0];
    if (join.status === 'approved' && join.welcome && join.welcomeSig && inviter) {
      // inviter_id rides with the welcome: the joiner needs it to rebuild AAD_WELCOME.
      return jsonResponse({
        status: 'approved',
        welcome: b64u(join.welcome),
        welcome_sig: b64u(join.welcomeSig),
        inviter_id: b64u(bytesOf(inviter.device_id)),
      });
    }
    return jsonResponse({ status: join.status });
  }

  /** `DELETE /spaces/{c}/joins/{j}/welcome`: the joiner has the welcome and asks for it gone. */
  private async deleteWelcome(request: Request, text: string | undefined): Promise<Response> {
    if (!this.created) return this.ended();
    const id = parseJoinId(text);
    if (!id) return errorResponse('bad_request');
    const join = this.authenticateJoiner(request, id, now());
    if (!join) return errorResponse('not_found');
    if (join.welcome || join.welcomeSig) {
      this.sql('UPDATE joins SET welcome = NULL, welcome_sig = NULL WHERE join_id = ?', ab(id));
    }
    return jsonResponse({});
  }

  /** `POST /spaces/{c}/joins/{j}/decision`: the inviter's Allow or Deny. */
  private async decision(request: Request, text: string | undefined): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, DECISION_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const denied = await this.authenticateInviter(request, raw);
    if (denied) return denied;

    const id = parseJoinId(text);
    const body = parseJsonObject(raw);
    if (!id || !body || typeof body.approve !== 'boolean') return errorResponse('bad_request');
    let welcome: Uint8Array | null = null;
    let welcomeSig: Uint8Array | null = null;
    if (body.approve) {
      welcome = bytesField(body, 'welcome', 1, WELCOME_MAX);
      welcomeSig = bytesField(body, 'welcome_sig', 64);
      if (!welcome || !welcomeSig) {
        // A welcome that decodes but is too long is too_large; anything else is malformed.
        const longer =
          typeof body.welcome === 'string' && (fromB64u(body.welcome)?.length ?? 0) > WELCOME_MAX;
        return errorResponse(longer ? 'too_large' : 'bad_request');
      }
    }

    // No await from here to the end.
    const join = this.loadJoin(now(), id);
    if (!join) return errorResponse('not_found');
    switch (join.status) {
      case 'aborted':
        return errorResponse('pair_aborted');
      case 'expired':
        return errorResponse('expired');
      case 'final':
        return errorResponse('used');
      case 'approved': {
        // The same approval again is a repeat; anything else would replace the welcome.
        const same =
          welcome && welcomeSig && join.decisionHash
            ? sameBytes(sha256(welcome, welcomeSig), join.decisionHash)
            : false;
        return same ? jsonResponse({}) : errorResponse('used');
      }
      case 'pending':
        break;
    }
    if (welcome && welcomeSig) {
      this.sql(
        `UPDATE joins SET status = 'approved', welcome = ?, welcome_sig = ?, decision_hash = ?
         WHERE join_id = ?`,
        ab(welcome),
        ab(welcomeSig),
        ab(sha256(welcome, welcomeSig)),
        ab(id),
      );
    } else {
      this.sql(
        `UPDATE joins SET status = 'aborted', welcome = NULL, welcome_sig = NULL WHERE join_id = ?`,
        ab(id),
      );
    }
    return jsonResponse({});
  }

  /** `POST /spaces/{c}/joins/{j}/confirm`: the joiner's CONFIRM, forwarded to the inviter. */
  private async confirm(request: Request, text: string | undefined): Promise<Response> {
    if (!this.created) return this.ended();
    const id = parseJoinId(text);
    if (!id) return errorResponse('bad_request');
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');

    // The couple may have left while the body was read. No await from here to the end.
    if (!this.created) return this.ended();
    const join = this.authenticateJoiner(request, id, now());
    if (!join) return errorResponse('not_found');
    const body = parseJsonObject(raw);
    const confirm = body ? bytesField(body, 'confirm', 32) : null;
    if (!confirm) return errorResponse('bad_request');
    switch (join.status) {
      case 'pending':
        return errorResponse('forbidden');
      case 'aborted':
        return errorResponse('pair_aborted');
      case 'expired':
        return errorResponse('expired');
      case 'approved':
      case 'final':
        break;
    }
    if (join.confirm) {
      // The first CONFIRM stays. The same one again is a retry; a different one is refused.
      return sameBytes(join.confirm, confirm) ? jsonResponse({}) : errorResponse('used');
    }
    if (join.status === 'final') return errorResponse('used');
    this.sql('UPDATE joins SET confirm = ? WHERE join_id = ?', ab(confirm), ab(id));
    this.sendToInviter({ t: 'join_confirm', join_id: b64u(id), confirm: b64u(confirm) });
    return jsonResponse({});
  }

  /** `POST /spaces/{c}/joins/{j}/finalize`: the human tapped Yes; the joiner is registered. */
  private async finalize(request: Request, text: string | undefined): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const denied = await this.authenticateInviter(request, raw);
    if (denied) return denied;
    const id = parseJoinId(text);
    if (!id) return errorResponse('bad_request');

    // No await from here to the end.
    const t = now();
    const join = this.loadJoin(t, id);
    if (!join) return errorResponse('not_found');
    switch (join.status) {
      case 'pending':
        return errorResponse('forbidden');
      case 'aborted':
        return errorResponse('pair_aborted');
      case 'expired':
        return errorResponse('expired');
      case 'final':
        return jsonResponse({});
      case 'approved':
        break;
    }
    const dr = parseDr(join.dr);
    if (!dr) return errorResponse('bad_request');
    // One device per slot (and one key per device): refuse before writing anything.
    const taken = this.sql(
      'SELECT 1 AS found FROM devices WHERE slot = 1 OR device_id = ?',
      ab(dr.deviceId),
    );
    if (taken.length > 0) return errorResponse('exists');
    this.ctx.storage.transactionSync(() => {
      this.sql(
        `INSERT INTO devices (slot, device_id, sign_pk, dr, last_counter, registered_at)
         VALUES (1, ?, ?, ?, 0, ?)`,
        ab(dr.deviceId),
        ab(dr.signPk),
        ab(join.dr),
        t,
      );
      // Paired: the unpaired quota no longer applies.
      this.sql('UPDATE space SET paired_at = ? WHERE id = 1', t);
      this.sql(
        `UPDATE joins SET status = 'final', welcome = NULL, welcome_sig = NULL WHERE join_id = ?`,
        ab(id),
      );
    });
    return jsonResponse({});
  }

  /** `POST /spaces/{c}/joins/{j}/abort`: the inviter gives up; the welcome is deleted. */
  private async abort(request: Request, text: string | undefined): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const denied = await this.authenticateInviter(request, raw);
    if (denied) return denied;
    const id = parseJoinId(text);
    if (!id) return errorResponse('bad_request');

    // No await from here to the end.
    const join = this.loadJoin(now(), id);
    if (!join) return errorResponse('not_found');
    switch (join.status) {
      case 'expired':
        return errorResponse('expired');
      case 'final':
        return errorResponse('used');
      case 'aborted':
        return jsonResponse({});
      case 'pending':
      case 'approved':
        break;
    }
    this.sql(
      `UPDATE joins SET status = 'aborted', welcome = NULL, welcome_sig = NULL WHERE join_id = ?`,
      ab(id),
    );
    return jsonResponse({});
  }

  // ---------------------------------------------------------------------------------------
  // Push (spec 5.1 hint, 5.2 push token, 5.4 quiet hours, design decision D6). The relay sends
  // one generic push through `PushSender` and nothing from the space. Everything that limits it is
  // a SQLite row: the push budget, the interval between a phone's hints, the pending flag of a held
  // push and the quiet range. The one exception is the interval of a hint that reaches a connected
  // partner, which sits in the socket attachment so that it writes nothing.
  //
  // Order on the push path, and why: every check that can say no is a read, and the first write
  // comes last. The budget is read first, so a hint over the budget writes zero rows, however fast
  // it is repeated (docs/research/05-relay-cost-probe.md).
  // ---------------------------------------------------------------------------------------

  /** The push routes of spec 5.2, or null when the request is not one of them. */
  private routePush(request: Request, pathname: string): Promise<Response> | null {
    // ['', 'v1', 'spaces', {c}, 'devices', 'me', 'push']
    const rest = pathname.split('/').slice(4);
    if (rest.length !== 3 || rest[0] !== 'devices' || rest[1] !== 'me' || rest[2] !== 'push') {
      return null;
    }
    if (request.method === 'PUT') return this.putPush(request);
    if (request.method === 'DELETE') return this.deletePush(request);
    return null;
  }

  /** `PUT /spaces/{c}/devices/me/push`: this device's token and quiet range. */
  private async putPush(request: Request): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const auth = await this.authenticateHttp(request, raw);
    if (!auth.ok) return auth.response;
    const registration = parseRegistration(parseJsonObject(raw));
    if (!registration) return errorResponse('bad_request');

    // No await up to the alarm at the end.
    const t = now();
    const id = ab(auth.device.deviceId);
    const { platform, token, quiet } = registration;
    const row = this.sql('SELECT * FROM push WHERE device_id = ?', id)[0];
    const same =
      row !== undefined &&
      row.platform === platform &&
      row.token === token &&
      Number(row.quiet_enabled) === (quiet.enabled ? 1 : 0) &&
      Number(row.quiet_start) === quiet.start &&
      Number(row.quiet_end) === quiet.end;
    if (same) return jsonResponse({});

    // A held push follows the new range: it waits for the new end, or goes at once if the phone is
    // no longer in quiet hours (the zone or daylight saving changed, or quiet hours were switched
    // off). The alarm below does the sending.
    let flushAt = 0;
    if (row !== undefined && Number(row.pending) === 1) {
      const stillQuiet = quiet.enabled && inQuietRange(minuteOfDay(t), quiet.start, quiet.end);
      flushAt = stillQuiet ? nextRangeEnd(t, quiet.end) : t;
    }
    this.ctx.storage.transactionSync(() => {
      this.sql(
        `INSERT INTO push (device_id, platform, token, quiet_enabled, quiet_start, quiet_end)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET platform = excluded.platform, token = excluded.token,
           quiet_enabled = excluded.quiet_enabled, quiet_start = excluded.quiet_start,
           quiet_end = excluded.quiet_end`,
        id,
        platform,
        token,
        quiet.enabled ? 1 : 0,
        quiet.start,
        quiet.end,
      );
      if (flushAt !== 0) this.sql('UPDATE push SET flush_at = ? WHERE device_id = ?', flushAt, id);
    });
    if (flushAt !== 0) await this.scheduleAlarm(flushAt);
    return jsonResponse({});
  }

  /** `DELETE /spaces/{c}/devices/me/push`: forget this device's token, and any push held for it. */
  private async deletePush(request: Request): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const auth = await this.authenticateHttp(request, raw);
    if (!auth.ok) return auth.response;
    this.sql('DELETE FROM push WHERE device_id = ?', ab(auth.device.deviceId));
    return jsonResponse({});
  }

  /**
   * A `hint` from an authenticated phone: tell the other phone the sender made its move. A partner
   * with a live socket gets `{"t":"hint","ts"}` at once and no push is sent. Otherwise one generic
   * push goes out, unless the partner is in quiet hours (then it is held). A hint that is too soon,
   * over the budget or pointless is dropped without a word.
   */
  private async hint(ws: WebSocket, at: AuthedAttachment, t: number): Promise<void> {
    // The first interval check is the attachment: a phone that floods hints costs no storage read.
    if (at.lastHint !== undefined && t >= at.lastHint && t - at.lastHint < HINT_MIN_INTERVAL) {
      return;
    }
    ws.serializeAttachment({ ...at, lastHint: t } satisfies Attachment);
    const frame = JSON.stringify({ t: 'hint', ts: String(t) });
    let delivered = false;
    for (const other of this.ctx.getWebSockets()) {
      const attachment = this.attachmentOf(other);
      if (attachment?.authed && attachment.deviceId !== at.deviceId) {
        other.send(frame);
        delivered = true;
      }
    }
    if (!delivered) await this.pushHint(at.deviceId, t);
  }

  /** The partner is not connected: hold or send one push for a hint from `senderId`. */
  private async pushHint(senderId: string, t: number): Promise<void> {
    const sender = fromB64u(senderId);
    if (!sender) return;
    const target = this.sql(
      'SELECT device_id, token, quiet_enabled, quiet_start, quiet_end, pending FROM push WHERE device_id != ?',
      ab(sender),
    )[0];
    // Nobody to push to: no partner yet, or the partner never registered a token.
    if (!target) return;
    // Reads only up to the first write. The budget comes first.
    const budget = this.pushBudget(t);
    if (!budget.open) return;
    // One pending flag per phone: a second hint while one is held changes nothing.
    if (Number(target.pending) === 1) return;
    const key = `last_hint:${senderId}`;
    const last = this.sql('SELECT value FROM counters WHERE name = ?', key)[0];
    if (last && t >= Number(last.value) && t - Number(last.value) < HINT_MIN_INTERVAL) return;

    const deviceId = bytesOf(target.device_id);
    if (this.isQuiet(target, t)) {
      const flushAt = nextRangeEnd(t, Number(target.quiet_end));
      this.ctx.storage.transactionSync(() => {
        this.sql(
          'UPDATE push SET pending = 1, flush_at = ? WHERE device_id = ?',
          flushAt,
          ab(deviceId),
        );
        this.setCounter(key, t);
      });
      await this.scheduleAlarm(flushAt);
      return;
    }
    // The budget and the interval are written before the send, so a hint that arrives while the
    // provider is slow already sees them.
    this.ctx.storage.transactionSync(() => {
      this.spendPush(t, budget.fresh);
      this.setCounter(key, t);
    });
    await this.sendPushes([{ deviceId, token: String(target.token) }]);
  }

  /** Whether a push row's quiet hours cover `t`. */
  private isQuiet(row: Record<string, SqlValue>, t: number): boolean {
    return (
      Number(row.quiet_enabled) === 1 &&
      inQuietRange(minuteOfDay(t), Number(row.quiet_start), Number(row.quiet_end))
    );
  }

  /**
   * Where the push budget stands at `t`: whether one more push fits, and whether that push would
   * open a new window. A window opens at its first push and lasts PUSH_BUDGET_WINDOW; it holds
   * PUSH_BUDGET pushes. Two reads, no write.
   */
  private pushBudget(t: number): { open: boolean; fresh: boolean } {
    const values = new Map<string, number>();
    for (const row of this.sql(
      "SELECT name, value FROM counters WHERE name IN ('push_window', 'push_count')",
    )) {
      values.set(String(row.name), Number(row.value));
    }
    const opened = values.get('push_window');
    if (opened === undefined || t - opened >= PUSH_BUDGET_WINDOW)
      return { open: true, fresh: true };
    return { open: (values.get('push_count') ?? 0) < PUSH_BUDGET, fresh: false };
  }

  /** Count one push against the budget. `fresh` opens a new window. */
  private spendPush(t: number, fresh: boolean): void {
    if (fresh) {
      this.setCounter('push_window', t);
      this.setCounter('push_count', 1);
    } else {
      this.addToCounter('push_count', 1);
    }
  }

  /** Whether an authenticated socket of this device (base64url id) is open. */
  private isConnected(deviceId: Uint8Array): boolean {
    const id = b64u(deviceId);
    return this.ctx.getWebSockets().some((ws) => {
      const attachment = this.attachmentOf(ws);
      return attachment?.authed === true && attachment.deviceId === id;
    });
  }

  /** Forget a token, but only if it is still the one that was used. */
  private dropToken(deviceId: Uint8Array, token: string): void {
    this.sql('DELETE FROM push WHERE device_id = ? AND token = ?', ab(deviceId), token);
  }

  /**
   * Hand pushes (already counted against the budget) to the provider. A provider that cannot be
   * reached costs the push, not the call. A message the provider accepted gets a ticket row, read
   * again after PUSH_RECEIPT_DELAY; one it refused as `DeviceNotRegistered` loses its token now.
   */
  private async sendPushes(targets: Array<{ deviceId: Uint8Array; token: string }>): Promise<void> {
    let answers: PushReceipt[];
    try {
      answers = await pushSender().send(targets.map((target) => pushMessage(target.token)));
    } catch {
      console.warn('push send failed');
      return;
    }
    // The provider took its time, and the couple may have left meanwhile: nothing to record.
    if (!this.created) return;
    const t = now();
    const due = t + PUSH_RECEIPT_DELAY;
    let tickets = 0;
    this.ctx.storage.transactionSync(() => {
      targets.forEach((target, i) => {
        const answer = answers[i];
        if (!answer) return;
        if (answer.status === 'ok') {
          this.sql(
            'INSERT OR REPLACE INTO push_tickets (ticket, device_id, token, created_at, due_at) VALUES (?, ?, ?, ?, ?)',
            answer.id,
            ab(target.deviceId),
            target.token,
            t,
            due,
          );
          tickets++;
        } else if (answer.error === 'DeviceNotRegistered') {
          this.dropToken(target.deviceId, target.token);
        }
      });
    });
    if (tickets > 0) await this.scheduleAlarm(due);
  }

  /** The alarm's push work: flush the pushes held until the end of quiet hours, then read receipts. */
  private async runPush(t: number): Promise<void> {
    const targets: Array<{ deviceId: Uint8Array; token: string }> = [];
    this.ctx.storage.transactionSync(() => {
      for (const row of this.sql(
        `SELECT device_id, token, quiet_enabled, quiet_start, quiet_end FROM push
         WHERE pending = 1 AND flush_at <= ?`,
        t,
      )) {
        const deviceId = bytesOf(row.device_id);
        if (this.isQuiet(row, t)) {
          // The range moved while the push waited: it waits for the new end.
          this.sql(
            'UPDATE push SET flush_at = ? WHERE device_id = ?',
            nextRangeEnd(t, Number(row.quiet_end)),
            ab(deviceId),
          );
          continue;
        }
        this.sql('UPDATE push SET pending = 0, flush_at = 0 WHERE device_id = ?', ab(deviceId));
        // A phone that is connected now needs no push, and one over the budget gets none.
        if (this.isConnected(deviceId)) continue;
        const budget = this.pushBudget(t);
        if (!budget.open) continue;
        this.spendPush(t, budget.fresh);
        targets.push({ deviceId, token: String(row.token) });
      }
    });
    if (targets.length > 0) await this.sendPushes(targets);
    await this.readReceipts(t);
  }

  /**
   * Ask the provider about every ticket that is due. A `DeviceNotRegistered` receipt deletes that
   * token. A ticket without a receipt yet (or a provider that is down) is asked about again after
   * PUSH_RECEIPT_DELAY, and dropped once it is PUSH_RECEIPT_TTL old.
   */
  private async readReceipts(t: number): Promise<void> {
    for (;;) {
      // The couple may have left during an earlier round.
      if (!this.created) return;
      const due = this.sql(
        'SELECT ticket, device_id, token, created_at FROM push_tickets WHERE due_at <= ? ORDER BY due_at LIMIT ?',
        t,
        PUSH_RECEIPT_BATCH,
      );
      if (due.length === 0) return;
      let receipts: Map<string, PushReceipt> | null = null;
      try {
        receipts = await pushSender().receipts(due.map((row) => String(row.ticket)));
      } catch {
        console.warn('push receipts failed');
      }
      this.ctx.storage.transactionSync(() => {
        for (const row of due) {
          const ticket = String(row.ticket);
          const receipt = receipts?.get(ticket);
          if (receipt?.status === 'error' && receipt.error === 'DeviceNotRegistered') {
            this.dropToken(bytesOf(row.device_id), String(row.token));
          }
          if (receipt || t - Number(row.created_at) >= PUSH_RECEIPT_TTL) {
            this.sql('DELETE FROM push_tickets WHERE ticket = ?', ticket);
          } else {
            this.sql(
              'UPDATE push_tickets SET due_at = ? WHERE ticket = ?',
              t + PUSH_RECEIPT_DELAY,
              ticket,
            );
          }
        }
      });
      // Every due ticket was deleted or moved later, so the next read finds new ones or none.
      if (receipts === null) return;
    }
  }

  // ---------------------------------------------------------------------------------------
  // Leave, tombstone and expiry (spec 5.2, 5.3). A leave drops every table but `tombstone`, which
  // keeps the couple, the time, the leaver and the signature that proves it. An expiry drops all
  // of them, so a space whose time is up leaves the same nothing a never-created couple has.
  // DROP TABLE frees whole pages: it writes no row per op, however long the log is.
  // ---------------------------------------------------------------------------------------

  /** `DELETE /spaces/{c}`: a registered device ends the space, with a signature a partner can check. */
  private async leave(request: Request): Promise<Response> {
    if (!this.created) return this.ended();
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    const auth = await this.authenticateHttp(request, raw);
    if (!auth.ok) return auth.response;
    const body = parseJsonObject(raw);
    const deletedAt =
      body && typeof body.deleted_at === 'string' ? parseU64(body.deleted_at) : null;
    const leaveSig = body ? bytesField(body, 'leave_sig', 64) : null;
    if (deletedAt === null || !leaveSig) return errorResponse('bad_request');

    // Another call may have ended the space while the body was read. No await from here to the
    // end of the transaction.
    if (!this.created) return this.ended();
    const t = now();
    // The tombstone lives TOMBSTONE_TTL from the time the leaver signed, so a time far ahead
    // would keep it for ever. A time in the past is the leaver's own loss.
    if (deletedAt > BigInt(t + CLOCK_SKEW_MAX)) return errorResponse('bad_request');
    const space = this.sql('SELECT couple_id FROM space WHERE id = 1')[0];
    if (!space) return errorResponse('not_found');
    const coupleId = bytesOf(space.couple_id);
    if (!verifyStrict(leaveSig, sigLeaveInput(coupleId, deletedAt), auth.device.signPk)) {
      return errorResponse('forbidden');
    }

    this.ctx.storage.transactionSync(() => {
      this.dropTables('tombstone');
      this.sql(
        'INSERT INTO tombstone (id, couple_id, deleted_at, device_id, leave_sig) VALUES (1, ?, ?, ?, ?)',
        ab(coupleId),
        Number(deletedAt),
        ab(auth.device.deviceId),
        ab(leaveSig),
      );
    });
    this.created = false;
    this.tombstoned = true;
    // Every connected phone is told, then every socket is closed, the silent ones included.
    this.closeSockets(JSON.stringify({ t: 'space_deleted', deleted_at: String(deletedAt) }));
    await this.setAlarmTo(Number(deletedAt) + TOMBSTONE_TTL);
    return jsonResponse({});
  }

  /** `GET /spaces/{c}/tombstone`: public. Not found for a live space, an unknown one or an old tombstone. */
  private getTombstone(): Response {
    if (!this.tombstoned) return errorResponse('not_found');
    const row = this.sql('SELECT couple_id, deleted_at, device_id, leave_sig FROM tombstone')[0];
    // Past its life it is not served even if the alarm has not run yet.
    if (!row || Number(row.deleted_at) + TOMBSTONE_TTL <= now()) return errorResponse('not_found');
    return jsonResponse({
      couple_id: b64u(bytesOf(row.couple_id)),
      deleted_at: String(row.deleted_at),
      device_id: b64u(bytesOf(row.device_id)),
      leave_sig: b64u(bytesOf(row.leave_sig)),
    });
  }

  /** Drop every table of this schema except `keep`. One transaction with whatever else the caller writes. */
  private dropTables(keep?: string): void {
    for (const name of TABLES) {
      if (name !== keep) this.sql(`DROP TABLE IF EXISTS ${name}`);
    }
  }

  /** Send `frame` (if any) to every authenticated socket, then close every socket. */
  private closeSockets(frame?: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        if (frame !== undefined && this.attachmentOf(ws)?.authed) ws.send(frame);
        ws.close(1000, 'space ended');
      } catch {
        // already closed
      }
    }
  }

  /** The space's time is up (unpaired day, or a year without activity): nothing is kept. */
  private endSpace(): void {
    this.ctx.storage.transactionSync(() => this.dropTables());
    this.created = false;
    this.tombstoned = false;
    this.closeSockets();
  }

  /** When the live space ends: its unpaired day, or the year after its last activity once paired. */
  private spaceEndsAt(): number | null {
    const row = this.sql(
      'SELECT paired_at, unpaired_expires_at, last_activity FROM space WHERE id = 1',
    )[0];
    if (!row) return null;
    return row.paired_at === null
      ? Number(row.unpaired_expires_at)
      : Number(row.last_activity) + INACTIVITY_TTL;
  }

  // ---------------------------------------------------------------------------------------
  // The single alarm. It always targets the earliest deadline of everything that needs one:
  // the hello deadline of an unauthenticated socket, the end of an unpaired day or of a year of
  // inactivity, the expiry of an unused invite, of a pending or approved join, the end of a
  // phone's quiet hours while a push is held for it, the next receipt check, and the end of a
  // tombstone. Calls only ever move it earlier (`scheduleAlarm`); the alarm itself, when it
  // fires, points itself at what is left (`setAlarmTo`). A deadline that moved later (activity
  // pushes the inactivity end out) is not written: the alarm fires early, finds nothing due and
  // waits again.
  // ---------------------------------------------------------------------------------------

  /** The earliest pending deadline after `after`, or null when nothing waits. */
  private nextDeadline(after: number): number | null {
    let earliest: number | null = null;
    const consider = (at: unknown): void => {
      if (at === null || at === undefined) return;
      const n = Number(at);
      if (n > after && (earliest === null || n < earliest)) earliest = n;
    };
    if (this.tombstoned) {
      const row = this.sql('SELECT deleted_at FROM tombstone')[0];
      if (row) consider(Number(row.deleted_at) + TOMBSTONE_TTL);
      return earliest;
    }
    if (!this.created) return null;
    consider(this.spaceEndsAt());
    // An invite with no join is cleaned up at its expiry; one with a join is what the joiner's
    // token is checked against until the space ends, so it has no deadline of its own.
    consider(
      this.sql(
        'SELECT expires_at AS at FROM invite WHERE expires_at > ? AND NOT EXISTS (SELECT 1 FROM joins)',
        after,
      )[0]?.at,
    );
    consider(
      this.sql(
        "SELECT MIN(expires_at) AS at FROM joins WHERE status IN ('pending', 'approved') AND expires_at > ?",
        after,
      )[0]?.at,
    );
    consider(
      this.sql('SELECT MIN(flush_at) AS at FROM push WHERE pending = 1 AND flush_at > ?', after)[0]
        ?.at,
    );
    consider(this.sql('SELECT MIN(due_at) AS at FROM push_tickets WHERE due_at > ?', after)[0]?.at);
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachmentOf(ws);
      if (a && !a.authed) consider(a.deadline);
    }
    return earliest;
  }

  /** Make sure the alarm fires no later than `at`. Never moves it later, writes only if needed. */
  private async scheduleAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }

  /** Point the alarm at exactly `at` (or remove it for null). Writes only when that changes it. */
  private async setAlarmTo(at: number | null): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (at === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current !== at) {
      await this.ctx.storage.setAlarm(at);
    }
  }

  /** Point the alarm at the earliest deadline there is, overdue ones included. */
  private async rearm(): Promise<void> {
    await this.setAlarmTo(this.nextDeadline(-1));
  }

  async alarm(): Promise<void> {
    const t = now();
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachmentOf(ws);
      if (a && !a.authed && a.deadline <= t) this.reject(ws, 'unauthenticated');
    }
    if (this.tombstoned) {
      const row = this.sql('SELECT deleted_at FROM tombstone')[0];
      if (!row || Number(row.deleted_at) + TOMBSTONE_TTL <= t) this.endSpace();
    } else if (this.created) {
      const endsAt = this.spaceEndsAt();
      if (endsAt !== null && endsAt <= t) {
        this.endSpace();
      } else {
        // A pending or approved join past JOIN_TTL expires and its welcome is deleted.
        this.sql(
          `UPDATE joins SET status = 'expired', welcome = NULL, welcome_sig = NULL
           WHERE status IN ('pending', 'approved') AND expires_at <= ?`,
          t,
        );
        this.sql(
          'DELETE FROM invite WHERE expires_at <= ? AND NOT EXISTS (SELECT 1 FROM joins)',
          t,
        );
        await this.runPush(t);
      }
    }
    // Point the alarm at what is left; with nothing left, the alarm that just ran is spent and
    // none stays set.
    await this.setAlarmTo(this.nextDeadline(t));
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

    // No await from here to the end of the writes: the check and the writes cannot interleave with
    // another call.
    // A couple that left stays taken until its tombstone ends.
    if (this.tombstoned) return errorResponse('exists');
    const t = now();
    if (this.created) {
      // A space whose time is up but whose alarm has not run yet is as good as gone.
      const endsAt = this.spaceEndsAt();
      if (endsAt === null || endsAt > t) return this.createAgain(coupleNonce, drBytes);
      this.endSpace();
    }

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
    // The unpaired day is the first deadline of a new space.
    await this.scheduleAlarm(expires);
    return this.createdResponse(expires);
  }

  /** A second create for an existing couple: 201 again for the same nonce and DR, else exists. */
  private createAgain(coupleNonce: Uint8Array, drBytes: Uint8Array): Response {
    const space = this.sql(
      'SELECT couple_nonce, unpaired_expires_at, paired_at FROM space WHERE id = 1',
    )[0];
    const device = this.sql('SELECT dr FROM devices WHERE slot = 0')[0];
    if (
      !space ||
      !device ||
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
