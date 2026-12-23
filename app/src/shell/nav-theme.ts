// The navigation theme and the Stack scene style, built from the design tokens. expo-router's own
// default theme is light (`rgb(242, 242, 242)` background), and react-native-screens paints every stack
// scene, the container behind a sliding card and every tab scene with `colors.background` until the
// screen's own view has drawn. In dark mode that was a light flash during a transition. Handing the
// navigators the token theme makes those native layers follow the app's light or dark scheme.

import { DefaultTheme, type Theme as NavigationTheme } from 'expo-router';
import { colors } from '../theme/colors.generated';

export type Scheme = 'light' | 'dark';

export function navigationTheme(scheme: Scheme): NavigationTheme {
  const c = colors[scheme];
  return {
    dark: scheme === 'dark',
    colors: {
      primary: c.accentText,
      background: c.bg,
      card: c.surface,
      text: c.ink,
      border: c.line,
      notification: c.cut,
    },
    fonts: DefaultTheme.fonts,
  };
}

/** The Stack's `contentStyle`: the scene behind every screen, and under a form or starter sheet. */
export function sceneStyle(scheme: Scheme): { backgroundColor: string } {
  return { backgroundColor: colors[scheme].bg };
}
