import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { IMPORTED_DIR_NAME, INBOX_DIR_NAME } from './identity';
import { importAll, parseInboxItem, singleFlight, sortItems, type InboxFile, type InboxItem } from './inbox';

/**
 * Where the extension (iOS) or the share activity (Android) writes. On iOS that is the app group
 * container, on Android the app files folder (which Paths.document points to).
 */
function baseDirectory(appGroupId: string): Directory | null {
  if (Platform.OS === 'ios') return Paths.appleSharedContainers[appGroupId] ?? null;
  return Paths.document;
}

function ensure(dir: Directory): void {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
}

export type SyncResult = { items: InboxItem[]; unreadable: number };

async function syncOnce(appGroupId: string): Promise<SyncResult> {
  const base = baseDirectory(appGroupId);
  if (!base) return { items: [], unreadable: 0 };
  const inbox = new Directory(base, INBOX_DIR_NAME);
  const imported = new Directory(base, IMPORTED_DIR_NAME);
  let unreadable = 0;
  if (inbox.exists) {
    ensure(imported);
    const files: InboxFile[] = inbox
      .list()
      .filter((e): e is File => e instanceof File && e.name.endsWith('.json'))
      .map((e) => ({
        name: e.name,
        read: () => e.text(),
        move: () => e.move(new File(imported, e.name)),
      }));
    unreadable += (await importAll(files)).unreadable;
  }
  const items: InboxItem[] = [];
  if (imported.exists) {
    for (const entry of imported.list()) {
      if (!(entry instanceof File)) continue;
      try {
        const item = parseInboxItem(await entry.text());
        if (item) items.push(item);
      } catch {
        // a file that vanished while listing; the next sync sees it
      }
    }
  }
  return { items: sortItems(items), unreadable };
}

/**
 * Imports the inbox and lists all imported items, newest first. Launch and foreground can both trigger it, so
 * overlapping calls share ONE in-flight run (no two syncs fight over the same file). Never throws for a bad
 * file; unreadable inbox files are counted and left for the next sync.
 */
export const syncInbox = singleFlight(syncOnce);

/** Deletes pending and imported items. */
export function resetInbox(appGroupId: string): void {
  const base = baseDirectory(appGroupId);
  if (!base) return;
  for (const name of [INBOX_DIR_NAME, IMPORTED_DIR_NAME]) {
    const dir = new Directory(base, name);
    if (dir.exists) dir.delete();
  }
}
