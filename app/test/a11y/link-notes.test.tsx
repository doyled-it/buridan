// Task 30 parked findings in LinkNotes: the failed-open message is announced (iOS ignores live
// regions), and the toggle row does not look dead while an error holds the fields open.

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState, type ReactElement } from 'react';
import { AccessibilityInfo, Linking, Platform } from 'react-native';
import { LinkNotes } from '../../src/ideas/components/LinkNotes';
import { COPY } from '../../src/ideas/copy';
import { ThemeProvider } from '../../src/theme/theme';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const realOS = Platform.OS;
beforeEach(() => {
  // A spy on a function that is already a jest mock keeps its calls between tests.
  jest.clearAllMocks();
});

afterEach(() => {
  Platform.OS = realOS;
  jest.restoreAllMocks();
});

function Harness(p: { link?: string; linkError?: string }): ReactElement {
  const [link, setLink] = useState(p.link ?? '');
  const [notes, setNotes] = useState('');
  return (
    <ThemeProvider scheme="light">
      <LinkNotes
        link={link}
        notes={notes}
        linkError={p.linkError}
        onLink={setLink}
        onNotes={setNotes}
      />
    </ThemeProvider>
  );
}

const row = (): ReturnType<typeof screen.getByTestId> => screen.getByTestId('link-notes-row');

describe('LinkNotes failed open', () => {
  it('announces "Could not open the link." once when the open fails, and again after a second failure', async () => {
    Platform.OS = 'ios';
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    await render(<Harness link="https://example.com" />);
    expect(announce).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('link-open'));
    await act(async () => {});
    expect(screen.getByText(COPY.extra.linkOpenFailed)).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenLastCalledWith(COPY.extra.linkOpenFailed);

    // The next press clears the message while it tries, then fails again: said again.
    await fireEvent.press(screen.getByTestId('link-open'));
    await act(async () => {});
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('announces nothing when the link opens', async () => {
    Platform.OS = 'ios';
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    jest.spyOn(Linking, 'openURL').mockResolvedValue();
    await render(<Harness link="https://example.com" />);
    await fireEvent.press(screen.getByTestId('link-open'));
    await act(async () => {});
    expect(screen.queryByText(COPY.extra.linkOpenFailed)).toBeNull();
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('LinkNotes toggle while an error holds it open', () => {
  it('is disabled and expanded while an error shows, so a tap is not a silent no-op', async () => {
    await render(<Harness link="nope" linkError="Use a web link." />);
    expect(screen.getByTestId('link-input')).toBeOnTheScreen();
    expect(row().props.accessibilityState).toMatchObject({ expanded: true, disabled: true });
    await fireEvent.press(row());
    expect(screen.getByTestId('link-input')).toBeOnTheScreen();
  });

  it('stays open when the error clears, and then toggles again', async () => {
    function Fix(): ReactElement {
      const [error, setError] = useState<string | undefined>('Use a web link.');
      return (
        <ThemeProvider scheme="light">
          <LinkNotes
            link=""
            notes=""
            linkError={error}
            onLink={() => setError(undefined)}
            onNotes={() => undefined}
          />
        </ThemeProvider>
      );
    }
    await render(<Fix />);
    await fireEvent.changeText(screen.getByTestId('link-input'), 'https://example.com');
    expect(screen.getByTestId('link-input')).toBeOnTheScreen();
    expect(row().props.accessibilityState).toMatchObject({ expanded: true });
    expect(row().props.accessibilityState.disabled).not.toBe(true);
    await fireEvent.press(row());
    expect(screen.queryByTestId('link-input')).toBeNull();
    expect(row().props.accessibilityState).toMatchObject({ expanded: false });
  });

  it('a plain collapsed row is enabled and collapsed', async () => {
    await render(<Harness />);
    expect(row().props.accessibilityState).toMatchObject({ expanded: false });
    expect(row().props.accessibilityState.disabled).not.toBe(true);
    await fireEvent.press(row());
    expect(screen.getByTestId('link-input')).toBeOnTheScreen();
  });
});
