// The Leave dialog's logic (pairing-screens plan, Task 27; design 8). One send per confirmation: a ref
// guards a double tap, because leaving is irreversible for the shared copy. While the send is out both
// buttons are disabled (`running`). A failure keeps the dialog open with its reason and changes nothing:
// the session leaves the list editable when `leave()` fails, and this hook adds no state of its own to
// the list. Success closes the dialog through `onDone`; the screens then read the ended copy from the
// snapshot, so nothing here navigates.

import { useCallback, useEffect, useRef, useState } from 'react';
import { announce } from '../ui/feedback';
import { COPY } from './copy';
import { useUs } from './us-session';

export type LeaveFailure = 'network' | 'refused';

export type LeaveState = {
  /** The signed leave is out. */
  readonly running: boolean;
  /** Why the last send failed, or null. Cleared by the next send and by `reset`. */
  readonly failure: LeaveFailure | null;
  /** Sends the leave once, however many times it is called while one is running. */
  readonly confirm: () => void;
  /** Forgets a failure, for the next time the dialog opens. Ignored while a send is out. */
  readonly reset: () => void;
};

export function useLeave(onDone: () => void): LeaveState {
  const us = useUs();
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<LeaveFailure | null>(null);
  const sending = useRef(false);
  const mounted = useRef(true);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const confirm = useCallback((): void => {
    if (sending.current) return;
    sending.current = true;
    setRunning(true);
    setFailure(null);
    us.leave().then(
      (result) => {
        sending.current = false;
        if (!mounted.current) return;
        setRunning(false);
        if (result.ok) {
          announce(COPY.extra.leftDone);
          done.current();
        } else setFailure(result.reason);
      },
      () => {
        // `leave` reports its failures as a result; a rejection means something unexpected broke
        // before the relay was reached, which the person can only retry.
        sending.current = false;
        if (!mounted.current) return;
        setRunning(false);
        setFailure('network');
      },
    );
  }, [us]);

  const reset = useCallback((): void => {
    if (!sending.current) setFailure(null);
  }, []);

  return { running, failure, confirm, reset };
}
