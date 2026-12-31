// Sanitises text the other phone chose (its owner's name, its model) before it is shown on a prompt
// that asks the person to trust it. Plain text out: no control, bidirectional or invisible format
// characters, no lone surrogates, whitespace collapsed, clipped to a safe length. The full cleaned text
// is kept for a long press. Walks code points (Array.from), never a regex on surrogates. Pure: no
// React, no platform. The own-name rule lives in `../ideas/name.ts`; this is the looser, lossy cousin
// for text we did not choose, so it cleans instead of rejecting.

import { MAX_NAME_CODE_POINTS } from '../ideas/name';

/** Shown when nothing visible is left. */
export const PEER_FALLBACK = 'your partner';

/** Default clip for a name (the display-name limit) and for a phone model. */
export const PEER_NAME_MAX = MAX_NAME_CODE_POINTS;
export const PEER_MODEL_MAX = 60;

export type PeerText = { text: string; clipped: boolean; full: string };

const ZWJ = '‍';
const SPACE = ' ';

type Kind = 'drop' | 'space' | 'zwj' | 'vs' | 'char';

function classify(ch: string): Kind {
  const cp = ch.codePointAt(0) ?? 0;
  // Whitespace: ASCII spaces and line breaks, NBSP, the Unicode spaces and line and paragraph separators.
  if (
    cp === 0x20 ||
    (cp >= 0x09 && cp <= 0x0d) ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  ) {
    return 'space';
  }
  if (cp === 0x200d) return 'zwj';
  if (cp === 0xfe0e || cp === 0xfe0f) return 'vs';
  if (
    cp < 0x20 || // C0
    (cp >= 0x7f && cp <= 0x9f) || // DEL and C1
    (cp >= 0xd800 && cp <= 0xdfff) || // lone surrogates (a pair arrives as one code point)
    cp === 0x00ad || // soft hyphen
    cp === 0x034f || // combining grapheme joiner
    cp === 0x061c || // Arabic letter mark
    cp === 0x115f ||
    cp === 0x1160 || // Hangul fillers
    cp === 0x17b4 ||
    cp === 0x17b5 ||
    (cp >= 0x180b && cp <= 0x180f) || // Mongolian selectors and vowel separator
    cp === 0x200b || // zero width space
    cp === 0x200c || // zero width non-joiner
    cp === 0x200e ||
    cp === 0x200f || // directional marks
    (cp >= 0x202a && cp <= 0x202e) || // bidi embeddings and overrides
    (cp >= 0x2060 && cp <= 0x206f) || // word joiner, invisible operators, isolates, deprecated formats
    cp === 0x2800 || // braille blank
    cp === 0x3164 ||
    cp === 0xffa0 || // more fillers
    (cp >= 0xfe00 && cp <= 0xfe0d) || // other variation selectors
    cp === 0xfeff || // byte order mark, zero width no-break space
    (cp >= 0xfff9 && cp <= 0xfffc) || // interlinear annotation, object replacement
    cp === 0xfffe ||
    cp === 0xffff ||
    (cp >= 0x1d173 && cp <= 0x1d17a) || // musical format controls
    (cp >= 0xe0000 && cp <= 0xe0fff) // tags and the variation selector supplement
  ) {
    return 'drop';
  }
  return 'char';
}

/**
 * Cleans a sequence of code points. A ZWJ survives only between two visible characters (so family and
 * flag emoji stay whole). A variation selector 15 or 16 survives only right after a visible character.
 * Idempotent.
 */
function clean(points: readonly string[]): string[] {
  const out: string[] = [];
  const last = (): string | undefined => out[out.length - 1];
  for (const ch of points) {
    const kind = classify(ch);
    if (kind === 'drop') continue;
    if (kind === 'space') {
      if (last() === ZWJ) out.pop(); // a joiner next to whitespace joins nothing
      if (out.length > 0 && last() !== SPACE) out.push(SPACE);
    } else if (kind === 'zwj') {
      const prev = last();
      if (prev !== undefined && prev !== SPACE && prev !== ZWJ) out.push(ch);
    } else if (kind === 'vs') {
      const prev = last();
      if (prev !== undefined && prev !== SPACE && prev !== ZWJ && classify(prev) !== 'vs')
        out.push(ch);
    } else {
      out.push(ch);
    }
  }
  while (out.length > 0 && (last() === SPACE || last() === ZWJ)) out.pop();
  return out;
}

export function sanitisePeerText(raw: string, maxCodePoints: number = PEER_NAME_MAX): PeerText {
  const cleaned = clean(Array.from(raw));
  if (cleaned.length === 0) return { text: PEER_FALLBACK, clipped: false, full: PEER_FALLBACK };
  const full = cleaned.join('');
  const limit = Math.max(1, Math.floor(maxCodePoints));
  if (cleaned.length <= limit) return { text: full, clipped: false, full };
  // Clip, then clean again so a cut never leaves a dangling joiner, selector or space.
  const text = clean(cleaned.slice(0, limit)).join('');
  return { text, clipped: true, full };
}
