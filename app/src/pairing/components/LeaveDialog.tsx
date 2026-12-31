// The Leave dialog (pairing-screens plan, Task 27; design 8, no mockup). Leaving signs and sends the end
// of the shared list, which cannot be undone for the shared copy, so the primary button names the outcome
// ("Leave and keep a read-only copy") and Cancel changes nothing. While the send is out both buttons are
// disabled and a polite line says so. A failure stays in the dialog, next to the cause, with its own
// words and "Try again"; the list is untouched. Focus moves to the title when the dialog opens (Q6); the
// Us sheet gives it back to the Leave row on close. Android back is Cancel, and does nothing mid-send.

import { useEffect, useRef, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type HostInstance,
} from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';
import { PEER_FALLBACK, sanitisePeerText } from '../peer-text';
import type { LeaveFailure } from '../use-leave';

const FAILURE_TEXT: Record<LeaveFailure, () => string> = {
  network: () => COPY.extra.leaveFailed,
  refused: () => COPY.extra.leaveRefused,
};

/** The partner's name for the sentence: sanitised, with a capital when the stand-in opens it. */
function partnerFor(raw: string | null): string {
  const name = sanitisePeerText(raw ?? '').text;
  return name === PEER_FALLBACK ? COPY.extra.partner : name;
}

export function LeaveDialog(p: {
  partnerName: string | null;
  running: boolean;
  failure: LeaveFailure | null;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactElement {
  const theme = useTheme();
  const win = useWindowDimensions();
  const titleRef = useRef<HostInstance>(null);
  const failureText = p.failure === null ? null : FAILURE_TEXT[p.failure]();

  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);

  // The progress line is a live region on Android; iOS needs it spoken (`announce` does nothing on Android).
  useEffect(() => {
    if (p.running) announce(COPY.extra.leaving);
  }, [p.running]);

  // A failure is spoken where it appears (iOS; Android reads the live region), without moving focus.
  useEffect(() => {
    if (failureText !== null) announce(failureText);
  }, [failureText]);

  const cancel = (): void => {
    if (!p.running) p.onCancel();
  };

  return (
    <Modal transparent animationType="none" statusBarTranslucent visible onRequestClose={cancel}>
      <View
        style={[
          StyleSheet.absoluteFill,
          { justifyContent: 'center', padding: theme.space[4], backgroundColor: 'rgba(0,0,0,0.5)' },
        ]}
      >
        <View
          testID="leave-dialog"
          role="alertdialog"
          accessibilityViewIsModal
          accessibilityLabel={COPY.extra.leaveTitle}
          onAccessibilityEscape={cancel}
          style={{
            maxHeight: win.height * 0.9,
            gap: theme.space[3],
            padding: theme.space[4],
            borderRadius: theme.radius.card,
            backgroundColor: theme.colors.cardBg,
            borderWidth: 1,
            borderColor: theme.colors.line,
          }}
        >
          <View ref={titleRef} testID="leave-dialog-title" accessible accessibilityRole="header">
            <AppText variant="title">{COPY.extra.leaveTitle}</AppText>
          </View>
          <ScrollView>
            <AppText>{COPY.extra.leaveBody(partnerFor(p.partnerName))}</AppText>
          </ScrollView>
          {p.running ? (
            <View
              testID="leave-progress"
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
            >
              <Icon name="refresh-cw" size={20} color={theme.colors.ink2} />
              <View style={{ flex: 1 }}>
                <AppText tone="ink2">{COPY.extra.leaving}</AppText>
              </View>
            </View>
          ) : null}
          {failureText === null ? null : (
            <View
              testID="leave-failure"
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}
            >
              <View style={{ paddingTop: 2 }}>
                <Icon name="triangle-alert" size={22} color={theme.colors.cut} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText style={{ color: theme.colors.cut }}>{failureText}</AppText>
              </View>
            </View>
          )}
          <Button
            label={p.failure === null ? COPY.leave.keepCopy : COPY.unreachable.tryAgain}
            variant="primary"
            loading={p.running}
            onPress={p.onConfirm}
            testID="leave-confirm"
          />
          <Button
            label={COPY.leave.cancel}
            variant="secondary"
            disabled={p.running}
            onPress={cancel}
            testID="leave-cancel"
          />
        </View>
      </View>
    </Modal>
  );
}
