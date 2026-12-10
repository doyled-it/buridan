import { utf8ToBytes } from '@noble/hashes/utils.js';
import {
  DecodeError,
  Reader,
  concat,
  equalBytes,
  len16,
  len32,
  u16,
  u32,
  u64,
  u8,
  z,
} from './bytes';
import { deviceIdOf, fpOf, sha256 } from './kdf';

// Byte layouts from section 2.2 of the sync protocol. Everything signed,
// MACed or used as AAD is built here, in listed order, big-endian.

export const DR_LEN = 1265;
export const HDR_LEN = 47;
/** One roster entry: DR || status u8 || final_counter u64 || authority u8. */
export const ROSTER_ENTRY_LEN = DR_LEN + 1 + 8 + 1;
/** A welcome roster: count u16 || one entry || reg_count u8. */
export const WELCOME_ROSTER_LEN = 2 + ROSTER_ENTRY_LEN + 1;

const ID_LEN = 16;
const SIGN_PK_LEN = 32;
const KEM_PK_LEN = 1216;
const NONCE_LEN = 24;
const WS_NONCE_LEN = 32;
const COUPLE_NONCE_LEN = 32;

/** Encoders throw a plain Error on a field of the wrong size. */
function sized(b: Uint8Array, n: number, name: string): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) {
    throw new Error(`${name} must be ${n} bytes`);
  }
  return b;
}

// ---- DR ----

export type DeviceRecord = {
  slot: 0 | 1;
  deviceId: Uint8Array;
  signPk: Uint8Array;
  kemPk: Uint8Array;
};

/** slot u8 || device_id b16 || sign_pk b32 || kem_pk b1216 (1265 bytes). */
export function encodeDR(d: DeviceRecord): Uint8Array {
  if (d.slot !== 0 && d.slot !== 1) throw new Error('slot must be 0 or 1');
  return concat(
    u8(d.slot),
    sized(d.deviceId, ID_LEN, 'deviceId'),
    sized(d.signPk, SIGN_PK_LEN, 'signPk'),
    sized(d.kemPk, KEM_PK_LEN, 'kemPk'),
  );
}

function readDR(r: Reader): DeviceRecord {
  const slot = r.u8();
  if (slot !== 0 && slot !== 1) throw new DecodeError('DR: slot must be 0 or 1');
  return {
    slot,
    deviceId: r.bytes(ID_LEN),
    signPk: r.bytes(SIGN_PK_LEN),
    kemPk: r.bytes(KEM_PK_LEN),
  };
}

export function decodeDR(b: Uint8Array): DeviceRecord {
  if (b.length !== DR_LEN) throw new DecodeError('DR: wrong length');
  const r = new Reader(b);
  const d = readDR(r);
  r.end();
  return d;
}

/** Builds a device record, deriving deviceId from signPk. Throws a plain Error on a bad key length or slot. */
export function makeDeviceRecord(p: {
  slot: 0 | 1;
  signPk: Uint8Array;
  kemPk: Uint8Array;
}): DeviceRecord {
  if (p.slot !== 0 && p.slot !== 1) throw new Error('slot must be 0 or 1');
  const signPk = sized(p.signPk, SIGN_PK_LEN, 'signPk');
  const kemPk = sized(p.kemPk, KEM_PK_LEN, 'kemPk');
  const d: DeviceRecord = { slot: p.slot, deviceId: deviceIdOf(signPk), signPk, kemPk };
  checkDR(d);
  return d;
}

/** Throws unless deviceId is the id derived from signPk. */
export function checkDR(d: DeviceRecord): void {
  if (!equalBytes(d.deviceId, deviceIdOf(d.signPk))) {
    throw new DecodeError('DR: device_id does not match sign_pk');
  }
}

// ---- ROSTER ----

export type RosterEntry = {
  dr: DeviceRecord;
  /** 0 active, 1 revoked. */
  status: 0 | 1;
  finalCounter: bigint;
  /** 0 creator, 1 added by an active device of the other slot. */
  authority: 0 | 1;
};

