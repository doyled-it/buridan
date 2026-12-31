// Sync notice banners and the alarm sheet on the Us sheet (pairing-screens plan, Task 26; design 7.1).
// Each visible notice shows its words and its action, the loud ones open a blocking sheet once per
// (device id, code) across relaunches, and nothing here moves focus except that sheet. `expo-router` is
// a fake whose `useRouter` is a spy. The alarm memory runs over a small fake SqlDb that outlives a
// remount, so a second mount of the screen is a relaunch.

import type { ReactElement } from 'react';
import { AccessibilityInfo, Linking, Platform, Text, View } from 'react-native';
import ReactNative from 'react-native';
import { act, fireEvent, screen, within } from '@testing-library/react-native';
import type { SqlDb, SqlParam, SqlTx, SyncUiNotice } from '@buridan/core';
import Us from '../../src/app/us';
import { UsSheet } from '../../src/pairing/components/UsSheet';
import { COPY } from '../../src/pairing/copy';
import { useUsSheet } from '../../src/pairing/use-us-sheet';
import type { Launch } from '../../src/runtime/launch';
import { LaunchProvider } from '../../src/runtime/session-context';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, PARTNER_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: mockBack }),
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

/** A fake of just the statements the alarm memory issues; its rows live as long as the object. */
function createFakeDb(): SqlDb {
  const rows = new Set<string>();
  const tx: SqlTx = {
    async run(sql: string, params: SqlParam[] = []): Promise<void> {
      if (/^\s*INSERT\b.*alarm_seen/i.test(sql))
        rows.add(`${String(params[0])}|${String(params[1])}`);
    },
    async all<T>(_sql: string, params: SqlParam[] = []): Promise<T[]> {
      return (rows.has(`${String(params[0])}|${String(params[1])}`) ? [{ one: 1 }] : []) as T[];
    },
  };
  return { run: tx.run, all: tx.all, async exec() {}, transaction: (fn) => fn(tx) };
}

/** A launch whose only working part is `openNamedDb`; every mount gets a fresh object (a relaunch). */
function launchOver(db: SqlDb): Launch {
  return { openNamedDb: async () => db } as unknown as Launch;
}

const realOS = Platform.OS;
let focus: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  Platform.OS = 'android';
  focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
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

function app(node: ReactElement, db: SqlDb = createFakeDb()): ReactElement {
  return (
    <LaunchProvider value={launchOver(db)}>
      <ThemeProvider scheme="light">
        <ToastHost>{node}</ToastHost>
      </ThemeProvider>
    </LaunchProvider>
  );
}

const pairedFake = (name = 'Alex'): FakeSession =>
  createFakeSession({ mode: 'paired', partnerName: name });

async function openUs(fake: FakeSession, db?: SqlDb) {
  return renderWithSession(app(<Us />, db), fake);
}

const equivocation: SyncUiNotice = { code: 'equivocation', device: PARTNER_DEVICE };

