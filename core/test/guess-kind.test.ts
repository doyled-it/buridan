import { describe, expect, it } from 'vitest';
import { KINDS, type Kind } from '../src/kinds';
import { guessKind } from '../src/guess-kind';

// The four lists of design 8, repeated here on purpose: the test pins the
// agreed words, so a change to the implementation's lists must be deliberate.
const LISTS: Record<Kind, readonly string[]> = {
  eat: [
    'eat',
    'dinner',
    'lunch',
    'brunch',
    'breakfast',
    'takeout',
    'takeaway',
    'pizza',
    'sushi',
    'ramen',
    'tacos',
    'burger',
    'pasta',
    'curry',
    'cook',
    'bake',
    'restaurant',
    'cafe',
    'coffee',
    'bar',
    'bakery',
    'noodles',
    'steak',
    'picnic',
    'bbq',
    'dessert',
    'ice cream',
  ],
  do: [
    'walk',
    'hike',
    'bike',
    'ride',
    'park',
    'beach',
    'museum',
    'gallery',
    'bowling',
    'golf',
    'climb',
    'swim',
    'visit',
    'trip',
    'concert',
    'market',
    'festival',
    'board',
    'game',
    'dance',
    'stargazing',
  ],
  watch: [
    'watch',
    'movie',
    'film',
    'show',
    'series',
    'season',
    'episode',
    'documentary',
    'netflix',
    'stream',
    'trailer',
    'anime',
    'sitcom',
    'thriller',
  ],
  chore: [
    'clean',
    'wash',
    'tidy',
    'vacuum',
    'laundry',
    'declutter',
    'organize',
    'organise',
    'fix',
    'repair',
    'sort',
    'mow',
    'mop',
    'dishes',
    'bathroom',
    'oven',
    'bedsheets',
  ],
};

describe('guessKind', () => {
  it.each(KINDS.flatMap((kind) => LISTS[kind].map((word) => [word, kind] as const)))(
    'every listed word alone maps to its kind: %s is %s',
    (word, kind) => {
      expect(guessKind(word)).toBe(kind);
    },
  );

  it('a word belongs to one list only', () => {
    const seen = new Set<string>();
    for (const kind of KINDS) {
      for (const word of LISTS[kind]) {
        expect(seen.has(word), word).toBe(false);
        seen.add(word);
      }
    }
  });

  it('ignores accents and case', () => {
    expect(guessKind('CAFÉ')).toBe('eat');
    expect(guessKind('Café')).toBe('eat');
    expect(guessKind('café')).toBe('eat');
  });

  it('strips punctuation', () => {
    expect(guessKind('Thai takeout!!')).toBe('eat');
    expect(guessKind('(pizza),')).toBe('eat');
  });

  it('matches a plural of a listed word, never a singular of a plural', () => {
    expect(guessKind('burgers')).toBe('eat');
    expect(guessKind('tacos')).toBe('eat');
    expect(guessKind('taco')).toBeNull();
  });

  it('returns null on a tie', () => {
    expect(guessKind('Walk to the new bakery')).toBeNull();
    expect(guessKind('Pizza and a movie')).toBeNull();
  });

  it('returns null on zero hits', () => {
    expect(guessKind('Dune: Part Two')).toBeNull();
    expect(guessKind('')).toBeNull();
    expect(guessKind('   ')).toBeNull();
  });

  it('the highest unique score wins', () => {
    expect(guessKind('board game night')).toBe('do');
    // The plural scores like the singular (the iOS simulator run saw Watch here: that was the form's fallback kind).
    expect(guessKind('Board games')).toBe('do');
    expect(guessKind('Pizza and a pasta movie')).toBe('eat');
  });

  it('picnic is eat, not do', () => {
    expect(guessKind('picnic')).toBe('eat');
    expect(guessKind('Picnic in the park')).toBeNull();
    expect(guessKind('picnic and a park')).toBeNull();
  });

  it('matches a phrase in a longer name', () => {
    expect(guessKind('Get ice cream')).toBe('eat');
    expect(guessKind('Ice creams by the beach and a swim')).toBe('do');
  });

  it('does not throw on 120 code points of emoji and a ZWJ sequence', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
    const name = family + '\u{1F355}'.repeat(113);
    expect(Array.from(name)).toHaveLength(120);
    expect(guessKind(name)).toBeNull();
  });

  it('does not throw on a lone surrogate', () => {
    expect(guessKind('\uD800')).toBeNull();
    expect(guessKind('\uDC00pizza\uD800')).toBe('eat');
  });

  it('never throws on random strings from a fixed seed', () => {
    let seed = 12345;
    const next = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let i = 0; i < 200; i += 1) {
      const length = next() % 130;
      let text = '';
      for (let j = 0; j < length; j += 1) {
        const pick = next() % 4;
        if (pick === 0) text += String.fromCharCode(0xd800 + (next() % 0x800));
        else if (pick === 1) text += String.fromCharCode(next() % 0x300);
        else if (pick === 2) text += String.fromCodePoint(0x1f300 + (next() % 0x300));
        else text += ' ';
      }
      const result = guessKind(text);
      expect(result === null || (KINDS as readonly string[]).includes(result)).toBe(true);
    }
  });
});
