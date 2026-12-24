import type { ReactElement } from 'react';
import { View } from 'react-native';
import { useTheme } from '../../theme/theme';

const CARDS = [0, 1, 2] as const;

/**
 * Three static card outlines for the list while the store reads. Static on purpose: there is no pulse, so
 * reduced motion needs no separate path and nothing runs on a timer. It is hidden from screen readers; the
 * list itself carries the loading label (`COPY.extra.loadingIdeas`).
 */
export function Skeleton(): ReactElement {
  const theme = useTheme();
  return (
    <View
      testID="skeleton"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ gap: theme.space[3] }}
    >
      {CARDS.map((i) => (
        <View
          key={i}
          testID="skeleton-card"
          style={{
            minHeight: 96,
            flexDirection: 'row',
            gap: theme.space[3],
            padding: theme.space[4],
            borderRadius: theme.radius.card,
            borderWidth: 1.5,
            borderStyle: 'dashed',
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.surface,
          }}
        >
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: theme.radius.chip,
              backgroundColor: theme.colors.surface2,
            }}
          />
          <View style={{ flex: 1, gap: theme.space[2], justifyContent: 'center' }}>
            <View
              style={{
                width: '60%',
                height: 14,
                borderRadius: 7,
                backgroundColor: theme.colors.surface2,
              }}
            />
            <View
              style={{
                width: '40%',
                height: 10,
                borderRadius: 5,
                backgroundColor: theme.colors.surface2,
              }}
            />
          </View>
        </View>
      ))}
    </View>
  );
}
