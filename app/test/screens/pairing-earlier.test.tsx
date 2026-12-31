// "Your ideas from before" and Add all (pairing-screens plan, Task 30; design 6.5). The screen lists the
// joiner's earlier ideas read-only and copies them into the shared list through the real planner and
// runner (`add-all.ts`, `add-all-store.ts`) over a real SQLite database (`NodeSqlDb`). The session is
// the fake from `support`; `expo-router` is a fake whose `useRouter` is a spy.

import type { ReactElement } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import ReactNative from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { listIdeas } from '@buridan/core';
import type { ModelState } from '@buridan/core';
import Earlier from '../../src/app/earlier';
import { createAddAllStore } from '../../src/pairing/add-all-store';
import { COPY } from '../../src/pairing/copy';
import type { Launch } from '../../src/runtime/launch';
import { LaunchProvider } from '../../src/runtime/session-context';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { NodeSqlDb } from '../runtime/session-fixtures';
import { createFakeSession, modelWith, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack }),
}));

jest.mock('react-native-svg', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const make = (name: string) => (p: { children?: unknown }) =>
    R.createElement(V, { testID: `svg-${name}` }, p.children as never);
  return {
    __esModule: true,
    default: make('root'),
    Circle: make('circle'),
    ClipPath: make('clip'),
    Defs: make('defs'),
    Ellipse: make('ellipse'),
    G: make('g'),
    Path: make('path'),
    Polyline: make('polyline'),
    Rect: make('rect'),
  };
});

const handleFor = (testID: string): number =>
  [...testID].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1_000_003, 7);

const T0 = 1_600_000_000_000;
const realOS = Platform.OS;
let db: NodeSqlDb;
/** While set, the interface database does not open: the screen has not heard what a saved run says. */
let holdDb: Promise<void> | null = null;

beforeEach(() => {
  holdDb = null;
  jest.clearAllMocks();
  mockFontScale(1);
  Platform.OS = 'android';
  db = new NodeSqlDb();
  jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
  jest.spyOn(ReactNative, 'findNodeHandle').mockImplementation((ref) => {
    if (ref === null || ref === undefined || typeof ref !== 'object') return undefined;
    const id = (ref as { props?: { testID?: string } }).props?.testID;
    return id === undefined ? 1 : handleFor(id);
  });
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
  Platform.OS = realOS;
});

function app(node: ReactElement): ReactElement {
  const launch = {
    openNamedDb: async () => {
      if (holdDb !== null) await holdDb;
      return db;
    },
  } as unknown as Launch;
  return (
    <LaunchProvider value={launch}>
      <ThemeProvider scheme="light">
        <ToastHost>{node}</ToastHost>
      </ThemeProvider>
    </LaunchProvider>
  );
}

/** The earlier copy: `names` oldest first, all `eat` unless `kinds` says otherwise. */
function earlierOf(names: readonly string[], kinds: Record<string, 'eat' | 'do' | 'watch'> = {}) {
  return modelWith((w) =>
    names.map((n, i) => w.ideaCreate(T0 + i, kinds[n] ?? 'eat', { name: n })),
  );
}

const manyNames = (n: number): string[] =>
  Array.from({ length: n }, (_v, i) => `Idea ${String(i + 1).padStart(3, '0')}`);

function pairedWith(earlier: ModelState | null): FakeSession {
  const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
  fake.setSoloCopy(earlier);
  return fake;
}

const open = (fake: FakeSession) => renderWithSession(app(<Earlier />), fake);
const sharedNames = (fake: FakeSession): string[] =>
  listIdeas(fake.model()).map((i) => String(i.fields['name']));
const addAllButton = (n: number) => screen.getByRole('button', { name: COPY.earlier.addAll(n) });
const settle = () => act(async () => {});

/**
 * Holds the answer of the `n`th write (1 based) until the returned function is called: the write lands
 * first, then the caller waits. Other writes go through as usual. `fake.write` is read at call time by
 * the adapter, so patching it here is enough.
 */
