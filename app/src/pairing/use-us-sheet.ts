// The Us sheet's logic (pairing-screens plan, Task 24; design 6.4): the model of the live snapshot and
// the actions the rows take. The route stays thin and the sheet component only draws.
//
// Rows open other routes with `router.push`. The invite and join routes exist. `/earlier` (Task 30),
// `/ended` (Task 28) and `/recovery` (Task 31) are reserved paths whose files later tasks add; until
// then a press opens the router's unmatched-route screen and nothing else happens. "Leave this list"
// does not navigate: Task 27 draws its confirmation over this sheet, so the press only records that
// the person asked (`leaveRequested`), and nothing is sent.

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { usModel, US_ROUTES } from './us-model';
import type { UsModel, UsRowKind } from './us-model';
import { useUsSnapshot } from './us-session';

export type UsSheet = {
  readonly model: UsModel;
  /** Open the page behind a row. "Leave this list" asks for the confirmation instead. */
  readonly open: (row: UsRowKind) => void;
  /** The person pressed "Leave this list" and has not closed the question (Task 27 shows it). */
  readonly leaveRequested: boolean;
  readonly dismissLeave: () => void;
  readonly close: () => void;
};

export function useUsSheet(): UsSheet {
  const router = useRouter();
  const snapshot = useUsSnapshot();
  const model = useMemo(() => usModel(snapshot), [snapshot]);
  const [leaveRequested, setLeaveRequested] = useState(false);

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
          router.push(US_ROUTES.ended);
          return;
        case 'recovery':
          router.push(US_ROUTES.recovery);
          return;
        case 'leave':
          setLeaveRequested(true);
          return;
      }
    },
    [router],
  );

  return {
    model,
    open,
    leaveRequested,
    dismissLeave: useCallback(() => setLeaveRequested(false), []),
    close: useCallback(() => router.back(), [router]),
  };
}
