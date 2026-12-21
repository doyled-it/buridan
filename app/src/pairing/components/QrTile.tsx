// The inviter's pairing code on screen (design 6.2 and 9). A plain white square with a four module
// quiet zone in light and dark, drawn as ONE vector path (`qrPath`) with react-native-svg: no Image,
// no bitmap. The live matrix comes only from a `QrHolder`; this tile never builds one itself, never
// logs, and exposes only the label to the accessibility tree (never the matrix, the text or the bytes).
// `blank` (the app is inactive or the screen is hidden) draws nothing at all, and `veiled` covers a used
// or expired code and draws nothing under the veil either.

import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Animated, Easing, useWindowDimensions, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { colors } from '../../theme/colors.generated';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useReducedMotion } from '../../theme/theme';
import { motion, radius, space } from '../../theme/tokens';
import { COPY } from '../copy';
import { qrPath, type QrHolder } from '../qr-render';

/** The tile is at most this many dp square (design 6.2); it is fixed in dp, so the font scale never changes it. */
export const QR_MAX_SIZE = 300;
/** Quiet zone in modules, on every side. */
const QUIET = 4;
/** A scanner reads dark on light, so both are fixed whatever the theme. */
const PAPER = '#ffffff';
const INK = '#000000';
/** A veil scales in from this size; reduced motion drops the scale and only fades. */
const VEIL_FROM_SCALE = 0.96;

/** Largest square that fits the window width with a margin each side, at most `QR_MAX_SIZE`. */
export function qrTileSize(windowWidth: number): number {
  return Math.max(0, Math.min(QR_MAX_SIZE, Math.floor(windowWidth - 2 * space[5])));
}

export function QrTile(p: { holder: QrHolder; veiled: boolean; blank: boolean }): ReactElement {
  const { width: windowWidth } = useWindowDimensions();
  const size = qrTileSize(windowWidth);
  const reduced = useReducedMotion();
  const fade = useRef(new Animated.Value(p.veiled ? 1 : 0)).current;

  const { veiled } = p;
  const entered = useRef(false);
  useEffect(() => {
    const first = !entered.current;
    entered.current = true;
    if (!veiled) {
      fade.setValue(0);
      return;
    }
    // A tile that mounts already veiled starts at full fade: there is nothing to animate, and the
    // reduced motion flag is not known yet on the first render.
    if (first) return;
    // Reduced motion: the veil is there at once. No timing runs, so nothing moves or fades.
    if (reduced) {
      fade.setValue(1);
      return;
    }
    const run = Animated.timing(fade, {
      toValue: 1,
      duration: motion.menu,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [veiled, reduced, fade]);

  const matrix = p.blank || p.veiled ? null : p.holder.matrix();
  // Keyed on the matrix object, so a countdown tick does not rebuild the path. A cleared holder gives a
  // null matrix, which gives no path, and a new `set` gives a new object.
  const d = useMemo(() => (matrix === null ? '' : qrPath(matrix)), [matrix]);
  const label = p.veiled ? COPY.invite.codeExpired : COPY.invite.qrLabel;
  const hidden = p.blank
    ? ({
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants',
      } as const)
    : ({ accessible: true, accessibilityRole: 'image', accessibilityLabel: label } as const);

  return (
    <View
      testID="qr-tile"
      {...hidden}
      style={{
        width: size,
        height: size,
        backgroundColor: PAPER,
        borderRadius: radius.field,
        overflow: 'hidden',
      }}
    >
      {matrix === null ? null : (
        <Svg
          testID="qr-svg"
          width={size}
          height={size}
          viewBox={`${-QUIET} ${-QUIET} ${matrix.size + 2 * QUIET} ${matrix.size + 2 * QUIET}`}
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Path testID="qr-path" d={d} fill={INK} />
        </Svg>
      )}
      {p.veiled ? (
        <Animated.View
          testID="qr-veil"
          style={[
            {
              position: 'absolute',
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: PAPER,
              padding: space[4],
              opacity: fade,
            },
            reduced
              ? null
              : {
                  transform: [
                    {
                      scale: fade.interpolate({
                        inputRange: [0, 1],
                        outputRange: [VEIL_FROM_SCALE, 1],
                      }),
                    },
                  ],
                },
          ]}
        >
          <AppText
            variant="title"
            style={{
              color: colors.light.ink,
              fontFamily: fontFamilies.display,
              textAlign: 'center',
            }}
          >
            {COPY.invite.codeExpired}
          </AppText>
        </Animated.View>
      ) : null}
    </View>
  );
}
