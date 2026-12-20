// The starter stack's skipped set, kept per device id in a small UI-only database. It holds
// starter card keys and nothing else: never idea content, keys or secrets. Keying by device id
// means a wiped copy (a new identity) starts clean without touching the runtime.

import type { SqlDb } from '@buridan/core';

export interface SkippedStore {
  load(deviceId: string): Promise<string[]>;
  save(deviceId: string, keys: string[]): Promise<void>;
}

export function createMemorySkippedStore(): SkippedStore {
  const sets = new Map<string, Set<string>>();
  return {
    async load(deviceId) {
      return [...(sets.get(deviceId) ?? [])];
    },
    async save(deviceId, keys) {
      sets.set(deviceId, new Set(keys));
    },
  };
}

const CREATE_TABLE =
  'CREATE TABLE IF NOT EXISTS starter_skipped (' +
  'device_id TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (device_id, key))';

export function createSqliteSkippedStore(db: SqlDb): SkippedStore {
  let ready: Promise<void> | null = null;
  // One creation per store instance; a failure is not remembered, so the next call retries.
  const ensure = (): Promise<void> => {
    if (!ready) {
      ready = db.exec(CREATE_TABLE).catch((e: unknown) => {
        ready = null;
        throw e;
      });
    }
    return ready;
  };
  return {
    async load(deviceId) {
      await ensure();
      const rows = await db.all<{ key: string }>(
        'SELECT key FROM starter_skipped WHERE device_id = ?',
        [deviceId],
      );
      return rows.map((r) => r.key);
    },
    async save(deviceId, keys) {
      await ensure();
      const unique = [...new Set(keys)];
      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM starter_skipped WHERE device_id = ?', [deviceId]);
        for (const key of unique) {
          await tx.run('INSERT INTO starter_skipped (device_id, key) VALUES (?, ?)', [
            deviceId,
            key,
          ]);
        }
      });
    },
  };
}
