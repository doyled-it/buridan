// The gate between the launch and the screens (app-runtime design 6.8, 6.10). It shows a neutral
// loading state until the session booted, and renders the screens only then, so no screen ever sees
// a half-booted session. Two boot states never reach a screen: `update_needed` and `db_unreadable`
// show plain text here (and `db_unreadable` offers a retry). Every other state is the screens' to
// show, from `session.boot` and `session.mode`.

import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import type { Launch, Launcher } from './launch';

export const UPDATE_NEEDED_TEXT = 'Update the app';
export const UPDATE_NEEDED_DETAIL =
  'A newer version of Buridan saved this list. Install the latest update to open it.';
export const DB_UNREADABLE_TEXT = 'Buridan cannot open its data';

const LaunchContext = createContext<Launch | null>(null);

/** The launch of this app run. Throws outside the gate, which would be a bug in the tree. */
export function useLaunch(): Launch {
  const launch = useContext(LaunchContext);
  if (launch === null) throw new Error('no session: the screen is outside the session gate');
  return launch;
}

/** The launch, or null outside the gate. For code that has a fallback and must not throw (a hook shared with tests). */
export function useLaunchOrNull(): Launch | null {
  return useContext(LaunchContext);
}

/** The context value for tests that render a screen without the gate. */
export const LaunchProvider = LaunchContext.Provider;

type View_ = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; launch: Launch };

export function SessionGate({
  launcher,
  children,
}: {
  launcher: Launcher;
  children: ReactNode;
}): ReactNode {
  const [view, setView] = useState<View_>({ kind: 'loading' });
  // Bumped by "Try again" so the effect starts a boot again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const started = attempt === 0 ? launcher.launch() : launcher.relaunch();
    started.then(
      (launch) => {
        if (live) setView({ kind: 'ready', launch });
      },
      () => {
        if (live) setView({ kind: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [launcher, attempt]);

  if (view.kind === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator accessibilityLabel="Opening Buridan" />
      </View>
    );
  }

  const state = view.kind === 'ready' ? view.launch.session.boot : 'db_unreadable';

  if (state === 'update_needed') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <Text accessibilityRole="header">{UPDATE_NEEDED_TEXT}</Text>
        <Text>{UPDATE_NEEDED_DETAIL}</Text>
      </View>
    );
  }

  if (state === 'db_unreadable' || view.kind !== 'ready') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <Text accessibilityRole="header">{DB_UNREADABLE_TEXT}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Try again"
          onPress={() => {
            setView({ kind: 'loading' });
            setAttempt((n) => n + 1);
          }}
        >
          <Text>Try again</Text>
        </Pressable>
      </View>
    );
  }

  return <LaunchContext.Provider value={view.launch}>{children}</LaunchContext.Provider>;
}
