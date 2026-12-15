import { getRandomBytes } from 'expo-crypto';
import type { Random } from '@buridan/core';

// The platform CSPRNG through expo-crypto. This is the only source of randomness core can see;
// `globalThis.crypto` is never read.
const MAX_BYTES = 1 << 20;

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
