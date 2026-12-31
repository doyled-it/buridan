// How the other phone's name is shown inside our own sentences and button labels (design 6.2 and 9).
// The text goes through `sanitisePeerText` (plain text, no control or bidirectional characters, clipped),
// then an ellipsis marks a clipped name. A name with nothing visible becomes the partner fallback, so
// sentences still read; `fallback` says that happened. Pure.

import { COPY } from './copy';
import { PEER_FALLBACK, PEER_MODEL_MAX, sanitisePeerText } from './peer-text';

export type PeerLabel = {
  /** Safe to put in a sentence or a button label. Never empty. */
  text: string;
  /** Nothing visible was left, so `text` is the generic stand-in. */
  fallback: boolean;
};

/** A name for a sentence start: the stand-in is capitalised ("Your partner wants to join"). */
export function peerName(raw: string): PeerLabel {
  const t = sanitisePeerText(raw);
  if (t.full === PEER_FALLBACK) return { text: COPY.extra.partner, fallback: true };
  return { text: t.clipped ? `${t.text}${COPY.extra.ellipsis}` : t.text, fallback: false };
}

/** A name inside a sentence or a label: the stand-in stays lower case ("Allow your partner"). */
export function peerNameInline(raw: string): PeerLabel {
  const n = peerName(raw);
  return n.fallback ? { text: COPY.extra.yourPartner, fallback: true } : n;
}

/** A phone model for a sentence, or null when nothing readable is left. */
export function peerModel(raw: string | null): string | null {
  if (raw === null) return null;
  const t = sanitisePeerText(raw, PEER_MODEL_MAX);
  if (t.full === PEER_FALLBACK) return null;
  return t.clipped ? `${t.text}${COPY.extra.ellipsis}` : t.text;
}
