// The inviter's prompt screens (pairing-screens plan, Task 19; design 6.2): Allow, Yes/No, the calm
// wait after Yes and the paired screen. The invite route renders this for those four views and nothing
// else. Allow and Yes go straight to the session (`allow()`, `yes()`); Don't allow, No, Close, Android
// back and the screen's own 2:00 timer report upward through `onAnswered`, and the route
// (`use-invite.ts`) sets the ran-out flag before it calls `deny()` or `no()`.
//
// A request key (the view's kind, name and model, counted up when any of them changes) is both the
// React key of the prompt and the check every handler passes first, so a prompt that was replaced can
// never answer the request that replaced it. The 2:00 window is counted from `shownAtMs`, the instant
// the route first saw the prompt, not from this component's mount.
//
// What the two non-prompt states draw:
//  - `confirming`: header (title, Close), a spinner with "Waiting for the other phone" (`COPY.check.
//    waiting`, polite live region) and Cancel (`COPY.invite.cancel`). Close and Cancel both leave.
//  - `paired`: `PromptHeading` "Paired with <name>." (`COPY.paired.heading`), "Their phone" and the
//    PeerCard, "Your list is on its way to <name>..." (`COPY.paired.onItsWay`) and "See our list"
//    (`COPY.paired.seeList`). The design's avatars and "Not this phone? Start over" are not drawn.

import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useSnapshot } from '../../ideas/session';
import type { PairingView } from '../../runtime/pairing-session';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { ALLOW_WINDOW_MS, YESNO_WINDOW_MS } from '../countdown';
import { COPY } from '../copy';
import { peerName } from '../peer-display';
import { usePairing } from '../pairing-port';
import { usePairedStartOver } from '../use-paired-start-over';
import { AllowPrompt } from './AllowPrompt';
import { ConfirmPrompt } from './ConfirmPrompt';
import { PairedBody } from './PairedBody';
import { PairingFrame } from './PairingFrame';

/** How a prompt ended without Allow or Yes: Don't allow, No, or the screen's own 2:00 timer. */
export type InviteAnswer = 'deny' | 'no' | 'timeout';

/** The views this seam draws. None of them carries the QR bytes. */
export type InvitePromptView = Extract<
  PairingView,
  { kind: 'allow' | 'confirm' | 'confirming' | 'paired' }
>;

export type InvitePromptsProps = {
  view: InvitePromptView;
  /** When the Allow or Yes/No prompt first showed, null for the other views. */
  shownAtMs: number | null;
  /** A line under the waiting spinner while the relay has not answered Yes, else null. */
  noticeText?: string | null;
  /** The route's one clock tick, so the prompt's countdown and the route agree. */
  nowMs: number;
  /** Don't allow, No, or the timer end. The route answers the session and notes the ran-out notice. */
  onAnswered: (answer: InviteAnswer) => void;
  /** Cancel while waiting, and "See our list" once paired: leave the route. */
  onCancel: () => void;
  /** See our list, and a successful start over: leave the route for the list. */
  onSeeList: () => void;
};

/** Counts up when the request changes, so a handler made for an earlier request can tell. */
function useRequestKey(view: InvitePromptView): number {
  const sig = `${view.kind}\u0000${'name' in view ? view.name : ''}\u0000${'model' in view ? (view.model ?? '') : ''}`;
  const [req, setReq] = useState({ sig, n: 0 });
  if (req.sig === sig) return req.n;
  setReq({ sig, n: req.n + 1 });
  return req.n + 1;
}

export function InvitePrompts(props: InvitePromptsProps): ReactElement | null {
  const { view, shownAtMs, nowMs, onAnswered, onCancel, onSeeList, noticeText = null } = props;
  const port = usePairing();
  const ownName = useSnapshot().selfName;
  const key = useRequestKey(view);
  const live = useRef(key);
  useLayoutEffect(() => {
    live.current = key;
  }, [key]);
  // A handler runs only while its own request is still the current one.
  const own =
    (fn: () => void): (() => void) =>
    () => {
      if (live.current === key) fn();
    };

  switch (view.kind) {
    case 'allow':
      return (
        <AllowPrompt
          key={key}
          name={view.name}
          model={view.model}
          deadlineMs={(shownAtMs ?? nowMs) + ALLOW_WINDOW_MS}
          nowMs={nowMs}
          onAllow={own(() => void port.allow().catch(() => undefined))}
          onDeny={own(() => onAnswered('deny'))}
          onTimeout={own(() => onAnswered('timeout'))}
        />
      );
    case 'confirm':
      return (
        <ConfirmPrompt
          key={key}
          name={view.name}
          model={view.model}
          inviterName={ownName}
          deadlineMs={(shownAtMs ?? nowMs) + YESNO_WINDOW_MS}
          nowMs={nowMs}
          onYes={own(() => void port.yes().catch(() => undefined))}
          onNo={own(() => onAnswered('no'))}
          onTimeout={own(() => onAnswered('timeout'))}
        />
      );
    case 'confirming':
      return <Confirming key={key} onCancel={onCancel} noticeText={noticeText} />;
    case 'paired':
      return (
        <Paired
          key={key}
          name={view.name}
          model={view.model}
          onClose={onCancel}
          onList={onSeeList}
        />
      );
    default: {
      const never: never = view;
      throw new Error(`unhandled prompt view: ${JSON.stringify(never)}`);
    }
  }
}

function Confirming(p: { onCancel: () => void; noticeText: string | null }): ReactElement {
  const theme = useTheme();
  return (
    <PairingFrame
      title={COPY.invite.title}
      onClose={p.onCancel}
      footer={
        <Button
          label={COPY.invite.cancel}
          variant="quiet"
          onPress={p.onCancel}
          testID="invite-cancel"
        />
      }
    >
      <View style={{ alignItems: 'center', gap: theme.space[3], paddingTop: theme.space[6] }}>
        <ActivityIndicator color={theme.colors.ink2} />
        <AppText tone="ink2" accessibilityLiveRegion="polite" testID="confirming-text">
          {COPY.check.waiting}
        </AppText>
        {p.noticeText !== null ? (
          <AppText tone="ink2" accessibilityLiveRegion="polite" testID="confirming-notice">
            {p.noticeText}
          </AppText>
        ) : null}
      </View>
    </PairingFrame>
  );
}

function Paired(p: {
  name: string;
  model: string | null;
  onClose: () => void;
  onList: () => void;
}): ReactElement {
  const name = peerName(p.name).text;
  const startOver = usePairedStartOver(p.onClose, p.onList);
  return (
    <PairingFrame
      title={null}
      onClose={startOver.close}
      footer={
        <Button label={COPY.paired.seeList} onPress={startOver.seeList} testID="paired-done" />
      }
    >
      <PairedBody
        heading={COPY.paired.heading(name)}
        name={p.name}
        model={p.model}
        line={COPY.paired.onItsWay(name)}
        onStartOver={startOver}
      />
    </PairingFrame>
  );
}
