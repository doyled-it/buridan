import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { DecodeError, Reader, concat, equalBytes, len32, u16, u32, u64, u8 } from './bytes';
import { HDR_LEN, aadOp, decodeHdr, encodeHdr, sigOpInput } from './layouts';
import type { Hdr } from './layouts';
import { ENV_MAX, MAX_PAYLOAD, PAD_BLOCK } from './limits';

// Sealing and opening of a kind 0x01 operation (sections 3.1 and 3.2 of the
// sync protocol). Pure: the nonce comes in as an argument.

const ID_LEN = 16;
const KEY_LEN = 32;
const NONCE_LEN = 24;
const TAG_LEN = 16;
const SIG_LEN = 64;
const INNER_V = 1;
const WIRE_V = 1;
const KIND_OP = 1;
const KEY_CLASS_COUPLE = 0;
const EPOCH_1A = 1;
const MAX_VV = 2;

export type VvEntry = { deviceId: Uint8Array; counter: bigint };

export type SealParams = {
  coupleKey: Uint8Array;
  signSk: Uint8Array;
  coupleId: Uint8Array;
  deviceId: Uint8Array;
  counter: bigint;
  hlc: bigint;
  opType: number;
  flags: number;
  vv: VvEntry[];
  payload: Uint8Array;
  nonce: Uint8Array;
};

export type ParsedWire = {
  hdrBytes: Uint8Array;
  hdr: Hdr;
  nonce: Uint8Array;
  ct: Uint8Array;
  sig: Uint8Array;
};

export type Inner = {
  coupleId: Uint8Array;
  deviceId: Uint8Array;
  counter: bigint;
  epoch: number;
  hlc: bigint;
  opType: number;
  flags: number;
  vv: VvEntry[];
  payload: Uint8Array;
};

export type OpenErrorCode = 'aead' | 'inner_mismatch' | 'padding' | 'malformed';

/** Thrown by openInner. `code` says which receiver check failed. */
export class OpenError extends Error {
  readonly code: OpenErrorCode;

  constructor(code: OpenErrorCode, message: string) {
    super(message);
    this.name = 'OpenError';
    this.code = code;
  }
}

function sized(b: Uint8Array, n: number, name: string): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) {
    throw new Error(`${name} must be ${n} bytes`);
  }
  return b;
}

function sameId(a: Uint8Array, b: Uint8Array): boolean {
  return equalBytes(a, b);
}

/** Returns HDR || nonce b24 || LEN32(ct) || sig b64. */
export function sealOp(p: SealParams): Uint8Array {
  sized(p.signSk, KEY_LEN, 'signSk');
  const { signSk, ...rest } = p;
  return sealOpWith(rest, (message) => ed25519.sign(message, signSk));
}

/**
 * Like sealOp, but the caller signs. `sign` receives SIG_OP (the exact bytes
 * sealOp signs) and returns the 64-byte Ed25519 signature, so a driver can keep
 * the signing key behind a port. The bytes equal sealOp's for the same key.
 */
export function sealOpWith(
  p: Omit<SealParams, 'signSk'>,
  sign: (message: Uint8Array) => Uint8Array,
): Uint8Array {
  sized(p.coupleKey, KEY_LEN, 'coupleKey');
  sized(p.nonce, NONCE_LEN, 'nonce');
  sized(p.coupleId, ID_LEN, 'coupleId');
  sized(p.deviceId, ID_LEN, 'deviceId');
  if (!(p.payload instanceof Uint8Array)) throw new Error('payload must be bytes');
  if (p.payload.length > MAX_PAYLOAD) throw new Error('payload exceeds MAX_PAYLOAD');
  if (p.vv.length > MAX_VV) throw new Error('vv has more than 2 entries');
  const vvParts: Uint8Array[] = [];
  for (const [i, e] of p.vv.entries()) {
    sized(e.deviceId, ID_LEN, 'vv deviceId');
    for (const prev of p.vv.slice(0, i)) {
      if (sameId(prev.deviceId, e.deviceId)) throw new Error('vv has a duplicate device id');
    }
    vvParts.push(e.deviceId, u64(e.counter));
  }

  const hdrBytes = encodeHdr({
    v: WIRE_V,
    kind: KIND_OP,
    coupleId: p.coupleId,
    keyClass: KEY_CLASS_COUPLE,
    epoch: EPOCH_1A,
    deviceId: p.deviceId,
    counter: p.counter,
  });
  const body = concat(
    u8(INNER_V),
    p.coupleId,
    p.deviceId,
    u64(p.counter),
    u32(EPOCH_1A),
    u64(p.hlc),
    u16(p.opType),
    u8(p.flags),
    u8(p.vv.length),
    ...vvParts,
    u32(p.payload.length),
    p.payload,
  );
  const padded = new Uint8Array(Math.ceil(body.length / PAD_BLOCK) * PAD_BLOCK);
  padded.set(body);

  const ct = xchacha20poly1305(p.coupleKey, p.nonce, aadOp(hdrBytes)).encrypt(padded);
  const sig = sign(sigOpInput(hdrBytes, p.nonce, ct));
  sized(sig, SIG_LEN, 'signature');
  const wire = concat(hdrBytes, p.nonce, len32(ct), sig);
  if (wire.length > ENV_MAX) throw new Error('envelope exceeds ENV_MAX');
  return wire;
}

