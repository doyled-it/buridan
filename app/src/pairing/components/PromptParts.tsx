// Small pieces the Allow, Yes/No and paired screens share: the heading that takes screen reader focus
// when the screen opens (never a button, so a stray double tap cannot answer a prompt) and the
// countdown row.

import { useEffect, useRef, type ReactElement } from 'react';
import { AccessibilityInfo, findNodeHandle, View, type HostInstance } from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Countdown } from './Countdown';

/** A screen heading. Screen reader focus moves here once, when it first appears. */
export function PromptHeading(p: { text: string; testID: string }): ReactElement {
  const ref = useRef<HostInstance>(null);
  useEffect(() => {
    const node = findNodeHandle(ref.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);
  return (
    <View ref={ref} testID={p.testID} accessible accessibilityRole="header">
      <AppText variant="heading">{p.text}</AppText>
    </View>
  );
}

/** The hourglass and the countdown line. The parent ticks `nowMs`. */
export function TimerRow(p: {
  deadlineMs: number;
  nowMs: number;
  label: (mmss: string) => string;
  announceStart: string;
  announceThirty: string;
}): ReactElement {
  const theme = useTheme();
  return (
    <View
      style={{
        alignSelf: 'stretch',
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space[3],
        minHeight: theme.hit,
      }}
    >
      <Icon name="hourglass" size={24} color={theme.colors.ink2} />
      <View style={{ flex: 1 }}>
        <Countdown
          deadlineMs={p.deadlineMs}
          nowMs={p.nowMs}
          label={p.label}
          announceStart={p.announceStart}
          announceThirty={p.announceThirty}
          tone="ink"
          semibold
        />
      </View>
    </View>
  );
}
