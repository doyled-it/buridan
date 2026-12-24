// The ended-space screen's logic (pairing-screens plan, Task 28; design 6.5 and 8). "Delete this copy"
// wipes the person's only copy of their ideas, so it asks first (`requestDelete`), runs once per
// confirmation (a ref guards a double tap, because the wipe cannot be undone) and keeps the copy when it
// fails: the failure stays in the dialog with "Try again". A success changes the session to first launch,
// and the root shell's guard then swaps the main screens for onboarding, so nothing here navigates.
// "Start a new list" also asks first (it removes the read-only copy and keeps only its ideas), names the
// outcome, runs `UsSession.startNewList()` once per confirmation and keeps the copy and the question when it
// fails. On success the session is solo, so the screen closes (Close and back lead to the now editable list).
// While either runs, both actions are disabled.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIdeasSession } from '../ideas/session';
import { useLaunchOrNull } from '../runtime/session-context';
import { endedModel } from './ended-model';
import type { EndedModel } from './ended-model';
import { forgetAddAll } from './use-earlier';
import { useUs, useUsSnapshot } from './us-session';

export type EndedFailure = 'delete' | 'start';

export type Ended = {
  /** Null for a read-only copy with no ended record (shown with the plain read-only line). */
  readonly model: EndedModel | null;
  /** The delete question is showing. */
  readonly asking: boolean;
  /** The start-a-new-list question is showing. */
  readonly askingStart: boolean;
  readonly deleting: boolean;
  readonly starting: boolean;
  readonly failure: EndedFailure | null;
  readonly requestDelete: () => void;
  /** Closes the question. Ignored while the wipe runs, so a delete is never left unseen. */
  readonly cancelDelete: () => void;
  readonly confirmDelete: () => void;
  readonly requestStart: () => void;
  /** Closes the question. Ignored while the new list is being made. */
  readonly cancelStart: () => void;
  readonly confirmStart: () => void;
};

export function useEnded(onClose: () => void, first: 'delete' | 'start' | null = null): Ended {
  const us = useUs();
  const snapshot = useUsSnapshot();
  const ideas = useIdeasSession();
  const launch = useLaunchOrNull();
  const model = useMemo(() => endedModel(snapshot), [snapshot]);
  // `first` is the question the person already chose on the space banner: it shows at once.
  const [asking, setAsking] = useState(first === 'delete');
  const [askingStart, setAskingStart] = useState(first === 'start');
  const [deleting, setDeleting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<EndedFailure | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const requestDelete = useCallback((): void => {
    if (busy.current) return;
    setFailure(null);
    setAsking(true);
  }, []);

  const cancelDelete = useCallback((): void => {
    if (busy.current) return;
    setFailure(null);
    setAsking(false);
  }, []);

  const confirmDelete = useCallback((): void => {
    if (busy.current) return;
    busy.current = true;
    setDeleting(true);
    setFailure(null);
    us.deleteThisCopy().then(
      () => {
        busy.current = false;
        if (!mounted.current) return;
        setDeleting(false);
        setAsking(false);
      },
      () => {
        busy.current = false;
        if (!mounted.current) return;
        setDeleting(false);
        setFailure('delete');
      },
    );
  }, [us]);

  const requestStart = useCallback((): void => {
    if (busy.current) return;
    setFailure(null);
    setAskingStart(true);
  }, []);

  const cancelStart = useCallback((): void => {
    if (busy.current) return;
    setFailure(null);
    setAskingStart(false);
  }, []);

  const confirmStart = useCallback((): void => {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    setFailure(null);
    const deviceId = ideas.snapshot().selfDeviceId;
    us.startNewList().then(
      (result) => {
        // The archived ideas keep their ids: a finished Add all must not read as finished again.
        // Done even if the screen is gone by now.
        if (result.ok) void forgetAddAll(launch, deviceId);
        busy.current = false;
        if (!mounted.current) return;
        setStarting(false);
        if (result.ok) {
          setAskingStart(false);
          close.current();
        } else setFailure('start');
      },
      () => {
        busy.current = false;
        if (!mounted.current) return;
        setStarting(false);
        setFailure('start');
      },
    );
  }, [us, ideas, launch]);

  return {
    model,
    asking,
    askingStart,
    deleting,
    starting,
    failure,
    requestDelete,
    cancelDelete,
    confirmDelete,
    requestStart,
    cancelStart,
    confirmStart,
  };
}
