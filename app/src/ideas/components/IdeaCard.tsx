import { memo, useRef, type ReactElement } from 'react';
import { Pressable, View, type AccessibilityActionEvent, type HostInstance } from 'react-native';
import { Icon, type IconName } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useLargeText, useTheme } from '../../theme/theme';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import type { Kind } from '@buridan/core';
import { cardA11yLabel, cardChips, type ChipSpec } from '../card-model';
import { COPY, addedBy } from '../copy';
import type { IdeaRow } from '../derive';
import { reactionButton } from '../reaction-model';
import { measureAnchor, ReactionButton, type Anchor } from './ReactionButton';

export const KIND_ICON: Record<Kind, IconName> = {
  eat: 'utensils-crossed',
  do: 'footprints',
  watch: 'clapperboard',
  chore: 'brush-cleaning',
};

export interface CardModel {
  chips: { kind: ChipSpec[]; labels: ChipSpec[]; overflow: number };
  a11yLabel: string;
  byline: string | null;
}

// One entry per idea: the chips are rebuilt only when the row's stamp changes. The stamp covers
// everything the chips read (fields, label names, last done), so a card that re-renders for another
// reason (a new partner name, text size) reuses them.
const chipCache = new Map<string, { stamp: string; chips: CardModel['chips'] }>();

/** Forgets every memoised chip set. Tests that reuse idea ids across sessions call it between cases. */
export function resetCardModelCache(): void {
  chipCache.clear();
}

/** What the card shows, derived from a row. `cardChips` runs once per row stamp. */
export function cardModelFor(row: IdeaRow, partnerName: string | null): CardModel {
  const hit = chipCache.get(row.id);
  let chips: CardModel['chips'];
  if (hit !== undefined && hit.stamp === row.stamp) {
    chips = hit.chips;
  } else {
    chips = cardChips(row.view, row.lastDone, row.labelNames);
    chipCache.set(row.id, { stamp: row.stamp, chips });
  }
  const byline =
    row.addedByPartner && partnerName !== null && partnerName !== '' ? addedBy(partnerName) : null;
  const a11yLabel = cardA11yLabel({
    view: row.view,
    chips: [...chips.kind, ...chips.labels],
    mine: row.mine,
    bothLove: row.bothLove,
    byline,
  });
  return { chips, a11yLabel, byline };
}

export type IdeaCardProps = {
  row: IdeaRow;
  /** From `capabilities`: the card opens the edit route. */
  canEdit: boolean;
  /** The reaction button and its action. */
  canReact: boolean;
  /** The delete action. */
  canDelete: boolean;
  partnerName: string | null;
  /** A short status line under the chips, such as "Checking that this saved". Read with the card. */
  caption?: string;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onReact: (id: string, anchor: Anchor, origin: HostInstance | null) => void;
  onOverflow: (id: string) => void;
};

function firstLetter(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? '' : first.toLocaleUpperCase();
}

function BothLoveBadge(): ReactElement {
  const { colors, space } = useTheme();
  return (
    <View
      testID="both-love-badge"
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingVertical: space[1],
        paddingLeft: 8,
        paddingRight: 10,
        borderRadius: 999,
        backgroundColor: colors.hay,
      }}
    >
      <Icon name="heart" size={14} color={colors.onHay} />
      <AppText variant="caption" style={{ color: colors.onHay, fontFamily: fontFamilies.bodyBold }}>
        {COPY.bothLove}
      </AppText>
    </View>
  );
}

function Byline({ text, partnerName }: { text: string; partnerName: string }): ReactElement {
  const { colors } = useTheme();
  return (
    <View
      testID="byline"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 7,
          backgroundColor: colors.p2Bg,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <AppText
          variant="caption"
          maxFontSizeMultiplier={1.3}
          style={{ color: colors.p2Fg, fontFamily: fontFamilies.bodyBold, lineHeight: 16 }}
        >
          {firstLetter(partnerName)}
        </AppText>
      </View>
      <AppText
        variant="caption"
        tone="ink2"
        style={{ fontFamily: fontFamilies.bodySemi, flexShrink: 1 }}
      >
        {text}
      </AppText>
    </View>
  );
}

