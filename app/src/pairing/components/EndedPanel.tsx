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
//
// "Start a new list" asks the same way (Q4): the question names the outcome and the count ("Start a new list
// with 41 ideas"), runs once, shows progress and keeps the copy and the question with a failure and "Try
// again". It is not destructive in colour (the ideas stay) but it does remove the read-only copy and drops
// its labels and reactions, so the body says so. On success the session is solo and the screen leaves.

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

type DialogProps = {
  /** Prefix of the test ids: `delete` or `start`. */
  id: 'delete' | 'start';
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
function ConfirmDialog(p: DialogProps): ReactElement {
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

function DeleteDialog(p: { ended: Ended }): ReactElement {
  const { ended } = p;
  const confirmLabel =
    ended.failure === 'delete'
      ? COPY.unreachable.tryAgain
      : ended.model === null
        ? COPY.extra.deleteCopyConfirmNoCount
        : COPY.extra.deleteCopyConfirm(ended.model.count);
  return (
    <ConfirmDialog
      id="delete"
      title={COPY.extra.deleteCopyTitle}
      body={COPY.extra.deleteCopyBody}
      confirmLabel={confirmLabel}
      confirmVariant="destructive"
      busy={ended.deleting}
      progressText={COPY.extra.deleting}
      failureText={ended.failure === 'delete' ? COPY.extra.deleteCopyFailed : null}
      onConfirm={ended.confirmDelete}
      onCancel={ended.cancelDelete}
    />
  );
}

function StartDialog(p: { ended: Ended }): ReactElement {
  const { ended } = p;
  const confirmLabel =
    ended.failure === 'start'
      ? COPY.unreachable.tryAgain
      : COPY.extra.startNewListConfirm(ended.model?.count ?? 0);
  return (
    <ConfirmDialog
      id="start"
      title={COPY.extra.startNewListTitle}
      body={COPY.extra.startNewListBody}
      confirmLabel={confirmLabel}
      confirmVariant="primary"
      busy={ended.starting}
      progressText={COPY.extra.startingNewList}
      failureText={ended.failure === 'start' ? COPY.extra.startNewListFailed : null}
      onConfirm={ended.confirmStart}
      onCancel={ended.cancelStart}
    />
  );
}

export function EndedPanel(p: { ended: Ended; onClose: () => void }): ReactElement {
  const theme = useTheme();
  const { ended } = p;
  const titleRef = useRef<HostInstance>(null);
  const deleteRef = useRef<HostInstance>(null);
  const startRef = useRef<HostInstance>(null);
  const wasAsking = useRef(false);
  const wasAskingStart = useRef(false);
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
  // ... and back to "Start a new list" when its question closes (a failure or Cancel; a success leaves).
  useEffect(() => {
    if (ended.askingStart === wasAskingStart.current) return;
    wasAskingStart.current = ended.askingStart;
    if (ended.askingStart) return;
    const node = findNodeHandle(startRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [ended.askingStart]);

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
          <View style={{ gap: theme.space[2] }}>
            {ended.model === null ? null : (
              <Button
                label={COPY.ended.startNewList}
                variant="primary"
                disabled={busy}
                buttonRef={startRef}
                onPress={ended.requestStart}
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
      {ended.askingStart ? <StartDialog ended={ended} /> : null}
    </SafeAreaView>
  );
}
