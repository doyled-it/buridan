import { File, Paths } from 'expo-file-system';

import { parseProbe, type ExtensionProbe } from './checks';
import { PROBE_FILE_NAME } from './identity';

/** iOS only. Reads the file the share extension writes into the app group container. */
export async function readExtensionProbe(appGroupId: string): Promise<ExtensionProbe | null> {
  const dir = Paths.appleSharedContainers[appGroupId];
  if (!dir) return null;
  const file = new File(dir, PROBE_FILE_NAME);
  if (!file.exists) return null;
  return parseProbe(await file.text());
}

/** Group ids the app can actually reach (from its own entitlements), for the info panel. */
export function reachableAppGroups(): string[] {
  return Object.keys(Paths.appleSharedContainers);
}

/** iOS only. Deletes the probe file so an old result cannot be mistaken for a new one. */
export function deleteExtensionProbe(appGroupId: string): void {
  const dir = Paths.appleSharedContainers[appGroupId];
  if (!dir) return;
  const file = new File(dir, PROBE_FILE_NAME);
  if (file.exists) file.delete();
}
