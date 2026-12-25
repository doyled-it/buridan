// The Leave dialog (pairing-screens plan, Task 27; design 8). "Leave this list" is irreversible for the
// shared copy, so the dialog names the outcome, sends once, disables both buttons while it runs and, on
// a failure, says why and changes nothing. The Us sheet is the screen; the Ideas list is rendered next
// to it to see what the person sees after the send. `expo-router` is a fake whose `useRouter` is a spy.

import { act, fireEvent, screen, within } from '@testing-library/react-native';
import ReactNative, { AccessibilityInfo, Platform, View } from 'react-native';
import { reactionView } from '@buridan/core';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import Us from '../../src/app/us';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { COPY as IDEAS_COPY } from '../../src/ideas/copy';
import { COPY } from '../../src/pairing/copy';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, PARTNER_DEVICE } from '../support/fake-session';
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

const paired = (): FakeSession => createFakeSession({ mode: 'paired', partnerName: 'Alex' });
const openUs = (fake: FakeSession) => renderWithSession(themed(<Us />), fake);
const leaveCalls = (fake: FakeSession): number => fake.calls.filter((c) => c === 'leave').length;
const askToLeave = () => fireEvent.press(screen.getByRole('button', { name: COPY.us.leave }));
const confirmButton = () => screen.getByRole('button', { name: COPY.leave.keepCopy });

