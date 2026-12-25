// The recovery screen's logic (pairing-screens plan, Task 31; design 8). Three actions, one at a time:
//   Try again (keys_unreadable) reads the keys once more. It wipes nothing, so it does not ask.
//   Start a new list wipes the database and the keys. It asks first and names the outcome.
//   Leave the old list, then start a new one tells the relay, then wipes. It asks first too.
// A ref guards a double tap, because a wipe cannot be undone: one session call per confirmation. While one
// runs every other action is disabled and Close does nothing. A failure keeps the question open next to
// the cause with "Try again" and changes nothing here; the session reports a failed leave as `{ ok:
// false }` and wipes nothing in that case. A success changes the session's boot state, and the root
// shell's guard then leaves this route (`recoveryBoot`), so nothing here navigates.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { announce } from '../ui/feedback';
import { COPY } from './copy';
import { recoveryModel } from './recovery-model';
import type { RecoveryModel } from './recovery-model';
import { useUs, useUsSnapshot } from './us-session';

/** The question that is open. */
export type RecoveryAsk = 'start' | 'leave';
/** The call that is out. */
export type RecoveryBusy = 'retry' | 'start' | 'leave';

export type Recovery = {
  /** Null when the session is not in a recovery state (the screen draws nothing). */
  readonly model: RecoveryModel | null;
  readonly asking: RecoveryAsk | null;
  readonly busy: RecoveryBusy | null;
  /** Why the last call failed, or null. Cleared by the next call and by closing the question. */
  readonly failure: RecoveryBusy | null;
  /** Reads the keys again. Once, however many times it is called while it runs. */
  readonly retry: () => void;
  /** Opens a question. Ignored while a call is out. */
  readonly ask: (which: RecoveryAsk) => void;
  /** Closes the question. Ignored while a call is out, so a wipe is never left unseen. */
  readonly cancel: () => void;
  /** Runs the open question's action, once per confirmation. */
  readonly confirm: () => void;
};

export function useRecovery(): Recovery {
  const us = useUs();
  const snapshot = useUsSnapshot();
  const model = useMemo(() => recoveryModel(snapshot), [snapshot]);
  const [asking, setAsking] = useState<RecoveryAsk | null>(null);
  const [busy, setBusy] = useState<RecoveryBusy | null>(null);
  const [failure, setFailure] = useState<RecoveryBusy | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The questions announce their own progress and failure (`ConfirmDialog`); Try again has no dialog, so it
  // is announced here, and so is a success, which closes the dialog and leaves the route.
  const begin = useCallback((which: RecoveryBusy, spoken: string | null): boolean => {
    if (running.current) return false;
    running.current = true;
    setBusy(which);
    setFailure(null);
    if (spoken !== null) announce(spoken);
    return true;
  }, []);

  /** Ends a call. The result is spoken even if the screen is already gone (a success leaves the route). */
  const finish = useCallback(
    (which: RecoveryBusy, failed: boolean, spoken: string | null): void => {
      running.current = false;
      if (spoken !== null) announce(spoken);
      if (!mounted.current) return;
      setBusy(null);
      if (failed) setFailure(which);
      else setAsking(null);
    },
    [],
  );

  const retry = useCallback((): void => {
    if (!begin('retry', COPY.extra.recoveryChecking)) return;
    us.retryKeys().then(() => {
      // The keys were read when the session is no longer in `keys_unreadable`.
      const readable = us.snapshot().boot !== 'keys_unreadable';
      finish(
        'retry',
        !readable,
        readable ? COPY.extra.recoveryReadable : COPY.extra.recoveryStillUnreadable,
      );
    });
  }, [us, begin, finish]);

  const ask = useCallback((which: RecoveryAsk): void => {
    if (running.current) return;
    setFailure(null);
    setAsking(which);
  }, []);

  const cancel = useCallback((): void => {
    if (running.current) return;
    setFailure(null);
    setAsking(null);
  }, []);

  const confirm = useCallback((): void => {
    if (asking === 'start') {
      if (!begin('start', null)) return;
      us.startFreshList().then((r) =>
        finish('start', !r.ok, r.ok ? COPY.extra.recoveryStartDone : null),
      );
    } else if (asking === 'leave') {
      if (!begin('leave', null)) return;
      us.leaveOldThenStartNew().then((r) =>
        finish('leave', !r.ok, r.ok ? COPY.extra.recoveryLeaveDone : null),
      );
    }
  }, [asking, us, begin, finish]);

  return { model, asking, busy, failure, retry, ask, cancel, confirm };
}
