// What the recovery screen says and offers, from one `UsSnapshot` (pairing-screens plan, Task 31; design 8).
// Pure: no React, no clock, no platform. The words are in `copy.ts`.
//
// The four boots that reach the screen (sync protocol 5.2; the session's `boot`):
//   keys_unreadable        the vault would not answer. Try again; after three failures also a new list.
//   lost_keys, mismatch    the keys are gone or are not the database's. Start a new list.
//   keys_present_db_empty  a reinstall, only when the old list is recorded (`last-couple`): leave the old
//                          list, then start a new one, or start a new list without leaving. Without a
//                          recorded old list the same boot is an interrupted first setup, which is the
//                          onboarding screen's.
// `db_unreadable` and `update_needed` never reach a screen: the session gate shows them (session-context).

import { COPY } from './copy';
import { PEER_FALLBACK } from './peer-text';
import type { UsSnapshot } from './us-session';
import type { BootState } from '../runtime/app-session';

export type RecoveryKind = 'keys_unreadable' | 'lost_keys' | 'mismatch' | 'keys_present';

export type RecoveryAction = 'try_again' | 'leave_and_start' | 'start_new_list';

/**
 * Failed tries before "Start a new list" is offered on `keys_unreadable`. The runtime's own limit
 * (`FAILURES_BEFORE_NEW_LIST` in `app-session.ts`) is internal and not on `AppSession`, so the screen
 * keeps its own copy of the number; the session refuses the wipe below it either way.
 */
export const FAILURES_BEFORE_NEW_LIST = 3;

export function recoveryKindFor(boot: BootState, oldListRecorded: boolean): RecoveryKind | null {
  switch (boot) {
    case 'keys_unreadable':
    case 'lost_keys':
    case 'mismatch':
      return boot;
    case 'keys_present_db_empty':
      return oldListRecorded ? 'keys_present' : null;
    default:
      return null;
  }
}

/** True for the boots the `/recovery` route is reachable in. */
export function recoveryBoot(boot: BootState, oldListRecorded: boolean): boolean {
  return recoveryKindFor(boot, oldListRecorded) !== null;
}

export type RecoveryModel = {
  readonly kind: RecoveryKind;
  readonly title: string;
  /** Plain paragraphs, in order. */
  readonly paragraphs: readonly string[];
  /** In display order. */
  readonly actions: readonly RecoveryAction[];
  /** There is a read-only list behind this screen to go back to. The reinstall boot has none. */
  readonly canClose: boolean;
};

/** The screen's content, or null when the session is not in a recovery state (the screen draws nothing). */
export function recoveryModel(s: UsSnapshot): RecoveryModel | null {
  const kind = recoveryKindFor(s.boot, s.oldListRecorded);
  if (kind === null) return null;
  // The partner's name is not known on these boots, so the stand-in is used in the design's sentence.
  const body = COPY.recovery.body(PEER_FALLBACK);
  switch (kind) {
    case 'keys_unreadable': {
      const stuck = s.keysRetryFailures >= FAILURES_BEFORE_NEW_LIST;
      return {
        kind,
        title: COPY.extra.recoveryUnreadableTitle,
        paragraphs: [
          COPY.extra.recoveryUnreadableBody,
          ...(stuck ? [COPY.extra.recoveryUnreadableStuck] : []),
          COPY.extra.recoveryCanLook,
        ],
        actions: stuck ? ['try_again', 'start_new_list'] : ['try_again'],
        canClose: true,
      };
    }
    case 'lost_keys':
      return {
        kind,
        title: COPY.extra.recoveryTitle,
        paragraphs: [body, COPY.extra.recoveryKeysGone, COPY.extra.recoveryCanLook],
        actions: ['start_new_list'],
        canClose: true,
      };
    case 'mismatch':
      return {
        kind,
        title: COPY.extra.recoveryTitle,
        paragraphs: [body, COPY.extra.recoveryMismatch, COPY.extra.recoveryCanLook],
        actions: ['start_new_list'],
        canClose: true,
      };
    case 'keys_present':
      return {
        kind,
        title: COPY.extra.recoveryTitle,
        paragraphs: [body, COPY.extra.recoveryKeysHere],
        actions: ['leave_and_start', 'start_new_list'],
        canClose: false,
      };
  }
}
