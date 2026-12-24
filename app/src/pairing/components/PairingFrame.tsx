// The frame the pairing routes draw: a header (title and Close), a scrolling body and a pinned
// footer for the primary action and Cancel. The route owns the state; this owns only the chrome.
// At 200 percent text the body scrolls and the footer stays pinned (design 10).

import type { ReactElement, ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../theme/AppText';
import { useLargeText, useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';

export function PairingFrame(p: {
  /** The step's title (design 6); null draws none (the paired screen). At large text it shrinks to one line. */
  title: string | null;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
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
              variant="title"
              accessibilityRole="header"
              numberOfLines={large ? 1 : undefined}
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
