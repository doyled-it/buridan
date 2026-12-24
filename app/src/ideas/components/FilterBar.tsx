import type { ReactElement } from 'react';
import { Platform, View } from 'react-native';
import { KINDS } from '@buridan/core';
import type { Kind } from '@buridan/core';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';
import { KIND_LABEL } from '../display';

/** The filter chips need 48 dp targets on both platforms (design 6.3, Q8). */
const TARGET = 48;

export type FilterBarProps = {
  kind: Kind | null;
  onKind: (k: Kind | null) => void;
  labelCount: number;
  onOpenLabels: () => void;
  anyFilter: boolean;
  onClear: () => void;
};

/**
 * Kind radio group (All plus the four kinds), the Labels chip and a Clear filters action. The row wraps,
 * so at large text the chips drop to a second line and nothing scrolls sideways. A checked kind shows the
 * Chip's check icon as well as its fill; pressing the checked kind does nothing (All clears the kind).
 */
export function FilterBar({
  kind,
  onKind,
  labelCount,
  onOpenLabels,
  anyFilter,
  onClear,
}: FilterBarProps): ReactElement {
  const theme = useTheme();
  // The five kinds and Labels are six chips; on iOS (wider chips, round ends) they only fit one line at
  // default text with tighter padding and gap and no tag icon on Labels (its text stays). Measured on an
  // iPhone 17 Pro the row was about 30 pt too wide without these. Android fits as is. Large text still wraps.
  const compact = Platform.OS === 'ios';
  const gap = compact ? theme.space[1] : theme.space[2];
  const options: { id: string; value: Kind | null; label: string }[] = [
    { id: 'all', value: null, label: COPY.extra.allKinds },
    ...KINDS.map((k) => ({ id: k, value: k as Kind | null, label: KIND_LABEL[k] })),
  ];
  const labelsName =
    labelCount > 0 ? COPY.extra.labelsFilterSelected(labelCount) : COPY.extra.labelsFilter;

  return (
    <View
      testID="filter-bar-row"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap,
      }}
    >
      <View
        testID="kind-group"
        accessibilityRole="radiogroup"
        accessibilityLabel={COPY.extra.kindFilter}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}
      >
        {options.map((o) => {
          const selected = o.value === kind;
          return (
            <Chip
              key={o.id}
              testID={`kind-${o.id}`}
              role="radio"
              label={o.label}
              selected={selected}
              minHeight={TARGET}
              compact={compact}
              onPress={() => {
                if (!selected) onKind(o.value);
              }}
            />
          );
        })}
      </View>
      <Chip
        testID="filter-labels"
        role="button"
        icon={compact ? undefined : 'tag'}
        label={labelsName}
        selected={labelCount > 0}
        minHeight={TARGET}
        compact={compact}
        onPress={onOpenLabels}
      />
      {anyFilter ? (
        <Button variant="quiet" label={COPY.clearFilters} minHeight={TARGET} onPress={onClear} />
      ) : null}
    </View>
  );
}
