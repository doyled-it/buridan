import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import RuntimeCheck from '../src/app/runtime-check';
import type { AppSession } from '../src/runtime/app-session';
import type { Launch } from '../src/runtime/launch';
import { LaunchProvider } from '../src/runtime/session-context';
import { NodeSqlDb } from './runtime/session-fixtures';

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
    openNamedDb: async () => new NodeSqlDb(),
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
      'Seed 5000 ideas and time a cold start',
      'Time 100 signatures (seed read cost)',
      'Wipe this copy',
    ]) {
      expect(button(name)).toBeTruthy();
    }
  });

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
