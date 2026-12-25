// The Ideas tab and the iOS search tab share this one view (ideas-screens design 6.1, 6.3), so the
// list, the filters, reactions, delete and Undo behave the same in both. `tab` is the Ideas tab with
// its title, add control, starter link and filters. `search` is the iOS system search tab: the same
// input (one query store) and the same list, and nothing else.
//
// Privacy: the viewer's own reaction is the only reaction read here (through `deriveRows`); nothing
// in this file touches the partner's.

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Platform,
  Pressable,
  TextInput,
  View,
  type HostInstance,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ideaView } from '@buridan/core';
import { Icon } from '../../icons/Icon';
import { SpaceBanner } from '../../pairing/components/SpaceBanner';
import { UsHeaderButton, useOpenUs } from '../../pairing/components/UsHeaderButton';
import { usNeedsAttention } from '../../pairing/us-model';
import { useUsSnapshot } from '../../pairing/us-session';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { nativeHeader } from '../../shell/header-items';
import { NativeHeader } from '../../shell/NativeHeader';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { useToast } from '../../ui/ToastHost';
import { useToastAnchor } from '../../ui/toast-anchor';
import { COPY, deletedToast } from '../copy';
import { createReactionOverlay } from '../reaction-model';
import type { ReactionOverlay } from '../reaction-model';
import { hasSystemSearchTab } from '../search-tab';
import { useCapabilities } from '../capabilities';
import { useIdeasSession, useSnapshot } from '../session';
import { remainingCards } from '../starter-model';
import { useSkippedKeys } from '../starter-skipped';
import { liveIdeasFor } from '../live-ideas';
import { useIdeasList } from '../use-ideas-list';
import { usePendingSaves } from '../use-pending-saves';
import { deleteIdea, restoreIdea, setReaction } from '../write-flow';
import type { IdeaRow } from '../derive';
import { EmptyState } from './EmptyState';
import { FilterBar } from './FilterBar';
import { IdeaList } from './IdeaList';
import type { Anchor } from './ReactionButton';
import { ReactionPopover } from './ReactionPopover';

const FAB_HEIGHT = 56;
const FAB_MARGIN = 16;

type PopoverState = { visible: boolean; anchor: Anchor | null; id: string | null };

/** The optimistic reaction overlay of this screen, created once, and a number that changes with it. */
function useOverlay(): { overlay: ReactionOverlay; version: number } {
  const ref = useRef<ReactionOverlay | null>(null);
  if (ref.current === null) ref.current = createReactionOverlay();
  const overlay = ref.current;
  const counter = useRef(0);
  const subscribe = useCallback(
    (l: () => void) =>
      overlay.subscribe(() => {
        counter.current += 1;
        l();
      }),
    [overlay],
  );
  const version = useSyncExternalStore(
    subscribe,
    () => counter.current,
    () => counter.current,
  );
  return { overlay, version };
}

/**
 * The search field (mockup e-ideas, Android): a magnifier, then the words "Search ideas" as the placeholder
 * inside one rounded field, and a clear button once there is text. The input carries the name for screen
 * readers; there is no label above it.
 */
