// The starter stack's skipped set as screens use it: one store per launch, opened once, that never
// throws. The SQLite file is the home of the set; if it cannot be opened, read or written, the
// same set lives in memory for the rest of the run and the stack keeps working (a skipped card is
// a convenience, never worth blocking Keep or Skip for).
//
// UI-only state: it holds starter card keys and the "keep-going prompt was shown" mark, nothing else.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Launch } from '../runtime/launch';
import { useLaunchOrNull } from '../runtime/session-context';
import { createMemoryPromptStore, createSqlitePromptStore } from './prompt-store';
import type { PromptStore } from './prompt-store';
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

/**
 * A prompt store over `open` that falls back to memory, like the skipped store. `markShown` always
 * lands in memory first, so within this run the mark holds even when the file cannot be written.
 * Neither method rejects. A failed read counts as not shown.
 */
export function createResilientPromptStore(open: () => Promise<PromptStore>): PromptStore {
  const memory = createMemoryPromptStore();
  let opened: Promise<PromptStore | null> | null = null;
  const file = (): Promise<PromptStore | null> => {
    if (opened === null) opened = open().catch(() => null);
    return opened;
  };
  return {
    async wasShown(deviceId) {
      if (await memory.wasShown(deviceId)) return true;
      try {
        const store = await file();
        return store === null ? false : await store.wasShown(deviceId);
      } catch {
        return false;
      }
    },
    async markShown(deviceId) {
      await memory.markShown(deviceId);
      try {
        const store = await file();
        if (store !== null) await store.markShown(deviceId);
      } catch {
        // The mark stays in memory for this run.
      }
    },
  };
}

interface UiStores {
  skipped: SkippedStore;
  prompt: PromptStore;
}

const perLaunch = new WeakMap<Launch, UiStores>();
let noLaunch: UiStores | null = null;

/** The stores of one launch, made once and sharing one database. Without a launch, shared memory stores. */
function storesFor(launch: Launch | null): UiStores {
  if (launch === null) {
    noLaunch ??= { skipped: createMemorySkippedStore(), prompt: createMemoryPromptStore() };
    return noLaunch;
  }
  let stores = perLaunch.get(launch);
  if (stores === undefined) {
    let db: ReturnType<Launch['openNamedDb']> | null = null;
    const open = (): ReturnType<Launch['openNamedDb']> => (db ??= launch.openNamedDb(UI_DB_NAME));
    stores = {
      skipped: createResilientSkippedStore(async () => createSqliteSkippedStore(await open())),
      prompt: createResilientPromptStore(async () => createSqlitePromptStore(await open())),
    };
    perLaunch.set(launch, stores);
  }
  return stores;
}

export function useSkippedStore(): SkippedStore {
  const launch = useLaunchOrNull();
  return useMemo(() => storesFor(launch).skipped, [launch]);
}

export function usePromptStore(): PromptStore {
  const launch = useLaunchOrNull();
  return useMemo(() => storesFor(launch).prompt, [launch]);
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
