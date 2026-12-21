// The providers and the guarded Stack under the session gate (ideas-screens design 3, 14.7). The
// order is fixed: the ideas adapter, the pairing seam and the Us adapter need the launch, the theme needs nothing,
// the fonts gate needs the theme for its background, and the toast host needs fonts and theme for
// its text.

import { useEffect, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { AppIdeasSessionProvider, needsOnboarding, useSnapshot } from '../ideas/session';
import { joinIntent } from '../pairing/join-intent';
import { AppPairingProvider } from '../pairing/pairing-port';
import { AppUsProvider } from '../pairing/us-session';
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
const labelsScreenOptions: ComponentProps<typeof Stack.Screen>['options'] = formScreenOptions;

// The pairing routes are full-screen modals on both platforms (they show or scan a code and draw their
// own header), and the camera and QR screens must never sit in a sheet that can be dragged half open.
const pairScreenOptions: ComponentProps<typeof Stack.Screen>['options'] = {
  presentation: 'fullScreenModal',
  headerShown: false,
};

function Routes(): ReactElement {
  const guards = routeGuards(useSnapshot().boot);
  const router = useRouter();
  // The onboarding "join" button saved the name and left a wish. Once the guard shows the main group,
  // take it (once, whatever the re-renders) and open the join route over the tabs.
  useEffect(() => {
    if (guards.main && joinIntent.take()) router.push('/pair/join');
  }, [guards.main, router]);
  // Only routes that exist are declared; a screen for a missing file would warn.
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={guards.onboarding}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={guards.main}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="idea/new" options={formScreenOptions} />
        <Stack.Screen name="idea/[id]" options={formScreenOptions} />
        <Stack.Screen name="labels" options={labelsScreenOptions} />
        <Stack.Screen name="starter" options={formScreenOptions} />
        <Stack.Screen name="pair/invite" options={pairScreenOptions} />
        <Stack.Screen name="pair/join" options={pairScreenOptions} />
        <Stack.Screen name="us" options={formScreenOptions} />
        <Stack.Screen name="ended" options={pairScreenOptions} />
        <Stack.Screen name="earlier" options={pairScreenOptions} />
      </Stack.Protected>
    </Stack>
  );
}

export function RootShell(): ReactElement {
  return (
    <AppIdeasSessionProvider>
      <AppPairingProvider>
        <AppUsProvider>
          <ThemeProvider>
            <FontsGate>
              <ToastHost>
                <Routes />
              </ToastHost>
            </FontsGate>
          </ThemeProvider>
        </AppUsProvider>
      </AppPairingProvider>
    </AppIdeasSessionProvider>
  );
}
