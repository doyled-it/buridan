import { validateDisplayName } from '../../src/ideas/name';

describe('validateDisplayName', () => {
  it('trims and accepts "Alex"', () => {
    expect(validateDisplayName('  Alex ')).toEqual({ ok: true, name: 'Alex' });
  });

  it('rejects empty and spaces', () => {
    expect(validateDisplayName('')).toEqual({ ok: false, reason: 'empty' });
    expect(validateDisplayName('     ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects 41 code points', () => {
    expect(validateDisplayName('a'.repeat(41))).toEqual({ ok: false, reason: 'too_long' });
  });

  it('accepts 40 code points of ASCII', () => {
    const name = 'a'.repeat(40);
    expect(validateDisplayName(name)).toEqual({ ok: true, name });
  });

  it('rejects 40 emoji because it is over 64 bytes (reason too_long)', () => {
    expect(validateDisplayName('\u{1F600}'.repeat(40))).toEqual({ ok: false, reason: 'too_long' });
    // 16 emoji is exactly 64 bytes and still fits.
    expect(validateDisplayName('\u{1F600}'.repeat(16)).ok).toBe(true);
    expect(validateDisplayName('\u{1F600}'.repeat(17))).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects a control character', () => {
    expect(validateDisplayName('Al\u0000ex')).toEqual({ ok: false, reason: 'bad_chars' });
    expect(validateDisplayName('Al\nex')).toEqual({ ok: false, reason: 'bad_chars' });
    expect(validateDisplayName('Al\u007fex')).toEqual({ ok: false, reason: 'bad_chars' });
  });

  it('a lone surrogate is bad_chars', () => {
    expect(validateDisplayName('Al\ud83dex')).toEqual({ ok: false, reason: 'bad_chars' });
    expect(validateDisplayName('Al\ude00ex')).toEqual({ ok: false, reason: 'bad_chars' });
  });
});
