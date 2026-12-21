// The frame both idea form routes draw: a header row (title and Close) over a keyboard-avoiding
// scroll view. The route owns the state; this owns only the chrome. Task 26 adds Save and the
// discard guard to the header.

import type { ReactElement, ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';

export function FormScreen(p: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  const theme = useTheme();
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
      // The iOS form sheet has no status bar behind it; Android draws full screen.
      edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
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
            label={COPY.extra.closeForm}
            icon="x"
            variant="quiet"
            onPress={p.onClose}
            testID="form-close"
          />
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: theme.space[4],
            paddingBottom: theme.space[7],
          }}
        >
          {p.children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
