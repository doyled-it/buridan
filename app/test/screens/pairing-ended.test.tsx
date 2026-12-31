// The ended-space screen (pairing-screens plan, Task 28; design 6.5 and 8, mockup p-readonly). It shows
// the two read-only wordings, "Start a new list" and "Delete this copy". Deleting is the person's only
// copy of their ideas, so it asks first, names the outcome, runs once and keeps the copy when it fails.
// `expo-router` is a fake whose `useRouter` is a spy; the session is the fake from `support`.

import { act, fireEvent, screen, within } from '@testing-library/react-native';
import ReactNative, { AccessibilityInfo, Platform, View } from 'react-native';
import { capabilities } from '../../src/ideas/capabilities';
import { reactionView } from '@buridan/core';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import Ended from '../../src/app/ended';
import { COPY as IDEAS_COPY } from '../../src/ideas/copy';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { createAddAllStore } from '../../src/pairing/add-all-store';
import { COPY } from '../../src/pairing/copy';
import { formatDate } from '../../src/pairing/space-model';
import type { Launch } from '../../src/runtime/launch';
import { LaunchProvider } from '../../src/runtime/session-context';
import { routeGuards } from '../../src/shell/RootShell';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { NodeSqlDb } from '../runtime/session-fixtures';
import { createFakeSession, modelWith, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack }),
    useLocalSearchParams: () => mockParams.current,
    useNavigation: () => ({ setOptions: jest.fn() }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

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

const realOS = Platform.OS;
const realVersion = Platform.Version;

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.current = {};
  mockFontScale(1);
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: '15', configurable: true });
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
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
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
});

function themed(node: React.ReactElement): React.ReactElement {
  return (
    <ThemeProvider scheme="light">
      <ToastHost>{node}</ToastHost>
    </ThemeProvider>
  );
}

const DEC_3 = Date.UTC(2026, 11, 3, 12, 0, 0);
const DEC_3_TEXT = formatDate(DEC_3);

const ideasModel = (n: number) =>
  modelWith((w) =>
    Array.from({ length: n }, (_, i) => w.ideaCreate(DEC_3 + i, 'eat', { name: `Idea ${i}` })),
  );

function endedBy(by: 'self' | 'partner', ideas: number, partnerName = 'Alex'): FakeSession {
  const fake = createFakeSession({ mode: 'paired', partnerName });
  fake.setMode('readonly');
  fake.setEnded({ model: ideasModel(ideas), endedAtMs: BigInt(DEC_3), by });
  return fake;
}

const openEnded = (fake: FakeSession) => renderWithSession(themed(<Ended />), fake);
const deleteCalls = (fake: FakeSession): number =>
  fake.calls.filter((c) => c === 'deleteThisCopy').length;
const newListCalls = (fake: FakeSession): number =>
  fake.calls.filter((c) => c === 'startNewList').length;
const askToDelete = () =>
  fireEvent.press(screen.getByRole('button', { name: COPY.ended.deleteCopy }));
const confirmName = (n: number): string =>
  `Delete this copy and its ${n} ${n === 1 ? 'idea' : 'ideas'}`;
const confirmButton = (n: number) => screen.getByRole('button', { name: confirmName(n) });

