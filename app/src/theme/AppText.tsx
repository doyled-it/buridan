import type { ReactElement } from 'react';
import { Text, type TextProps } from 'react-native';
import { fontFamilies } from './fonts';
import { useTheme } from './theme';
import { lineHeight } from './tokens';

export type TextVariant = 'caption' | 'small' | 'body' | 'title' | 'heading' | 'hero';
export type TextTone = 'ink' | 'ink2' | 'accent' | 'onAccent';

const sizeKey = {
  caption: 'xs',
  small: 'sm',
  body: 'md',
  title: 'lg',
  heading: 'xxl',
  hero: 'xxxl',
} as const;

const displayVariants: ReadonlySet<TextVariant> = new Set(['title', 'heading', 'hero']);

const toneColor = { ink: 'ink', ink2: 'ink2', accent: 'accentText', onAccent: 'onAccent' } as const;

/**
 * Themed text. The display face is used from `title` up and caps scaling at 2x; body text scales
 * freely. It never sets `numberOfLines`: names and notes are shown in full.
 */
export function AppText({
  variant = 'body',
  tone = 'ink',
  style,
  ...rest
}: TextProps & { variant?: TextVariant; tone?: TextTone }): ReactElement {
  const theme = useTheme();
  const display = displayVariants.has(variant);
  const fontSize = theme.typeScale[sizeKey[variant]];
  return (
    <Text
      {...rest}
      maxFontSizeMultiplier={display ? 2 : undefined}
      style={[
        {
          fontFamily: display ? fontFamilies.display : fontFamilies.body,
          fontSize,
          lineHeight: Math.round(fontSize * (display ? lineHeight.tight : lineHeight.body)),
          color: theme.colors[toneColor[tone]],
        },
        style,
      ]}
    />
  );
}
