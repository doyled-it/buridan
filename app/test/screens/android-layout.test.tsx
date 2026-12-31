// Android layout rules the iOS simulator cannot show. Edge-to-edge is enforced on Android 15 and later
// (targetSdk 36), so the app draws under the status bar and every screen that draws its own header must
// keep its top inset; and the native tab bar is Material's default purple unless it is themed. These
// tests render the screens as Android and read what they hand to the native pieces.

import { useEffect, type ReactElement, type ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import Onboarding from '../../src/app/onboarding';
import Tonight from '../../src/app/(tabs)/tonight';
import { FormScreen } from '../../src/ideas/components/FormScreen';
import { PairingFrame } from '../../src/pairing/components/PairingFrame';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import { ThemedStatusBar } from '../../src/shell/ThemedStatusBar';
import { TabsLayout } from '../../src/shell/TabsLayout';
import { androidTabBarProps } from '../../src/shell/tab-bar-style';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost, useToast } from '../../src/ui/ToastHost';
import { toastAnchor, useToastAnchor } from '../../src/ui/toast-anchor';
import { createFakeSession } from '../support/fake-session';
import { fs, path } from '../runtime/plugin-fixture';
import { renderWithSession } from '../support/render';

declare const __dirname: string;

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    usePreventRemove: () => jest.fn(),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

// Shows the behavior the keyboard-avoiding wrapper was given.
jest.mock('react-native/Libraries/Components/Keyboard/KeyboardAvoidingView', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ behavior, children }: { behavior?: string; children?: ReactNode }) =>
      R.createElement(V, { testID: 'kav', accessibilityHint: behavior ?? '' }, children),
  };
});

// Shows the bar style the status bar was asked for.
jest.mock('react-native/Libraries/Components/StatusBar/StatusBar', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ barStyle }: { barStyle?: string }) =>
      R.createElement(V, { testID: 'status-bar', accessibilityHint: barStyle ?? '' }),
  };
});

// Records the edges each safe-area view was asked to inset.
jest.mock('react-native-safe-area-context', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    SafeAreaView: ({ edges, children }: { edges?: string[]; children?: ReactNode }) =>
      R.createElement(
        V,
        { testID: 'safe-area', accessibilityHint: edges === undefined ? 'all' : edges.join(',') },
        children,
      ),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    SafeAreaInsetsContext: R.createContext(null),
  };
});

const tabProps: { current: Record<string, unknown> } = { current: {} };
jest.mock('expo-router/native-tabs', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const Trigger = (): null => null;
  Trigger.Label = (): null => null;
  Trigger.Icon = (): null => null;
  const NativeTabs = (p: Record<string, unknown>) => {
    tabProps.current = p;
    return null;
  };
  NativeTabs.Trigger = Trigger;
  void R;
  return { NativeTabs };
});

const realOS = Platform.OS;
afterEach(() => {
  Platform.OS = realOS;
  toastAnchor.clear();
  jest.restoreAllMocks();
});

describe('the Ideas screen on Android', () => {
  it('keeps the top inset, so the header clears the status bar', async () => {
    Platform.OS = 'android';
    await renderWithSession(
      <ThemeProvider scheme="dark">
        <ToastHost>
          <Ideas />
        </ToastHost>
      </ThemeProvider>,
      createFakeSession(),
    );
    const edges = screen.getAllByTestId('safe-area').map((n) => String(n.props.accessibilityHint));
    expect(edges.some((e) => e.split(',').includes('top'))).toBe(true);
  });
});

describe('the Tonight screen on Android', () => {
  it('keeps the top inset, so the Us button clears the status bar', async () => {
    Platform.OS = 'android';
    await render(
      <UsProvider session={adaptUs(createFakeSession())}>
        <ThemeProvider scheme="dark">
          <Tonight />
        </ThemeProvider>
      </UsProvider>,
    );
    const edges = screen.getAllByTestId('safe-area').map((n) => String(n.props.accessibilityHint));
    expect(edges.some((e) => e.split(',').includes('top'))).toBe(true);
  });
});

