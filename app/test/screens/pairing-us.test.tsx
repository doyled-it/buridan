// The Us sheet and the avatars entry (pairing-screens plan, Task 24; design 6.4). Rows by mode, the
// partner's name through the sanitiser, no rename and no invented phone model, and the avatars button in
// the Ideas header and the Tonight toolbar with a badge that has words. `expo-router` is a fake whose
// `useRouter` is a spy and whose `useFocusEffect` runs its callback once on mount and exposes it.

import { act, fireEvent, screen, within } from '@testing-library/react-native';
import ReactNative, { AccessibilityInfo, Platform, View } from 'react-native';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import Tonight from '../../src/app/(tabs)/tonight';
import Us from '../../src/app/us';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { COPY } from '../../src/pairing/copy';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, modelWith } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockDismissTo = jest.fn();
const mockFocus: { cb: (() => void) | null } = { cb: null };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack, dismissTo: mockDismissTo }),
    useFocusEffect: (cb: () => void) => {
      mockFocus.cb = cb;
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
  mockFocus.cb = null;
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: '15', configurable: true });
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  // A handle that names the node by its testID, so a test can tell which control got focus.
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

const openUs = (fake: FakeSession) => renderWithSession(themed(<Us />), fake);

const NOW = 1_700_000_000_000;
const earlierModel = (n: number) =>
  modelWith((w) =>
    Array.from({ length: n }, (_, i) => w.ideaCreate(NOW + i, 'eat', { name: `Old ${i}` })),
  );

