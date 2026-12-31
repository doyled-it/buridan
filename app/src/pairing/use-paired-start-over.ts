// "Not this phone? Start over" on the paired screen (design 6.2 and 6.3; rerun problem G1). One question
// first, because this ends the pairing on both phones and removes whatever the other phone wrote from this
// one. One send per confirmation (a ref guards a double tap). A failure leaves the phone paired and always says why
// in a toast, also after the screen was left; success goes to the list (Close keeps `router.back()`), which reads the solo list from the session.
//
// The answer comes after the wipe has returned the pairing view to idle, which unmounts the paired prompt
// this hook lives in. So the answer never waits for the prompt to be mounted: the navigation, the announcement
// and the failure toast all run from a ref. The screen is left once: `close` and `seeList` share one guard, for
// the Close button, See our list and success alike.

import { useCallback, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useToast } from '../ui/ToastHost';
import { announce } from '../ui/feedback';
import { COPY } from './copy';
import { useRouteAlive } from './route-alive';
import { useUs } from './us-session';

export type PairedStartOver = {
  /** The leave is out. */
  readonly running: boolean;
  /** Asks first, then starts over. Ignored while one is running or once the screen is closed. */
  readonly ask: () => void;
  /** Closes the screen with `router.back()`, once. For the Close button. */
  readonly close: () => void;
  /** Goes to the list (See our list, and a successful start over), once. Shares the guard with `close`. */
  readonly seeList: () => void;
};

export function usePairedStartOver(onClose: () => void, onList: () => void): PairedStartOver {
  const us = useUs();
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const sending = useRef(false);
  const closed = useRef(false);
  const routeAlive = useRouteAlive();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const listRef = useRef(onList);
  listRef.current = onList;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  // Every way out goes through here, so the screen is left once whichever comes first.
  const leave = useCallback((to: { current: () => void }): void => {
    if (closed.current) return;
    closed.current = true;
    to.current();
  }, []);
  const close = useCallback((): void => leave(closeRef), [leave]);
  const seeList = useCallback((): void => leave(listRef), [leave]);

  const run = useCallback((): void => {
    if (sending.current) return;
    sending.current = true;
    setRunning(true);
    us.startOverAfterPairing().then((r) => {
      sending.current = false;
      const gone = closed.current || !routeAlive.current;
      if (!gone) setRunning(false);
      if (!r.ok) {
        // A failure is always said, also after Close or the route was left: the phone is still paired
        // with the phone the person wanted to drop. The toast host sits above every route.
        toastRef.current.show({ message: COPY.extra.startOverFailed[r.reason] });
        return;
      }
      // A success after the screen was closed by hand, or the route was left (Android back), stays
      // silent: `router.back()` would pop whatever is on top now.
      if (gone) return;
      announce(COPY.extra.startOverDone);
      seeList();
    });
  }, [us, seeList, routeAlive]);

  const ask = useCallback((): void => {
    if (sending.current || closed.current || !routeAlive.current) return;
    const words = COPY.extra.startOverPaired;
    Alert.alert(
      words.title,
      words.body,
      [
        { text: words.cancel, style: 'cancel' },
        { text: words.confirm, style: 'destructive', onPress: run },
      ],
      { cancelable: true },
    );
  }, [run, routeAlive]);

  return { running, ask, close, seeList };
}
