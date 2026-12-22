// The Android native tab bar is Material's default purple unless it is themed. These are the props
// that put it on the design tokens, light and dark. iOS keeps its own bar (the native look rule), so
// `TabsLayout` applies this on Android only.

import type { Theme } from '../theme/theme';

type Colors = Theme['colors'];

export type AndroidTabBarProps = {
  backgroundColor: string;
  indicatorColor: string;
  rippleColor: string;
  tintColor: string;
  iconColor: { default: string; selected: string };
  labelStyle: { default: { color: string }; selected: { color: string } };
};

export function androidTabBarProps(c: Colors): AndroidTabBarProps {
  return {
    backgroundColor: c.surface,
    // The selected pill: the same pale hay (light) or dark hay (dark) as a selected chip.
    indicatorColor: c.chipSel,
    rippleColor: c.chipSel,
    tintColor: c.accentText,
    iconColor: { default: c.ink2, selected: c.accentText },
    labelStyle: { default: { color: c.ink2 }, selected: { color: c.accentText } },
  };
}
