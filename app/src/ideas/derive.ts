// Turns the model into the rows of the idea list: newest first by creation order (an edit never
// moves an idea), one kind, labels combined with AND, and a case and accent insensitive search over
// name, cuisine, genre and label names. Pure functions, no I/O.
//
// Privacy: the partner's reaction is read only through `reactionView`, which reports my own
// reaction and whether both of us love the idea. Nothing else about the partner's reaction reaches
// a row, a stamp or an accessibility label.

import { lastDone, listIdeas, listLabels, reactionView } from '@buridan/core';
import type { IdeaView, Kind, ModelState, Reaction, Slot } from '@buridan/core';
import { KIND_LABEL } from './display';
import { createQueryStore } from './query-store';

export { createQueryStore };

export interface Filters {
  kind: Kind | null;
  labelIds: readonly string[];
  query: string;
}

export interface IdeaRow {
  id: string;
  view: IdeaView;
  mine: Reaction | null;
  bothLove: boolean;
  lastDone: string | null;
  labelNames: string[];
  addedByPartner: boolean;
  /** Changes exactly when something a row shows changes, so a memoised row skips other renders. */
  stamp: string;
}

// Combining mark blocks as code unit ranges, so no Unicode property escape is needed on Hermes.
const MARK_RANGES: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];
const MARKS = new RegExp(
  `[${MARK_RANGES.map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join('')}]`,
  'g',
);
// Anything outside printable ASCII goes through NFD; plain text skips the cost.
const NON_PRINTABLE_ASCII = /[^ -~]/;

/** NFD, strip combining marks, lower-case, collapse whitespace. Never throws. */
export function normalizeForSearch(s: string): string {
  let out = s;
  if (NON_PRINTABLE_ASCII.test(out)) out = out.normalize('NFD').replace(MARKS, '');
  return out.toLowerCase().replace(/\s+/g, ' ').trim();
}

function searchTerms(query: string): string[] {
  const q = normalizeForSearch(query);
  return q === '' ? [] : q.split(' ');
}

function labelNameMap(model: ModelState): Map<string, string> {
  const map = new Map<string, string>();
  for (const l of listLabels(model)) map.set(l.id, l.name);
  return map;
}

function textField(view: IdeaView, name: string): string {
  const v = view.fields[name];
  return typeof v === 'string' ? v : '';
}

function matches(view: IdeaView, terms: string[], labelNames: Map<string, string>): boolean {
  let hay = `${normalizeForSearch(textField(view, 'name'))}\n${normalizeForSearch(
    textField(view, 'cuisine'),
  )}\n${normalizeForSearch(textField(view, 'genre'))}`;
  for (const id of view.labels) {
    const name = labelNames.get(id);
    if (name !== undefined) hay += `\n${normalizeForSearch(name)}`;
  }
  for (const term of terms) if (!hay.includes(term)) return false;
  return true;
}

/** Live ideas that pass the filters, newest first (the reverse of creation order). */
function select(
  model: ModelState,
  f: Filters,
  labelNames: Map<string, string>,
  all?: readonly IdeaView[],
): IdeaView[] {
  const oldestFirst = all ?? listIdeas(model);
  const terms = searchTerms(f.query);
  const out: IdeaView[] = [];
  for (let i = oldestFirst.length - 1; i >= 0; i--) {
    const view = oldestFirst[i] as IdeaView;
    if (f.kind !== null && view.kind !== f.kind) continue;
    let ok = true;
    for (const id of f.labelIds) {
      if (!view.labels.includes(id)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (terms.length > 0 && !matches(view, terms, labelNames)) continue;
    out.push(view);
  }
  return out;
}

function latestChange(view: IdeaView): bigint {
  let best = 0n;
  for (const key in view.changed) {
    const hlc = (view.changed[key] as { hlc: bigint }).hlc;
    if (hlc > best) best = hlc;
  }
  return best;
}

/**
 * `all` is the live ideas oldest first when the caller already has them for this notification
 * (`liveIdeasFor`); without it they are built here.
 */
export function deriveRows(
  model: ModelState,
  slot: Slot,
  f: Filters,
  all?: readonly IdeaView[],
): IdeaRow[] {
  const labelNames = labelNameMap(model);
  const views = select(model, f, labelNames, all);
  const rows: IdeaRow[] = new Array<IdeaRow>(views.length);
  for (let i = 0; i < views.length; i++) {
    const view = views[i] as IdeaView;
    const { mine, bothLove } = reactionView(model, view.id, slot);
    const done = view.kind === 'chore' ? lastDone(model, view.id) : null;
    const names: string[] = [];
    let labelKey = '';
    for (const id of view.labels) {
      const name = labelNames.get(id);
      if (name === undefined) continue;
      names.push(name);
      labelKey += `${id}=${name}\u001f`;
    }
    rows[i] = {
      id: view.id,
      view,
      mine,
      bothLove,
      lastDone: done,
      labelNames: names,
      addedByPartner: view.addedBy !== slot,
      stamp: `${latestChange(view)}|${labelKey}|${mine ?? ''}|${bothLove ? 1 : 0}|${done ?? ''}`,
    };
  }
  return rows;
}

/**
 * The list state from two counts, so a screen that already derived its rows pays nothing more:
 * `live` is every live idea, `shown` the rows that passed the filters. Never 'loading'.
 */
export function listStateFrom(live: number, shown: number): 'empty' | 'no_results' | 'list' {
  if (live === 0) return 'empty';
  return shown === 0 ? 'no_results' : 'list';
}

/** Never 'loading': a screen passes loading separately. */
export function listState(
  model: ModelState,
  f: Filters,
  all?: readonly IdeaView[],
): 'loading' | 'empty' | 'no_results' | 'list' {
  const live = all ?? listIdeas(model);
  if (live.length === 0) return 'empty';
  const filtered = f.kind !== null || f.labelIds.length > 0 || normalizeForSearch(f.query) !== '';
  if (!filtered) return 'list';
  const labelNames = normalizeForSearch(f.query) === '' ? new Map() : labelNameMap(model);
  return select(model, f, labelNames, live).length === 0 ? 'no_results' : 'list';
}

/** Drops label ids that no longer exist (the partner removed them). Same object when nothing drops. */
export function pruneFilters(f: Filters, existingLabelIds: readonly string[]): Filters {
  const kept = f.labelIds.filter((id) => existingLabelIds.includes(id));
  return kept.length === f.labelIds.length ? f : { ...f, labelIds: kept };
}

export function describeNoResults(
  f: Filters,
  labelNames: Record<string, string>,
): { kind: string | null; label: string | null } {
  const names: string[] = [];
  for (const id of f.labelIds) {
    const name = labelNames[id];
    if (name !== undefined) names.push(name);
  }
  return {
    kind: f.kind === null ? null : KIND_LABEL[f.kind],
    label: names.length === 0 ? null : names.join(', '),
  };
}