describe('the Us sheet by mode', () => {
  it('solo shows invite and join rows and no Leave', async () => {
    const fake = createFakeSession({ mode: 'solo' });
    await openUs(fake);
    await fireEvent.press(screen.getByRole('button', { name: COPY.us.invite }));
    expect(mockPush).toHaveBeenLastCalledWith('/pair/invite');
    await fireEvent.press(screen.getByRole('button', { name: 'My partner already started one' }));
    expect(mockPush).toHaveBeenLastCalledWith('/pair/join');
    expect(screen.queryByText(COPY.us.leave)).toBeNull();
    expect(screen.queryByText(COPY.us.earlier)).toBeNull();
    expect(screen.queryByTestId('us-connection')).toBeNull();
  });

  it('paired shows both names, the partner sanitised, and no edit control for the name', async () => {
    const fake = createFakeSession({
      mode: 'paired',
      selfName: 'Sam',
      partnerName: 'Al‮ex\u0007 ​',
    });
    fake.setStatus('live');
    await openUs(fake);
    expect(screen.getByText('Sam')).toBeTruthy();
    expect(screen.getByTestId('peer-name').props.children).toBe('Alex');
    expect(screen.queryByText(/‮/)).toBeNull();
    expect(screen.queryByRole('button', { name: /edit|rename|change name/i })).toBeNull();
    expect(screen.queryByDisplayValue('Sam')).toBeNull();
    expect(screen.queryByDisplayValue('Alex')).toBeNull();
    expect(within(screen.getByTestId('us-connection')).getByText('Live')).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.us.leave })).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.us.invite })).toBeNull();
  });

  it('the connection line follows the status', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setStatus('catching_up');
    await openUs(fake);
    expect(within(screen.getByTestId('us-connection')).getByText('Catching up')).toBeTruthy();
    await act(async () => fake.setStatus('offline'));
    expect(within(screen.getByTestId('us-connection')).getByText('Offline')).toBeTruthy();
    await act(async () => fake.setStatus('connecting'));
    expect(
      within(screen.getByTestId('us-connection')).getByText(COPY.extra.statusConnecting),
    ).toBeTruthy();
  });

  it('paired shows the earlier ideas row only when there are earlier ideas', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await openUs(fake);
    expect(screen.queryByRole('button', { name: COPY.us.earlier })).toBeNull();
    await act(async () => fake.setSoloCopy(earlierModel(3)));
    await fireEvent.press(screen.getByRole('button', { name: COPY.us.earlier }));
    expect(mockPush).toHaveBeenLastCalledWith('/earlier');
  });

  it('paired lists the active notices and leaves out the ones with no words', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setStatus('live');
    await openUs(fake);
    expect(screen.getByText(COPY.extra.noNotices)).toBeTruthy();
    await act(async () => fake.setNotices([{ code: 'update_required' }, { code: 'cannot_reach' }]));
    expect(screen.getAllByTestId(/^us-notice-/)).toHaveLength(1);
    expect(screen.getByText(/needs a newer Buridan/)).toBeTruthy();
    expect(screen.queryByText(COPY.extra.noNotices)).toBeNull();
  });

  it('says everything is working only while the connection is live (finding 2)', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await openUs(fake);
    for (const status of ['offline', 'connecting', 'catching_up'] as const) {
      await act(async () => fake.setStatus(status));
      expect(screen.queryByText(COPY.extra.noNotices)).toBeNull();
    }
    await act(async () => fake.setStatus('live'));
    expect(screen.getByText(COPY.extra.noNotices)).toBeTruthy();
  });

  it('readonly shows the ended entry and no Leave', async () => {
    const fake = createFakeSession({ mode: 'readonly', partnerName: 'Alex' });
    fake.setEnded({ model: modelWith(() => []), endedAtMs: BigInt(NOW), by: 'partner' });
    await openUs(fake);
    expect(screen.queryByText(COPY.us.leave)).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.us.invite })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.usEndedEntry }));
    // The ideas are on the list behind the sheet, so the row goes there; the banner holds the buttons
    // (finding 7).
    expect(mockDismissTo).toHaveBeenLastCalledWith('/');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('lost shows the recovery entry', async () => {
    const fake = createFakeSession({ mode: 'lost', boot: 'lost_keys', partnerName: 'Alex' });
    await openUs(fake);
    expect(screen.queryByText(COPY.us.leave)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.recoveryTitle }));
    expect(mockPush).toHaveBeenLastCalledWith('/recovery');
  });

  it('Close goes back', async () => {
    await openUs(createFakeSession());
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.close }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('no partner phone model is invented where the session does not know it', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await openUs(fake);
    expect(screen.queryByTestId('peer-model')).toBeNull();
    expect(screen.getByTestId('peer-card').props.accessibilityLabel).toBe('Alex');
  });

  it('at font scale 2 every row stays reachable', async () => {
    mockFontScale(2);
    const fake = createFakeSession({ mode: 'paired', selfName: 'Sam', partnerName: 'Alex' });
    fake.setSoloCopy(earlierModel(2));
    fake.setNotices([{ code: 'update_required' }]);
    await openUs(fake);
    const body = screen.getByTestId('us-body');
    for (const name of [COPY.us.earlier, COPY.us.leave]) {
      expect(within(body).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(body).getByTestId('us-connection')).toBeTruthy();
    expect(within(body).getByTestId('peer-card')).toBeTruthy();
    expect(within(body).getAllByTestId(/^us-notice-/)).toHaveLength(1);
  });
});

