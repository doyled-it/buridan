// The inviter's screen body (design 6.2, mockup p-invite). It draws the states of `useInvite` and
// nothing else: starting, the code with its countdown, the veiled code, a blank tile, the start-over
// and unavailable failures, and the seam for the prompt states (Task 19). Every word is from COPY.
// At 200 percent text the headline and the instruction are hidden so the code, the countdown and
// Cancel stay on screen (design 10).

import { useEffect, useRef, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  findNodeHandle,
  View,
  type HostInstance,
} from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useLargeText, useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import type { InviteModel } from '../use-invite';
import { Countdown } from './Countdown';
import { InviteNotice } from './InviteNotice';
import { InvitePrompts } from './InvitePrompts';
import { PairingFrame } from './PairingFrame';
import { QrTile } from './QrTile';

/** Moves screen reader focus to `ref` once, when `active` turns true. */
function useFocusWhen(active: boolean): React.RefObject<HostInstance | null> {
  const ref = useRef<HostInstance | null>(null);
  useEffect(() => {
    if (!active) return;
    const node = findNodeHandle(ref.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [active]);
  return ref;
}

export function InviteScreen(p: { invite: InviteModel }): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  const m = p.invite;
  const failed = m.screen === 'startover' || m.screen === 'unavailable';
  const messageRef = useFocusWhen(failed);

  const cancelButton = (label: string = COPY.invite.cancel): ReactElement => (
    <Button label={label} variant="quiet" onPress={m.cancel} testID="invite-cancel" />
  );

  let body: ReactElement | null;
  let footer: ReactElement | null;

  switch (m.screen) {
    case 'starting':
      body = (
        <View style={{ alignItems: 'center', gap: theme.space[3], paddingTop: theme.space[6] }}>
          <ActivityIndicator color={theme.colors.ink2} />
          <AppText tone="ink2" accessibilityLiveRegion="polite">
            {COPY.extra.starting}
          </AppText>
        </View>
      );
      footer = cancelButton();
      break;
    case 'invite':
    case 'invite_veiled':
    case 'invite_blank': {
      const veiled = m.screen === 'invite_veiled';
      body = (
        <>
          {large ? null : (
            <AppText variant="heading" style={{ alignSelf: 'stretch' }}>
              {COPY.extra.askToScan}
            </AppText>
          )}
          {m.ranOut ? (
            <InviteNotice
              testID="ran-out-notice"
              text={COPY.invite.didNotFinish}
              dismiss={{ label: COPY.extra.dismiss, onPress: m.dismissRanOut }}
            />
          ) : null}
          {m.notice !== null ? (
            <InviteNotice
              testID="invite-notice"
              text={m.notice.text}
              action={
                m.notice.retry
                  ? { label: COPY.pairingNotices.tryAgain, onPress: m.showNewCode }
                  : undefined
              }
            />
          ) : null}
          <QrTile holder={m.holder} veiled={veiled} blank={m.blank} />
          {m.codeShown && m.deadlineMs !== null ? (
            <View
              style={{
                alignSelf: 'stretch',
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                minHeight: theme.hit,
              }}
            >
              <Icon name="hourglass" size={24} color={theme.colors.ink2} />
              <View style={{ flex: 1 }}>
                <Countdown
                  deadlineMs={m.deadlineMs}
                  nowMs={m.nowMs}
                  label={COPY.invite.expiresIn}
                  announceStart={COPY.invite.expiresAnnounceStart}
                  announceThirty={COPY.extra.expiresAnnounce30}
                  tone="ink"
                />
                <AppText variant="small" tone="ink2">
                  {COPY.extra.newCodeAppears}
                </AppText>
              </View>
            </View>
          ) : null}
          {veiled ? (
            <AppText variant="small" tone="ink2" style={{ alignSelf: 'stretch' }}>
              {COPY.extra.onlyTwoMinutes}
            </AppText>
          ) : null}
          {large ? null : (
            <AppText variant="small" tone="ink2" style={{ alignSelf: 'stretch' }}>
              {COPY.extra.onTheirPhone}
            </AppText>
          )}
        </>
      );
      footer = (
        <>
          {veiled ? (
            <Button
              label={COPY.invite.showNewCode}
              icon="refresh-cw"
              loading={m.newCodePending}
              onPress={m.showNewCode}
              testID="invite-new-code"
            />
          ) : null}
          {cancelButton()}
        </>
      );
      break;
    }
    case 'startover':
    case 'unavailable':
      body = (
        <View
          ref={messageRef}
          accessible
          style={{ alignSelf: 'stretch', gap: theme.space[3], paddingTop: theme.space[4] }}
        >
          <View style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'flex-start' }}>
            <View style={{ paddingTop: 2 }}>
              <Icon name="triangle-alert" size={20} color={theme.colors.cut} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText>{m.failureText ?? ''}</AppText>
            </View>
          </View>
        </View>
      );
      footer =
        m.screen === 'startover' ? (
          <>
            <Button label={COPY.startOver.startOver} icon="refresh-cw" onPress={m.startOver} />
            {cancelButton(COPY.startOver.cancel)}
          </>
        ) : null;
      break;
    case 'allow':
    case 'confirm':
    case 'confirming':
    case 'paired':
      // The prompts draw their own frame (their own title and pinned actions). They get the view
      // (name and model, never the code), the clock and the way out.
      return m.prompt === null ? (
        <PairingFrame title={COPY.invite.title} onClose={m.cancel}>
          {null}
        </PairingFrame>
      ) : (
        <InvitePrompts
          view={m.prompt.view}
          shownAtMs={m.prompt.shownAtMs}
          nowMs={m.nowMs}
          onAnswered={m.onAnswered}
          onCancel={m.cancel}
        />
      );
    default: {
      const never: never = m.screen;
      throw new Error(`unhandled invite screen: ${String(never)}`);
    }
  }

  return (
    <PairingFrame title={COPY.invite.title} onClose={m.cancel} footer={footer ?? undefined}>
      {body}
    </PairingFrame>
  );
}
