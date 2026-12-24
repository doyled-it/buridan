// The native tab bar (ideas-screens design 3): the system's own chrome, so it keeps the platform's
// look, hit targets and VoiceOver and TalkBack behaviour. Icons are SF Symbols and Material symbols
// (not the app's Lucide subset). On iOS 26.1 and later a fourth trigger takes the system search role
// (`hasSystemSearchTab`); elsewhere the Ideas tab carries its own search bar. On Android the bar is themed
// to the design tokens (`tab-bar-style.ts`); iOS keeps the system's own look.
//
// Landing tab: the Ideas screen is the route file `(tabs)/(ideas)/index` (the group holds the tab's own
// stack on iOS, see `(ideas)/_layout.tsx`), so "/" opens it, on the first launch
// after onboarding (the Stack.Protected guard swaps onboarding for the tabs and lands on "/") and on
// every later launch. Tonight is a placeholder until decide-screens, which will revisit this. The bar
// order is the order of the triggers below (Tonight, Ideas, History), not the file names, so it is
// unchanged. expo-router's `unstable_settings.anchor` was not used: it only seeds a navigator that has
// no target route, and a launch to "/" always has one.

import type { ReactElement } from 'react';
import { Platform } from 'react-native';
import { NativeTabs } from 'expo-router/native-tabs';
import { COPY } from '../ideas/copy';
import { hasSystemSearchTab } from '../ideas/search-tab';
import { useTheme } from '../theme/theme';
import { androidTabBarProps } from './tab-bar-style';

export function TabsLayout(): ReactElement {
  const theme = useTheme();
  return (
    <NativeTabs
      tintColor={theme.colors.accentText}
      {...(Platform.OS === 'android' ? androidTabBarProps(theme.colors) : {})}
    >
      <NativeTabs.Trigger name="tonight">
        <NativeTabs.Trigger.Label>{COPY.tabs.tonight}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'moon', selected: 'moon.fill' }} md="bedtime" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(ideas)">
        <NativeTabs.Trigger.Label>{COPY.tabs.ideas}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'lightbulb', selected: 'lightbulb.fill' }}
          md="lightbulb"
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="history">
        <NativeTabs.Trigger.Label>{COPY.tabs.history}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="clock" md="history" />
      </NativeTabs.Trigger>
      {hasSystemSearchTab() ? <NativeTabs.Trigger name="search" role="search" /> : null}
    </NativeTabs>
  );
}
