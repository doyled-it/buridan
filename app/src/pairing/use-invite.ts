// The invite route's logic (pairing-screens plan, Task 18; design 6.2 and 9). It starts the invite on
// mount, follows the pairing view, owns the one `QrHolder` and the local ran-out flag, and hands the
// screen only derived facts. The raw view (which carries the QR bytes) never leaves this hook.
//
// The code's life, which the tests pin:
//  - The bytes go into the holder (a ref) only while the view is `qr`, the app is active and the code
//    has not run out by this screen's own clock. They are never in state, props, params or logs.
//  - The holder is cleared the moment any of those stops being true: the app leaves the foreground
//    (cleared inside the AppState listener, before the next render, so no commit draws the old code),
//    the code expires, the view leaves `qr` (Allow, failure, Cancel), and on unmount.
//  - A code that was cleared is never loaded again from the same bytes: coming back to the foreground
//    waits for the session's next `qr` view (a new object). The session zero-fills the old bytes.

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { PairingNotice, PairingView } from '../runtime/pairing-session';
import type { InviteAnswer, InvitePromptView } from './components/InvitePrompts';
import { inviterScreen, type InviterScreen } from './flow-model';
import { pairingNoticeText, failureText } from './notice-map';
import { usePairing, usePairingView } from './pairing-port';
import { QrHolder } from './qr-render';

export type { InviteAnswer, InvitePromptView };

/** The clock tick for the countdown and the prompt windows. */
const TICK_MS = 1000;
/** A "Show a new code" press that nothing follows is released after this long. */
const NEW_CODE_RELEASE_MS = 3000;

export type InviteNoticeModel = {
  readonly notice: PairingNotice;
  readonly text: string;
  readonly retry: boolean;
};

export type InviteModel = {
  /** The screen state, from the flow model. Never `invite` without a live code on screen. */
  readonly screen: InviterScreen['screen'];
  /** The one live code. Read through `holder.matrix()` at render; nothing else holds it. */
  readonly holder: QrHolder;
  /** True while the tile should draw the veil ("Code expired"). */
  readonly veiled: boolean;
  /** True while the tile should draw nothing (app not active, or no code held). */
  readonly blank: boolean;
  /** A live code is on screen, so the countdown shows. */
  readonly codeShown: boolean;
  readonly nowMs: number;
  /** The code's expiry on this phone's clock, or null without a `qr` view. */
  readonly deadlineMs: number | null;
  /** The pairing notice that leaves the attempt running, or null. */
  readonly notice: InviteNoticeModel | null;
  /** "Pairing did not finish. Nothing was shared." above the invite family, or false. */
  readonly ranOut: boolean;
  /** Primary sentence for `startover` and `unavailable`, else null. */
  readonly failureText: string | null;
  /** For the prompt seam: the view and when its prompt showed, else null. */
  readonly prompt: {
    view: InvitePromptView;
    shownAtMs: number | null;
    /** A line under the waiting spinner ("still trying"), else null. */
    noticeText: string | null;
  } | null;
  /** "Show a new code" was pressed and nothing has followed yet. */
  readonly newCodePending: boolean;
  /** Ask for a fresh code (Show a new code, Try again). Ignored while one is pending. */
  readonly showNewCode: () => void;
  /** Start a new attempt after a failure. */
  readonly startOver: () => void;
  /** Cancel and close. Calls the session's `cancel` at most once per mount. */
  readonly cancel: () => void;
  /** Cancel and leave the route for the list (See our list on the paired screen). */
  readonly seeList: () => void;
  readonly dismissRanOut: () => void;
  /** Task 19's prompts report Don't allow, No or the timer end here. */
  readonly onAnswered: (answer: InviteAnswer) => void;
};

function isPromptKind(k: PairingView['kind']): k is 'allow' | 'confirm' {
  return k === 'allow' || k === 'confirm';
}

function isPromptView(v: PairingView): v is InvitePromptView {
  return (
    v.kind === 'allow' || v.kind === 'confirm' || v.kind === 'confirming' || v.kind === 'paired'
  );
}

