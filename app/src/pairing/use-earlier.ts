// "Your ideas from before" and Add all: the screen's logic (pairing-screens plan, Task 30; design 6.5).
// The list is read-only (name and kind). One button copies the whole list into the shared one through the
// planner and runner of Tasks 12 and 13; this hook adds only what a screen needs around them:
//
//   * A double tap runs once (`busy` is a ref, set before anything is awaited; `runAddAll` has its own
//     guard per store too).
//   * Duplicates are counted first. With any, the person is asked "N are already on our list. Skip them?",
//     yes by default, and nothing is written until they confirm. A saved plan is never asked about again:
//     the runner applies the duplicate rule once, when it plans.
//   * Progress, Cancel, the quota pause and the stop for a list that turned read-only are the runner's
//     results, shown as lines. Every stop can be resumed from the saved plan with "Add the remaining N".
//   * Leaving the screen stops a run at the next write (nothing is lost; the plan is saved).
//   * A saved plan whose earlier ideas are not in the copy on this phone (a plan of an older copy) is
//     forgotten, so it cannot make a new copy look finished.
//
// The progress state lives in `buridan-ui.db` (opened through the launch); this file never touches an
// idea's text beyond showing the names it is given.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listIdeas } from '@buridan/core';
import type { Kind, SqlDb } from '@buridan/core';
import { UI_DB_NAME } from '../ideas/starter-skipped';
import { useIdeasSession, useSnapshot } from '../ideas/session';
import type { Launch } from '../runtime/launch';
import { useLaunchOrNull } from '../runtime/session-context';
import { announce } from '../ui/feedback';
import { planAddAll } from './add-all';
import { createAddAllStore, isQuotaFull, runAddAll } from './add-all-store';
import type { AddAllStore } from './add-all-store';
import { COPY } from './copy';
import { useUs } from './us-session';

export type EarlierRow = { readonly id: string; readonly name: string; readonly kind: Kind };

export type EarlierPhase =
  | { kind: 'ready' }
  | {
      kind: 'asking';
      duplicates: number;
      /** What the run adds with the answer yes (skip) and with no. */
      skipCount: number;
      keepCount: number;
      skip: boolean;
    }
  | { kind: 'running'; done: number; total: number; stopping: boolean }
  | { kind: 'paused'; added: number }
  | { kind: 'stopped'; added: number }
  | { kind: 'read_only'; added: number }
  | { kind: 'failed'; added: number }
  | { kind: 'unsure'; added: number; unsure: number }
  | { kind: 'done'; added: number; skipped: number };

export type Earlier = {
  readonly rows: readonly EarlierRow[];
  /** The list can take writes (solo or paired and booted normally). */
  readonly editable: boolean;
  /**
   * What a saved run says has been read (or could not be). Until then the screen cannot know whether
   * the run is finished, so it draws no Add button.
   */
  readonly loaded: boolean;
  readonly phase: EarlierPhase;
  /** Copies made and copies planned in the saved plan; total 0 when there is none. */
  readonly saved: { readonly added: number; readonly total: number };
  readonly onAddAll: () => void;
  readonly chooseSkip: (skip: boolean) => void;
  readonly confirmAsk: () => void;
  readonly cancelAsk: () => void;
  readonly cancelRun: () => void;
};

const dbs = new WeakMap<Launch, Promise<SqlDb>>();

function dbFor(launch: Launch | null): Promise<SqlDb> {
  if (launch === null) return Promise.reject(new Error('no launch'));
  let db = dbs.get(launch);
  if (db === undefined) {
    db = launch.openNamedDb(UI_DB_NAME).catch((e: unknown) => {
      // Not remembered, so the next try opens it again.
      dbs.delete(launch);
      throw e;
    });
    dbs.set(launch, db);
  }
  return db;
}

/**
 * Forgets this phone's saved Add all run. "Start a new list" calls it once the earlier ideas are archived:
 * the new record keeps the same idea ids, so a finished run would otherwise still read as finished after
 * the next pairing. Best effort; a failure only leaves the saved run, which `inspect` still guards.
 */
export async function forgetAddAll(launch: Launch | null, deviceId: string): Promise<void> {
  if (launch === null) return;
  try {
    await createAddAllStore(await dbFor(launch), deviceId).clear();
  } catch {
    // Nothing to forget, or the file cannot be reached.
  }
}

type Inspected = { added: number; total: number; skipped: number; finished: boolean };

/**
 * What the saved plan says. A plan naming an earlier idea that is not in the copy on this phone belongs
 * to an older copy: it is wiped here, and the answer is "nothing saved".
 */
async function inspect(store: AddAllStore, earlierIds: ReadonlySet<string>): Promise<Inspected> {
  const saved = await store.read();
  if (saved.rows.length > 0 && saved.rows.some((r) => !earlierIds.has(r.earlierId))) {
    await store.clear();
    return { added: 0, total: 0, skipped: 0, finished: false };
  }
  const added = saved.rows.filter((r) => r.state === 'added').length;
  const total = saved.rows.length;
  return { added, total, skipped: saved.skipped, finished: total > 0 && added === total };
}

