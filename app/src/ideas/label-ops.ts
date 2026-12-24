// Label rules as pure functions (ideas-screens design 6.7). No React, no I/O.
// Names are trimmed and counted in code points. "Equal ignoring case" means case only:
// accents make a different name. Starter labels (ids `std:...`) follow the same rules.

import { LIMITS, listIdeas } from '@buridan/core';
import type { LabelView, ModelState } from '@buridan/core';
import { COPY } from './copy';

type NameProblem = 'empty' | 'too_long';

function checkName(raw: string): { name: string } | { problem: NameProblem } {
  const name = raw.trim();
  if (name === '') return { problem: 'empty' };
  // Cheap exit for a string that cannot fit even as code points.
  if (name.length > LIMITS.labelName * 2 || Array.from(name).length > LIMITS.labelName) {
    return { problem: 'too_long' };
  }
  return { name };
}

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Live, non-deleted ideas per label id. A label no idea carries has no entry. */
export function labelCounts(model: ModelState): Map<string, number> {
  const counts = new Map<string, number>();
  for (const idea of listIdeas(model)) {
    for (const id of idea.labels) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** What typing a new label name does: select the label it matches, create it, or refuse. */
export function planNewLabel(
  labels: LabelView[],
  raw: string,
):
  | { kind: 'select'; id: string }
  | { kind: 'create'; name: string }
  | { kind: 'invalid'; reason: NameProblem } {
  const checked = checkName(raw);
  if ('problem' in checked) return { kind: 'invalid', reason: checked.problem };
  const existing = labels.find((l) => sameName(l.name, checked.name));
  if (existing) return { kind: 'select', id: existing.id };
  return { kind: 'create', name: checked.name };
}

/** Renaming a label: its own name in any case is fine, another label's name is a duplicate. */
export function planRename(
  labels: LabelView[],
  id: string,
  raw: string,
): { ok: true; name: string } | { ok: false; reason: NameProblem | 'duplicate' } {
  const checked = checkName(raw);
  if ('problem' in checked) return { ok: false, reason: checked.problem };
  const clash = labels.some((l) => l.id !== id && sameName(l.name, checked.name));
  if (clash) return { ok: false, reason: 'duplicate' };
  return { ok: true, name: checked.name };
}

/** An idea holds at most LIMITS.labelsPerIdea labels. */
export function attachLimit(selectedIds: readonly string[]): {
  atLimit: boolean;
  message: string | null;
} {
  const atLimit = selectedIds.length >= LIMITS.labelsPerIdea;
  return { atLimit, message: atLimit ? COPY.extra.labelLimit : null };
}
