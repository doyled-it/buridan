// When each notice first appeared (pairing-screens plan, Task 25). A `SyncUiNotice` carries no age, and
// design 7.1 shows a `gap` only after it has lasted an hour, so something has to remember the first
// sighting. The Us adapter owns one tracker for the life of the session and hands each snapshot a frozen
// copy. Pure: the time arrives as an argument. The map is in memory only, so a relaunch starts the hour
// again (a gap that is real comes back with the next sync, and showing it late is the safe side).

import type { SyncUiNotice } from '@buridan/core';
import { noticeKey } from './notice-map';

export interface FirstSeen {
  /**
   * Records `now` for each notice not seen before and forgets the ones no longer listed. Returns a
   * frozen copy, by `noticeKey`.
   */
  observe(notices: readonly SyncUiNotice[], nowMs: number): ReadonlyMap<string, number>;
}

export function createFirstSeen(): FirstSeen {
  const seen = new Map<string, number>();
  return {
    observe(notices, nowMs) {
      const keys = new Set(notices.map(noticeKey));
      for (const key of [...seen.keys()]) if (!keys.has(key)) seen.delete(key);
      for (const key of keys) if (!seen.has(key)) seen.set(key, nowMs);
      return Object.freeze(new Map(seen));
    },
  };
}
