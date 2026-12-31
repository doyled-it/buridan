// The recovery screens (pairing-screens plan, Task 31; design 8). A phone whose keys are lost, do not match
// the database, are unreadable, or are present with an empty database (a reinstall) shows `/recovery`.
// Every wiping action asks first, names the outcome, runs once and keeps the state when it fails.
// `expo-router` is a fake whose `useRouter` is a spy; the session is the fake from `support`.

import { act, fireEvent, screen, within } from '@testing-library/react-native';
import ReactNative, { AccessibilityInfo, Platform, View } from 'react-native';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import Recovery from '../../src/app/recovery';
import { capabilities } from '../../src/ideas/capabilities';
import { COPY as IDEAS_COPY } from '../../src/ideas/copy';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { COPY } from '../../src/pairing/copy';
import { recoveryBoot, recoveryModel } from '../../src/pairing/recovery-model';
import { adaptUs } from '../../src/pairing/us-session';
import type { BootState } from '../../src/runtime/app-session';
import { routeGuards } from '../../src/shell/RootShell';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack }),
    useLocalSearchParams: () => ({}),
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

const lostBoot = (boot: BootState, o: { recorded?: boolean } = {}): FakeSession =>
  createFakeSession({
    boot,
    mode: boot === 'keys_present_db_empty' ? 'solo' : 'lost',
    oldListRecorded: o.recorded ?? false,
  });

const open = (fake: FakeSession) => renderWithSession(themed(<Recovery />), fake);
const count = (fake: FakeSession, name: string): number =>
  fake.calls.filter((c) => c === name).length;

const TRY_AGAIN = COPY.unreachable.tryAgain;
const START = COPY.recovery.startNewList;
const LEAVE_AND_START = COPY.recovery.leaveOldThenNew;
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const button = (name: string) => screen.getByRole('button', { name });
const has = (name: string): boolean => screen.queryByRole('button', { name }) !== null;

describe('keys_unreadable', () => {
  it('keys_unreadable offers Try again and after 3 failures offers Start a new list', async () => {
    const fake = lostBoot('keys_unreadable');
    const release = fake.holdRetryKeys();
    await open(fake);
    expect(screen.getByRole('header', { name: COPY.extra.recoveryUnreadableTitle })).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryUnreadableBody)).toBeTruthy();
    expect(has(TRY_AGAIN)).toBe(true);
    expect(has(START)).toBe(false);
    expect(has(LEAVE_AND_START)).toBe(false);

    // A double tap asks the session once; the button shows progress and the rest is disabled.
    await act(async () => {
      void fireEvent.press(button(TRY_AGAIN));
      void fireEvent.press(button(TRY_AGAIN));
    });
    expect(count(fake, 'retryKeys')).toBe(1);
    expect(button(TRY_AGAIN).props.accessibilityState).toMatchObject({ busy: true });
    expect(screen.getByTestId('recovery-progress')).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryChecking)).toBeTruthy();
    expect(button(COPY.extra.close).props.accessibilityState).toMatchObject({ disabled: true });

    await act(async () => release());
    // The first failure is said next to the cause; two more failures open the way to a new list.
    expect(fake.keysRetryFailures()).toBe(1);
    expect(screen.getByTestId('recovery-failure')).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryStillUnreadable)).toBeTruthy();
    expect(has(START)).toBe(false);
    await press(TRY_AGAIN);
    expect(fake.keysRetryFailures()).toBe(2);
    expect(has(START)).toBe(false);
    await press(TRY_AGAIN);
    expect(fake.keysRetryFailures()).toBe(3);
    expect(has(START)).toBe(true);
    expect(has(TRY_AGAIN)).toBe(true);
    expect(screen.getByText(COPY.extra.recoveryUnreadableStuck)).toBeTruthy();
    // Only Try again changed anything so far: nothing was wiped.
    expect(count(fake, 'wipeStartNewList')).toBe(0);
    expect(fake.boot).toBe('keys_unreadable');
  });

  it('a Try again that works leaves the recovery state and says so', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = lostBoot('keys_unreadable');
    fake.retryKeysResult('readable');
    await open(fake);
    await press(TRY_AGAIN);
    expect(fake.boot).toBe('normal');
    expect(recoveryModel(adaptUs(fake).snapshot())).toBeNull();
    expect(screen.queryByRole('button', { name: TRY_AGAIN })).toBeNull();
    expect(say).toHaveBeenCalledWith(COPY.extra.recoveryChecking);
    expect(say).toHaveBeenLastCalledWith(COPY.extra.recoveryReadable);
  });

  it('on iOS a failed try is announced where it appears', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = lostBoot('keys_unreadable');
    await open(fake);
    await press(TRY_AGAIN);
    expect(say).toHaveBeenCalledWith(COPY.extra.recoveryChecking);
    expect(say).toHaveBeenLastCalledWith(COPY.extra.recoveryStillUnreadable);
  });
});

