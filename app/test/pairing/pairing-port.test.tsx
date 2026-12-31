import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { createFakePairing } from '../support/fake-pairing';
import {
  AppPairingProvider,
  PairingProvider,
  usePairing,
  usePairingView,
} from '../../src/pairing/pairing-port';
import type { PairingView } from '../../src/runtime/pairing-session';
import { LaunchProvider } from '../../src/runtime/session-context';
import type { Launch } from '../../src/runtime/launch';

const mockCreatePairingSession = jest.fn();
const mockCreateAppSession = jest.fn();

jest.mock('../../src/runtime/pairing-session', () => {
  const actual = jest.requireActual<typeof import('../../src/runtime/pairing-session')>(
    '../../src/runtime/pairing-session',
  );
  return {
    ...actual,
    createPairingSession: (...args: unknown[]) => mockCreatePairingSession(...args),
  };
});

jest.mock('../../src/runtime/app-session', () => {
  const actual = jest.requireActual<typeof import('../../src/runtime/app-session')>(
    '../../src/runtime/app-session',
  );
  return {
    ...actual,
    createAppSession: (...args: unknown[]) => mockCreateAppSession(...args),
  };
});

jest.mock('../../src/runtime/platform/compose', () => ({ realPlatform: () => ({ fake: true }) }));
jest.mock('../../src/runtime/platform/sql-db', () => ({ expoSqlDb: jest.fn() }));
jest.mock('../../src/runtime/config', () => ({ runtimeConfig: () => ({ fake: 'config' }) }));

function Probe() {
  const view = usePairingView();
  return <Text testID="kind">{view.kind}</Text>;
}

describe('Launch.pairing', () => {
  beforeEach(() => {
    jest.resetModules();
    mockCreatePairingSession.mockReset();
    mockCreateAppSession.mockReset();
  });

  it('makeRealLaunch builds exactly one pairing session', async () => {
    const app = { boot: 'normal', stop: async () => undefined };
    const pairing = createFakePairing();
    mockCreateAppSession.mockResolvedValue(app);
    mockCreatePairingSession.mockReturnValue(pairing);
    const { appLauncher } = jest.requireActual<typeof import('../../src/runtime/launch')>(
      '../../src/runtime/launch',
    );
    const [a, b] = await Promise.all([appLauncher.launch(), appLauncher.launch()]);
    await appLauncher.launch();
    expect(mockCreatePairingSession).toHaveBeenCalledTimes(1);
    expect(mockCreatePairingSession.mock.calls[0]?.[0]).toMatchObject({
      app,
      platform: { fake: true },
      config: { fake: 'config' },
    });
    expect(a).toBe(b);
  });

  it('Launch.pairing is the same object on every read', async () => {
    mockCreateAppSession.mockResolvedValue({ boot: 'normal', stop: async () => undefined });
    mockCreatePairingSession.mockReturnValue(createFakePairing());
    const { appLauncher } = jest.requireActual<typeof import('../../src/runtime/launch')>(
      '../../src/runtime/launch',
    );
    const launch = await appLauncher.launch();
    expect(launch.pairing).toBe(launch.pairing);
    expect((await appLauncher.launch()).pairing).toBe(launch.pairing);
  });

  it('relaunch cancels the old pairing attempt before it stops the session', async () => {
    const order: string[] = [];
    const first = createFakePairing();
    const originalCancel = first.cancel.bind(first);
    first.cancel = () => {
      order.push('cancel');
      originalCancel();
    };
    mockCreateAppSession
      .mockResolvedValueOnce({
        boot: 'normal',
        stop: async () => {
          order.push('stop');
        },
      })
      .mockResolvedValue({ boot: 'normal', stop: async () => undefined });
    mockCreatePairingSession.mockReturnValueOnce(first).mockReturnValue(createFakePairing());
    const { appLauncher } = jest.requireActual<typeof import('../../src/runtime/launch')>(
      '../../src/runtime/launch',
    );
    await appLauncher.launch();
    const next = await appLauncher.relaunch();
    expect(order).toEqual(['cancel', 'stop']);
    expect(next.pairing).not.toBe(first);
    expect(mockCreatePairingSession).toHaveBeenCalledTimes(2);
  });
});

describe('PairingPort', () => {
  it('usePairingView starts idle and follows emit', async () => {
    const fake = createFakePairing();
    await render(
      <PairingProvider port={fake}>
        <Probe />
      </PairingProvider>,
    );
    expect(screen.getByTestId('kind').props.children).toBe('idle');
    await act(async () => fake.emit({ kind: 'waiting' }));
    expect(screen.getByTestId('kind').props.children).toBe('waiting');
    await act(async () => fake.emit({ kind: 'expired' }));
    expect(screen.getByTestId('kind').props.children).toBe('expired');
  });

  it('usePairing throws outside the provider', async () => {
    function Bad() {
      usePairing();
      return null;
    }
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(render(<Bad />)).rejects.toThrow('no pairing');
    spy.mockRestore();
  });

  it('AppPairingProvider hands the launch pairing to the hooks', async () => {
    const fake = createFakePairing();
    const launch = { pairing: fake } as unknown as Launch;
    await render(
      <LaunchProvider value={launch}>
        <AppPairingProvider>
          <Probe />
        </AppPairingProvider>
      </LaunchProvider>,
    );
    await act(async () => fake.emit({ kind: 'confirming' }));
    expect(screen.getByTestId('kind').props.children).toBe('confirming');
  });

  it('the fake records method names only', async () => {
    const fake = createFakePairing();
    const qr = new Uint8Array([1, 2, 3]);
    fake.startInviting();
    fake.startJoining(qr);
    await fake.allow();
    await fake.deny();
    await fake.yes();
    await fake.no();
    await fake.giveUp();
    fake.cancel();
    expect(fake.calls).toEqual([
      'startInviting',
      'startJoining',
      'allow',
      'deny',
      'yes',
      'no',
      'giveUp',
      'cancel',
    ]);
    expect(fake.qrBytesPassed).toHaveLength(1);
    expect(JSON.stringify(fake.calls)).not.toMatch(/1,2,3|\[1/);
  });

  it('the fake replays the latest non-idle view to a late subscriber', () => {
    const fake = createFakePairing();
    const seen: PairingView[] = [];
    fake.emit({ kind: 'expired' });
    const off = fake.subscribe((v) => seen.push(v));
    fake.emit({ kind: 'waiting' });
    off();
    fake.emit({ kind: 'idle' });
    expect(seen.map((v) => v.kind)).toEqual(['expired', 'waiting']);
  });
});
