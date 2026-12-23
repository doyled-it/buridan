// The list the Ideas tab and the iOS search tab both show: rows derived from the model, the kind
// filter (local state of the screen that holds it), the label filter and the search query (two module
// stores, so the labels sheet can set the labels and the two tabs agree on the query). Nothing here
// is persisted.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { listLabels } from '@buridan/core';
import type { Kind } from '@buridan/core';
import { COPY, noResults } from './copy';
import { deriveRows, describeNoResults, listStateFrom, pruneFilters } from './derive';
import { liveIdeasFor } from './live-ideas';
import type { Filters, IdeaRow } from './derive';
import { needsOnboarding, useSnapshot } from './session';
import { createQueryStore } from './query-store';

/** The one search query of the app: the Android bar, the iOS fallback bar and the iOS search tab. */
export const ideasQuery = createQueryStore();

export interface LabelFilterStore {
  get(): readonly string[];
  set(ids: readonly string[]): void;
  toggle(id: string): void;
  subscribe(l: () => void): () => void;
}

export function createLabelFilterStore(): LabelFilterStore {
  let ids: readonly string[] = [];
  const listeners = new Set<() => void>();
  const store: LabelFilterStore = {
    get: () => ids,
    set(next) {
      if (next.length === ids.length && next.every((id, i) => id === ids[i])) return;
      ids = next;
      for (const l of [...listeners]) l();
    },
    toggle(id) {
      store.set(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
    },
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
  return store;
}

/** The labels the list is narrowed to. The labels sheet (Task 27) reads and writes it. */
export const ideasLabelFilter = createLabelFilterStore();

export interface IdeasList {
  rows: IdeaRow[];
  filters: Filters;
  /** True when a kind, a label or a search text narrows the list. */
  anyFilter: boolean;
  setKind(k: Kind | null): void;
  toggleLabel(id: string): void;
  setQuery(q: string): void;
  clear(): void;
  state: ReturnType<typeof listStateFrom> | 'loading';
  noResultsText: string | null;
}

/**
 * Memoised on the snapshot version (the model is mutated in place by sync, so its identity says
 * nothing) and the filters. 'loading' while the phone has no identity yet (the onboarding boot
 * states), so the empty state never flashes before a redirect; every other boot reads a store that is
 * already open. The `search` scope applies the query only: that tab has no kind or label controls.
 */
export function useIdeasList(scope: 'tab' | 'search' = 'tab'): IdeasList {
  const snapshot = useSnapshot();
  const query = useSyncExternalStore(ideasQuery.subscribe, ideasQuery.get, ideasQuery.get);
  const storedLabels = useSyncExternalStore(
    ideasLabelFilter.subscribe,
    ideasLabelFilter.get,
    ideasLabelFilter.get,
  );
  const [kind, setKindState] = useState<Kind | null>(null);
  const narrow = scope === 'tab';

  const { model, slot, version } = snapshot;
  const labels = useMemo(() => listLabels(model), [version]);
  const labelIds = useMemo(() => labels.map((l) => l.id), [labels]);

  // A label the partner removed while it was a filter drops out of the filter.
  const filters = useMemo<Filters>(
    () =>
      narrow
        ? pruneFilters({ kind, labelIds: storedLabels, query }, labelIds)
        : { kind: null, labelIds: [], query },
    [narrow, kind, storedLabels, query, labelIds],
  );
  useEffect(() => {
    if (narrow && filters.labelIds !== storedLabels) ideasLabelFilter.set(filters.labelIds);
  }, [narrow, filters.labelIds, storedLabels]);

  const loading = needsOnboarding(snapshot.boot);
  // The live ideas are built once per notification and shared with every other screen (live-ideas.ts);
  // the state comes from the row count, so it costs nothing beyond the rows.
  const live = useMemo(() => (loading ? [] : liveIdeasFor(snapshot)), [snapshot, loading]);
  const rows = useMemo(
    () => (loading ? [] : deriveRows(model, slot, filters, live)),
    [live, slot, filters, loading],
  );
  const state = useMemo<IdeasList['state']>(
    () => (loading ? 'loading' : listStateFrom(live.length, rows.length)),
    [live, rows, loading],
  );

  const noResultsText = useMemo(() => {
    if (state !== 'no_results') return null;
    if (filters.query.trim() !== '') return COPY.extra.noMatches(filters.query.trim());
    const names: Record<string, string> = {};
    for (const l of labels) names[l.id] = l.name;
    const d = describeNoResults(filters, names);
    return noResults(d.kind, d.label);
  }, [state, filters, labels]);

  const setKind = useCallback((k: Kind | null) => setKindState(k), []);
  const toggleLabel = useCallback((id: string) => ideasLabelFilter.toggle(id), []);
  const setQuery = useCallback((q: string) => ideasQuery.set(q), []);
  const clear = useCallback(() => {
    setKindState(null);
    ideasLabelFilter.set([]);
    ideasQuery.set('');
  }, []);

  const anyFilter =
    filters.kind !== null || filters.labelIds.length > 0 || filters.query.trim() !== '';
  return { rows, filters, anyFilter, setKind, toggleLabel, setQuery, clear, state, noResultsText };
}
