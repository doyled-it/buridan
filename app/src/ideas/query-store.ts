// A tiny external store for the search query, shared by the iOS search tab and the list. It has no
// React import; screens read it with useSyncExternalStore. The query is local state only.

export interface QueryStore {
  get(): string;
  set(q: string): void;
  subscribe(l: () => void): () => void;
}

export function createQueryStore(): QueryStore {
  let query = '';
  const listeners = new Set<() => void>();
  return {
    get: () => query,
    set(q) {
      if (q === query) return;
      query = q;
      for (const l of [...listeners]) l();
    },
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}
