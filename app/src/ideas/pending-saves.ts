// Ideas whose save came back maybe_saved and are being checked (ideas-screens design 6.4). The add and
// edit form puts an entry here with `add`; the Ideas tab watches the store, shows "Checking that this
// saved" and settles each entry with confirmSaved. A module store with no React import, like the
// query store. The text the person typed travels in the store, never in a route parameter.

export interface PendingSave {
  ideaId: string;
  name: string;
  /** What the form held when it closed, so "Add again" can put it back. */
  draftText: string;
}

export interface PendingSaves {
  add(ideaId: string, name: string, draftText: string): void;
  remove(ideaId: string): void;
  /** The current entries; a new Map on every change, so it is safe as a store snapshot. */
  snapshot(): ReadonlyMap<string, PendingSave>;
  subscribe(l: () => void): () => void;
  /** Keeps the text of a save that could not be confirmed, for the form to take. */
  stashRetry(draftText: string): void;
  /** Hands the stashed text over once and forgets it. */
  takeRetry(): string | null;
}

export function createPendingSaves(): PendingSaves {
  let entries: ReadonlyMap<string, PendingSave> = new Map();
  let retry: string | null = null;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const l of [...listeners]) l();
  };
  return {
    add(ideaId, name, draftText) {
      const next = new Map(entries);
      next.set(ideaId, { ideaId, name, draftText });
      entries = next;
      notify();
    },
    remove(ideaId) {
      if (!entries.has(ideaId)) return;
      const next = new Map(entries);
      next.delete(ideaId);
      entries = next;
      notify();
    },
    snapshot: () => entries,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    stashRetry(draftText) {
      retry = draftText;
    },
    takeRetry() {
      const out = retry;
      retry = null;
      return out;
    },
  };
}

/** The one store of the app. The form (Task 25) calls `pendingSaves.add`; the Ideas tab settles them. */
export const pendingSaves = createPendingSaves();
