// The SecretVault over expo-secure-store (app-runtime design 6.2). It holds the phone's identity
// seeds, so it is deliberately plain.
//
// - Each entry is base64url text under `buridan.vault.<name>`. Android keeps it Keystore-wrapped
//   in private preferences, iOS in the Keychain.
// - Writes use AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, no accessGroup and no requireAuthentication
//   (design 6.2.1: never migrated by a backup or the iCloud keychain, readable after the first
//   unlock, not shared with an extension).
// - A read that throws is `VaultUnavailable`. A missing entry is `null`. Nothing here turns a
//   failure into `null`: a boot that read "absent" from a locked keystore would start a fresh
//   identity or leave the wrong space.
// - `put` converts its argument to text before its first await, so the caller can zero-fill the
//   buffer at once. `get` decodes a fresh array on every call.
// - Platform errors are dropped and replaced by a fixed one: their text is not ours to trust to
//   stay free of entry data. The log gets an event name and nothing else.

import * as SecureStore from 'expo-secure-store';
import { VaultUnavailable, fromB64u, toB64u } from '@buridan/core';
import type { SecretVault, VaultName } from '@buridan/core';
import { log } from './log';

const NAMES: ReadonlySet<string> = new Set<VaultName>(['device', 'staged', 'last-couple']);
const KEY_PREFIX = 'buridan.vault.';
const WRITE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

function keyOf(name: VaultName): string {
  if (!NAMES.has(name)) throw new TypeError('unknown vault entry');
  return KEY_PREFIX + name;
}

export function expoSecretVault(): SecretVault {
  return {
    async get(name) {
      const key = keyOf(name);
      let text: string | null;
      try {
        text = await SecureStore.getItemAsync(key);
      } catch {
        log('vault_read_failed');
        throw new VaultUnavailable();
      }
      if (text === null) return null;
      if (typeof text !== 'string') throw new VaultUnavailable();
      try {
        return fromB64u(text);
      } catch {
        log('vault_read_failed');
        throw new VaultUnavailable('secret vault entry is malformed');
      }
    },

    async put(name, bytes) {
      const key = keyOf(name);
      // Before the first await: the text is the copy.
      const text = toB64u(bytes);
      try {
        await SecureStore.setItemAsync(key, text, WRITE_OPTIONS);
      } catch {
        log('vault_write_failed');
        throw new VaultUnavailable('secret vault write failed');
      }
    },

    async delete(name) {
      const key = keyOf(name);
      try {
        await SecureStore.deleteItemAsync(key);
      } catch {
        log('vault_write_failed');
        throw new VaultUnavailable('secret vault write failed');
      }
    },
  };
}
