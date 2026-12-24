// The "Change kind" panel of the edit form (ideas-screens design 6.4): the other kinds as a radio
// group, the line about the partner's reaction, then the confirm button. The line comes before the
// button, so the person reads what is lost before choosing to lose it. Kind is immutable, so
// confirming makes a new idea and deletes this one; the route does that.

import type { ReactElement, Ref } from 'react';
import { View, type HostInstance } from 'react-native';
import type { Kind } from '@buridan/core';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { COPY } from '../copy';
import { KIND_LABEL } from '../display';

export function ChangeKindPanel(p: {
  kinds: readonly Kind[];
  chosen: Kind | null;
  busy: boolean;
  onChoose: (kind: Kind) => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** The heading's node, where the route moves screen reader focus when the panel opens (Q6). */
  headingRef: Ref<HostInstance>;
}): ReactElement {
  const theme = useTheme();
  return (
    <View
      testID="change-kind-panel"
      style={{
        gap: theme.space[3],
        padding: theme.space[4],
        borderRadius: theme.radius.field,
        borderWidth: 1.5,
        borderColor: theme.colors.edge,
        backgroundColor: theme.colors.surface,
      }}
    >
      <View ref={p.headingRef} accessible accessibilityRole="header">
        <AppText style={{ fontFamily: fontFamilies.bodyBold }}>
          {COPY.extra.changeKindChoose}
        </AppText>
      </View>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={COPY.extra.changeKindChoose}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
      >
        {p.kinds.map((kind) => (
          <Chip
            key={kind}
            role="radio"
            label={KIND_LABEL[kind]}
            selected={p.chosen === kind}
            minHeight={48}
            onPress={() => p.onChoose(kind)}
            testID={`change-kind-${kind}`}
          />
        ))}
      </View>
      <AppText tone="ink2" testID="change-kind-line">
        {COPY.form.changeKindHint}
      </AppText>
      <Button
        label={
          p.chosen === null
            ? COPY.form.changeKind
            : COPY.extra.changeKindConfirm(KIND_LABEL[p.chosen])
        }
        disabled={p.chosen === null}
        loading={p.busy}
        onPress={p.onConfirm}
        testID="change-kind-confirm"
      />
      <Button
        label={COPY.extra.changeKindCancel}
        variant="quiet"
        disabled={p.busy}
        onPress={p.onCancel}
        testID="change-kind-cancel"
      />
    </View>
  );
}
