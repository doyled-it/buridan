import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { createLauncher } from '../../src/runtime/launch';
import type { Launch } from '../../src/runtime/launch';
import type { AppSession } from '../../src/runtime/app-session';
import {
  DB_UNREADABLE_TEXT,
  SessionGate,
  UPDATE_NEEDED_TEXT,
  useLaunch,
} from '../../src/runtime/session-context';

function launchWith(boot: string, stop: () => Promise<void> = async () => undefined): Launch {
  return {
    session: { boot, stop } as unknown as AppSession,
    platform: {} as Launch['platform'],
    pairing: { cancel: () => undefined } as unknown as Launch['pairing'],
    openNamedDb: async () => {
      throw new Error('not used');
    },
    databaseImage: async () => new Uint8Array(0),
  };
}

function Child() {
  const { session } = useLaunch();
  return <Text>{`screen sees ${session.boot}`}</Text>;
}

describe('createLauncher', () => {
  it('boots once for any number of callers, and again after a failure', async () => {
    const make = jest
      .fn<Promise<Launch>, []>()
      .mockRejectedValueOnce(new Error('boot failed'))
      .mockResolvedValue(launchWith('normal'));
    const launcher = createLauncher(make);
    await expect(launcher.launch()).rejects.toThrow('boot failed');
    const [a, b] = await Promise.all([launcher.launch(), launcher.launch()]);
    expect(a).toBe(b);
    expect(make).toHaveBeenCalledTimes(2);
    await launcher.launch();
    expect(make).toHaveBeenCalledTimes(2);
  });

  it('relaunch stops the old session before it boots a new one', async () => {
    const order: string[] = [];
    const first = launchWith(
      'db_unreadable',
      jest.fn(async () => {
        order.push('stop');
      }),
    );
    const make = jest.fn(async () => {
      order.push('make');
      return order.length === 1 ? first : launchWith('normal');
    });
    const launcher = createLauncher(make);
    await launcher.launch();
    const next = await launcher.relaunch();
    expect(order).toEqual(['make', 'stop', 'make']);
    expect(next.session.boot).toBe('normal');
  });
});

describe('SessionGate', () => {
  it('shows a neutral loading state, then the screens with the booted session', async () => {
    let finish: (l: Launch) => void = () => undefined;
    const launcher = createLauncher(() => new Promise<Launch>((r) => (finish = r)));
    await render(
      <SessionGate launcher={launcher}>
        <Child />
      </SessionGate>,
    );
    expect(screen.getByLabelText('Opening Buridan')).toBeTruthy();
    expect(screen.queryByText(/screen sees/)).toBeNull();
    finish(launchWith('first_launch'));
    await waitFor(() => expect(screen.getByText('screen sees first_launch')).toBeTruthy());
  });

  it('creates the session once for two gates (a re-mount shares the boot)', async () => {
    const make = jest.fn(async () => launchWith('normal'));
    const launcher = createLauncher(make);
    const tree = (
      <SessionGate launcher={launcher}>
        <Child />
      </SessionGate>
    );
    const first = await render(tree);
    await waitFor(() => expect(screen.getByText('screen sees normal')).toBeTruthy());
    await first.unmount();
    await render(tree);
    await waitFor(() => expect(screen.getByText('screen sees normal')).toBeTruthy());
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('update_needed shows the fixed text and no screen', async () => {
    const launcher = createLauncher(async () => launchWith('update_needed'));
    await render(
      <SessionGate launcher={launcher}>
        <Child />
      </SessionGate>,
    );
    await waitFor(() => expect(screen.getByText(UPDATE_NEEDED_TEXT)).toBeTruthy());
    expect(UPDATE_NEEDED_TEXT).toBe('Update the app');
    expect(screen.queryByText(/screen sees/)).toBeNull();
  });

  it('db_unreadable shows the fixed text and a retry that boots again', async () => {
    const make = jest
      .fn<Promise<Launch>, []>()
      .mockResolvedValueOnce(launchWith('db_unreadable'))
      .mockResolvedValue(launchWith('normal'));
    const launcher = createLauncher(make);
    await render(
      <SessionGate launcher={launcher}>
        <Child />
      </SessionGate>,
    );
    await waitFor(() => expect(screen.getByText(DB_UNREADABLE_TEXT)).toBeTruthy());
    expect(DB_UNREADABLE_TEXT).toBe('Buridan cannot open its data');
    expect(screen.queryByText(/screen sees/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText('screen sees normal')).toBeTruthy());
    expect(make).toHaveBeenCalledTimes(2);
  });

  it('a boot that throws shows the same unreadable text, not a screen', async () => {
    const launcher = createLauncher(async () => {
      throw new Error('boom');
    });
    await render(
      <SessionGate launcher={launcher}>
        <Child />
      </SessionGate>,
    );
    await waitFor(() => expect(screen.getByText(DB_UNREADABLE_TEXT)).toBeTruthy());
  });
});

describe('the layout', () => {
  it('imports the runtime entry (which installs the polyfill first) before anything else', () => {
    const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');
    const path = jest.requireActual<{ join(...p: string[]): string }>('path');
    const text = fs.readFileSync(path.join(__dirname, '../../src/app/_layout.tsx'), 'utf8');
    const first = /^import\s[^;]*?from\s+'([^']+)'/m.exec(text);
    expect(first?.[1]).toBe('../runtime');
    expect(text).not.toMatch(/from '@buridan\/core'/);
  });
});

declare const __dirname: string;
