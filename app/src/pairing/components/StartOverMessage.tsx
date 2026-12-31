// The body of the start-over screens, shared by the inviter's and the joiner's (design 7.3): a warning
// icon and one sentence, and, for a joiner whose welcome was rejected, a small "Details" line that
// opens the specific check that failed (for a support conversation). Screen reader focus moves to
// the sentence once, when the screen first appears. The sentence is made by `failureText`; this file
// adds no words of its own except `COPY.startOver.details`.

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Pressable,
  View,
  type HostInstance,
} from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';

export function StartOverMessage(p: {
  text: string;
  /** The welcome check that failed. Present only for `welcome_rejected` on the joiner. */
  details?: string;
}): ReactElement {
  const theme = useTheme();
  const ref = useRef<HostInstance | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const node = findNodeHandle(ref.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);

  return (
    <View style={{ alignSelf: 'stretch', gap: theme.space[3], paddingTop: theme.space[4] }}>
      <View
        ref={ref}
        testID="startover-message"
        accessible
        style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'flex-start' }}
      >
        <View style={{ paddingTop: 2 }}>
          <Icon name="triangle-alert" size={20} color={theme.colors.cut} />
        </View>
        <View style={{ flex: 1 }}>
          <AppText>{p.text}</AppText>
        </View>
      </View>
      {p.details === undefined ? null : (
        <View style={{ gap: theme.space[1] }}>
          <Pressable
            testID="startover-details"
            accessibilityRole="button"
            accessibilityLabel={COPY.startOver.details}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen((o) => !o)}
            style={({ pressed }) => ({
              alignSelf: 'flex-start',
              minHeight: theme.hit,
              justifyContent: 'center',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <AppText variant="small" tone="ink2" style={{ textDecorationLine: 'underline' }}>
              {COPY.startOver.details}
            </AppText>
          </Pressable>
          {open ? (
            <AppText variant="small" tone="ink2" selectable testID="startover-details-text">
              {p.details}
            </AppText>
          ) : null}
        </View>
      )}
    </View>
  );
}