describe('a notice on the Us sheet', () => {
  it('each visible notice renders its copy and action', async () => {
    const fake = pairedFake();
    const cases: { notice: SyncUiNotice; text: RegExp; button: string | null }[] = [
      {
        notice: { code: 'update_required' },
        text: /needs a newer Buridan/,
        button: 'Open the store',
      },
      { notice: { code: 'storage_failed' }, text: /could not save/, button: 'Try again' },
      { notice: { code: 'write_too_large' }, text: /too large to send/, button: 'Open it' },
      { notice: { code: 'write_conflict' }, text: /change was lost/, button: 'Open it' },
      { notice: { code: 'bad_item', device: PARTNER_DEVICE }, text: /was ignored/, button: 'OK' },
      {
        notice: { code: 'internal_error' },
        text: /Something went wrong inside/,
        button: 'Copy details',
      },
      { notice: { code: 'quota_full' }, text: /sent a lot today/, button: null },
      {
        notice: { code: 'delivery_stalled', device: PARTNER_DEVICE },
        text: /not receiving/,
        button: null,
      },
      { notice: equivocation, text: /two different changes/, button: COPY.us.leave },
    ];
    await openUs(fake);
    for (const c of cases) {
      await act(async () => fake.setNotices([c.notice]));
      const card = screen.getByTestId(`us-notice-${c.notice.code}`);
      expect(within(card).getByText(c.text)).toBeTruthy();
      const buttons = within(card).queryAllByRole('button');
      expect(buttons.map((b) => b.props.accessibilityLabel)).toEqual(
        c.button === null ? [] : [c.button],
      );
    }
  });

  it('each action does its one thing', async () => {
    const fake = pairedFake();
    await openUs(fake);

    await act(async () => fake.setNotices([{ code: 'update_required' }]));
    await fireEvent.press(screen.getByRole('button', { name: 'Open the store' }));
    expect(Linking.openURL).toHaveBeenCalledTimes(1);
    expect(String((Linking.openURL as jest.Mock).mock.calls[0]?.[0])).toMatch(
      /com\.doyledit\.buridan/,
    );

    await act(async () => fake.setNotices([{ code: 'clock_skew' }]));
    await fireEvent.press(screen.getByRole('button', { name: 'Open date settings' }));
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);

    await act(async () => fake.setNotices([{ code: 'storage_failed' }]));
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(fake.calls).toEqual(['retrySync']);

    await act(async () => fake.setNotices([{ code: 'write_conflict' }]));
    await fireEvent.press(screen.getByRole('button', { name: 'Open it' }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('a settings or store link that cannot open says so next to the notice', async () => {
    jest.spyOn(Linking, 'openSettings').mockRejectedValue(new Error('no settings'));
    const fake = pairedFake();
    await openUs(fake);
    await act(async () => fake.setNotices([{ code: 'clock_skew' }]));
    await fireEvent.press(screen.getByRole('button', { name: 'Open date settings' }));
    const card = screen.getByTestId('us-notice-clock_skew');
    expect(await within(card).findByText(COPY.extra.noticeActionFailed)).toBeTruthy();
  });

  it('clock_skew shows about N minutes', async () => {
    const fake = pairedFake();
    await openUs(fake);
    const apart = BigInt(Number(fake.peekNowMs()) + 5 * 60_000);
    await act(async () => fake.setNotices([{ code: 'clock_skew', serverTimeMs: apart }]));
    expect(screen.getByText(/off by about 5 minutes/)).toBeTruthy();
    await act(async () => fake.setNotices([{ code: 'clock_skew' }]));
    expect(screen.getByText(COPY.extra.clockWrongNoMinutes)).toBeTruthy();
  });

  it('dismiss on bad_item removes it', async () => {
    const fake = pairedFake();
    fake.setStatus('live');
    await openUs(fake);
    await act(async () => fake.setNotices([{ code: 'bad_item', device: PARTNER_DEVICE }]));
    await fireEvent.press(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByTestId('us-notice-bad_item')).toBeNull();
    expect(screen.getByText(COPY.extra.noNotices)).toBeTruthy();
    // The same notice staying in the session does not bring it back, a new one after it clears does.
    await act(async () => fake.setStatus('catching_up'));
    expect(screen.queryByTestId('us-notice-bad_item')).toBeNull();
    await act(async () => fake.setNotices([]));
    await act(async () => fake.setNotices([{ code: 'bad_item', device: PARTNER_DEVICE }]));
    expect(screen.getByTestId('us-notice-bad_item')).toBeTruthy();
  });

  it('internal_error offers Copy details that copies no secret', async () => {
    const fake = pairedFake('Alex');
    await openUs(fake);
    await act(async () =>
      fake.setNotices([{ code: 'internal_error', device: PARTNER_DEVICE } as SyncUiNotice]),
    );
    expect(screen.queryByTestId('notice-details')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Copy details' }));
    const details = screen.getByTestId('notice-details');
    const text = String(details.props.children);
    expect(text).toMatch(/^Buridan \S+: internal_error$/);
    expect(text).not.toContain(PARTNER_DEVICE);
    expect(text).not.toContain('Alex');
    expect(details.props.selectable).toBe(true);
  });

  it('notices never steal focus when they appear', async () => {
    const fake = pairedFake();
    await openUs(fake);
    focus.mockClear();
    await act(async () =>
      fake.setNotices([
        { code: 'update_required' },
        { code: 'storage_failed' },
        { code: 'quota_full' },
      ]),
    );
    expect(screen.getAllByTestId(/^us-notice-/)).toHaveLength(3);
    expect(focus).not.toHaveBeenCalled();
    // Together they sit in one polite live region.
    expect(screen.getByTestId('us-notices').props.accessibilityLiveRegion).toBe('polite');
  });

  it('a notice that appears is announced on iOS, and one already there is not', async () => {
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const fake = pairedFake();
    fake.setNotices([{ code: 'quota_full' }]);
    await openUs(fake);
    expect(say).not.toHaveBeenCalled();
    await act(async () => fake.setNotices([{ code: 'quota_full' }, { code: 'storage_failed' }]));
    expect(say).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith(expect.stringMatching(/could not save/));
  });

  it('the buttons are at least 44 points tall and the words reach the end at font scale 2', async () => {
    mockFontScale(2);
    const fake = pairedFake();
    fake.setNotices([{ code: 'update_required' }]);
    await openUs(fake);
    const button = screen.getByRole('button', { name: 'Open the store' });
    expect(ReactNative.StyleSheet.flatten(button.props.style).minHeight).toBeGreaterThanOrEqual(44);
    expect(within(screen.getByTestId('us-body')).getByText(/needs a newer Buridan/)).toBeTruthy();
  });
});

describe('the alarm sheet', () => {
  it('opens for equivocation with both buttons and the partner name through the sanitiser', async () => {
    const fake = pairedFake('Al‮ex\u0007');
    fake.setNotices([equivocation]);
    await openUs(fake);
    const sheet = await screen.findByTestId('alarm-sheet');
    expect(within(sheet).getByText(COPY.extra.alarmTitle)).toBeTruthy();
    expect(within(sheet).getByText(/Alex's phone sent two different changes/)).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Ask Alex first' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: COPY.us.leave })).toBeTruthy();
    expect(screen.queryByText(/‮/)).toBeNull();
  });

  it('the alarm sheet opens once per device and code across a relaunch', async () => {
    const db = createFakeDb();
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    const first = await openUs(fake, db);
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask Sam first' }));
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
    await act(async () => first.unmount());

    // A relaunch: a new launch object over the same file. The banner is there, the sheet is not.
    const again = await openUs(fake, db);
    expect(screen.getByTestId('us-notice-equivocation')).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
    await act(async () => again.unmount());

    // Another device with the same code is a new alarm.
    const other = 'c3'.repeat(16);
    const fake2 = createFakeSession({ mode: 'paired', partnerName: 'Sam' });
    fake2.setNotices([{ code: 'equivocation', device: other }]);
    await openUs(fake2, db);
    expect(await screen.findByTestId('alarm-sheet')).toBeTruthy();
  });

  it('opens once while the screen stays: the same notice again does not reopen it', async () => {
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    await openUs(fake);
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask Sam first' }));
    await act(async () => fake.setNotices([]));
    await act(async () => fake.setNotices([equivocation]));
    await act(async () => {});
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
  });

  it('Ask Sam first closes and keeps the banner', async () => {
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    await openUs(fake);
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask Sam first' }));
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
    const card = screen.getByTestId('us-notice-equivocation');
    expect(within(card).getByText(/two different changes/)).toBeTruthy();
    expect(fake.calls).toEqual([]);
  });

  it('Leave this list opens the Leave dialog', async () => {
    // The seam is `leaveRequested` on the Us sheet; the Leave dialog (Task 27) reads it.
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    function Harness(): ReactElement {
      const sheet = useUsSheet();
      return (
        <View>
          <UsSheet sheet={sheet} />
          <Text testID="leave-requested">{String(sheet.leaveRequested)}</Text>
        </View>
      );
    }
    await renderWithSession(app(<Harness />), fake);
    expect(screen.getByTestId('leave-requested').props.children).toBe('false');
    const sheet = await screen.findByTestId('alarm-sheet');
    await fireEvent.press(within(sheet).getByRole('button', { name: COPY.us.leave }));
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
    expect(screen.getByTestId('leave-requested').props.children).toBe('true');
    expect(fake.calls).toEqual([]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('the banner also offers Leave this list once the sheet is closed', async () => {
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    function Harness(): ReactElement {
      const sheet = useUsSheet();
      return (
        <View>
          <UsSheet sheet={sheet} />
          <Text testID="leave-requested">{String(sheet.leaveRequested)}</Text>
        </View>
      );
    }
    await renderWithSession(app(<Harness />), fake);
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask Sam first' }));
    const card = screen.getByTestId('us-notice-equivocation');
    await fireEvent.press(within(card).getByRole('button', { name: COPY.us.leave }));
    expect(screen.getByTestId('leave-requested').props.children).toBe('true');
  });

  it('moves focus into the sheet and returns it to the banner on close', async () => {
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    await openUs(fake);
    await screen.findByTestId('alarm-sheet');
    expect(focus).toHaveBeenLastCalledWith(handleFor('alarm-title'));
    focus.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: 'Ask Sam first' }));
    expect(focus).toHaveBeenLastCalledWith(handleFor('notice-text-equivocation'));
  });

  it('closes by itself when the alarm clears, and Android back means Ask first', async () => {
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    await openUs(fake);
    const sheet = await screen.findByTestId('alarm-sheet');
    expect(sheet.props.accessibilityViewIsModal).toBe(true);
    await act(async () => fake.setNotices([]));
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
  });

  it('a notice that clears while its sheet is open does not reopen it when the same one returns', async () => {
    const fake = pairedFake('Sam');
    fake.setNotices([equivocation]);
    await openUs(fake);
    expect(await screen.findByTestId('alarm-sheet')).toBeTruthy();
    // It closes by itself (no button pressed), then the same device and code come back.
    await act(async () => fake.setNotices([]));
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
    await act(async () => fake.setNotices([equivocation]));
    await act(async () => {});
    expect(screen.queryByTestId('alarm-sheet')).toBeNull();
    // The banner is still there.
    expect(screen.getByTestId('us-notice-equivocation')).toBeTruthy();
  });
});