describe('the Ideas header', () => {
  it('on Android keeps the Starter ideas link at the right edge when it wraps under the title', async () => {
    Platform.OS = 'android';
    const fake = createFakeSession();
    fake.loadSaved((w) => [w.ideaCreate(Number(fake.nowMs()), 'do', { name: 'Visit grandma' })]);
    await renderWithSession(
      <ThemeProvider scheme="light">
        <ToastHost>
          <Ideas />
        </ToastHost>
      </ThemeProvider>,
      fake,
    );
    // A wrapped flex row with space-between leaves a lone item at the start; auto margin pushes it right.
    const group = screen.getByTestId('starter-link').parent;
    expect(StyleSheet.flatten(group?.props.style).marginLeft).toBe('auto');
  });

  it('on iOS is the native header: no in-page title row, and no top inset under it', async () => {
    Platform.OS = 'ios';
    await renderWithSession(
      <ThemeProvider scheme="light">
        <ToastHost>
          <Ideas />
        </ToastHost>
      </ThemeProvider>,
      createFakeSession(),
    );
    expect(screen.getByTestId('native-header').props.accessibilityHint).toBe('Ideas');
    // The only "Ideas" title is the native header's.
    expect(screen.getAllByText('Ideas')).toHaveLength(1);
    const edges = screen.getAllByTestId('safe-area').map((n) => String(n.props.accessibilityHint));
    expect(edges.every((e) => !e.split(',').includes('top'))).toBe(true);
  });
});

describe('the first launch screen on Android', () => {
  it('keeps every inset and pads for the keyboard, so Start our list stays above it', async () => {
    Platform.OS = 'android';
    const fake = createFakeSession({ boot: 'first_launch' });
    await renderWithSession(
      <ThemeProvider scheme="dark">
        <Onboarding />
      </ThemeProvider>,
      fake,
    );
    // No `edges` prop: every edge is inset.
    expect(screen.getByTestId('safe-area').props.accessibilityHint).toBe('all');
    expect(screen.getByTestId('kav').props.accessibilityHint).toBe('padding');
  });
});

// Every screen root that insets for the system bars, found by reading the source, so a new screen or
// a later edit cannot bring back an iOS-only inset. A `SafeAreaView` without `edges` insets every edge.
// Where the edges depend on the platform, the Android branch (after the `:`) is the one read.
describe('every SafeAreaView in the app source', () => {
  const root = path.join(__dirname, '../../src');
  // A directory is anything that is not a .tsx file and can be listed; other files are skipped.
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir).flatMap((name) => {
      const p = path.join(dir, name);
      if (name.endsWith('.tsx')) return [p];
      try {
        return walk(p);
      } catch {
        return [];
      }
    });
  const usages = walk(root).flatMap((file) =>
    [...fs.readFileSync(file, 'utf8').matchAll(/<SafeAreaView\b((?:[^>]|=>)*)>/g)].map((m) => ({
      file: file.slice(root.length + 1),
      props: m[1] ?? '',
    })),
  );

  it('finds the screens it is meant to check', () => {
    expect(usages.length).toBeGreaterThanOrEqual(3);
    expect(usages.map((u) => u.file)).toContain('app/onboarding.tsx');
  });

  it.each(usages.map((u) => [u.file, u.props] as const))(
    '%s keeps the top inset on Android',
    (_f, props) => {
      const edges = /edges=\{([\s\S]*?)\}(?=\s|$)/.exec(props)?.[1];
      if (edges === undefined) return;
      const android = edges.includes('Platform.OS') ? edges.slice(edges.lastIndexOf(':')) : edges;
      expect(android).toContain("'top'");
    },
  );
});

