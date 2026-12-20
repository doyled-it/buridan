import { act, fireEvent, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo } from 'react-native';
import Onboarding from '../../src/app/onboarding';
import { COPY } from '../../src/ideas/copy';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakeSession } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockRouter = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, router: mockRouter }));

// The React Native jest setup reports a font scale of 2; start every test at 1.
beforeEach(() => {
  mockFontScale(1);
});

afterEach(() => {
  restoreFontScale();
  jest.clearAllMocks();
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

describe('first launch screen', () => {
  it('Start is disabled until one character and a tap while disabled reads the reason', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await setup();
    expect(start().props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.queryByText(COPY.form.nameError)).toBeNull();

    await fireEvent.press(start());
    expect(screen.getByText(COPY.form.nameError)).toBeOnTheScreen();
    // The button stays focusable and the field is described by the same words.
    expect(field().props.accessibilityHint).toBe(COPY.form.nameError);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenLastCalledWith(COPY.form.nameError);
    await fireEvent.press(start());
    expect(announce).toHaveBeenCalledTimes(2);

    await fireEvent.changeText(field(), 'A');
    expect(start().props.accessibilityState).toMatchObject({ disabled: false });
    expect(screen.queryByText(COPY.form.nameError)).toBeNull();
  });

  it('Start calls createIdentity with the trimmed name once even on a double tap', async () => {
    let resolve: () => void = () => undefined;
    const { create } = await setup(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    await fireEvent.changeText(field(), '  Alex  ');
    await fireEvent.press(start());
    await fireEvent.press(start());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('Alex');
    expect(start().props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => {
      resolve();
    });
    await fireEvent.press(start());
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a rejected createIdentity (invalid_name) shows "Use a shorter name" and keeps the text', async () => {
    const { create } = await setup(() => Promise.reject(new Error('invalid_name')));
    await fireEvent.changeText(field(), 'Alex');
    await fireEvent.press(start());
    expect(await screen.findByText('Use a shorter name')).toBeOnTheScreen();
    expect(field().props.value).toBe('Alex');
    expect(start().props.accessibilityState).toMatchObject({ busy: false, disabled: false });
    expect(create).toHaveBeenCalledTimes(1);
    // Editing clears the message, and a second try is allowed.
    await fireEvent.changeText(field(), 'Alexa');
    expect(screen.queryByText('Use a shorter name')).toBeNull();
  });

  it('the field is empty by default', async () => {
    await setup();
    expect(field().props.value).toBe('');
    expect(screen.getByText(COPY.firstLaunch.title)).toBeOnTheScreen();
    expect(screen.getByText(COPY.firstLaunch.intro)).toBeOnTheScreen();
    expect(screen.getByText(COPY.firstLaunch.nameHelp)).toBeOnTheScreen();
    expect(screen.getByTestId('onboarding-buri')).toBeOnTheScreen();
    // Joining is not built yet: disabled, with the reason on screen.
    const join = screen.getByRole('button', { name: COPY.firstLaunch.alreadyStarted });
    expect(join.props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByText(COPY.extra.joiningLater)).toBeOnTheScreen();
  });

  it('at font scale 2 the Buri image and the second paragraph are absent and the buttons are outside the scroll view', async () => {
    mockFontScale(2);
    await setup();
    expect(screen.queryByTestId('onboarding-buri')).toBeNull();
    expect(screen.queryByText(COPY.firstLaunch.intro)).toBeNull();
    expect(screen.getByText(COPY.firstLaunch.title)).toBeOnTheScreen();
    const scroll = screen.getByTestId('onboarding-scroll');
    expect(
      screen.queryByRole('button', { name: COPY.firstLaunch.startList, hidden: true }),
    ).not.toBeNull();
    const within = (id: string): boolean => {
      for (let n = screen.getByTestId(id).parent; n !== null; n = n.parent) {
        if (n === scroll) return true;
      }
      return false;
    };
    expect(within('onboarding-start')).toBe(false);
    expect(within('onboarding-join')).toBe(false);
    expect(within('onboarding-name')).toBe(true);
  });

  it('after success the screen does not navigate itself', async () => {
    const { create } = await setup();
    await fireEvent.changeText(field(), 'Alex');
    await fireEvent.press(start());
    expect(create).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    // Still mounted: the layout guard, not this screen, decides what comes next.
    expect(screen.getByText(COPY.firstLaunch.title)).toBeOnTheScreen();
  });
});
