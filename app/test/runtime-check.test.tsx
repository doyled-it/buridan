import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import RuntimeCheck from '../src/app/runtime-check';
import type { AppSession } from '../src/runtime/app-session';
import type { Launch } from '../src/runtime/launch';
import { LaunchProvider } from '../src/runtime/session-context';
import { NodeSqlDb } from './runtime/session-fixtures';
import { createFakePairing } from './support/fake-pairing';

declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string }>('path');

const FULL_ID = '0123456789abcdef0123456789abcdef';

function fakeLaunch(over: Partial<Record<keyof AppSession, unknown>> = {}) {
  const session = {
    boot: 'normal',
    mode: 'solo',
    self: () => ({ deviceId: FULL_ID, name: 'Alex' }),
    model: () => ({ ideas: new Map([['a', {}]]) }),
    subscribe: () => () => undefined,
    nowMs: () => 1_800_000_000_000n,
    drafts: () => ({ ideaCreate: jest.fn(() => ({ draft: true })) }),
    write: jest.fn(async () => ({ ok: true, counter: 1n })),
    deleteThisCopy: jest.fn(async () => undefined),
    createIdentity: jest.fn(async () => undefined),
    ...over,
  };
  const launch = {
    session: session as unknown as AppSession,
    platform: {} as Launch['platform'],
    pairing: createFakePairing(),
    openNamedDb: async () => new NodeSqlDb(),
    databaseImage: async () => new Uint8Array(0),
  } satisfies Launch;
  return { session, launch };
}

async function show(launch: Launch) {
  await render(
    <LaunchProvider value={launch}>
      <RuntimeCheck />
    </LaunchProvider>,
  );
}

const button = (name: string) => screen.getByRole('button', { name });

