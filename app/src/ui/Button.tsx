import { useState, type ReactElement, type Ref } from 'react';
import {
  ActivityIndicator,
  Pressable,
  View,
  type HostInstance,
  type ViewStyle,
} from 'react-native';
import { Icon, type IconName } from '../icons/Icon';
import { fontFamilies } from '../theme/fonts';
import { AppText } from '../theme/AppText';
import { useTheme } from '../theme/theme';
import { primaryHeight } from '../theme/tokens';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'destructive';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: IconName;
  disabled?: boolean;
  /** Replaces the label with an indicator, keeps the accessible name and ignores presses. */
  loading?: boolean;
  /** Called instead of `onPress` while disabled, so a screen can say why (for example "Give it a name"). */
  onDisabledPress?: () => void;
  /** Raises the touch height above the platform hit size. */
  minHeight?: number;
  /** The pressable's native node, for a screen that moves accessibility focus to or back to the button. */
  buttonRef?: Ref<HostInstance>;
  testID?: string;
};

/**
 * Stackyard button: a pill, 56 tall when primary and at least the platform hit size otherwise. A disabled
 * button stays focusable for a screen reader and reports `disabled`; a loading one reports `busy`.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  disabled = false,
  loading = false,
  onDisabledPress,
  minHeight,
  buttonRef,
  testID,
}: ButtonProps): ReactElement {
  const theme = useTheme();
  const { colors } = theme;
  const [focused, setFocused] = useState(false);

  let background = 'transparent';
  let foreground: string = colors.ink;
  let borderColor = 'transparent';
  if (variant === 'primary') {
    background = colors.accent;
    foreground = colors.onAccent;
  } else if (variant === 'secondary') {
    borderColor = colors.edge;
  } else if (variant === 'quiet') {
    foreground = colors.accentText;
  } else {
    foreground = colors.cut;
    borderColor = colors.cut;
  }
  if (disabled) {
    foreground = colors.ink2;
    if (variant === 'primary') background = colors.surface2;
    if (borderColor !== 'transparent') borderColor = colors.line;
  }

  const base: ViewStyle = {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space[3],
    minHeight: Math.max(variant === 'primary' ? primaryHeight : theme.hit, minHeight ?? 0),
    paddingHorizontal: theme.space[5],
    paddingVertical: theme.space[2],
    borderRadius: theme.radius.full,
    borderWidth: 1.5,
    borderColor,
    backgroundColor: background,
  };

  const handlePress = (): void => {
    if (loading) return;
    if (disabled) {
      onDisabledPress?.();
      return;
    }
    onPress();
  };

  return (
    <Pressable
      ref={buttonRef}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy: loading }}
      onPress={handlePress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        base,
        pressed && !loading
          ? {
              opacity: 0.75,
              backgroundColor: variant === 'primary' && !disabled ? background : colors.surface2,
            }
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
      {loading ? (
        <ActivityIndicator color={foreground} />
      ) : (
        <>
          {icon !== undefined ? <Icon name={icon} size={22} color={foreground} /> : null}
          <View style={{ flexShrink: 1 }}>
            <AppText
              style={{
                color: foreground,
                fontFamily: fontFamilies.bodyBold,
                textAlign: 'center',
              }}
            >
              {label}
            </AppText>
          </View>
        </>
      )}
    </Pressable>
  );
}
