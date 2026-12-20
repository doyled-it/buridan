// The providers and the guarded Stack under the session gate (ideas-screens design 3, 14.7). The
// order is fixed: the ideas adapter needs the launch, the theme needs nothing, the fonts gate needs
// the theme for its background, and the toast host needs fonts and theme for its text.

import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import { AppIdeasSessionProvider, needsOnboarding, useSnapshot } from '../ideas/session';
import type { BootState } from '../runtime/app-session';
import { useAppFonts } from '../theme/fonts';
import { ThemeProvider, useTheme } from '../theme/theme';
import { ToastHost } from '../ui/ToastHost';

/** Which Stack groups are reachable. Pure, so a test reads the values without a navigator. */
export function routeGuards(boot: BootState): { onboarding: boolean; main: boolean } {
  const onboarding = needsOnboarding(boot);
  return { onboarding, main: !onboarding };
}

/**
 * Shows only the theme background until the bundled fonts are ready, so no text is ever drawn in a
 * system font and swapped (no layout shift). A font load error counts as ready (see `useAppFonts`).
 */
function FontsGate({ children }: { children: ReactNode }): ReactElement {
  const ready = useAppFonts();
  const theme = useTheme();
  if (!ready) {
    return <View testID="fonts-gate" style={{ flex: 1, backgroundColor: theme.colors.bg }} />;
  }
  return <>{children}</>;
}

function Routes(): ReactElement {
  const guards = routeGuards(useSnapshot().boot);
  // Only routes that exist are declared; a screen for a missing file would warn. Each later task
  // adds its own `Stack.Screen` inside the main group: `idea/new`, `idea/[id]` (Tasks 25, 26),
  // `labels` (Task 27) and `starter` (Task 28).
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={guards.onboarding}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={guards.main}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
    </Stack>
  );
}

export function RootShell(): ReactElement {
  return (
    <AppIdeasSessionProvider>
      <ThemeProvider>
        <FontsGate>
          <ToastHost>
            <Routes />
          </ToastHost>
        </FontsGate>
      </ThemeProvider>
    </AppIdeasSessionProvider>
  );
}
