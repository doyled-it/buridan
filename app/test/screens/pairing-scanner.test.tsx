import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, Linking } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { encodeQr } from '@buridan/core';
import { Scanner } from '../../src/pairing/components/Scanner';
import { PermissionPanel } from '../../src/pairing/components/PermissionPanel';
import { COPY } from '../../src/pairing/copy';
import { qrToText } from '../../src/pairing/qr-render';
import { usePairingPermission } from '../../src/pairing/use-pairing-permission';
import { contrastRatio } from '../../src/theme/contrast';
import { ThemeProvider } from '../../src/theme/theme';

type Resp = { status: string; granted: boolean; canAskAgain: boolean; expires: string };
type CameraProps = {
  onBarcodeScanned?: (r: { data: string; type: string }) => void;
  active?: boolean;
  facing?: string;
  mute?: boolean;
  mode?: string;
  enableTorch?: boolean;
  barcodeScannerSettings?: { barcodeTypes: string[] };
};

// `mock` prefixed names may be used inside the jest.mock factory.
const mockCamera: { props: CameraProps | null; mounts: number } = { props: null, mounts: 0 };
const mockRequest = jest.fn(() => Promise.resolve(null));
const mockGetPermission = jest.fn(() => Promise.resolve(null));
const mockPermHook = jest.fn();
const mockMic = jest.fn();
let mockPerm: Resp | null = null;

jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    CameraView: (props: CameraProps) => {
      mockCamera.props = props;
      return React.createElement(View, { testID: 'camera-view' });
    },
    useCameraPermissions: (opts: unknown) => {
      mockPermHook(opts);
      return [mockPerm, mockRequest, mockGetPermission];
    },
    useMicrophonePermissions: () => {
      mockMic();
      return [null, jest.fn(), jest.fn()];
    },
    Camera: {
      requestMicrophonePermissionsAsync: mockMic,
    },
  };
});

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const perm = (status: string, canAskAgain: boolean): Resp => ({
  status,
  granted: status === 'granted',
  canAskAgain,
  expires: 'never',
});

let announce: jest.SpyInstance;
let nowMs = 1_000_000;

