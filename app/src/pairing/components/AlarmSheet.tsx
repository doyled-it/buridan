// The blocking sheet for the loud notices (pairing-screens plan, Task 26; design 7.1). It opens once per
// (device id, code), says what happened in the notice's own words and offers two ways out: "Ask <name>
// first" closes it and leaves the banner, "Leave this list" hands over to the Leave dialog (Task 27) through
// `onLeave`. Neither sends or deletes anything itself. Focus moves to the title when it opens and goes
// back to `returnTo` when it closes (Q6); Android back means "Ask first", the safe choice.

import { useEffect, useRef, type ReactElement, type RefObject } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type HostInstance,
} from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';

export function AlarmSheet(p: {
  /** The notice's words. */
  text: string;
  /** "Ask Sam first". */
  askLabel: string;
  /** "Leave this list". */
  leaveLabel: string;
  onAskFirst: () => void;
  onLeave: () => void;
  /** The node focus goes back to on close (the banner's words). */
  returnTo?: RefObject<HostInstance | null>;
}): ReactElement {
  const theme = useTheme();
  const win = useWindowDimensions();
  const titleRef = useRef<HostInstance>(null);
  const returnTo = p.returnTo;

  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
    return () => {
      const back = findNodeHandle(returnTo?.current ?? null);
      if (typeof back === 'number') AccessibilityInfo.setAccessibilityFocus(back);
    };
  }, [returnTo]);

  return (
    <Modal
      transparent
      animationType="none"
      statusBarTranslucent
      visible
      onRequestClose={p.onAskFirst}
    >
      <View
        style={[
          StyleSheet.absoluteFill,
          { justifyContent: 'center', padding: theme.space[4], backgroundColor: 'rgba(0,0,0,0.5)' },
        ]}
      >
        <View
          testID="alarm-sheet"
          role="alertdialog"
          accessibilityViewIsModal
          accessibilityLabel={COPY.extra.alarmTitle}
          onAccessibilityEscape={p.onAskFirst}
          style={{
            maxHeight: win.height * 0.9,
            gap: theme.space[3],
            padding: theme.space[4],
            borderRadius: theme.radius.card,
            backgroundColor: theme.colors.cardBg,
            borderWidth: 1,
            borderColor: theme.colors.line,
          }}
        >
          <View
            ref={titleRef}
            testID="alarm-title"
            accessible
            accessibilityRole="header"
            style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
          >
            <Icon name="triangle-alert" size={24} color={theme.colors.cut} />
            <View style={{ flex: 1 }}>
              <AppText variant="title">{COPY.extra.alarmTitle}</AppText>
            </View>
          </View>
          <ScrollView>
            <AppText>{p.text}</AppText>
          </ScrollView>
          <Button
            label={p.askLabel}
            variant="primary"
            onPress={p.onAskFirst}
            testID="alarm-ask-first"
          />
          <Button
            label={p.leaveLabel}
            variant="secondary"
            onPress={p.onLeave}
            testID="alarm-leave"
          />
        </View>
      </View>
    </Modal>
  );
}
