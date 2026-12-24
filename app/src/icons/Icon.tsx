import type { ReactElement } from 'react';
import { useColorScheme } from 'react-native';
import Svg, { Circle, Path, Polyline } from 'react-native-svg';
import { colors } from '../theme/colors.generated';
import { iconData, type IconName } from './icon-data';

export type { IconName } from './icon-data';

export type IconProps = {
  name: IconName;
  size?: number;
  /** Stroke colour. Defaults to the theme's ink for the current colour scheme. */
  color?: string;
  /** Present: the icon is exposed as an image with this name. Absent: it is decorative and hidden. */
  accessibilityLabel?: string;
  testID?: string;
};

const DEFAULT_SIZE = 24;

/**
 * One Lucide icon from the vendored subset (see ISC-LICENSE.txt and icon-data.ts). A 2 unit stroke on a
 * 24 unit grid, round caps and joins; the colour replaces Lucide's `currentColor`. Decorative unless a
 * label is given.
 */
export function Icon({
  name,
  size = DEFAULT_SIZE,
  color,
  accessibilityLabel,
  testID,
}: IconProps): ReactElement {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const stroke = color ?? colors[scheme].ink;
  const labelled = accessibilityLabel !== undefined && accessibilityLabel !== '';
  const a11y = labelled
    ? ({ accessible: true, accessibilityRole: 'image', accessibilityLabel } as const)
    : ({
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants',
      } as const);
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      testID={testID}
      {...a11y}
    >
      {iconData[name].map((shape, i) => {
        if (shape.tag === 'path') return <Path key={i} d={shape.d} />;
        if (shape.tag === 'circle')
          return <Circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} />;
        return <Polyline key={i} points={shape.points} />;
      })}
    </Svg>
  );
}
