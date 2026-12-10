import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { concat } from './bytes';
import { kdf, sha256 } from './kdf';
import { OpenError } from './seal';

// HybridSeal (section 1 of the sync protocol):
//   (kct, ss) = XWing.encaps(pk)
//   key       = KDF(ss || extra, "", "hseal", SHA-256(aad), 32)
//   output    = kct(1120) || nonce(24) || AEAD(key, nonce, aad, pt)
// Pure: the KEM randomness and the nonce come in as arguments.

export const KEM_PK_LEN = 1216;
export const KEM_SK_LEN = 32;
export const KEM_CT_LEN = 1120;
export const MSG_RAND_LEN = 64;
const NONCE_LEN = 24;
const TAG_LEN = 16;

/** Smallest valid sealed blob: kct, nonce and an empty plaintext's tag. */
export const HYBRID_MIN_LEN = KEM_CT_LEN + NONCE_LEN + TAG_LEN;

const NO_SALT = new Uint8Array(0);

function sized(b: Uint8Array, n: number, name: string): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) {
    throw new Error(`${name} must be ${n} bytes`);
  }
  return b;
}

function hsealKey(ss: Uint8Array, extra: Uint8Array, aad: Uint8Array): Uint8Array {
  return kdf(concat(ss, extra), NO_SALT, 'hseal', sha256(aad), 32);
}

/**
 * Derives the X-Wing keypair for a 32-byte seed (the same derivation the
 * vectors use for xwing_seed). kemSk is the 32-byte seed form that hybridOpen
 * takes. The seed comes from the caller's randomness port.
 */
export function xwingKeypair(seed: Uint8Array): { kemPk: Uint8Array; kemSk: Uint8Array } {
  sized(seed, 32, 'seed');
  const kem = ml_kem768_x25519.keygen(seed);
  return { kemPk: kem.publicKey, kemSk: kem.secretKey };
}

export type HybridSealParams = {
  /** The recipient's X-Wing public key (1216 bytes). */
  kemPk: Uint8Array;
  /** Extra keying material mixed in after the KEM secret (empty is allowed). */
  extra: Uint8Array;
  aad: Uint8Array;
  pt: Uint8Array;
  /** 64 random bytes for the encapsulation. */
  msgRand: Uint8Array;
  /** 24 random bytes. */
  nonce: Uint8Array;
};

export function hybridSeal(p: HybridSealParams): Uint8Array {
  sized(p.kemPk, KEM_PK_LEN, 'kemPk');
  sized(p.msgRand, MSG_RAND_LEN, 'msgRand');
  sized(p.nonce, NONCE_LEN, 'nonce');
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(p.kemPk, p.msgRand);
  const key = hsealKey(sharedSecret, p.extra, p.aad);
  const ct = xchacha20poly1305(key, p.nonce, p.aad).encrypt(p.pt);
  return concat(cipherText, p.nonce, ct);
}

export type HybridOpenParams = {
  /** The recipient's X-Wing secret key (32 bytes). */
  kemSk: Uint8Array;
  extra: Uint8Array;
  aad: Uint8Array;
  sealed: Uint8Array;
};

/** Throws OpenError on any failure, including a blob that is too short. */
export function hybridOpen(p: HybridOpenParams): Uint8Array {
  sized(p.kemSk, KEM_SK_LEN, 'kemSk');
  if (!(p.sealed instanceof Uint8Array) || p.sealed.length < HYBRID_MIN_LEN) {
    throw new OpenError('malformed', 'sealed blob shorter than kct, nonce and tag');
  }
  const kct = p.sealed.subarray(0, KEM_CT_LEN);
  const nonce = p.sealed.subarray(KEM_CT_LEN, KEM_CT_LEN + NONCE_LEN);
  const ct = p.sealed.subarray(KEM_CT_LEN + NONCE_LEN);
  try {
    // X-Wing decapsulation never fails on a well-sized ct (implicit
    // rejection), so a wrong key or ct shows up as an AEAD failure below.
    const ss = ml_kem768_x25519.decapsulate(kct, p.kemSk);
    const key = hsealKey(ss, p.extra, p.aad);
    return xchacha20poly1305(key, nonce, p.aad).decrypt(ct);
  } catch {
    throw new OpenError('aead', 'hybrid open failed');
  }
}
