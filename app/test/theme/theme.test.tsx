/* eslint-disable @typescript-eslint/no-require-imports -- the Platform test needs a fresh module graph per platform */
import { act, render, renderHook, screen } from '@testing-library/react-native';
import { AccessibilityInfo, type EmitterSubscription } from 'react-native';
import { colors } from '../../src/theme/colors.generated';
import { AppText } from '../../src/theme/AppText';
import { fontFamilies } from '../../src/theme/fonts';
import { ThemeProvider, useLargeText, useReducedMotion, useTheme } from '../../src/theme/theme';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

describe('theme', () => {
  it('AppText title uses the display family and body uses Figtree', async () => {
    await render(
      <ThemeProvider scheme="light">
        <AppText variant="title">Title text</AppText>
        <AppText variant="body">Body text</AppText>
      </ThemeProvider>,
    );
    const title = screen.getByText('Title text');
    const body = screen.getByText('Body text');
    expect(title.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ fontFamily: fontFamilies.display })]),
    );
    expect(title.props.maxFontSizeMultiplier).toBe(2);
    expect(body.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ fontFamily: fontFamilies.body })]),
    );
    expect(fontFamilies.body).toMatch(/^Figtree/);
    expect(body.props.maxFontSizeMultiplier).toBeUndefined();
  });

  it('ThemeProvider scheme dark gives the dark ink', async () => {
    const { result } = await renderHook(() => useTheme(), {
      wrapper: ({ children }) => <ThemeProvider scheme="dark">{children}</ThemeProvider>,
    });
    expect(result.current.scheme).toBe('dark');
    expect(result.current.colors.ink).toBe(colors.dark.ink);
    expect(result.current.colors.ink).not.toBe(colors.light.ink);
  });

  it('useLargeText is false at 1.0 and true at 1.5 and 2.0', async () => {
    const read = async () => (await renderHook(() => useLargeText())).result.current;
    mockFontScale(1.0);
    expect(await read()).toBe(false);
    mockFontScale(1.5);
    expect(await read()).toBe(true);
    mockFontScale(2.0);
    expect(await read()).toBe(true);
  });

  it('useReducedMotion follows AccessibilityInfo and its change event', async () => {
    const remove = jest.fn();
    let listener: ((enabled: boolean) => void) | undefined;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const add = jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
      name: string,
      fn: (enabled: boolean) => void,
    ) => {
      expect(name).toBe('reduceMotionChanged');
      listener = fn;
      return { remove } as unknown as EmitterSubscription;
    }) as unknown as typeof AccessibilityInfo.addEventListener);

    const { result, unmount } = await renderHook(() => useReducedMotion());
    expect(result.current).toBe(true);

    await act(async () => listener?.(false));
    expect(result.current).toBe(false);

    await unmount();
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('AppText never sets numberOfLines', async () => {
    await render(
      <ThemeProvider scheme="light">
        <AppText variant="hero">Hero</AppText>
        <AppText variant="caption">Caption</AppText>
      </ThemeProvider>,
    );
    for (const text of ['Hero', 'Caption']) {
      expect(screen.getByText(text).props.numberOfLines).toBeUndefined();
    }
  });

  it('hit is 44 on ios and 48 on android', async () => {
    // Each platform gets a fresh theme module graph, so the Platform mock is in place when
    // tokens.ts evaluates its `hit`. React is shared with the test renderer.
    const React = require('react');
    const load = (os: 'ios' | 'android') => {
      let theme: typeof import('../../src/theme/theme') | undefined;
      jest.isolateModules(() => {
        jest.doMock('react', () => React);
        const platform = {
          OS: os,
          select: (spec: Record<string, unknown>) => (os in spec ? spec[os] : spec.default),
        };
        jest.doMock('react-native/Libraries/Utilities/Platform', () => ({
          __esModule: true,
          default: platform,
          ...platform,
        }));
        theme = require('../../src/theme/theme');
      });
      if (theme === undefined) throw new Error('isolateModules did not run');
      return theme;
    };
    const hitFor = async (os: 'ios' | 'android') => {
      const theme = load(os);
      const { result } = await renderHook(() => theme.useTheme(), {
        wrapper: ({ children }) => (
          <theme.ThemeProvider scheme="light">{children}</theme.ThemeProvider>
        ),
      });
      return result.current.hit;
    };
    try {
      expect(await hitFor('ios')).toBe(44);
      expect(await hitFor('android')).toBe(48);
    } finally {
      jest.dontMock('react-native/Libraries/Utilities/Platform');
      jest.dontMock('react');
    }
  });
});
