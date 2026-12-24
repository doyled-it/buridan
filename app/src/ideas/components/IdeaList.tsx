import { memo, useCallback, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { FlatList, Platform, View, type HostInstance, type ListRenderItemInfo } from 'react-native';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';
import type { IdeaRow } from '../derive';
import { IdeaCard } from './IdeaCard';
import type { Anchor } from './ReactionButton';
import { Skeleton } from './Skeleton';
import { SwipeRow } from './SwipeRow';

export type IdeaListProps = {
  rows: IdeaRow[];
  /** True while the store reads; shows the skeleton in place of the rows and the empty element. */
  loading: boolean;
  /** From `capabilities`. All false renders the same cards with no swipe and no reaction buttons. */
  canEdit: boolean;
  canReact: boolean;
  canDelete: boolean;
  partnerName: string | null;
  /** Status lines by idea id, shown on the matching card (a save still being checked). */
  captions?: ReadonlyMap<string, string>;
  /** Extra room under the last card, so a floating button never covers it. */
  bottomInset?: number;
  /** Scrolls with the list, above the banner (the screen's title, search and filter bar). */
  header?: ReactElement;
  /** Notices from the pairing screens; sits above the first card, below the header. */
  banner?: ReactNode;
  /** Shown when there are no rows and the list is not loading. */
  empty: ReactElement;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onReact: (id: string, anchor: Anchor, origin: HostInstance | null) => void;
  onOverflow: (id: string) => void;
  /** iOS: a native header sits above the list; the list insets its content below it and scrolls under it. */
  nativeHeader?: boolean;
};

type Actions = Pick<IdeaListProps, 'onEdit' | 'onDelete' | 'onReact' | 'onOverflow'>;

type RowProps = Actions & {
  row: IdeaRow;
  canEdit: boolean;
  canReact: boolean;
  canDelete: boolean;
  partnerName: string | null;
  caption: string | undefined;
};

/**
 * One list row. Memoised on what the card shows; the handlers are not compared because IdeaList passes
 * the same four functions for its whole life.
 */
const Row = memo(
  function Row({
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
  }: RowProps): ReactElement {
    const theme = useTheme();
    return (
      <View style={{ marginBottom: theme.space[3] }}>
        <SwipeRow
          enabled={canDelete}
          testID={`swipe-row-${row.id}`}
          onDelete={() => onDelete(row.id)}
        >
          <IdeaCard
            row={row}
            canEdit={canEdit}
            canReact={canReact}
            canDelete={canDelete}
            partnerName={partnerName}
            caption={caption}
            onEdit={onEdit}
            onDelete={onDelete}
            onReact={onReact}
            onOverflow={onOverflow}
          />
        </SwipeRow>
      </View>
    );
  },
  (a, b) =>
    a.row.stamp === b.row.stamp &&
    a.row.id === b.row.id &&
    a.canEdit === b.canEdit &&
    a.canReact === b.canReact &&
    a.canDelete === b.canDelete &&
    a.partnerName === b.partnerName &&
    a.caption === b.caption,
);

/** The list key: the idea id, so a row keeps its identity as ideas arrive above it. */
export const ideaKey = (row: IdeaRow): string => row.id;

/** Windowing for a list of thousands of variable-height cards. */
export const LIST_TUNING = { initialNumToRender: 12, windowSize: 7 } as const;

/**
 * The idea list: newest first as given, virtualised (a few screens of cards mount, not thousands). Cards
 * vary in height, so there is no getItemLayout. The four handlers each take the idea id and are wrapped
 * once here, so the memoised cards never see a new function and never call a stale one.
 */
export function IdeaList({
  rows,
  loading,
  canEdit,
  canReact,
  canDelete,
  partnerName,
  captions,
  bottomInset = 0,
  header,
  banner,
  empty,
  onEdit,
  onDelete,
  onReact,
  onOverflow,
  nativeHeader = false,
}: IdeaListProps): ReactElement {
  const theme = useTheme();
  const latest = useRef<Actions>({ onEdit, onDelete, onReact, onOverflow });
  latest.current = { onEdit, onDelete, onReact, onOverflow };
  const stableEdit = useCallback((id: string) => latest.current.onEdit(id), []);
  const stableDelete = useCallback((id: string) => latest.current.onDelete(id), []);
  const stableReact = useCallback(
    (id: string, anchor: Anchor, origin: HostInstance | null) =>
      latest.current.onReact(id, anchor, origin),
    [],
  );
  const stableOverflow = useCallback((id: string) => latest.current.onOverflow(id), []);

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<IdeaRow>): ReactElement => (
      <Row
        row={item}
        canEdit={canEdit}
        canReact={canReact}
        canDelete={canDelete}
        partnerName={partnerName}
        caption={captions?.get(item.id)}
        onEdit={stableEdit}
        onDelete={stableDelete}
        onReact={stableReact}
        onOverflow={stableOverflow}
      />
    ),
    [
      canEdit,
      canReact,
      canDelete,
      partnerName,
      captions,
      stableEdit,
      stableDelete,
      stableReact,
      stableOverflow,
    ],
  );

  const top = useMemo(
    () =>
      header === undefined && banner === undefined ? undefined : (
        <View>
          {header}
          {banner}
        </View>
      ),
    [header, banner],
  );

  // While loading the list shows the skeleton alone. The region carries the loading label and busy
  // state here rather than on the whole list, so the header's search and filters stay reachable.
  const placeholder = loading ? (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={COPY.extra.loadingIdeas}
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="polite"
    >
      <Skeleton />
    </View>
  ) : (
    empty
  );

  return (
    <FlatList
      data={loading ? [] : rows}
      keyExtractor={ideaKey}
      renderItem={renderItem}
      ListHeaderComponent={top}
      ListEmptyComponent={placeholder}
      initialNumToRender={LIST_TUNING.initialNumToRender}
      windowSize={LIST_TUNING.windowSize}
      removeClippedSubviews={Platform.OS === 'android'}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior={nativeHeader ? 'automatic' : 'never'}
      contentContainerStyle={{
        paddingHorizontal: theme.space[4],
        paddingBottom: theme.space[6] + bottomInset,
      }}
    />
  );
}
