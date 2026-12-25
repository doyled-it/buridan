// The app shell: the root providers and guarded Stack, the native tab layout, and the Tonight and
// History placeholders. `expo-router`, `expo-router/native-tabs` and the font loader are replaced by
// small fakes that put the props under test into the rendered tree (a `Stack.Protected` guard and a
// native tab trigger are native or navigator-internal and expose nothing to the test renderer).

import { act, render, screen, within } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { Platform } from 'react-native';
import type { BootState } from '../../src/runtime/app-session';
import { LaunchProvider } from '../../src/runtime/session-context';
import type { Launch } from '../../src/runtime/launch';
import { RootShell, routeGuards } from '../../src/shell/RootShell';
import Tonight from '../../src/app/(tabs)/tonight';
import History from '../../src/app/(tabs)/history';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';
import { TabsLayout } from '../../src/shell/TabsLayout';
import { COPY } from '../../src/ideas/copy';
import { createFakePairing } from '../support/fake-pairing';
import { createFakeSession } from '../support/fake-session';

let mockFontsReady = true;
const mockPush = jest.fn();
jest.mock('../../src/theme/fonts', () => ({
  fontFamilies: {
    display: 'D',
    body: 'B',
    bodyMedium: 'BM',
    bodySemi: 'BS',
    bodyBold: 'BB',
  },
  useAppFonts: () => mockFontsReady,
}));

jest.mock('react-native/Libraries/Components/StatusBar/StatusBar', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ barStyle }: { barStyle?: string }) =>
      R.createElement(V, { testID: 'status-bar', accessibilityHint: barStyle ?? '' }),
  };
});

