// The space banner's logic (pairing-screens plan, Task 25): the view of the live snapshot and the actions
// it offers. The component only draws.
//
// - "Try again" asks the session to connect now, once per tap (a press while one is running is ignored).
// - "Start a new list" on the unreachable banner opens a confirmation naming the outcome; confirming
//   calls `startNewSpace()` once. A failure keeps the list and the banner and says why.
// - On the ended banners both buttons open the `/ended` route with `ask` naming the question
//   (`start` or `delete`), so the screen opens straight at that confirmation and the person is not asked
//   to press the same button twice. The banner itself deletes and starts nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { spaceBannerView } from './space-banner-model';
import type { SpaceBannerAction, SpaceBannerOptions, SpaceBannerView } from './space-banner-model';
import { useUs, useUsSnapshot } from './us-session';
import { US_ROUTES } from './us-model';

export type NewSpaceFailure = 'network' | 'refused' | 'unavailable';

export type SpaceBannerState = {
  readonly view: SpaceBannerView | null;
  readonly retrying: boolean;
  readonly confirming: boolean;
  readonly starting: boolean;
  readonly failure: NewSpaceFailure | null;
  readonly act: (action: SpaceBannerAction) => void;
  readonly confirm: () => void;
  readonly dismiss: () => void;
};

function failureOf(e: unknown): NewSpaceFailure {
  const message = e instanceof Error ? e.message : '';
  return message === 'network' ? 'network' : message === 'refused' ? 'refused' : 'unavailable';
}

export function useSpaceBanner(options: SpaceBannerOptions): SpaceBannerState {
  const us = useUs();
  const router = useRouter();
  const snapshot = useUsSnapshot();
  const { readOnly, plainLine } = options;
  const view = useMemo(
    () => spaceBannerView(snapshot, { readOnly, plainLine }),
    [snapshot, readOnly, plainLine],
  );
  const kind = view?.kind ?? null;

  const [retrying, setRetrying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<NewSpaceFailure | null>(null);
  const retryRunning = useRef(false);
  const startRunning = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A failure belongs to the unreachable banner; when that banner goes, so does its message.
  useEffect(() => {
    if (kind !== 'cannot_reach') {
      setFailure(null);
      setConfirming(false);
    }
  }, [kind]);

  const retry = useCallback((): void => {
    if (retryRunning.current) return;
    retryRunning.current = true;
    setRetrying(true);
    void us.retrySync().finally(() => {
      retryRunning.current = false;
      if (mounted.current) setRetrying(false);
    });
  }, [us]);

  const act = useCallback(
    (action: SpaceBannerAction): void => {
      switch (action) {
        case 'retry':
          retry();
          return;
        case 'start_new_space':
          setFailure(null);
          setConfirming(true);
          return;
        case 'start_new_list':
          router.push({ pathname: US_ROUTES.ended, params: { ask: 'start' } });
          return;
        case 'delete_copy':
          router.push({ pathname: US_ROUTES.ended, params: { ask: 'delete' } });
          return;
      }
    },
    [retry, router],
  );

  const confirm = useCallback((): void => {
    if (startRunning.current) return;
    startRunning.current = true;
    setStarting(true);
    us.startNewSpace().then(
      () => {
        startRunning.current = false;
        if (!mounted.current) return;
        setStarting(false);
        setConfirming(false);
      },
      (e: unknown) => {
        startRunning.current = false;
        if (!mounted.current) return;
        setStarting(false);
        setConfirming(false);
        setFailure(failureOf(e));
      },
    );
  }, [us]);

  const dismiss = useCallback((): void => {
    if (!startRunning.current) setConfirming(false);
  }, []);

  return { view, retrying, confirming, starting, failure, act, confirm, dismiss };
}
