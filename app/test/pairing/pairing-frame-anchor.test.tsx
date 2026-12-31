// The toast must not cover the pinned footer button of a pairing step (the paired screen's "See our
// list"). The frame reports the bottom edge of its body, which is the top edge of the footer, through
// `useToastAnchor`, so the toast host lifts the toast above the footer.

import { act, render, screen } from '@testing-library/react-native';
import { Text, View } from 'react-native';
import { PairingFrame } from '../../src/pairing/components/PairingFrame';
import { ThemeProvider } from '../../src/theme/theme';
import { toastAnchor } from '../../src/ui/toast-anchor';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

afterEach(() => {
  jest.restoreAllMocks();
  toastAnchor.clear();
});

describe('PairingFrame toast anchor', () => {
  it('reports the bottom of the body, above the pinned footer', async () => {
    await render(
      <ThemeProvider scheme="light">
        <PairingFrame title={null} onClose={jest.fn()} footer={<Text>See our list</Text>}>
          {null}
        </PairingFrame>
      </ThemeProvider>,
    );
    const area = screen.getByTestId('pairing-body-area');
    expect(area).toBeTruthy();
    // Window position of the body area: top 100, height 500, so its bottom edge is 600.
    jest
      .spyOn(View.prototype, 'measureInWindow')
      .mockImplementation(((cb: (...n: number[]) => void) => cb(0, 100, 300, 500)) as never);
    await act(async () => {
      area.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 100, width: 300, height: 500 } } });
    });
    expect(toastAnchor.get()).toBe(600);
  });

  it('clears the anchor when the frame unmounts', async () => {
    const view = await render(
      <ThemeProvider scheme="light">
        <PairingFrame title={null} onClose={jest.fn()}>
          {null}
        </PairingFrame>
      </ThemeProvider>,
    );
    const area = screen.getByTestId('pairing-body-area');
    jest
      .spyOn(View.prototype, 'measureInWindow')
      .mockImplementation(((cb: (...n: number[]) => void) => cb(0, 0, 300, 400)) as never);
    await act(async () => {
      area.props.onLayout?.({});
    });
    expect(toastAnchor.get()).toBe(400);
    await view.unmount();
    expect(toastAnchor.get()).toBeNull();
  });
});