jest.mock('expo-router', () => {
  const { Text: T, View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const Stack = ({
    children,
    screenOptions,
  }: {
    children?: ReactNode;
    screenOptions?: { contentStyle?: { backgroundColor?: string } };
  }) =>
    R.createElement(
      V,
      { testID: 'stack', accessibilityHint: screenOptions?.contentStyle?.backgroundColor ?? '' },
      children,
    );
  Stack.Protected = ({ guard, children }: { guard: boolean; children?: ReactNode }) =>
    R.createElement(V, { testID: `protected-${String(guard)}` }, children);
  Stack.Screen = ({ name }: { name: string }) => R.createElement(T, null, `screen:${name}`);
  const Link = ({ href, children }: { href: string; children?: ReactNode }) =>
    R.createElement(T, { accessibilityRole: 'link', accessibilityHint: href }, children);
  // The navigation theme provider shows the background colour it was given.
  const ThemeProvider = ({
    value,
    children,
  }: {
    value: { colors: { background: string } };
    children?: ReactNode;
  }) =>
    R.createElement(
      V,
      { testID: 'nav-theme', accessibilityHint: value.colors.background },
      children,
    );
  const DefaultTheme = { fonts: {} };
  return {
    Stack,
    Link,
    ThemeProvider,
    DefaultTheme,
    useRouter: () => ({ push: mockPush }),
    useFocusEffect: () => undefined,
  };
});

jest.mock('expo-router/native-tabs', () => {
  const { Text: T, View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const Trigger = ({
    name,
    role,
    children,
  }: {
    name: string;
    role?: string;
    children?: ReactNode;
  }) => R.createElement(V, { testID: `trigger-${name}`, accessibilityHint: role ?? '' }, children);
  Trigger.Label = ({ children }: { children?: string }) => R.createElement(T, null, children);
  Trigger.Icon = () => null;
  const NativeTabs = ({ children }: { children?: ReactNode }) =>
    R.createElement(V, { testID: 'native-tabs' }, children);
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

jest.mock('react-native-svg', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const make = (name: string) => (p: { children?: ReactNode }) =>
    R.createElement(V, { testID: `svg-${name}` }, p.children);
  const Svg = make('root');
  return {
    __esModule: true,
    default: Svg,
    ClipPath: make('clip'),
    Defs: make('defs'),
    Ellipse: make('ellipse'),
    G: make('g'),
    Path: make('path'),
    Circle: make('circle'),
    Polyline: make('polyline'),
    Rect: make('rect'),
  };
});

function launchFor(boot: BootState, oldListRecorded = false): Launch {
  const session = createFakeSession({ boot, oldListRecorded });
  return {
    session,
    pairing: createFakePairing(),
    platform: {},
    openNamedDb: async () => ({}),
  } as unknown as Launch;
}

function shell(boot: BootState, oldListRecorded = false): ReactElement {
  return (
    <LaunchProvider value={launchFor(boot, oldListRecorded)}>
      <RootShell />
    </LaunchProvider>
  );
}

describe('the root layout', () => {
  it('the root layout imports ../runtime first', () => {
    const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');
    const path = jest.requireActual<{ join(...p: string[]): string }>('path');
    const text = fs.readFileSync(path.join(__dirname, '../../src/app/_layout.tsx'), 'utf8');
    const first = /^import\s[^;]*?from\s+'([^']+)'/m.exec(text);
    expect(first?.[1]).toBe('../runtime');
  });

  it('on Android the root shell themes the status bar icons (dark on the light theme)', async () => {
    mockFontsReady = true;
    const saved = Platform.OS;
    Platform.OS = 'android';
    try {
      await render(shell('normal'));
      // The test runtime reports a light colour scheme.
      expect(screen.getByTestId('status-bar').props.accessibilityHint).toBe('dark-content');
    } finally {
      Platform.OS = saved;
    }
  });

  it('the navigators get the token theme, so no scene is light grey in dark mode', async () => {
    mockFontsReady = true;
    await render(shell('normal'));
    // The test runtime reports a light colour scheme.
    expect(screen.getByTestId('nav-theme').props.accessibilityHint).toBe(colors.light.bg);
    expect(screen.getByTestId('stack').props.accessibilityHint).toBe(colors.light.bg);
    expect(within(screen.getByTestId('nav-theme')).getByTestId('stack')).toBeTruthy();
  });

  it('routeGuards opens onboarding only while the phone has no name yet', () => {
    expect(routeGuards('first_launch')).toEqual({ onboarding: true, main: false, recovery: false });
    expect(routeGuards('keys_present_db_empty')).toEqual({
      onboarding: true,
      main: false,
      recovery: false,
    });
    expect(routeGuards('normal')).toEqual({ onboarding: false, main: true, recovery: false });
  });

  // Every group with this guard value, in order (the recovery route has a group of its own).
  const screens = (testID: string): string[] =>
    screen
      .getAllByTestId(testID)
      .flatMap((group) => within(group).queryAllByText(/^screen:/))
      .map((n) => n.props.children as string);

  it('with boot first_launch the onboarding route is the only reachable group', async () => {
    mockFontsReady = true;
    await render(shell('first_launch'));
    expect(screen.getAllByTestId(/^protected-/)).toHaveLength(3);
    expect(screens('protected-true')).toEqual(['screen:onboarding']);
    expect(screens('protected-false')).toEqual([
      'screen:(tabs)',
      'screen:idea/new',
      'screen:idea/[id]',
      'screen:labels',
      'screen:starter',
      'screen:pair/invite',
      'screen:pair/join',
      'screen:us',
      'screen:ended',
      'screen:earlier',
      'screen:recovery',
    ]);
  });

  it('with boot normal the tabs are reachable and onboarding is not', async () => {
    mockFontsReady = true;
    await render(shell('normal'));
    expect(screens('protected-true')).toEqual([
      'screen:(tabs)',
      'screen:idea/new',
      'screen:idea/[id]',
      'screen:labels',
      'screen:starter',
      'screen:pair/invite',
      'screen:pair/join',
      'screen:us',
      'screen:ended',
      'screen:earlier',
    ]);
    expect(screens('protected-false')).toEqual(['screen:onboarding', 'screen:recovery']);
  });

  it('with a lost boot the read-only list and the recovery route are both reachable', async () => {
    mockFontsReady = true;
    await render(shell('lost_keys'));
    expect(screens('protected-true')).toContain('screen:(tabs)');
    expect(screens('protected-true')).toContain('screen:recovery');
    expect(screens('protected-false')).toEqual(['screen:onboarding']);
  });

  it('a lost boot opens the recovery screen once; the normal and reinstall boots push nothing', async () => {
    mockFontsReady = true;
    mockPush.mockClear();
    const view = await render(shell('lost_keys'));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/recovery');
    await view.rerender(shell('lost_keys'));
    expect(mockPush).toHaveBeenCalledTimes(1);
    await act(async () => {
      view.unmount();
    });
    mockPush.mockClear();
    await render(shell('normal'));
    expect(mockPush).not.toHaveBeenCalled();
    await act(async () => {
      screen.unmount();
    });
    // No list behind the reinstall boot: recovery is already the only route.
    await render(shell('keys_present_db_empty', true));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('with keys present, an empty database and a recorded old list recovery is the only route', async () => {
    mockFontsReady = true;
    await render(shell('keys_present_db_empty', true));
    expect(screens('protected-true')).toEqual(['screen:recovery']);
    expect(screens('protected-false')).toContain('screen:onboarding');
    expect(screens('protected-false')).toContain('screen:(tabs)');
  });

  it('fonts not loaded renders the background only and no text', async () => {
    mockFontsReady = false;
    await render(shell('normal'));
    expect(screen.getByTestId('fonts-gate')).toBeTruthy();
    expect(screen.queryByTestId('stack')).toBeNull();
    expect(screen.queryAllByText(/./)).toHaveLength(0);
    expect(screen.getByTestId('fonts-gate').props.style).toEqual(
      expect.objectContaining({ flex: 1, backgroundColor: expect.stringMatching(/^#/) }),
    );
    mockFontsReady = true;
  });
});

describe('the tabs layout', () => {
  async function tabs(os: 'ios' | 'android', version: string = '26.1') {
    const saved = Platform.OS;
    const savedVersion = Platform.Version;
    Platform.OS = os;
    Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
    try {
      await render(
        <ThemeProvider scheme="light">
          <TabsLayout />
        </ThemeProvider>,
      );
    } finally {
      Platform.OS = saved;
      Object.defineProperty(Platform, 'Version', { value: savedVersion, configurable: true });
    }
  }

  it('the tab labels are Tonight, Ideas, History', async () => {
    await tabs('ios');
    const names = screen.getAllByTestId(/^trigger-/).map((n) => n.props.testID as string);
    // The bar order is Tonight, Ideas, History. The Ideas group's index file is the tabs index route ("/"), so it
    // is the tab selected on launch; Tonight keeps the first place in the bar.
    expect(names.slice(0, 3)).toEqual(['trigger-tonight', 'trigger-(ideas)', 'trigger-history']);
    expect(within(screen.getByTestId('trigger-tonight')).getByText('Tonight')).toBeTruthy();
    expect(within(screen.getByTestId('trigger-(ideas)')).getByText('Ideas')).toBeTruthy();
    expect(within(screen.getByTestId('trigger-history')).getByText('History')).toBeTruthy();
    expect(screen.getByText('Tonight')).toBeTruthy();
    expect(screen.getByText('Ideas')).toBeTruthy();
    expect(screen.getByText('History')).toBeTruthy();
    expect(COPY.tabs).toEqual({ tonight: 'Tonight', ideas: 'Ideas', history: 'History' });
  });

  it('iOS gets a search trigger with the search role and Android does not', async () => {
    await tabs('ios');
    expect(screen.getByTestId('trigger-search').props.accessibilityHint).toBe('search');
    await act(async () => {
      screen.unmount();
    });
    await tabs('android');
    expect(screen.queryByTestId('trigger-search')).toBeNull();
  });

  it('iOS before 26.1 has no search trigger (the Ideas tab carries its own bar)', async () => {
    await tabs('ios', '18.4');
    expect(screen.queryByTestId('trigger-search')).toBeNull();
  });
});

describe('the Tonight and History placeholders', () => {
  const saved = process.env.EXPO_PUBLIC_RUNTIME_CHECK;
  afterEach(() => {
    if (saved === undefined) delete process.env.EXPO_PUBLIC_RUNTIME_CHECK;
    else process.env.EXPO_PUBLIC_RUNTIME_CHECK = saved;
  });

  // Tonight carries the avatars button, which reads the Us adapter.
  const themed = (route: ReactElement): ReactElement => (
    <UsProvider session={adaptUs(createFakeSession())}>
      <ThemeProvider scheme="light">{route}</ThemeProvider>
    </UsProvider>
  );

  // Tonight also draws the avatars button's icon (one more svg).
  it.each([
    ['Tonight', Tonight, 2],
    ['History', History, 1],
  ])(
    'Tonight and History render the placeholder line and the Buri image (%s)',
    async (_n, Route, svgs) => {
      await render(themed(<Route />));
      expect(screen.getByText(COPY.extra.pickingLater)).toBeTruthy();
      expect(screen.getAllByTestId('svg-root')).toHaveLength(svgs);
    },
  );

  it('Tonight carries the avatars button and History does not', async () => {
    await render(themed(<Tonight />));
    expect(screen.getByRole('button', { name: 'Us' })).toBeTruthy();
    await act(async () => {
      screen.unmount();
    });
    await render(themed(<History />));
    expect(screen.queryByRole('button', { name: 'Us' })).toBeNull();
  });

  it('the runtime-check link renders only with the flag', async () => {
    // The flag is read while Tonight renders (Metro folds it away in a build), so setting it here
    // is the same as a build made with or without it.
    delete process.env.EXPO_PUBLIC_RUNTIME_CHECK;
    await render(themed(<Tonight />));
    expect(screen.queryByText('Runtime check')).toBeNull();
    await act(async () => {
      screen.unmount();
    });
    process.env.EXPO_PUBLIC_RUNTIME_CHECK = '1';
    await render(themed(<Tonight />));
    expect(screen.getByText('Runtime check')).toBeTruthy();
    expect(screen.getByRole('link').props.accessibilityHint).toBe('/runtime-check');
    await act(async () => {
      screen.unmount();
    });
    process.env.EXPO_PUBLIC_RUNTIME_CHECK = 'true';
    await render(themed(<Tonight />));
    expect(screen.queryByText('Runtime check')).toBeNull();
  });
});

declare const __dirname: string;
