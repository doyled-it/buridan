// The native tab bar (ideas-screens design 3): the system's own chrome, so it keeps the platform's
// look, hit targets and VoiceOver and TalkBack behaviour. Icons are SF Symbols and Material symbols
// (not the app's Lucide subset). On iOS 26.1 and later a fourth trigger takes the system search role
// (`hasSystemSearchTab`); elsewhere the Ideas tab carries its own search bar.

import type { ReactElement } from 'react';
import { NativeTabs } from 'expo-router/native-tabs';
import { COPY } from '../ideas/copy';
import { hasSystemSearchTab } from '../ideas/search-tab';
import { useTheme } from '../theme/theme';

export function TabsLayout(): ReactElement {
  const theme = useTheme();
  return (
    <NativeTabs tintColor={theme.colors.accentText}>
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>{COPY.tabs.tonight}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'moon', selected: 'moon.fill' }} md="bedtime" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="ideas">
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
