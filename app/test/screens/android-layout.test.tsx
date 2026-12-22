// Android layout rules the iOS simulator cannot show. Edge-to-edge is enforced on Android 15 and later
// (targetSdk 36), so the app draws under the status bar and every screen that draws its own header must
// keep its top inset; and the native tab bar is Material's default purple unless it is themed. These
// tests render the screens as Android and read what they hand to the native pieces.

import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import Ideas from '../../src/app/(tabs)/index';
import { FormScreen } from '../../src/ideas/components/FormScreen';
import { TabsLayout } from '../../src/shell/TabsLayout';
import { androidTabBarProps } from '../../src/shell/tab-bar-style';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ setOptions: jest.fn() }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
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
        { testID: 'safe-area', accessibilityHint: (edges ?? []).join(',') },
        children,
      ),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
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

describe('the form, starter and labels sheets on Android', () => {
  it('keep both the top and the bottom inset (full-screen cards under edge-to-edge)', async () => {
    Platform.OS = 'android';
    await render(
      <ThemeProvider scheme="light">
        <FormScreen title="Sheet" onClose={jest.fn()}>
          {null}
        </FormScreen>
      </ThemeProvider>,
    );
    const hint = String(screen.getByTestId('safe-area').props.accessibilityHint).split(',');
    expect(hint).toEqual(expect.arrayContaining(['top', 'bottom']));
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
