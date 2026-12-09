import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { concat, len32, u16, z } from '../../src/sync/bytes';
import {
  KDF_LABELS_1A,
  coupleIdOf,
  deviceIdOf,
  fpOf,
  hList,
  kdf,
  sha256,
} from '../../src/sync/kdf';
import {
  ENV_MAX,
  GAP_TIMEOUT_MS,
  HLC_MAX_FUTURE_MS,
  MAX_PAYLOAD,
  MAX_PENDING,
  PAD_BLOCK,
} from '../../src/sync/limits';

const ascii = (s: string): Uint8Array => utf8ToBytes(s);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

describe('limits', () => {
  it('carry the plan values', () => {
    expect(PAD_BLOCK).toBe(256);
    expect(ENV_MAX).toBe(20480);
    expect(MAX_PENDING).toBe(500);
    expect(HLC_MAX_FUTURE_MS).toBe(86_400_000);
    expect(GAP_TIMEOUT_MS).toBe(60_000);
    expect(MAX_PAYLOAD).toBe(16384);
  });
});

describe('kdf', () => {
  it('is HKDF-SHA-256 over Z(label) || ctx', () => {
    const ikm = ramp(32);
    const salt = ramp(8, 100);
    const ctx = ramp(16, 50);
    const expected = hkdf(nobleSha256, ikm, salt, concat(z('pair-id'), ctx), 16);
    expect(kdf(ikm, salt, 'pair-id', ctx, 16)).toEqual(expected);
    expect(kdf(ikm, salt, 'pair-id', ctx, 16).length).toBe(16);
  });

  it('accepts every 1a label', () => {
    expect([...KDF_LABELS_1A]).toEqual([
      'hseal',
      'pair-join',
      'pair-seal',
      'pair-name',
      'pair-mac',
      'pair-id',
      'pair-confirm',
    ]);
    for (const label of KDF_LABELS_1A) {
      expect(kdf(ramp(32), new Uint8Array(), label, new Uint8Array(), 32).length).toBe(32);
    }
  });

  it('changes with the label', () => {
    const a = kdf(ramp(32), new Uint8Array(), 'pair-join', new Uint8Array(), 32);
    const b = kdf(ramp(32), new Uint8Array(), 'pair-seal', new Uint8Array(), 32);
    expect(a).not.toEqual(b);
  });

  it('throws on a reserved 1b label', () => {
    expect(() => kdf(ramp(32), new Uint8Array(), 'rec-auth', new Uint8Array(), 32)).toThrow();
  });

  it('throws on any unknown label', () => {
    for (const label of ['', 'HSEAL', 'hseal ', 'rec-', 'pair', 'dr-fp']) {
      expect(() => kdf(ramp(32), new Uint8Array(), label, new Uint8Array(), 32)).toThrow();
    }
  });
});

describe('sha256', () => {
  it('hashes the concatenation of its parts', () => {
    expect(sha256(ascii('ab'), ascii('c'))).toEqual(nobleSha256(ascii('abc')));
    expect(sha256()).toEqual(nobleSha256(new Uint8Array()));
  });
});

describe('identifiers', () => {
  it('deviceIdOf is the first 16 bytes of SHA-256(Z("device-id") || sign_pk)', () => {
    const pk = ramp(32, 7);
    const expected = nobleSha256(concat(z('device-id'), pk)).slice(0, 16);
    expect(deviceIdOf(pk)).toEqual(expected);
    expect(deviceIdOf(pk).length).toBe(16);
  });

  it('coupleIdOf is the first 16 bytes of SHA-256(Z("couple-id") || couple_nonce)', () => {
    const nonce = ramp(32, 99);
    const expected = nobleSha256(concat(z('couple-id'), nonce)).slice(0, 16);
    expect(coupleIdOf(nonce)).toEqual(expected);
    expect(coupleIdOf(nonce).length).toBe(16);
  });

  it('the two identifiers differ for the same input', () => {
    const x = ramp(32);
    expect(deviceIdOf(x)).not.toEqual(coupleIdOf(x));
  });

  it('fpOf is SHA-256(Z("dr-fp") || DR), 32 bytes', () => {
    const dr = ramp(1265);
    const expected = nobleSha256(concat(z('dr-fp'), dr));
    expect(fpOf(dr)).toEqual(expected);
    expect(fpOf(dr).length).toBe(32);
  });
});

describe('hList', () => {
  it('is SHA-256(u16 count || LEN32(item) ...)', () => {
    const a = ramp(3);
    const b = ramp(5, 40);
    expect(hList([a, b])).toEqual(nobleSha256(concat(u16(2), len32(a), len32(b))));
    expect(hList([])).toEqual(nobleSha256(u16(0)));
  });

  it('is order sensitive and boundary safe', () => {
    const a = ramp(2);
    const b = ramp(2, 10);
    expect(hList([a, b])).not.toEqual(hList([b, a]));
    expect(hList([concat(a, b)])).not.toEqual(hList([a, b]));
  });
});
