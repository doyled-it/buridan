// The navigation theme and the Stack's scene style. expo-router's default theme is light, so without
// these every stack scene, tab scene and the container behind a sliding card is light grey in dark
// mode (the white flash during a transition). Both come from the design tokens.

import { colors } from '../../src/theme/colors.generated';
import { navigationTheme, sceneStyle } from '../../src/shell/nav-theme';

describe('navigation theme', () => {
  it.each(['light', 'dark'] as const)('paints every scene with the %s bg token', (scheme) => {
    const theme = navigationTheme(scheme);
    expect(theme.dark).toBe(scheme === 'dark');
    expect(theme.colors.background).toBe(colors[scheme].bg);
    expect(theme.colors.card).toBe(colors[scheme].surface);
    expect(theme.colors.text).toBe(colors[scheme].ink);
    expect(theme.colors.border).toBe(colors[scheme].line);
  });

  it.each(['light', 'dark'] as const)('gives the stack a %s content background', (scheme) => {
    expect(sceneStyle(scheme)).toEqual({ backgroundColor: colors[scheme].bg });
  });
});
