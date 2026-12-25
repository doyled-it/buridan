import { QR_LEN, decodeQr, encodeQr, fromB64u } from '@buridan/core';
import { decodeQR } from 'qr/decode.js';

import { QrHolder, qrMatrix, qrPath, qrToText } from '../../src/pairing/qr-render';
import type { QrMatrix } from '../../src/pairing/qr-render';

const qrLib = jest.requireActual<typeof import('qr')>('qr');
const mockEncode = jest.fn<unknown, unknown[]>();
jest.mock('qr', () => ({
  ...jest.requireActual('qr'),
  encodeQR: (...args: unknown[]) => mockEncode(...args),
}));
const encodeSpy = mockEncode;
const realEncode = qrLib.encodeQR as (...a: unknown[]) => unknown;

/** A deterministic, valid 84 byte pairing payload. */
function payload(seed: number): Uint8Array {
  const byte = (i: number): number => (seed * 31 + i * 7 + 3) & 0xff;
  const fill = (n: number, from: number): Uint8Array =>
    Uint8Array.from({ length: n }, (_, i) => byte(from + i));
  return encodeQr({
    relayId: 0,
    coupleId: fill(16, 0),
    s: fill(32, 16),
    inviterFp: fill(32, 48),
  });
}

/** Render a matrix as an RGBA image with a 4 module quiet zone, as a camera would see it. */
function toImage(m: QrMatrix, scale = 6): { width: number; height: number; data: Uint8Array } {
  const quiet = 4;
  const side = (m.size + 2 * quiet) * scale;
  const data = new Uint8Array(side * side * 4).fill(255);
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) {
      if (!m.dark(x, y)) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = (x + quiet) * scale + dx;
          const py = (y + quiet) * scale + dy;
          const o = (py * side + px) * 4;
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
        }
      }
    }
  }
  return { width: side, height: side, data };
}

beforeEach(() => {
  encodeSpy.mockClear();
  encodeSpy.mockImplementation(realEncode);
});

describe('qrToText', () => {
  it('of an 84 byte payload is 112 characters and round-trips through fromB64u and decodeQr', () => {
    const bytes = payload(1);
    expect(bytes.length).toBe(QR_LEN);
    const text = qrToText(bytes);
    expect(text).toHaveLength(112);
    expect(text).toMatch(/^[A-Za-z0-9_-]{112}$/);
    const back = fromB64u(text);
    expect(back).toEqual(bytes);
    expect(decodeQr(back).relayId).toBe(0);
  });
});

describe('qrMatrix', () => {
  it('decodes back to the same text', () => {
    const text = qrToText(payload(2));
    const m = qrMatrix(text);
    expect(m.size).toBe(41);
    expect(decodeQR(toImage(m))).toBe(text);
  });

  it('is a square with finder patterns in three corners and no quiet zone', () => {
    const m = qrMatrix(qrToText(payload(3)));
    for (const [cx, cy] of [
      [0, 0],
      [m.size - 7, 0],
      [0, m.size - 7],
    ] as const) {
      expect(m.dark(cx, cy)).toBe(true);
      expect(m.dark(cx + 6, cy + 6)).toBe(true);
      expect(m.dark(cx + 3, cy + 3)).toBe(true);
      expect(m.dark(cx + 1, cy + 1)).toBe(false);
    }
  });

  it('reads outside the symbol as light', () => {
    const m = qrMatrix(qrToText(payload(3)));
    expect(m.dark(-1, 0)).toBe(false);
    expect(m.dark(0, -1)).toBe(false);
    expect(m.dark(m.size, 0)).toBe(false);
    expect(m.dark(0, m.size)).toBe(false);
  });

  it('is built at the lowest error correction with the border ring left to the drawing code', () => {
    qrMatrix(qrToText(payload(4)));
    expect(encodeSpy).toHaveBeenCalledTimes(1);
    const [, output, opts] = encodeSpy.mock.calls[0] as [string, string, { ecc?: string }];
    expect(output).toBe('raw');
    expect(opts.ecc).toBe('low');
  });

  it('does not need TextEncoder, which Hermes may not provide', () => {
    const real = globalThis.TextEncoder;
    // @ts-expect-error simulate an engine without TextEncoder
    delete globalThis.TextEncoder;
    try {
      const text = qrToText(payload(5));
      expect(decodeQR(toImage(qrMatrix(text)))).toBe(text);
    } finally {
      globalThis.TextEncoder = real;
    }
  });
});