describe('the runtime check screen', () => {
  it('shows the boot state, mode, the first 8 hex of the device id and the idea count', async () => {
    const { launch } = fakeLaunch();
    await show(launch);
    expect(screen.getByText('Boot state: normal')).toBeTruthy();
    expect(screen.getByText('Mode: solo')).toBeTruthy();
    expect(screen.getByText('Device id: 01234567')).toBeTruthy();
    expect(screen.getByText('Ideas: 1')).toBeTruthy();
    // Nothing past the first 8 hex of the id reaches the screen.
    expect(screen.queryByText(new RegExp(FULL_ID.slice(8, 16)))).toBeNull();
  });

  it('has an accessible button for each check', async () => {
    const { launch } = fakeLaunch();
    await show(launch);
    for (const name of [
      'Add test idea',
      'Run store atomicity test',
      'Scrub check',
      'Seed 5000 ideas and time a cold start',
      'Time 100 signatures (seed read cost)',
      'Wipe this copy',
    ]) {
      expect(button(name)).toBeTruthy();
    }
  });

  it('Scrub check reports FAIL when the image never holds the control marker', async () => {
    const { launch } = fakeLaunch();
    await show(launch);
    await fireEvent.press(button('Scrub check'));
    await waitFor(() => expect(screen.getByText(/^Scrub: FAIL/)).toBeTruthy(), { timeout: 20000 });
    expect(screen.getAllByText(/control MISSING/)).toHaveLength(2);
  }, 30000);

  it('Wipe this copy does nothing on the first tap and wipes on the confirm tap', async () => {
    const { session, launch } = fakeLaunch();
    await show(launch);

    await fireEvent.press(button('Wipe this copy'));
    expect(session.deleteThisCopy).not.toHaveBeenCalled();
    expect(screen.getByText(/Tap Wipe this copy again/)).toBeTruthy();

    await fireEvent.press(button('Wipe this copy'));
    expect(session.deleteThisCopy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText('Wiped. Back to first launch.')).toBeTruthy());
    expect(screen.queryByText(/Tap Wipe this copy again/)).toBeNull();

    // A wipe needs its own confirmation each time.
    await fireEvent.press(button('Wipe this copy'));
    expect(session.deleteThisCopy).toHaveBeenCalledTimes(1);
  });

  it('another button cancels a pending wipe', async () => {
    const { session, launch } = fakeLaunch();
    await show(launch);
    await fireEvent.press(button('Wipe this copy'));
    await fireEvent.press(button('Add test idea'));
    expect(screen.queryByText(/Tap Wipe this copy again/)).toBeNull();
    await fireEvent.press(button('Wipe this copy'));
    expect(session.deleteThisCopy).not.toHaveBeenCalled();
  });

  it('Add test idea writes one idea through the session', async () => {
    const { session, launch } = fakeLaunch();
    await show(launch);
    await fireEvent.press(button('Add test idea'));
    await waitFor(() => expect(session.write).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Test idea added')).toBeTruthy());
  });

  it('the test-idea buttons render only when the flag is set', async () => {
    // The screen is the flag's whole gate: Metro hides runtime-check.tsx without the flag, so the
    // buttons are in the route tree and the bundle only in a flagged build.
    const { launch } = fakeLaunch();
    await show(launch);
    expect(button('Add 500 test ideas')).toBeTruthy();
    expect(button('Add 5000 test ideas')).toBeTruthy();

    const file = path.join(__dirname, '..', 'src', 'app', 'runtime-check.tsx');
    const blockedWith = (flag: string | undefined) => {
      const saved = process.env.EXPO_PUBLIC_RUNTIME_CHECK;
      if (flag === undefined) delete process.env.EXPO_PUBLIC_RUNTIME_CHECK;
      else process.env.EXPO_PUBLIC_RUNTIME_CHECK = flag;
      try {
        let list: RegExp[] = [];
        jest.isolateModules(() => {
          const cfg = jest.requireActual<{ resolver: { blockList: RegExp | RegExp[] } }>(
            '../metro.config.js',
          );
          list = Array.isArray(cfg.resolver.blockList)
            ? cfg.resolver.blockList
            : [cfg.resolver.blockList];
        });
        return list.some((re) => re.test(file));
      } finally {
        if (saved === undefined) delete process.env.EXPO_PUBLIC_RUNTIME_CHECK;
        else process.env.EXPO_PUBLIC_RUNTIME_CHECK = saved;
      }
    };
    expect(blockedWith(undefined)).toBe(true);
    expect(blockedWith('1')).toBe(false);
  });

  it('Add 500 writes 500 ideaCreate drafts and shows progress', async () => {
    const ideaCreate = jest.fn((_now: number, kind: string, fields: Record<string, unknown>) => ({
      kind,
      fields,
    }));
    const write = jest.fn(async () => ({ ok: true, counter: 1n }));
    const { launch } = fakeLaunch({ drafts: () => ({ ideaCreate }), write });
    await show(launch);

    await fireEvent.press(button('Add 500 test ideas'));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(500));
    await waitFor(() => expect(screen.getByText('Added 500 test ideas')).toBeTruthy());
    expect(ideaCreate).toHaveBeenCalledTimes(500);

    const calls = ideaCreate.mock.calls;
    const names = new Set(calls.map((c) => c[2]['name']));
    expect(names.size).toBe(500);
    expect(calls[0]?.[2]['name']).toBe('Test idea 0002');
    expect(new Set(calls.map((c) => c[1]))).toEqual(new Set(['eat', 'do', 'watch', 'chore']));
    expect(new Set(calls.map((c) => c[2]['timeOfDay'])).size).toBe(4);
  });

  it('Add 500 stops at the first failed chunk and shows the error code', async () => {
    let n = 0;
    const write = jest.fn(async () =>
      ++n === 30 ? { ok: false, reason: 'not_started' } : { ok: true, counter: 1n },
    );
    const { launch } = fakeLaunch({
      drafts: () => ({ ideaCreate: jest.fn(() => ({ draft: true })) }),
      write,
    });
    await show(launch);
    await fireEvent.press(button('Add 500 test ideas'));
    await waitFor(() =>
      expect(screen.getByText('Test ideas stopped after 29 of 500: not_started')).toBeTruthy(),
    );
    expect(write).toHaveBeenCalledTimes(30);
    expect(screen.queryByText('Added 500 test ideas')).toBeNull();
  });

  it('offers to create the identity on a first launch and shows no id', async () => {
    const { session, launch } = fakeLaunch({
      boot: 'first_launch',
      self: () => ({ deviceId: '', name: null }),
    });
    await show(launch);
    expect(screen.getByText('Device id: none')).toBeTruthy();
    await fireEvent.press(button('Create identity'));
    await waitFor(() => expect(session.createIdentity).toHaveBeenCalledTimes(1));
  });

  it('the atomicity test reports whole on a real rolling-back database', async () => {
    const { launch } = fakeLaunch();
    await show(launch);
    await fireEvent.press(button('Run store atomicity test'));
    await waitFor(() => expect(screen.getByText('Atomicity test: whole')).toBeTruthy());
  });
});
