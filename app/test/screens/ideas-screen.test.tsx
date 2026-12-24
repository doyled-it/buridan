// The Ideas tab and the iOS search tab, over the fake session. `expo-router` is replaced by a fake
// whose `useRouter().push` is a spy and whose `useFocusEffect` runs its callback once on mount and
// exposes it, so a test can play "the screen came back into focus".

import { act, fireEvent, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, StyleSheet, View } from 'react-native';
import ReactNative from 'react-native';
import { OP, opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind } from '@buridan/core';
import { resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { COPY } from '../../src/ideas/copy';
import { pendingSaves } from '../../src/ideas/pending-saves';
import { hasSystemSearchTab } from '../../src/ideas/search-tab';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import Search from '../../src/app/(tabs)/search';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockFocus: { cb: (() => void) | null } = { cb: null };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush }),
    useFocusEffect: (cb: () => void) => {
      mockFocus.cb = cb;
      R.useEffect(() => cb(), [cb]);
    },
  };
});

// A module mock that throws if anything in the screen's tree imports it: the list never reads both
// partners' reactions (design 6.5, Review Focus 1).
jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@buridan/core');
  const mocked: Record<string, unknown> = { __esModule: true };
  for (const key of Object.keys(actual)) {
    if (key !== 'reactionsForDrawing') mocked[key] = actual[key];
  }
  Object.defineProperty(mocked, 'reactionsForDrawing', {
    enumerable: false,
    get(): never {
      throw new Error('reactionsForDrawing was read by the Ideas screen');
    },
  });
  return mocked;
});

const realOS = Platform.OS;
const realVersion = Platform.Version;
function setPlatform(os: 'ios' | 'android', version: string): void {
  Platform.OS = os;
  Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
}

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function labelIdea(s: FakeSession, idea: string, label: string): Promise<void> {
  const draft = s.drafts().labelAdd(Number(s.nowMs()), s.model(), idea, label);
  if (draft === null) throw new Error('label already there');
  await s.write(draft);
}

function app(node: ReturnType<typeof Ideas>) {
  return (
    <ThemeProvider scheme="light">
      <ToastHost>{node}</ToastHost>
    </ThemeProvider>
  );
}

async function openIdeas(fake: FakeSession = createFakeSession({ partnerName: 'Alex' })) {
  return renderWithSession(app(<Ideas />), fake);
}

const cards = (): number => screen.queryAllByTestId(/^idea-card-/).length;

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockFocus.cb = null;
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  resetCardModelCache();
  // Android is the platform with the search bar in the list and the FAB; most tests use it.
  setPlatform('android', '15');
  // Jest's View has measureInWindow as a mock that never answers; make it answer like a device.
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  const handles = new WeakMap<object, number>();
  let next = 100;
  jest.spyOn(ReactNative, 'findNodeHandle').mockImplementation((ref) => {
    if (ref === null || ref === undefined || typeof ref !== 'object') return undefined;
    if (!handles.has(ref)) handles.set(ref, next++);
    return handles.get(ref);
  });
});

afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
  pendingSaves.snapshot().forEach((p) => pendingSaves.remove(p.ideaId));
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the Ideas tab', () => {
  it('shows the skeleton until the first snapshot then the list', async () => {
    // A phone with no identity yet: the store is not ready, so the list is loading and never empty.
    const fake = createFakeSession({ mode: 'solo', boot: 'first_launch' });
    fake.loadSaved((w) => [w.ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Thai takeout' })]);
    await openIdeas(fake);
    expect(screen.getByTestId('skeleton', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('empty-list')).toBeNull();
    expect(cards()).toBe(0);
    await act(async () => fake.setMode('solo', 'normal'));
    expect(screen.queryByTestId('skeleton', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByText('Thai takeout')).toBeTruthy();
  });

  it('an empty model shows the empty state with Add an idea and Browse starter ideas', async () => {
    await openIdeas();
    expect(screen.getByText(COPY.empty.title)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add an idea' }));
    expect(mockPush).toHaveBeenLastCalledWith('/idea/new');
    await fireEvent.press(screen.getByRole('button', { name: 'Browse starter ideas' }));
    expect(mockPush).toHaveBeenLastCalledWith('/starter');
  });

  it('choosing Watch plus the label Just us with no match shows "No Watch ideas with the label Just us." and Clear filters restores the list', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const pho = await add(fake, 'eat', { name: 'Pho' });
    await add(fake, 'watch', { name: 'Heat' });
    await labelIdea(fake, pho, 'std:just-us');
    await openIdeas(fake);
    expect(cards()).toBe(2);
    await fireEvent.press(screen.getByTestId('kind-watch'));
    await act(async () => ideasLabelFilter.toggle('std:just-us'));
    expect(screen.getByText('No Watch ideas with the label Just us.')).toBeTruthy();
    expect(cards()).toBe(0);
    await fireEvent.press(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    expect(screen.queryByText('No Watch ideas with the label Just us.')).toBeNull();
    expect(cards()).toBe(2);
  });

  it('typing in search filters as you type and the query is not persisted', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await add(fake, 'do', { name: 'Walk to the bakery' });
    const view = await openIdeas(fake);
    expect(cards()).toBe(2);
    await fireEvent.changeText(screen.getByTestId('search-input'), 'bak');
    expect(screen.getByText('Walk to the bakery')).toBeTruthy();
    expect(screen.queryByText('Thai takeout')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('search-input'), 'zzz');
    expect(screen.getByText('No ideas match zzz.')).toBeTruthy();
    // A new screen starts from the same store but nothing was written to disk: the only holder is the
    // module store, which a fresh app run starts empty.
    expect(ideasQuery.get()).toBe('zzz');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.clearSearch }));
    expect(cards()).toBe(2);
    expect(view.fake.writes).toHaveLength(2);
  });

  it('tapping the reaction button opens the popover and Love it writes reactionSet love and shows the new label at once', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    // Hold the reaction write so the label can be read while it is still pending.
    let release: (() => void) | null = null;
    const realWrite = fake.write.bind(fake);
    jest.spyOn(fake, 'write').mockImplementation(async (draft) => {
      if (draft.type === OP.REACTION_SET) await new Promise<void>((r) => (release = r));
      return realWrite(draft);
    });
    await fireEvent.press(screen.getByTestId('reaction-button'));
    expect(screen.getByTestId('reaction-popover')).toBeTruthy();
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Love it' }));
    expect(screen.getByText('Love it')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Your reaction: love it' })).toBeTruthy();
    await act(async () => release?.());
    expect(screen.getByRole('button', { name: 'Your reaction: love it' })).toBeTruthy();
    expect(fake.writes.at(-1)?.type).toBe(OP.REACTION_SET);
    expect(
      JSON.stringify(fake.writes.at(-1)?.payload, (_k, v) =>
        typeof v === 'bigint' ? String(v) : v,
      ),
    ).toContain(id);
  });

  it('a failed reaction reverts and shows the reaction toast', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    fake.script({ ok: false, reason: 'not_started' });
    await fireEvent.press(screen.getByTestId('reaction-button'));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Love it' }));
    expect(screen.getByText(COPY.extra.reactionFailed)).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.extra.reactToIdea })).toBeTruthy();
  });

  it('when the partner also loves it the badge appears and nothing else about the partner shows', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), id, 'love'));
    await openIdeas(fake);
    expect(screen.queryByText(COPY.bothLove)).toBeNull();
    await act(async () =>
      fake.partnerWrites((w) => [w.reactionSet(Number(fake.nowMs()), id, 'love')]),
    );
    expect(screen.getByText(COPY.bothLove)).toBeTruthy();
    await act(async () =>
      fake.partnerWrites((w) => [w.reactionSet(Number(fake.nowMs()), id, 'not_for_me')]),
    );
    expect(screen.queryByText(COPY.bothLove)).toBeNull();
    expect(screen.queryByText(/not.?for.?me/i)).toBeNull();
    expect(screen.queryByLabelText(/not.?for.?me/i)).toBeNull();
  });

  it('delete shows "Deleted Thai takeout." with Undo and Undo writes ideaRestore', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    expect(screen.getByTestId(`swipe-row-${id}`)).toBeTruthy();
    const card = screen.getByRole('button', { name: /Thai takeout/ });
    await fireEvent(card, 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
    expect(screen.getByText('Deleted Thai takeout.')).toBeTruthy();
    expect(cards()).toBe(0);
    expect(fake.writes.at(-1)?.type).toBe(OP.IDEA_DELETE);
    await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
    expect(fake.writes.at(-1)?.type).toBe(OP.IDEA_RESTORE);
    expect(cards()).toBe(1);
  });

  it('two rapid delete actions on one card write one delete and one toast with the name', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    const card = screen.getByRole('button', { name: /Thai takeout/ });
    const before = fake.writes.length;
    await act(async () => {
      card.props.onAccessibilityAction({ nativeEvent: { actionName: 'delete' } });
      card.props.onAccessibilityAction({ nativeEvent: { actionName: 'delete' } });
    });
    expect(fake.writes.slice(before).filter((d) => d.type === OP.IDEA_DELETE)).toHaveLength(1);
    expect(screen.getAllByText('Deleted Thai takeout.')).toHaveLength(1);
    expect(screen.queryByText('Deleted .')).toBeNull();
  });

  it('a label removed by the partner while selected as a filter clears that filter', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const created = await fake.write(fake.drafts().labelCreate(Number(fake.nowMs()), 'Rainy day'));
    if (!created.ok) throw new Error('label create failed');
    const label = opKey(SELF_DEVICE, Number(created.counter));
    const id = await add(fake, 'do', { name: 'Board games' });
    await labelIdea(fake, id, label);
    await add(fake, 'do', { name: 'Walk' });
    await openIdeas(fake);
    await act(async () => ideasLabelFilter.toggle(label));
    expect(cards()).toBe(1);
    expect(screen.getByText('Labels, 1 selected')).toBeTruthy();
    await act(async () =>
      fake.partnerWrites((w) => [w.labelEdit(Number(fake.nowMs()), label, { removed: true })]),
    );
    expect(ideasLabelFilter.get()).toEqual([]);
    expect(cards()).toBe(2);
    expect(screen.queryByText('Labels, 1 selected')).toBeNull();
  });

  it('read-only mode (mode readonly) hides add, FAB, reaction buttons and swipe', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    fake.setMode('readonly');
    await openIdeas(fake);
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByTestId('add-idea')).toBeNull();
    expect(screen.queryByTestId('starter-link')).toBeNull();
    expect(screen.queryByTestId('reaction-button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add idea' })).toBeNull();
    expect(screen.queryByTestId(`swipe-row-${id}`)).toBeNull();
    const card = screen.getByLabelText(/Thai takeout/);
    expect(card.props.accessibilityActions).toBeUndefined();
  });

  it('the list never calls reactionsForDrawing', async () => {
    // The module mock above throws on any read of the export; rendering with reactions on screen
    // (mine, the partner's, both) must not touch it.
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), id, 'love'));
    fake.partnerWrites((w) => [w.reactionSet(Number(fake.nowMs()), id, 'love')]);
    await openIdeas(fake);
    expect(screen.getByText(COPY.bothLove)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('reaction-button'));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Fine' }));
    expect(fake.writes.at(-1)?.type).toBe(OP.REACTION_SET);
  });
});