describe('lost_keys and mismatch', () => {
  it('lost_keys offers Start a new list', async () => {
    const fake = lostBoot('lost_keys');
    await open(fake);
    expect(screen.getByRole('header', { name: COPY.extra.recoveryTitle })).toBeTruthy();
    // The design's words, with the partner named by the stand-in (the name is not known on this boot).
    expect(screen.getByText(COPY.recovery.body('your partner'))).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryKeysGone)).toBeTruthy();
    expect(has(START)).toBe(true);
    expect(has(TRY_AGAIN)).toBe(false);
    expect(has(LEAVE_AND_START)).toBe(false);
    expect(has(COPY.extra.close)).toBe(true);
  });

  it('mismatch explains itself and offers Start a new list', async () => {
    await open(lostBoot('mismatch'));
    expect(screen.getByText(COPY.recovery.body('your partner'))).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryMismatch)).toBeTruthy();
    expect(has(START)).toBe(true);
    expect(has(TRY_AGAIN)).toBe(false);
  });

  it('Close goes back to the read-only list', async () => {
    await open(lostBoot('lost_keys'));
    await press(COPY.extra.close);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('focus moves to the heading when the screen opens', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await open(lostBoot('lost_keys'));
    expect(focus).toHaveBeenCalledWith(handleFor('recovery-title'));
  });
});

describe('keys_present_db_empty with a recorded old list', () => {
  const recorded = (): FakeSession => lostBoot('keys_present_db_empty', { recorded: true });

  it('offers to leave the old list and to start a new one, and nothing to close to', async () => {
    await open(recorded());
    expect(screen.getByText(COPY.recovery.body('your partner'))).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryKeysHere)).toBeTruthy();
    expect(has(LEAVE_AND_START)).toBe(true);
    expect(has(START)).toBe(true);
    // Nothing is behind this screen (the database is empty), so there is no Close.
    expect(has(COPY.extra.close)).toBe(false);
  });

  it('leave and start new calls leaveOldThenStartNew once and shows a failure without wiping', async () => {
    const fake = recorded();
    fake.leaveOldResult({ ok: false });
    const release = fake.holdLeaveOld();
    await open(fake);

    await press(LEAVE_AND_START);
    const dialog = screen.getByTestId('recovery-leave-dialog');
    // Asking changes nothing, and the question says what leaving does.
    expect(count(fake, 'leaveOldThenStartNew')).toBe(0);
    expect(within(dialog).getByText(COPY.extra.recoveryLeaveTitle)).toBeTruthy();
    expect(within(dialog).getByText(COPY.extra.recoveryLeaveBody)).toBeTruthy();

    const confirm = (): ReturnType<typeof button> =>
      within(dialog).getByRole('button', { name: COPY.extra.recoveryLeaveConfirm });
    await act(async () => {
      void fireEvent.press(confirm());
      void fireEvent.press(confirm());
    });
    expect(count(fake, 'leaveOldThenStartNew')).toBe(1);
    expect(confirm().props.accessibilityState).toMatchObject({ busy: true });
    expect(
      within(dialog).getByRole('button', { name: COPY.leave.cancel }).props.accessibilityState,
    ).toMatchObject({ disabled: true });
    expect(screen.getByText(COPY.extra.recoveryLeaving)).toBeTruthy();

    await act(async () => release());
    // The failure stays in the dialog next to the cause; the phone is exactly as it was.
    expect(screen.getByTestId('recovery-leave-failure')).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryLeaveFailed)).toBeTruthy();
    expect(fake.boot).toBe('keys_present_db_empty');
    expect(fake.oldListRecorded()).toBe(true);
    expect(count(fake, 'wipeStartNewList')).toBe(0);
    expect(count(fake, 'deleteThisCopy')).toBe(0);

    // Try again asks once more, and a success starts over from first launch.
    fake.leaveOldResult({ ok: true });
    await fireEvent.press(within(dialog).getByRole('button', { name: TRY_AGAIN }));
    expect(count(fake, 'leaveOldThenStartNew')).toBe(2);
    expect(fake.boot).toBe('first_launch');
    expect(screen.queryByTestId('recovery-leave-dialog')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('a leave that works says it left, not the Start copy', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = recorded();
    fake.leaveOldResult({ ok: true });
    await open(fake);
    await press(LEAVE_AND_START);
    await fireEvent.press(
      within(screen.getByTestId('recovery-leave-dialog')).getByRole('button', {
        name: COPY.extra.recoveryLeaveConfirm,
      }),
    );
    expect(count(fake, 'leaveOldThenStartNew')).toBe(1);
    expect(say).toHaveBeenLastCalledWith(COPY.extra.recoveryLeaveDone);
    expect(say.mock.calls.map(([m]) => m)).not.toContain(COPY.extra.recoveryStartDone);
  });

  it('Cancel leaves nothing and gives focus back to the button', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    const fake = recorded();
    await open(fake);
    await press(LEAVE_AND_START);
    expect(focus).toHaveBeenLastCalledWith(handleFor('recovery-leave-dialog-title'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('recovery-leave-dialog')).toBeNull();
    expect(count(fake, 'leaveOldThenStartNew')).toBe(0);
    expect(focus).toHaveBeenLastCalledWith(handleFor('recovery-leave'));
  });

  it('without a recorded old list the boot is the onboarding one, not recovery', async () => {
    const fake = lostBoot('keys_present_db_empty', { recorded: false });
    expect(recoveryBoot(fake.boot, fake.oldListRecorded())).toBe(false);
    expect(routeGuards(fake.boot, fake.oldListRecorded())).toEqual({
      onboarding: true,
      main: false,
      recovery: false,
    });
    await open(fake);
    expect(screen.queryByTestId('recovery-title')).toBeNull();
    expect(screen.queryByRole('button', { name: START })).toBeNull();
  });
});

