// "Not this phone? Start over" on the paired screen (design 6.2 and 6.3; rerun problem G1). One question
// first, because this ends the pairing on both phones and removes whatever the other phone wrote from this
// one. One send per confirmation (a ref guards a double tap). A failure leaves the phone paired and says why
// in a toast; success closes the screen, which reads the solo list from the session.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useToast } from '../ui/ToastHost';
import { announce } from '../ui/feedback';
import { COPY } from './copy';
import { useUs } from './us-session';

export type PairedStartOver = {
  /** The leave is out. */
  readonly running: boolean;
  /** Asks first, then starts over. Ignored while one is running. */
  readonly ask: () => void;
};

export function usePairedStartOver(onDone: () => void): PairedStartOver {
  const us = useUs();
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const sending = useRef(false);
  const mounted = useRef(true);
  const done = useRef(onDone);
  done.current = onDone;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback((): void => {
    if (sending.current) return;
    sending.current = true;
    setRunning(true);
    us.startOverAfterPairing().then((r) => {
      sending.current = false;
      if (!mounted.current) return;
      setRunning(false);
      if (r.ok) {
        announce(COPY.extra.startOverDone);
        done.current();
        return;
      }
      const words = COPY.extra.startOverFailed;
      toastRef.current.show({ message: words[r.reason] });
    });
  }, [us]);

  const ask = useCallback((): void => {
    if (sending.current) return;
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
  }, [run]);

  return { running, ask };
}
