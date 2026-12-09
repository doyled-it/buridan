import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { IMPORTED_DIR_NAME, INBOX_DIR_NAME } from './identity';
import { parseInboxItem, sortItems, type InboxItem } from './inbox';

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

/**
 * Moves every readable item from the inbox to the imported folder (so it is imported once) and returns all
 * imported items, newest first. Unreadable files are left alone. Safe to call often.
 */
export async function syncInbox(appGroupId: string): Promise<InboxItem[]> {
  const base = baseDirectory(appGroupId);
  if (!base) return [];
  const inbox = new Directory(base, INBOX_DIR_NAME);
  const imported = new Directory(base, IMPORTED_DIR_NAME);
  if (inbox.exists) {
    ensure(imported);
    for (const entry of inbox.list()) {
      if (!(entry instanceof File) || !entry.name.endsWith('.json')) continue;
      const item = parseInboxItem(await entry.text());
      if (item) await entry.move(new File(imported, entry.name));
    }
  }
  const items: InboxItem[] = [];
  if (imported.exists) {
    for (const entry of imported.list()) {
      if (!(entry instanceof File)) continue;
      const item = parseInboxItem(await entry.text());
      if (item) items.push(item);
    }
  }
  return sortItems(items);
}

/** Deletes pending and imported items. */
export function resetInbox(appGroupId: string): void {
  const base = baseDirectory(appGroupId);
  if (!base) return;
  for (const name of [INBOX_DIR_NAME, IMPORTED_DIR_NAME]) {
    const dir = new Directory(base, name);
    if (dir.exists) dir.delete();
  }
}