describe('every wiping action confirms with the outcome named', () => {
  it('every wiping action confirms with the outcome named', async () => {
    // Start a new list, on a boot with a read-only copy that would be deleted.
    const fake = lostBoot('lost_keys');
    const release = fake.holdWipeStart();
    await open(fake);

    await press(START);
    // Asking deletes nothing.
    expect(count(fake, 'wipeStartNewList')).toBe(0);
    const dialog = screen.getByTestId('recovery-start-dialog');
    expect(within(dialog).getByText(COPY.extra.recoveryStartTitle)).toBeTruthy();
    // The outcome: the old copy on this phone is deleted and cannot be recovered.
    expect(within(dialog).getByText(COPY.extra.recoveryStartBody)).toBeTruthy();
    expect(COPY.extra.recoveryStartBody).toMatch(/deleted and cannot be recovered/);
    const confirm = (): ReturnType<typeof button> =>
      within(dialog).getByRole('button', { name: COPY.extra.recoveryStartConfirm });
    expect(within(dialog).getByRole('button', { name: COPY.leave.cancel })).toBeTruthy();

    // A double tap wipes once; both buttons are disabled while it runs and Cancel does nothing.
    await act(async () => {
      void fireEvent.press(confirm());
      void fireEvent.press(confirm());
    });
    expect(count(fake, 'wipeStartNewList')).toBe(1);
    expect(confirm().props.accessibilityState).toMatchObject({ busy: true });
    expect(screen.getByText(COPY.extra.startingNewList)).toBeTruthy();
    await fireEvent.press(within(dialog).getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.getByTestId('recovery-start-dialog')).toBeTruthy();

    await act(async () => release());
    expect(count(fake, 'wipeStartNewList')).toBe(1);
    // The session is at first launch, which the root shell's guard sends to onboarding: nothing here
    // navigates, and the recovery state is over.
    expect(fake.boot).toBe('first_launch');
    expect(recoveryBoot(fake.boot, fake.oldListRecorded())).toBe(false);
    expect(screen.queryByTestId('recovery-start-dialog')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('a failed wipe keeps the question and the state, and Try again runs it once more', async () => {
    const fake = lostBoot('lost_keys');
    fake.failWipeStart(true);
    await open(fake);
    await press(START);
    const dialog = screen.getByTestId('recovery-start-dialog');
    await fireEvent.press(
      within(dialog).getByRole('button', { name: COPY.extra.recoveryStartConfirm }),
    );
    expect(count(fake, 'wipeStartNewList')).toBe(1);
    expect(screen.getByTestId('recovery-start-failure')).toBeTruthy();
    expect(screen.getByText(COPY.extra.recoveryStartFailed)).toBeTruthy();
    expect(fake.boot).toBe('lost_keys');
    // The button now says Try again, and the question is still the same one.
    expect(
      within(dialog).queryByRole('button', { name: COPY.extra.recoveryStartConfirm }),
    ).toBeNull();
    fake.failWipeStart(false);
    await fireEvent.press(within(dialog).getByRole('button', { name: TRY_AGAIN }));
    expect(count(fake, 'wipeStartNewList')).toBe(2);
    expect(fake.boot).toBe('first_launch');
  });

  it('Start a new list after three failed tries asks the same question', async () => {
    const fake = lostBoot('keys_unreadable');
    fake.setKeysRetryFailures(3);
    await open(fake);
    await press(START);
    expect(screen.getByTestId('recovery-start-dialog')).toBeTruthy();
    expect(count(fake, 'wipeStartNewList')).toBe(0);
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('recovery-start-dialog')).toBeNull();
    expect(count(fake, 'wipeStartNewList')).toBe(0);
  });

  it('on iOS the progress and a failure are announced', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = lostBoot('lost_keys');
    fake.failWipeStart(true);
    const release = fake.holdWipeStart();
    await open(fake);
    await press(START);
    await fireEvent.press(
      within(screen.getByTestId('recovery-start-dialog')).getByRole('button', {
        name: COPY.extra.recoveryStartConfirm,
      }),
    );
    expect(say).toHaveBeenCalledWith(COPY.extra.startingNewList);
    await act(async () => release());
    expect(say).toHaveBeenLastCalledWith(COPY.extra.recoveryStartFailed);
    // Said once, where it appears, not again by the screen.
    expect(say.mock.calls.filter(([m]) => m === COPY.extra.recoveryStartFailed)).toHaveLength(1);
  });
});

describe('which boots reach the route', () => {
  it('the normal boot never shows the recovery route', async () => {
    for (const recorded of [false, true]) {
      expect(recoveryBoot('normal', recorded)).toBe(false);
      expect(routeGuards('normal', recorded)).toEqual({
        onboarding: false,
        main: true,
        recovery: false,
      });
    }
    // Rendered anyway (a stale link), the screen draws nothing of its own.
    const fake = createFakeSession({ boot: 'normal', mode: 'solo' });
    await open(fake);
    expect(screen.queryByTestId('recovery-title')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('only the four keys boots are recovery boots, with the old list needed for the reinstall one', () => {
    const boots: BootState[] = [
      'normal',
      'first_launch',
      'keys_present_db_empty',
      'lost_keys',
      'mismatch',
      'keys_unreadable',
      'db_unreadable',
      'update_needed',
    ];
    expect(boots.filter((b) => recoveryBoot(b, false))).toEqual([
      'lost_keys',
      'mismatch',
      'keys_unreadable',
    ]);
    expect(boots.filter((b) => recoveryBoot(b, true))).toEqual([
      'keys_present_db_empty',
      'lost_keys',
      'mismatch',
      'keys_unreadable',
    ]);
  });

  it('the guard keeps the read-only list reachable for the boots that have a copy to read', () => {
    expect(routeGuards('lost_keys')).toEqual({ onboarding: false, main: true, recovery: true });
    expect(routeGuards('mismatch')).toEqual({ onboarding: false, main: true, recovery: true });
    expect(routeGuards('keys_unreadable')).toEqual({
      onboarding: false,
      main: true,
      recovery: true,
    });
    // The reinstall boot has no database to read: recovery is the only screen.
    expect(routeGuards('keys_present_db_empty', true)).toEqual({
      onboarding: false,
      main: false,
      recovery: true,
    });
    // The state a successful start-over leaves behind is onboarding, not recovery.
    expect(routeGuards('first_launch', true)).toEqual({
      onboarding: true,
      main: false,
      recovery: false,
    });
  });

  it('db_unreadable and update_needed stay on the session gate, not on this route', () => {
    for (const boot of ['db_unreadable', 'update_needed'] as const) {
      expect(recoveryBoot(boot, true)).toBe(false);
      expect(routeGuards(boot, true).recovery).toBe(false);
    }
  });
});

describe('the ideas screens for these boots stay read-only as before', () => {
  it('the ideas screens for these boots stay read-only as before', async () => {
    for (const boot of ['lost_keys', 'mismatch', 'keys_unreadable'] as const) {
      expect(capabilities({ editable: false, mode: 'lost', boot })).toEqual({
        canAdd: false,
        canReact: false,
        canEdit: false,
        canDelete: false,
        canLabel: false,
        notice: 'read_only',
      });
    }
    // Rendered over a real recovery boot, the list shows its notice and no write control.
    const fake = lostBoot('lost_keys');
    await renderWithSession(themed(<Ideas />), fake);
    expect(screen.getByText(IDEAS_COPY.extra.readOnly)).toBeTruthy();
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByTestId('add-idea')).toBeNull();
    expect(screen.queryByTestId('reaction-button')).toBeNull();
  });
});

describe('layout', () => {
  it('renders at 200 percent text with every control still there', async () => {
    mockFontScale(2);
    await open(lostBoot('keys_present_db_empty', { recorded: true }));
    expect(has(LEAVE_AND_START)).toBe(true);
    expect(has(START)).toBe(true);
    expect(screen.getByTestId('recovery-body')).toBeTruthy();
  });
});