describe('the two read-only wordings', () => {
  it('by self shows the left sentence', async () => {
    await openEnded(endedBy('self', 3));
    expect(
      screen.getByText(
        `You left this list on ${DEC_3_TEXT}. This is a read-only copy of your 3 ideas.`,
      ),
    ).toBeTruthy();
    expect(screen.getByText(COPY.ended.leftSelf(DEC_3_TEXT, 3))).toBeTruthy();
    expect(screen.queryByText(/You can still look through it/)).toBeNull();
    expect(screen.queryByText(/ended the shared list/)).toBeNull();
  });

  it('by partner shows the ended sentence with the sanitised name', async () => {
    await openEnded(endedBy('partner', 2, 'Al‮ex\u0007'));
    expect(
      screen.getByText(
        `Alex ended the shared list on ${DEC_3_TEXT}. This is a read-only copy of your 2 ideas. You can still look through it.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/‮/)).toBeNull();
    expect(screen.queryByText(/You left this list/)).toBeNull();
  });

  it('a partner whose name sanitises to nothing is named from the copy module', async () => {
    await openEnded(endedBy('partner', 1, '‮\u0007'));
    expect(
      screen.getByText(COPY.ended.partnerEnded(COPY.extra.partner, DEC_3_TEXT, 1)),
    ).toBeTruthy();
  });

  it('N counts live ideas in the ended copy', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.endOnLeave(true);
    for (const name of ['One', 'Two', 'Three']) {
      await fake.write(fake.drafts().ideaCreate(Number(fake.nowMs()), 'eat', { name }));
    }
    const first = [...fake.model().ideas.keys()][0] ?? '';
    await fake.write(fake.drafts().ideaDelete(Number(fake.nowMs()), first));
    await fake.leave();
    expect(fake.mode).toBe('readonly');
    await openEnded(fake);
    // Three were made and one was deleted: two live ideas, and the sentence and the button say so.
    expect(screen.getByText(/read-only copy of your 2 ideas\./)).toBeTruthy();
    await askToDelete();
    expect(confirmButton(2)).toBeTruthy();
  });

  it('one idea is singular', async () => {
    await openEnded(endedBy('self', 1));
    expect(screen.getByText(COPY.ended.leftSelf(DEC_3_TEXT, 1))).toBeTruthy();
    expect(screen.getByText(/read-only copy of your 1 idea\./)).toBeTruthy();
    await askToDelete();
    expect(confirmButton(1)).toBeTruthy();
  });

  it('the ended model contains no partner reaction', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.endOnLeave(true);
    await fake.write(fake.drafts().ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Thai' }));
    const id = [...fake.model().ideas.keys()][0] ?? '';
    await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), id, 'love'));
    fake.partnerWrites((w) => [w.reactionSet(Number(fake.nowMs()), id, 'love')]);
    expect(reactionView(fake.model(), id, 0).bothLove).toBe(true);
    await fake.leave();
    const ended = fake.endedCopy();
    expect(ended).not.toBeNull();
    // Through the fake's `endedCopy` (the real session strips the same way): only this phone's answer.
    if (ended === null) throw new Error('no ended copy');
    expect(reactionView(ended.model, id, 0).mine).toBe('love');
    expect(reactionView(ended.model, id, 0).bothLove).toBe(false);
    expect(reactionView(ended.model, id, 1).mine).toBeNull();
    await openEnded(fake);
    expect(screen.queryByText(IDEAS_COPY.bothLove)).toBeNull();
  });
});

describe('what the screen offers', () => {
  it('shows a heading, both actions and Close, and no add or edit control', async () => {
    await openEnded(endedBy('partner', 2));
    expect(screen.getByRole('header', { name: COPY.extra.endedTitle })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.ended.startNewList })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.ended.deleteCopy })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.extra.close })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(add|edit|new)\b/i })).toBeNull();
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
  });

  it('no add or edit control is reachable in readonly', async () => {
    const fake = endedBy('partner', 2);
    await renderWithSession(themed(<Ideas />), fake);
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(capabilities({ editable: false, mode: fake.mode, boot: fake.boot })).toEqual({
      canAdd: false,
      canReact: false,
      canEdit: false,
      canDelete: false,
      canLabel: false,
      notice: 'read_only',
    });
  });

  it('focus moves to the heading when the screen opens', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await openEnded(endedBy('self', 1));
    expect(focus).toHaveBeenCalledWith(handleFor('ended-title'));
  });

  it('Close goes back', async () => {
    await openEnded(endedBy('self', 1));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.close }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('a read-only copy with no ended record says it is read-only and still offers Delete this copy', async () => {
    const fake = createFakeSession({ mode: 'readonly' });
    await openEnded(fake);
    expect(screen.getByText(IDEAS_COPY.extra.readOnly)).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.ended.startNewList })).toBeNull();
    expect(screen.getByRole('button', { name: COPY.ended.deleteCopy })).toBeTruthy();
  });

  it('renders at 200 percent text with every control still there', async () => {
    mockFontScale(2);
    await openEnded(endedBy('partner', 41));
    expect(screen.getByRole('button', { name: COPY.ended.startNewList })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.ended.deleteCopy })).toBeTruthy();
    expect(screen.getByTestId('ended-body')).toBeTruthy();
  });
});

describe('Delete this copy', () => {
  it('asks first and names the outcome, runs deleteThisCopy once, then routes to first launch', async () => {
    const fake = endedBy('partner', 3);
    const release = fake.holdDeleteThisCopy();
    await openEnded(fake);
    expect(screen.queryByTestId('delete-dialog')).toBeNull();

    await askToDelete();
    const dialog = screen.getByTestId('delete-dialog');
    expect(within(dialog).getByText(COPY.extra.deleteCopyTitle)).toBeTruthy();
    expect(within(dialog).getByText(COPY.extra.deleteCopyBody)).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: 'Delete this copy and its 3 ideas' }),
    ).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: COPY.leave.cancel })).toBeTruthy();
    // Asking deletes nothing.
    expect(deleteCalls(fake)).toBe(0);

    // A double tap runs it once, and both buttons are disabled while it runs.
    await act(async () => {
      void fireEvent.press(confirmButton(3));
      void fireEvent.press(confirmButton(3));
    });
    expect(deleteCalls(fake)).toBe(1);
    expect(confirmButton(3).props.accessibilityState).toMatchObject({ busy: true });
    expect(
      screen.getByRole('button', { name: COPY.leave.cancel }).props.accessibilityState,
    ).toMatchObject({ disabled: true });
    expect(screen.getByText(COPY.extra.deleting)).toBeTruthy();
    // Cancel does nothing mid-delete.
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.getByTestId('delete-dialog')).toBeTruthy();

    await act(async () => release());
    expect(deleteCalls(fake)).toBe(1);
    // The session is back at first launch, which is what the root shell's guard sends to onboarding;
    // the screen itself navigates nowhere (the guard removes the whole main group).
    expect(fake.boot).toBe('first_launch');
    expect(routeGuards(fake.boot)).toEqual({ onboarding: true, main: false, recovery: false });
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('opened from the banner with ask=delete it shows the question at once, and Cancel falls back to the screen (finding 5)', async () => {
    mockParams.current = { ask: 'delete' };
    const fake = endedBy('partner', 3);
    await openEnded(fake);
    expect(screen.getByTestId('delete-dialog')).toBeTruthy();
    expect(deleteCalls(fake)).toBe(0);
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    expect(screen.getByRole('button', { name: COPY.ended.deleteCopy })).toBeTruthy();
  });

  it('opened with ask=start it shows the new list question at once; an unknown ask shows none', async () => {
    mockParams.current = { ask: 'start' };
    const fake = endedBy('partner', 3);
    await openEnded(fake);
    expect(screen.getByTestId('start-dialog')).toBeTruthy();
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    await screen.unmount();
    mockParams.current = { ask: 'whatever' };
    await openEnded(endedBy('partner', 3));
    expect(screen.queryByTestId('start-dialog')).toBeNull();
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
  });

  it('Cancel deletes nothing and gives focus back to the button', async () => {
    const fake = endedBy('self', 2);
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await openEnded(fake);
    await askToDelete();
    expect(focus).toHaveBeenLastCalledWith(handleFor('delete-dialog-title'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    expect(deleteCalls(fake)).toBe(0);
    expect(fake.mode).toBe('readonly');
    expect(focus).toHaveBeenLastCalledWith(handleFor('ended-delete'));
  });

  it('a failed delete keeps the copy and shows the error', async () => {
    const fake = endedBy('partner', 2);
    fake.failDeleteThisCopy(true);
    await openEnded(fake);
    await askToDelete();
    await fireEvent.press(confirmButton(2));
    expect(deleteCalls(fake)).toBe(1);
    // The copy and its sentence are untouched, the dialog stays with the reason next to the cause.
    expect(fake.mode).toBe('readonly');
    expect(fake.boot).toBe('normal');
    expect(fake.endedCopy()).not.toBeNull();
    expect(screen.getByTestId('delete-dialog')).toBeTruthy();
    expect(screen.getByTestId('delete-failure')).toBeTruthy();
    expect(screen.getByText(COPY.extra.deleteCopyFailed)).toBeTruthy();
    expect(screen.getByText(COPY.ended.partnerEnded('Alex', DEC_3_TEXT, 2))).toBeTruthy();
    // Both buttons are usable again, and Try again can succeed.
    const retry = screen.getByRole('button', { name: COPY.unreachable.tryAgain });
    expect(retry.props.accessibilityState).not.toMatchObject({ busy: true });
    expect(
      screen.getByRole('button', { name: COPY.leave.cancel }).props.accessibilityState,
    ).not.toMatchObject({ disabled: true });
    fake.failDeleteThisCopy(false);
    await fireEvent.press(retry);
    expect(deleteCalls(fake)).toBe(2);
    expect(fake.boot).toBe('first_launch');
    expect(screen.queryByText(COPY.extra.deleteCopyFailed)).toBeNull();
  });

  it('a failure then Cancel closes the dialog and the next ask starts clean', async () => {
    const fake = endedBy('self', 2);
    fake.failDeleteThisCopy(true);
    await openEnded(fake);
    await askToDelete();
    await fireEvent.press(confirmButton(2));
    expect(screen.getByText(COPY.extra.deleteCopyFailed)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    await askToDelete();
    expect(screen.queryByText(COPY.extra.deleteCopyFailed)).toBeNull();
    expect(screen.getByRole('button', { name: confirmName(2) })).toBeTruthy();
  });

  it('on iOS the progress and a failure are announced', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = endedBy('self', 2);
    fake.failDeleteThisCopy(true);
    const release = fake.holdDeleteThisCopy();
    await openEnded(fake);
    await askToDelete();
    await fireEvent.press(confirmButton(2));
    expect(say).toHaveBeenCalledWith(COPY.extra.deleting);
    await act(async () => release());
    expect(say).toHaveBeenCalledWith(COPY.extra.deleteCopyFailed);
  });

  it('works for a read-only copy with no ended record', async () => {
    const fake = createFakeSession({ mode: 'readonly' });
    await openEnded(fake);
    await askToDelete();
    // No ended record, so no count to name: the plain outcome.
    await fireEvent.press(
      screen.getByRole('button', { name: COPY.extra.deleteCopyConfirmNoCount }),
    );
    expect(deleteCalls(fake)).toBe(1);
    expect(fake.boot).toBe('first_launch');
  });
});

const startName = (n: number): string => COPY.extra.startNewListConfirm(n);
const startConfirm = (n: number) => screen.getByRole('button', { name: startName(n) });
const askToStart = () =>
  fireEvent.press(screen.getByRole('button', { name: COPY.ended.startNewList }));

describe('Start a new list', () => {
  it('asks first, naming the outcome and the count, and runs nothing until confirmed', async () => {
    const fake = endedBy('partner', 2);
    await openEnded(fake);
    await askToStart();
    expect(screen.getByTestId('start-dialog')).toBeTruthy();
    expect(screen.getByText(COPY.extra.startNewListTitle)).toBeTruthy();
    expect(screen.getByText(COPY.extra.startNewListBody)).toBeTruthy();
    expect(startConfirm(2)).toBeTruthy();
    expect(newListCalls(fake)).toBe(0);
  });

  it('names one idea, and an empty copy, in words', () => {
    expect(startName(1)).toBe('Start a new list with 1 idea');
    expect(startName(2)).toBe('Start a new list with 2 ideas');
    expect(startName(0)).toBe('Start a new, empty list');
  });

  it('Cancel and Android back close the question and run nothing', async () => {
    const fake = endedBy('self', 2);
    await openEnded(fake);
    await askToStart();
    await fireEvent.press(screen.getByTestId('start-cancel'));
    expect(screen.queryByTestId('start-dialog')).toBeNull();
    await askToStart();
    await fireEvent(screen.getByTestId('start-modal'), 'requestClose');
    expect(screen.queryByTestId('start-dialog')).toBeNull();
    expect(newListCalls(fake)).toBe(0);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('a double tap on the confirm runs the seam once, disables both buttons, then leaves the route', async () => {
    const fake = endedBy('partner', 2);
    const release = fake.holdStartNewList();
    await openEnded(fake);
    await askToStart();
    await act(async () => {
      void fireEvent.press(startConfirm(2));
      void fireEvent.press(startConfirm(2));
    });
    expect(newListCalls(fake)).toBe(1);
    expect(startConfirm(2).props.accessibilityState).toMatchObject({ busy: true });
    expect(screen.getByTestId('start-cancel').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(screen.getByTestId('start-progress')).toBeTruthy();
    await act(async () => release());
    expect(newListCalls(fake)).toBe(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
    // The session is solo with the same ideas.
    expect(fake.mode).toBe('solo');
  });

  it('forgets a finished Add all, so a second pairing starts from a clean panel', async () => {
    const db = new NodeSqlDb();
    const launch = { openNamedDb: async () => db } as unknown as Launch;
    const store = createAddAllStore(db, SELF_DEVICE);
    await store.begin(['a', 'b'], 0);
    await store.mark(['a', 'b']);
    expect(await store.progress()).toEqual({ added: 2, total: 2 });
    const fake = endedBy('self', 2);
    await renderWithSession(
      <LaunchProvider value={launch}>{themed(<Ended />)}</LaunchProvider>,
      fake,
    );
    // A failed start leaves the saved run alone.
    fake.startNewListResult({ ok: false, reason: 'failed' });
    await askToStart();
    await fireEvent.press(startConfirm(2));
    expect(await store.progress()).toEqual({ added: 2, total: 2 });
    // A start that worked forgets it.
    fake.startNewListResult({ ok: true });
    await fireEvent.press(screen.getByRole('button', { name: COPY.unreachable.tryAgain }));
    await act(async () => {});
    expect(fake.mode).toBe('solo');
    expect(await store.progress()).toEqual({ added: 0, total: 0 });
  });

  it('a failure keeps the copy and the question, says why next to the cause and offers Try again', async () => {
    const fake = endedBy('self', 2);
    fake.startNewListResult({ ok: false, reason: 'failed' });
    await openEnded(fake);
    await askToStart();
    await fireEvent.press(startConfirm(2));
    expect(screen.getByTestId('start-failure')).toBeTruthy();
    expect(screen.getByText(COPY.extra.startNewListFailed)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(fake.mode).toBe('readonly');
    expect(fake.endedCopy()).not.toBeNull();
    fake.startNewListResult({ ok: true });
    await fireEvent.press(screen.getByRole('button', { name: COPY.unreachable.tryAgain }));
    expect(newListCalls(fake)).toBe(2);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(fake.mode).toBe('solo');
  });

  it('not_available (the copy changed under the screen) is also a failure with the same words', async () => {
    const fake = endedBy('self', 2);
    fake.startNewListResult({ ok: false, reason: 'not_available' });
    await openEnded(fake);
    await askToStart();
    await fireEvent.press(startConfirm(2));
    expect(screen.getByText(COPY.extra.startNewListFailed)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('on iOS the progress and a failure are announced', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = endedBy('self', 2);
    fake.startNewListResult({ ok: false, reason: 'failed' });
    const release = fake.holdStartNewList();
    await openEnded(fake);
    await askToStart();
    await fireEvent.press(startConfirm(2));
    expect(say).toHaveBeenCalledWith(COPY.extra.startingNewList);
    await act(async () => release());
    expect(say).toHaveBeenCalledWith(COPY.extra.startNewListFailed);
  });

  it('the question works at 200 percent text with its body in a scroll view', async () => {
    mockFontScale(2);
    await openEnded(endedBy('partner', 41));
    await askToStart();
    expect(startConfirm(41)).toBeTruthy();
    expect(screen.getByTestId('start-cancel')).toBeTruthy();
    expect(screen.getByText(COPY.extra.startNewListBody)).toBeTruthy();
  });

  it('Delete this copy is disabled while the new list is being made', async () => {
    const fake = endedBy('self', 2);
    fake.holdStartNewList();
    await openEnded(fake);
    await askToStart();
    await fireEvent.press(startConfirm(2));
    expect(
      screen.getByRole('button', { name: COPY.ended.deleteCopy }).props.accessibilityState,
    ).toMatchObject({ disabled: true });
  });
});
