import { useRef, useState, type ReactElement } from 'react';
import { Pressable, type HostInstance } from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import type { Reaction } from '@buridan/core';
import { COPY, yourReaction } from '../copy';
import { reactionButton } from '../reaction-model';

/** Where a control sits in the window, for anchoring the reaction popover to it. */
export type Anchor = { x: number; y: number; width: number; height: number };

export const ZERO_ANCHOR: Anchor = { x: 0, y: 0, width: 0, height: 0 };

type Measurable = {
  measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void;
} | null;

/**
 * Reads a native view's rectangle in window coordinates and passes it on. A view that cannot be
 * measured (no node, or a host without the method) yields a zero rectangle at once.
 */
export function measureAnchor(node: Measurable, done: (anchor: Anchor) => void): void {
  if (node === null || typeof node.measureInWindow !== 'function') {
    done(ZERO_ANCHOR);
    return;
  }
  node.measureInWindow((x, y, width, height) => done({ x, y, width, height }));
}

export const REACTION_MIN_WIDTH = 76;
export const REACTION_MIN_HEIGHT = 58;

/**
 * The reaction control on an idea card: the glyph for the viewer's own reaction above a visible label,
 * at least 44 wide and 58 high (the design draws it 76 by 58). `stretch` makes it fill the row, the
 * large text layout.
 */
export function ReactionButton(p: {
  current: Reaction | null;
  disabled?: boolean;
  /** `origin` is this button's host view, so a screen can return focus to it when a menu closes. */
  onPress: (anchor: Anchor, origin: HostInstance | null) => void;
  label: string;
  stretch?: boolean;
}): ReactElement {
  const theme = useTheme();
  const { colors } = theme;
  const ref = useRef<HostInstance>(null);
  const [focused, setFocused] = useState(false);
  const glyph = reactionButton(p.current).glyph;
  const loved = p.current === 'love';
  const none = p.current === null;
  const foreground = none ? colors.ink2 : colors.ink;
  const disabled = p.disabled === true;

  return (
    <Pressable
      ref={ref}
      testID="reaction-button"
      accessibilityRole="button"
      accessibilityLabel={none ? COPY.extra.reactToIdea : yourReaction(p.label)}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => measureAnchor(ref.current, (anchor) => p.onPress(anchor, ref.current))}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        {
          minWidth: REACTION_MIN_WIDTH,
          minHeight: REACTION_MIN_HEIGHT,
          flexShrink: 0,
          alignSelf: p.stretch === true ? 'stretch' : 'flex-start',
          flexDirection: p.stretch === true ? 'row' : 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: p.stretch === true ? theme.space[2] : 2,
          paddingHorizontal: 6,
          paddingVertical: 6,
          borderRadius: 14,
          borderWidth: 1.5,
          borderStyle: none ? 'dashed' : 'solid',
          borderColor: loved ? colors.accentText : colors.edge,
          backgroundColor: pressed ? colors.surface2 : loved ? colors.chipSel : 'transparent',
          opacity: disabled ? 0.55 : pressed ? 0.8 : 1,
        },
        focused
          ? {
              outlineWidth: 3,
              outlineOffset: 2,
              outlineColor: colors.accentText,
              outlineStyle: 'solid',
            }
          : { outlineWidth: 0 },
      ]}
    >
      <Icon name={glyph} size={22} color={foreground} />
      <AppText
        variant="caption"
        style={{ color: foreground, fontFamily: fontFamilies.bodySemi, textAlign: 'center' }}
      >
        {p.label}
      </AppText>
    </Pressable>
  );
}
