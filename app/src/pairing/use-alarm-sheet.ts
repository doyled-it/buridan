// When the alarm sheet opens (pairing-screens plan, Task 26; design 7.1, Appendix 9). The loud notices
// (`equivocation`) also show a blocking sheet, once for each (device id, code): the first time the
// screen sees one it asks the memory, and opens only if the pair was never recorded. It records the pair
// as it opens, so a relaunch (or the same notice clearing and coming back) does not open it again.
//
// The memory is UI-only state in `buridan-ui.db` (the same file as the starter stack's skipped set),
// opened through the launch. Without a launch (a tree without the session gate) it is in memory.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UI_DB_NAME } from '../ideas/starter-skipped';
import type { Launch } from '../runtime/launch';
import { useLaunchOrNull } from '../runtime/session-context';
import {
  createMemoryAlarmSeenStore,
  createResilientAlarmSeenStore,
  createSqliteAlarmSeenStore,
} from './alarm-seen';
import type { AlarmSeenStore } from './alarm-seen';
import type { SyncNoticeView } from './notice-map';

const perLaunch = new WeakMap<Launch, AlarmSeenStore>();
let noLaunch: AlarmSeenStore | null = null;

/** The store of one launch, made once. Without a launch a shared memory store. */
function storeFor(launch: Launch | null): AlarmSeenStore {
  if (launch === null) {
    noLaunch ??= createMemoryAlarmSeenStore();
    return noLaunch;
  }
  let store = perLaunch.get(launch);
  if (store === undefined) {
    store = createResilientAlarmSeenStore(async () =>
      createSqliteAlarmSeenStore(await launch.openNamedDb(UI_DB_NAME)),
    );
    perLaunch.set(launch, store);
  }
  return store;
}

/** The notices the sheet is for. */
export function isAlarm(view: SyncNoticeView): boolean {
  return view.severity === 'alarm' && view.action === 'ask_first';
}

export type AlarmSheetState = {
  /** The notice the open sheet is about, or null while it is closed. */
  readonly alarm: SyncNoticeView | null;
  readonly close: () => void;
};

export function useAlarmSheet(notices: readonly SyncNoticeView[]): AlarmSheetState {
  const launch = useLaunchOrNull();
  const store = useMemo(() => storeFor(launch), [launch]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Keys this screen has already asked the memory about: once is enough for the life of the screen.
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    for (const view of notices) {
      if (!isAlarm(view) || asked.current.has(view.key)) continue;
      asked.current.add(view.key);
      const device = view.device ?? '';
      void store.has(device, view.code).then((seen) => {
        if (seen || !mounted.current) return;
        void store.mark(device, view.code);
        setOpenKey(view.key);
      });
    }
  }, [notices, store]);

  // A notice that leaves the list by itself closes its sheet for good: the same key coming back is the
  // same (device, code) the memory already holds, so it must not reopen.
  useEffect(() => {
    if (openKey !== null && !notices.some((n) => n.key === openKey)) setOpenKey(null);
  }, [notices, openKey]);

  const alarm = openKey === null ? null : (notices.find((n) => n.key === openKey) ?? null);
  const close = useCallback(() => setOpenKey(null), []);
  return { alarm, close };
}
