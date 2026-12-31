// The alarm sheet's memory (pairing-screens plan, Task 26; Appendix 9). The sheet opens once for each
// (device id, code); this records the pair so a relaunch does not open it again. UI-only state in the
// same backup-excluded database as the starter stack's skipped set: it holds a public device id and a
// closed notice code, nothing else (no name, no key, no text from the other phone).
//
// The store never rejects. If the file cannot be opened, read or written, the pairs live in memory for
// the rest of the run, so the worst case is one more sheet after a relaunch (the safe side).

import type { SqlDb } from '@buridan/core';

export interface AlarmSeenStore {
  has(deviceId: string, code: string): Promise<boolean>;
  mark(deviceId: string, code: string): Promise<void>;
}

const pairKey = (deviceId: string, code: string): string => `${deviceId}\u0000${code}`;

export function createMemoryAlarmSeenStore(): AlarmSeenStore {
  const seen = new Set<string>();
  return {
    async has(deviceId, code) {
      return seen.has(pairKey(deviceId, code));
    },
    async mark(deviceId, code) {
      seen.add(pairKey(deviceId, code));
    },
  };
}

const CREATE_TABLE =
  'CREATE TABLE IF NOT EXISTS alarm_seen (' +
  'device_id TEXT NOT NULL, code TEXT NOT NULL, PRIMARY KEY (device_id, code))';

export function createSqliteAlarmSeenStore(db: SqlDb): AlarmSeenStore {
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
    async has(deviceId, code) {
      await ensure();
      const rows = await db.all<{ one: number }>(
        'SELECT 1 AS one FROM alarm_seen WHERE device_id = ? AND code = ?',
        [deviceId, code],
      );
      return rows.length > 0;
    },
    async mark(deviceId, code) {
      await ensure();
      await db.run('INSERT OR IGNORE INTO alarm_seen (device_id, code) VALUES (?, ?)', [
        deviceId,
        code,
      ]);
    },
  };
}

/**
 * A store over `open` that falls back to memory. `mark` always lands in memory first, so a pair marked in
 * this run is known even when the file could not be written. Neither method rejects.
 */
export function createResilientAlarmSeenStore(open: () => Promise<AlarmSeenStore>): AlarmSeenStore {
  const memory = createMemoryAlarmSeenStore();
  let opened: Promise<AlarmSeenStore | null> | null = null;
  const file = (): Promise<AlarmSeenStore | null> => {
    if (opened === null) opened = open().catch(() => null);
    return opened;
  };
  return {
    async has(deviceId, code) {
      if (await memory.has(deviceId, code)) return true;
      try {
        const store = await file();
        return store === null ? false : await store.has(deviceId, code);
      } catch {
        return false;
      }
    },
    async mark(deviceId, code) {
      await memory.mark(deviceId, code);
      try {
        const store = await file();
        if (store !== null) await store.mark(deviceId, code);
      } catch {
        // The pair stays in memory for this run.
      }
    },
  };
}