/** count u16 || entries || reg_count u8 (always 0 in stage 1a). */
export function encodeRoster(entries: RosterEntry[]): Uint8Array {
  const parts: Uint8Array[] = [u16(entries.length)];
  for (const e of entries) {
    if (e.status !== 0 && e.status !== 1) throw new Error('status must be 0 or 1');
    if (e.authority !== 0 && e.authority !== 1) throw new Error('authority must be 0 or 1');
    parts.push(encodeDR(e.dr), u8(e.status), u64(e.finalCounter), u8(e.authority));
  }
  parts.push(u8(0));
  return concat(...parts);
}

function readEntry(r: Reader): RosterEntry {
  const dr = readDR(r);
  const status = r.u8();
  if (status !== 0 && status !== 1) throw new DecodeError('roster: bad status');
  const finalCounter = r.u64();
  const authority = r.u8();
  if (authority !== 0 && authority !== 1) throw new DecodeError('roster: bad authority');
  return { dr, status, finalCounter, authority };
}

/** Stage 1a has no registrations: reg_count must be 0 and nothing may trail. */
export function decodeRoster(b: Uint8Array): RosterEntry[] {
  const r = new Reader(b);
  const count = r.u16();
  // Bound the loop by the bytes present before reading any entry.
  if (count * ROSTER_ENTRY_LEN + 1 !== r.remaining) throw new DecodeError('roster: bad length');
  const entries: RosterEntry[] = [];
  for (let i = 0; i < count; i++) entries.push(readEntry(r));
  if (r.u8() !== 0) throw new DecodeError('roster: reg_count must be 0');
  r.end();
  return entries;
}

/**
 * The only roster a joiner accepts: exactly the inviter's entry (count 1,
 * status 0, final_counter 0, authority 0, reg_count 0, 1278 bytes) whose
 * fingerprint equals the one the joiner already holds.
 */
export function parseWelcomeRoster(b: Uint8Array, inviterFp: Uint8Array): RosterEntry {
  if (b.length !== WELCOME_ROSTER_LEN) throw new DecodeError('welcome roster: wrong length');
  const r = new Reader(b);
  if (r.u16() !== 1) throw new DecodeError('welcome roster: count must be 1');
  const entry = readEntry(r);
  if (entry.status !== 0) throw new DecodeError('welcome roster: status must be 0');
  if (entry.finalCounter !== 0n) throw new DecodeError('welcome roster: final_counter must be 0');
  if (entry.authority !== 0) throw new DecodeError('welcome roster: authority must be 0');
  if (r.u8() !== 0) throw new DecodeError('welcome roster: reg_count must be 0');
  r.end();
  checkDR(entry.dr);
  if (!equalBytes(fpOf(encodeDR(entry.dr)), inviterFp)) {
    throw new DecodeError('welcome roster: fingerprint mismatch');
  }
  return entry;
}

// ---- HDR ----

export type Hdr = {
  v: number;
  kind: number;
  coupleId: Uint8Array;
  keyClass: number;
  epoch: number;
  deviceId: Uint8Array;
  counter: bigint;
};

/** v u8 || kind u8 || couple_id b16 || key_class u8 || epoch u32 || device_id b16 || counter u64. */
export function encodeHdr(h: Hdr): Uint8Array {
  return concat(
    u8(h.v),
    u8(h.kind),
    sized(h.coupleId, ID_LEN, 'coupleId'),
    u8(h.keyClass),
    u32(h.epoch),
    sized(h.deviceId, ID_LEN, 'deviceId'),
    u64(h.counter),
  );
}

