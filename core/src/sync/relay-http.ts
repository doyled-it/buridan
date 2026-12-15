import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { DecodeError, fromB64u } from './bytes';
import type { Tombstone } from './tombstone';
import type { RelayErrorCode, RelayFailure } from './ports';

// The HTTP half of the relay transport: the injected HTTP port, the relay configuration, the
// reader of untrusted responses and the mapping of relay refusals (sync protocol 5.2, app-runtime
// design 6.5). The relay is untrusted, so every response field is checked for type and exact
// length before it is used, and a malformed body rejects the whole call. Errors carry fixed
// strings: never a body, a key, a signature or a URL.

// ---- the HTTP port ----

/**
 * One HTTP request, made by the platform (`fetch` in the app, the Worker in the simulation).
 *
 * Contract: it rejects on a timeout (`timeoutMs`), on a response body over `maxResponseBytes`, on
 * any redirect (it never follows one) and on any network fault. It resolves with the status and
 * the whole body of every other response, error statuses included. The `Host` header is the one
 * the platform derives from `url`; the caller sets no `Host` of its own.
 */
export interface RelayHttp {
  request(r: {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    url: string;
    headers: Record<string, string>;
    body?: Uint8Array;
    timeoutMs: number;
    maxResponseBytes: number;
  }): Promise<{ status: number; body: Uint8Array }>;
}

/** A one-shot timer the transport needs (the socket's ping and reconnect, task 8). */
export interface Scheduler {
  /** Calls `fn` once after `ms`. The returned function cancels it. */
  after(ms: number, fn: () => void): () => void;
}

/** Per-request timeout (design 6.5). No automatic retry inside the transport. */
export const REQUEST_TIMEOUT_MS = 15000;
/** Response cap of every control call: the pairing calls and the tombstone. */
export const CONTROL_MAX_RESPONSE_BYTES = 64 * 1024;
/** Response cap of a call that carries an `ops` batch (1 MiB by the protocol, plus framing). */
export const OPS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Largest welcome blob the relay stores (relay `WELCOME_MAX`). */
const WELCOME_MAX_BYTES = 6144;
const ID_LEN = 16;
const SIG_LEN = 64;
const U64_MAX = 0xffffffffffffffffn;
const U64_RE = /^(0|[1-9][0-9]{0,19})$/;
const LIMIT_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const LIMITS_MAX_ENTRIES = 64;

// ---- errors ----

/**
 * Why a call rejected rather than returned a `RelayResult`.
 *
 * - `network`: the port rejected (timeout, redirect, oversized body, no network).
 * - `server`: a 5xx, which is a relay fault and not an answer.
 * - `protocol`: a body or status the protocol does not allow (malformed, a wrong length, an
 *   unknown error code, a non-JSON body).
 * - `bad_input`: the caller passed a field of the wrong size; nothing was sent.
 */
export type RelayTransportErrorKind = 'network' | 'server' | 'protocol' | 'bad_input';

export class RelayTransportError extends Error {
  readonly kind: RelayTransportErrorKind;
  constructor(kind: RelayTransportErrorKind) {
    super(`relay_${kind}`);
    this.name = 'RelayTransportError';
    this.kind = kind;
  }
}

const protocolError = (): RelayTransportError => new RelayTransportError('protocol');

// ---- configuration ----

export type RelayConfig = {
  /** `scheme://host[:port]`, no path, lowercase host, default port omitted. */
  baseUrl: string;
  /** The development entry: `http` is accepted. Never true for relay id 0. */
  allowInsecure: boolean;
};

export type RelayBase = {
  scheme: 'http' | 'https';
  /** `host[:port]` exactly as the platform will send it in the `Host` header. */
  host: string;
  /** `scheme://host`. */
  origin: string;
};

const BASE_RE =
  /^(https?):\/\/((?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)|(?:\[[0-9A-Fa-f:.]{2,45}\]))(?::([0-9]{1,5}))?\/?$/;