function holdWrite(fake: FakeSession, n: number): () => void {
  const real = fake.write.bind(fake);
  let count = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.write = async (draft) => {
    count += 1;
    const mine = count;
    const answer = await real(draft);
    if (mine === n) await gate;
    return answer;
  };
  return release;
}

describe('the list of earlier ideas', () => {
  it('shows N and the names, read only', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Heat', 'Hike'], { Heat: 'watch', Hike: 'do' }));
    await open(fake);
    expect(screen.getByRole('header', { name: COPY.earlier.title })).toBeTruthy();
    expect(screen.getByText(COPY.extra.earlierCount(3))).toBeTruthy();
    expect(screen.getByText('Tacos')).toBeTruthy();
    expect(screen.getByText('Heat')).toBeTruthy();
    expect(screen.getByText('Hike')).toBeTruthy();
    // Name and kind chip only.
    expect(screen.getByText('Eat')).toBeTruthy();
    expect(screen.getByText('Watch')).toBeTruthy();
    expect(screen.getByText('Do')).toBeTruthy();
    // One button for the whole run, named by its outcome; nothing per idea.
    expect(addAllButton(3)).toBeTruthy();
    const names = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel);
    expect(names).toEqual([COPY.extra.close, COPY.earlier.addAll(3)]);
    expect(screen.queryByText(COPY.earlier.addToOurList)).toBeNull();
    // Nothing was written by looking.
    expect(fake.writes).toHaveLength(0);
  });

  it('at 200 percent text the heading, the count and the button are all there', async () => {
    mockFontScale(2);
    await open(pairedWith(earlierOf(['Tacos', 'Pho'])));
    expect(screen.getByRole('header', { name: COPY.earlier.title })).toBeTruthy();
    expect(screen.getByText(COPY.extra.earlierCount(2))).toBeTruthy();
    expect(addAllButton(2)).toBeTruthy();
  });

  it('focus moves to the heading when the screen opens', async () => {
    await open(pairedWith(earlierOf(['Tacos'])));
    expect(AccessibilityInfo.setAccessibilityFocus).toHaveBeenCalledWith(
      handleFor('earlier-title'),
    );
  });

  it('the screen opens with no ideas from before as an empty state with a way back', async () => {
    const fake = pairedWith(null);
    await open(fake);
    expect(screen.getByRole('header', { name: COPY.earlier.title })).toBeTruthy();
    expect(screen.getByText(COPY.extra.earlierEmpty)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.close }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe('Add all', () => {
  it('Add all runs once on a double tap and shows progress', async () => {
    const fake = pairedWith(earlierOf(manyNames(60)));
    const release = holdWrite(fake, 26);
    await open(fake);
    const button = addAllButton(60);
    await fireEvent.press(button);
    await fireEvent.press(button);
    await settle();
    // One chunk of 25 is written and saved; the 26th write is held.
    expect(screen.getByText(COPY.extra.addProgress(25, 60))).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.leave.cancel })).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.earlier.addAll(60) })).toBeNull();
    await act(async () => release());
    await settle();
    expect(fake.writes).toHaveLength(60);
    expect(sharedNames(fake)).toHaveLength(60);
    expect(screen.getByText(COPY.extra.finished(60, 0))).toBeTruthy();
  });

  it('when duplicates exist a prompt reads "N are already on our list. Skip them?" with yes selected, and choosing no adds them too', async () => {
    const earlier = earlierOf(['Tacos', 'Heat', 'Hike', 'Pho'], { Heat: 'watch', Hike: 'do' });
    const build = (): FakeSession => {
      const fake = pairedWith(earlier);
      fake.loadSaved((w) => [
        w.ideaCreate(T0 + 500, 'eat', { name: 'Tacos' }),
        w.ideaCreate(T0 + 501, 'watch', { name: 'Heat' }),
      ]);
      return fake;
    };

    // Yes by default: the two duplicates are left out.
    const yes = build();
    const first = await open(yes);
    await fireEvent.press(addAllButton(4));
    await settle();
    expect(screen.getByText('2 are already on our list. Skip them?')).toBeTruthy();
    expect(yes.writes).toHaveLength(0);
    expect(
      screen.getByRole('radio', { name: COPY.extra.skipThem }).props.accessibilityState,
    ).toMatchObject({ checked: true });
    expect(
      screen.getByRole('radio', { name: COPY.extra.addThemAnyway }).props.accessibilityState,
    ).toMatchObject({ checked: false });
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addNToList(2) }));
    await settle();
    expect(sharedNames(yes).sort()).toEqual(['Heat', 'Hike', 'Pho', 'Tacos']);
    expect(yes.writes).toHaveLength(2);
    expect(screen.getByText(COPY.extra.finished(2, 2))).toBeTruthy();
    await first.unmount();

    // Choosing no: the duplicates are added as well.
    db = new NodeSqlDb();
    const no = build();
    await open(no);
    await fireEvent.press(addAllButton(4));
    await settle();
    await fireEvent.press(screen.getByRole('radio', { name: COPY.extra.addThemAnyway }));
    expect(
      screen.getByRole('radio', { name: COPY.extra.addThemAnyway }).props.accessibilityState,
    ).toMatchObject({ checked: true });
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addNToList(4) }));
    await settle();
    expect(no.writes).toHaveLength(4);
    expect(sharedNames(no).filter((n) => n === 'Tacos')).toHaveLength(2);
    expect(screen.getByText(COPY.extra.finished(4, 0))).toBeTruthy();
  });

  it('with zero duplicates no prompt shows', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    fake.loadSaved((w) => [w.ideaCreate(T0 + 500, 'eat', { name: 'Ramen' })]);
    await open(fake);
    await fireEvent.press(addAllButton(2));
    await settle();
    expect(screen.queryByText(/already on our list/)).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(fake.writes).toHaveLength(2);
    expect(screen.getByText(COPY.extra.finished(2, 0))).toBeTruthy();
  });

  it('cancel stops and reports how many were added', async () => {
    const fake = pairedWith(earlierOf(manyNames(10)));
    const release = holdWrite(fake, 4);
    await open(fake);
    await fireEvent.press(addAllButton(10));
    await settle();
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    await act(async () => release());
    await settle();
    // The write already in flight lands; no later one starts.
    expect(fake.writes).toHaveLength(4);
    expect(screen.getByText(COPY.extra.stoppedAdded(4))).toBeTruthy();
    // The rest can be added later, from the saved plan, without the duplicates question.
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addRest(6) }));
    await settle();
    expect(fake.writes).toHaveLength(10);
    expect(new Set(sharedNames(fake)).size).toBe(10);
    expect(screen.queryByText(/already on our list/)).toBeNull();
    expect(screen.getByText(COPY.extra.finished(10, 0))).toBeTruthy();
  });

  it('quota pause shows Paused until tomorrow and allows resume later', async () => {
    const fake = pairedWith(earlierOf(manyNames(10)));
    const release = holdWrite(fake, 3);
    await open(fake);
    await fireEvent.press(addAllButton(10));
    await settle();
    await act(async () => fake.setNotices([{ code: 'quota_full' } as never]));
    await act(async () => release());
    await settle();
    expect(screen.getByText(COPY.earlier.paused)).toBeTruthy();
    expect(screen.getByText(COPY.extra.pausedDetail(3, 10))).toBeTruthy();
    expect(fake.writes).toHaveLength(3);
    // Tomorrow: the cap clears and the same button carries on with what is left.
    await act(async () => fake.setNotices([]));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addRest(7) }));
    await settle();
    expect(fake.writes).toHaveLength(10);
    expect(screen.queryByText(COPY.earlier.paused)).toBeNull();
    expect(screen.getByText(COPY.extra.finished(10, 0))).toBeTruthy();
  });

  it('after done the button is replaced by the finished line', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    await open(fake);
    await fireEvent.press(addAllButton(2));
    await settle();
    expect(screen.getByText(COPY.extra.finished(2, 0))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
  });

  it('the finished line is still there when the screen opens again', async () => {
    const earlier = earlierOf(['Tacos', 'Pho']);
    const fake = pairedWith(earlier);
    const first = await open(fake);
    await fireEvent.press(addAllButton(2));
    await settle();
    await first.unmount();
    await open(fake);
    await settle();
    expect(screen.getByText(COPY.extra.finished(2, 0))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
    expect(fake.writes).toHaveLength(2);
  });

  it('on reopen the Add button never shows while the saved run is still being read', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    const first = await open(fake);
    await fireEvent.press(addAllButton(2));
    await settle();
    await first.unmount();

    let release: () => void = () => undefined;
    holdDb = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open(fake);
    // Nothing has been read yet: no button (it would be wrong if the run is finished).
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
    expect(screen.queryByTestId('earlier-add-all')).toBeNull();
    await act(async () => release());
    await settle();
    expect(screen.getByText(COPY.extra.finished(2, 0))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
  });

  it('when the saved run cannot be read the button still shows', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    holdDb = Promise.reject(new Error('disk'));
    holdDb.catch(() => undefined);
    await open(fake);
    await settle();
    expect(addAllButton(2)).toBeTruthy();
  });

  it('when every idea is already on the list the question has no Add 0 button, only the line', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    fake.loadSaved((w) => [
      w.ideaCreate(T0 + 500, 'eat', { name: 'Tacos' }),
      w.ideaCreate(T0 + 501, 'eat', { name: 'Pho' }),
    ]);
    await open(fake);
    await fireEvent.press(addAllButton(2));
    await settle();
    expect(screen.getByText('2 are already on our list. Skip them?')).toBeTruthy();
    // Skip is the default: there is nothing to add, so no button names a count of zero.
    expect(screen.queryByRole('button', { name: COPY.extra.addNToList(0) })).toBeNull();
    expect(screen.queryByTestId('earlier-confirm')).toBeNull();
    expect(screen.getByText(COPY.extra.nothingToAdd(2))).toBeTruthy();
    expect(fake.writes).toHaveLength(0);
    // Adding them anyway is still the person's choice.
    await fireEvent.press(screen.getByRole('radio', { name: COPY.extra.addThemAnyway }));
    expect(screen.queryByText(COPY.extra.nothingToAdd(2))).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addNToList(2) }));
    await settle();
    expect(fake.writes).toHaveLength(2);
  });

  it('when the space turns read-only mid run the run stops and the added count is shown', async () => {
    const fake = pairedWith(earlierOf(manyNames(10)));
    const release = holdWrite(fake, 3);
    await open(fake);
    await fireEvent.press(addAllButton(10));
    await settle();
    await act(async () => fake.setMode('readonly'));
    await act(async () => release());
    await settle();
    expect(screen.getByText(COPY.extra.readOnlyStopped(3))).toBeTruthy();
    expect(sharedNames(fake)).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
  });

  it('a saved run from a different earlier copy is dropped, not resumed', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    const store = createAddAllStore(db, SELF_DEVICE);
    await store.begin(['gone-1', 'gone-2'], 0);
    await store.mark(['gone-1', 'gone-2']);
    await open(fake);
    await settle();
    expect(addAllButton(2)).toBeTruthy();
    expect(await store.progress()).toEqual({ added: 0, total: 0 });
  });

  it('on iOS the start and the end are announced, not every step', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = pairedWith(earlierOf(manyNames(60)));
    await open(fake);
    await fireEvent.press(addAllButton(60));
    await settle();
    expect(say).toHaveBeenCalledWith(COPY.extra.addStarting(60));
    expect(say).toHaveBeenCalledWith(COPY.extra.finished(60, 0));
    expect(say.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('failures name the cause and keep the button', async () => {
    const fake = pairedWith(earlierOf(['Tacos', 'Pho']));
    fake.script({ ok: false, reason: 'seal_failed' });
    await open(fake);
    await fireEvent.press(addAllButton(2));
    await settle();
    expect(screen.getByText(COPY.extra.addFailed(0))).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addRest(2) }));
    await settle();
    expect(screen.getByText(COPY.extra.finished(2, 0))).toBeTruthy();
  });
});
