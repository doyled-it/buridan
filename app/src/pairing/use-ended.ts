// The ended-space screen's logic (pairing-screens plan, Task 28; design 6.5 and 8). "Delete this copy"
// wipes the person's only copy of their ideas, so it asks first (`requestDelete`), runs once per
// confirmation (a ref guards a double tap, because the wipe cannot be undone) and keeps the copy when it
// fails: the failure stays in the dialog with "Try again". A success changes the session to first launch,
// and the root shell's guard then swaps the main screens for onboarding, so nothing here navigates.
// "Start a new list" runs `UsSession.startNewList()` once and, on success, closes the screen. While either
// runs, both actions are disabled.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endedModel } from './ended-model';
import type { EndedModel } from './ended-model';
import { useUs, useUsSnapshot } from './us-session';

export type EndedFailure = 'delete' | 'start';

export type Ended = {
  /** Null for a read-only copy with no ended record (shown with the plain read-only line). */
  readonly model: EndedModel | null;
  /** The delete question is showing. */
  readonly asking: boolean;
  readonly deleting: boolean;
  readonly starting: boolean;
  readonly failure: EndedFailure | null;
  readonly requestDelete: () => void;
  /** Closes the question. Ignored while the wipe runs, so a delete is never left unseen. */
  readonly cancelDelete: () => void;
  readonly confirmDelete: () => void;
  readonly startNewList: () => void;
};

export function useEnded(onClose: () => void): Ended {
  const us = useUs();
  const snapshot = useUsSnapshot();
  const model = useMemo(() => endedModel(snapshot), [snapshot]);
  const [asking, setAsking] = useState(false);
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

  const startNewList = useCallback((): void => {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    setFailure(null);
    us.startNewList().then(
      (result) => {
        busy.current = false;
        if (!mounted.current) return;
        setStarting(false);
        if (result.ok) close.current();
        else setFailure('start');
      },
      () => {
        busy.current = false;
        if (!mounted.current) return;
        setStarting(false);
        setFailure('start');
      },
    );
  }, [us]);

  return {
    model,
    asking,
    deleting,
    starting,
    failure,
    requestDelete,
    cancelDelete,
    confirmDelete,
    startNewList,
  };
}