describe('the empty list', () => {
  it.each([
    ['android', '15'],
    ['ios', '26.1'],
  ] as const)(
    'hides the filter chips and the Starter ideas action on %s, and keeps Add an idea and Browse starter ideas',
    async (os, version) => {
      setPlatform(os, version);
      await openIdeas(createFakeSession({ partnerName: 'Alex' }));
      expect(screen.getByTestId('empty-list')).toBeTruthy();
      expect(screen.queryByTestId('filter-bar-row')).toBeNull();
      expect(screen.queryByTestId('starter-link')).toBeNull();
      // On iOS the header plus goes too: the empty state's Add an idea is the one way in.
      expect(screen.queryByTestId('add-idea')).toBeNull();
      expect(screen.getByRole('button', { name: COPY.extra.addIdea })).toBeTruthy();
      expect(screen.getByRole('button', { name: COPY.empty.browseStarter })).toBeTruthy();
    },
  );

  it.each([
    ['android', '15'],
    ['ios', '26.1'],
  ] as const)('shows them once the first idea exists on %s', async (os, version) => {
    setPlatform(os, version);
    const fake = createFakeSession({ partnerName: 'Alex' });
    await openIdeas(fake);
    expect(screen.queryByTestId('filter-bar-row')).toBeNull();
    await act(async () => {
      await add(fake, 'eat', { name: 'Thai takeout' });
    });
    expect(screen.getByTestId('filter-bar-row')).toBeTruthy();
    expect(screen.getByTestId('starter-link')).toBeTruthy();
    if (os === 'ios') expect(screen.getByTestId('add-idea')).toBeTruthy();
  });

  it('keeps the chips when a filter leaves nothing, so the filter can be changed', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    await fireEvent.press(screen.getByRole('radio', { name: 'Watch' }));
    expect(screen.getByTestId('empty-no-results')).toBeTruthy();
    expect(screen.getByTestId('filter-bar-row')).toBeTruthy();
  });
});

