import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type HostInstance,
} from 'react-native';
import type { Kind, Reaction } from '@buridan/core';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { tick } from '../../ui/feedback';
import { COPY, reactionSelected } from '../copy';
import { reactionItems, type ReactionItem } from '../reaction-model';
import type { Anchor } from './ReactionButton';

/** Gap kept between the popover and every window edge, and between it and its anchor, in dp. */
const MARGIN = 8;
const ANCHOR_GAP = 4;
const MENU_WIDTH = 220;
const ROW_MIN_HEIGHT = 48;
/** The 1 px edge on top and bottom. */
const EDGE = 1;

type Placement = { left: number; top: number; width: number };

/**
 * Puts a menu of `size` under `anchor`, its right edge on the anchor's right edge, then clamps it
 * into the window. When it would run past the bottom it flips above the anchor; when neither side
 * fits it is pinned to the bottom margin.
 */
export function placePopover(
  anchor: Anchor,
  size: { width: number; height: number },
  win: { width: number; height: number },
): Placement {
  const width = Math.min(size.width, Math.max(0, win.width - 2 * MARGIN));
  const maxLeft = Math.max(MARGIN, win.width - width - MARGIN);
  const left = Math.min(Math.max(anchor.x + anchor.width - width, MARGIN), maxLeft);

  const below = anchor.y + anchor.height + ANCHOR_GAP;
  const maxTop = Math.max(MARGIN, win.height - size.height - MARGIN);
  let top = below;
  if (below > maxTop) {
    const above = anchor.y - size.height - ANCHOR_GAP;
    top = above >= MARGIN ? above : maxTop;
  }
  return { left, top: Math.max(MARGIN, top), width };
}

function announceChoice(value: Reaction | null, label: string): void {
  // No toast or live region exists once the popover has closed, so this speaks on both platforms.
  AccessibilityInfo.announceForAccessibility(
    value === null ? COPY.extra.reactionCleared : reactionSelected(label),
  );
}

/**
 * The reaction menu, opened from a card's reaction button. A transparent `Modal` holds a `menu` of
 * `menuitem` rows under the anchor, clamped into the window. A choice, an outside press and the
 * hardware back button all close it; only a choice calls `onChoose`. Focus moves to the first row on
 * open and returns to `restoreFocusTo` on close. Motion is none, so reduced motion needs no branch.
 */
export function ReactionPopover(p: {
  visible: boolean;
  anchor: Anchor | null;
  kind: Kind;
  current: Reaction | null;
  onChoose: (v: Reaction | null) => void;
  onClose: () => void;
  /** Ref to the control that opened the popover (the reaction button's host view). */
  restoreFocusTo: RefObject<HostInstance | null>;
}): ReactElement {
  const theme = useTheme();
  const { colors } = theme;
  const win = useWindowDimensions();
  const items = reactionItems(p.kind, p.current);
  const firstRow = useRef<HostInstance>(null);
  const wasVisible = useRef(false);
  const chosen = useRef(false);
  const [measured, setMeasured] = useState<number | null>(null);

  const { visible, restoreFocusTo } = p;
  useEffect(() => {
    if (visible === wasVisible.current) return;
    wasVisible.current = visible;
    if (visible) {
      chosen.current = false;
      const node = findNodeHandle(firstRow.current);
      if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
      return;
    }
    setMeasured(null);
    const node = findNodeHandle(restoreFocusTo.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [visible, restoreFocusTo]);

  const choose = (item: ReactionItem): void => {
    if (chosen.current) return;
    chosen.current = true;
    p.onChoose(item.value);
    tick();
    announceChoice(item.value, item.label);
    p.onClose();
  };

  const width = Math.min(MENU_WIDTH, Math.max(0, win.width - 2 * MARGIN));
  const estimated = items.length * ROW_MIN_HEIGHT + 2 * EDGE;
  const place = placePopover(
    p.anchor ?? { x: win.width - MARGIN, y: MARGIN, width: 0, height: 0 },
    { width, height: measured ?? estimated },
    win,
  );
  const dark = theme.scheme === 'dark';

  return (
    <Modal
      testID="reaction-popover-modal"
      visible={p.visible}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={p.onClose}
    >
      <Pressable
        testID="reaction-popover-backdrop"
        accessible={false}
        importantForAccessibility="no"
        style={StyleSheet.absoluteFill}
        onPress={p.onClose}
      />
      <View
        testID="reaction-popover"
        accessibilityRole="menu"
        accessibilityLabel={COPY.extra.reactionMenu}
        accessibilityViewIsModal
        onAccessibilityEscape={p.onClose}
        onLayout={(e) => setMeasured(e.nativeEvent.layout.height)}
        style={[
          {
            position: 'absolute',
            left: place.left,
            top: place.top,
            width: place.width,
            borderRadius: 14,
            borderWidth: EDGE,
            borderColor: colors.popoverEdge,
            backgroundColor: colors.popoverBg,
            overflow: dark ? 'hidden' : 'visible',
          },
          // Light lifts the menu with a large shadow. Dark has no shadow or elevation: the edge and
          // the lighter surface do the separating.
          dark
            ? null
            : {
                shadowColor: '#1c2a4d',
                shadowOpacity: 0.22,
                shadowRadius: 24,
                shadowOffset: { width: 0, height: 10 },
                elevation: 12,
              },
        ]}
      >
        {items.map((item, i) => (
          <Pressable
            key={item.value ?? 'clear'}
            ref={i === 0 ? firstRow : undefined}
            accessibilityRole="menuitem"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: item.value !== null && item.value === p.current }}
            onPress={() => choose(item)}
            style={({ pressed }) => [
              {
                minHeight: ROW_MIN_HEIGHT,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: theme.space[3],
                paddingHorizontal: theme.space[4],
                paddingVertical: theme.space[2],
                borderTopWidth: i === 0 ? 0 : StyleSheet.hairlineWidth,
                borderTopColor: colors.popoverEdge,
                backgroundColor: pressed ? colors.surface2 : 'transparent',
              },
            ]}
          >
            <AppText style={{ flexShrink: 1 }}>{item.label}</AppText>
            <Icon name={item.glyph} size={22} color={colors.ink} />
          </Pressable>
        ))}
      </View>
    </Modal>
  );
}
