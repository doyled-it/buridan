import type { Scheduler } from '@buridan/core';

const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * The one-shot timer of the relay transport (the socket's ping and reconnect). `after` calls `fn`
 * once, never from inside `after`, and returns a function that cancels it. A wait above 2^31-1 ms,
 * which `setTimeout` cannot take, is served in chunks.
 */
export function appScheduler(): Scheduler {
  return {
    after(ms, fn) {
      if (!Number.isFinite(ms)) throw new RangeError('bad delay');
      let left = Math.max(0, Math.floor(ms));
      let handle: ReturnType<typeof setTimeout> | null = null;
      let cancelled = false;
      const arm = (): void => {
        const step = Math.min(left, MAX_DELAY_MS);
        left -= step;
        handle = setTimeout(() => {
          handle = null;
          if (cancelled) return;
          if (left > 0) arm();
          else fn();
        }, step);
      };
      arm();
      return () => {
        cancelled = true;
        if (handle !== null) clearTimeout(handle);
        handle = null;
      };
    },
  };
}
