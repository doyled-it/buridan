import { QR_LEN, decodeQr, encodeQr, fromB64u, toB64u } from '@buridan/core';

import { qrToText } from '../../src/pairing/qr-render';
import { classifyScan, createScanGate } from '../../src/pairing/scan-model';

function fill(n: number, seed: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (seed * 31 + i * 7 + 3) & 0xff);
}

/** A valid 84 byte payload. */
function payload(seed = 1): Uint8Array {
  return encodeQr({
    relayId: 0,
    coupleId: fill(16, seed),
    s: fill(32, seed + 1),
    inviterFp: fill(32, seed + 2),
  });
}

function validText(seed = 1): string {
  return qrToText(payload(seed));
}

/** The same payload with one header byte changed. */
function withByte(index: number, value: number): string {
  const b = payload();
  b[index] = value;
  return toB64u(b);
}

/** Standard (not url-safe) base64 with padding, as `btoa` would write it. */
function standardB64(b: Uint8Array): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = ((b[i] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += abc.charAt(n >> 18) + abc.charAt((n >> 12) & 63);
    out += i + 1 < b.length ? abc.charAt((n >> 6) & 63) : '=';
    out += i + 2 < b.length ? abc.charAt(n & 63) : '=';
  }
  return out;
}

describe('classifyScan table', () => {
  const ok = validText();

  it('accepts a valid code', () => {
    const r = classifyScan(ok);
    expect(r.kind).toBe('ok');
  });

  it.each([
    ['an empty string', ''],
    ['a URL', 'https://example.com/pair?code=abcdefghijklmnopqrstuvwxyz'],
    ['a 111 character string', ok.slice(0, 111)],
    ['a 113 character string', `${ok}A`],
    ['valid base64url of 83 bytes', toB64u(payload().subarray(0, 83))],
    ['valid base64url of 85 bytes', toB64u(Uint8Array.from([...payload(), 0]))],
    ['qr_v 2', withByte(0, 2)],
    ['qr_v 0', withByte(0, 0)],
    ['mode 2', withByte(1, 2)],
    ['slot 0', withByte(2, 0)],
    ['slot 2', withByte(2, 2)],
    ['trailing garbage', `${ok}!!!!`],
    ['trailing padding', `${ok}=`],
    ['a trailing newline', `${ok}\n`],
    ['a leading space', ` ${ok}`],
    ['one bad character', `${ok.slice(0, 50)}*${ok.slice(51)}`],
    ['non-ASCII text of the right length', 'e'.repeat(111) + 'é'],
  ])('ignores %s', (_name, text) => {
    expect(classifyScan(text)).toEqual({ kind: 'ignored' });
  });

  it('ignores a standard (not url-safe) base64 string', () => {
    // A payload whose standard spelling holds '+' and '/', so it differs from base64url.
    const b = encodeQr({
      relayId: 0,
      coupleId: new Uint8Array(16).fill(0xfb),
      s: new Uint8Array(32).fill(0xff),
      inviterFp: new Uint8Array(32).fill(0xbf),
    });
    const std = standardB64(b);
    expect(std).toMatch(/[+/]/);
    expect(std).toHaveLength(112);
    expect(classifyScan(std)).toEqual({ kind: 'ignored' });
    // The same bytes in base64url are fine.
    expect(classifyScan(toB64u(b)).kind).toBe('ok');
  });

  it('ignores the padded standard spelling of 83 bytes (112 characters)', () => {
    const std = standardB64(payload().subarray(0, 83));
    expect(std).toHaveLength(112);
    expect(std.endsWith('=')).toBe(true);
    expect(classifyScan(std)).toEqual({ kind: 'ignored' });
  });

  it('ignores values that are not strings', () => {
    for (const v of [null, undefined, 5, {}, [], Uint8Array.of(1, 2)]) {
      expect(classifyScan(v as unknown as string)).toEqual({ kind: 'ignored' });
    }
  });

  it('a valid code gives bytes that decodeQr accepts', () => {
    const want = payload(7);
    const r = classifyScan(qrToText(want));
    if (r.kind !== 'ok') throw new Error('expected ok');
    expect(r.bytes).toHaveLength(QR_LEN);
    expect(Array.from(r.bytes)).toEqual(Array.from(want));
    expect(decodeQr(r.bytes).relayId).toBe(0);
    expect(Array.from(fromB64u(qrToText(want)))).toEqual(Array.from(r.bytes));
  });

  it('gives each caller its own buffer', () => {
    const a = classifyScan(ok);
    const b = classifyScan(ok);
    if (a.kind !== 'ok' || b.kind !== 'ok') throw new Error('expected ok');
    a.bytes.fill(0);
    expect(b.bytes.some((x) => x !== 0)).toBe(true);
  });

  it('does not put the scanned text into anything it logs', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation(() => undefined),
    );
    classifyScan(ok);
    classifyScan(`${ok}x`);
    for (const s of spies) {
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    }
  });
});