/** Structural parse only: lengths, no crypto. Throws DecodeError. */
export function parseWire(wire: Uint8Array): ParsedWire {
  if (wire.length > ENV_MAX) throw new DecodeError('envelope exceeds ENV_MAX');
  const r = new Reader(wire);
  const hdrBytes = r.bytes(HDR_LEN);
  const hdr = decodeHdr(hdrBytes);
  const nonce = r.bytes(NONCE_LEN);
  const ctLen = r.u32();
  // Check the declared length against the bytes present before reading it.
  if (ctLen < TAG_LEN) throw new DecodeError('ct shorter than the tag');
  if (ctLen + SIG_LEN !== r.remaining) throw new DecodeError('LEN32(ct) disagrees with the buffer');
  const ct = r.bytes(ctLen);
  const sig = r.bytes(SIG_LEN);
  r.end();
  return { hdrBytes, hdr, nonce, ct, sig };
}

/** Strict Ed25519 (zip215 off) over SIG_OP. Never throws; bad input is false. */
export function verifyWireSig(w: ParsedWire, signPk: Uint8Array): boolean {
  try {
    return ed25519.verify(w.sig, sigOpInput(w.hdrBytes, w.nonce, w.ct), signPk, {
      zip215: false,
    });
  } catch {
    return false;
  }
}

function readInner(pt: Uint8Array): Inner & { innerV: number; end: number } {
  const r = new Reader(pt);
  const innerV = r.u8();
  const coupleId = r.bytes(ID_LEN);
  const deviceId = r.bytes(ID_LEN);
  const counter = r.u64();
  const epoch = r.u32();
  const hlc = r.u64();
  const opType = r.u16();
  const flags = r.u8();
  const vvCount = r.u8();
  if (vvCount > MAX_VV) throw new DecodeError('vv_count above 2');
  const vv: VvEntry[] = [];
  for (let i = 0; i < vvCount; i++) {
    const entry = { deviceId: r.bytes(ID_LEN), counter: r.u64() };
    if (vv.some((v) => sameId(v.deviceId, entry.deviceId))) {
      throw new DecodeError('duplicate vv device id');
    }
    vv.push(entry);
  }
  const payloadLen = r.u32();
  if (payloadLen > MAX_PAYLOAD) throw new DecodeError('payload_len above MAX_PAYLOAD');
  if (payloadLen > r.remaining) throw new DecodeError('payload_len past the plaintext');
  const payload = r.bytes(payloadLen);
  return {
    innerV,
    coupleId,
    deviceId,
    counter,
    epoch,
    hlc,
    opType,
    flags,
    vv,
    payload,
    end: pt.length - r.remaining,
  };
}

/**
 * AEAD-open with AAD_OP, then check the inner fields against the header and
 * the padding. Order of failures: aead, malformed, inner_mismatch, padding.
 * The caller verifies the signature first (verifyWireSig).
 */
export function openInner(w: ParsedWire, coupleKey: Uint8Array): Inner {
  sized(coupleKey, KEY_LEN, 'coupleKey');
  let pt: Uint8Array;
  try {
    pt = xchacha20poly1305(coupleKey, w.nonce, aadOp(w.hdrBytes)).decrypt(w.ct);
  } catch {
    throw new OpenError('aead', 'AEAD open failed');
  }

  let parsed: ReturnType<typeof readInner>;
  try {
    parsed = readInner(pt);
  } catch (e) {
    if (e instanceof DecodeError) throw new OpenError('malformed', e.message);
    throw e;
  }
  if (parsed.innerV !== INNER_V) throw new OpenError('malformed', 'unknown inner_v');

  if (
    !sameId(parsed.coupleId, w.hdr.coupleId) ||
    !sameId(parsed.deviceId, w.hdr.deviceId) ||
    parsed.counter !== w.hdr.counter ||
    parsed.epoch !== w.hdr.epoch
  ) {
    throw new OpenError('inner_mismatch', 'inner fields differ from the header');
  }

  if (pt.length % PAD_BLOCK !== 0) throw new OpenError('padding', 'not a multiple of PAD_BLOCK');
  let nonZero = 0;
  for (let i = parsed.end; i < pt.length; i++) nonZero |= pt[i] as number;
  if (nonZero !== 0) throw new OpenError('padding', 'non-zero padding');

  return {
    coupleId: parsed.coupleId,
    deviceId: parsed.deviceId,
    counter: parsed.counter,
    epoch: parsed.epoch,
    hlc: parsed.hlc,
    opType: parsed.opType,
    flags: parsed.flags,
    vv: parsed.vv,
    payload: parsed.payload,
  };
}
