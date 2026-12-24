// React side of the pending saves: the entries as state, and the watcher that settles them.

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useRouter } from 'expo-router';
import { useToast } from '../ui/ToastHost';
import { COPY, unconfirmed } from './copy';
import { pendingSaves } from './pending-saves';
import type { PendingSave } from './pending-saves';
import { useIdeasSession } from './session';
import { confirmSaved } from './write-flow';

/** How long a save may stay unconfirmed in a paired list before it counts as missing. */
export const CONFIRM_WAIT_MS = 20_000;

/** The unsettled saves, by idea id. */
export function usePendingSaves(): ReadonlyMap<string, PendingSave> {
  return useSyncExternalStore(pendingSaves.subscribe, pendingSaves.snapshot, pendingSaves.snapshot);
}

const setTimer = (f: () => void, ms: number): (() => void) => {
  const handle = setTimeout(f, ms);
  return () => clearTimeout(handle);
};

/**
 * Settles each pending save with confirmSaved (20 s, the only timer this screen runs). A confirmed
 * save drops its marker. A missing one drops it too, keeps the text for the form and shows the
 * "Add again" message. Mount this once, on the Ideas tab.
 */
export function usePendingSaveWatcher(): void {
  const session = useIdeasSession();
  const router = useRouter();
  const toast = useToast();
  const pending = usePendingSaves();
  const started = useRef(new Set<string>());
  // Bumped on mount and unmount, so a wait begun by an earlier mount cannot settle a later one.
  const epoch = useRef(0);
  const latest = useRef({ router, toast });
  latest.current = { router, toast };

  useEffect(() => {
    epoch.current += 1;
    return () => {
      epoch.current += 1;
      // A remount starts the wait again for what is still pending.
      started.current.clear();
    };
  }, []);

  useEffect(() => {
    const mine = epoch.current;
    for (const entry of pending.values()) {
      if (started.current.has(entry.ideaId)) continue;
      started.current.add(entry.ideaId);
      void confirmSaved(session, entry.ideaId, { waitMs: CONFIRM_WAIT_MS, setTimer }).then(
        (result) => {
          if (epoch.current !== mine) return;
          started.current.delete(entry.ideaId);
          pendingSaves.remove(entry.ideaId);
          if (result === 'confirmed') return;
          pendingSaves.stashRetry(entry.draftText);
          latest.current.toast.show({
            message: unconfirmed(entry.name),
            actionLabel: COPY.extra.addAgain,
            onAction: () => latest.current.router.push('/idea/new'),
          });
        },
      );
    }
  }, [pending, session]);
}