function SearchBar(p: { value: string; onChange: (q: string) => void }): ReactElement {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 52,
        gap: theme.space[2],
        paddingLeft: 14,
        borderRadius: theme.radius.field,
        borderWidth: 1.5,
        borderColor: focused ? theme.colors.accentText : theme.colors.edge,
        backgroundColor: theme.colors.surface,
      }}
    >
      <Icon testID="search-icon" name="search" size={22} color={theme.colors.ink2} />
      <TextInput
        testID="search-input"
        value={p.value}
        onChangeText={p.onChange}
        placeholder={COPY.list.searchPlaceholder}
        placeholderTextColor={theme.colors.ink2}
        accessibilityLabel={COPY.list.searchPlaceholder}
        returnKeyType="search"
        autoCorrect={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          flex: 1,
          minHeight: 52,
          paddingVertical: theme.space[3],
          color: theme.colors.ink,
          fontFamily: fontFamilies.body,
          fontSize: theme.typeScale.md,
        }}
      />
      {p.value !== '' ? (
        <Pressable
          testID="search-clear"
          accessibilityRole="button"
          accessibilityLabel={COPY.extra.clearSearch}
          onPress={() => p.onChange('')}
          style={({ pressed }) => ({
            width: 48,
            height: 48,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Icon name="x" size={22} color={theme.colors.ink} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function IdeasView({ variant }: { variant: 'tab' | 'search' }): ReactElement {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const toastAnchored = useToastAnchor();
  const session = useIdeasSession();
  const snapshot = useSnapshot();
  const list = useIdeasList(variant);
  const pending = usePendingSaves();
  const { overlay, version: overlayVersion } = useOverlay();
  const [popover, setPopover] = useState<PopoverState>({ visible: false, anchor: null, id: null });
  const restoreFocusTo = useRef<HostInstance | null>(null);
  const addControl = useRef<HostInstance | null>(null);
  const usControl = useRef<HostInstance | null>(null);
  // True from the avatars button's press until focus is given back to it when the Us sheet closes.
  const usOpened = useRef(false);

  const caps = useCapabilities();
  const { partnerName, model } = snapshot;
  const tab = variant === 'tab';

  // The item stays hidden until the skipped set has been read, so it never flashes for a person who
  // has already been through the whole pack. It is read again when this screen takes focus back.
  const { keys: skippedKeys, refresh: refreshSkipped } = useSkippedKeys(snapshot.selfDeviceId);

  // After a screen pushed over this one closes, focus goes back to the add control, or to the avatars
  // button when the Us sheet was opened from it (Q6). The first focus is the screen opening, which is not a
  // return. On iOS both are native toolbar items with no ref, so this does nothing there and the system
  // decides where VoiceOver lands.
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!opened.current) {
        opened.current = true;
        return;
      }
      refreshSkipped();
      const back = usOpened.current ? usControl.current : addControl.current;
      usOpened.current = false;
      const node = findNodeHandle(back);
      if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
    }, [refreshSkipped]),
  );

  // The optimistic reaction shows at once; the stamp changes with it so only that card re-renders.
  const rows = useMemo<IdeaRow[]>(() => {
    void overlayVersion;
    return list.rows.map((row) => {
      const mine = overlay.get(row.id);
      return mine === undefined ? row : { ...row, mine, stamp: `${row.stamp}|o${mine ?? ''}` };
    });
  }, [list.rows, overlay, overlayVersion]);

  const captions = useMemo(() => {
    const map = new Map<string, string>();
    for (const id of pending.keys()) map.set(id, COPY.unconfirmedTitle);
    return map;
  }, [pending]);
  // The status rows live on the Ideas tab only: that tab runs the watcher that settles them.
  const orphans = useMemo(
    () => (tab ? [...pending.values()].filter((p) => ideaView(model, p.ideaId) === undefined) : []),
    // The model is mutated in place by sync; the snapshot version is what changes.
    [tab, pending, snapshot.version],
  );

  // An empty list has nothing to filter and its own starter entry (Browse starter ideas), so the chips
  // and the header's Starter ideas action wait for the first idea. A filter that leaves nothing is
  // `no_results`, not empty, so its chips stay.
  const listEmpty = list.state === 'empty';

  const starterLeft = useMemo(
    () =>
      caps.canAdd &&
      skippedKeys !== null &&
      remainingCards(liveIdeasFor(snapshot), skippedKeys).length > 0,
    [caps.canAdd, skippedKeys, snapshot.version],
  );

  const addIdea = (): void => {
    if (caps.canAdd) router.push('/idea/new');
  };
  const edit = (id: string): void => {
    if (caps.canEdit) router.push(`/idea/${id}`);
  };

  // Ids whose delete write is still running: a second tap or action on the same card is ignored.
  const deleting = useRef(new Set<string>());
  const remove = (id: string): void => {
    const view = ideaView(session.snapshot().model, id);
    if (!caps.canDelete) return;
    if (view === undefined || view.deleted || deleting.current.has(id)) return;
    const name = String(view.fields['name'] ?? '');
    deleting.current.add(id);
    void deleteIdea(session, id).then((out) => {
      deleting.current.delete(id);
      if (out.kind !== 'ok' && out.kind !== 'maybe_saved') {
        toast.show({ message: COPY.saveFailed });
        return;
      }
      toast.show({
        message: deletedToast(name),
        actionLabel: COPY.undo,
        onAction: () => {
          void restoreIdea(session, id).then((back) => {
            if (back.kind !== 'ok' && back.kind !== 'maybe_saved') {
              toast.show({ message: COPY.saveFailed });
            }
          });
        },
      });
    });
  };

  const react = (id: string, anchor: Anchor, origin: HostInstance | null): void => {
    if (!caps.canReact) return;
    restoreFocusTo.current = origin;
    setPopover({ visible: true, anchor, id });
  };

  const choose = (value: Parameters<typeof setReaction>[3]): void => {
    const id = popover.id;
    if (id === null || !caps.canReact) return;
    void setReaction(session, overlay, id, value).then((out) => {
      if (out.kind !== 'ok') toast.show({ message: COPY.extra.reactionFailed });
    });
  };

  const popoverRow = popover.id === null ? undefined : rows.find((r) => r.id === popover.id);

  const showSearchBar = !tab || !hasSystemSearchTab();
  const searchBar = showSearchBar ? (
    <SearchBar value={list.filters.query} onChange={list.setQuery} />
  ) : null;

  // iOS: the title, the Starter ideas action and the plus are the system header's items (glass on iOS 26),
  // declared by the Ideas tab only; Android and the search tab draw their own. An empty list shows the title
  // alone: its Add an idea button is the one way in, as in the mockup.
  const iosHeader = tab && Platform.OS === 'ios';
  const usAttention = usNeedsAttention(useUsSnapshot());
  const openUs = useOpenUs(() => {
    usOpened.current = true;
  });
  const headerSpec = iosHeader
    ? nativeHeader('ideas', 'ios', {
        canAdd: caps.canAdd && !listEmpty,
        starter: starterLeft && !listEmpty,
        us: { attention: usAttention },
      })
    : null;

  // Above the search and the filter chips, below the title (mockup p-readonly).
  const banner = <SpaceBanner readOnly={caps.notice === 'read_only'} />;

  const header = (
    <View style={{ gap: theme.space[3], paddingBottom: theme.space[3] }}>
      {tab && !iosHeader ? (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: theme.space[2],
            paddingTop: theme.space[3],
          }}
        >
          <AppText variant="heading" accessibilityRole="header">
            {COPY.list.title}
          </AppText>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[2],
              // When the pair wraps under a large title, space-between leaves it at the start.
              marginLeft: 'auto',
            }}
          >
            {starterLeft && !listEmpty ? (
              <Button
                testID="starter-link"
                variant="quiet"
                icon="sparkles"
                label={COPY.starter.title}
                onPress={() => router.push('/starter')}
              />
            ) : null}
            <UsHeaderButton
              buttonRef={usControl}
              onOpen={() => {
                usOpened.current = true;
              }}
            />
          </View>
        </View>
      ) : null}
      {banner}
      {searchBar}
      {tab && !listEmpty ? (
        <FilterBar
          kind={list.filters.kind}
          onKind={list.setKind}
          labelCount={list.filters.labelIds.length}
          onOpenLabels={() => router.push('/labels')}
          anyFilter={list.anyFilter}
          onClear={list.clear}
        />
      ) : null}
      {orphans.map((p) => (
        <View
          key={p.ideaId}
          testID={`pending-${p.ideaId}`}
          accessible
          accessibilityLiveRegion="polite"
          style={{ gap: 2 }}
        >
          <AppText style={{ fontFamily: fontFamilies.bodySemi }}>{COPY.unconfirmedTitle}</AppText>
          <AppText variant="caption" tone="ink2">
            {p.name}
          </AppText>
        </View>
      ))}
    </View>
  );

  const fab =
    // The empty list has its own "Add an idea" button (mockup e-empty shows no floating button).
    tab && caps.canAdd && Platform.OS !== 'ios' && list.state !== 'empty' ? (
      <Pressable
        ref={addControl}
        testID="add-idea-fab"
        accessibilityRole="button"
        accessibilityLabel={COPY.extra.addIdeaShort}
        onPress={addIdea}
        style={({ pressed }) => ({
          position: 'absolute',
          right: FAB_MARGIN,
          bottom: FAB_MARGIN,
          minHeight: FAB_HEIGHT,
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[2],
          paddingHorizontal: theme.space[4],
          borderRadius: theme.radius.full,
          backgroundColor: theme.colors.accent,
          opacity: pressed ? 0.85 : 1,
          elevation: 6,
        })}
      >
        <Icon name="plus" size={24} color={theme.colors.onAccent} />
        <AppText tone="onAccent" style={{ fontFamily: fontFamilies.bodyBold }}>
          {COPY.extra.addIdeaShort}
        </AppText>
      </Pressable>
    ) : null;

  const empty = (
    <EmptyState
      variant={list.state === 'no_results' ? 'no_results' : 'empty'}
      noResultsText={list.noResultsText ?? undefined}
      canAdd={caps.canAdd}
      starterLeft={starterLeft}
      onAdd={addIdea}
      onBrowseStarter={() => router.push('/starter')}
      onClear={list.clear}
    />
  );

  return (
    <SafeAreaView
      ref={toastAnchored.ref}
      onLayout={toastAnchored.onLayout}
      // The native header already sits below the status bar.
      edges={iosHeader ? [] : ['top']}
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
    >
      <NativeHeader
        spec={headerSpec}
        on={{ add: addIdea, starter: () => router.push('/starter'), us: openUs }}
      />
      <IdeaList
        nativeHeader={iosHeader}
        rows={rows}
        loading={list.state === 'loading'}
        canEdit={caps.canEdit}
        canReact={caps.canReact}
        canDelete={caps.canDelete}
        partnerName={partnerName}
        captions={captions}
        bottomInset={fab === null ? 0 : FAB_HEIGHT + FAB_MARGIN}
        header={header}
        empty={empty}
        onEdit={edit}
        onDelete={remove}
        onReact={react}
        onOverflow={edit}
      />
      {fab}
      <ReactionPopover
        visible={popover.visible && caps.canReact}
        anchor={popover.anchor}
        kind={popoverRow?.view.kind ?? 'eat'}
        current={popoverRow?.mine ?? null}
        onChoose={choose}
        onClose={() => setPopover((cur) => ({ ...cur, visible: false }))}
        restoreFocusTo={restoreFocusTo}
      />
    </SafeAreaView>
  );
}
