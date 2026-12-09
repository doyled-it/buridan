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
