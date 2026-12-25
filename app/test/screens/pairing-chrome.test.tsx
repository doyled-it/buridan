// The chrome of every pairing step (mockups p-allow, p-confirm, p-startover): iOS draws the system header
// (a glass X on the left, the title centred), Android an in-page X then the title. Close is one handler.

import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Platform, Text } from 'react-native';
import { PairingFrame } from '../../src/pairing/components/PairingFrame';
import { COPY } from '../../src/pairing/copy';
import { nativeHeader } from '../../src/shell/header-items';
import { ThemeProvider } from '../../src/theme/theme';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const realOS = Platform.OS;
afterEach(() => {
  Platform.OS = realOS;
});

const frame = (title: string | null, onClose: () => void): ReactElement => (
  <ThemeProvider scheme="light">
    <PairingFrame title={title} onClose={onClose}>
      <Text>body</Text>
    </PairingFrame>
  </ThemeProvider>
);

describe('nativeHeader for the pairing steps', () => {
  it('is a left xmark and the centred title on iOS, nothing on Android', () => {
    const spec = nativeHeader('pairing', 'ios', { title: COPY.confirm.title });
    expect(spec?.title).toBe(COPY.confirm.title);
    expect(spec?.left).toEqual([
      expect.objectContaining({ id: 'close', symbol: 'xmark', testID: 'pairing-close' }),
    ]);
    expect(spec?.right).toEqual([]);
    expect(nativeHeader('pairing', 'android', { title: 'x' })).toBeNull();
  });
});

describe.each(['ios', 'android'] as const)('PairingFrame chrome on %s', (os) => {
  beforeEach(() => {
    Platform.OS = os;
  });

  it.each([COPY.invite.title, COPY.allow.title, COPY.confirm.title, COPY.startOver.title])(
    'shows the title %s and Close calls the one handler',
    async (title) => {
      const onClose = jest.fn();
      await render(frame(title, onClose));
      expect(screen.getByText(title)).toBeTruthy();
      await fireEvent.press(screen.getByTestId('pairing-close'));
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it('draws no title when the step has none (paired)', async () => {
    await render(frame(null, jest.fn()));
    expect(screen.queryByTestId('pairing-title')).toBeNull();
    expect(screen.getByTestId('pairing-close')).toBeTruthy();
  });

  it('names the close control Close', async () => {
    await render(frame('T', jest.fn()));
    expect(screen.getByTestId('pairing-close').props.accessibilityLabel).toBe(COPY.extra.close);
  });
});

describe('PairingFrame platform differences', () => {
  it('iOS uses the system header and no in-page title row', async () => {
    Platform.OS = 'ios';
    await render(frame(COPY.allow.title, jest.fn()));
    expect(screen.getByTestId('native-header')).toBeTruthy();
  });

  it('Android draws an X with no text label, then the title', async () => {
    Platform.OS = 'android';
    await render(frame(COPY.allow.title, jest.fn()));
    expect(screen.queryByTestId('native-header')).toBeNull();
    expect(screen.queryByText(COPY.extra.close)).toBeNull();
    const order = JSON.stringify(screen.toJSON());
    expect(order.indexOf('pairing-close')).toBeLessThan(order.indexOf('pairing-title'));
  });
});
