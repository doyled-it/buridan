// The recovery screen's body (pairing-screens plan, Task 31; design 8, no mockup). A header with the
// heading and, when there is a read-only list behind it, Close; a status card with a warning icon and the
// plain words for this boot; then the actions, each named by its outcome. Focus moves to the heading when
// the screen opens (Q6).
//
// Try again has no question (it wipes nothing); it shows progress on its own button and a polite line, and
// a failure next to it with icon and words. "Start a new list" and "Leave the old list, then start a new
// one" open a `ConfirmDialog` that names what is deleted and that it cannot be recovered; while a call is
// out every action is disabled, and a failure stays in the dialog with "Try again" and changes nothing.
// Focus goes back to the button that opened a question when it closes.

import { useEffect, useRef, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  ScrollView,
  View,
  type HostInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import type { RecoveryAsk, Recovery } from '../use-recovery';
import { ConfirmDialog } from './ConfirmDialog';

function focusOn(ref: { current: HostInstance | null }): void {
  const node = findNodeHandle(ref.current);
  if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
}

function Questions(p: { r: Recovery }): ReactElement | null {
  const { r } = p;
  if (r.asking === 'start') {
    return (
      <ConfirmDialog
        id="recovery-start"
        title={COPY.extra.recoveryStartTitle}
        body={COPY.extra.recoveryStartBody}
        confirmLabel={
          r.failure === 'start' ? COPY.unreachable.tryAgain : COPY.extra.recoveryStartConfirm
        }
        confirmVariant="destructive"
        busy={r.busy === 'start'}
        progressText={COPY.extra.startingNewList}
        failureText={r.failure === 'start' ? COPY.extra.recoveryStartFailed : null}
        onConfirm={r.confirm}
        onCancel={r.cancel}
      />
    );
  }
  if (r.asking === 'leave') {
    return (
      <ConfirmDialog
        id="recovery-leave"
        title={COPY.extra.recoveryLeaveTitle}
        body={COPY.extra.recoveryLeaveBody}
        confirmLabel={
          r.failure === 'leave' ? COPY.unreachable.tryAgain : COPY.extra.recoveryLeaveConfirm
        }
        confirmVariant="destructive"
        busy={r.busy === 'leave'}
        progressText={COPY.extra.recoveryLeaving}
        failureText={r.failure === 'leave' ? COPY.extra.recoveryLeaveFailed : null}
        onConfirm={r.confirm}
        onCancel={r.cancel}
      />
    );
  }
  return null;
}

export function RecoveryPanel(p: { recovery: Recovery; onClose: () => void }): ReactElement {
  const theme = useTheme();
  const { recovery: r } = p;
  const { model } = r;
  const shown = model !== null;
  const titleRef = useRef<HostInstance>(null);
  const startRef = useRef<HostInstance>(null);
  const leaveRef = useRef<HostInstance>(null);
  const was = useRef<RecoveryAsk | null>(null);

  // Focus moves to the heading when the screen opens (Q6).
  useEffect(() => {
    focusOn(titleRef);
  }, [shown]);
  // ... and back to the button that opened a question when it closes (a failure, Cancel).
  useEffect(() => {
    const before = was.current;
    was.current = r.asking;
    if (r.asking !== null || before === null) return;
    focusOn(before === 'start' ? startRef : leaveRef);
  }, [r.asking]);

  if (model === null) {
    // Not a recovery state (a stale link, or the state just ended): nothing of this screen shows.
    return <View testID="recovery-empty" style={{ flex: 1, backgroundColor: theme.colors.bg }} />;
  }

  const busy = r.busy !== null;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.bg }} edges={['top', 'bottom']}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[2],
        }}
      >
        <View
          ref={titleRef}
          testID="recovery-title"
          accessible
          accessibilityRole="header"
          style={{ flex: 1 }}
        >
          <AppText variant="title">{model.title}</AppText>
        </View>
        {model.canClose ? (
          <Button
            label={COPY.extra.close}
            icon="x"
            variant="quiet"
            disabled={busy}
            onPress={p.onClose}
            testID="recovery-close"
          />
        ) : null}
      </View>
      <ScrollView
        testID="recovery-body"
        contentContainerStyle={{
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[5],
        }}
      >
        <View
          testID="recovery-status"
          style={{
            padding: theme.space[4],
            gap: theme.space[3],
            borderRadius: theme.radius.card,
            backgroundColor: theme.colors.surface2,
            borderWidth: 1,
            borderColor: theme.colors.line,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}>
            <View style={{ paddingTop: 2 }}>
              <Icon name="triangle-alert" size={22} color={theme.colors.ink} />
            </View>
            <View style={{ flex: 1, gap: theme.space[2] }}>
              {model.paragraphs.map((text) => (
                <AppText key={text}>{text}</AppText>
              ))}
            </View>
          </View>
          {r.busy === 'retry' ? (
            <View
              testID="recovery-progress"
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
            >
              <Icon name="refresh-cw" size={20} color={theme.colors.ink2} />
              <View style={{ flex: 1 }}>
                <AppText tone="ink2">{COPY.extra.recoveryChecking}</AppText>
              </View>
            </View>
          ) : null}
          {r.failure === 'retry' ? (
            <View
              testID="recovery-failure"
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}
            >
              <View style={{ paddingTop: 2 }}>
                <Icon name="triangle-alert" size={22} color={theme.colors.cut} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText style={{ color: theme.colors.cut }}>
                  {COPY.extra.recoveryStillUnreadable}
                </AppText>
              </View>
            </View>
          ) : null}
          <View style={{ gap: theme.space[2] }}>
            {model.actions.includes('try_again') ? (
              <Button
                label={COPY.unreachable.tryAgain}
                variant="primary"
                loading={r.busy === 'retry'}
                disabled={busy && r.busy !== 'retry'}
                onPress={r.retry}
                testID="recovery-try-again"
              />
            ) : null}
            {model.actions.includes('leave_and_start') ? (
              <Button
                label={COPY.recovery.leaveOldThenNew}
                variant="primary"
                disabled={busy}
                buttonRef={leaveRef}
                onPress={() => r.ask('leave')}
                testID="recovery-leave"
              />
            ) : null}
            {model.actions.includes('start_new_list') ? (
              <Button
                label={COPY.recovery.startNewList}
                variant={
                  model.actions.includes('try_again') || model.actions.includes('leave_and_start')
                    ? 'secondary'
                    : 'primary'
                }
                disabled={busy}
                buttonRef={startRef}
                onPress={() => r.ask('start')}
                testID="recovery-start"
              />
            ) : null}
          </View>
        </View>
      </ScrollView>
      <Questions r={r} />
    </SafeAreaView>
  );
}