function IdeaCardImpl({
  row,
  canEdit,
  canReact,
  canDelete,
  partnerName,
  caption,
  onEdit,
  onDelete,
  onReact,
  onOverflow,
}: IdeaCardProps): ReactElement {
  const theme = useTheme();
  const { colors, space } = theme;
  const large = useLargeText();
  const cardRef = useRef<HostInstance>(null);
  const model = cardModelFor(row, partnerName);
  const { chips } = model;
  const rawName = row.view.fields['name'];
  const name = typeof rawName === 'string' ? rawName : '';
  const reaction = reactionButton(row.mine);
  const actions: { name: string; label: string }[] = [];
  if (canEdit) actions.push({ name: 'edit', label: COPY.extra.edit });
  if (canDelete) actions.push({ name: 'delete', label: COPY.extra.delete });
  if (canReact) actions.push({ name: 'react', label: COPY.reactionText.react });

  const reactFromAction = (): void => {
    // The screen reader has no button to point at, so the popover anchors to the whole card.
    measureAnchor(cardRef.current, (anchor) => onReact(row.id, anchor, cardRef.current));
  };

  const onAction = (event: AccessibilityActionEvent): void => {
    switch (event.nativeEvent.actionName) {
      case 'edit':
        if (canEdit) onEdit(row.id);
        break;
      case 'delete':
        if (canDelete) onDelete(row.id);
        break;
      case 'react':
        if (canReact) reactFromAction();
        break;
    }
  };

  const tags = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2], alignItems: 'center' }}>
      {chips.kind.map((c) => (
        <Chip key={c.key} role="text" label={c.text} />
      ))}
      {chips.labels.map((c) => (
        <Chip key={c.key} role="text" icon="tag" label={c.text} />
      ))}
      {chips.overflow > 0 ? (
        <Chip
          role={canEdit ? 'button' : 'text'}
          label={`+${chips.overflow}`}
          onPress={() => onOverflow(row.id)}
        />
      ) : null}
    </View>
  );

  return (
    <Card style={{ paddingVertical: 14 }} testID={`idea-card-${row.id}`}>
      <Pressable
        ref={cardRef}
        accessible
        accessibilityRole={canEdit ? 'button' : undefined}
        accessibilityLabel={
          caption === undefined ? model.a11yLabel : `${model.a11yLabel}. ${caption}`
        }
        accessibilityActions={actions.length > 0 ? actions : undefined}
        onAccessibilityAction={onAction}
        disabled={!canEdit}
        onPress={() => onEdit(row.id)}
        style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1, gap: 10 })}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space[3] }}>
          {large ? null : (
            <View
              testID="kind-tile"
              style={{
                width: 44,
                height: 44,
                borderRadius: 12,
                backgroundColor: colors.surface2,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name={KIND_ICON[row.view.kind]} size={24} color={colors.ink} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0, gap: space[2], alignItems: 'flex-start' }}>
            <AppText variant="title">{name}</AppText>
            {tags}
            {caption !== undefined ? (
              <AppText testID="card-caption" variant="caption" tone="ink2">
                {caption}
              </AppText>
            ) : null}
            {row.bothLove ? <BothLoveBadge /> : null}
            {model.byline !== null && partnerName !== null ? (
              <Byline text={model.byline} partnerName={partnerName} />
            ) : null}
          </View>
          {canReact && !large ? (
            <ReactionButton
              current={row.mine}
              label={reaction.label}
              onPress={(anchor, origin) => onReact(row.id, anchor, origin)}
            />
          ) : null}
        </View>
        {canReact && large ? (
          <ReactionButton
            stretch
            current={row.mine}
            label={reaction.label}
            onPress={(anchor, origin) => onReact(row.id, anchor, origin)}
          />
        ) : null}
      </Pressable>
    </Card>
  );
}

/**
 * Re-renders only when what the card shows changes: the row stamp, the capabilities or the partner name
 * (text size is a hook). The four callbacks are deliberately NOT compared, so a parent must pass
 * stable handlers (every one takes the idea id so a single function can serve every row);
 * a fresh closure over changing state would otherwise be called stale.
 */
export const IdeaCard = memo(
  IdeaCardImpl,
  (a, b) =>
    a.row.stamp === b.row.stamp &&
    a.row.id === b.row.id &&
    a.canEdit === b.canEdit &&
    a.canReact === b.canReact &&
    a.canDelete === b.canDelete &&
    a.partnerName === b.partnerName &&
    a.caption === b.caption,
);
