// The small avatar pair of the Android header button (mockup p-readonly-android, `.av.sm`): you in a
// circle, your partner in a rounded square, overlapping a little. Decorative: the button carries the
// name. A local stand-in until the shared `PairAvatar` lands; the lead dedupes the two.

import type { ReactElement } from 'react';
import { View } from 'react-native';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { sanitisePeerText } from '../peer-text';

const SIZE = 28;
const OVERLAP = 8;

/** The first visible letter of a name, upper case, or null when the name shows nothing. */
export function initialOf(name: string | null): string | null {
  const text = sanitisePeerText(name ?? '').text;
  const first = Array.from(text.trim())[0];
  return first === undefined ? null : first.toLocaleUpperCase();
}

function Tile(p: {
  testID: string;
  letter: string;
  round: boolean;
  bg: string;
  fg: string;
}): ReactElement {
  return (
    <View
      testID={p.testID}
      style={{
        width: SIZE,
        height: SIZE,
        borderRadius: p.round ? SIZE / 2 : 9,
        backgroundColor: p.bg,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <AppText
        style={{ color: p.fg, fontFamily: fontFamilies.display, fontSize: 13, lineHeight: 16 }}
      >
        {p.letter}
      </AppText>
    </View>
  );
}

export function HeaderAvatars(p: { self: string; partner: string }): ReactElement {
  const { colors } = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ flexDirection: 'row', alignItems: 'center' }}
    >
      <Tile testID="us-avatar-self" letter={p.self} round bg={colors.p1Bg} fg={colors.p1Fg} />
      <View style={{ marginLeft: -OVERLAP }}>
        <Tile
          testID="us-avatar-partner"
          letter={p.partner}
          round={false}
          bg={colors.p2Bg}
          fg={colors.p2Fg}
        />
      </View>
    </View>
  );
}
