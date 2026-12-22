// The Android native tab bar is Material's default purple unless it is themed. These are the props
// that put it on the design tokens, light and dark. iOS keeps its own bar (the native look rule), so
// `TabsLayout` applies this on Android only.

import type { NativeTabsProps } from 'expo-router/native-tabs';
import type { Theme } from '../theme/theme';

type Colors = Theme['colors'];

/** Checked against expo-router's own prop types, so a misspelt key fails the typecheck. */
export type AndroidTabBarProps = Required<
  Pick<
    NativeTabsProps,
    'backgroundColor' | 'indicatorColor' | 'rippleColor' | 'tintColor' | 'iconColor' | 'labelStyle'
  >
>;

export function androidTabBarProps(c: Colors): AndroidTabBarProps {
  return {
    backgroundColor: c.surface,
    // The selected pill: the same pale hay (light) or dark hay (dark) as a selected chip.
    indicatorColor: c.chipSel,
    rippleColor: c.surface2,
    tintColor: c.accentText,
    iconColor: { default: c.ink2, selected: c.accentText },
    labelStyle: { default: { color: c.ink2 }, selected: { color: c.accentText } },
  };
}
