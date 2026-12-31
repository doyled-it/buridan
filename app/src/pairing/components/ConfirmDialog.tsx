// The question every wiping or irreversible action asks first (pairing-screens plan, Tasks 28 and 31): a
// dialog that names its outcome in the title, body and confirm button, with Cancel, a polite progress line
// while it runs and a failure next to the cause. Focus moves to the title when it opens (Q6); the screen
// that owns it gives focus back when it closes. Android back is Cancel, and Cancel does nothing mid-run.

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

/** Speaks `text` on iOS when it appears (Android reads the live region itself), never moving focus. */
function useAnnounce(text: string | null): void {
  useEffect(() => {
    if (text !== null) announce(text);
  }, [text]);
}

function Failure(p: { testID: string; text: string }): ReactElement {
  const theme = useTheme();
  return (
    <View
      testID={p.testID}
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name="triangle-alert" size={22} color={theme.colors.cut} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText style={{ color: theme.colors.cut }}>{p.text}</AppText>
      </View>
    </View>
  );
}

export type ConfirmDialogProps = {
  /** Prefix of the test ids (`delete`, `start`, `recovery-start`, ...). */
  id: string;
  title: string;
  body: string;
  confirmLabel: string;
  confirmVariant: 'destructive' | 'primary';
  busy: boolean;
  progressText: string;
  failureText: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** A question that names its outcome: title, body, the confirm button, Cancel, progress and a failure. */
export function ConfirmDialog(p: ConfirmDialogProps): ReactElement {
  const theme = useTheme();
  const win = useWindowDimensions();
  const titleRef = useRef<HostInstance>(null);

  // Focus moves into the dialog when it opens (Q6); the panel gives it back on close.
  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);
  useEffect(() => {
    if (p.busy) announce(p.progressText);
  }, [p.busy, p.progressText]);
  useAnnounce(p.failureText);

  return (
    <Modal
      testID={`${p.id}-modal`}
      transparent
      animationType="none"
      statusBarTranslucent
      visible
      onRequestClose={p.onCancel}
    >
      <View
        style={[
          StyleSheet.absoluteFill,
          { justifyContent: 'center', padding: theme.space[4], backgroundColor: 'rgba(0,0,0,0.5)' },
        ]}
      >
        <View
          testID={`${p.id}-dialog`}
          role="alertdialog"
          accessibilityViewIsModal
          accessibilityLabel={p.title}
          onAccessibilityEscape={p.onCancel}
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
          <View
            ref={titleRef}
            testID={`${p.id}-dialog-title`}
            accessible
            accessibilityRole="header"
          >
            <AppText variant="title">{p.title}</AppText>
          </View>
          <ScrollView>
            <AppText>{p.body}</AppText>
          </ScrollView>
          {p.busy ? (
            <View
              testID={`${p.id}-progress`}
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
            >
              <Icon name="refresh-cw" size={20} color={theme.colors.ink2} />
              <View style={{ flex: 1 }}>
                <AppText tone="ink2">{p.progressText}</AppText>
              </View>
            </View>
          ) : null}
          {p.failureText === null ? null : (
            <Failure testID={`${p.id}-failure`} text={p.failureText} />
          )}
          <Button
            label={p.confirmLabel}
            variant={p.confirmVariant}
            loading={p.busy}
            onPress={p.onConfirm}
            testID={`${p.id}-confirm`}
          />
          <Button
            label={COPY.leave.cancel}
            variant="secondary"
            disabled={p.busy}
            onPress={p.onCancel}
            testID={`${p.id}-cancel`}
          />
        </View>
      </View>
    </Modal>
  );
}
