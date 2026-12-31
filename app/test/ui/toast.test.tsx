import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { useEffect, type ReactElement } from 'react';
import { AccessibilityInfo, Animated, Platform, Text } from 'react-native';
import { ThemeProvider } from '../../src/theme/theme';
import { tick } from '../../src/ui/feedback';
import { ToastHost, useToast } from '../../src/ui/ToastHost';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

// The native overlay renders nothing in Jest, so it is a View that records the one prop that matters.
// Jest therefore proves only the STRUCTURE (on iOS the toast sits inside the overlay, the overlay is
// not an accessibility modal, and it exists only while a toast is up). That the overlay is really drawn
// above a native fullScreenModal or formSheet can only be seen on an iOS simulator or phone.
jest.mock('react-native-screens', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FullWindowOverlay: (p: {
      children?: import('react').ReactNode;
      unstable_accessibilityContainerViewIsModal?: boolean;
    }) =>
      R.createElement(
        View,
        {
          testID: 'full-window-overlay',
          accessibilityHint: String(p.unstable_accessibilityContainerViewIsModal),
        },
        p.children,
      ),
  };
});

type Api = ReturnType<typeof useToast>;
type ShowArg = Parameters<Api['show']>[0];

let api: Api;

function Grab(): ReactElement {
  const toast = useToast();
  useEffect(() => {
    api = toast;
  });
  return <Text>screen content</Text>;
}

function tree(): ReactElement {
  return (
    <ThemeProvider scheme="light">
      <ToastHost>
        <Grab />
      </ToastHost>
    </ThemeProvider>
  );
}

async function show(t: ShowArg): Promise<void> {
  await act(async () => {
    api.show(t);
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  (AccessibilityInfo.announceForAccessibility as jest.Mock).mockClear();
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('ToastHost', () => {
  it('show renders the message and the Undo action', async () => {
    await render(tree());
    expect(screen.queryByTestId('toast')).toBeNull();
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    expect(screen.getByText('screen content')).toBeTruthy();
    expect(screen.getByText('Added Tacos.')).toBeTruthy();
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo).toBeTruthy();
    expect(screen.getByTestId('toast').props.accessibilityViewIsModal).toBeUndefined();
  });

  it('pressing the action calls onAction once and dismisses', async () => {
    const onAction = jest.fn();
    await render(tree());
    await show({ message: 'Deleted Tacos.', actionLabel: 'Undo', onAction });
    const undo = screen.getByRole('button', { name: 'Undo' });
    await fireEvent.press(undo);
    await fireEvent.press(undo);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Deleted Tacos.')).toBeNull();
    await advance(20000);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('auto-dismisses after 6000 ms (fake timers)', async () => {
    await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    await advance(5999);
    expect(screen.getByText('Added Tacos.')).toBeTruthy();
    await advance(1);
    expect(screen.queryByText('Added Tacos.')).toBeNull();
  });

  it('lasts 15000 ms with a screen reader on', async () => {
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    await advance(14999);
    expect(screen.getByText('Added Tacos.')).toBeTruthy();
    await advance(1);
    expect(screen.queryByText('Added Tacos.')).toBeNull();
  });

  it('a second toast replaces the first', async () => {
    await render(tree());
    await show({ message: 'First', actionLabel: 'Undo', onAction: () => undefined });
    await advance(4000);
    await show({ message: 'Second', actionLabel: 'Undo', onAction: () => undefined });
    expect(screen.queryByText('First')).toBeNull();
    expect(screen.getByText('Second')).toBeTruthy();
    await advance(4000);
    expect(screen.getByText('Second')).toBeTruthy();
    await advance(2000);
    expect(screen.queryByText('Second')).toBeNull();
  });

  it('announces the message without moving focus', async () => {
    const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    if (Platform.OS === 'ios') {
      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('Added Tacos.');
      expect(screen.getByText('Added Tacos.').props.accessibilityLiveRegion).toBeUndefined();
    } else {
      expect(announce).not.toHaveBeenCalled();
      expect(screen.getByText('Added Tacos.').props.accessibilityLiveRegion).toBe('polite');
    }
    expect(focus).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Undo' }).props.autoFocus).toBeUndefined();
  });

  it('reduced motion: no animated value is started', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const timing = jest.spyOn(Animated, 'timing');
    await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    expect(screen.getByText('Added Tacos.')).toBeTruthy();
    expect(timing).not.toHaveBeenCalled();
  });

  it('without reduced motion the toast fades in over 160 ms', async () => {
    const timing = jest.spyOn(Animated, 'timing');
    await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    expect(timing).toHaveBeenCalledTimes(1);
    expect(timing.mock.calls[0]?.[1]).toMatchObject({ duration: 160, useNativeDriver: true });
  });

  it('unmount clears the timer', async () => {
    const set = jest.spyOn(globalThis, 'setTimeout');
    const clear = jest.spyOn(globalThis, 'clearTimeout');
    const { unmount } = await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction: () => undefined });
    const index = set.mock.calls.findIndex(([, ms]) => ms === 6000);
    expect(index).toBeGreaterThanOrEqual(0);
    const handle = set.mock.results[index]?.value;
    await unmount();
    expect(clear).toHaveBeenCalledWith(handle);
  });
});

describe('ToastHost over native presentations (iOS)', () => {
  const original = Platform.OS;
  afterEach(() => {
    Platform.OS = original;
  });

  it('draws the toast inside the full window overlay, which is not an accessibility modal', async () => {
    Platform.OS = 'ios';
    await render(tree());
    await show({ message: 'Could not start over.' });
    const overlay = screen.getByTestId('full-window-overlay');
    expect(overlay.props.accessibilityHint).toBe('false');
    expect(within(overlay).getByTestId('toast')).toBeTruthy();
    expect(within(overlay).getByText('Could not start over.')).toBeTruthy();
  });

  it('mounts the overlay only while a toast is active', async () => {
    Platform.OS = 'ios';
    await render(tree());
    expect(screen.queryByTestId('full-window-overlay')).toBeNull();
    await show({ message: 'Added Tacos.' });
    expect(screen.getByTestId('full-window-overlay')).toBeTruthy();
    await advance(6000);
    expect(screen.queryByTestId('full-window-overlay')).toBeNull();
  });

  it('the Undo action still works inside the overlay', async () => {
    Platform.OS = 'ios';
    const onAction = jest.fn();
    await render(tree());
    await show({ message: 'Added Tacos.', actionLabel: 'Undo', onAction });
    await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('full-window-overlay')).toBeNull();
  });

  it('Android keeps the toast in the root tree, with no overlay', async () => {
    Platform.OS = 'android';
    await render(tree());
    await show({ message: 'Added Tacos.' });
    expect(screen.queryByTestId('full-window-overlay')).toBeNull();
    expect(screen.getByTestId('toast')).toBeTruthy();
  });
});

describe('feedback', () => {
  it('tick is a no-op seam', () => {
    expect(tick()).toBeUndefined();
  });
});
