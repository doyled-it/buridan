// The platform port for secrets at rest (design 6.2). The app backs it with the iOS Keychain and
// the Android Keystore; core only sees this interface.

/** The closed set of vault entries. */
export type VaultName = 'device' | 'staged' | 'last-couple';

/**
 * `get` returns a copy; `null` means the entry is absent and nothing else. A read the platform
 * could not complete (an invalidated key, a keychain not yet readable, a decryption error) rejects
 * with `VaultUnavailable`. It is never turned into `null`.
 *
 * `put` resolves after the platform confirmed the write; one entry is written atomically. It copies
 * its argument before it returns control, so the caller may zero-fill the buffer it passed at once.
 */
export interface SecretVault {
  get(n: VaultName): Promise<Uint8Array | null>;
  put(n: VaultName, b: Uint8Array): Promise<void>;
  delete(n: VaultName): Promise<void>;
}

/** The vault could not give a trustworthy answer. The message never carries entry bytes. */
export class VaultUnavailable extends Error {
  constructor(message = 'secret vault unavailable') {
    super(message);
    this.name = 'VaultUnavailable';
  }
}
