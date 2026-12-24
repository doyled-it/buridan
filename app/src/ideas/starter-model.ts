// The starter stack's model: the card order, which cards are still to decide, and the progress
// line. Pure functions over the starter ideas (100 cards, 25 per kind); no I/O, no clock, no randomness.
//
// A card is decided when its idea already exists (kept now or earlier, or added by hand with the
// same name) or when its key is in the skipped set. A deleted idea does not count, so deleting a
// kept starter idea lets its card come back.

import { KINDS, STARTER_IDEAS } from '@buridan/core';
import type { IdeaView, Kind, StarterIdea } from '@buridan/core';
import { normalizeForSearch } from './derive';

export type StarterAction =
  { key: string; action: 'keep'; ideaId: string } | { key: string; action: 'skip' };

const TOTAL = STARTER_IDEAS.length;

/** The keep-going prompt shows once, after this many decisions in a visit. */
export const PROMPT_AFTER = 20;

let cached: readonly StarterIdea[] | null = null;

/**
 * Round robin over the kinds in `KINDS` order (eat, do, watch, chore), each kind in its authored
 * order, until every card is placed. The first 4 cards cover every kind, and so do the first 10. The first five of each kind are the broadest
 * picks, so the first 20 cards of the stack are the crowd pleasers.
 */
export function orderStarter(): readonly StarterIdea[] {
  if (cached) return cached;
  const queues = KINDS.map((kind: Kind) => STARTER_IDEAS.filter((c) => c.kind === kind));
  // A kind outside KINDS would otherwise vanish; keep it at the end in authored order.
  const known = new Set<string>(KINDS);
  const rest = STARTER_IDEAS.filter((c) => !known.has(c.kind));
  const out: StarterIdea[] = [];
  for (let round = 0; out.length < STARTER_IDEAS.length - rest.length; round++) {
    for (const q of queues) {
      const card = q[round];
      if (card) out.push(card);
    }
  }
  out.push(...rest);
  cached = Object.freeze(out);
  return cached;
}

function existingNames(existing: readonly IdeaView[]): Set<string> {
  const names = new Set<string>();
  for (const idea of existing) {
    if (idea.deleted) continue;
    names.add(normalizeForSearch(String(idea.fields['name'] ?? '')));
  }
  return names;
}

function cardName(card: StarterIdea): string {
  return normalizeForSearch(String(card.fields.name ?? ''));
}

/** The cards still to decide, in stack order. */
export function remainingCards(
  existing: readonly IdeaView[],
  skipped: ReadonlySet<string>,
): StarterIdea[] {
  const names = existingNames(existing);
  return orderStarter().filter((c) => !skipped.has(c.key) && !names.has(cardName(c)));
}

export interface StarterProgress {
  position: number;
  decided: number;
  total: number;
  kept: number;
}

/**
 * Whether the keep-going prompt shows now: only on exactly the 20th decision of a visit, only if it
 * was never shown on this phone, and only when a card is left to go on to.
 */
export function shouldPrompt(p: { decisions: number; shown: boolean; remaining: number }): boolean {
  return !p.shown && p.decisions === PROMPT_AFTER && p.remaining > 0;
}

/**
 * `position` is the card now showing (decided cards plus one), held at the total once every card
 * is decided; `decided` counts cards decided in any visit. `kept` counts starter names present among the non-deleted ideas.
 */
export function starterProgress(
  existing: readonly IdeaView[],
  skipped: ReadonlySet<string>,
): StarterProgress {
  const decided = TOTAL - remainingCards(existing, skipped).length;
  const names = existingNames(existing);
  let kept = 0;
  for (const card of STARTER_IDEAS) if (names.has(cardName(card))) kept++;
  return { position: Math.min(decided + 1, TOTAL), decided, total: TOTAL, kept };
}
