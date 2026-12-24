/**
 * Guess an idea's kind from its name (ideas-screens design 8). A pure word
 * list match, English only, meant to grow from phone use. Kind is immutable
 * after saving, so a tie or no hit returns null rather than a weak guess.
 */

import type { Kind } from './kinds';

// Each word belongs to one list only ("picnic" is deliberately eat-only).
// A multi-word entry is a phrase and is matched against the whole name.
const WORDS: Record<Kind, readonly string[]> = {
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

const KIND_ORDER = Object.keys(WORDS) as Kind[];

interface Matcher {
  readonly kind: Kind;
  readonly singles: ReadonlySet<string>;
  readonly phrases: readonly string[];
}

const MATCHERS: readonly Matcher[] = KIND_ORDER.map((kind) => ({
  kind,
  singles: new Set(WORDS[kind].filter((word) => !word.includes(' '))),
  phrases: WORDS[kind].filter((word) => word.includes(' ')),
}));

/** Lower case, accents and punctuation removed, words separated by one space. */
function normalise(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A token hits a list word when equal, or equal once one trailing "s" is removed. */
function hits(singles: ReadonlySet<string>, token: string): boolean {
  if (singles.has(token)) return true;
  return token.length > 1 && token.endsWith('s') && singles.has(token.slice(0, -1));
}

function countPhrase(padded: string, phrase: string): number {
  return padded.split(` ${phrase} `).length - 1 + padded.split(` ${phrase}s `).length - 1;
}

/**
 * The kind with the highest unique score, or null on a tie or no hit. Each
 * token occurrence and each phrase occurrence scores one point.
 */
export function guessKind(name: string): Kind | null {
  const text = normalise(name);
  if (text === '') return null;
  const tokens = text.split(' ');
  const padded = ` ${text} `;

  let best: Kind | null = null;
  let bestScore = 0;
  let tied = false;
  for (const matcher of MATCHERS) {
    let score = 0;
    for (const token of tokens) {
      if (hits(matcher.singles, token)) score += 1;
    }
    for (const phrase of matcher.phrases) score += countPhrase(padded, phrase);
    if (score === 0) continue;
    if (score > bestScore) {
      best = matcher.kind;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) {
      tied = true;
    }
  }
  return tied ? null : best;
}