describe('qrPath', () => {
  it('is deterministic and has no "NaN"', () => {
    const m = qrMatrix(qrToText(payload(6)));
    const a = qrPath(m);
    expect(qrPath(m)).toBe(a);
    expect(qrPath(qrMatrix(qrToText(payload(6))))).toBe(a);
    expect(a).not.toMatch(/NaN|undefined|Infinity/);
    expect(a.startsWith('M')).toBe(true);
  });

  it('draws exactly the dark modules as merged runs of unit squares', () => {
    const m = qrMatrix(qrToText(payload(7)));
    const drawn = Array.from({ length: m.size }, () => new Array<boolean>(m.size).fill(false));
    const re = /M(\d+) (\d+)h(\d+)v1h-(\d+)z/g;
    let runs = 0;
    for (const hit of qrPath(m).matchAll(re)) {
      const [x, y, len, back] = [hit[1], hit[2], hit[3], hit[4]].map(Number) as [
        number,
        number,
        number,
        number,
      ];
      expect(back).toBe(len);
      runs++;
      for (let i = 0; i < len; i++) {
        expect(drawn[y]![x + i]).toBe(false);
        drawn[y]![x + i] = true;
      }
    }
    let dark = 0;
    for (let y = 0; y < m.size; y++) {
      for (let x = 0; x < m.size; x++) {
        expect(drawn[y]![x]).toBe(m.dark(x, y));
        if (m.dark(x, y)) dark++;
      }
    }
    expect(runs).toBeGreaterThan(0);
    expect(runs).toBeLessThan(dark);
  });

  it('is an empty string for a symbol with no dark modules', () => {
    expect(qrPath({ size: 3, dark: () => false })).toBe('');
  });
});

describe('QrHolder', () => {
  /** An allocator that remembers every buffer it hands out. */
  function recording(): { alloc: (n: number) => Uint8Array; made: Uint8Array[] } {
    const made: Uint8Array[] = [];
    return {
      made,
      alloc: (n) => {
        const b = new Uint8Array(n);
        made.push(b);
        return b;
      },
    };
  }

  it('holds no matrix until set', () => {
    expect(new QrHolder().matrix()).toBeNull();
  });

  it('draws the same symbol as qrMatrix for the same bytes', () => {
    const bytes = payload(8);
    const h = new QrHolder();
    h.set(bytes);
    const held = h.matrix();
    const direct = qrMatrix(qrToText(bytes));
    expect(held).not.toBeNull();
    expect(qrPath(held!)).toBe(qrPath(direct));
    h.clear();
  });

  it('the matrix is never kept after clear', () => {
    const h = new QrHolder();
    h.set(payload(9));
    const m = h.matrix()!;
    expect(qrPath(m)).not.toBe('');
    h.clear();
    expect(h.matrix()).toBeNull();
    // A matrix handed out earlier stops showing the code.
    for (let y = 0; y < m.size; y++) {
      for (let x = 0; x < m.size; x++) expect(m.dark(x, y)).toBe(false);
    }
    expect(qrPath(m)).toBe('');
  });

  it('QrHolder.set zero-fills its byte copy', () => {
    const { alloc, made } = recording();
    const h = new QrHolder(alloc);
    const bytes = payload(10);
    const before = bytes.slice();
    h.set(bytes);
    expect(made.length).toBeGreaterThan(0);
    const copy = made.find((b) => b.length === QR_LEN);
    expect(copy).toBeDefined();
    expect(copy!.every((v) => v === 0)).toBe(true);
    // The caller's own buffer is left for the caller to wipe.
    expect(bytes).toEqual(before);
    expect(h.matrix()).not.toBeNull();
    h.clear();
    for (const b of made) expect(b.every((v) => v === 0)).toBe(true);
  });

  it('keeps nothing of the caller buffer, so wiping it does not change the held code', () => {
    const bytes = payload(11);
    const h = new QrHolder();
    h.set(bytes);
    const before = qrPath(h.matrix()!);
    bytes.fill(0);
    expect(qrPath(h.matrix()!)).toBe(before);
    h.clear();
  });

  it('set replaces and wipes the previous code', () => {
    const h = new QrHolder();
    h.set(payload(12));
    const old = h.matrix()!;
    h.set(payload(13));
    expect(qrPath(old)).toBe('');
    expect(qrPath(h.matrix()!)).not.toBe('');
    h.clear();
  });

  it('a payload that is not 84 bytes throws before encoding', () => {
    const h = new QrHolder();
    for (const n of [0, 1, 83, 85, 112]) {
      expect(() => h.set(new Uint8Array(n))).toThrow('QR payload must be 84 bytes');
    }
    expect(encodeSpy).not.toHaveBeenCalled();
    expect(h.matrix()).toBeNull();
  });

  it('a bad payload also wipes a code held before it', () => {
    const h = new QrHolder();
    h.set(payload(14));
    const old = h.matrix()!;
    expect(() => h.set(new Uint8Array(10))).toThrow();
    expect(h.matrix()).toBeNull();
    expect(qrPath(old)).toBe('');
  });

  it('zero-fills the copy and holds nothing when the encoder throws', () => {
    const { alloc, made } = recording();
    const h = new QrHolder(alloc);
    encodeSpy.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(() => h.set(payload(15))).toThrow('boom');
    expect(h.matrix()).toBeNull();
    for (const b of made) expect(b.every((v) => v === 0)).toBe(true);
  });

  it('the error text for a bad payload never carries payload bytes', () => {
    const h = new QrHolder();
    const bytes = new Uint8Array(40).fill(0xab);
    try {
      h.set(bytes);
      throw new Error('expected a throw');
    } catch (e) {
      const message = String((e as Error).message);
      expect(message).not.toMatch(/171|ab|AB/);
    }
  });

  it('clear is safe to call twice and before set', () => {
    const h = new QrHolder();
    h.clear();
    h.set(payload(16));
    h.clear();
    h.clear();
    expect(h.matrix()).toBeNull();
  });
});
