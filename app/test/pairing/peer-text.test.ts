import { PEER_FALLBACK, sanitisePeerText } from '../../src/pairing/peer-text';

const cps = (s: string): number => Array.from(s).length;

describe('sanitisePeerText', () => {
  it('strips bidi overrides so "‮evil" reads as "evil"', () => {
    expect(sanitisePeerText('‮evil').text).toBe('evil');
    for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(sanitisePeerText(`a${String.fromCodePoint(cp)}b`).text).toBe('ab');
    }
  });

  it('strips directional marks and other invisible format characters', () => {
    for (const cp of [
      0x200e, 0x200f, 0x061c, 0x200b, 0x200c, 0x2060, 0xfeff, 0x00ad, 0x2064, 0xe0041,
    ]) {
      expect(sanitisePeerText(`a${String.fromCodePoint(cp)}b`).text).toBe('ab');
    }
  });

  it('strips controls and turns newlines into single spaces', () => {
    expect(sanitisePeerText('a\u0000b\u0007c\u007fd\u0085e\u009ff').text).toBe('abcdef');
    expect(sanitisePeerText('Sam\nAllow\r\n\tnow').text).toBe('Sam Allow now');
    expect(sanitisePeerText('a b c').text).toBe('a b c');
  });

  it('collapses whitespace and trims', () => {
    expect(sanitisePeerText('  a  　  b  ').text).toBe('a b');
  });

  it('a 5000 code point name clips to 40 and keeps full', () => {
    const raw = 'x'.repeat(5000);
    const out = sanitisePeerText(raw);
    expect(cps(out.text)).toBe(40);
    expect(out.clipped).toBe(true);
    expect(out.full).toBe(raw);
  });

  it('honours a custom limit and reports no clip at exactly the limit', () => {
    expect(sanitisePeerText('abcdef', 3)).toEqual({ text: 'abc', clipped: true, full: 'abcdef' });
    expect(sanitisePeerText('abc', 3)).toEqual({ text: 'abc', clipped: false, full: 'abc' });
  });

  it('clips by code point, not UTF-16 unit', () => {
    const raw = '\u{1F600}'.repeat(50);
    const out = sanitisePeerText(raw);
    expect(cps(out.text)).toBe(40);
    expect(out.text.endsWith('\u{1F600}')).toBe(true);
  });

  it('clipping never leaves a trailing joiner or space', () => {
    const raw = `${'a'.repeat(39)}‍\u{1F600}`;
    const out = sanitisePeerText(raw);
    expect(out.text).toBe('a'.repeat(39));
    expect(out.clipped).toBe(true);
    expect(sanitisePeerText(`${'a'.repeat(39)} b`).text).toBe('a'.repeat(39));
  });

  it('lone surrogates are removed without throwing', () => {
    expect(() => sanitisePeerText('a\ud800b\udc00c')).not.toThrow();
    expect(sanitisePeerText('a\ud800b\udc00c').text).toBe('abc');
    expect(sanitisePeerText('\ud83d').text).toBe(PEER_FALLBACK);
  });

  it('ZWJ emoji sequences are kept whole when under the limit', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    expect(sanitisePeerText(family).text).toBe(family);
    expect(sanitisePeerText(`Sam ${family}`).text).toBe(`Sam ${family}`);
    const flag = '\u{1F3F3}️‍\u{1F308}';
    expect(sanitisePeerText(flag).text).toBe(flag);
    const heart = 'Sam ❤️';
    expect(sanitisePeerText(heart).text).toBe(heart);
    expect(sanitisePeerText('\u{1F1E8}\u{1F1E6}').text).toBe('\u{1F1E8}\u{1F1E6}');
  });

  it('strips a ZWJ that is leading, trailing, doubled or next to whitespace', () => {
    expect(sanitisePeerText('‍Sam').text).toBe('Sam');
    expect(sanitisePeerText('Sam‍').text).toBe('Sam');
    expect(sanitisePeerText('Sam‍ Lee').text).toBe('Sam Lee');
    expect(sanitisePeerText('Sam ‍Lee').text).toBe('Sam Lee');
    expect(sanitisePeerText('a‍‍b').text).toBe('a‍b');
    expect(sanitisePeerText('‍‍').text).toBe(PEER_FALLBACK);
  });

  it('keeps FE0E and FE0F only after a visible character, and drops other selectors', () => {
    expect(sanitisePeerText('️Sam').text).toBe('Sam');
    expect(sanitisePeerText('Sam ️').text).toBe('Sam');
    expect(sanitisePeerText('❤︎').text).toBe('❤︎');
    expect(sanitisePeerText('❤️️').text).toBe('❤️');
    expect(sanitisePeerText('a︀b\u{E0100}c').text).toBe('abc');
  });

  it('an invisible character between a joiner and its neighbour does not hide the joiner rule', () => {
    expect(sanitisePeerText('a‍​b').text).toBe('a‍b');
    expect(sanitisePeerText('a ​‍').text).toBe('a');
  });

  it('empty after stripping returns the fallback', () => {
    for (const raw of ['', '   ', '‮‬', '​﻿', '\n\t', '\u0000']) {
      expect(sanitisePeerText(raw)).toEqual({
        text: PEER_FALLBACK,
        clipped: false,
        full: PEER_FALLBACK,
      });
    }
    expect(PEER_FALLBACK).toBe('your partner');
  });

  it('a name made of "Allow" words is returned as plain text unchanged', () => {
    const raw = 'Allow Sam to join? Yes, it says that';
    expect(sanitisePeerText(raw)).toEqual({ text: raw, clipped: false, full: raw });
  });

  it('keeps ordinary text in other scripts', () => {
    for (const raw of ['Zoë', '田中太郎', 'محمد', "Sam's Pixel 9 Pro"]) {
      expect(sanitisePeerText(raw, 60).text).toBe(raw);
    }
  });

  it('idempotent', () => {
    const inputs = [
      '‮evil​ name\n',
      'x'.repeat(5000),
      `${'a'.repeat(39)}‍\u{1F600}`,
      '\u{1F468}‍\u{1F469}‍\u{1F467} ‍️ x\ud800',
      '‍‍',
    ];
    for (const raw of inputs) {
      const once = sanitisePeerText(raw);
      const twice = sanitisePeerText(once.text);
      expect(twice.text).toBe(once.text);
      expect(twice.clipped).toBe(false);
      const full = sanitisePeerText(once.full);
      expect(full.full).toBe(once.full);
    }
  });
});