describe('the add controls, starter link and navigation', () => {
  it('Android shows the FAB "Add idea" over a list with ideas, and it opens the form', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    expect(screen.queryByTestId('add-idea')).toBeNull();
    await fireEvent.press(screen.getByTestId('add-idea-fab'));
    expect(mockPush).toHaveBeenLastCalledWith('/idea/new');
  });

  it('iOS shows the plus button, not the FAB, and opens the form', async () => {
    setPlatform('ios', '26.1');
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add idea' }));
    expect(mockPush).toHaveBeenLastCalledWith('/idea/new');
  });

  it('the Starter ideas item shows while starter cards remain and opens /starter', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    await fireEvent.press(screen.getByTestId('starter-link'));
    expect(mockPush).toHaveBeenLastCalledWith('/starter');
  });

  it('tapping a card opens /idea/<id>, and the Labels chip opens /labels', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    await fireEvent.press(screen.getByRole('button', { name: /Thai takeout/ }));
    expect(mockPush).toHaveBeenLastCalledWith(`/idea/${id}`);
    await fireEvent.press(screen.getByTestId('filter-labels'));
    expect(mockPush).toHaveBeenLastCalledWith('/labels');
  });

  it('focus returns to the add control when the screen regains focus, not on first focus', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await openIdeas(fake);
    expect(focus).not.toHaveBeenCalled();
    await act(async () => mockFocus.cb?.());
    expect(focus).toHaveBeenCalledTimes(1);
    const fab = screen.getByTestId('add-idea-fab');
    expect(ReactNative.findNodeHandle(fab as never)).toBeDefined();
  });

  it('the search field is a search bar: a magnifier, the placeholder inside the field, no label above', async () => {
    setPlatform('android', '15');
    await openIdeas();
    const input = screen.getByTestId('search-input');
    expect(input.props.placeholder).toBe(COPY.list.searchPlaceholder);
    expect(input.props.accessibilityLabel).toBe(COPY.list.searchPlaceholder);
    expect(screen.getByTestId('search-icon', { includeHiddenElements: true })).toBeTruthy();
    // The words show once, inside the field (the accessible name is on the input, not a second text).
    expect(screen.queryByText(COPY.list.searchPlaceholder)).toBeNull();
  });

  it('the search bar shows on Android and on iOS before 26.1, and not with the system search tab', async () => {
    await openIdeas();
    expect(screen.getByTestId('search-input')).toBeTruthy();
    await act(async () => screen.unmount());
    setPlatform('ios', '18.4');
    await openIdeas();
    expect(screen.getByTestId('search-input')).toBeTruthy();
    await act(async () => screen.unmount());
    setPlatform('ios', '26.1');
    await openIdeas();
    expect(screen.queryByTestId('search-input')).toBeNull();
  });

  it('hasSystemSearchTab is true only on iOS 26.1 and later', () => {
    expect(hasSystemSearchTab('ios', '26.1')).toBe(true);
    expect(hasSystemSearchTab('ios', '26.0')).toBe(false);
    expect(hasSystemSearchTab('ios', '27')).toBe(true);
    expect(hasSystemSearchTab('ios', '18.4')).toBe(false);
    expect(hasSystemSearchTab('android', 35)).toBe(false);
  });
});

