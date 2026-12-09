// An independent reading of the layouts in sync-protocol sections 2.2, 3.1 and 5, using noble.
// The relay checks only what it must: ids, headers, signatures. It never sees a key or opens a
// ciphertext. Parsers return null on malformed input instead of throwing.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { ENV_MAX } from './limits';

const encoder = new TextEncoder();

export const HDR_LEN = 47;
export const DR_LEN = 1265;
const NONCE_LEN = 24;
const SIG_LEN = 64;
const U64_MAX = 0xffffffffffffffffn;

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function u8(n: number): Uint8Array {
  return Uint8Array.of(n & 0xff);
}

function u16(n: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, n);
  return out;
}

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

function u64(n: bigint): Uint8Array {
  if (n < 0n || n > U64_MAX) throw new RangeError('u64 out of range');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n);
  return out;
}

function need(name: string, bytes: Uint8Array, length: number): void {
  if (bytes.length !== length) throw new RangeError(`${name} must be ${length} bytes`);
}

// Base64url without padding. Decoding is strict: the canonical string for the bytes, nothing else.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const ALPHABET_INDEX = new Map([...ALPHABET].map((ch, i) => [ch, i]));

export function b64u(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]!;
    out += ALPHABET[n & 63]!;
  }
  if (bytes.length - i === 1) {
    const n = bytes[i]! << 16;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
  } else if (bytes.length - i === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]!;
  }
  return out;
}

