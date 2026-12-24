// iOS form sheets: the footer (Save) must stay above the software keyboard. KeyboardAvoidingView
// measures against the wrong origin inside a sheet, so FormScreen pads from the keyboard's own frame.

import type { ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { Dimensions, Keyboard, Platform, StyleSheet, View } from 'react-native';
import { FormScreen } from '../../src/ideas/components/FormScreen';
import { keyboardCover } from '../../src/ui/keyboard-padding';
import { ThemeProvider } from '../../src/theme/theme';

// Records the edges each safe-area view was asked to inset.
jest.mock('react-native-safe-area-context', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    SafeAreaView: ({ edges, children }: { edges?: string[]; children?: ReactNode }) =>
      R.createElement(
        V,
        { testID: 'safe-area', accessibilityHint: edges === undefined ? 'all' : edges.join(',') },
        children,
      ),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    SafeAreaInsetsContext: R.createContext(null),
  };
});

const realOS = Platform.OS;
afterEach(() => {
  Platform.OS = realOS;
  jest.restoreAllMocks();
});

type Handler = (e: { endCoordinates: { screenY: number; height: number } }) => void;

function captureKeyboard(): Record<string, Handler> {
  const handlers: Record<string, Handler> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, h: Handler) => {
    handlers[name] = h;
    return { remove: jest.fn() };
  }) as never);
  return handlers;
}

describe('keyboardCover', () => {
  it('is the part of the window the keyboard covers', () => {
    expect(keyboardCover(874, 538)).toBe(336);
    expect(keyboardCover(874, 900)).toBe(0);
  });
});

describe('the form sheet on iOS', () => {
  async function renderForm(): Promise<Record<string, Handler>> {
    Platform.OS = 'ios';
    jest
      .spyOn(Dimensions, 'get')
      .mockReturnValue({ width: 402, height: 874, scale: 3, fontScale: 1 });
    const handlers = captureKeyboard();
    await render(
      <ThemeProvider scheme="light">
        <FormScreen
          title="New idea"
          screen="new"
          onClose={jest.fn()}
          footer={<View testID="save-footer" />}
        >
          {null}
        </FormScreen>
      </ThemeProvider>,
    );
    return handlers;
  }

  const bodyPadding = (): number => {
    const body = screen.getByTestId('form-body');
    return (StyleSheet.flatten(body.props.style) as { paddingBottom?: number }).paddingBottom ?? 0;
  };

  it('lifts the footer by the keyboard height, and drops the home-indicator inset meanwhile', async () => {
    const handlers = await renderForm();
    expect(bodyPadding()).toBe(0);
    expect(String(screen.getByTestId('safe-area').props.accessibilityHint)).toBe('top,bottom');
    await act(async () =>
      handlers.keyboardWillChangeFrame?.({ endCoordinates: { screenY: 538, height: 336 } }),
    );
    expect(bodyPadding()).toBe(336);
    expect(String(screen.getByTestId('safe-area').props.accessibilityHint)).toBe('top');
  });

  it('puts the footer back when the keyboard hides', async () => {
    const handlers = await renderForm();
    await act(async () =>
      handlers.keyboardWillChangeFrame?.({ endCoordinates: { screenY: 538, height: 336 } }),
    );
    await act(async () =>
      handlers.keyboardWillHide?.({ endCoordinates: { screenY: 874, height: 0 } }),
    );
    expect(bodyPadding()).toBe(0);
    expect(String(screen.getByTestId('safe-area').props.accessibilityHint)).toBe('top,bottom');
  });
});