/** Parses `scheme://host[:port]` strictly, or null. A default port is dropped so the signed host is the sent host. */
export function parseRelayBase(url: unknown): RelayBase | null {
  if (typeof url !== 'string') return null;
  const m = BASE_RE.exec(url);
  if (m === null) return null;
  const scheme = m[1] === 'https' ? 'https' : 'http';
  let host = (m[2] as string).toLowerCase();
  if (m[3] !== undefined) {
    const port = Number(m[3]);
    if (port < 1 || port > 65535 || String(port) !== m[3]) return null;
    const isDefault = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
    if (!isDefault) host += `:${port}`;
  }
  return { scheme, host, origin: `${scheme}://${host}` };
}

/**
 * The relay for a QR's `relay_id` byte (sync protocol 6.2), or null when the app has none: an id
 * outside the table, an empty entry (the production entry is empty until the owner deploys), an
 * entry that is not a bare `scheme://host[:port]`, or a development entry in a production build.
 * Relay id 0 is production and needs `https`. Any other id is the development entry and only
 * exists when `dev` is true.
 */
export function relayConfigFor(
  relayId: number,
  table: Readonly<Record<number, string | undefined>>,
  dev: boolean,
): RelayConfig | null {
  if (!Number.isInteger(relayId) || relayId < 0 || relayId > 255) return null;
  if (relayId !== 0 && dev !== true) return null;
  const entry = Object.prototype.hasOwnProperty.call(table, relayId) ? table[relayId] : undefined;
  if (typeof entry !== 'string' || entry === '') return null;
  const base = parseRelayBase(entry);
  if (base === null) return null;
  if (relayId === 0 && base.scheme !== 'https') return null;
  return { baseUrl: base.origin, allowInsecure: relayId !== 0 };
}

/** The base a transport may use, or null: `http` needs `allowInsecure`. */
export function checkedBase(config: RelayConfig): RelayBase | null {
  const base = parseRelayBase(config?.baseUrl);
  if (base === null) return null;
  if (base.scheme === 'http' && config.allowInsecure !== true) return null;
  return base;
}

// ---- reading untrusted JSON ----

export type Json = Record<string, unknown>;

/** The body as a JSON object (not null, not an array). */
export function parseJsonObject(body: Uint8Array): Json {
  let v: unknown;
  try {
    v = JSON.parse(bytesToUtf8(body));
  } catch {
    throw protocolError();
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw protocolError();
  return v as Json;
}

/** An own property by name, never one inherited. A `__proto__` key is only ever read if asked for by name. */
export function ownField(o: Json, name: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, name) ? o[name] : undefined;
}

/** A decimal string of an unsigned 64 bit number. */
export function parseU64(v: unknown): bigint {
  if (typeof v !== 'string' || !U64_RE.test(v)) throw protocolError();
  const n = BigInt(v);
  if (n > U64_MAX) throw protocolError();
  return n;
}

export function u64Field(o: Json, name: string): bigint {
  return parseU64(ownField(o, name));
}

/** Characters of the unpadded base64url form of `n` bytes. */
const b64Chars = (n: number): number => Math.ceil((n * 8) / 6);

function decodeField(v: unknown, min: number, max: number): Uint8Array {
  if (typeof v !== 'string' || v.length > b64Chars(max) || v.length < b64Chars(min)) {
    throw protocolError();
  }
  let out: Uint8Array;
  try {
    out = fromB64u(v);
  } catch (e) {
    throw e instanceof DecodeError ? protocolError() : e;
  }
  if (out.length < min || out.length > max) throw protocolError();
  return out;
}

/** A base64url string that decodes to exactly `len` bytes. */
export function bytesField(o: Json, name: string, len: number): Uint8Array {
  return decodeField(ownField(o, name), len, len);
}

/** A base64url string that decodes to `min` to `max` bytes. */
export function bytesFieldBetween(o: Json, name: string, min: number, max: number): Uint8Array {
  return decodeField(ownField(o, name), min, max);
}

// ---- responses ----

export type RawResponse = { status: number; body: Uint8Array };

