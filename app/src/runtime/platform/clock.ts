import type { Clock } from '@buridan/core';

/** Wall-clock time in ms since the epoch. The sync client handles clock skew, not this. */
export function systemClock(): Clock {
  return { now: () => BigInt(Date.now()) };
}