/** Decodes unpadded base64url. Returns null for padding, other alphabets or spare bits. */
export function fromB64u(s: string): Uint8Array | null {
  if (s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (const ch of s) {
    const v = ALPHABET_INDEX.get(ch);
    if (v === undefined) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  // Leftover bits must be zero, or two strings would decode to the same bytes.
  if (acc !== 0) return null;
  return out;
}

/** A decimal string holding a u64, or null. No sign, no leading zeros, no spaces. */
export function parseU64(s: string): bigint | null {
  if (!/^(0|[1-9][0-9]{0,19})$/.test(s)) return null;
  const n = BigInt(s);
  return n <= U64_MAX ? n : null;
}

/** Z("x"): the ASCII `buridan/v1/x` plus one 0x00 byte. */
export function z(label: string): Uint8Array {
  return concat(encoder.encode(`buridan/v1/${label}`), u8(0));
}

export function sha256(...parts: Uint8Array[]): Uint8Array {
  return nobleSha256(concat(...parts));
}

/** device_id = SHA-256(Z("device-id") || sign_pk)[0..16] */
export function deviceIdOf(signPk: Uint8Array): Uint8Array {
  return sha256(z('device-id'), signPk).slice(0, 16);
}

/** couple_id = SHA-256(Z("couple-id") || couple_nonce)[0..16] */
export function coupleIdOf(coupleNonce: Uint8Array): Uint8Array {
  return sha256(z('couple-id'), coupleNonce).slice(0, 16);
}

/** VERIFIER = SHA-256(Z("pair-verifier") || jt) */
export function verifierOf(jt: Uint8Array): Uint8Array {
  return sha256(z('pair-verifier'), jt);
}

/** origin = LEN16 of the lowercase Host value, port included when there is one. */
export function originOf(host: string): Uint8Array {
  const bytes = encoder.encode(host.toLowerCase());
  return concat(u16(bytes.length), bytes);
}

export interface Hdr {
  v: number;
  kind: number;
  coupleId: Uint8Array;
  keyClass: number;
  epoch: number;
  deviceId: Uint8Array;
  counter: bigint;
}

/** HDR (47) = v u8 || kind u8 || couple_id b16 || key_class u8 || epoch u32 || device_id b16 || counter u64 */
export function parseHdr(bytes: Uint8Array): Hdr | null {
  if (bytes.length !== HDR_LEN) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    v: bytes[0]!,
    kind: bytes[1]!,
    coupleId: bytes.slice(2, 18),
    keyClass: bytes[18]!,
    epoch: view.getUint32(19),
    deviceId: bytes.slice(23, 39),
    counter: view.getBigUint64(39),
  };
}

export interface Envelope {
  hdrBytes: Uint8Array;
  hdr: Hdr;
  nonce: Uint8Array;
  ct: Uint8Array;
  sig: Uint8Array;
}

/**
 * HDR || nonce b24 || LEN32(ct) || sig b64. Null when the bytes are too long, too short, when
 * LEN32 does not account for exactly the bytes between the nonce and the signature, or when
 * anything trails the signature.
 */
export function parseEnvelope(bytes: Uint8Array): Envelope | null {
  if (bytes.length > ENV_MAX) return null;
  const fixed = HDR_LEN + NONCE_LEN + 4 + SIG_LEN;
  if (bytes.length < fixed) return null;
  const hdrBytes = bytes.slice(0, HDR_LEN);
  const hdr = parseHdr(hdrBytes);
  if (!hdr) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ctLen = view.getUint32(HDR_LEN + NONCE_LEN);
  if (ctLen !== bytes.length - fixed) return null;
  const ctStart = HDR_LEN + NONCE_LEN + 4;
  return {
    hdrBytes,
    hdr,
    nonce: bytes.slice(HDR_LEN, HDR_LEN + NONCE_LEN),
    ct: bytes.slice(ctStart, ctStart + ctLen),
    sig: bytes.slice(ctStart + ctLen),
  };
}

export interface Dr {
  slot: number;
  deviceId: Uint8Array;
  signPk: Uint8Array;
  kemPk: Uint8Array;
}

/** DR (1265) = slot u8 || device_id b16 || sign_pk b32 || kem_pk b1216 */
export function parseDr(bytes: Uint8Array): Dr | null {
  if (bytes.length !== DR_LEN) return null;
  return {
    slot: bytes[0]!,
    deviceId: bytes.slice(1, 17),
    signPk: bytes.slice(17, 49),
    kemPk: bytes.slice(49),
  };
}

/** SIG_OP = Z("sig/op") || HDR || nonce b24 || LEN32(ct) */
export function sigOpInput(hdrBytes: Uint8Array, nonce: Uint8Array, ct: Uint8Array): Uint8Array {
  need('hdr', hdrBytes, HDR_LEN);
  need('nonce', nonce, NONCE_LEN);
  return concat(z('sig/op'), hdrBytes, nonce, u32(ct.length), ct);
}

/** SIG_CREATE = Z("sig/create") || couple_id || couple_nonce || DR || ts || origin */
export function sigCreateInput(
  coupleId: Uint8Array,
  coupleNonce: Uint8Array,
  dr: Uint8Array,
  ts: bigint,
  origin: Uint8Array,
): Uint8Array {
  need('couple_id', coupleId, 16);
  need('couple_nonce', coupleNonce, 32);
  need('DR', dr, DR_LEN);
  return concat(z('sig/create'), coupleId, coupleNonce, dr, u64(ts), origin);
}

/** SIG_HTTP = Z("sig/http") || origin || LEN16(method) || LEN16(path) || ts || SHA-256(body) */
export function sigHttpInput(
  origin: Uint8Array,
  method: string,
  path: string,
  ts: bigint,
  body: Uint8Array,
): Uint8Array {
  const m = encoder.encode(method);
  const p = encoder.encode(path);
  return concat(z('sig/http'), origin, u16(m.length), m, u16(p.length), p, u64(ts), sha256(body));
}

/** SIG_WS = Z("sig/ws") || couple_id || origin || nonce b32 || device_id || proto u8 || epoch u32 || since u64 */
export function sigWsInput(
  coupleId: Uint8Array,
  origin: Uint8Array,
  nonce: Uint8Array,
  deviceId: Uint8Array,
  proto: number,
  epoch: number,
  since: bigint,
): Uint8Array {
  need('couple_id', coupleId, 16);
  need('nonce', nonce, 32);
  need('device_id', deviceId, 16);
  return concat(z('sig/ws'), coupleId, origin, nonce, deviceId, u8(proto), u32(epoch), u64(since));
}

/** SIG_LEAVE = Z("sig/leave") || couple_id || deleted_at u64 */
export function sigLeaveInput(coupleId: Uint8Array, deletedAt: bigint): Uint8Array {
  need('couple_id', coupleId, 16);
  return concat(z('sig/leave'), coupleId, u64(deletedAt));
}

/**
 * Ed25519 verification with zip215 off: rejects S >= L, non-canonical A and R. False for any
 * malformed input, never throws.
 */
export function verifyStrict(sig: Uint8Array, msg: Uint8Array, pk: Uint8Array): boolean {
  if (sig.length !== SIG_LEN || pk.length !== 32) return false;
  try {
    return ed25519.verify(sig, msg, pk, { zip215: false });
  } catch {
    return false;
  }
}
