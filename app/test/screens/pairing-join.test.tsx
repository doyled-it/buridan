// The joiner's route (Task 21): the pre-scan notice with the live idea count, the permission step, the
// scanner hand-off and the exits. The states after a scan are Task 22's (pairing-joiner-states.test.tsx).

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AppState, StatusBar } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { encodeQr } from '@buridan/core';
import Join from '../../src/app/pair/join';
import { adaptSession, IdeasSessionProvider } from '../../src/ideas/session';
import { COPY } from '../../src/pairing/copy';
import { PairingProvider } from '../../src/pairing/pairing-port';
import { qrToText } from '../../src/pairing/qr-render';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakePairing, type FakePairing } from '../support/fake-pairing';
import { createFakeSession, type FakeSession } from '../support/fake-session';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

type Resp = { status: string; granted: boolean; canAskAgain: boolean; expires: string };
type CameraProps = {
  onBarcodeScanned?: (r: { data: string; type: string }) => void;
  active?: boolean;
};

const mockCamera: { props: CameraProps | null; mounts: number } = { props: null, mounts: 0 };
const mockRequest = jest.fn(() => Promise.resolve(null));
const mockPermHook = jest.fn();
let mockPerm: Resp | null = null;

jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    CameraView: (props: CameraProps) => {
      mockCamera.props = props;
      mockCamera.mounts += 1;
      return React.createElement(View, { testID: 'camera-view' });
    },
    useCameraPermissions: (opts: unknown) => {
      mockPermHook(opts);
      return [mockPerm, mockRequest, jest.fn(() => Promise.resolve(null))];
    },
  };
});

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, replace: mockReplace, push: jest.fn() }),
}));

const perm = (status: string, canAskAgain = true): Resp => ({
  status,
  granted: status === 'granted',
  canAskAgain,
  expires: 'never',
});

let fake: FakePairing;
let app: FakeSession;
let handlers: ((s: AppStateStatus) => void)[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockPerm = perm('undetermined');
  mockCamera.props = null;
  mockCamera.mounts = 0;
  fake = createFakePairing();
  app = createFakeSession();
  handlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    h: (s: AppStateStatus) => void,
  ) => {
    handlers.push(h);
    return { remove: () => (handlers = handlers.filter((x) => x !== h)) };
  }) as unknown as typeof AppState.addEventListener);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

function ideas(n: number): void {
  if (n === 0) return;
  app.loadSaved((w) =>
    Array.from({ length: n }, (_, i) => w.ideaCreate(1000 + i, 'eat', { name: `Idea ${i}` })),
  );
}

async function open(): Promise<ReturnType<typeof render> extends Promise<infer R> ? R : never> {
  const session = adaptSession(app);
  const us = adaptUs(app);
  const ui: ReactElement = (
    <IdeasSessionProvider session={session}>
      <UsProvider session={us}>
        <ThemeProvider scheme="light">
          <PairingProvider port={fake}>
            <Join />
          </PairingProvider>
        </ThemeProvider>
      </UsProvider>
    </IdeasSessionProvider>
  );
  return render(ui);
}

const count = (name: string): number => fake.calls.filter((c) => c === name).length;

