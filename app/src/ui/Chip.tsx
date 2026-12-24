import { useState, type ReactElement } from 'react';
import { Platform, Pressable, View, type ViewStyle } from 'react-native';
import { Icon, type IconName } from '../icons/Icon';
import { AppText } from '../theme/AppText';
import { fontFamilies } from '../theme/fonts';
import { useTheme } from '../theme/theme';

export type ChipRole = 'radio' | 'checkbox' | 'button' | 'text';

export type ChipProps = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  role?: ChipRole;
  /** Shown when the chip is not selected; a selected chip shows the check instead. */
  icon?: IconName;
  disabled?: boolean;
  dashed?: boolean;
  /** Raises the touch height above the platform hit size (a filter row asks for 48 on every platform). */
  minHeight?: number;
  /** Tighter side padding and icon gap, so a row of six chips fits one line on a phone at default text. */
  compact?: boolean;
  testID?: string;
};

/**
 * Stackyard chip. Selected means the Hay fill (`chipSel`) plus a check icon plus a heavier weight, never
 * the fill alone. `radio` and `checkbox` expose `checked`; `text` is a read-only tag and not pressable.
 */
export function Chip({
  label,
  selected = false,
  onPress,
  role = 'button',
  icon,
  disabled = false,
  dashed = false,
  minHeight,
  compact = false,
  testID,
}: ChipProps): ReactElement {
  const theme = useTheme();
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  const checkable = role === 'radio' || role === 'checkbox';
  const textColor = dashed && !selected ? colors.accentText : colors.ink;
  const checkId = testID !== undefined ? `${testID}-check` : undefined;

  const content = (
    <>
      {selected && role !== 'text' ? (
        <Icon name="check" size={16} color={colors.ink} testID={checkId} />
      ) : icon !== undefined ? (
        <Icon name={icon} size={16} color={textColor} />
      ) : null}
      <View style={{ flexShrink: 1 }}>
        <AppText
          variant="small"
          style={{
            color: textColor,
            fontFamily: selected ? fontFamilies.bodyBold : fontFamilies.bodyMedium,
          }}
        >
          {label}
        </AppText>
      </View>
    </>
  );

  if (role === 'text') {
    return (
      <View
        testID={testID}
        style={{
          alignSelf: 'flex-start',
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[1],
          minHeight: 28,
          paddingHorizontal: 10,
          paddingVertical: theme.space[1],
          borderRadius: theme.radius.chip,
          backgroundColor: colors.surface2,
        }}
      >
        {content}
      </View>
    );
  }

  const base: ViewStyle = {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: compact ? theme.space[1] : theme.space[2],
    minHeight: Math.max(theme.hit, minHeight ?? 0),
    paddingHorizontal: compact ? 9 : 14,
    paddingVertical: theme.space[1],
    borderRadius: Platform.OS === 'ios' ? theme.radius.full : theme.radius.chip,
    borderWidth: 1.5,
    borderStyle: dashed ? 'dashed' : 'solid',
    borderColor: selected ? colors.accentText : colors.edge,
    backgroundColor: selected ? colors.chipSel : colors.surface,
    opacity: disabled ? 0.55 : 1,
  };

  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={checkable ? { checked: selected, disabled } : { selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        base,
        pressed
          ? { backgroundColor: selected ? colors.chipSel : colors.surface2, opacity: 0.75 }
          : null,
        // Keyboard and switch focus only; touch shows the pressed style.
        focused
          ? {
              outlineWidth: 3,
              outlineOffset: 2,
              outlineColor: colors.accentText,
              outlineStyle: 'solid',
            }
          : { outlineWidth: 0 },
      ]}
    >
      {content}
    </Pressable>
  );
}
