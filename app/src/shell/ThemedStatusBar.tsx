// Android draws the status bar clock and icons itself, and the Activity theme does not follow the
// app's light or dark theme, so on a light screen they stayed white. This asks for dark icons in the
// light theme and light icons in the dark theme. The scanner overrides it with its own StatusBar
// while it is open; React Native restores this one when that unmounts. iOS picks its style from the
// system appearance, which the theme follows, so nothing is rendered there.

import type { ReactElement } from 'react';
import { Platform, StatusBar } from 'react-native';
import { useTheme } from '../theme/theme';

export function ThemedStatusBar(): ReactElement | null {
  const { scheme } = useTheme();
  if (Platform.OS !== 'android') return null;
  return <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />;
}
