// The ended-space screen's body (pairing-screens plan, Task 28; design 6.5 and 8, mockup p-readonly). A
// header with Close, then the status card: a lock, the one sentence for the copy ("You left this list on
// ..." or "<Name> ended the shared list on ..."), "Start a new list" and "Delete this copy". The sentence is
// a polite live region; focus moves to the heading when the screen opens (Q6).
//
// "Delete this copy" deletes the person's only copy of their ideas, so it opens a dialog that names the
// outcome and the count ("Delete this copy and its 41 ideas"). While the wipe runs both buttons are
// disabled and a polite line says so; a failure stays in the dialog next to the cause, with its own words
// and "Try again", and the copy is untouched. Cancel and Android back close it, and do nothing mid-wipe.
// Focus goes back to "Delete this copy" when the question closes.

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
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../icons/Icon';
import { COPY as IDEAS_COPY } from '../../ideas/copy';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';
import type { Ended } from '../use-ended';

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

function DeleteDialog(p: { ended: Ended }): ReactElement {
  const theme = useTheme();
  const win = useWindowDimensions();
  const titleRef = useRef<HostInstance>(null);
  const { ended } = p;
  const failureText = ended.failure === 'delete' ? COPY.extra.deleteCopyFailed : null;

  // Focus moves into the dialog when it opens (Q6); the panel gives it back on close.
  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);
  useEffect(() => {
    if (ended.deleting) announce(COPY.extra.deleting);
  }, [ended.deleting]);
  useAnnounce(failureText);

  const confirmLabel =
    ended.failure === 'delete'
      ? COPY.unreachable.tryAgain
      : ended.model === null
        ? COPY.extra.deleteCopyConfirmNoCount
        : COPY.extra.deleteCopyConfirm(ended.model.count);

  return (
    <Modal
      transparent
      animationType="none"
      statusBarTranslucent
      visible
      onRequestClose={ended.cancelDelete}
    >
      <View
        style={[
          StyleSheet.absoluteFill,
          { justifyContent: 'center', padding: theme.space[4], backgroundColor: 'rgba(0,0,0,0.5)' },
        ]}
      >
        <View
          testID="delete-dialog"
          role="alertdialog"
          accessibilityViewIsModal
          accessibilityLabel={COPY.extra.deleteCopyTitle}
          onAccessibilityEscape={ended.cancelDelete}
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
          <View ref={titleRef} testID="delete-dialog-title" accessible accessibilityRole="header">
            <AppText variant="title">{COPY.extra.deleteCopyTitle}</AppText>
          </View>
          <ScrollView>
            <AppText>{COPY.extra.deleteCopyBody}</AppText>
          </ScrollView>
          {ended.deleting ? (
            <View
              testID="delete-progress"
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
            >
              <Icon name="refresh-cw" size={20} color={theme.colors.ink2} />
              <View style={{ flex: 1 }}>
                <AppText tone="ink2">{COPY.extra.deleting}</AppText>
              </View>
            </View>
          ) : null}
          {failureText === null ? null : <Failure testID="delete-failure" text={failureText} />}
          <Button
            label={confirmLabel}
            variant="destructive"
            loading={ended.deleting}
            onPress={ended.confirmDelete}
            testID="delete-confirm"
          />
          <Button
            label={COPY.leave.cancel}
            variant="secondary"
            disabled={ended.deleting}
            onPress={ended.cancelDelete}
            testID="delete-cancel"
          />
        </View>
      </View>
    </Modal>
  );
}

export function EndedPanel(p: { ended: Ended; onClose: () => void }): ReactElement {
  const theme = useTheme();
  const { ended } = p;
  const titleRef = useRef<HostInstance>(null);
  const deleteRef = useRef<HostInstance>(null);
  const wasAsking = useRef(false);
  const startFailure = ended.failure === 'start' ? COPY.extra.startNewListFailed : null;
  const text = ended.model?.text ?? IDEAS_COPY.extra.readOnly;

  // Focus moves to the heading when the screen opens (Q6).
  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);
  // ... and back to "Delete this copy" when its question closes.
  useEffect(() => {
    if (ended.asking === wasAsking.current) return;
    wasAsking.current = ended.asking;
    if (ended.asking) return;
    const node = findNodeHandle(deleteRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [ended.asking]);
  useEffect(() => {
    if (ended.starting) announce(COPY.extra.startingNewList);
  }, [ended.starting]);
  useAnnounce(startFailure);

  const busy = ended.starting || ended.deleting;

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
          testID="ended-title"
          accessible
          accessibilityRole="header"
          style={{ flex: 1 }}
        >
          <AppText variant="title">{COPY.extra.endedTitle}</AppText>
        </View>
        <Button
          label={COPY.extra.close}
          icon="x"
          variant="quiet"
          onPress={p.onClose}
          testID="ended-close"
        />
      </View>
      <ScrollView
        testID="ended-body"
        contentContainerStyle={{
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[5],
        }}
      >
        <View
          testID="ended-status"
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
              <Icon name="lock" size={22} color={theme.colors.ink} />
            </View>
            <View testID="ended-text" accessibilityLiveRegion="polite" style={{ flex: 1 }}>
              <AppText style={{ fontFamily: fontFamilies.bodySemi }}>{text}</AppText>
            </View>
          </View>
          {ended.starting ? (
            <View
              testID="ended-progress"
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
            >
              <Icon name="refresh-cw" size={20} color={theme.colors.ink2} />
              <View style={{ flex: 1 }}>
                <AppText tone="ink2">{COPY.extra.startingNewList}</AppText>
              </View>
            </View>
          ) : null}
          {startFailure === null ? null : <Failure testID="ended-failure" text={startFailure} />}
          <View style={{ gap: theme.space[2] }}>
            {ended.model === null ? null : (
              <Button
                label={COPY.ended.startNewList}
                variant="primary"
                loading={ended.starting}
                disabled={ended.deleting}
                onPress={ended.startNewList}
                testID="ended-start"
              />
            )}
            <Button
              label={COPY.ended.deleteCopy}
              variant="secondary"
              disabled={busy}
              buttonRef={deleteRef}
              onPress={ended.requestDelete}
              testID="ended-delete"
            />
          </View>
        </View>
      </ScrollView>
      {ended.asking ? <DeleteDialog ended={ended} /> : null}
    </SafeAreaView>
  );
}