describe('the Leave dialog', () => {
  it('the primary button text is the outcome', async () => {
    const fake = paired();
    await openUs(fake);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await askToLeave();
    const dialog = screen.getByTestId('leave-dialog');
    expect(within(dialog).getByText(COPY.extra.leaveTitle)).toBeTruthy();
    expect(within(dialog).getByText(COPY.extra.leaveBody('Alex'))).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: 'Leave and keep a read-only copy' }),
    ).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    // Asking sends nothing, and "delete everything" is never offered next to it.
    expect(leaveCalls(fake)).toBe(0);
    expect(screen.queryByText(COPY.leave.deleteEverything)).toBeNull();
  });

  it('the partner name in the sentence goes through the sanitiser', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Al‮ex\u0007' });
    await openUs(fake);
    await askToLeave();
    expect(screen.getByText(COPY.extra.leaveBody('Alex'))).toBeTruthy();
    expect(screen.queryByText(/‮/)).toBeNull();
  });

  it('a partner whose name sanitises to nothing is named from the copy module', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: '\u202E\u0007' });
    await openUs(fake);
    await askToLeave();
    expect(screen.getByText(COPY.extra.leaveBody(COPY.extra.partner))).toBeTruthy();
  });

  it('on iOS the progress and a failure are announced', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = paired();
    const release = fake.holdLeave();
    fake.leaveResult({ ok: false, reason: 'network' });
    await openUs(fake);
    await askToLeave();
    expect(say).not.toHaveBeenCalled();
    await fireEvent.press(confirmButton());
    expect(say).toHaveBeenCalledWith(COPY.extra.leaving);
    expect(say).toHaveBeenCalledTimes(1);
    await act(async () => release());
    expect(say).toHaveBeenLastCalledWith(COPY.extra.leaveFailed);
    expect(say).toHaveBeenCalledTimes(2);
  });

  it('a double tap sends leave once and both buttons are disabled while it runs', async () => {
    const fake = paired();
    fake.endOnLeave(true);
    const release = fake.holdLeave();
    await openUs(fake);
    await askToLeave();
    await act(async () => {
      void fireEvent.press(confirmButton());
      void fireEvent.press(confirmButton());
    });
    expect(leaveCalls(fake)).toBe(1);
    expect(confirmButton().props.accessibilityState).toMatchObject({ busy: true });
    expect(
      screen.getByRole('button', { name: COPY.leave.cancel }).props.accessibilityState,
    ).toMatchObject({
      disabled: true,
    });
    // A progress line the person can hear, and Cancel does nothing while the send is out.
    expect(screen.getByText(COPY.extra.leaving)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.getByTestId('leave-dialog')).toBeTruthy();
    await act(async () => release());
    expect(leaveCalls(fake)).toBe(1);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
  });

  it('network failure keeps the list editable and offers Try again', async () => {
    const fake = paired();
    fake.leaveResult({ ok: false, reason: 'network' });
    await openUs(fake);
    await askToLeave();
    await fireEvent.press(confirmButton());
    const dialog = screen.getByTestId('leave-dialog');
    expect(within(dialog).getByText(COPY.extra.leaveFailed)).toBeTruthy();
    expect(within(dialog).queryByText(COPY.extra.leaving)).toBeNull();
    // Nothing changed here: still paired, still editable, the row is still there.
    expect(fake.mode).toBe('paired');
    expect(screen.getByTestId('us-row-leave')).toBeTruthy();
    // Both buttons work again, and Try again sends once more.
    expect(
      within(dialog).getByRole('button', { name: COPY.leave.cancel }).props.accessibilityState,
    ).toMatchObject({ disabled: false });
    const retry = within(dialog).getByRole('button', { name: COPY.unreachable.tryAgain });
    expect(leaveCalls(fake)).toBe(1);
    fake.leaveResult({ ok: true });
    fake.endOnLeave(true);
    await fireEvent.press(retry);
    expect(leaveCalls(fake)).toBe(2);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    expect(fake.mode).toBe('readonly');
  });

  it('refused shows its own sentence', async () => {
    const fake = paired();
    fake.leaveResult({ ok: false, reason: 'refused' });
    await openUs(fake);
    await askToLeave();
    await fireEvent.press(confirmButton());
    const dialog = screen.getByTestId('leave-dialog');
    expect(within(dialog).getByText(COPY.extra.leaveRefused)).toBeTruthy();
    expect(within(dialog).queryByText(COPY.extra.leaveFailed)).toBeNull();
    expect(COPY.extra.leaveRefused).not.toBe(COPY.extra.leaveFailed);
    expect(within(dialog).getByRole('button', { name: COPY.unreachable.tryAgain })).toBeTruthy();
    expect(fake.mode).toBe('paired');
  });

  it('a failed send then Cancel closes the dialog and the next ask starts clean', async () => {
    const fake = paired();
    fake.leaveResult({ ok: false, reason: 'network' });
    await openUs(fake);
    await askToLeave();
    await fireEvent.press(confirmButton());
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await askToLeave();
    expect(screen.queryByText(COPY.extra.leaveFailed)).toBeNull();
    expect(confirmButton()).toBeTruthy();
  });

  it('success shows the read-only copy with the partner’s reactions absent', async () => {
    const fake = paired();
    fake.endOnLeave(true);
    const idea = await fake.write(
      fake.drafts().ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Thai takeout' }),
    );
    expect(idea.ok).toBe(true);
    const id = [...fake.model().ideas.keys()][0] ?? '';
    await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), id, 'love'));
    fake.partnerWrites((w) => [w.reactionSet(Number(fake.nowMs()), id, 'love')]);
    await renderWithSession(
      themed(
        <>
          <Ideas />
          <Us />
        </>,
      ),
      fake,
    );
    expect(screen.getByText(IDEAS_COPY.bothLove)).toBeTruthy();
    expect(screen.queryByTestId('space-banner')).toBeNull();

    await askToLeave();
    await fireEvent.press(confirmButton());
    expect(leaveCalls(fake)).toBe(1);

    // The dialog is gone and the copy is read-only: the banner says so, the list is still readable and
    // the partner's side of every answer is not on the phone.
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    expect(fake.mode).toBe('readonly');
    expect(screen.getByText(/^You left the shared list on /)).toBeTruthy();
    expect(screen.getByText(/^This is a read-only copy of your 1 idea\./)).toBeTruthy();
    expect(screen.getByText(/Thai takeout/)).toBeTruthy();
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByText(IDEAS_COPY.bothLove)).toBeNull();
    expect(reactionView(fake.model(), id, 1).mine).toBeNull();
    expect(reactionView(fake.model(), id, 0).bothLove).toBe(false);
    // The Us sheet offers the ended entry now and no Leave.
    expect(screen.getByRole('button', { name: COPY.extra.usEndedEntry })).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.us.leave })).toBeNull();
    // Success never navigates by itself.
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('Cancel changes nothing and gives focus back to the Leave row', async () => {
    const fake = paired();
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await openUs(fake);
    await askToLeave();
    // Focus moved into the dialog on open.
    expect(focus).toHaveBeenLastCalledWith(handleFor('leave-dialog-title'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    expect(leaveCalls(fake)).toBe(0);
    expect(fake.mode).toBe('paired');
    expect(screen.getByTestId('us-row-leave')).toBeTruthy();
    expect(focus).toHaveBeenLastCalledWith(handleFor('us-row-leave'));
  });

  it('the dialog goes away if the space ends underneath it', async () => {
    const fake = paired();
    await openUs(fake);
    await askToLeave();
    await act(async () => fake.setMode('readonly'));
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
  });

  it('the Leave this list button on a notice opens the same dialog', async () => {
    const fake = paired();
    fake.setNotices([{ code: 'equivocation', device: PARTNER_DEVICE }]);
    await openUs(fake);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    const banner = screen.getByTestId('us-notice-equivocation');
    await fireEvent.press(within(banner).getByRole('button', { name: COPY.us.leave }));
    expect(screen.getByTestId('leave-dialog')).toBeTruthy();
    expect(leaveCalls(fake)).toBe(0);
  });

  it('leave is not offered in solo or readonly', async () => {
    const solo = createFakeSession({ mode: 'solo' });
    const first = await openUs(solo);
    expect(screen.queryByRole('button', { name: COPY.us.leave })).toBeNull();
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await act(async () => first.unmount());

    const ended = createFakeSession({ mode: 'readonly', partnerName: 'Alex' });
    await openUs(ended);
    expect(screen.queryByRole('button', { name: COPY.us.leave })).toBeNull();
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
  });
});
