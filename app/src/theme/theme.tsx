import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, Dimensions, PixelRatio, useColorScheme } from 'react-native';
import { colors, type ColorName } from './colors.generated';
import { hit, radius, space, typeScale } from './tokens';

export type Theme = {
  scheme: 'light' | 'dark';
  colors: Record<ColorName, string>;
  space: typeof space;
  radius: typeof radius;
  typeScale: typeof typeScale;
  /** Minimum touch target: 44 pt on iOS, 48 dp on Android. */
  hit: number;
};

const ThemeContext = createContext<Theme | null>(null);

export function ThemeProvider(p: {
  scheme?: 'light' | 'dark';
  children?: ReactNode;
}): ReactElement {
  const system = useColorScheme();
  const scheme = p.scheme ?? (system === 'dark' ? 'dark' : 'light');
  const theme = useMemo<Theme>(
    () => ({ scheme, colors: colors[scheme], space, radius, typeScale, hit }),
    [scheme],
  );
  return <ThemeContext.Provider value={theme}>{p.children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  const theme = useContext(ThemeContext);
  if (theme == null) throw new Error('useTheme needs a ThemeProvider');
  return theme;
}

/** Font scale at which layouts switch to their large-text form (design: 1.5 and up). */
export const LARGE_TEXT_SCALE = 1.5;

/** True when the system font scale is 1.5 or more. Re-reads when the window metrics change. */
export function useLargeText(): boolean {
  const [scale, setScale] = useState(() => PixelRatio.getFontScale());
  useEffect(() => {
    const sub = Dimensions.addEventListener('change', () => setScale(PixelRatio.getFontScale()));
    return () => sub.remove();
  }, []);
  return scale >= LARGE_TEXT_SCALE;
}

/** True when the system asks for reduced motion. Follows the change event; unsubscribes on unmount. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (live) setReduced(enabled);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduced;
}