export function useInvite(onClose: () => void, onSeeList: () => void = onClose): InviteModel {
  const port = usePairing();
  const view = usePairingView();

  const holderRef = useRef<QrHolder | null>(null);
  if (holderRef.current === null) holderRef.current = new QrHolder();
  const holder = holderRef.current;
  const [, bump] = useReducer((n: number) => n + 1, 0);

  const [appActive, setAppActive] = useState(
    () => AppState.currentState !== 'inactive' && AppState.currentState !== 'background',
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [ranOut, setRanOut] = useState(false);
  const [newCodePending, setNewCodePending] = useState(false);
  const [shownAt, setShownAt] = useState<{ kind: 'allow' | 'confirm'; at: number } | null>(null);

  // ---- start, cancel and unmount ----

  const cancelled = useRef(false);
  const cancelOnce = useCallback((): void => {
    holder.clear();
    if (cancelled.current) return;
    cancelled.current = true;
    port.cancel();
  }, [holder, port]);

  useEffect(() => {
    cancelled.current = false;
    port.startInviting();
    return () => {
      cancelOnce();
    };
  }, [port, cancelOnce]);

  // ---- the app's state: the code is wiped inside the listener, ahead of any render ----

  useEffect(() => {
    // A change between the first render and this effect would otherwise be missed.
    if (AppState.currentState === 'inactive' || AppState.currentState === 'background') {
      holder.clear();
      setAppActive(false);
    }
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        setNowMs(Date.now());
        setAppActive(true);
        return;
      }
      holder.clear();
      setAppActive(false);
    });
    return () => sub.remove();
  }, [holder]);

  // ---- the clock ----

  const kind = view.kind;
  const ticking = appActive && (kind === 'qr' || isPromptKind(kind));
  useEffect(() => {
    if (!ticking) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [ticking]);

  const qrBytes = view.kind === 'qr' ? view.qr : null;
  const deadlineMs = view.kind === 'qr' ? Number(view.expiresAtMs) : null;
  const lapsed = deadlineMs !== null && nowMs >= deadlineMs;

  // The tick is a second wide; this makes the veil land at the expiry itself.
  useEffect(() => {
    if (deadlineMs === null || !appActive) return;
    const wait = deadlineMs - Date.now();
    if (wait <= 0) return;
    const id = setTimeout(() => setNowMs(Date.now()), wait + 1);
    return () => clearTimeout(id);
  }, [deadlineMs, appActive]);

  // ---- the holder follows the view (a layout effect: before the next paint) ----

  const handled = useRef<Uint8Array | null>(null);
  useLayoutEffect(() => {
    if (qrBytes === null) {
      handled.current = null;
      if (holder.matrix() !== null) {
        holder.clear();
        bump();
      }
      return;
    }
    if (!appActive || lapsed) {
      // Never load these bytes again; the session's next `qr` view is a new buffer.
      handled.current = qrBytes;
      if (holder.matrix() !== null) {
        holder.clear();
        bump();
      }
      return;
    }
    if (handled.current === qrBytes) return;
    handled.current = qrBytes;
    try {
      holder.set(qrBytes);
    } catch {
      holder.clear();
    }
    bump();
  }, [qrBytes, appActive, lapsed, holder]);

  // ---- prompts: when one showed, the ran-out flag and the one-answer guard ----

  const promptKind = isPromptKind(kind) ? kind : null;
  const prevPrompt = useRef<'allow' | 'confirm' | null>(null);
  useLayoutEffect(() => {
    setShownAt((prev) => {
      if (promptKind === null) return null;
      return prev !== null && prev.kind === promptKind
        ? prev
        : { kind: promptKind, at: Date.now() };
    });
    // The next prompt opening clears the ran-out notice. An answer sets it while the same prompt is
    // still showing, so a prompt that stays open never clears its own answer.
    if (promptKind !== null && prevPrompt.current !== promptKind) setRanOut(false);
    prevPrompt.current = promptKind;
  }, [promptKind]);

  const answered = useRef(false);
  const latestKind = useRef(kind);
  // One answer per prompt: a notice on the same prompt does not reopen it, a new kind does.
  useLayoutEffect(() => {
    latestKind.current = kind;
    answered.current = false;
  }, [kind]);
  // Any new view ends a pending "Show a new code".
  useLayoutEffect(() => {
    setNewCodePending(false);
  }, [view]);

  const onAnswered = useCallback(
    (answer: InviteAnswer): void => {
      const current = latestKind.current;
      if (!isPromptKind(current) || answered.current) return;
      answered.current = true;
      // The notice is set first, so it is already there when the fresh code replaces the prompt.
      setRanOut(true);
      const method =
        answer === 'deny' ? 'deny' : answer === 'no' ? 'no' : current === 'confirm' ? 'no' : 'deny';
      port[method]().catch(() => undefined);
    },
    [port],
  );

  const shownAtMs = promptKind !== null && shownAt?.kind === promptKind ? shownAt.at : null;
  const flow = inviterScreen(view, {
    appActive,
    allowShownAtMs: shownAtMs,
    nowMs,
    ranOut,
  });

  // A prompt that outlived its window while the app was away is answered by the screen's own timer.
  const stale = promptKind !== null && flow.screen === 'invite';
  useEffect(() => {
    if (stale) onAnswered('timeout');
  }, [stale, onAnswered]);

  // A stale prompt has no code to show yet; the fresh one follows `deny()` or `no()`.
  const screen: InviterScreen['screen'] = stale ? 'starting' : flow.screen;

  // ---- actions ----

  const release = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!newCodePending) return;
    release.current = setTimeout(() => setNewCodePending(false), NEW_CODE_RELEASE_MS);
    return () => {
      if (release.current !== null) clearTimeout(release.current);
    };
  }, [newCodePending]);

  const showNewCode = useCallback((): void => {
    if (newCodePending) return;
    setNewCodePending(true);
    // `startInviting` does nothing while an attempt is live, so the old one is ended first.
    port.cancel();
    port.startInviting();
  }, [newCodePending, port]);

  const startOver = useCallback((): void => {
    port.startInviting();
  }, [port]);

  const cancel = useCallback((): void => {
    cancelOnce();
    setRanOut(false);
    onClose();
  }, [cancelOnce, onClose]);

  const seeList = useCallback((): void => {
    cancelOnce();
    setRanOut(false);
    onSeeList();
  }, [cancelOnce, onSeeList]);

  const dismissRanOut = useCallback((): void => setRanOut(false), []);

  // ---- what the screen draws ----

  const inviteFamily =
    screen === 'invite' || screen === 'invite_veiled' || screen === 'invite_blank';
  const hasCode = holder.matrix() !== null;
  const veiled = screen === 'invite_veiled' || (kind === 'qr' && lapsed && appActive);
  const codeShown = screen === 'invite' && hasCode && !veiled;
  const noticeCode = 'notice' in view ? view.notice : undefined;
  let notice: InviteNoticeModel | null = null;
  if (inviteFamily && noticeCode !== undefined) {
    const n = pairingNoticeText(noticeCode);
    notice = { notice: noticeCode, text: n.text, retry: n.action === 'retry' };
  }
  let failure: string | null = null;
  if (view.kind === 'failed' && (screen === 'startover' || screen === 'unavailable')) {
    failure = failureText(
      view.reason,
      null,
      view.welcomeCode,
      'inviter',
      view.retryAfterMs,
    ).primary;
  }

  return {
    screen: veiled && screen === 'invite' ? 'invite_veiled' : screen,
    holder,
    veiled,
    blank: !appActive || (!veiled && !hasCode),
    codeShown,
    nowMs,
    deadlineMs,
    notice,
    ranOut: inviteFamily && flow.ranOut,
    failureText: failure,
    prompt: isPromptView(view)
      ? {
          view,
          shownAtMs,
          noticeText:
            view.kind === 'confirming' && noticeCode !== undefined
              ? pairingNoticeText(noticeCode).text
              : null,
        }
      : null,
    newCodePending,
    showNewCode,
    startOver,
    cancel,
    seeList,
    dismissRanOut,
    onAnswered,
  };
}
