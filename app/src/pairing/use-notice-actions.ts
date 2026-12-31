// What a notice's button does (pairing-screens plan, Task 26; design 7.1). One hook for the Us sheet, so
// the banner only draws. Every action is local to the screen: nothing here sends, leaves or wipes.
//
//   open_date_settings  the system settings (`Linking.openSettings`)
//   open_store          the store listing for this app
//   retry               asks the sync client to connect now (one at a time)
//   open_idea           closes the Us sheet, which lands on the list. A notice carries no idea id (the
//                       closed set is a code and a device), so the list is as close as it can get.
//   dismiss             hides the notice until it goes away and comes back
//   copy_details        shows a fixed details line to select (no clipboard package is installed)
//   ask_first           nothing: the banner's own button is "Leave this list" (the alarm sheet has both)
//
// A settings or store link that cannot open shows `COPY.extra.noticeActionFailed` beside that notice.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { announce } from '../ui/feedback';
import { COPY } from './copy';
import type { SyncNoticeView } from './notice-map';
import { useUs } from './us-session';

/** The listing a "needs a newer Buridan" notice opens. The iOS id exists only once the app is published. */
export function storeUrl(os: string = Platform.OS): string {
  return os === 'ios' ? 'itms-apps://apps.apple.com/' : 'market://details?id=com.doyledit.buridan';
}

/** The app version for the details line: only characters a version has, else "unknown". */
export function appVersion(): string {
  const v = Constants.expoConfig?.version;
  return typeof v === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(v) ? v : 'unknown';
}

/**
 * The details a person can pass on. A fixed shape from the closed code and the app version: it never
 * takes a notice's device id, a name or any text from the other phone.
 */
export function noticeDetails(view: Pick<SyncNoticeView, 'code'>): string {
  return COPY.extra.noticeDetails(view.code, appVersion());
}

export type NoticeActions = {
  readonly run: (view: SyncNoticeView) => void;
  /** The notice whose retry is running. */
  readonly busyKey: string | null;
  /** The notice whose settings or store link could not open. */
  readonly failedKey: string | null;
  /** The notice whose details line is showing. */
  readonly detailsKey: string | null;
};

export function useNoticeActions(p: { onLeave: () => void }): NoticeActions {
  const us = useUs();
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [detailsKey, setDetailsKey] = useState<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  const { onLeave } = p;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    (view: SyncNoticeView): void => {
      const fail = (): void => {
        if (mounted.current) setFailedKey(view.key);
      };
      setFailedKey(null);
      switch (view.action) {
        case 'open_date_settings':
          Linking.openSettings().then(undefined, fail);
          return;
        case 'open_store':
          Linking.openURL(storeUrl()).then(undefined, fail);
          return;
        case 'retry':
          if (running.current) return;
          running.current = true;
          setBusyKey(view.key);
          void us.retrySync().finally(() => {
            running.current = false;
            if (mounted.current) setBusyKey(null);
          });
          return;
        case 'open_idea':
          router.back();
          return;
        case 'dismiss':
          us.dismissNotice(view.key);
          return;
        case 'copy_details':
          setDetailsKey(view.key);
          announce(noticeDetails(view));
          return;
        case 'ask_first':
          onLeave();
          return;
        case 'none':
          return;
      }
    },
    [us, router, onLeave],
  );

  return { run, busyKey, failedKey, detailsKey };
}
