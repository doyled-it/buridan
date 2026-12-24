// Declares a screen's native iOS header through expo-router's `Stack.Toolbar` (react-native-screens header
// items, no extra package). On iOS 26 the system draws the buttons as glass and the title centred; on
// iOS 18 they are plain bar buttons. What each screen declares is the pure `nativeHeader` description in
// `header-items.ts`; this only turns it into elements. It renders nothing without a spec (Android).

import type { ReactElement } from 'react';
import { Stack } from 'expo-router';
import { fontFamilies } from '../theme/fonts';
import { useTheme } from '../theme/theme';
import type { HeaderItem, HeaderItemId, HeaderSpec } from './header-items';

export type NativeHeaderProps = {
  spec: HeaderSpec | null;
  /** What each item does when pressed. */
  on: Partial<Record<HeaderItemId, () => void>>;
};

export function NativeHeader({ spec, on }: NativeHeaderProps): ReactElement | null {
  const theme = useTheme();
  if (spec === null) return null;

  const button = (item: HeaderItem): ReactElement => {
    const tint = item.prominent ? theme.colors.accent : theme.colors.ink;
    const common = {
      accessibilityLabel: item.label,
      disabled: item.disabled,
      tintColor: tint,
      variant: item.prominent ? ('prominent' as const) : ('plain' as const),
      onPress: on[item.id],
    };
    return item.symbol !== undefined ? (
      <Stack.Toolbar.Button key={item.id} {...common} icon={item.symbol} />
    ) : (
      <Stack.Toolbar.Button key={item.id} {...common} style={{ fontFamily: fontFamilies.bodySemi }}>
        {item.label}
      </Stack.Toolbar.Button>
    );
  };

  return (
    <>
      <Stack.Screen
        options={{
          title: spec.title,
          headerShown: true,
          headerLargeTitle: spec.largeTitle,
          headerShadowVisible: false,
          headerTitleStyle: { fontFamily: fontFamilies.bodyBold, color: theme.colors.ink },
          headerLargeTitleStyle: { fontFamily: fontFamilies.display, color: theme.colors.ink },
        }}
      />
      {spec.left.length > 0 ? (
        <Stack.Toolbar placement="left">{spec.left.map(button)}</Stack.Toolbar>
      ) : null}
      {spec.right.length > 0 ? (
        <Stack.Toolbar placement="right">{spec.right.map(button)}</Stack.Toolbar>
      ) : null}
    </>
  );
}
