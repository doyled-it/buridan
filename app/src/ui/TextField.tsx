import { forwardRef, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Platform,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from 'react-native';
import { Icon } from '../icons/Icon';
import { AppText } from '../theme/AppText';
import { fontFamilies } from '../theme/fonts';
import { useTheme } from '../theme/theme';

export type TextFieldProps = {
  label: string;
  value: string;
  onChangeText: (t: string) => void;
  error?: string;
  hint?: string;
  multiline?: boolean;
  /**
   * With `multiline`: a one-line-high input that wraps and grows with its text (a name), where Return
   * dismisses the keyboard instead of adding a line.
   */
  compact?: boolean;
  /** Limit in code points (not UTF-16 units). Input past it is trimmed and not taken. */
  maxCodePoints?: number;
  onFocus?: TextInputProps['onFocus'];
  autoFocus?: boolean;
  /** Shows the text and takes no input (a read-only copy). */
  readOnly?: boolean;
  testID?: string;
};

/** Trims `text` to `max` code points. Counts with Array.from so an emoji or a ZWJ part is one unit per code point. */
function clampCodePoints(text: string, max: number | undefined): string {
  if (max === undefined) return text;
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join('') : text;
}

/**
 * Labelled text field. The visible label is hidden from the accessibility tree because the input carries it
 * as its accessible name; an error is words plus an icon, read as the hint and announced politely when it
 * appears. Heights are minimums so the label and text grow at large type.
 */
export const TextField = forwardRef<TextInputInstance, TextFieldProps>(function TextField(p, ref) {
  const theme = useTheme();
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  const hasError = p.error !== undefined && p.error !== '';
  const note = hasError ? p.error : p.hint;
  const lastAnnounced = useRef(p.error);
  // iOS ignores accessibilityLiveRegion, so VoiceOver is told by hand when an error appears or changes
  // while the field is mounted. An error already present at mount is not announced (the screen opening
  // is noisy enough; focusing the field reads it as the hint). Android keeps the live region only, so it
  // is not read twice.
  useEffect(() => {
    if (lastAnnounced.current === p.error) return;
    lastAnnounced.current = p.error;
    if (Platform.OS === 'ios' && p.error !== undefined && p.error !== '') {
      AccessibilityInfo.announceForAccessibility(p.error);
    }
  }, [p.error]);
  const errorIconId = p.testID !== undefined ? `${p.testID}-error-icon` : undefined;

  return (
    <View style={{ gap: theme.space[2] }}>
      <AppText
        variant="small"
        style={{ fontFamily: fontFamilies.bodyBold }}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        {p.label}
      </AppText>
      <TextInput
        ref={ref}
        testID={p.testID}
        value={p.value}
        onChangeText={(t) => p.onChangeText(clampCodePoints(t, p.maxCodePoints))}
        multiline={p.multiline}
        submitBehavior={p.multiline === true && p.compact === true ? 'blurAndSubmit' : undefined}
        returnKeyType={p.multiline === true && p.compact === true ? 'done' : undefined}
        autoFocus={p.autoFocus}
        editable={p.readOnly !== true}
        accessibilityState={p.readOnly === true ? { disabled: true } : undefined}
        accessibilityLabel={p.label}
        accessibilityHint={note}
        placeholderTextColor={colors.ink2}
        onFocus={(e) => {
          setFocused(true);
          p.onFocus?.(e);
        }}
        onBlur={() => setFocused(false)}
        style={{
          minHeight: p.multiline === true && p.compact !== true ? 120 : 52,
          paddingHorizontal: 14,
          paddingVertical: theme.space[3],
          borderRadius: theme.radius.field,
          borderWidth: 1.5,
          borderColor: hasError ? colors.cut : focused ? colors.accentText : colors.edge,
          backgroundColor: colors.surface,
          color: colors.ink,
          fontFamily: fontFamilies.body,
          fontSize: theme.typeScale.md,
          textAlignVertical: p.multiline === true ? 'top' : 'center',
          // Shown whenever the input has focus, by touch or keyboard.
          outlineWidth: focused ? 3 : 0,
          outlineOffset: 0,
          outlineColor: `${colors.accentText}40`,
          outlineStyle: 'solid',
        }}
      />
      {hasError ? (
        <View
          accessibilityLiveRegion="polite"
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[2] }}
        >
          <View style={{ paddingTop: 2 }}>
            <Icon name="triangle-alert" size={18} color={colors.cut} testID={errorIconId} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText
              variant="caption"
              style={{ color: colors.cut, fontFamily: fontFamilies.bodySemi }}
            >
              {p.error}
            </AppText>
          </View>
        </View>
      ) : p.hint !== undefined ? (
        <AppText variant="caption" tone="ink2">
          {p.hint}
        </AppText>
      ) : null}
    </View>
  );
});
