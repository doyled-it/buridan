// Whether the keep-going prompt of the starter stack was ever shown, kept per device id in the same
// UI-only database as the skipped set. It holds a device id and nothing else, is not synced data and
// never enters the data model. Keying by device id means a wiped copy starts clean.

import type { SqlDb } from '@buridan/core';

export interface PromptStore {
  wasShown(deviceId: string): Promise<boolean>;
  markShown(deviceId: string): Promise<void>;
}

export function createMemoryPromptStore(): PromptStore {
  const shown = new Set<string>();
  return {
    async wasShown(deviceId) {
      return shown.has(deviceId);
    },
    async markShown(deviceId) {
      shown.add(deviceId);
    },
  };
}

const CREATE_TABLE =
  'CREATE TABLE IF NOT EXISTS starter_prompt (device_id TEXT NOT NULL PRIMARY KEY)';

export function createSqlitePromptStore(db: SqlDb): PromptStore {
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
    async wasShown(deviceId) {
      await ensure();
      const rows = await db.all<{ device_id: string }>(
        'SELECT device_id FROM starter_prompt WHERE device_id = ?',
        [deviceId],
      );
      return rows.length > 0;
    },
    async markShown(deviceId) {
      await ensure();
      await db.run('INSERT OR IGNORE INTO starter_prompt (device_id) VALUES (?)', [deviceId]);
    },
  };
}
