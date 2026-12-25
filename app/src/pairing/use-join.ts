// The join route's logic (pairing-screens plan, Task 21; design 6.3). It reads the phone's own live
// idea count, the camera permission and the pairing view, picks the screen through the flow model and
// hands the route only derived facts and actions.
//
//  - The pre-scan notice shows only when the phone holds at least one live idea (`listIdeas`, deleted
//    ones excluded) and has not been passed yet. With no ideas the route opens on the permission step.
//  - The camera is asked for only by `onContinue`, which only the permission panel offers. Opening the
//    route, the pre-scan notice and "Not now" never touch it.
//  - The scanner's bytes go to `startJoining` once; the port copies and zero-fills them.
//  - Leaving (Close, Not now, the scanner's close, unmount) calls the port's `cancel` once per mount.
//  - A phone that is already paired when the route opens leaves at once. Becoming paired during the
//    attempt (the success path) does not: the paired screen is the route's own.
//  - The states after a scan (Task 22): Cancel while waiting or checking is `giveUp()` once per state.
//    "Start over" calls `cancel()`, which clears a failed attempt (the session then shows idle), and
//    resets the pre-scan gate so the screen falls back to the entry step (pre-scan or scan) and a new
//    `startJoining` is possible; it also remembers that failed view as dismissed, so the screen reads idle
//    even before the session's own change reaches it. "See our list" asks the route to open the Ideas tab,
//    once.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { listIdeas } from '@buridan/core';
import { useSnapshot } from '../ideas/session';
import type { PairingView } from '../runtime/pairing-session';
import type { JoinStatesModel } from './components/JoinerStates';
import { joinerScreen, type JoinerScreen } from './flow-model';
import { usePairing, usePairingView } from './pairing-port';
import { usePairingPermission } from './use-pairing-permission';

export type JoinModel = {
  /** The screen state, or `loading` while the camera permission is unread or the route is leaving. */
  readonly screen: JoinerScreen | 'loading';
  /** The phone's own live ideas count, for the pre-scan notice. */
  readonly n: number;
  /** False while the app is in the background: the camera idles. */
  readonly active: boolean;
  /** The OS prompt is open. */
  readonly permissionBusy: boolean;
  /** "Scan the code" on the pre-scan notice: on to the permission step. */
  readonly passPrescan: () => void;
  /** The permission panel's Continue: the one place the OS prompt is asked for. */
  readonly onContinue: () => void;
  readonly openSettings: () => void;
  /** A valid code from the scanner. */
  readonly onCode: (bytes: Uint8Array) => void;
  /** Cancel the session (once) and leave the route. Used by Close, Not now and the scanner close. */
  readonly close: () => void;
  /** What the waiting, check, paired and start-over states draw and do. */
  readonly states: JoinStatesModel;
};

const IDLE: PairingView = { kind: 'idle' };

