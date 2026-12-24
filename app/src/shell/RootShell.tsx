// The providers and the guarded Stack under the session gate (ideas-screens design 3, 14.7). The
// order is fixed: the ideas adapter needs the launch, the theme needs nothing, the fonts gate needs
// the theme for its background, and the toast host needs fonts and theme for its text.

import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { Stack, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import { COPY } from '../ideas/copy';
import { AppIdeasSessionProvider, needsOnboarding, useSnapshot } from '../ideas/session';
import type { BootState } from '../runtime/app-session';
import { useAppFonts } from '../theme/fonts';
import { ThemeProvider, useLargeText, useTheme } from '../theme/theme';
import { ToastHost } from '../ui/ToastHost';
import { navigationTheme, sceneStyle } from './nav-theme';
import { starterSheetDetents } from './sheet-options';
import { ThemedStatusBar } from './ThemedStatusBar';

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

// The add and edit form: a sheet on iOS that opens at 75 percent and drags up to full height, and a
// full-screen card on Android. Both draw their own header, so the native one stays off. Option names
// are the ones in expo-router's native stack types (`presentation`, `sheetAllowedDetents`, ...).
const formScreenOptions: ComponentProps<typeof Stack.Screen>['options'] =
  Platform.OS === 'ios'
    ? {
        presentation: 'formSheet',
        sheetAllowedDetents: [0.75, 1],
        sheetInitialDetentIndex: 0,
        sheetGrabberVisible: true,
        sheetExpandsWhenScrolledToEdge: true,
        headerShown: false,
      }
    : { presentation: 'card', headerShown: false };

// The labels sheet: the same sheet as the form on iOS (it opens over the Ideas tab or over the form),
// a full-screen card on Android. It draws its own header with Done.
// The native title is also set here, not only by the screen's own header, so it never falls back to the route
// name ("labels") while the sheet opens.
const labelsScreenOptions: ComponentProps<typeof Stack.Screen>['options'] =
  Platform.OS === 'ios' ? { ...formScreenOptions, title: COPY.labels.title } : formScreenOptions;

function Routes(): ReactElement {
  const guards = routeGuards(useSnapshot().boot);
  const { scheme } = useTheme();
  const large = useLargeText();
  const starterOptions: ComponentProps<typeof Stack.Screen>['options'] =
    Platform.OS === 'ios'
      ? { ...formScreenOptions, sheetAllowedDetents: starterSheetDetents(large) }
      : formScreenOptions;
  // Only routes that exist are declared; a screen for a missing file would warn. The navigation theme
  // and `contentStyle` paint every scene with the `bg` token (light and dark), so no transition shows
  // the navigator's own default (light grey) behind a screen.
  return (
    <NavigationThemeProvider value={navigationTheme(scheme)}>
      <Stack screenOptions={{ headerShown: false, contentStyle: sceneStyle(scheme) }}>
        <Stack.Protected guard={guards.onboarding}>
          <Stack.Screen name="onboarding" />
        </Stack.Protected>
        <Stack.Protected guard={guards.main}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="idea/new" options={formScreenOptions} />
          <Stack.Screen name="idea/[id]" options={formScreenOptions} />
          <Stack.Screen name="labels" options={labelsScreenOptions} />
          <Stack.Screen name="starter" options={starterOptions} />
        </Stack.Protected>
      </Stack>
    </NavigationThemeProvider>
  );
}

export function RootShell(): ReactElement {
  return (
    <AppIdeasSessionProvider>
      <ThemeProvider>
        <ThemedStatusBar />
        <FontsGate>
          <ToastHost>
            <Routes />
          </ToastHost>
        </FontsGate>
      </ThemeProvider>
    </AppIdeasSessionProvider>
  );
}
