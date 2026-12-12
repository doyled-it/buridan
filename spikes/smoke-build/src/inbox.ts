// Pure inbox helpers (no React Native imports). The share extension (iOS Swift) and the share target
// activity (Android Kotlin) each write one small JSON file per saved item; the app imports them.

export type InboxItem = {
  id: string;
  savedAt: string;
  name: string;
  kind: string;
  value: string;
};

export function parseInboxItem(text: string): InboxItem | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== 'string' ||
    r.id === '' ||
    typeof r.savedAt !== 'string' ||
    !Number.isFinite(Date.parse(r.savedAt)) ||
    typeof r.name !== 'string' ||
    typeof r.kind !== 'string' ||
    typeof r.value !== 'string'
  ) {
    return null;
  }
  return { id: r.id, savedAt: r.savedAt, name: r.name, kind: r.kind, value: r.value };
}

/** True when `iso` is a valid time before the build time: a leftover from an older install. */
export function isBefore(iso: string, builtAt: string | null): boolean {
  if (!builtAt) return false;
  const t = Date.parse(iso);
  const b = Date.parse(builtAt);
  return Number.isFinite(t) && Number.isFinite(b) && t < b;
}

export function isStaleItem(item: InboxItem, builtAt: string | null): boolean {
  return isBefore(item.savedAt, builtAt);
}

/** Newest first, then by id, so the display order is stable. */
export function sortItems(items: readonly InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt) || a.id.localeCompare(b.id));
}

/** One file waiting in the inbox, as the store sees it. */
export type InboxFile = {
  name: string;
  read: () => Promise<string>;
  /** Moves the file out of the inbox so it is imported once. */
  move: () => Promise<void>;
};

/**
 * Imports files one by one. A file that cannot be read, parsed or moved (for example because another sync
 * already moved it) is counted and skipped; it never stops the others and never throws.
 */
export async function importAll(files: readonly InboxFile[]): Promise<{ imported: InboxItem[]; unreadable: number }> {
  const imported: InboxItem[] = [];
  let unreadable = 0;
  for (const file of files) {
    try {
      const item = parseInboxItem(await file.read());
      if (!item) {
        unreadable += 1;
        continue;
      }
      await file.move();
      imported.push(item);
    } catch {
      unreadable += 1;
    }
  }
  return { imported, unreadable };
}

/** Shares one in-flight promise between overlapping callers, so two triggers never run the same work twice. */
export function singleFlight<A, T>(work: (arg: A) => Promise<T>): (arg: A) => Promise<T> {
  let running: Promise<T> | null = null;
  return (arg) => {
    if (!running) {
      running = work(arg).finally(() => {
        running = null;
      });
    }
    return running;
  };
}
