// The real `NativeHeader`: it turns a header description into expo-router's `Stack.Screen` options and
// `Stack.Toolbar` items. The navigator itself is faked so the props it receives are readable.

import { render } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { nativeHeader } from '../../src/shell/header-items';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';

jest.unmock('../../src/shell/NativeHeader');

type ButtonProps = {
  icon?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  tintColor?: string;
  variant?: string;
  onPress?: () => void;
  children?: ReactNode;
};
const mockScreens: Record<string, unknown>[] = [];
const mockToolbars: { placement: string; buttons: ButtonProps[] }[] = [];

jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const Stack = {
    Screen: ({ options }: { options: Record<string, unknown> }) => {
      mockScreens.push(options);
      return null;
    },
    Toolbar: Object.assign(
      ({ placement, children }: { placement: string; children?: ReactNode }) => {
        mockToolbars.push({
          placement,
          buttons: R.Children.toArray(children).map((c) => (c as ReactElement<ButtonProps>).props),
        });
        return null;
      },
      { Button: () => null },
    ),
  };
  return { Stack };
});

import { NativeHeader } from '../../src/shell/NativeHeader';

beforeEach(() => {
  mockScreens.length = 0;
  mockToolbars.length = 0;
});

const wrap = (node: ReactElement): ReactElement => (
  <ThemeProvider scheme="light">{node}</ThemeProvider>
);

describe('NativeHeader', () => {
  it('renders nothing without a description (Android)', async () => {
    await render(wrap(<NativeHeader spec={null} on={{}} />));
    expect(mockScreens).toHaveLength(0);
    expect(mockToolbars).toHaveLength(0);
  });

  it('sets the centred title and shows the header', async () => {
    await render(
      wrap(<NativeHeader spec={nativeHeader('new', 'ios', { canSave: true })} on={{}} />),
    );
    expect(mockScreens[0]).toEqual(
      expect.objectContaining({ title: 'New idea', headerShown: true, headerLargeTitle: false }),
    );
  });

  it('the Ideas list asks for the large title', async () => {
    await render(wrap(<NativeHeader spec={nativeHeader('ideas', 'ios', {})} on={{}} />));
    expect(mockScreens[0]).toEqual(expect.objectContaining({ headerLargeTitle: true }));
  });

  it('puts Close on the left as a symbol button and a prominent Save on the right', async () => {
    const close = jest.fn();
    const save = jest.fn();
    await render(
      wrap(
        <NativeHeader
          spec={nativeHeader('new', 'ios', { canSave: true, saveDisabled: true })}
          on={{ close, save }}
        />,
      ),
    );
    const left = mockToolbars.find((t) => t.placement === 'left');
    const right = mockToolbars.find((t) => t.placement === 'right');
    expect(left?.buttons).toEqual([
      expect.objectContaining({ icon: 'xmark', accessibilityLabel: 'Close', variant: 'plain' }),
    ]);
    expect(right?.buttons).toEqual([
      expect.objectContaining({
        children: 'Save',
        variant: 'prominent',
        disabled: true,
        tintColor: colors.light.accent,
      }),
    ]);
    left?.buttons[0]?.onPress?.();
    right?.buttons[0]?.onPress?.();
    expect(close).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('declares no toolbar for a side with no items', async () => {
    await render(wrap(<NativeHeader spec={nativeHeader('labels', 'ios')} on={{}} />));
    expect(mockToolbars.map((t) => t.placement)).toEqual(['right']);
    expect(mockToolbars[0]?.buttons).toEqual([expect.objectContaining({ children: 'Done' })]);
  });
});