describe('the form, starter and labels sheets on Android', () => {
  it('keep both the top and the bottom inset (full-screen cards under edge-to-edge)', async () => {
    Platform.OS = 'android';
    await render(
      <ThemeProvider scheme="light">
        <FormScreen title="Sheet" screen="new" onClose={jest.fn()}>
          {null}
        </FormScreen>
      </ThemeProvider>,
    );
    const hint = String(screen.getByTestId('safe-area').props.accessibilityHint).split(',');
    expect(hint).toEqual(expect.arrayContaining(['top', 'bottom']));
  });
});

describe('the iOS sheet under its native header', () => {
  it('insets the top, so the first field is not behind the translucent bar', async () => {
    Platform.OS = 'ios';
    await render(
      <ThemeProvider scheme="light">
        <FormScreen title="Sheet" screen="new" onClose={jest.fn()}>
          {null}
        </FormScreen>
      </ThemeProvider>,
    );
    const hint = String(screen.getByTestId('safe-area').props.accessibilityHint).split(',');
    expect(hint).toContain('top');
  });
});

describe('the iOS pairing steps under their native header', () => {
  it('inset the top, so the body starts below the translucent bar', async () => {
    Platform.OS = 'ios';
    await render(
      <ThemeProvider scheme="light">
        <PairingFrame title="Invite" onClose={jest.fn()}>
          {null}
        </PairingFrame>
      </ThemeProvider>,
    );
    const hint = String(screen.getByTestId('safe-area').props.accessibilityHint).split(',');
    expect(hint).toContain('top');
  });

  it('keeps Android unchanged: the in-page header row, with both insets', async () => {
    Platform.OS = 'android';
    await render(
      <ThemeProvider scheme="light">
        <PairingFrame title="Invite" onClose={jest.fn()}>
          {null}
        </PairingFrame>
      </ThemeProvider>,
    );
    const hint = String(screen.getByTestId('safe-area').props.accessibilityHint).split(',');
    expect(hint).toEqual(['top', 'bottom']);
  });

  // A screen under a native header (a file that calls `nativeHeader(` or draws `<NativeHeader`) must not
  // make its SafeAreaView `edges` depend on whether the header exists: the translucent iOS bar is drawn
  // over the body, so dropping `top` when `header !== null` puts the body under it. The scan reads the
  // `edges` expression itself, not the whole file, so an Android-only ['top'] elsewhere cannot satisfy it.
  const edgesExpressions = (source: string): string[] =>
    [...source.matchAll(/<SafeAreaView\b((?:[^>]|=>)*)>/g)].flatMap((m) => {
      const props = m[1] ?? '';
      const at = props.indexOf('edges={');
      if (at < 0) return [];
      let depth = 0;
      const start = at + 'edges='.length;
      for (let i = start; i < props.length; i++) {
        if (props[i] === '{') depth++;
        if (props[i] === '}' && --depth === 0) return [props.slice(start + 1, i)];
      }
      return [props.slice(start)];
    });
  const conditionalOnHeader = (source: string): string[] =>
    edgesExpressions(source).filter((e) => /\bheader\b/.test(e));

  it('the scan flags the pre-fix PairingFrame line and passes the fixed one', () => {
    const before = `<SafeAreaView style={{ flex: 1 }}
      edges={header === null ? ['top', 'bottom'] : ['bottom']}
    >`;
    const after = `<SafeAreaView style={{ flex: 1 }}
      // comment
      edges={['top', 'bottom']}
    >`;
    expect(conditionalOnHeader(before)).toEqual([
      "header === null ? ['top', 'bottom'] : ['bottom']",
    ]);
    expect(conditionalOnHeader(after)).toEqual([]);
  });

  it('no SafeAreaView under a native header picks its edges from the header', () => {
    const root = path.join(__dirname, '../../src');
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir).flatMap((name) => {
        const p = path.join(dir, name);
        if (name.endsWith('.tsx')) return [p];
        try {
          return walk(p);
        } catch {
          return [];
        }
      });
    const files = walk(root).filter((f) => {
      const t = fs.readFileSync(f, 'utf8');
      return /nativeHeader\(|<NativeHeader\b/.test(t) && /<SafeAreaView\b/.test(t);
    });
    expect(files.some((f) => f.endsWith('PairingFrame.tsx'))).toBe(true);
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      expect({ f, bad: conditionalOnHeader(fs.readFileSync(f, 'utf8')) }).toEqual({ f, bad: [] });
    }
  });
});

