import type { ReactElement, ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/theme';

/** Stackyard card: 22 radius, 16 padding, a soft shadow in light and a hairline in dark. */
export function Card(p: {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}): ReactElement {
  const theme = useTheme();
  const dark = theme.scheme === 'dark';
  return (
    <View
      testID={p.testID}
      style={[
        {
          backgroundColor: theme.colors.cardBg,
          borderRadius: theme.radius.card,
          padding: theme.space[4],
          borderWidth: 1,
          borderColor: dark ? theme.colors.line : 'transparent',
          shadowColor: '#1c2a4d',
          shadowOpacity: dark ? 0 : 0.1,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 2 },
          elevation: dark ? 0 : 2,
        },
        p.style,
      ]}
    >
      {p.children}
    </View>
  );
}
