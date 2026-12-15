import { getRandomBytes } from 'expo-crypto';
import type { Random } from '@buridan/core';

// The platform CSPRNG through expo-crypto. This is the only source of randomness core can see;
// `globalThis.crypto` is never read here. expo-crypto's `getRandomBytes` throws for a count above
// 1024, so that is the most one call asks for and larger fills go in pieces.
export const MAX_BYTES = 1024;

export function expoRandom(): Random {
  return {
    bytes(n: number): Uint8Array {
      if (!Number.isInteger(n) || n < 0 || n > MAX_BYTES) throw new RangeError('bad byte count');
      if (n === 0) return new Uint8Array(0);
      // A copy, so the caller owns a plain array and may zero-fill it.
      return new Uint8Array(getRandomBytes(n));
    },
  };
}

/** The most the Web Crypto API lets one `getRandomValues` call fill. */
const WEB_CRYPTO_MAX_BYTES = 65536;

type IntegerArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | BigInt64Array
  | BigUint64Array;

function isIntegerArray(v: unknown): v is IntegerArray {
  return (
    ArrayBuffer.isView(v) &&
    !(v instanceof DataView) &&
    !(v instanceof Float32Array) &&
    !(v instanceof Float64Array)
  );
}

/**
 * `crypto.getRandomValues` over expo-crypto, for the one global the noble curves look at. It
 * follows the Web Crypto contract: an integer typed array, at most 65536 bytes, filled in place
 * and returned. The platform call is made in pieces of at most `MAX_BYTES`.
 */
export function getRandomValuesFromExpo<T extends ArrayBufferView>(view: T): T {
  if (!isIntegerArray(view)) throw new TypeError('getRandomValues needs an integer typed array');
  if (view.byteLength > WEB_CRYPTO_MAX_BYTES) {
    throw new RangeError('getRandomValues: too many bytes requested');
  }
  const out = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let at = 0; at < out.length; at += MAX_BYTES) {
    const want = Math.min(MAX_BYTES, out.length - at);
    const got = getRandomBytes(want);
    out.set(got.length === want ? got : got.subarray(0, want), at);
    got.fill(0);
  }
  return view;
}
