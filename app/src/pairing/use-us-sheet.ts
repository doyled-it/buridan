// The Us sheet's logic (pairing-screens plan, Task 24; design 6.4): the model of the live snapshot and
// the actions the rows take. The route stays thin and the sheet component only draws.
//
// Rows open other routes with `router.push`. The invite and join routes exist. `/earlier` (Task 30),
// `/ended` (Task 28) and `/recovery` (Task 31) are reserved paths whose files later tasks add; until
// then a press opens the router's unmatched-route screen and nothing else happens. "Leave this list"
// does not navigate: the press (from the row, a notice's button or the alarm sheet) only records that
// the person asked (`leaveRequested`) and the Leave dialog (Task 27, `useLeave`) draws the question
// over this sheet. Nothing is sent until that dialog is confirmed.

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { usModel, US_ROUTES } from './us-model';
import type { UsModel, UsRowKind } from './us-model';
import { useLeave } from './use-leave';
import type { LeaveState } from './use-leave';
import { useUsSnapshot } from './us-session';

export type UsSheet = {
  readonly model: UsModel;
  /** Open the page behind a row. "Leave this list" asks for the confirmation instead. */
  readonly open: (row: UsRowKind) => void;
  /** The person pressed "Leave this list" and has not closed the question (the Leave dialog shows it). */
  readonly leaveRequested: boolean;
  /** Closes the question. Ignored while the leave is being sent, so a send is never left unseen. */
  readonly dismissLeave: () => void;
  /** The send behind the dialog's primary button. */
  readonly leave: LeaveState;
  readonly close: () => void;
};

export function useUsSheet(): UsSheet {
  const router = useRouter();
  const snapshot = useUsSnapshot();
  const model = useMemo(() => usModel(snapshot), [snapshot]);
  const [leaveRequested, setLeaveRequested] = useState(false);
  const leave = useLeave(() => setLeaveRequested(false));
  const { running, reset: resetLeave } = leave;

  const open = useCallback(
    (row: UsRowKind): void => {
      switch (row) {
        case 'invite':
          router.push(US_ROUTES.invite);
          return;
        case 'join':
          router.push(US_ROUTES.join);
          return;
        case 'earlier':
          router.push(US_ROUTES.earlier);
          return;
        case 'ended':
          // The ended copy's ideas are the list behind this sheet, and its banner holds "Start a new
          // list" and "Delete this copy": land on the list rather than on a second sheet with no ideas.
          router.dismissTo('/');
          return;
        case 'recovery':
          router.push(US_ROUTES.recovery);
          return;
        case 'leave':
          resetLeave();
          setLeaveRequested(true);
          return;
      }
    },
    [router, resetLeave],
  );

  return {
    model,
    open,
    leaveRequested,
    leave,
    dismissLeave: useCallback(() => {
      if (!running) setLeaveRequested(false);
    }, [running]),
    close: useCallback(() => router.back(), [router]),
  };
}
