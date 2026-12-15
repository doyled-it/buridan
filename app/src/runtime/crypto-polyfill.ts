// Installs `crypto.getRandomValues` from expo-crypto when the runtime has none. Hermes has no
// `globalThis.crypto`; the @noble curves probe `globalThis.crypto.getRandomValues` once when they
// load and, finding none, silently skip the blinding of their secret multiplications (Ed25519
// key generation and signing). That makes this module a side effect that must run BEFORE anything
// from `@buridan/core` is loaded: `index.ts` imports it first, and a test pins that order.
//
// An existing `getRandomValues` is never replaced. Nothing here exports a value.

import { getRandomValuesFromExpo } from './platform/random';

type CryptoLike = { getRandomValues?: unknown };
const root = globalThis as { crypto?: CryptoLike };

if (root.crypto === undefined || root.crypto === null) {
  Object.defineProperty(globalThis, 'crypto', {
    value: { getRandomValues: getRandomValuesFromExpo },
    configurable: true,
    writable: true,
    enumerable: false,
  });
} else if (typeof root.crypto.getRandomValues !== 'function') {
  Object.defineProperty(root.crypto, 'getRandomValues', {
    value: getRandomValuesFromExpo,
    configurable: true,
    writable: true,
    enumerable: false,
  });
}
