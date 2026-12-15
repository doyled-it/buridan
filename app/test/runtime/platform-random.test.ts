import * as Crypto from 'expo-crypto';
import { expoRandom } from '../../src/runtime/platform/random';
import { systemClock } from '../../src/runtime/platform/clock';

// expo-crypto's native module is not loaded in Jest. This stand-in is deterministic and says how it
// was called; it is a test double, not a source of randomness.
let mockNext = 1;
jest.mock('expo-crypto', () => ({
  getRandomBytes: jest.fn((n: number) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (mockNext++ * 37) % 256;
    return out;
  }),
}));

const mockVault = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
  getItemAsync: jest.fn(async (k: string) => mockVault.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockVault.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockVault.delete(k);
  }),
}));

beforeEach(() => {
  mockNext = 1;
  mockVault.clear();
  (Crypto.getRandomBytes as jest.Mock).mockClear();
});

describe('expoRandom', () => {
  it('draws its bytes from expo-crypto', () => {
    const bytes = expoRandom().bytes(5);
    expect(Crypto.getRandomBytes).toHaveBeenCalledWith(5);
    expect(bytes).toEqual(Uint8Array.from([37, 74, 111, 148, 185]));
    expect(bytes).toBeInstanceOf(Uint8Array);
  });

  it('returns a fresh array each call, not a view of the platform buffer', () => {
    const r = expoRandom();
    const a = r.bytes(4);
    const b = r.bytes(4);
    expect(a).not.toEqual(b);
    a.fill(0);
    expect(b.some((x) => x !== 0)).toBe(true);
  });

  it('refuses a count that is not a whole number of bytes', () => {
    const r = expoRandom();
    expect(() => r.bytes(-1)).toThrow();
    expect(() => r.bytes(1.5)).toThrow();
    expect(() => r.bytes(Number.NaN)).toThrow();
    expect(() => r.bytes(2 ** 31)).toThrow();
    expect(Crypto.getRandomBytes).not.toHaveBeenCalled();
  });

  it('refuses above 1024 bytes, the most expo-crypto getRandomBytes takes, and serves 1024', () => {
    const r = expoRandom();
    expect(() => r.bytes(1025)).toThrow(RangeError);
    expect(Crypto.getRandomBytes).not.toHaveBeenCalled();
    expect(r.bytes(1024)).toHaveLength(1024);
    expect(Crypto.getRandomBytes).toHaveBeenCalledWith(1024);
  });

  it('an empty draw is an empty array', () => {
    expect(expoRandom().bytes(0)).toHaveLength(0);
  });
});

describe('systemClock', () => {
  it('reads Date.now as bigint ms', () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(1_800_000_000_123);
      expect(systemClock().now()).toBe(1_800_000_000_123n);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('without globalThis.crypto', () => {
  const g = globalThis as { crypto?: unknown };
  let saved: PropertyDescriptor | undefined;
  beforeEach(() => {
    saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  });
  afterEach(() => {
    if (saved) Object.defineProperty(globalThis, 'crypto', saved);
    else delete g.crypto;
  });

  it('device keys and a relay call work with only the platform adapters', async () => {
    expect(g.crypto).toBeUndefined();
    // Core and the adapters load fresh with no global crypto, as they do on Hermes: the noble
    // curves probe the platform RNG when they load.
    jest.resetModules();
    const core = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
    const { expoRandom: freshRandom } = jest.requireActual<{ expoRandom: typeof expoRandom }>(
      '../../src/runtime/platform/random',
    );
    const { expoSecretVault } = jest.requireActual<{
      expoSecretVault: typeof import('../../src/runtime/platform/secret-vault').expoSecretVault;
    }>('../../src/runtime/platform/secret-vault');
    const random = freshRandom();
    const keys = core.createDeviceKeys(expoSecretVault(), 'device');
    const { signPk } = await keys.generateDevice({ sign: random.bytes(32), kem: random.bytes(32) });
    expect(signPk).toHaveLength(32);

    const sent: Array<{ method: string; url: string }> = [];
    const { transport } = core.createRelayTransport({
      config: { baseUrl: 'https://relay.example', allowInsecure: false },
      http: {
        request: async (r) => {
          sent.push({ method: r.method, url: r.url });
          return { status: 200, body: new TextEncoder().encode('{}') };
        },
      },
      openSocket: () => {
        throw new Error('no socket in this test');
      },
      keys,
      clock: systemClock(),
      scheduler: { after: () => () => undefined },
    });
    const res = await transport.putInvite({
      coupleId: random.bytes(16),
      verifier: random.bytes(32),
      expiresAtMs: systemClock().now() + 120_000n,
    });
    expect(res).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('PUT');
  });
});
