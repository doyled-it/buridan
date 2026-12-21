import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Animated,
  Dimensions,
  PanResponder,
  Pressable,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useReducedMotion, useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';

/** Width of the revealed Delete area, in points. Wide enough for a 48 point target with padding. */
const DELETE_WIDTH = 120;
/** The share of the row width a leftward drag must pass to open on its own. */
const OPEN_FRACTION = 0.4;
/**
 * Pan velocity (points per millisecond, as PanResponder reports it) at or beyond which a leftward flick
 * opens the row whatever its distance. Negative because swiping left moves toward smaller x.
 */
const FLICK_VELOCITY = -0.5;
/** Horizontal travel before the row claims a touch from a child or a scroll view. */
const CAPTURE_SLOP = 8;
/** How far to the right an open row must be dragged before the release closes it. */
const CLOSE_DRAG = 20;
const SETTLE_MS = 160;

/**
 * What a release does for a closed row. `dx` is the horizontal drag (negative is leftward), `vx` the
 * release velocity, `width` the row width. Opens when the drag passes 40 percent of the width to the
 * left, or when it is a leftward flick (`vx <= -0.5`) that has moved left at all. Anything else closes.
 */
export function swipeDecision(dx: number, vx: number, width: number): 'open' | 'close' {
  if (dx >= 0) return 'close';
  if (width > 0 && -dx > width * OPEN_FRACTION) return 'open';
  return vx <= FLICK_VELOCITY ? 'open' : 'close';
}

export type SwipeRowProps = {
  children: ReactNode;
  /** Called by the revealed Delete button. No confirmation: the screen offers Undo. */
  onDelete: () => void;
  /** False renders the children alone: no responder, no hidden button. */
  enabled: boolean;
  /** The revealed button's words. Defaults to "Delete" (the Labels sheet says "Remove"). */
  actionLabel?: string;
  testID?: string;
};

/**
 * Swipe left to reveal Delete. A swipe is never the only path: the card keeps its Edit, Delete and React
 * accessibility actions. Only a mostly horizontal drag past a few points is captured, so a vertical drag
 * still scrolls the list. Under reduced motion the row jumps to its open or closed place.
 */
export function SwipeRow({
  children,
  onDelete,
  enabled,
  actionLabel,
  testID,
}: SwipeRowProps): ReactElement {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const x = useRef(new Animated.Value(0)).current;
  const widthRef = useRef(Dimensions.get('window').width);
  const openRef = useRef(false);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const [open, setOpen] = useState(false);

  const settle = useCallback(
    (toOpen: boolean): void => {
      openRef.current = toOpen;
      setOpen(toOpen);
      const toValue = toOpen ? -DELETE_WIDTH : 0;
      if (reducedRef.current) {
        x.setValue(toValue);
      } else {
        Animated.timing(x, { toValue, duration: SETTLE_MS, useNativeDriver: true }).start();
      }
    },
    [x],
  );

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        // Capture phase: the card inside is a Pressable that already holds the touch.
        onMoveShouldSetPanResponderCapture: (_e, g) =>
          Math.abs(g.dx) > Math.abs(g.dy) && Math.abs(g.dx) > CAPTURE_SLOP,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_e, g) => {
          const base = openRef.current ? -DELETE_WIDTH : 0;
          x.setValue(Math.min(0, Math.max(-DELETE_WIDTH, base + g.dx)));
        },
        onPanResponderRelease: (_e, g) => {
          if (openRef.current) {
            settle(!(g.dx > CLOSE_DRAG || g.vx >= -FLICK_VELOCITY));
          } else {
            settle(swipeDecision(g.dx, g.vx, widthRef.current) === 'open');
          }
        },
        onPanResponderTerminate: () => settle(openRef.current),
      }),
    [x, settle],
  );

  useEffect(() => {
    // Leaving the enabled state (a space ended) drops any open row.
    if (!enabled) {
      openRef.current = false;
      setOpen(false);
      x.setValue(0);
    }
  }, [enabled, x]);

  if (!enabled) return <>{children}</>;

  const onLayout = (e: LayoutChangeEvent): void => {
    widthRef.current = e.nativeEvent.layout.width;
  };
  const actionOpacity = x.interpolate({
    inputRange: [-DELETE_WIDTH, -12, 0],
    outputRange: [1, 1, 0],
    extrapolate: 'clamp',
  });

  return (
    <View testID={testID} onLayout={onLayout} {...pan.panHandlers}>
      <Animated.View
        pointerEvents={open ? 'auto' : 'none'}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          right: 0,
          width: DELETE_WIDTH,
          justifyContent: 'center',
          paddingLeft: theme.space[3],
          borderRadius: theme.radius.card,
          backgroundColor: theme.colors.cutBg,
          opacity: actionOpacity,
        }}
      >
        <Button
          variant="destructive"
          label={actionLabel ?? COPY.extra.delete}
          onPress={() => {
            settle(false);
            onDelete();
          }}
        />
      </Animated.View>
      <Animated.View style={{ transform: [{ translateX: x }] }}>
        {children}
        {open ? (
          <Pressable
            testID="swipe-close"
            accessibilityRole="button"
            accessibilityLabel={COPY.extra.closeRow}
            onPress={() => settle(false)}
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}
