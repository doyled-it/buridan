// The starter stack's skipped set as screens use it: one store per launch, opened once, that never
// throws. The SQLite file is the home of the set; if it cannot be opened, read or written, the
// same set lives in memory for the rest of the run and the stack keeps working (a skipped card is
// a convenience, never worth blocking Keep or Skip for).
//
// UI-only state: it holds starter card keys and nothing else.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Launch } from '../runtime/launch';
import { useLaunchOrNull } from '../runtime/session-context';
import { createMemorySkippedStore, createSqliteSkippedStore } from './skipped-store';
import type { SkippedStore } from './skipped-store';

/** The UI-only database file in the app's SQLite directory (excluded from backups). */
export const UI_DB_NAME = 'buridan-ui.db';

/**
 * A store over `open` that falls back to memory. `save` always lands in memory first. After a save
 * in this run, `load` answers from memory (the newest set, even when the file could not be written);
 * before one it answers from the file. Neither method rejects.
 */
export function createResilientSkippedStore(open: () => Promise<SkippedStore>): SkippedStore {
  const memory = createMemorySkippedStore();
  const saved = new Set<string>();
  let opened: Promise<SkippedStore | null> | null = null;
  const file = (): Promise<SkippedStore | null> => {
    if (opened === null) opened = open().catch(() => null);
    return opened;
  };
  return {
    async load(deviceId) {
      if (saved.has(deviceId)) return memory.load(deviceId);
      try {
        const store = await file();
        if (store === null) return await memory.load(deviceId);
        return await store.load(deviceId);
      } catch {
        return memory.load(deviceId);
      }
    },
    async save(deviceId, keys) {
      await memory.save(deviceId, keys);
      saved.add(deviceId);
      try {
        const store = await file();
        if (store !== null) await store.save(deviceId, keys);
      } catch {
        // The set stays in memory for this run.
      }
    },
  };
}

const perLaunch = new WeakMap<Launch, SkippedStore>();
let noLaunch: SkippedStore | null = null;

/** The store of one launch, made once. Without a launch (a tree without the session gate) a shared memory store. */
function storeFor(launch: Launch | null): SkippedStore {
  if (launch === null) {
    noLaunch ??= createMemorySkippedStore();
    return noLaunch;
  }
  let store = perLaunch.get(launch);
  if (store === undefined) {
    store = createResilientSkippedStore(async () =>
      createSqliteSkippedStore(await launch.openNamedDb(UI_DB_NAME)),
    );
    perLaunch.set(launch, store);
  }
  return store;
}

export function useSkippedStore(): SkippedStore {
  const launch = useLaunchOrNull();
  return useMemo(() => storeFor(launch), [launch]);
}

const NONE: ReadonlySet<string> = new Set<string>();

/**
 * The skipped keys of this device, `null` until the first read finishes, and `refresh` to read them
 * again. The screen calls `refresh` when it takes focus back from the starter stack, so the Ideas
 * item follows what the stack decided.
 */
export function useSkippedKeys(deviceId: string): {
  keys: ReadonlySet<string> | null;
  refresh: () => void;
} {
  const store = useSkippedStore();
  const [keys, setKeys] = useState<ReadonlySet<string> | null>(null);
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    store.load(deviceId).then(
      (loaded) => {
        if (live) setKeys(loaded.length === 0 ? NONE : new Set(loaded));
      },
      () => {
        if (live) setKeys(NONE);
      },
    );
    return () => {
      live = false;
    };
  }, [store, deviceId, round]);
  return { keys, refresh };
}
