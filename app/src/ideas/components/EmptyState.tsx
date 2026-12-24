import type { ReactElement } from 'react';
import { View } from 'react-native';
import { Buri } from '../../ui/Buri';
import { Button } from '../../ui/Button';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';

export type EmptyStateProps = {
  variant: 'empty' | 'no_results';
  /** The sentence from `describeNoResults`, shown by the no_results variant. */
  noResultsText?: string;
  onAdd?: () => void;
  onBrowseStarter?: () => void;
  onClear?: () => void;
  /** `capabilities().canAdd`: the add and starter buttons show only when it is true. */
  canAdd: boolean;
  /**
   * Starter cards remain (the same check as the toolbar link). The Browse starter ideas button shows
   * only while this is true, so it never leads to the "that is all 40" end screen.
   */
  starterLeft: boolean;
};

const noop = (): void => undefined;

/**
 * The two "nothing to show" states of the list. Never shown while the list loads; the screen shows the
 * Skeleton for that. The empty variant points at the next step (add, or browse starters) and hides both
 * actions when the copy is read-only, and the starter action once no starter card is left. The no_results variant names the filter and offers Clear filters.
 */
export function EmptyState({
  variant,
  noResultsText,
  onAdd,
  onBrowseStarter,
  onClear,
  canAdd,
  starterLeft,
}: EmptyStateProps): ReactElement {
  const theme = useTheme();
  if (variant === 'no_results') {
    return (
      <View
        testID="empty-no-results"
        style={{ gap: theme.space[3], paddingVertical: theme.space[5], alignItems: 'flex-start' }}
      >
        <AppText>{noResultsText ?? ''}</AppText>
        <Button variant="quiet" label={COPY.clearFilters} onPress={onClear ?? noop} />
      </View>
    );
  }
  return (
    <View
      testID="empty-list"
      style={{ gap: theme.space[4], paddingVertical: theme.space[5], alignItems: 'flex-start' }}
    >
      <Buri pose="empty" size={220} />
      <AppText variant="heading" accessibilityRole="header">
        {COPY.empty.title}
      </AppText>
      <AppText tone="ink2">{COPY.empty.body}</AppText>
      {canAdd ? (
        <View style={{ alignSelf: 'stretch', gap: theme.space[2] }}>
          <Button icon="plus" label={COPY.extra.addIdea} onPress={onAdd ?? noop} />
          {starterLeft ? (
            <Button
              variant="quiet"
              icon="sparkles"
              label={COPY.empty.browseStarter}
              onPress={onBrowseStarter ?? noop}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
