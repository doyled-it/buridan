// Task 23: the onboarding "join" path. The button saves the name like Start, records the join wish
// and the main shell opens `pair/join` once after the layout guard flips.

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import Onboarding from '../../src/app/onboarding';
import { COPY } from '../../src/ideas/copy';
import { joinIntent, resetJoinIntentForTests } from '../../src/pairing/join-intent';
import type { Launch } from '../../src/runtime/launch';
import { LaunchProvider } from '../../src/runtime/session-context';
import { RootShell } from '../../src/shell/RootShell';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakePairing } from '../support/fake-pairing';
import { createFakeSession } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('../../src/theme/fonts', () => ({
  fontFamilies: { display: 'D', body: 'B', bodyMedium: 'BM', bodySemi: 'BS', bodyBold: 'BB' },
  useAppFonts: () => true,
}));

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  navigate: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
};
jest.mock('expo-router', () => {
  const { Text: T, View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const Stack = ({ children }: { children?: ReactNode }) =>
    R.createElement(V, { testID: 'stack' }, children);
  Stack.Protected = ({ guard, children }: { guard: boolean; children?: ReactNode }) =>
    R.createElement(V, { testID: `protected-${String(guard)}` }, children);
  Stack.Screen = ({ name }: { name: string }) => R.createElement(T, null, `screen:${name}`);
  const ThemeProvider = ({ children }: { children?: ReactNode }) =>
    R.createElement(R.Fragment, null, children);
  return {
    Stack,
    ThemeProvider,
    DefaultTheme: { fonts: {} },
    useRouter: () => mockRouter,
    router: mockRouter,
  };
});

beforeEach(() => {
  mockFontScale(1);
  resetJoinIntentForTests();
});

afterEach(() => {
  restoreFontScale();
  jest.clearAllMocks();
  resetJoinIntentForTests();
});

async function setup(
  createIdentity?: FakeSession['createIdentity'],
): Promise<{ fake: FakeSession; create: jest.Mock }> {
  const fake = createFakeSession({ boot: 'first_launch' });
  const create = jest.fn(createIdentity ?? (() => Promise.resolve()));
  fake.createIdentity = create;
  const ui: ReactElement = (
    <ThemeProvider scheme="light">
      <Onboarding />
    </ThemeProvider>
  );
  await renderWithSession(ui, fake);
  return { fake, create };
}

const field = (): ReturnType<typeof screen.getByLabelText> =>
  screen.getByLabelText(COPY.firstLaunch.nameLabel);
const start = (): ReturnType<typeof screen.getByRole> =>
  screen.getByRole('button', { name: COPY.firstLaunch.startList });
const join = (): ReturnType<typeof screen.getByRole> =>
  screen.getByRole('button', { name: COPY.firstLaunch.alreadyStarted });

describe('the onboarding join button', () => {
  it('the join button is enabled once the name is valid', async () => {
    await setup();
    expect(join().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(field(), 'Alex');
    expect(join().props.accessibilityState).toMatchObject({ disabled: false });
    // It keeps its accessible name and a 44 pt target, and the old "later" line is gone.
    expect(join().props.accessibilityLabel).toBe(COPY.firstLaunch.alreadyStarted);
    expect(StyleSheet.flatten(join().props.style).minHeight).toBeGreaterThanOrEqual(44);
    expect(screen.queryByText(/arrives in a later update/)).toBeNull();
    expect(joinIntent.peek()).toBe(false);
  });

  it('an empty name shows the name error and does not create an identity', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { create } = await setup();
    expect(screen.queryByText(COPY.form.nameError)).toBeNull();
    await fireEvent.press(join());
    expect(screen.getByText(COPY.form.nameError)).toBeOnTheScreen();
    await fireEvent.press(join());
    expect(announce).toHaveBeenLastCalledWith(COPY.form.nameError);
    expect(create).not.toHaveBeenCalled();
    expect(joinIntent.peek()).toBe(false);
  });

  it('a valid name creates the identity then opens the join route once', async () => {
    const { fake, create } = await setup();
    await fireEvent.changeText(field(), '  Alex  ');
    await fireEvent.press(join());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('Alex');
    expect(joinIntent.peek()).toBe(true);
    // The screen itself never navigates; the main shell does, once the guard flips.
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(fake.boot).toBe('first_launch');
  });

  it('a double tap creates one identity', async () => {
    let resolve: () => void = () => undefined;
    const { create } = await setup(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    await fireEvent.changeText(field(), 'Alex');
    await fireEvent.press(join());
    await fireEvent.press(join());
    await fireEvent.press(start());
    expect(create).toHaveBeenCalledTimes(1);
    expect(join().props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => {
      resolve();
    });
    await fireEvent.press(join());
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a failed createIdentity keeps the typed name and shows the error', async () => {
    const { create } = await setup(() => Promise.reject(new Error('disk full')));
    await fireEvent.changeText(field(), 'Alex');
    await fireEvent.press(join());
    expect(await screen.findByText(COPY.extra.startFailed)).toBeOnTheScreen();
    expect(field().props.value).toBe('Alex');
    expect(join().props.accessibilityState).toMatchObject({ busy: false, disabled: false });
    // No join wish survives a failed save.
    expect(joinIntent.peek()).toBe(false);
    // A second try is allowed and a rejected invalid_name reads like Start.
    create.mockImplementationOnce(() => Promise.reject(new Error('invalid_name')));
    await fireEvent.press(join());
    expect(await screen.findByText(COPY.extra.nameTooLong)).toBeOnTheScreen();
    expect(joinIntent.peek()).toBe(false);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('Start our list is unchanged', async () => {
    const { create } = await setup();
    await fireEvent.changeText(field(), 'Alex');
    await fireEvent.press(start());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('Alex');
    expect(joinIntent.peek()).toBe(false);
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(start().props.accessibilityState).toMatchObject({ busy: true });
  });
});

describe('the main shell consumes the join wish', () => {
  function launchFor(fake: FakeSession): Launch {
    return {
      session: fake,
      pairing: createFakePairing(),
      platform: {},
      openNamedDb: async () => ({}),
    } as unknown as Launch;
  }

  const shell = (fake: FakeSession): ReactElement => (
    <LaunchProvider value={launchFor(fake)}>
      <RootShell />
    </LaunchProvider>
  );

  it('after joining is abandoned the person lands on Ideas, not on onboarding', async () => {
    const fake = createFakeSession({ boot: 'first_launch' });
    joinIntent.set();
    const view = await render(shell(fake));
    // Still on onboarding: nothing is pushed before the guard flips, and the wish is kept.
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(joinIntent.peek()).toBe(true);
    expect(screen.getAllByText('screen:onboarding')).toHaveLength(1);

    // The identity exists: the guard flips and the shell opens the join route once.
    await act(async () => {
      fake.setMode('solo', 'normal');
    });
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith('/pair/join');
    expect(joinIntent.peek()).toBe(false);

    // The join route is closed with nothing paired: the stack under it is the tabs, the guard keeps
    // onboarding unreachable, and re-renders never push again.
    await view.rerender(shell(fake));
    await act(async () => {
      fake.setMode('solo', 'normal');
    });
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('protected-true')).toHaveTextContent(/screen:\(tabs\)/);
    // The onboarding group and the recovery group are both closed in a normal boot.
    expect(screen.getAllByTestId('protected-false')[0]).toHaveTextContent('screen:onboarding');
  });

  it('a take that returns false never pushes', async () => {
    const fake = createFakeSession({ boot: 'normal' });
    const view = await render(shell(fake));
    await view.rerender(shell(fake));
    await act(async () => {
      fake.setMode('solo', 'normal');
    });
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});