describe('the iOS search tab', () => {
  it('shares the query with the Ideas tab and shows the same results', async () => {
    setPlatform('ios', '26.1');
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await add(fake, 'do', { name: 'Walk to the bakery' });
    await renderWithSession(app(<Search />), fake);
    expect(cards()).toBe(2);
    await fireEvent.changeText(screen.getByTestId('search-input'), 'thai');
    expect(ideasQuery.get()).toBe('thai');
    expect(cards()).toBe(1);
    expect(screen.queryByTestId('filter-bar-row')).toBeNull();
    expect(screen.queryByTestId('add-idea')).toBeNull();
    await act(async () => screen.unmount());
    await openIdeas(fake);
    expect(cards()).toBe(1);
    expect(screen.getByText('Thai takeout')).toBeTruthy();
  });
});

describe('saves that may not have landed', () => {
  it('shows "Checking that this saved" until the idea arrives, then drops the marker', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await openIdeas(fake);
    const ideaId = opKey(SELF_DEVICE, 1);
    await act(async () => pendingSaves.add(ideaId, 'Thai takeout', 'Thai takeout'));
    expect(screen.getByText(COPY.unconfirmedTitle)).toBeTruthy();
    await act(async () =>
      fake.loadSaved((w) => [w.ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Thai takeout' })]),
    );
    expect(screen.queryByText(COPY.unconfirmedTitle)).toBeNull();
    expect(pendingSaves.snapshot().size).toBe(0);
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    expect(screen.queryByText(/Could not confirm/)).toBeNull();
  });

  it('after 20 seconds a paired save that never arrived shows the message and Add again keeps the text', async () => {
    jest.useFakeTimers();
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await openIdeas(fake);
    const ideaId = opKey(SELF_DEVICE, 1);
    await act(async () => pendingSaves.add(ideaId, 'Thai takeout', 'Thai takeout, extra spicy'));
    await act(async () => jest.advanceTimersByTime(19_999));
    expect(screen.queryByText(/Could not confirm/)).toBeNull();
    expect(screen.getByText(COPY.unconfirmedTitle)).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(1));
    expect(
      screen.getByText(
        'Could not confirm that Thai takeout saved. If it is missing, add it again.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(COPY.unconfirmedTitle)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add again' }));
    expect(mockPush).toHaveBeenLastCalledWith('/idea/new');
    expect(pendingSaves.takeRetry()).toBe('Thai takeout, extra spicy');
    expect(pendingSaves.takeRetry()).toBeNull();
  });

  it('the Checking status row shows on the Ideas tab and not on the search tab', async () => {
    setPlatform('ios', '26.1');
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await renderWithSession(app(<Search />), fake);
    await act(async () => pendingSaves.add(opKey(SELF_DEVICE, 1), 'Pho', 'Pho'));
    expect(screen.queryByText(COPY.unconfirmedTitle)).toBeNull();
  });

  it('a solo save that is not there is missing at once', async () => {
    const fake = createFakeSession({ mode: 'solo' });
    await openIdeas(fake);
    await act(async () => pendingSaves.add(opKey(SELF_DEVICE, 1), 'Pho', 'Pho'));
    expect(screen.getByText(/Could not confirm that Pho saved/)).toBeTruthy();
  });
});

describe('the filter chips on iOS', () => {
  it('use the compact chip so the five kinds and Labels fit one line at default text', async () => {
    setPlatform('ios', '26.1');
    const fake = createFakeSession({ partnerName: 'Alex' });
    await openIdeas(fake);
    await act(async () => {
      await add(fake, 'eat', { name: 'Thai takeout' });
    });
    for (const id of ['kind-all', 'kind-eat', 'filter-labels']) {
      expect(StyleSheet.flatten(screen.getByTestId(id).props.style).paddingHorizontal).toBe(9);
    }
    expect(StyleSheet.flatten(screen.getByTestId('filter-bar-row').props.style).gap).toBe(4);
  });

  it('keep the full padding on Android', async () => {
    setPlatform('android', '15');
    const fake = createFakeSession({ partnerName: 'Alex' });
    await openIdeas(fake);
    await act(async () => {
      await add(fake, 'eat', { name: 'Thai takeout' });
    });
    expect(StyleSheet.flatten(screen.getByTestId('kind-eat').props.style).paddingHorizontal).toBe(
      14,
    );
    expect(StyleSheet.flatten(screen.getByTestId('filter-bar-row').props.style).gap).toBe(8);
  });
});
