import type { ReactElement } from 'react';
import { Platform } from 'react-native';
import { Slot, Stack } from 'expo-router';
import { sceneStyle } from '../../../shell/nav-theme';
import { useTheme } from '../../../theme/theme';

// The Ideas tab's own stack. On iOS the tab needs a navigator of its own so the screen can declare a native
// header (large title, glass Starter ideas and plus). The header is declared by the screen
// (`NativeHeader`), so the stack shows none by default. Android keeps the Material screen with its own
// in-page title and floating button, so it renders the screen directly and nothing about it changes.
export default function IdeasLayout(): ReactElement {
  const { scheme } = useTheme();
  if (Platform.OS !== 'ios') return <Slot />;
  return <Stack screenOptions={{ headerShown: false, contentStyle: sceneStyle(scheme) }} />;
}
