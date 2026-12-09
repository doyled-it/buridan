import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it } from 'vitest';
import fixture from '../vectors/xwing-draft.json';

// Known answers from the X-Wing draft (see source in the fixture). If any of
// these fail, the library is not the X-Wing in the draft and nothing built on
// it can be trusted. Do not adapt the expectations.

describe('X-Wing known answers (ml_kem768_x25519)', () => {
  it('records where the vectors came from', () => {
    expect(fixture.source.url).toMatch(/^https:\/\//);
    expect(fixture.source.revision).toMatch(/draft-connolly-cfrg-xwing-kem-\d+/);
    expect(fixture.source.fetchedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(fixture.source.sha256OfSource).toMatch(/^[0-9a-f]{64}$/);
    expect(fixture.vectors.length).toBeGreaterThan(0);
  });

  it('has the sizes the envelope depends on', () => {
    expect(ml_kem768_x25519.lengths.publicKey).toBe(1216);
    expect(ml_kem768_x25519.lengths.cipherText).toBe(1120);
    expect(ml_kem768_x25519.lengths.seed).toBe(32);
    expect(ml_kem768_x25519.lengths.msgRand).toBe(64);
    for (const v of fixture.vectors) {
      expect(hexToBytes(v.seed).length).toBe(32);
      expect(hexToBytes(v.sk).length).toBe(32);
      expect(hexToBytes(v.pk).length).toBe(1216);
      expect(hexToBytes(v.eseed).length).toBe(64);
      expect(hexToBytes(v.ct).length).toBe(1120);
      expect(hexToBytes(v.ss).length).toBe(32);
    }
  });

  fixture.vectors.forEach((v, i) => {
    describe(`draft vector ${i}`, () => {
      it('keygen from seed reproduces pk', () => {
        const { secretKey, publicKey } = ml_kem768_x25519.keygen(hexToBytes(v.seed));
        expect(bytesToHex(publicKey)).toBe(v.pk);
        expect(bytesToHex(secretKey)).toBe(v.sk);
        expect(publicKey.length).toBe(1216);
      });

      it('decapsulate draft ct with draft sk gives draft ss', () => {
        const ss = ml_kem768_x25519.decapsulate(hexToBytes(v.ct), hexToBytes(v.sk));
        expect(bytesToHex(ss)).toBe(v.ss);
        expect(ss.length).toBe(32);
      });

      it('encapsulate with draft eseed as msgRand reproduces ct and ss', () => {
        const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(
          hexToBytes(v.pk),
          hexToBytes(v.eseed),
        );
        expect(bytesToHex(cipherText)).toBe(v.ct);
        expect(bytesToHex(sharedSecret)).toBe(v.ss);
        expect(cipherText.length).toBe(1120);
        expect(sharedSecret.length).toBe(32);
      });
    });
  });
});
