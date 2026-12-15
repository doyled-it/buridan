// What an idea card shows: up to three read-only chips chosen per kind (design 6.3), the label
// chips with an overflow count, and the one accessibility label (design 9). Pure functions.
// The partner's reaction never enters here: `mine` and `bothLove` arrive as parameters from
// `reactionView`, and nothing reads the raw reaction map.

import type { FieldName, IdeaView, Kind, Reaction } from '@buridan/core';
import { COPY } from './copy';
import { KIND_LABEL, displayValue } from './display';

export interface ChipSpec {
  key: string;
  text: string;
}

const KIND_CHIP_FIELDS: Record<Kind, readonly FieldName[]> = {
  eat: ['how', 'cost', 'cuisine'],
  do: ['place', 'energy', 'timeNeeded'],
  watch: ['format', 'length', 'genre'],
  chore: ['choreEffort'],
};

const MAX_KIND_CHIPS = 3;
const MAX_LABEL_CHIPS = 2;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "Last done in October" from "YYYY-MM-DD", or null when the string is not a plain date. */
function lastDoneText(date: string): string | null {
  const m = ISO_DATE.exec(date);
  if (m === null) return null;
  const month = MONTHS[Number(m[2]) - 1];
  return month === undefined ? null : `Last done in ${month}`;
}

export function cardChips(
  view: IdeaView,
  lastDoneDate: string | null,
  labelNames: string[],
): { kind: ChipSpec[]; labels: ChipSpec[]; overflow: number } {
  const kind: ChipSpec[] = [];
  for (const field of KIND_CHIP_FIELDS[view.kind]) {
    const raw = view.fields[field];
    if (raw === undefined || raw === null || raw.trim() === '') continue;
    const text = displayValue(field, raw);
    if (text !== null) kind.push({ key: field, text });
  }
  if (view.kind === 'chore' && lastDoneDate !== null) {
    const text = lastDoneText(lastDoneDate);
    if (text !== null) kind.push({ key: 'lastDone', text });
  }
  const labels = labelNames
    .slice(0, MAX_LABEL_CHIPS)
    .map((text, i): ChipSpec => ({ key: `label:${i}`, text }));
  return {
    kind: kind.slice(0, MAX_KIND_CHIPS),
    labels,
    overflow: Math.max(0, labelNames.length - MAX_LABEL_CHIPS),
  };
}

const REACTION_WORDS: Record<Reaction, string> = {
  love: COPY.reactionText.loveIt.toLowerCase(),
  fine: COPY.reactionText.fine.toLowerCase(),
  not_for_me: COPY.reactionText.notForMe.toLowerCase(),
};

/**
 * "Thai takeout, Eat, Order in, $$, Thai. Your reaction: love it. You both love this."
 * The name is never truncated. `mine` is the viewer's own reaction; the partner's single
 * reaction has no place here, only the both-love badge.
 */
export function cardA11yLabel(p: {
  view: IdeaView;
  chips: ChipSpec[];
  mine: Reaction | null;
  bothLove: boolean;
  byline: string | null;
}): string {
  const name = p.view.fields['name'] ?? '';
  const head = [name, KIND_LABEL[p.view.kind], ...p.chips.map((c) => c.text)].join(', ');
  const sentences = [`${head}.`];
  if (p.mine !== null) sentences.push(`Your reaction: ${REACTION_WORDS[p.mine]}.`);
  if (p.bothLove) sentences.push(`${COPY.bothLove}.`);
  if (p.byline !== null) sentences.push(`${p.byline}.`);
  return sentences.join(' ');
}
