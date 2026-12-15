import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { KEYCHAIN_SERVICE, SECRET_KEY, SECRET_VALUE } from './identity';

/**
 * Writes the smoke secret and reads it back through expo-secure-store.
 * On iOS the item goes into the shared keychain access group (`accessGroup` is passed verbatim to
 * kSecAttrAccessGroup, so it must be the full "<TEAMID>.<suffix>" string). On Android the same call
 * uses the Keystore-backed store and ignores `accessGroup`.
 */
export async function runSecretStoreCheck(accessGroup: string): Promise<string> {
  const options: SecureStore.SecureStoreOptions = {
    keychainService: KEYCHAIN_SERVICE,
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    ...(Platform.OS === 'ios' ? { accessGroup } : {}),
  };
  // Start from nothing so a leftover item from an older build cannot make the check pass.
  await SecureStore.deleteItemAsync(SECRET_KEY, options).catch(() => undefined);
  await SecureStore.setItemAsync(SECRET_KEY, SECRET_VALUE, options);
  const value = await SecureStore.getItemAsync(SECRET_KEY, options);
  if (value === null) throw new Error('Item was written but read back as null.');
  return value;
}