describe('keyboard avoidance on Android', () => {
  it('the form pads for the keyboard, because edge-to-edge no longer resizes the window', async () => {
    Platform.OS = 'android';
    await render(
      <ThemeProvider scheme="light">
        <FormScreen title="Sheet" screen="new" onClose={jest.fn()} footer={<View />}>
          {null}
        </FormScreen>
      </ThemeProvider>,
    );
    expect(screen.getByTestId('kav').props.accessibilityHint).toBe('padding');
  });
});

describe('the empty Ideas list on Android', () => {
  it('has no floating Add idea button (the empty state has its own), and gets it with an idea', async () => {
    Platform.OS = 'android';
    const fake = createFakeSession();
    const ui = (
      <ThemeProvider scheme="dark">
        <ToastHost>
          <Ideas />
        </ToastHost>
      </ThemeProvider>
    );
    const first = await renderWithSession(ui, fake);
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.getByText('Add an idea')).toBeTruthy();
    await first.unmount();

    const r = await fake.write(
      fake.drafts().ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Tacos at home' }),
    );
    if (!r.ok) throw new Error('create failed');
    await renderWithSession(ui, fake);
    expect(screen.getByTestId('add-idea-fab')).toBeTruthy();
  });
});

function ToastProbe(): ReactElement {
  const anchor = useToastAnchor();
  const toast = useToast();
  useEffect(() => {
    toast.show({ message: 'Deleted Tacos at home.', onAction: () => {} });
  }, []);
  return <View testID="tab-content" ref={anchor.ref} onLayout={anchor.onLayout} />;
}

// The window is 2142 px tall; the tab screen ends at 1895 (the tab bar and the system navigation bar
// are below it), the same numbers as the owner's phone.
function mockWindowGeometry(tabBottom = 1895): void {
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation(function (
    this: { props?: { testID?: string } },
    ...args: unknown[]
  ) {
    const cb = args[0] as (x: number, y: number, w: number, h: number) => void;
    if (this.props?.testID === 'toast-host') cb(0, 0, 960, 2142);
    else cb(0, 0, 960, tabBottom);
  });
}

async function showToast(
  withTabScreen: boolean,
  bottomInset: number,
  tabBottom = 1895,
): Promise<number> {
  mockWindowGeometry(tabBottom);
  await render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: bottomInset }}>
      <ThemeProvider scheme="dark">
        <ToastHost>{withTabScreen ? <ToastProbe /> : <ToastOnly />}</ToastHost>
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  );
  await fireEvent(screen.getByTestId('toast-host'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 2142 } },
  });
  if (withTabScreen) {
    await fireEvent(screen.getByTestId('tab-content'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 960, height: tabBottom } },
    });
  }
  const style = StyleSheet.flatten(screen.getByTestId('toast').props.style) as { bottom: number };
  return style.bottom;
}

function ToastOnly(): ReactElement {
  const toast = useToast();
  useEffect(() => {
    toast.show({ message: 'Added 3 ideas.' });
  }, []);
  return <View />;
}

