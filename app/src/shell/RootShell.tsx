// The providers and the guarded Stack under the session gate (ideas-screens design 3, 14.7). The
// order is fixed: the ideas adapter, the pairing seam and the Us adapter need the launch, the theme needs nothing,
// the fonts gate needs the theme for its background, and the toast host needs fonts and theme for
// its text.

import { useEffect, useRef, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { Stack, ThemeProvider as NavigationThemeProvider, useRouter } from 'expo-router';
import { COPY } from '../ideas/copy';
import { AppIdeasSessionProvider, needsOnboarding, useSnapshot } from '../ideas/session';
import { joinIntent } from '../pairing/join-intent';
import { AppPairingProvider } from '../pairing/pairing-port';
import { recoveryBoot } from '../pairing/recovery-model';
import { AppUsProvider, useUsSnapshot } from '../pairing/us-session';
import type { BootState } from '../runtime/app-session';
import { useAppFonts } from '../theme/fonts';
import { ThemeProvider, useLargeText, useTheme } from '../theme/theme';
import { ToastHost } from '../ui/ToastHost';
import { navigationTheme, sceneStyle } from './nav-theme';
import { starterSheetDetents } from './sheet-options';
import { ThemedStatusBar } from './ThemedStatusBar';

/**
 * Which Stack groups are reachable. Pure, so a test reads the values without a navigator.
 *
 * `recovery` is the recovery route (pairing-screens Task 31): reachable only in the boots that lost or
 * cannot read their keys (`recoveryBoot`). For `keys_present_db_empty` it needs `oldListRecorded` (a reinstall;
 * without it the boot is an interrupted first setup, which is onboarding's), and then it is the only screen:
 * the onboarding group steps aside and there is no main group (the database is empty). For the other three
 * boots the main group stays reachable, because it holds the read-only copy of the person's ideas.
 */
export function routeGuards(
  boot: BootState,
  oldListRecorded = false,
): { onboarding: boolean; main: boolean; recovery: boolean } {
  const recovery = recoveryBoot(boot, oldListRecorded);
  const onboarding = needsOnboarding(boot) && !recovery;
  return { onboarding, main: !needsOnboarding(boot), recovery };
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

// The pairing routes are full-screen modals on both platforms (they show or scan a code and draw their
// own header), and the camera and QR screens must never sit in a sheet that can be dragged half open.
const pairScreenOptions: ComponentProps<typeof Stack.Screen>['options'] = {
  presentation: 'fullScreenModal',
  headerShown: false,
};

function Routes(): ReactElement {
  const guards = routeGuards(useSnapshot().boot, useUsSnapshot().oldListRecorded);
  const { scheme } = useTheme();
  const large = useLargeText();
  const starterOptions: ComponentProps<typeof Stack.Screen>['options'] =
    Platform.OS === 'ios'
      ? { ...formScreenOptions, sheetAllowedDetents: starterSheetDetents(large) }
      : formScreenOptions;
  const router = useRouter();
  // A phone that boots into recovery with a read-only list behind it opens on the list; take the person to
  // the recovery screen once per recovery state (it has Close back to the list). With no list behind it
  // (the reinstall boot) the recovery route is the only one there is.
  const openedRecovery = useRef(false);
  const toRecovery = guards.recovery && guards.main;
  useEffect(() => {
    if (!guards.recovery) openedRecovery.current = false;
    else if (toRecovery && !openedRecovery.current) {
      openedRecovery.current = true;
      router.push('/recovery');
    }
  }, [guards.recovery, toRecovery, router]);
  // The onboarding "join" button saved the name and left a wish. Once the guard shows the main group,
  // take it (once, whatever the re-renders) and open the join route over the tabs.
  useEffect(() => {
    if (guards.main && joinIntent.take()) router.push('/pair/join');
  }, [guards.main, router]);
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
          <Stack.Screen name="pair/invite" options={pairScreenOptions} />
          <Stack.Screen name="pair/join" options={pairScreenOptions} />
          <Stack.Screen name="us" options={formScreenOptions} />
          <Stack.Screen name="ended" options={pairScreenOptions} />
          <Stack.Screen name="earlier" options={pairScreenOptions} />
        </Stack.Protected>
        <Stack.Protected guard={guards.recovery}>
          <Stack.Screen name="recovery" />
        </Stack.Protected>
      </Stack>
    </NavigationThemeProvider>
  );
}

export function RootShell(): ReactElement {
  return (
    <AppIdeasSessionProvider>
      <AppPairingProvider>
        <AppUsProvider>
          <ThemeProvider>
            <ThemedStatusBar />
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
