import { ENV_MAX } from './limits';
import type { RelayErrorCode, RelayMessage, SyncCloseReason, SyncFrame } from './ports';
import {
  RELAY_ERROR_CODES,
  RETRY_AFTER_MAX_MS,
  RelayTransportError,
  bytesField,
  bytesFieldBetween,
  ownField,
  parseU64,
  u64Field,
} from './relay-http';
import type { Json } from './relay-http';

// The WebSocket frames of the relay (sync protocol 5.1) as the ports see them. The relay is
// untrusted: every field is read by its own name, type checked and length checked before use,
// unknown fields are ignored and a `__proto__` key is never read. A frame whose type this module
// does not know decodes to `undefined` (ignored); a frame of a known type with a bad field throws
// a fixed `protocol` error, and the caller drops it. No error here carries any frame content.

const ID_LEN = 16;
const WS_NONCE_LEN = 32;
const JOIN_NONCE_LEN = 24;
const JOIN_NAME_CT_MIN = 16;
const JOIN_NAME_CT_MAX = 256;
const MAC_LEN = 32;
const SIG_LEN = 64;
const DR_LEN = 1265;
const ACK_ID_MAX = 64;

const protocolError = (): RelayTransportError => new RelayTransportError('protocol');

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function byteInt(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 255) throw protocolError();
  return v;
}

function retryAfter(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > RETRY_AFTER_MAX_MS) {
    throw protocolError();
  }
  return v;
}

function opId(v: unknown): string {
  if (typeof v !== 'string' || v.length < 1 || v.length > ACK_ID_MAX) throw protocolError();
  return v;
}

// ---- the challenge ----

export type ParsedChallenge = {
  nonce: Uint8Array;
  timeMs: bigint;
  protoMin: number;
  protoMax: number;
};

/** The relay's first frame. Throws unless it is a challenge with every field in range. */
export function parseChallenge(j: Json): ParsedChallenge {
  if (ownField(j, 't') !== 'challenge') throw protocolError();
  const protoMin = byteInt(ownField(j, 'proto_min'));
  const protoMax = byteInt(ownField(j, 'proto_max'));
  if (protoMin > protoMax) throw protocolError();
  return {
    nonce: bytesField(j, 'nonce', WS_NONCE_LEN),
    timeMs: u64Field(j, 'time'),
    protoMin,
    protoMax,
  };
}

// ---- how a connection ended ----

/**
 * An error body (`{"error": code, ...}` with no `t`: the relay's reply to a refused upgrade, hello or
 * space) as the reason the connection ends. `undefined` when the object is not an error body. An
 * error body with a code outside the closed set, or with a malformed `retry_after_ms` or
 * `server_time`, throws: the caller treats it as an unparsable frame.
 */
export function errorBodyReason(j: Json): SyncCloseReason | undefined {
  if (ownField(j, 't') !== undefined) return undefined;
  const code = ownField(j, 'error');
  if (typeof code !== 'string') return undefined;
  if (!RELAY_ERROR_CODES.has(code)) throw protocolError();
  switch (code as RelayErrorCode) {
    case 'rate_limited': {
      const v = ownField(j, 'retry_after_ms');
      if (v === undefined) throw protocolError();
      return { kind: 'rate_limited', retryAfterMs: retryAfter(v) };
    }
    case 'clock_skew': {
      const v = ownField(j, 'server_time');
      return v === undefined
        ? { kind: 'clock_skew' }
        : { kind: 'clock_skew', serverTimeMs: parseU64(v) };
    }
    case 'not_found':
    case 'gone':
    case 'unauthenticated':
    case 'unsupported_version':
    case 'bad_request':
      return { kind: code as 'not_found' };
    default:
      // A valid code that has no meaning for a session: the socket is simply unusable.
      return { kind: 'network' };
  }
}

/**
 * The reason a close event stands for. The relay closes a refused session with policy violation
 * (1008) and the code as the reason, and an ended space with "space ended"; anything else is the
 * network. `rate_limited` and `clock_skew` need a body to carry their numbers, so a bare close
 * with either reason is just the network.
 */
export function closeReasonOf(_code: number, reason: string): SyncCloseReason {
  switch (reason) {
    case 'not_found':
    case 'gone':
    case 'unauthenticated':
    case 'unsupported_version':
    case 'bad_request':
      return { kind: reason };
    case 'space ended':
      return { kind: 'ended' };
    default:
      return { kind: 'network' };
  }
}