export function useJoin(onClose: () => void, onSeeList: () => void): JoinModel {
  const port = usePairing();
  const rawView = usePairingView();
  const snapshot = useSnapshot();
  const permission = usePairingPermission();

  // A failed view the person dismissed with "Start over" reads as `idle` at once. `cancel()` clears a
  // failed attempt in the session too, so this memory only covers the moment before that change arrives
  // (a new failure is a new object, so it is never hidden).
  const [dismissed, setDismissed] = useState<PairingView | null>(null);
  const dismissedRef = useRef<PairingView | null>(null);
  const viewRef = useRef<PairingView>(rawView);
  viewRef.current = rawView;
  const view = rawView === dismissed ? IDLE : rawView;

  const n = listIdeas(snapshot.model).length;
  const [prescanDone, setPrescanDone] = useState(false);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [active, setActive] = useState(
    () => AppState.currentState !== 'inactive' && AppState.currentState !== 'background',
  );

  // ---- cancel and unmount ----

  const cancelled = useRef(false);
  const cancelOnce = useCallback((): void => {
    if (cancelled.current) return;
    cancelled.current = true;
    port.cancel();
  }, [port]);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelOnce();
    };
  }, [cancelOnce]);

  // ---- already paired when the route opened ----

  const startedPaired = useRef(snapshot.mode === 'paired');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (startedPaired.current) onCloseRef.current();
  }, []);

  // ---- the app's state ----

  useEffect(() => {
    if (AppState.currentState === 'inactive' || AppState.currentState === 'background') {
      setActive(false);
    }
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);

  // ---- the screen ----

  const flow = joinerScreen(view, {
    hasIdeas: n > 0,
    permission: permission.state,
    prescanDone,
  });
  const waitsForPermission =
    flow === 'permission' || flow === 'denied' || flow === 'denied_blocked' || flow === 'scanning';
  const screen: JoinModel['screen'] = startedPaired.current
    ? 'loading'
    : waitsForPermission && !permission.loaded
      ? 'loading'
      : flow;

  // ---- actions ----

  const passPrescan = useCallback((): void => setPrescanDone(true), []);

  const requestPermission = permission.request;
  const busyRef = useRef(false);
  const onContinue = useCallback((): void => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPermissionBusy(true);
    requestPermission()
      .catch(() => undefined)
      .finally(() => {
        busyRef.current = false;
        setPermissionBusy(false);
      });
  }, [requestPermission]);

  const onCode = useCallback(
    (bytes: Uint8Array): void => {
      port.startJoining(bytes);
    },
    [port],
  );

  const close = useCallback((): void => {
    cancelOnce();
    onClose();
  }, [cancelOnce, onClose]);

  // ---- the states after a scan ----

  // The inviter's name is known from the check view on; a later failure names them in its sentence.
  const [seenName, setSeenName] = useState<string | null>(null);
  const nowName =
    view.kind === 'check' ? view.inviterName : view.kind === 'paired' ? view.name : null;
  if (nowName !== null && nowName !== seenName) setSeenName(nowName);
  const peerName = nowName ?? seenName;

  // Cancel while waiting or checking: one `giveUp()` per state, so a double tap sends one.
  const giveUpRef = useRef<string | null>(null);
  const [giveUpKind, setGiveUpKind] = useState<string | null>(null);
  const giveUp = useCallback((): void => {
    const kind = viewRef.current.kind;
    if (giveUpRef.current === kind) return;
    giveUpRef.current = kind;
    setGiveUpKind(kind);
    void port.giveUp().catch(() => undefined);
  }, [port]);

  const startOver = useCallback((): void => {
    const current = viewRef.current;
    if (current.kind !== 'failed' || dismissedRef.current === current) return;
    dismissedRef.current = current;
    setDismissed(current);
    giveUpRef.current = null;
    setGiveUpKind(null);
    setSeenName(null);
    setPrescanDone(false);
    port.cancel();
  }, [port]);

  const seeListRef = useRef(false);
  const [seeListPending, setSeeListPending] = useState(false);
  const onSeeListRef = useRef(onSeeList);
  onSeeListRef.current = onSeeList;
  const seeList = useCallback((): void => {
    if (seeListRef.current) return;
    seeListRef.current = true;
    setSeeListPending(true);
    onSeeListRef.current();
  }, []);

  const states: JoinStatesModel = {
    peerName,
    peerModel: view.kind === 'paired' ? view.model : null,
    failure:
      view.kind === 'failed'
        ? view.welcomeCode === undefined
          ? { reason: view.reason }
          : { reason: view.reason, welcomeCode: view.welcomeCode }
        : null,
    giveUp,
    giveUpPending: giveUpKind !== null && giveUpKind === view.kind,
    startOver,
    seeList,
    seeListPending,
  };

  return {
    screen,
    n,
    active,
    permissionBusy,
    passPrescan,
    onContinue,
    openSettings: permission.openSettings,
    onCode,
    close,
    states,
  };
}
