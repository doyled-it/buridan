// The frame the pairing routes draw: a header (Close and the title; native on iOS), a scrolling body and a pinned
// footer for the primary action and Cancel. The route owns the state; this owns only the chrome.
// At 200 percent text the body scrolls and the footer stays pinned (design 10).

import type { ReactElement, ReactNode } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../icons/Icon';
import { NativeHeader } from '../../shell/NativeHeader';
import { nativeHeader } from '../../shell/header-items';
import { AppText } from '../../theme/AppText';
import { useLargeText, useTheme } from '../../theme/theme';
import { useToastAnchor } from '../../ui/toast-anchor';
import { COPY } from '../copy';

export function PairingFrame(p: {
  /** The step's title (design 6); null draws none (the paired screen). At large text it is drawn small, in full, so the body keeps the room. */
  title: string | null;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  // iOS draws the system header (a glass X at the left, the title centred), Android the in-page row.
  const header = nativeHeader('pairing', Platform.OS, { title: p.title ?? '' });
  // The bottom edge of the body is the top edge of the pinned footer: a toast sits above the footer.
  const anchor = useToastAnchor();
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
      // The native header is translucent and the screen draws under it, so the top inset (the bar's height, which
      // UIKit reports as a safe-area inset) keeps the body below the buttons, as FormScreen does.
      edges={['top', 'bottom']}
    >
      <NativeHeader spec={header} on={{ close: p.onClose }} />
      {header !== null ? null : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space[3],
            paddingHorizontal: theme.space[4],
            paddingVertical: theme.space[2],
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={COPY.extra.close}
            onPress={p.onClose}
            testID="pairing-close"
            style={({ pressed }) => ({
              width: theme.hit,
              height: theme.hit,
              alignItems: 'center',
              justifyContent: 'center',
              marginLeft: -theme.space[2],
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon name="x" size={24} color={theme.colors.ink} />
          </Pressable>
          <View style={{ flex: 1 }}>
            {p.title === null ? null : (
              <AppText
                variant={large ? 'small' : 'title'}
                accessibilityRole="header"
                testID="pairing-title"
              >
                {p.title}
              </AppText>
            )}
          </View>
        </View>
      )}
      <View
        testID="pairing-body-area"
        ref={anchor.ref}
        onLayout={anchor.onLayout}
        style={{ flex: 1 }}
      >
        <ScrollView
          testID="pairing-body"
          contentContainerStyle={{
            flexGrow: 1,
            alignItems: 'center',
            gap: theme.space[4],
            paddingHorizontal: theme.space[4],
            paddingBottom: theme.space[5],
          }}
        >
          {p.children}
        </ScrollView>
      </View>
      {p.footer !== undefined ? (
        <View
          style={{
            paddingHorizontal: theme.space[4],
            paddingTop: theme.space[2],
            paddingBottom: theme.space[3],
            gap: theme.space[2],
            backgroundColor: theme.colors.bg,
          }}
        >
          {p.footer}
        </View>
      ) : null}
    </SafeAreaView>
  );
}
