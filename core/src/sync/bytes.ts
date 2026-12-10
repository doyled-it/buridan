import { utf8ToBytes } from '@noble/hashes/utils.js';

/** Thrown by every decoder on truncated, over-long or malformed input. */
export class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeError';
  }
}

function uint(n: number, bytes: 1 | 2 | 4): Uint8Array {
  const max = 2 ** (8 * bytes) - 1;
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw new RangeError(`u${8 * bytes} out of range: ${n}`);
  }
  const out = new Uint8Array(bytes);
  let v = n;
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}

export const u8 = (n: number): Uint8Array => uint(n, 1);
export const u16 = (n: number): Uint8Array => uint(n, 2);
export const u32 = (n: number): Uint8Array => uint(n, 4);

export function u64(n: bigint): Uint8Array {
  if (typeof n !== 'bigint' || n < 0n || n > 0xffffffffffffffffn) {
    throw new RangeError(`u64 out of range: ${String(n)}`);
  }
  const out = new Uint8Array(8);
  let v = n;
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A u16 length, then the bytes. Throws RangeError above 65535 bytes. */
export const len16 = (x: Uint8Array): Uint8Array => concat(u16(x.length), x);
/** A u32 length, then the bytes. */
export const len32 = (x: Uint8Array): Uint8Array => concat(u32(x.length), x);

/** Z("x"): ASCII `buridan/v1/x` plus one 0x00 byte. */
export function z(label: string): Uint8Array {
  return concat(utf8ToBytes(`buridan/v1/${label}`), new Uint8Array(1));
}

const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64U_INDEX: Record<string, number> = {};
for (let i = 0; i < B64U.length; i++) B64U_INDEX[B64U.charAt(i)] = i;

/** Unpadded base64url. */
export function toB64u(b: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = ((b[i] as number) << 16) | ((b[i + 1] as number) << 8) | (b[i + 2] as number);
    out += B64U.charAt(n >> 18) + B64U.charAt((n >> 12) & 63) + B64U.charAt((n >> 6) & 63);
    out += B64U.charAt(n & 63);
  }
  const rest = b.length - i;
  if (rest === 1) {
    const n = (b[i] as number) << 16;
    out += B64U.charAt(n >> 18) + B64U.charAt((n >> 12) & 63);
  } else if (rest === 2) {
    const n = ((b[i] as number) << 16) | ((b[i + 1] as number) << 8);
    out += B64U.charAt(n >> 18) + B64U.charAt((n >> 12) & 63) + B64U.charAt((n >> 6) & 63);
  }
  return out;
}

/**
 * Strict unpadded base64url. Rejects padding, characters outside the
 * alphabet, impossible lengths and non-zero trailing bits, so each byte
 * string has exactly one accepted spelling.
 */
export function fromB64u(s: string): Uint8Array {
  if (s.length % 4 === 1) throw new DecodeError('base64url: bad length');
  const vals: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const v = B64U_INDEX[s.charAt(i)];
    if (v === undefined) throw new DecodeError('base64url: bad character');
    vals.push(v);
  }
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let i = 0;
  for (; i + 3 < vals.length; i += 4) {
    const n =
      ((vals[i] as number) << 18) |
      ((vals[i + 1] as number) << 12) |
      ((vals[i + 2] as number) << 6) |
      (vals[i + 3] as number);
    out[o++] = n >> 16;
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  const rest = vals.length - i;
  if (rest === 2) {
    const n = ((vals[i] as number) << 6) | (vals[i + 1] as number);
    if ((n & 15) !== 0) throw new DecodeError('base64url: non-canonical trailing bits');
    out[o] = n >> 4;
  } else if (rest === 3) {
    const n =
      ((vals[i] as number) << 12) | ((vals[i + 1] as number) << 6) | (vals[i + 2] as number);
    if ((n & 3) !== 0) throw new DecodeError('base64url: non-canonical trailing bits');
    out[o] = n >> 10;
    out[o + 1] = (n >> 2) & 255;
  }
  return out;
}

/** Constant time over equal lengths; different lengths are simply unequal. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

/** Cursor over a byte string. Every read past the end throws DecodeError. */
export class Reader {
  private readonly b: Uint8Array;
  private pos = 0;

  constructor(b: Uint8Array) {
    this.b = b;
  }

  get remaining(): number {
    return this.b.length - this.pos;
  }

  private take(n: number): Uint8Array {
    if (!Number.isInteger(n) || n < 0) throw new DecodeError(`bad byte count: ${n}`);
    if (n > this.remaining) throw new DecodeError('truncated input');
    const out = this.b.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  private uint(n: 1 | 2 | 4): number {
    let v = 0;
    for (const x of this.take(n)) v = v * 256 + x;
    return v;
  }

  u8(): number {
    return this.uint(1);
  }

  u16(): number {
    return this.uint(2);
  }

  u32(): number {
    return this.uint(4);
  }

  u64(): bigint {
    let v = 0n;
    for (const x of this.take(8)) v = (v << 8n) | BigInt(x);
    return v;
  }

  bytes(n: number): Uint8Array {
    return this.take(n);
  }

  len16(): Uint8Array {
    return this.take(this.u16());
  }

  len32(): Uint8Array {
    return this.take(this.u32());
  }

  /** Throws DecodeError if any byte is left. */
  end(): void {
    if (this.remaining !== 0) throw new DecodeError('trailing bytes');
  }
}

/**
 * A deep copy of plain data: bytes, arrays and objects (bigints and primitives are values). The
 * drivers use it at the Store boundary, so a buffer they later zero-fill is never one a Store
 * keeps, and a record a Store returns is never one the driver zero-fills.
 */
export function cloneData<T>(value: T): T {
  if (value instanceof Uint8Array) return value.slice() as T;
  if (Array.isArray(value)) return value.map((v) => cloneData(v)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneData(v);
    return out as T;
  }
  return value;
}