beforeEach(() => {
  mockPerm = perm('undetermined', true);
  mockCamera.props = null;
  mockRequest.mockClear();
  mockGetPermission.mockClear();
  mockPermHook.mockClear();
  mockMic.mockClear();
  nowMs = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  announce.mockClear();
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const wrap = (node: ReactElement, scheme: 'light' | 'dark' = 'light') => (
  <ThemeProvider scheme={scheme}>{node}</ThemeProvider>
);

const fill = (n: number, seed: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (seed * 31 + i * 7 + 3) & 0xff);

function validText(seed = 1): string {
  return qrToText(
    encodeQr({
      relayId: 0,
      coupleId: fill(16, seed),
      s: fill(32, seed + 1),
      inviterFp: fill(32, seed + 2),
    }),
  );
}

async function read(text: string): Promise<void> {
  const cb = mockCamera.props?.onBarcodeScanned;
  if (!cb) throw new Error('onBarcodeScanned is unset');
  await act(async () => {
    cb({ data: text, type: 'qr' });
  });
}

function Harness(): ReactElement {
  const p = usePairingPermission();
  return (
    <PermissionPanel
      state={p.state}
      onContinue={() => void p.request()}
      onOpenSettings={p.openSettings}
      onNotNow={() => undefined}
    />
  );
}

describe('permission', () => {
  it('the permission is requested only when the scan screen opens, never earlier', async () => {
    // Nothing asks while the hook or the panel is merely on screen.
    await render(wrap(<Harness />));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockPermHook).toHaveBeenCalledWith(expect.objectContaining({ request: false }));
    // The first time the sentence and Continue are the only way to the OS prompt.
    await fireEvent.press(screen.getByText(COPY.permission.continue));
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('undetermined shows the sentence and Continue, then the OS prompt', async () => {
    await render(wrap(<Harness />));
    expect(screen.getByText(COPY.permission.priming)).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.permission.continue })).toBeTruthy();
    expect(mockRequest).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: COPY.permission.continue }));
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('denied shows Open Settings and Not now', async () => {
    mockPerm = perm('denied', true);
    const notNow = jest.fn();
    const open = jest.fn();
    await render(
      wrap(
        <PermissionPanel
          state="denied"
          onContinue={jest.fn()}
          onOpenSettings={open}
          onNotNow={notNow}
        />,
      ),
    );
    expect(screen.getByText(COPY.extra.permissionDenied)).toBeTruthy();
    expect(screen.queryByText(COPY.permission.continue)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.permission.notNow }));
    expect(notNow).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: COPY.permission.openSettings }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('the hook opens the OS settings', async () => {
    mockPerm = perm('denied', true);
    await render(wrap(<Harness />));
    await fireEvent.press(screen.getByRole('button', { name: COPY.permission.openSettings }));
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });

  it('denied_blocked says re-prompting needs Settings and does not call request', async () => {
    // The OS says it cannot ask again.
    mockPerm = perm('denied', false);
    let api: ReturnType<typeof usePairingPermission> | null = null;
    function Probe(): ReactElement {
      api = usePairingPermission();
      return <Harness />;
    }
    await render(wrap(<Probe />));
    expect(api!.state).toBe('denied_blocked');
    expect(screen.getByText(COPY.extra.permissionSettings)).toBeTruthy();
    expect(screen.queryByText(COPY.permission.continue)).toBeNull();
    await act(async () => {
      await api!.request();
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('reads the permission again when the app returns to the foreground (finding 9)', async () => {
    let handler: ((s: AppStateStatus) => void) | null = null;
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _type: string,
      h: (s: AppStateStatus) => void,
    ) => {
      handler = h;
      return { remove };
    }) as unknown as typeof AppState.addEventListener);
    mockPerm = perm('denied', false);
    await render(wrap(<Harness />));
    expect(mockGetPermission).not.toHaveBeenCalled();
    // The person goes to Settings and grants the camera, then comes back.
    await act(async () => handler!('background'));
    expect(mockGetPermission).not.toHaveBeenCalled();
    await act(async () => handler!('active'));
    expect(mockGetPermission).toHaveBeenCalledTimes(1);
    await screen.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('maps the OS states', async () => {
    const seen: string[] = [];
    function Probe(): ReactElement {
      seen.push(usePairingPermission().state);
      return <></>;
    }
    for (const p of [
      perm('granted', true),
      perm('denied', true),
      perm('denied', false),
      perm('undetermined', true),
    ]) {
      mockPerm = p;
      await render(wrap(<Probe />));
      await screen.unmount();
    }
    expect(seen).toEqual(['granted', 'denied', 'denied_blocked', 'undetermined']);
  });

  it('denied panels are calm: no Buri and no error colour', async () => {
    await render(
      wrap(
        <PermissionPanel
          state="denied_blocked"
          onContinue={jest.fn()}
          onOpenSettings={jest.fn()}
          onNotNow={jest.fn()}
        />,
      ),
    );
    expect(screen.queryByTestId('buri')).toBeNull();
    const json = JSON.stringify(screen.toJSON());
    expect(json).not.toContain('#af4000');
  });
});

describe('Scanner', () => {
  it('a valid code calls onCode once and a second valid code does nothing', async () => {
    const onCode = jest.fn();
    await render(
      wrap(<Scanner onCode={onCode} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    await read(validText(1));
    expect(onCode).toHaveBeenCalledTimes(1);
    // The camera has stopped: it is no longer mounted and nothing listens.
    expect(screen.queryByTestId('camera-view')).toBeNull();
    expect(screen.getByText(COPY.scan.joining)).toBeTruthy();
    await act(async () => {
      mockCamera.props?.onBarcodeScanned?.({ data: validText(2), type: 'qr' });
    });
    expect(onCode).toHaveBeenCalledTimes(1);
  });

  it('the bytes passed to startJoining are zero after the call returns', async () => {
    let held: Uint8Array | null = null;
    let during: number[] = [];
    const onCode = jest.fn((bytes: Uint8Array) => {
      held = bytes;
      during = Array.from(bytes);
    });
    await render(
      wrap(<Scanner onCode={onCode} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    await read(validText(3));
    expect(during).toHaveLength(84);
    expect(during.some((b) => b !== 0)).toBe(true);
    expect(Array.from(held!)).toEqual(new Array(84).fill(0));
  });

  it('the bytes are zero even when onCode throws', async () => {
    let held: Uint8Array | null = null;
    const onCode = jest.fn((bytes: Uint8Array) => {
      held = bytes;
      throw new Error('boom');
    });
    await render(
      wrap(<Scanner onCode={onCode} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    // The scanner is a screen part: a throw from the parent is the parent's to handle.
    await read(validText(4)).catch(() => undefined);
    expect(Array.from(held!)).toEqual(new Array(84).fill(0));
  });

  it('a foreign code is ignored, and after 3 s a toast is announced once', async () => {
    const onCode = jest.fn();
    const onWrong = jest.fn();
    await render(
      wrap(<Scanner onCode={onCode} onWrongCode={onWrong} active onClose={jest.fn()} />),
    );
    await read('https://example.com/not-ours');
    expect(onCode).not.toHaveBeenCalled();
    expect(screen.queryByText(COPY.scan.notBuridan)).toBeNull();
    expect(announce).not.toHaveBeenCalled();
    nowMs += 3000;
    await read('another foreign code');
    expect(onWrong).toHaveBeenCalledTimes(1);
    expect(screen.getByText(COPY.scan.notBuridan)).toBeTruthy();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(COPY.scan.notBuridan);
    // Another 3 s of wrong codes shows the toast again but never speaks it twice.
    nowMs += 3000;
    await read('third foreign code');
    expect(announce).toHaveBeenCalledTimes(1);
    expect(onCode).not.toHaveBeenCalled();
    // A real code still wins afterwards.
    await read(validText(5));
    expect(onCode).toHaveBeenCalledTimes(1);
  });

  it('onBarcodeScanned is unset when active is false (backgrounded)', async () => {
    const onCode = jest.fn();
    const ui = (active: boolean): ReactElement =>
      wrap(<Scanner onCode={onCode} onWrongCode={jest.fn()} active={active} onClose={jest.fn()} />);
    const r = await render(ui(false));
    expect(mockCamera.props?.onBarcodeScanned).toBeUndefined();
    expect(mockCamera.props?.active).toBe(false);
    await r.rerender(ui(true));
    expect(mockCamera.props?.onBarcodeScanned).toEqual(expect.any(Function));
    expect(mockCamera.props?.active).toBe(true);
    await r.rerender(ui(false));
    expect(mockCamera.props?.onBarcodeScanned).toBeUndefined();
  });

  it('uses the back camera for QR codes only, with no torch', async () => {
    await render(
      wrap(<Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    expect(mockCamera.props?.facing).toBe('back');
    expect(mockCamera.props?.barcodeScannerSettings).toEqual({ barcodeTypes: ['qr'] });
    expect(mockCamera.props?.enableTorch).toBeFalsy();
    expect(screen.queryByLabelText(/torch|flash/i)).toBeNull();
  });

  it('no microphone permission is requested', async () => {
    await render(
      wrap(<Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    await render(wrap(<Harness />));
    expect(mockMic).not.toHaveBeenCalled();
    expect(mockCamera.props?.mute).toBe(true);
    expect(mockCamera.props?.mode).toBe('picture');
  });

  it('the scanner background is dark in light and dark themes', async () => {
    const bgs: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      await render(
        wrap(
          <Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={jest.fn()} />,
          scheme,
        ),
      );
      const root = screen.getByTestId('scanner');
      const style = Object.assign({}, ...[root.props.style].flat(5));
      bgs.push(style.backgroundColor);
      // Light text on the dark ground, at 4.5:1 or better, for every text the screen draws.
      const instr = screen.getByTestId('scanner-instruction');
      const text = Object.assign({}, ...[instr.props.style].flat(5));
      expect(contrastRatio(style.backgroundColor, text.color)).toBeGreaterThanOrEqual(4.5);
      const pill = Object.assign({}, ...[screen.getByTestId('scanner-pill').props.style].flat(5));
      const pillText = Object.assign(
        {},
        ...[screen.getByText(COPY.extra.cameraPill).props.style].flat(5),
      );
      expect(contrastRatio(pill.backgroundColor, pillText.color)).toBeGreaterThanOrEqual(4.5);
      // Dark: far closer to black than to white.
      expect(contrastRatio(style.backgroundColor, '#000000')).toBeLessThan(2);
      await screen.unmount();
    }
    expect(bgs[0]).toBe(bgs[1]);
  });

  it('shows the instruction line and the camera pill', async () => {
    await render(
      wrap(<Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    expect(screen.getByText(COPY.scan.instruction)).toBeTruthy();
    expect(screen.getByText(COPY.extra.cameraPill)).toBeTruthy();
    expect(screen.getByTestId('scanner-frame', { includeHiddenElements: true })).toBeTruthy();
  });

  it('the close control returns focus to the previous screen', async () => {
    const onClose = jest.fn();
    await render(
      wrap(<Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={onClose} />),
    );
    const close = screen.getByRole('button', { name: COPY.extra.close });
    expect(close.props.accessibilityLabel).toBe(COPY.extra.close);
    const style = Object.assign({}, ...[close.props.style].flat(5));
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.minWidth).toBeGreaterThanOrEqual(44);
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the scanned text and bytes never reach the tree', async () => {
    const text = validText(6);
    await render(
      wrap(<Scanner onCode={jest.fn()} onWrongCode={jest.fn()} active onClose={jest.fn()} />),
    );
    await read(text);
    const json = JSON.stringify(screen.toJSON());
    expect(json).not.toContain(text);
    expect(json).not.toContain(text.slice(0, 20));
    expect(announce).toHaveBeenCalledWith(COPY.scan.codeFound);
  });
});