// ---- sync frames ----

/**
 * A frame of the sync stream (spec 5.1), or `undefined` for a frame type this stream does not
 * carry (pairing frames, `challenge`, anything unknown). Throws on a bad field.
 */
export function decodeSyncFrame(j: Json): SyncFrame | undefined {
  const t = ownField(j, 't');
  switch (t) {
    case 'ready': {
      const partner = ownField(j, 'partner_online');
      if (typeof partner !== 'boolean') throw protocolError();
      return {
        t: 'ready',
        headSeq: u64Field(j, 'head_seq'),
        yourLastCounter: u64Field(j, 'your_last_counter'),
        expiresAtMs: u64Field(j, 'expires_at'),
        partnerOnline: partner,
      };
    }
    case 'ops': {
      const items = ownField(j, 'items');
      if (!Array.isArray(items)) throw protocolError();
      const out: Array<{ seq: bigint; env: Uint8Array }> = [];
      for (const item of items as unknown[]) {
        if (!isObject(item)) throw protocolError();
        out.push({ seq: u64Field(item, 'seq'), env: bytesFieldBetween(item, 'env', 1, ENV_MAX) });
      }
      return { t: 'ops', items: out };
    }
    case 'caught_up':
      return { t: 'caught_up', headSeq: u64Field(j, 'head_seq') };
    case 'ack':
      return { t: 'ack', id: opId(ownField(j, 'id')), seq: u64Field(j, 'seq') };
    case 'nack': {
      const code = ownField(j, 'code');
      if (typeof code !== 'string' || !RELAY_ERROR_CODES.has(code)) throw protocolError();
      const out: Extract<SyncFrame, { t: 'nack' }> = { t: 'nack', code: code as RelayErrorCode };
      const id = ownField(j, 'id');
      if (id !== undefined) out.id = opId(id);
      if (code === 'rate_limited') {
        const v = ownField(j, 'retry_after_ms');
        if (v !== undefined) out.retryAfterMs = retryAfter(v);
      }
      if (code === 'counter_gap') {
        const v = ownField(j, 'expected');
        if (v !== undefined) out.expected = parseU64(v);
      }
      return out;
    }
    case 'hint':
      return { t: 'hint', tsMs: u64Field(j, 'ts') };
    case 'space_deleted':
      return { t: 'space_deleted', deletedAtMs: u64Field(j, 'deleted_at') };
    default:
      return undefined;
  }
}

// ---- pairing frames ----

function joinFields(j: Json) {
  return {
    joinId: bytesField(j, 'join_id', ID_LEN),
    drJoiner: bytesField(j, 'DR_joiner', DR_LEN),
    nameNonce: bytesField(j, 'name_nonce', JOIN_NONCE_LEN),
    nameCt: bytesFieldBetween(j, 'name_ct', JOIN_NAME_CT_MIN, JOIN_NAME_CT_MAX),
    mac: bytesField(j, 'mac', MAC_LEN),
    sigJoin: bytesField(j, 'sig_join', SIG_LEN),
  };
}

export type PairingDecoded = { ready: true } | { message: RelayMessage };

/**
 * A frame of the inviter's pairing stream: one of the four `RelayMessage` frames, or `ready` (the
 * hello was accepted), or `undefined` for everything else (the catch-up, hints, unknown types).
 * Throws on a bad field.
 */
export function decodePairingFrame(j: Json): PairingDecoded | undefined {
  switch (ownField(j, 't')) {
    case 'ready':
      // Read in full: a ready with a bad field is a bad frame, not a handshake.
      decodeSyncFrame(j);
      return { ready: true };
    case 'join_request':
      return { message: { t: 'join_request', ...joinFields(j) } };
    case 'join_extra':
      return { message: { t: 'join_extra', ...joinFields(j) } };
    case 'join_confirm':
      return {
        message: {
          t: 'join_confirm',
          joinId: bytesField(j, 'join_id', ID_LEN),
          confirm: bytesField(j, 'confirm', MAC_LEN),
        },
      };
    case 'space_deleted':
      return { message: { t: 'space_deleted', deletedAtMs: u64Field(j, 'deleted_at') } };
    default:
      return undefined;
  }
}