/** The closed set of relay error codes (sync protocol 5). */
export const RELAY_ERROR_CODES: ReadonlySet<string> = new Set<RelayErrorCode>([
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
]);

/** Largest retry hint accepted (a day); a relay cannot park a phone for longer than that. */
export const RETRY_AFTER_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * A non-2xx answer as a relay refusal. 4xx answers carry `{ error }` in the closed code set. A 5xx
 * is a relay fault and rejects, with one exception: `quota_full`, which the relay answers with 507.
 * An unknown code, a non-JSON body and any other status reject.
 */
export function failureOf(res: RawResponse): RelayFailure {
  const { status } = res;
  if (status >= 500) {
    if (status === 507) {
      try {
        const f = readFailure(res.body);
        if (f.error === 'quota_full') return f;
      } catch {
        // fall through to the server fault
      }
    }
    throw new RelayTransportError('server');
  }
  if (status < 400) throw protocolError();
  return readFailure(res.body);
}

function readFailure(body: Uint8Array): RelayFailure {
  const j = parseJsonObject(body);
  const code = ownField(j, 'error');
  if (typeof code !== 'string' || !RELAY_ERROR_CODES.has(code)) throw protocolError();
  const out: RelayFailure = { ok: false, error: code as RelayErrorCode };
  if (code === 'rate_limited') {
    const v = ownField(j, 'retry_after_ms');
    if (v !== undefined) {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > RETRY_AFTER_MAX_MS) {
        throw protocolError();
      }
      out.retryAfterMs = v;
    }
  }
  if (code === 'clock_skew') {
    const v = ownField(j, 'server_time');
    if (v !== undefined) out.serverTimeMs = parseU64(v);
  }
  return out;
}

export type JoinStatusWire =
  | { status: 'pending' | 'final' | 'aborted' | 'expired' | 'approved_gone' }
  | { status: 'approved'; inviterId: Uint8Array; welcome: Uint8Array; welcomeSig: Uint8Array };

/**
 * `GET joins/{j}`. `approved` carries the inviter id and the welcome or none of them (the joiner
 * deleted the welcome); a partial set is malformed.
 */
export function parseJoinStatus(j: Json): JoinStatusWire {
  const status = ownField(j, 'status');
  if (status === 'pending' || status === 'final' || status === 'aborted' || status === 'expired') {
    return { status };
  }
  if (status !== 'approved') throw protocolError();
  const has =
    ownField(j, 'welcome') !== undefined ||
    ownField(j, 'welcome_sig') !== undefined ||
    ownField(j, 'inviter_id') !== undefined;
  if (!has) return { status: 'approved_gone' };
  return {
    status: 'approved',
    inviterId: bytesField(j, 'inviter_id', ID_LEN),
    welcome: bytesFieldBetween(j, 'welcome', 1, WELCOME_MAX_BYTES),
    welcomeSig: bytesField(j, 'welcome_sig', SIG_LEN),
  };
}

/** `POST /spaces` 201: the public limits, as the numbers the relay lists (other values are ignored). */
export function parseLimits(v: unknown): Record<string, number> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw protocolError();
  const src = v as Json;
  const out: Record<string, number> = {};
  let seen = 0;
  for (const key of Object.keys(src)) {
    if (++seen > LIMITS_MAX_ENTRIES) break;
    // The key pattern also keeps `__proto__` and `constructor`-style names out of the result.
    if (!LIMIT_KEY_RE.test(key) || key === 'constructor' || key === 'prototype') continue;
    const n = ownField(src, key);
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[key] = n;
  }
  return out;
}

/** `GET /spaces/{c}/tombstone` 200: `{couple_id, deleted_at, device_id, leave_sig}`. */
export function parseTombstone(j: Json): Tombstone {
  return {
    coupleId: bytesField(j, 'couple_id', ID_LEN),
    deletedAtMs: u64Field(j, 'deleted_at'),
    deviceId: bytesField(j, 'device_id', ID_LEN),
    leaveSig: bytesField(j, 'leave_sig', SIG_LEN),
  };
}
