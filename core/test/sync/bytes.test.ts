import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DecodeError,
  Reader,
  concat,
  equalBytes,
  fromB64u,
  len16,
  len32,
  toB64u,
  u16,
  u32,
  u64,
  u8,
  z,
} from '../../src/sync/bytes';

const hex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bytesArb = fc.uint8Array({ minLength: 0, maxLength: 64 });

describe('integer encoders', () => {
  it('encode big-endian at the boundaries', () => {
    expect(hex(u8(0))).toBe('00');
    expect(hex(u8(255))).toBe('ff');
    expect(hex(u16(0x0102))).toBe('0102');
    expect(hex(u16(65535))).toBe('ffff');
    expect(hex(u32(0x01020304))).toBe('01020304');
    expect(hex(u32(0xffffffff))).toBe('ffffffff');
    expect(hex(u64(0n))).toBe('0000000000000000');
    expect(hex(u64(0x0102030405060708n))).toBe('0102030405060708');
    expect(hex(u64(2n ** 64n - 1n))).toBe('ffffffffffffffff');
  });

  it('u16 65536 throws RangeError', () => {
    expect(() => u16(65536)).toThrow(RangeError);
  });

  it('reject out of range and non-integer values', () => {
    expect(() => u8(256)).toThrow(RangeError);
    expect(() => u8(-1)).toThrow(RangeError);
    expect(() => u16(-1)).toThrow(RangeError);
    expect(() => u32(2 ** 32)).toThrow(RangeError);
    expect(() => u32(-1)).toThrow(RangeError);
    expect(() => u64(-1n)).toThrow(RangeError);
    expect(() => u64(2n ** 64n)).toThrow(RangeError);
    expect(() => u8(1.5)).toThrow(RangeError);
    expect(() => u16(Number.NaN)).toThrow(RangeError);
    expect(() => u32(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('concat, len16, len32, z', () => {
  it('concat joins parts in order and handles no parts', () => {
    expect(hex(concat(new Uint8Array([1, 2]), new Uint8Array(), new Uint8Array([3])))).toBe(
      '010203',
    );
    expect(concat().length).toBe(0);
  });

  it('len16 and len32 prefix a big-endian length', () => {
    expect(hex(len16(new Uint8Array([9, 8])))).toBe('00020908');
    expect(hex(len32(new Uint8Array([9, 8])))).toBe('000000020908');
    expect(hex(len16(new Uint8Array()))).toBe('0000');
  });

  it('len16 throws RangeError above 65535 bytes', () => {
    expect(() => len16(new Uint8Array(65536))).toThrow(RangeError);
    expect(len16(new Uint8Array(65535)).length).toBe(65537);
  });

  it('z("x") is buridan/v1/x plus a 0x00 byte', () => {
    const expected = new Uint8Array([...'buridan/v1/x'].map((c) => c.charCodeAt(0)).concat(0));
    expect(z('x')).toEqual(expected);
    expect(z('x').length).toBe('buridan/v1/x'.length + 1);
  });
});

describe('Reader', () => {
  it('reads values in order and ends cleanly', () => {
    const b = concat(
      u8(7),
      u16(0x0102),
      u32(0x03040506),
      u64(2n ** 64n - 1n),
      len16(new Uint8Array([1, 2, 3])),
      len32(new Uint8Array([4, 5])),
      new Uint8Array([9]),
    );
    const r = new Reader(b);
    expect(r.u8()).toBe(7);
    expect(r.u16()).toBe(0x0102);
    expect(r.u32()).toBe(0x03040506);
    expect(r.u64()).toBe(2n ** 64n - 1n);
    expect(r.len16()).toEqual(new Uint8Array([1, 2, 3]));
    expect(r.len32()).toEqual(new Uint8Array([4, 5]));
    expect(r.remaining).toBe(1);
    expect(r.bytes(1)).toEqual(new Uint8Array([9]));
    expect(r.remaining).toBe(0);
    expect(() => r.end()).not.toThrow();
  });

  it('throws DecodeError on a short read of every kind', () => {
    expect(() => new Reader(new Uint8Array()).u8()).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array(1)).u16()).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array(3)).u32()).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array(7)).u64()).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array(2)).bytes(3)).toThrow(DecodeError);
  });

  it('throws on a length prefix that exceeds the remaining bytes', () => {
    expect(() => new Reader(new Uint8Array([0, 5, 1, 2])).len16()).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array([0, 0, 0, 5, 1])).len32()).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array([0xff, 0xff, 0xff, 0xff])).len32()).toThrow(DecodeError);
  });

  it('does not advance past the end after a failed read', () => {
    const r = new Reader(new Uint8Array([1, 2]));
    expect(() => r.u32()).toThrow(DecodeError);
    expect(r.u16()).toBe(0x0102);
  });

  it('end() throws DecodeError on trailing bytes', () => {
    const r = new Reader(new Uint8Array([1, 2]));
    r.u8();
    expect(() => r.end()).toThrow(DecodeError);
  });

  it('rejects negative and fractional byte counts', () => {
    expect(() => new Reader(new Uint8Array(4)).bytes(-1)).toThrow(DecodeError);
    expect(() => new Reader(new Uint8Array(4)).bytes(1.5)).toThrow(DecodeError);
  });

  it('bytes() returns a copy, not a view of the input', () => {
    const src = new Uint8Array([1, 2, 3]);
    const out = new Reader(src).bytes(3);
    src[0] = 99;
    expect(out[0]).toBe(1);
  });

  it('DecodeError is an Error with its own name', () => {
    const e = new DecodeError('x');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('DecodeError');
  });
});

describe('base64url', () => {
  it('matches known unpadded encodings', () => {
    expect(toB64u(new Uint8Array())).toBe('');
    expect(toB64u(new Uint8Array([0x66]))).toBe('Zg');
    expect(toB64u(new Uint8Array([0x66, 0x6f]))).toBe('Zm8');
    expect(toB64u(new Uint8Array([0x66, 0x6f, 0x6f]))).toBe('Zm9v');
    expect(toB64u(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-');
  });

  it('round trips any bytes', () => {
    fc.assert(
      fc.property(bytesArb, (b) => {
        expect(fromB64u(toB64u(b))).toEqual(b);
      }),
    );
  });

  it('fromB64u rejects =', () => {
    expect(() => fromB64u('Zg==')).toThrow(DecodeError);
    expect(() => fromB64u('Zm8=')).toThrow(DecodeError);
  });

  it('fromB64u rejects non-alphabet characters', () => {
    for (const s of ['Zm9v+', 'Zm/v', 'Zm 9', 'Zm9v\n', 'Zm9é', '*', 'Zm9v=']) {
      expect(() => fromB64u(s)).toThrow(DecodeError);
    }
  });

  it('fromB64u rejects impossible lengths and non-canonical trailing bits', () => {
    expect(() => fromB64u('A')).toThrow(DecodeError);
    expect(() => fromB64u('Zh')).toThrow(DecodeError);
    expect(() => fromB64u('Zm8')).not.toThrow();
    expect(() => fromB64u('Zm-')).toThrow(DecodeError);
  });
});

describe('equalBytes', () => {
  it('compares contents and lengths', () => {
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1]))).toBe(false);
    expect(equalBytes(new Uint8Array(), new Uint8Array())).toBe(true);
  });
});
