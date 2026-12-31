// Flow model for the pairing screens: every driver view maps to exactly one screen state, for each
// role. Pure and total: the only time it knows is the injected `nowMs`, and the result carries no
// view data (no QR bytes, no names), only a screen name and the invite route's `ranOut` flag.
//
// An explicit Deny, No or an expired Allow or Yes/No prompt makes the driver show a fresh QR, so
// the inviter lands on `invite` with `ranOut` carried from the route's state, never on `startover`.

import { ALLOW_WINDOW_MS, YESNO_WINDOW_MS, remainingMs } from './countdown';
import type { PairingFailure, PairingView } from '../runtime/pairing-session';

export type Permission = 'undetermined' | 'granted' | 'denied' | 'denied_blocked';

export type InviterScreen = {
  screen:
    | 'starting'
    | 'invite'
    | 'invite_veiled'
    | 'invite_blank'
    | 'allow'
    | 'confirm'
    | 'confirming'
    | 'paired'
    | 'startover'
    | 'unavailable';
  /** True only with the invite family: the last prompt ran out or was answered No. */
  ranOut: boolean;
};

export type JoinerScreen =
  | 'prescan'
  | 'permission'
  | 'denied'
  | 'denied_blocked'
  | 'scanning'
  | 'waiting'
  | 'check'
  | 'paired'
  | 'startover'
  | 'unavailable';

export type InviterUi = {
  appActive: boolean;
  /** When the current Allow or Yes/No prompt first showed, or null if the screen has not noted it. */
  allowShownAtMs: number | null;
  nowMs: number;
  /** From the invite route's state (Task 18): a prompt ran out or was answered No or Don't allow. */
  ranOut: boolean;
};

export type JoinerUi = {
  hasIdeas: boolean;
  permission: Permission;
  prescanDone: boolean;
};

function assertNever(x: never): never {
  throw new Error(`unhandled pairing view: ${JSON.stringify(x)}`);
}

/** A prompt shown at `shownAtMs` whose window has run out by `nowMs`. */
function promptStale(shownAtMs: number | null, windowMs: number, nowMs: number): boolean {
  return shownAtMs !== null && remainingMs(shownAtMs + windowMs, nowMs) === 0;
}

export function inviterScreen(view: PairingView, ui: InviterUi): InviterScreen {
  const plain = (screen: InviterScreen['screen']): InviterScreen => ({ screen, ranOut: false });
  const invite = (screen: InviterScreen['screen'], ranOut: boolean): InviterScreen => ({
    screen,
    ranOut,
  });
  switch (view.kind) {
    case 'idle':
      return plain('starting');
    case 'qr':
      return invite(ui.appActive ? 'invite' : 'invite_blank', ui.ranOut);
    case 'expired':
      return invite(ui.appActive ? 'invite_veiled' : 'invite_blank', ui.ranOut);
    case 'allow':
      // A prompt that outlived its window while the app was away was answered "no" by the screen's
      // own timer; the driver's next view is a fresh code, so show the invite, not a dead end.
      return promptStale(ui.allowShownAtMs, ALLOW_WINDOW_MS, ui.nowMs)
        ? invite('invite', true)
        : plain('allow');
    case 'confirm':
      return promptStale(ui.allowShownAtMs, YESNO_WINDOW_MS, ui.nowMs)
        ? invite('invite', true)
        : plain('confirm');
    case 'confirming':
      return plain('confirming');
    case 'paired':
      return plain('paired');
    // Joiner-only views: the inviter route never sees them, so wait calmly.
    case 'waiting':
    case 'check':
      return plain('starting');
    case 'failed':
      return plain(view.reason === 'not_available' ? 'unavailable' : 'startover');
    default:
      return assertNever(view);
  }
}

function entryScreen(ui: JoinerUi): JoinerScreen {
  if (ui.hasIdeas && !ui.prescanDone) return 'prescan';
  switch (ui.permission) {
    case 'undetermined':
      return 'permission';
    case 'granted':
      return 'scanning';
    case 'denied':
      return 'denied';
    case 'denied_blocked':
      return 'denied_blocked';
    default:
      return assertNever(ui.permission);
  }
}

export function joinerScreen(view: PairingView, ui: JoinerUi): JoinerScreen {
  switch (view.kind) {
    // Before a scan (and for inviter-only views a joiner route should never see), the entry gates
    // decide: the pre-scan notice, then the camera permission, then the scanner.
    case 'idle':
    case 'qr':
    case 'expired':
    case 'allow':
    case 'confirm':
    case 'confirming':
      return entryScreen(ui);
    case 'waiting':
      return 'waiting';
    case 'check':
      return 'check';
    case 'paired':
      return 'paired';
    case 'failed':
      return view.reason === 'not_available' ? 'unavailable' : 'startover';
    default:
      return assertNever(view);
  }
}

/**
 * Which copy a failed attempt uses. `joiner_reason` is the joiner's closed reason table (design
 * 7.3, including `relay_refused` and `aborted`; the inviter's own copy for those two is chosen by
 * role). `inviter_stopped` is every other failure, read from the inviter and generic copy.
 */
export function startOverKind(
  f: PairingFailure,
): 'joiner_reason' | 'inviter_stopped' | 'unavailable' {
  switch (f) {
    case 'not_available':
      return 'unavailable';
    case 'bad_qr':
    case 'relay_refused':
    case 'aborted':
    case 'expired':
    case 'welcome_rejected':
    case 'welcome_timeout':
    case 'gave_up':
    case 'restart':
      return 'joiner_reason';
    case 'second_party_alarm':
    case 'pairing_did_not_finish':
    case 'internal_error':
    case 'cannot_reach':
    case 'rate_limited':
      return 'inviter_stopped';
    default:
      return assertNever(f);
  }
}
