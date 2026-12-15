import * as Crypto from 'expo-crypto';

// expo-crypto's native module is not loaded in Jest. This stand-in is deterministic and records
// its calls; it is a test double, not a source of randomness. Like the real one it throws above
// 1024 bytes.
let mockNext = 1;
jest.mock('expo-crypto', () => ({
  getRandomBytes: jest.fn((n: number) => {
    if (n > 1024) throw new Error('too many bytes');
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (mockNext++ * 37) % 256;
    return out;
  }),
}));

const g = globalThis as { crypto?: { getRandomValues?: unknown } };

let saved: PropertyDescriptor | undefined;
beforeEach(() => {
  mockNext = 1;
  (Crypto.getRandomBytes as jest.Mock).mockClear();
  saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
});
afterEach(() => {
  if (saved) Object.defineProperty(globalThis, 'crypto', saved);
  else delete g.crypto;
});

function removeCrypto(): void {
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
}

function loadPolyfill(): void {
  jest.isolateModules(() => {
    jest.requireActual('../../src/runtime/crypto-polyfill');
  });
}

describe('crypto polyfill', () => {
  it('creates globalThis.crypto and a getRandomValues backed by expo-crypto when there is none', () => {
    removeCrypto();
    loadPolyfill();
    const crypto = g.crypto as { getRandomValues: (a: Uint8Array) => Uint8Array };
    expect(typeof crypto.getRandomValues).toBe('function');
    const a = new Uint8Array(5);
    expect(crypto.getRandomValues(a)).toBe(a);
    expect(a).toEqual(Uint8Array.from([37, 74, 111, 148, 185]));
    expect(Crypto.getRandomBytes).toHaveBeenCalledWith(5);
  });

  it('never replaces an existing getRandomValues', () => {
    const existing = jest.fn();
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: existing },
      configurable: true,
    });
    loadPolyfill();
    expect(g.crypto?.getRandomValues).toBe(existing);
    expect(Crypto.getRandomBytes).not.toHaveBeenCalled();
  });

  it('adds getRandomValues to a crypto object that has none, keeping its other members', () => {
    const subtle = {};
    Object.defineProperty(globalThis, 'crypto', { value: { subtle }, configurable: true });
    loadPolyfill();
    const crypto = g.crypto as { subtle: unknown; getRandomValues: unknown };
    expect(crypto.subtle).toBe(subtle);
    expect(typeof crypto.getRandomValues).toBe('function');
  });

  it('fills a large array in pieces of at most 1024 bytes', () => {
    removeCrypto();
    loadPolyfill();
    const crypto = g.crypto as { getRandomValues: (a: Uint8Array) => Uint8Array };
    const big = new Uint8Array(3000);
    crypto.getRandomValues(big);
    const counts = (Crypto.getRandomBytes as jest.Mock).mock.calls.map((c: [number]) => c[0]);
    expect(counts).toEqual([1024, 1024, 952]);
    expect(big.some((x) => x !== 0)).toBe(true);
    expect(big.slice(2990).some((x) => x !== 0)).toBe(true);
  });

  it('fills the right bytes of a view and of wider integer arrays', () => {
    removeCrypto();
    loadPolyfill();
    const crypto = g.crypto as { getRandomValues: (a: ArrayBufferView) => unknown };
    const backing = new Uint8Array(16);
    const view = new Uint8Array(backing.buffer, 4, 8);
    crypto.getRandomValues(view);
    expect(backing.slice(0, 4)).toEqual(new Uint8Array(4));
    expect(backing.slice(12)).toEqual(new Uint8Array(4));
    expect(view.every((x) => x !== 0)).toBe(true);
    const words = new Uint32Array(4);
    crypto.getRandomValues(words);
    expect(words.some((w) => w !== 0)).toBe(true);
    expect(Crypto.getRandomBytes).toHaveBeenLastCalledWith(16);
  });

  it('refuses what the Web Crypto API refuses: floats, no array, and more than 65536 bytes', () => {
    removeCrypto();
    loadPolyfill();
    const crypto = g.crypto as { getRandomValues: (a: unknown) => unknown };
    expect(() => crypto.getRandomValues(new Float64Array(2))).toThrow();
    expect(() => crypto.getRandomValues(null)).toThrow();
    expect(() => crypto.getRandomValues({})).toThrow();
    expect(() => crypto.getRandomValues(new Uint8Array(65537))).toThrow();
    expect(Crypto.getRandomBytes).not.toHaveBeenCalled();
    expect(() => crypto.getRandomValues(new Uint8Array(65536))).not.toThrow();
  });
});

declare const __dirname: string;

describe('import order', () => {
  it('index.ts imports the polyfill first, before anything that reaches @buridan/core', () => {
    const fs = jest.requireActual<{ readFileSync(p: string, enc: 'utf8'): string }>('fs');
    const path = jest.requireActual<{ join(...p: string[]): string }>('path');
    const text = fs.readFileSync(path.join(__dirname, '../../src/runtime/index.ts'), 'utf8');
    const imports = [...text.matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gm)].map(
      (m) => m[1],
    );
    const bare = [...text.matchAll(/^import\s+'([^']+)'/gm)].map((m) => m[1]);
    expect(bare[0]).toBe('./crypto-polyfill');
    const firstBareAt = text.search(/^import\s+'\.\/crypto-polyfill'/m);
    const firstFromAt = text.search(/^(?:import|export)\s[^;']*?from\s+'/m);
    expect(firstBareAt).toBeGreaterThanOrEqual(0);
    expect(firstBareAt).toBeLessThan(firstFromAt);
    expect(imports.length).toBeGreaterThan(0);
  });

  it('noble sees the installed getRandomValues when the polyfill loads before core', async () => {
    removeCrypto();
    jest.resetModules();
    // The registry was reset, so the mocked module (and its spy) is a fresh instance.
    const platformCrypto = jest.requireMock<typeof Crypto>('expo-crypto');
    jest.requireActual('../../src/runtime/crypto-polyfill');
    const core = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
    (platformCrypto.getRandomBytes as jest.Mock).mockClear();
    const vault = new Map<string, Uint8Array>();
    const keys = core.createDeviceKeys(
      {
        get: async (n) => vault.get(n)?.slice() ?? null,
        put: async (n, b) => {
          vault.set(n, b.slice());
        },
        delete: async (n) => {
          vault.delete(n);
        },
      },
      'device',
    );
    await keys.generateDevice({
      sign: new Uint8Array(32).fill(7),
      kem: new Uint8Array(32).fill(9),
    });
    // The curve blinds its secret multiplication with the platform RNG, so it asked for bytes.
    expect((platformCrypto.getRandomBytes as jest.Mock).mock.calls.length).toBeGreaterThan(0);
  });

  it('control: core loaded without the polyfill, and with no crypto, never asks expo-crypto', async () => {
    removeCrypto();
    jest.resetModules();
    const platformCrypto = jest.requireMock<typeof Crypto>('expo-crypto');
    const core = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
    (platformCrypto.getRandomBytes as jest.Mock).mockClear();
    const keys = core.createDeviceKeys(
      {
        get: async () => null,
        put: async () => undefined,
        delete: async () => undefined,
      },
      'device',
    );
    await keys.generateDevice({
      sign: new Uint8Array(32).fill(7),
      kem: new Uint8Array(32).fill(9),
    });
    expect(platformCrypto.getRandomBytes).not.toHaveBeenCalled();
  });
});
