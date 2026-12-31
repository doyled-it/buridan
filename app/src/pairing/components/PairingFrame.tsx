// The frame the pairing routes draw: a header (title and Close), a scrolling body and a pinned
// footer for the primary action and Cancel. The route owns the state; this owns only the chrome.
// At 200 percent text the body scrolls and the footer stays pinned (design 10).

import type { ReactElement, ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../theme/AppText';
import { useLargeText, useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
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
  // The bottom edge of the body is the top edge of the pinned footer: a toast sits above the footer.
  const anchor = useToastAnchor();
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
        <Button
          label={COPY.extra.close}
          icon="x"
          variant="quiet"
          onPress={p.onClose}
          testID="pairing-close"
        />
      </View>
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
