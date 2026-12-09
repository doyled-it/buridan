import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it } from 'vitest';
import fixture from '../vectors/xwing-draft.json';
import { concat, equalBytes } from '../../src/sync/bytes';
import { HYBRID_MIN_LEN, hybridOpen, hybridSeal } from '../../src/sync/hybrid';
import { kdf, sha256 } from '../../src/sync/kdf';
import { OpenError } from '../../src/sync/seal';

const v0 = fixture.vectors[0] as (typeof fixture.vectors)[number];
const kemPk = hexToBytes(v0.pk);
const kemSk = hexToBytes(v0.sk);
const msgRand = hexToBytes(v0.eseed);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);
const nonce = ramp(24, 40);
const extra = ramp(32, 7);
const aad = ramp(20, 90);
const pt = ramp(100, 3);

function seal(over: Partial<Parameters<typeof hybridSeal>[0]> = {}): Uint8Array {
  return hybridSeal({ kemPk, extra, aad, pt, msgRand, nonce, ...over });
}

function openCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpenError) return e.code;
    throw e;
  }
  return 'no error';
}

describe('hybridSeal and hybridOpen', () => {
  it('hybridSeal then hybridOpen round trips with msgRand from the first draft vector', () => {
    const sealed = seal();
    expect(sealed.length).toBe(1120 + 24 + pt.length + 16);
    // kct is exactly the draft ciphertext, then the nonce we passed.
    expect(bytesToHex(sealed.subarray(0, 1120))).toBe(v0.ct);
    expect(equalBytes(sealed.subarray(1120, 1144), nonce)).toBe(true);
    expect(equalBytes(hybridOpen({ kemSk, extra, aad, sealed }), pt)).toBe(true);
  });

  it('derives the key as KDF(ss || extra, empty, hseal, SHA-256(aad), 32)', () => {
    const sealed = seal();
    const key = kdf(concat(hexToBytes(v0.ss), extra), new Uint8Array(0), 'hseal', sha256(aad), 32);
    const inner = xchacha20poly1305(key, nonce, aad).decrypt(sealed.subarray(1144));
    expect(equalBytes(inner, pt)).toBe(true);
  });

  it('accepts an empty plaintext and an empty extra', () => {
    const sealed = seal({ pt: new Uint8Array(0), extra: new Uint8Array(0) });
    expect(sealed.length).toBe(HYBRID_MIN_LEN);
    const out = hybridOpen({ kemSk, extra: new Uint8Array(0), aad, sealed });
    expect(out.length).toBe(0);
  });

  it('wrong extra or wrong aad fails', () => {
    const sealed = seal();
    expect(openCode(() => hybridOpen({ kemSk, extra: ramp(32, 8), aad, sealed }))).toBe('aead');
    expect(openCode(() => hybridOpen({ kemSk, extra: new Uint8Array(0), aad, sealed }))).toBe(
      'aead',
    );
    expect(openCode(() => hybridOpen({ kemSk, extra, aad: ramp(20, 91), sealed }))).toBe('aead');
    expect(openCode(() => hybridOpen({ kemSk, extra, aad: new Uint8Array(0), sealed }))).toBe(
      'aead',
    );
  });

  it('fails under another KEM secret key', () => {
    const other = ml_kem768_x25519.keygen(ramp(32, 200)).secretKey;
    expect(openCode(() => hybridOpen({ kemSk: other, extra, aad, sealed: seal() }))).toBe('aead');
  });

  it('fails on any flipped byte of kct, nonce or ciphertext', () => {
    const sealed = seal();
    for (const at of [0, 1119, 1120, 1143, 1144, sealed.length - 1]) {
      const bad = sealed.slice();
      bad[at] = (bad[at] as number) ^ 1;
      expect(openCode(() => hybridOpen({ kemSk, extra, aad, sealed: bad }))).toBe('aead');
    }
  });

  it('rejects anything shorter than kct, nonce and tag, and never reads past the end', () => {
    const sealed = seal();
    for (const n of [0, 1, 1119, 1120, 1143, 1144, HYBRID_MIN_LEN - 1]) {
      expect(openCode(() => hybridOpen({ kemSk, extra, aad, sealed: sealed.slice(0, n) }))).toBe(
        'malformed',
      );
    }
    // A truncated body that still clears the minimum fails the AEAD.
    expect(
      openCode(() => hybridOpen({ kemSk, extra, aad, sealed: sealed.slice(0, HYBRID_MIN_LEN) })),
    ).toBe('aead');
  });

  it('rejects wrongly sized inputs with a plain error', () => {
    expect(() => seal({ kemPk: kemPk.slice(1) })).toThrow(/kemPk/);
    expect(() => seal({ msgRand: msgRand.slice(1) })).toThrow(/msgRand/);
    expect(() => seal({ nonce: nonce.slice(1) })).toThrow(/nonce/);
    expect(() => hybridOpen({ kemSk: kemSk.slice(1), extra, aad, sealed: seal() })).toThrow(
      /kemSk/,
    );
  });
});
