import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { concat, len32, u16, z } from './bytes';

/** KDF labels allowed in stage 1a. The rec-* labels are reserved for 1b. */
export const KDF_LABELS_1A = [
  'hseal',
  'pair-join',
  'pair-seal',
  'pair-name',
  'pair-mac',
  'pair-id',
  'pair-confirm',
] as const;

export type KdfLabel1a = (typeof KDF_LABELS_1A)[number];

/** HKDF-SHA-256(ikm, salt, Z(label) || ctx, n). Throws on a label outside 1a. */
export function kdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  label: string,
  ctx: Uint8Array,
  n: number,
): Uint8Array {
  if (!(KDF_LABELS_1A as readonly string[]).includes(label)) {
    throw new Error(`unknown KDF label: ${label}`);
  }
  return hkdf(nobleSha256, ikm, salt, concat(z(label), ctx), n);
}

export function sha256(...parts: Uint8Array[]): Uint8Array {
  return nobleSha256(concat(...parts));
}

/** device_id: SHA-256(Z("device-id") || sign_pk)[0..16]. */
export function deviceIdOf(signPk: Uint8Array): Uint8Array {
  return sha256(z('device-id'), signPk).slice(0, 16);
}

/** couple_id: SHA-256(Z("couple-id") || couple_nonce)[0..16]. */
export function coupleIdOf(coupleNonce: Uint8Array): Uint8Array {
  return sha256(z('couple-id'), coupleNonce).slice(0, 16);
}

/** FP(DR): SHA-256(Z("dr-fp") || DR). */
export function fpOf(dr: Uint8Array): Uint8Array {
  return sha256(z('dr-fp'), dr);
}

/** H_list(items) = SHA-256(u16 count || LEN32(item) ...). */
export function hList(items: Uint8Array[]): Uint8Array {
  return sha256(u16(items.length), ...items.map(len32));
}
