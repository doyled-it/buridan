// The frame both idea form routes draw: a header row (title and Close), an optional notice, a
// keyboard-avoiding scroll view and a pinned footer for Save. The route owns the state and the
// actions; this owns only the chrome.

import { useEffect, type ReactElement, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { nativeHeader, type HeaderOptions, type HeaderScreen } from '../../shell/header-items';
import { NativeHeader } from '../../shell/NativeHeader';
import { Button } from '../../ui/Button';
import { useKeyboardCover } from '../../ui/keyboard-padding';
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';

/**
 * A short status line in words plus an icon, read out politely when it appears and never taking focus
 * (Q5, Q8). Android reads the live region; iOS is told by hand, so neither reads it twice.
 */
export function FormNotice(p: { text: string; testID?: string }): ReactElement {
  const theme = useTheme();
  useEffect(() => {
    announce(p.text);
  }, [p.text]);
  return (
    <View
      testID={p.testID}
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space[2],
        paddingHorizontal: theme.space[4],
        paddingVertical: theme.space[2],
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name="triangle-alert" size={18} color={theme.colors.cut} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText
          variant="caption"
          style={{ color: theme.colors.cut, fontFamily: fontFamilies.bodySemi }}
        >
          {p.text}
        </AppText>
      </View>
    </View>
  );
}

export function FormScreen(p: {
  title: string;
  /** Which screen this is; on iOS it picks the native header (`nativeHeader`). */
  screen: HeaderScreen;
  onClose: () => void;
  /** iOS: what the header's Save does. The Android footer carries its own Save button. */
  onSave?: () => void;
  /** iOS: the header's Save (shown unless false) and whether it is disabled. */
  header?: Pick<HeaderOptions, 'canSave' | 'saveDisabled'>;
  /** The close button's words; with this set the button has no icon ("Done" on the labels sheet). */
  closeLabel?: string;
  children: ReactNode;
  /** Shown under the header, above the fields (the read-only notice). */
  notice?: ReactNode;
  /** Pinned under the fields: the save message and the Save button. */
  footer?: ReactNode;
}): ReactElement {
  const theme = useTheme();
  const cover = useKeyboardCover();
  // iOS: with the keyboard up the sheet's bottom is the window's bottom, so the keyboard's own height is
  // the whole padding and the home-indicator inset is dropped (the keyboard already covers that strip).
  // iOS draws the title, Close and Save (or Done) as the system's header items; Android draws its own row.
  const spec = nativeHeader(p.screen, Platform.OS, p.header);
  // The native header is translucent and the sheet draws under it, so the top inset (the bar's height, which
  // UIKit reports as a safe-area inset) keeps the first field and the notice from sitting behind the buttons.
  const iosEdges = [
    ...(spec !== null ? (['top'] as const) : []),
    ...(cover === null ? (['bottom'] as const) : []),
  ];
  const Body = Platform.OS === 'ios' ? View : KeyboardAvoidingView;
  const bodyProps =
    Platform.OS === 'ios'
      ? { style: { flex: 1, paddingBottom: cover ?? 0 } }
      : { style: { flex: 1 }, behavior: 'padding' as const };
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
      // The iOS form sheet has no status bar behind it; Android draws full screen.
      edges={Platform.OS === 'ios' ? iosEdges : ['top', 'bottom']}
    >
      {/* Android is edge-to-edge (targetSdk 36), so the window no longer resizes for the keyboard and the
          footer would stay under it: KeyboardAvoidingView pads there. On iOS that component measures
          against the wrong origin inside a sheet (see ui/keyboard-padding.ts), so the sheet pads itself. */}
      <Body testID="form-body" {...bodyProps}>
        <NativeHeader spec={spec} on={{ close: p.onClose, done: p.onClose, save: p.onSave }} />
        {spec !== null ? null : (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[3],
              paddingHorizontal: theme.space[4],
              paddingVertical: theme.space[3],
            }}
          >
            <View style={{ flex: 1 }}>
              <AppText variant="title" accessibilityRole="header">
                {p.title}
              </AppText>
            </View>
            <Button
              label={p.closeLabel ?? COPY.extra.closeForm}
              icon={p.closeLabel === undefined ? 'x' : undefined}
              variant="quiet"
              onPress={p.onClose}
              testID="form-close"
            />
          </View>
        )}
        {p.notice}
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: theme.space[4],
            paddingBottom: theme.space[7],
          }}
        >
          {p.children}
        </ScrollView>
        {p.footer !== undefined ? (
          <View
            style={{
              paddingHorizontal: theme.space[4],
              paddingTop: theme.space[2],
              paddingBottom: theme.space[3],
              gap: theme.space[2],
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
              backgroundColor: theme.colors.bg,
            }}
          >
            {p.footer}
          </View>
        ) : null}
      </Body>
    </SafeAreaView>
  );
}
