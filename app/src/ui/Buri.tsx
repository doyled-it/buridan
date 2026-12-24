import type { ReactElement } from 'react';
import { useColorScheme } from 'react-native';
import Svg, { ClipPath, Defs, Ellipse, G, Path, Rect } from 'react-native-svg';
import { colors } from '../theme/colors.generated';

export type BuriPose = 'empty' | 'mark';

export type BuriProps = {
  pose: BuriPose;
  /** Width in dp. Buri is never drawn below 32 (docs/design/README.md: it stops reading as a donkey). */
  size: number;
  /** Present: exposed as an image with this name. Absent: decorative and hidden. */
  accessibilityLabel?: string;
};

/** The smallest size at which the donkey still reads (docs/design/README.md). Smaller requests are raised to it. */
export const BURI_MIN_SIZE = 32;

// Source art: docs/design/mascot/buridan-empty.svg (viewBox 360 by 240) and buridan-mark.svg (200 by 200),
// ported shape for shape (the mane is one path, forelock bridge included; a test pins it to the SVG). Every fill comes from the generated Stackyard `m*` colour tokens for the current
// scheme. Two source variables are not plain colours and are fixed here, matching stackyard.css:
//   --m-line / --m-sw: none and 0 in Stackyard, so no outline is drawn.
//   --m-ground (an alpha colour the generator skips): the ground shadow is GROUND colour at GROUND_OPACITY,
//   the colour and alpha of stackyard-light.css (oklch 0.3 0.04 262 at 0.08) and stackyard-dark.css (black at 0.25).
const GROUND = { light: '#232e42', dark: '#000000' } as const;
const GROUND_OPACITY = { light: 0.08, dark: 0.25 } as const;

type Palette = (typeof colors)['light'];