describe('gate', () => {
  const good = validText();
  const wrong = 'https://example.com/not-ours';

  it('first valid read is found, a second valid read is none', () => {
    const g = createScanGate();
    const first = g.feed(good, 0);
    expect(first.kind).toBe('found');
    if (first.kind === 'found') expect(first.bytes).toHaveLength(QR_LEN);
    expect(g.feed(good, 10)).toEqual({ kind: 'none' });
    expect(g.feed(validText(2), 20)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 99999)).toEqual({ kind: 'none' });
  });

  it('wrong codes for 2.9 s give none, at 3 s give wrong_code once', () => {
    const g = createScanGate();
    expect(g.feed(wrong, 1000)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 2000)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 3900)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 4000)).toEqual({ kind: 'wrong_code' });
    expect(g.feed(wrong, 4001)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 5000)).toEqual({ kind: 'none' });
  });

  it('asks again no sooner than 3 s after the last wrong_code', () => {
    const g = createScanGate();
    g.feed(wrong, 0);
    expect(g.feed(wrong, 3000)).toEqual({ kind: 'wrong_code' });
    expect(g.feed(wrong, 5999)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 6000)).toEqual({ kind: 'wrong_code' });
  });

  it('honours wrongToastAfterMs', () => {
    const g = createScanGate({ wrongToastAfterMs: 500 });
    g.feed(wrong, 0);
    expect(g.feed(wrong, 499)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 500)).toEqual({ kind: 'wrong_code' });
  });

  it('falls back to 3 s for a nonsense wrongToastAfterMs', () => {
    for (const v of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const g = createScanGate({ wrongToastAfterMs: v });
      g.feed(wrong, 0);
      expect(g.feed(wrong, 2999)).toEqual({ kind: 'none' });
      expect(g.feed(wrong, 3000)).toEqual({ kind: 'wrong_code' });
    }
  });

  it('a valid code after wrong codes still wins', () => {
    const g = createScanGate();
    g.feed(wrong, 0);
    expect(g.feed(wrong, 3000)).toEqual({ kind: 'wrong_code' });
    expect(g.feed(good, 3100).kind).toBe('found');
  });

  it('reset allows another read', () => {
    const g = createScanGate();
    expect(g.feed(good, 0).kind).toBe('found');
    expect(g.feed(good, 1)).toEqual({ kind: 'none' });
    g.reset();
    expect(g.feed(good, 2).kind).toBe('found');
  });

  it('reset restarts the wrong code clock', () => {
    const g = createScanGate();
    g.feed(wrong, 0);
    g.reset();
    g.feed(wrong, 2900);
    expect(g.feed(wrong, 3000)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 5900)).toEqual({ kind: 'wrong_code' });
  });

  it('uses only the injected clock', () => {
    const now = jest.spyOn(Date, 'now');
    const timers = jest.spyOn(globalThis, 'setTimeout');
    const g = createScanGate();
    g.feed(wrong, 0);
    g.feed(wrong, 3000);
    g.feed(good, 3001);
    expect(now).not.toHaveBeenCalled();
    expect(timers).not.toHaveBeenCalled();
    now.mockRestore();
    timers.mockRestore();
  });

  it('a clock that is not a finite number never fires or sticks', () => {
    const g = createScanGate();
    expect(g.feed(wrong, Number.NaN)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 0)).toEqual({ kind: 'none' });
    expect(g.feed(wrong, 3000)).toEqual({ kind: 'wrong_code' });
  });
});

describe('robustness', () => {
  it('feeding 10000 random strings never throws', () => {
    let state = 12345;
    const next = (): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return state;
    };
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_+/=. \né\u0000\ud800';
    const good = validText();
    const g = createScanGate();
    for (let n = 0; n < 10000; n++) {
      const len = n % 5 === 0 ? 112 : next() % 300;
      let s = '';
      for (let i = 0; i < len; i++) s += alphabet.charAt(next() % alphabet.length);
      if (n % 7 === 0) {
        // A near miss: a valid code with a few characters swapped.
        const chars = good.split('');
        chars[next() % chars.length] = alphabet.charAt(next() % alphabet.length);
        s = chars.join('');
      }
      expect(() => classifyScan(s)).not.toThrow();
      expect(() => g.feed(s, n * 10)).not.toThrow();
      if (n % 1000 === 0) g.reset();
    }
  });
});