describe('the pre-scan notice', () => {
  it('with 23 ideas the prescan shows 23 and both read-only sentences', async () => {
    ideas(23);
    await open();
    expect(screen.getByText('Your 23 ideas become a read-only copy.')).toBeTruthy();
    expect(
      screen.getByText(
        'They stay on this phone. You can copy any of them into the shared list later.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(COPY.prescan.lead(23))).toBeTruthy();
    expect(screen.getByText('Nothing is shared yet.')).toBeTruthy();
    expect(screen.getByText(COPY.prescan.startFromPartner)).toBeTruthy();
    expect(screen.getByText('Scan the code')).toBeTruthy();
    expect(screen.getByText('Not now')).toBeTruthy();
  });

  it('draws the three points inside one card, the heading and lead above it', async () => {
    ideas(23);
    await open();
    const card = screen.getByTestId('prescan-card');
    for (const id of ['prescan-partner', 'prescan-copy', 'prescan-nothing-shared']) {
      expect(within(card).getByTestId(id)).toBeTruthy();
    }
    expect(within(card).queryByText(COPY.prescan.heading)).toBeNull();
    expect(within(card).queryByText(COPY.prescan.lead(23))).toBeNull();
  });

  it('the row icons are 24 at normal text and grow with large text, capped at 2x', async () => {
    ideas(23);
    await open();
    expect(screen.getByTestId('prescan-icon-copy', { hidden: true }).props.width).toBe(24);
    restoreFontScale();
    mockFontScale(2);
    await open();
    expect(screen.getAllByTestId('prescan-icon-copy', { hidden: true }).at(-1)?.props.width).toBe(
      48,
    );
    restoreFontScale();
    mockFontScale(3);
    await open();
    expect(screen.getAllByTestId('prescan-icon-copy', { hidden: true }).at(-1)?.props.width).toBe(
      48,
    );
  });

  it('with 0 ideas the prescan is skipped', async () => {
    await open();
    expect(screen.queryByText(/read-only copy/)).toBeNull();
    expect(screen.queryByText(COPY.prescan.nothingShared)).toBeNull();
    expect(screen.getByTestId('permission-panel')).toBeTruthy();
  });

  it('with 1 idea the count is singular', async () => {
    ideas(1);
    await open();
    expect(screen.getByText('Your 1 idea becomes a read-only copy.')).toBeTruthy();
    expect(screen.getByText(COPY.prescan.lead(1))).toBeTruthy();
    expect(screen.queryByText(/1 ideas/)).toBeNull();
  });

  it('deleted ideas are not counted', async () => {
    ideas(3);
    await app.write(app.drafts().ideaDelete(5000, adaptSession(app).ideaIdFor(1)));
    await open();
    expect(screen.getByText('Your 2 ideas become a read-only copy.')).toBeTruthy();
  });

  it('when every idea is deleted the prescan is skipped', async () => {
    ideas(1);
    await app.write(app.drafts().ideaDelete(5000, adaptSession(app).ideaIdFor(1)));
    await open();
    expect(screen.queryByText(/read-only copy/)).toBeNull();
    expect(screen.getByTestId('permission-panel')).toBeTruthy();
  });

  it('Not now closes without calling startJoining or requesting the camera', async () => {
    ideas(5);
    await open();
    await fireEvent.press(screen.getByText('Not now'));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(count('startJoining')).toBe(0);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('Scan the code opens the permission step', async () => {
    ideas(5);
    await open();
    expect(screen.queryByTestId('permission-panel')).toBeNull();
    await fireEvent.press(screen.getByText('Scan the code'));
    expect(screen.getByTestId('permission-panel')).toBeTruthy();
    expect(screen.queryByText(/read-only copy/)).toBeNull();
    // The OS prompt waits for Continue.
    expect(mockRequest).not.toHaveBeenCalled();
    expect(screen.queryByTestId('scanner')).toBeNull();
  });

  it('at font scale 2 Scan the code stays reachable', async () => {
    mockFontScale(2);
    ideas(23);
    await open();
    const scan = screen.getByText('Scan the code');
    expect(scan).toBeTruthy();
    // Pinned: the action is outside the scrolling body, which holds the whole notice.
    const body = screen.getByTestId('pairing-body');
    expect(() => within(body).getByText('Scan the code')).toThrow();
    expect(within(body).getByText('Your 23 ideas become a read-only copy.')).toBeTruthy();
    await fireEvent.press(scan);
    expect(screen.getByTestId('permission-panel')).toBeTruthy();
  });
});

describe('the permission step and the scanner', () => {
  it('the camera is not requested when the route opens, only on Continue', async () => {
    await open();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockPermHook).toHaveBeenCalledWith({ get: true, request: false });
    await fireEvent.press(screen.getByText(COPY.permission.continue));
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('a granted camera goes straight to the scanner and hands the bytes over once', async () => {
    mockPerm = perm('granted');
    await open();
    expect(screen.getByTestId('scanner')).toBeTruthy();
    expect(screen.queryByTestId('permission-panel')).toBeNull();
    expect(count('startJoining')).toBe(0);
  });

  it('a refused camera shows the denied panel and Not now closes the route', async () => {
    mockPerm = perm('denied', true);
    await open();
    expect(screen.getByText(COPY.extra.permissionDenied)).toBeTruthy();
    await fireEvent.press(screen.getByText(COPY.permission.notNow));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(count('startJoining')).toBe(0);
  });

  it('a blocked camera offers Settings and no Continue', async () => {
    mockPerm = perm('denied', false);
    await open();
    expect(screen.getByText(COPY.extra.permissionSettings)).toBeTruthy();
    expect(screen.queryByText(COPY.permission.continue)).toBeNull();
  });

  it('while the permission is unread the route shows a wait, not the first-time sentence', async () => {
    mockPerm = null;
    await open();
    expect(screen.queryByTestId('permission-panel')).toBeNull();
    expect(screen.queryByTestId('scanner')).toBeNull();
    expect(screen.getByTestId('pairing-close')).toBeTruthy();
  });

  it('the scanner is inactive while the app is in the background and the status bar is light', async () => {
    mockPerm = perm('granted');
    const push = jest.spyOn(StatusBar, 'pushStackEntry');
    await open();
    expect(mockCamera.props?.active).toBe(true);
    await act(async () => {
      for (const h of [...handlers]) h('background');
    });
    expect(mockCamera.props?.active).toBe(false);
    await act(async () => {
      for (const h of [...handlers]) h('active');
    });
    expect(mockCamera.props?.active).toBe(true);
    // The dark scanner asks for light status bar content in both themes.
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ barStyle: 'light-content' }));
  });

  it('the scanner Close leaves the route through router.back and cancels once', async () => {
    mockPerm = perm('granted');
    const view = await open();
    await fireEvent.press(screen.getByTestId('scanner-close'));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(count('cancel')).toBe(1);
    await view.unmount();
    expect(count('cancel')).toBe(1);
  });

  it('a valid code goes to startJoining once and the waiting state shows after it', async () => {
    mockPerm = perm('granted');
    const bytes = encodeQr({
      relayId: 0,
      coupleId: new Uint8Array(16).fill(3),
      s: new Uint8Array(32).fill(4),
      inviterFp: new Uint8Array(32).fill(5),
    });
    await open();
    const data = qrToText(bytes);
    await act(async () => {
      mockCamera.props?.onBarcodeScanned?.({ data, type: 'qr' });
    });
    expect(count('startJoining')).toBe(1);
    await act(async () => {
      fake.emit({ kind: 'waiting' });
    });
    expect(screen.queryByTestId('scanner')).toBeNull();
    expect(screen.getByTestId('pairing-close')).toBeTruthy();
    expect(screen.getByText(COPY.check.waiting)).toBeTruthy();
  });
});

describe('leaving the route', () => {
  it('the route cancels the session on unmount', async () => {
    ideas(2);
    const view = await open();
    expect(count('cancel')).toBe(0);
    await view.unmount();
    expect(count('cancel')).toBe(1);
  });

  it('Close cancels once and unmounting afterwards does not cancel again', async () => {
    ideas(2);
    const view = await open();
    await fireEvent.press(screen.getByTestId('pairing-close'));
    expect(count('cancel')).toBe(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
    await view.unmount();
    expect(count('cancel')).toBe(1);
  });

  it('a joiner who is already paired is redirected out of the route', async () => {
    app = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    ideas(3);
    await open();
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/read-only copy/)).toBeNull();
    expect(screen.queryByTestId('permission-panel')).toBeNull();
    expect(screen.queryByTestId('scanner')).toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(count('startJoining')).toBe(0);
  });

  it('becoming paired during the attempt does not redirect', async () => {
    mockPerm = perm('granted');
    await open();
    await act(async () => {
      app.setMode('paired');
    });
    expect(mockBack).not.toHaveBeenCalled();
  });
});
