// The Stackyard pair on the paired, check and allow screens: you are a circle (`p1`), the partner a
// rounded square (`p2`), each with the first letter of its name. They are decoration: the name is in the
// headline, so the pair is hidden from screen readers. Names are untrusted, so the initial comes from the
// sanitised name only. At large text the callers leave the avatars out (design 10).

import type { ReactElement } from 'react';
import { View } from 'react-native';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';
import { peerName } from '../peer-display';

export const AVATAR_SIZE = 96;
/** How far the partner's tile slides over your circle. */
export const AVATAR_OVERLAP = 18;
/** The mockup's 12 on a 40 tile, scaled. */
const SQUARE_RATIO = 0.3;

/** The first letter of a name, uppercased, from the sanitised text; a word from the copy if none is left. */
export function initialOf(raw: string | null, fallback: string): string {
  const text = raw === null ? fallback : peerName(raw).text;
  const first = Array.from(text.trim())[0] ?? Array.from(fallback)[0] ?? '?';
  return first.toUpperCase();
}

export function PairAvatar(p: {
  who: 'you' | 'partner';
  /** Raw, untrusted for the partner; this phone's own name for you (null when not known). */
  name: string | null;
  size?: number;
  /** Slides the tile left, over the one before it. */
  overlap?: number;
}): ReactElement {
  const theme = useTheme();
  const size = p.size ?? AVATAR_SIZE;
  const you = p.who === 'you';
  const fallback = you ? COPY.extra.you : COPY.extra.partner;
  return (
    <View
      testID={you ? 'avatar-you' : 'avatar-partner'}
      style={{
        width: size,
        height: size,
        borderRadius: you ? size / 2 : size * SQUARE_RATIO,
        backgroundColor: you ? theme.colors.p1Bg : theme.colors.p2Bg,
        alignItems: 'center',
        justifyContent: 'center',
        marginLeft: p.overlap === undefined ? 0 : -p.overlap,
      }}
    >
      <AppText
        allowFontScaling={false}
        style={{
          fontFamily: fontFamilies.display,
          fontSize: size / 2,
          lineHeight: size / 2 + 6,
          color: you ? theme.colors.p1Fg : theme.colors.p2Fg,
        }}
      >
        {initialOf(p.name, fallback)}
      </AppText>
    </View>
  );
}

/** You and the partner, overlapping. */
export function PairAvatars(p: {
  selfName: string | null;
  partnerName: string;
  size?: number;
  /** Overrides the default overlap (the 28 point header pair slides less than the 96 point one). */
  overlap?: number;
}): ReactElement {
  return (
    <View
      testID="pair-avatars"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: 'row', alignSelf: 'flex-start' }}
    >
      <PairAvatar who="you" name={p.selfName} size={p.size} />
      <PairAvatar
        who="partner"
        name={p.partnerName}
        size={p.size}
        overlap={p.overlap ?? AVATAR_OVERLAP}
      />
    </View>
  );
}

/** The partner's tile alone (the Allow screen, before there is a pair). */
export function PartnerAvatar(p: { name: string; size?: number }): ReactElement {
  return (
    <View
      testID="partner-avatar"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ alignSelf: 'flex-start' }}
    >
      <PairAvatar who="partner" name={p.name} size={p.size} />
    </View>
  );
}