describe('the toast on Android', () => {
  it('sits above the tab bar and the system navigation bar over a tab screen', async () => {
    Platform.OS = 'android';
    expect(await showToast(true, 48)).toBe(2142 - 1895 + 16);
  });

  it('clears the system navigation bar where there is no tab screen', async () => {
    Platform.OS = 'android';
    expect(await showToast(false, 48)).toBe(48 + 16);
  });

  it('forgets the tab screen when it unmounts', async () => {
    Platform.OS = 'android';
    mockWindowGeometry();
    const view = await render(
      <ThemeProvider scheme="dark">
        <ToastHost>
          <ToastProbe />
        </ToastHost>
      </ThemeProvider>,
    );
    await fireEvent(screen.getByTestId('tab-content'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 1895 } },
    });
    expect(toastAnchor.get()).toBe(1895);
    await view.unmount();
    expect(toastAnchor.get()).toBeNull();
  });

  it('keeps the anchor of a screen that is still mounted when another one unmounts', async () => {
    const a = Symbol('a');
    const b = Symbol('b');
    toastAnchor.report(a, 1800);
    toastAnchor.report(b, 1900);
    expect(toastAnchor.get()).toBe(1900);
    toastAnchor.report(b, null);
    expect(toastAnchor.get()).toBe(1800);
    toastAnchor.report(a, null);
    expect(toastAnchor.get()).toBeNull();
  });

  it('clears the home indicator on iOS where there is no tab screen', async () => {
    Platform.OS = 'ios';
    expect(await showToast(false, 34)).toBe(34 + 16);
  });
});

// The iOS tab bar floats over the screen (iOS 26) or ends the screen (earlier). The tab screen reports
// both what it measures and the bottom inset it sees (which includes the tab bar), and the toast clears
// the larger of the two.
describe('the toast on iOS', () => {
  it('clears the tab bar when the screen stops above it', async () => {
    Platform.OS = 'ios';
    expect(await showToast(true, 0, 2142 - 83)).toBe(83 + 16);
  });

  it('clears the tab bar when the screen runs under it, from the inset the screen sees', async () => {
    Platform.OS = 'ios';
    expect(await showToast(true, 83, 2142)).toBe(83 + 16);
  });
});

describe('the status bar on Android', () => {
  // The system draws the clock and icons; they must contrast with the app's own background, which
  // follows the app theme and not the Activity's default.
  it.each([
    ['light', 'dark-content'],
    ['dark', 'light-content'],
  ] as const)('in a %s theme asks for %s', async (scheme, style) => {
    Platform.OS = 'android';
    await render(
      <ThemeProvider scheme={scheme}>
        <ThemedStatusBar />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('status-bar').props.accessibilityHint).toBe(style);
  });

  it('leaves iOS to its own status bar handling', async () => {
    Platform.OS = 'ios';
    await render(
      <ThemeProvider scheme="light">
        <ThemedStatusBar />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('status-bar')).toBeNull();
  });
});

describe('the Android tab bar', () => {
  for (const scheme of ['light', 'dark'] as const) {
    it(`uses the ${scheme} design tokens, not Material purple`, () => {
      const c = colors[scheme];
      const props = androidTabBarProps(c);
      expect(props.backgroundColor).toBe(c.surface);
      expect(props.indicatorColor).toBe(c.chipSel);
      expect(props.tintColor).toBe(c.accentText);
      expect(props.iconColor).toEqual({ default: c.ink2, selected: c.accentText });
      expect(props.labelStyle).toEqual({
        default: { color: c.ink2 },
        selected: { color: c.accentText },
      });
    });
  }

  it('is passed to NativeTabs on Android only', async () => {
    Platform.OS = 'android';
    await render(
      <ThemeProvider scheme="dark">
        <TabsLayout />
      </ThemeProvider>,
    );
    expect(tabProps.current.backgroundColor).toBe(colors.dark.surface);
    expect(tabProps.current.indicatorColor).toBe(colors.dark.chipSel);

    Platform.OS = 'ios';
    await render(
      <ThemeProvider scheme="dark">
        <TabsLayout />
      </ThemeProvider>,
    );
    expect(tabProps.current.backgroundColor).toBeUndefined();
    expect(tabProps.current.indicatorColor).toBeUndefined();
  });
});