function Head({ c, pose }: { c: Palette; pose: BuriPose }): ReactElement {
  if (pose === 'mark') {
    return (
      <>
        <Path
          d="M158 84 C144 78 128 86 114 102 C102 110 90 116 86 126 C84 138 92 146 106 144 C120 142 132 138 142 128 C154 118 162 104 162 92 Z"
          fill={c.mBody}
        />
        <Ellipse
          cx={101}
          cy={134}
          rx={20}
          ry={13}
          transform="rotate(-12 101 134)"
          fill={c.mMuzzle}
        />
        <Ellipse cx={91} cy={132} rx={10.5} ry={9.5} fill={c.mNose} />
        <Path
          d="M98 144 Q106 146 114 142"
          fill="none"
          stroke={c.mInk}
          strokeWidth={3.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    );
  }
  return (
    <>
      <Path
        d="M158 84 C144 78 128 86 114 102 C102 110 90 116 86 126 C84 138 92 146 106 144 C120 142 132 138 142 128 C154 118 162 104 162 92 Z"
        fill={c.mBody}
      />
      <Ellipse cx={101} cy={134} rx={20} ry={13} transform="rotate(-12 101 134)" fill={c.mMuzzle} />
      <Ellipse cx={91} cy={132} rx={9} ry={8} fill={c.mNose} />
      <Ellipse cx={88.5} cy={130.5} rx={1.8} ry={2.6} fill={c.mMuzzle} opacity={0.55} />
      <Path
        d="M98 144 Q106 146 114 142"
        fill="none"
        stroke={c.mInk}
        strokeWidth={2.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M121 98 Q129 106 137 98"
        fill="none"
        stroke={c.mInk}
        strokeWidth={3.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  );
}

function Ear({ c, pose }: { c: Palette; pose: BuriPose }): ReactElement {
  const rotate = pose === 'mark' ? 'rotate(-8 150 88)' : 'rotate(-52 150 88)';
  return (
    <>
      <G transform={rotate}>
        <Ellipse cx={148} cy={48} rx={13} ry={40} fill={c.mBody} />
        <Ellipse cx={148} cy={52} rx={6.5} ry={29} fill={c.mInner} />
      </G>
      <Path d="M152 82 L146 68 L156 74 L158 62 L164 78 Z" fill={c.mMane} />
    </>
  );
}

function Empty({ c, scheme }: { c: Palette; scheme: 'light' | 'dark' }): ReactElement {
  const legBody = (x: number, opacity?: number) => (
    <>
      <Rect x={x} y={186} width={14} height={28} rx={6} fill={c.mBody} opacity={opacity} />
      <Rect x={x} y={205} width={14} height={9} rx={4} fill={c.mMane} />
    </>
  );
  const haystack = (d: string) => (
    <Path
      d={d}
      fill="none"
      stroke={c.mInk2}
      strokeWidth={3}
      strokeDasharray="2 8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
  return (
    <>
      <Ellipse
        cx={180}
        cy={216}
        rx={160}
        ry={8}
        fill={GROUND[scheme]}
        opacity={GROUND_OPACITY[scheme]}
      />
      {haystack('M2 212 C4.52 162.5 20.48 122 44 122 C67.52 122 83.48 162.5 86 212 Z')}
      {haystack('M274 212 C276.52 162.5 292.48 122 316 122 C339.52 122 355.48 162.5 358 212 Z')}
      {legBody(222, 0.8)}
      {legBody(160, 0.8)}
      <Path
        d="M254 150 C268 158 270 182 263 198"
        fill="none"
        stroke={c.mMane}
        strokeWidth={5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Ellipse cx={263} cy={201} rx={5.5} ry={9} fill={c.mMane} />
      <Path
        d="M130 164 C128 142 150 134 192 134 C236 134 258 144 258 170 C258 192 248 200 238 200 L150 200 C138 200 131 186 130 164 Z"
        fill={c.mBody}
      />
      <Ellipse cx={190} cy={190} rx={44} ry={9} fill={c.mMuzzle} opacity={0.5} />
      {legBody(238)}
      {legBody(144)}
      <Path
        d="M130 176 C124 146 126 122 136 102 L162 86 C172 108 184 124 198 134 L194 182 Z"
        fill={c.mBody}
      />
      <Path
        d="M141.2 89 L141.3 76.2 L146.9 71.5 L150.7 84.1 L154.8 75.8 L160 84 L166 74 L166 88 L175 82 L173 96 L183 92 L181 106 L191 104 L189 118 L199 118 L197 132 L192 130 C182 122 170 108 160 84 L153 92 Z"
        fill={c.mMane}
      />
      <G transform="rotate(-38 150 110)">
        <G transform="rotate(-36 156 88)" opacity={0.9}>
          <Ellipse cx={160} cy={52} rx={11} ry={36} fill={c.mBody} />
          <Ellipse cx={160} cy={56} rx={5} ry={26} fill={c.mInner} />
        </G>
        <Head c={c} pose="empty" />
        <Ear c={c} pose="empty" />
      </G>
    </>
  );
}

function Mark({ c }: { c: Palette }): ReactElement {
  const mound = (d: string) => <Path d={d} fill={c.mHay} />;
  return (
    <>
      <Defs>
        <ClipPath id="buri-mark-clip">
          <Rect width={200} height={200} rx={44} />
        </ClipPath>
      </Defs>
      <G clipPath="url(#buri-mark-clip)">
        <Rect width={200} height={200} fill={c.mTile} />
        {mound('M-4 204 L-4 176 C4 162 26 162 38 178 L46 204 Z')}
        {mound('M204 204 L204 176 C196 162 174 162 162 178 L154 204 Z')}
        <G transform="translate(-49 0) scale(1.15)">
          <Path d="M134 108 L162 90 C172 112 186 130 200 138 L200 200 L128 200 Z" fill={c.mBody} />
          <Path
            d="M160 86 L168 76 L168 90 L178 84 L176 100 L188 96 L186 112 L198 110 L198 130 C182 124 168 108 160 86 Z"
            fill={c.mMane}
          />
          <G>
            <G transform="rotate(20 156 88)" opacity={0.9}>
              <Ellipse cx={160} cy={52} rx={11} ry={36} fill={c.mBody} />
            </G>
            <Head c={c} pose="mark" />
            <Ellipse cx={127.5} cy={100} rx={6.2} ry={6.2} fill={c.mInk} />
            <Ear c={c} pose="mark" />
          </G>
        </G>
      </G>
    </>
  );
}

/**
 * The Buridan donkey, as SVG (never a bitmap; research 07). `empty` is the sleepy donkey between two
 * haystack outlines (empty states); `mark` is the app-icon tile. Native SVG views hold no timers and are
 * released with the component, so there is nothing to free on unmount.
 */
export function Buri({ pose, size, accessibilityLabel }: BuriProps): ReactElement {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const c = colors[scheme];
  const width = Math.max(size, BURI_MIN_SIZE);
  const [vbW, vbH] = pose === 'empty' ? [360, 240] : [200, 200];
  const height = (width * vbH) / vbW;
  const labelled = accessibilityLabel !== undefined && accessibilityLabel !== '';
  const a11y = labelled
    ? ({ accessible: true, accessibilityRole: 'image', accessibilityLabel } as const)
    : ({
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants',
      } as const);
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${vbW} ${vbH}`} {...a11y}>
      {pose === 'empty' ? <Empty c={c} scheme={scheme} /> : <Mark c={c} />}
    </Svg>
  );
}
