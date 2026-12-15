// The Timer port over setTimeout and AppState (app-runtime design 6.4).
//
// - Times are bigint ms from the injected clock. A deadline is stored, not a delay, so a rearm
//   always works from what is left.
// - `setTimeout` takes at most 2^31-1 ms. A longer wait arms one chunk and re-arms when it fires.
// - A deadline that is past (or now) arms a zero-delay timer: it fires on the next tick, and
//   `onFire` is never called from inside `set`.
// - JavaScript timers stand still while the app is suspended and drift under load. When AppState
//   becomes `active`, every pending id is looked at again and each one whose deadline has passed
//   fires. A timer that wakes early (the clock says time is left) re-arms for the rest.
// - A deadline fires once: the entry is removed before `onFire` runs, so the callback may call
//   `set` or `cancel` freely.

import type { Clock, Timer } from '@buridan/core';
import { log } from './log';
import { systemClock } from './clock';

const MAX_DELAY_MS = 2 ** 31 - 1;

/** The part of React Native's AppState this needs. */
export interface AppStateLike {
  addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
}

type Entry = { at: bigint; handle: ReturnType<typeof setTimeout> | null };

export function appTimer(appState: AppStateLike, clock: Clock = systemClock()): Timer {
  const entries = new Map<string, Entry>();
  let onFire: ((id: string) => void) | null = null;

  function disarm(entry: Entry): void {
    if (entry.handle !== null) clearTimeout(entry.handle);
    entry.handle = null;
  }

  function fire(id: string, entry: Entry): void {
    disarm(entry);
    entries.delete(id);
    onFire?.(id);
  }

  function arm(id: string, entry: Entry): void {
    disarm(entry);
    const left = entry.at - clock.now();
    const delay = left <= 0n ? 0 : left > BigInt(MAX_DELAY_MS) ? MAX_DELAY_MS : Number(left);
    entry.handle = setTimeout(() => {
      // A later `set` or `cancel` replaced this entry: this wake-up is stale.
      if (entries.get(id) !== entry) return;
      entry.handle = null;
      if (entry.at - clock.now() <= 0n) {
        fire(id, entry);
      } else {
        log('timer_rearmed');
        arm(id, entry);
      }
    }, delay);
  }

  appState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    log('timer_active_sweep');
    const now = clock.now();
    for (const [id, entry] of [...entries]) {
      // The callback of an earlier id may have replaced or removed this one.
      if (entries.get(id) !== entry) continue;
      if (entry.at - now <= 0n) fire(id, entry);
    }
  });

  return {
    set(id, atMs) {
      if (typeof atMs !== 'bigint') throw new TypeError('deadline must be bigint ms');
      const old = entries.get(id);
      if (old) disarm(old);
      const entry: Entry = { at: atMs, handle: null };
      entries.set(id, entry);
      arm(id, entry);
    },
    cancel(id) {
      const old = entries.get(id);
      if (!old) return;
      disarm(old);
      entries.delete(id);
    },
    onFire(cb) {
      onFire = cb;
    },
  };
}
