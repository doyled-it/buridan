// The hand-over between a form and the labels screen opened over it in attach mode. The form calls
// `begin(owner, ids)` before it pushes the route; the route reads `get()` as its selection and writes
// every change back through `set`; the form listens and puts the ids into its own state. Module state
// only: nothing is persisted, and `owner` says which form the ids belong to.

export interface LabelPickStore {
  /** Starts a pick for `owner` (a form's draft key) with its current label ids. */
  begin(owner: string, ids: readonly string[]): void;
  owner(): string | null;
  get(): readonly string[];
  set(ids: readonly string[]): void;
  subscribe(l: () => void): () => void;
}

export function createLabelPickStore(): LabelPickStore {
  let owner: string | null = null;
  let ids: readonly string[] = [];
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const l of [...listeners]) l();
  };
  return {
    begin(next, initial) {
      owner = next;
      ids = [...initial];
      emit();
    },
    owner: () => owner,
    get: () => ids,
    set(next) {
      if (next.length === ids.length && next.every((id, i) => id === ids[i])) return;
      ids = [...next];
      emit();
    },
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}

export const labelPick = createLabelPickStore();