export function useEarlier(): Earlier {
  const us = useUs();
  const ideas = useIdeasSession();
  const { editable } = useSnapshot();
  const launch = useLaunchOrNull();
  const model = us.earlierModel();

  const rows = useMemo<readonly EarlierRow[]>(
    () =>
      model === null
        ? []
        : listIdeas(model).map((i) => ({ id: i.id, name: String(i.fields['name']), kind: i.kind })),
    [model],
  );
  const ids = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);

  const [phase, setPhase] = useState<EarlierPhase>({ kind: 'ready' });
  const [saved, setSaved] = useState({ added: 0, total: 0 });
  const [loaded, setLoaded] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  const signal = useRef({ cancelled: false });
  const storeRef = useRef<Promise<AddAllStore> | null>(null);

  const getStore = useCallback((): Promise<AddAllStore> => {
    if (storeRef.current === null) {
      const deviceId = ideas.snapshot().selfDeviceId;
      storeRef.current = dbFor(launch).then(
        (db) => createAddAllStore(db, deviceId),
        (e: unknown) => {
          storeRef.current = null;
          throw e;
        },
      );
    }
    return storeRef.current;
  }, [ideas, launch]);

  useEffect(() => {
    mounted.current = true;
    const stop = signal.current;
    return () => {
      mounted.current = false;
      stop.cancelled = true;
    };
  }, []);

  // What an earlier run left: show a finished one, remember the progress of an unfinished one.
  useEffect(() => {
    if (ids.size === 0) {
      setLoaded(true);
      return;
    }
    getStore()
      .then((store) => inspect(store, ids))
      .then((found) => {
        if (!mounted.current) return;
        setSaved({ added: found.added, total: found.total });
        if (found.finished) {
          setPhase((p) =>
            p.kind === 'ready' ? { kind: 'done', added: found.added, skipped: found.skipped } : p,
          );
        }
        setLoaded(true);
      })
      .catch(() => {
        // The saved run cannot be read: show the button, as for a phone with no saved run.
        if (mounted.current) setLoaded(true);
      });
  }, [getStore, ids]);

  const run = useCallback(
    async (store: AddAllStore, skipDuplicates: boolean, total: number, done: number) => {
      if (model === null) return;
      const stop = { cancelled: false };
      signal.current = stop;
      setPhase({ kind: 'running', done, total, stopping: false });
      announce(COPY.extra.addStarting(Math.max(total - done, 0)));
      let next: EarlierPhase;
      try {
        const result = await runAddAll({
          skipDuplicates,
          ideas,
          earlier: model,
          store,
          quotaFull: () => isQuotaFull(us.snapshot()),
          onProgress: (d, t) => {
            if (!mounted.current) return;
            setPhase((p) => (p.kind === 'running' ? { ...p, done: d, total: t } : p));
          },
          signal: stop,
        });
        switch (result.status) {
          case 'done':
            next =
              result.unconfirmed > 0
                ? { kind: 'unsure', added: result.added, unsure: result.unconfirmed }
                : { kind: 'done', added: result.added, skipped: result.skipped };
            break;
          case 'paused_quota':
            next = { kind: 'paused', added: result.added };
            break;
          case 'cancelled':
            next = { kind: 'stopped', added: result.added };
            break;
          case 'failed':
            next =
              result.reason === 'read_only'
                ? { kind: 'read_only', added: result.added }
                : { kind: 'failed', added: result.added };
            break;
        }
      } catch {
        next = { kind: 'failed', added: 0 };
      }
      const after = await store.progress().catch(() => null);
      busy.current = false;
      if (!mounted.current) return;
      if (after !== null) setSaved(after);
      // A throw leaves the count unknown; show what the store holds.
      if (next.kind === 'failed' && after !== null) next = { kind: 'failed', added: after.added };
      setPhase(next);
    },
    [ideas, model, us],
  );

  const onAddAll = useCallback((): void => {
    if (busy.current || model === null || !editable) return;
    busy.current = true;
    void (async () => {
      try {
        const store = await getStore();
        const found = await inspect(store, ids);
        if (found.total > 0 && !found.finished) {
          // A saved plan: carry on with it. The duplicate question was answered when it was made.
          await run(store, true, found.total, found.added);
          return;
        }
        const plan = planAddAll(model, ideas.snapshot().model, await store.load(), {
          skipDuplicates: false,
        });
        if (plan.duplicates > 0) {
          busy.current = false;
          if (mounted.current) {
            setPhase({
              kind: 'asking',
              duplicates: plan.duplicates,
              skipCount: plan.toAdd.length - plan.duplicates,
              keepCount: plan.toAdd.length,
              skip: true,
            });
          }
          return;
        }
        await run(store, false, plan.toAdd.length, 0);
      } catch {
        busy.current = false;
        if (mounted.current) setPhase({ kind: 'failed', added: 0 });
      }
    })();
  }, [editable, getStore, ideas, ids, model, run]);

  const chooseSkip = useCallback((skip: boolean): void => {
    setPhase((p) => (p.kind === 'asking' ? { ...p, skip } : p));
  }, []);

  const confirmAsk = useCallback((): void => {
    if (busy.current || phase.kind !== 'asking') return;
    // Nothing to add with Skip chosen: the screen shows a line, not a button, so a stray call does nothing.
    if (phase.skip && phase.skipCount === 0) return;
    busy.current = true;
    const { skip, skipCount, keepCount } = phase;
    void getStore().then(
      (store) => run(store, skip, skip ? skipCount : keepCount, 0),
      () => {
        busy.current = false;
        if (mounted.current) setPhase({ kind: 'failed', added: 0 });
      },
    );
  }, [getStore, phase, run]);

  const cancelAsk = useCallback((): void => {
    setPhase((p) => (p.kind === 'asking' ? { kind: 'ready' } : p));
  }, []);

  const cancelRun = useCallback((): void => {
    signal.current.cancelled = true;
    setPhase((p) => (p.kind === 'running' ? { ...p, stopping: true } : p));
  }, []);

  return {
    rows,
    editable,
    loaded,
    phase,
    saved,
    onAddAll,
    chooseSkip,
    confirmAsk,
    cancelAsk,
    cancelRun,
  };
}
