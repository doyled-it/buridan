// The space banner (pairing-screens plan, Task 25; design 7.2 and 6.5). It sits at the top of the Ideas
// list and says one of: the space cannot be reached, the partner is not receiving changes, the relay
// claims the space ended but could not prove it (both of these leave the list editable), or the shared
// list has ended (a read-only copy). A quiet copy renders nothing, not even an empty box.
//
// The words are one polite live region, announced once when they change and never moving focus (Q8).
// Buttons keep the 44 point target from `Button`. "Start a new list" on the unreachable banner asks first
// and names the outcome; a failure shows its reason next to the cause and changes nothing else.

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
import { fontFamilies } from '../../theme/fonts';
import { useLargeText, useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';
import type { SpaceBannerAction } from '../space-banner-model';
import { useSpaceBanner } from '../use-space-banner';
import type { NewSpaceFailure } from '../use-space-banner';

const ACTION: Record<
  SpaceBannerAction,
  { label: () => string; variant: 'primary' | 'secondary' | 'quiet' }
> = {
  retry: { label: () => COPY.unreachable.tryAgain, variant: 'secondary' },
  start_new_space: { label: () => COPY.extra.startNewSpace, variant: 'secondary' },
  start_new_list: { label: () => COPY.ended.startNewList, variant: 'primary' },
  delete_copy: { label: () => COPY.ended.deleteCopy, variant: 'secondary' },
};

const FAILURE_TEXT: Record<NewSpaceFailure, () => string> = {
  network: () => COPY.extra.leaveFailed,
  refused: () => COPY.extra.startNewSpaceRefused,
  unavailable: () => COPY.extra.leaveFailed,
};

/** Speaks `text` on iOS when it changes (Android reads the live region itself), never moving focus. */
function useAnnounceOnChange(text: string | null): void {
  useEffect(() => {
    if (text !== null) announce(text);
  }, [text]);
}

function NewSpaceDialog(p: {
  starting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactElement {
  const theme = useTheme();
  const win = useWindowDimensions();
  const titleRef = useRef<HostInstance>(null);

  // Focus moves into the dialog when it opens (Q6); the banner gives it back on close.
  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);

  return (
    <Modal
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
          testID="new-space-dialog"
          role="alertdialog"
          accessibilityViewIsModal
          accessibilityLabel={COPY.extra.startNewSpaceTitle}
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
          <View ref={titleRef} accessible accessibilityRole="header">
            <AppText variant="title">{COPY.extra.startNewSpaceTitle}</AppText>
          </View>
          <ScrollView>
            <AppText>{COPY.extra.startNewSpaceBody}</AppText>
          </ScrollView>
          <Button
            label={COPY.extra.startNewSpaceConfirm}
            variant="primary"
            loading={p.starting}
            onPress={p.onConfirm}
            testID="new-space-confirm"
          />
          <Button
            label={COPY.leave.cancel}
            variant="secondary"
            disabled={p.starting}
            onPress={p.onCancel}
            testID="new-space-cancel"
          />
        </View>
      </View>
    </Modal>
  );
}

/**
 * `readOnly` is for a screen that is read-only although the session reports no banner (a boot that is
 * not normal): it then shows the plain read-only line. `plainLine` is for a form or starter notice slot:
 * always the plain line, never the ended banner's buttons.
 */
export function SpaceBanner(p: { readOnly?: boolean; plainLine?: boolean }): ReactElement | null {
  const theme = useTheme();
  const large = useLargeText();
  const banner = useSpaceBanner({ readOnly: p.readOnly === true, plainLine: p.plainLine === true });
  const { view } = banner;
  const startRef = useRef<HostInstance>(null);
  const wasConfirming = useRef(false);

  useAnnounceOnChange(view?.text ?? null);
  const failureText = banner.failure === null ? null : FAILURE_TEXT[banner.failure]();
  useAnnounceOnChange(failureText);

  // Focus returns to the button that opened the dialog when it closes (Q6). Guaranteed only on the cancel
  // path: on success the banner leaves cannot_reach, so the button is gone.
  useEffect(() => {
    if (banner.confirming === wasConfirming.current) return;
    wasConfirming.current = banner.confirming;
    if (banner.confirming) return;
    const node = findNodeHandle(startRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [banner.confirming]);

  if (view === null) return null;

  return (
    <View
      testID="space-banner"
      style={{
        marginHorizontal: theme.space[4],
        marginVertical: theme.space[2],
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
          <Icon name={view.icon} size={22} color={theme.colors.ink} />
        </View>
        <View
          testID={view.kind === 'read_only' ? 'read-only-notice' : 'space-banner-text'}
          accessibilityLiveRegion="polite"
          style={{ flex: 1 }}
        >
          {view.headline === null ? (
            <AppText style={{ fontFamily: fontFamilies.bodySemi }}>{view.text}</AppText>
          ) : (
            <>
              <AppText style={{ fontFamily: fontFamilies.bodySemi }}>{view.headline}</AppText>
              <AppText tone="ink2">{view.detail}</AppText>
            </>
          )}
        </View>
      </View>
      {failureText === null ? null : (
        <View
          testID="space-banner-failure"
          accessibilityLiveRegion="polite"
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}
        >
          <View style={{ paddingTop: 2 }}>
            <Icon name="triangle-alert" size={22} color={theme.colors.cut} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText>{failureText}</AppText>
          </View>
        </View>
      )}
      {view.actions.length === 0 ? null : (
        <View
          testID="space-banner-actions"
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
        >
          {view.actions.map((action) => (
            // Side by side at normal text; each takes a full row at large text (design 10).
            <View key={action} style={{ flexGrow: 1, flexBasis: large ? '100%' : '45%' }}>
              <Button
                testID={`space-banner-${action}`}
                label={ACTION[action].label()}
                variant={ACTION[action].variant}
                loading={action === 'retry' && banner.retrying}
                buttonRef={action === 'start_new_space' ? startRef : undefined}
                onPress={() => banner.act(action)}
              />
            </View>
          ))}
        </View>
      )}
      {banner.confirming ? (
        <NewSpaceDialog
          starting={banner.starting}
          onConfirm={banner.confirm}
          onCancel={banner.dismiss}
        />
      ) : null}
    </View>
  );
}