describe('the avatars button', () => {
  it('appears in the Ideas header and the Tonight toolbar', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await renderWithSession(themed(<Ideas />), fake);
    await fireEvent.press(screen.getByRole('button', { name: 'Us' }));
    expect(mockPush).toHaveBeenLastCalledWith('/us');
    await act(async () => screen.unmount());
    mockPush.mockClear();
    await renderWithSession(themed(<Tonight />), createFakeSession());
    await fireEvent.press(screen.getByRole('button', { name: 'Us' }));
    expect(mockPush).toHaveBeenLastCalledWith('/us');
  });

  it('the badge dot is present with a notice and the accessible name says so', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await renderWithSession(themed(<Ideas />), fake);
    expect(screen.queryByTestId('us-badge')).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.extra.usNeedsAttention })).toBeNull();
    await act(async () => fake.setNotices([{ code: 'update_required' }]));
    expect(screen.getByTestId('us-badge')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Us, needs attention' })).toBeTruthy();
    expect(COPY.extra.usNeedsAttention).toBe('Us, needs attention');
    await act(async () => fake.setNotices([]));
    expect(screen.queryByTestId('us-badge')).toBeNull();
  });

  it('a banner also shows the badge, and a notice with no words does not', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await renderWithSession(themed(<Ideas />), fake);
    await act(async () => fake.setNotices([{ code: 'cannot_reach' }]));
    expect(screen.queryByTestId('us-badge')).toBeNull();
    await act(async () => fake.setBanner('cannot_reach'));
    expect(screen.getByRole('button', { name: 'Us, needs attention' })).toBeTruthy();
  });

  it('the Us sheet focus returns to the avatars button on close', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    // One idea, so the list has its floating add control (the empty list has its own button instead).
    const fake = createFakeSession({ partnerName: 'Alex' });
    await fake.write(fake.drafts().ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Tacos' }));
    await renderWithSession(themed(<Ideas />), fake);
    expect(focus).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: 'Us' });
    await fireEvent.press(button);
    await act(async () => mockFocus.cb?.());
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith(handleFor('us-button'));
    // Coming back from another screen still goes to the add control, not the avatars button.
    focus.mockClear();
    await act(async () => mockFocus.cb?.());
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenLastCalledWith(handleFor('us-button'));
  });

  it('Tonight returns focus to the avatars button after the sheet closes', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await renderWithSession(themed(<Tonight />), createFakeSession());
    const button = screen.getByRole('button', { name: 'Us' });
    await fireEvent.press(button);
    await act(async () => mockFocus.cb?.());
    expect(focus).toHaveBeenLastCalledWith(handleFor('us-button'));
  });

  it('on iOS is an item of the native Ideas header, named for its state, and opens the sheet once', async () => {
    Platform.OS = 'ios';
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    await renderWithSession(themed(<Ideas />), fake);
    const header = within(screen.getByTestId('native-header'));
    expect(header.getByRole('button', { name: 'Us' })).toBeTruthy();
    await act(async () => fake.setNotices([{ code: 'update_required' }]));
    const button = header.getByRole('button', { name: 'Us, needs attention' });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(mockPush.mock.calls.filter((c) => c[0] === '/us')).toHaveLength(1);
  });

  it('on Android a paired phone shows the A and S avatars, keeps its name and the badge, and solo keeps the icon', async () => {
    const fake = createFakeSession({ mode: 'paired', selfName: 'Sam', partnerName: 'Alex' });
    await renderWithSession(themed(<Tonight />), fake);
    expect(
      within(screen.getByTestId('us-avatar-self', { hidden: true })).getByText('S', {
        hidden: true,
      }),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('us-avatar-partner', { hidden: true })).getByText('A', {
        hidden: true,
      }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Us' })).toBeTruthy();
    await act(async () => fake.setNotices([{ code: 'update_required' }]));
    expect(screen.getByRole('button', { name: 'Us, needs attention' })).toBeTruthy();
    expect(screen.getByTestId('us-badge')).toBeTruthy();
    expect(screen.getByTestId('us-avatar-partner', { hidden: true })).toBeTruthy();
  });

  it('solo on Android and paired on iOS show the people icon, not the avatars', async () => {
    await renderWithSession(themed(<Tonight />), createFakeSession({ mode: 'solo' }));
    expect(screen.queryByTestId('us-avatar-self', { hidden: true })).toBeNull();
    expect(screen.getAllByTestId('svg-path', { hidden: true }).length).toBeGreaterThan(0);
    await act(async () => screen.unmount());
    Platform.OS = 'ios';
    await renderWithSession(
      themed(<Tonight />),
      createFakeSession({ mode: 'paired', partnerName: 'Alex' }),
    );
    expect(screen.queryByTestId('us-avatar-self', { hidden: true })).toBeNull();
  });

  it('a quick second tap opens the sheet once', async () => {
    await renderWithSession(themed(<Tonight />), createFakeSession());
    const button = screen.getByRole('button', { name: 'Us' });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(mockPush.mock.calls.filter((c) => c[0] === '/us')).toHaveLength(1);
  });
});
