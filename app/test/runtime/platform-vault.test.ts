import { VaultUnavailable, fromB64u, toB64u } from '@buridan/core';
import * as SecureStore from 'expo-secure-store';
import { expoSecretVault } from '../../src/runtime/platform/secret-vault';

// A fake keychain. `failRead` makes the next reads throw, as a locked or invalidated keystore does.
const mockStore = new Map<string, string>();
const mockCalls: Array<{ fn: string; key: string; options?: Record<string, unknown> }> = [];
let mockFailRead = false;
let mockFailWrite = false;

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
  getItemAsync: jest.fn(async (key: string, options?: Record<string, unknown>) => {
    mockCalls.push({ fn: 'get', key, ...(options ? { options } : {}) });
    if (mockFailRead) throw new Error('keychain says: secret-looking detail');
    return mockStore.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string, options?: Record<string, unknown>) => {
    mockCalls.push({ fn: 'set', key, ...(options ? { options } : {}) });
    if (mockFailWrite) throw new Error('write failed');
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string, options?: Record<string, unknown>) => {
    mockCalls.push({ fn: 'delete', key, ...(options ? { options } : {}) });
    mockStore.delete(key);
  }),
}));

beforeEach(() => {
  mockStore.clear();
  mockCalls.length = 0;
  mockFailRead = false;
  mockFailWrite = false;
});

const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);

describe('expoSecretVault', () => {
  it('reads a missing entry as null', async () => {
    const vault = expoSecretVault();
    await expect(vault.get('device')).resolves.toBeNull();
    await expect(vault.get('staged')).resolves.toBeNull();
    await expect(vault.get('last-couple')).resolves.toBeNull();
  });

  it('round trips bytes as base64url text', async () => {
    const vault = expoSecretVault();
    const seed = Uint8Array.from({ length: 65 }, (_, i) => (i * 7 + 250) % 256);
    await vault.put('device', seed);
    const stored = [...mockStore.values()];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toBe(toB64u(seed));
    expect(await vault.get('device')).toEqual(seed);
  });

  it('keeps the three entries apart', async () => {
    const vault = expoSecretVault();
    await vault.put('device', bytes(1));
    await vault.put('staged', bytes(2));
    await vault.put('last-couple', bytes(3));
    expect(await vault.get('device')).toEqual(bytes(1));
    expect(await vault.get('staged')).toEqual(bytes(2));
    expect(await vault.get('last-couple')).toEqual(bytes(3));
    await vault.delete('staged');
    expect(await vault.get('staged')).toBeNull();
    expect(await vault.get('device')).toEqual(bytes(1));
  });

  it('delete of a missing entry resolves', async () => {
    await expect(expoSecretVault().delete('device')).resolves.toBeUndefined();
  });

  it('a thrown read is VaultUnavailable and never null', async () => {
    const vault = expoSecretVault();
    await vault.put('device', bytes(9, 9, 9));
    mockFailRead = true;
    const failure = await vault.get('device').then(
      () => null,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(VaultUnavailable);
    // The platform's message is not passed on.
    expect((failure as Error).message).not.toContain('secret-looking');
  });

  it('an entry that is not base64url text is VaultUnavailable, not null', async () => {
    const vault = expoSecretVault();
    mockStore.set('buridan.vault.device', 'not base64url!!');
    await expect(vault.get('device')).rejects.toBeInstanceOf(VaultUnavailable);
  });

  it('a failed write rejects with VaultUnavailable', async () => {
    mockFailWrite = true;
    await expect(expoSecretVault().put('device', bytes(1))).rejects.toBeInstanceOf(
      VaultUnavailable,
    );
  });

  it('writes use AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, no accessGroup and no authentication', async () => {
    const vault = expoSecretVault();
    await vault.put('device', bytes(1, 2, 3));
    const write = mockCalls.find((c) => c.fn === 'set');
    expect(write?.options).toEqual({
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
    expect(write?.options).not.toHaveProperty('accessGroup');
    expect(write?.options).not.toHaveProperty('requireAuthentication');
  });

  it('reads and deletes use the same service as writes and set no accessGroup', async () => {
    const vault = expoSecretVault();
    await vault.put('device', bytes(1));
    await vault.get('device');
    await vault.delete('device');
    for (const c of mockCalls) {
      expect(c.options ?? {}).not.toHaveProperty('accessGroup');
      expect(c.options ?? {}).not.toHaveProperty('requireAuthentication');
    }
  });

  it('put copies its argument', async () => {
    const vault = expoSecretVault();
    const passed = bytes(1, 2, 3, 4);
    const put = vault.put('device', passed);
    // Core zero-fills the buffer it passed as soon as it can, also before the put settles.
    passed.fill(0);
    await put;
    expect(await vault.get('device')).toEqual(bytes(1, 2, 3, 4));
  });

  it('get returns a copy each time', async () => {
    const vault = expoSecretVault();
    await vault.put('device', bytes(5, 6));
    const first = (await vault.get('device')) as Uint8Array;
    first.fill(0);
    expect(await vault.get('device')).toEqual(bytes(5, 6));
  });

  it('refuses a name outside the closed set', async () => {
    const vault = expoSecretVault();
    // @ts-expect-error not a VaultName
    await expect(vault.get('other')).rejects.toBeInstanceOf(Error);
    // @ts-expect-error not a VaultName
    await expect(vault.put('../x', bytes(1))).rejects.toBeInstanceOf(Error);
    expect(mockCalls).toHaveLength(0);
  });

  it('decodes what core encodes', () => {
    // Sanity for the codec the adapter relies on.
    expect(fromB64u(toB64u(bytes(255, 0, 1)))).toEqual(bytes(255, 0, 1));
  });
});