/** Structural decode only: the receiver judges v, kind and key_class. */
export function decodeHdr(b: Uint8Array): Hdr {
  if (b.length !== HDR_LEN) throw new DecodeError('HDR: wrong length');
  const r = new Reader(b);
  const h: Hdr = {
    v: r.u8(),
    kind: r.u8(),
    coupleId: r.bytes(ID_LEN),
    keyClass: r.u8(),
    epoch: r.u32(),
    deviceId: r.bytes(ID_LEN),
    counter: r.u64(),
  };
  r.end();
  return h;
}

// ---- signed, MACed and AAD byte strings ----

/** AAD_OP = Z("op-aad") || HDR. */
export function aadOp(hdrBytes: Uint8Array): Uint8Array {
  return concat(z('op-aad'), sized(hdrBytes, HDR_LEN, 'hdr'));
}

/** SIG_OP = Z("sig/op") || HDR || nonce b24 || LEN32(ct). */
export function sigOpInput(hdrBytes: Uint8Array, nonce: Uint8Array, ct: Uint8Array): Uint8Array {
  return concat(
    z('sig/op'),
    sized(hdrBytes, HDR_LEN, 'hdr'),
    sized(nonce, NONCE_LEN, 'nonce'),
    len32(ct),
  );
}

/** SIG_CREATE = Z("sig/create") || couple_id || couple_nonce || DR || ts || origin. */
export function sigCreateInput(p: {
  coupleId: Uint8Array;
  coupleNonce: Uint8Array;
  /** The encoded DR (1265 bytes). */
  dr: Uint8Array;
  tsMs: bigint;
  /** From originOf (already LEN16 framed). */
  origin: Uint8Array;
}): Uint8Array {
  return concat(
    z('sig/create'),
    sized(p.coupleId, ID_LEN, 'coupleId'),
    sized(p.coupleNonce, COUPLE_NONCE_LEN, 'coupleNonce'),
    sized(p.dr, DR_LEN, 'dr'),
    u64(p.tsMs),
    p.origin,
  );
}

/** SIG_HTTP = Z("sig/http") || origin || LEN16(method) || LEN16(path) || ts || SHA-256(body). */
export function sigHttpInput(p: {
  /** From originOf (already LEN16 framed). */
  origin: Uint8Array;
  method: string;
  path: string;
  tsMs: bigint;
  body: Uint8Array;
}): Uint8Array {
  return concat(
    z('sig/http'),
    p.origin,
    len16(utf8ToBytes(p.method)),
    len16(utf8ToBytes(p.path)),
    u64(p.tsMs),
    sha256(p.body),
  );
}

/** SIG_WS = Z("sig/ws") || couple_id || origin || nonce b32 || device_id || proto u8 || epoch u32 || since u64. */
export function sigWsInput(p: {
  coupleId: Uint8Array;
  /** From originOf (already LEN16 framed). */
  origin: Uint8Array;
  nonce: Uint8Array;
  deviceId: Uint8Array;
  proto: number;
  epoch: number;
  since: bigint;
}): Uint8Array {
  return concat(
    z('sig/ws'),
    sized(p.coupleId, ID_LEN, 'coupleId'),
    p.origin,
    sized(p.nonce, WS_NONCE_LEN, 'nonce'),
    sized(p.deviceId, ID_LEN, 'deviceId'),
    u8(p.proto),
    u32(p.epoch),
    u64(p.since),
  );
}

/** SIG_LEAVE = Z("sig/leave") || couple_id || deleted_at u64. */
export function sigLeaveInput(coupleId: Uint8Array, deletedAt: bigint): Uint8Array {
  return concat(z('sig/leave'), sized(coupleId, ID_LEN, 'coupleId'), u64(deletedAt));
}

/** VERIFIER = SHA-256(Z("pair-verifier") || jt). */
export function verifierOf(jt: Uint8Array): Uint8Array {
  return sha256(z('pair-verifier'), jt);
}

/** origin = LEN16 of the lowercase UTF-8 host, including any non-default port. */
export function originOf(host: string): Uint8Array {
  return len16(utf8ToBytes(host.toLowerCase()));
}
