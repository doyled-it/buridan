// Screen tests never mount a native header (the system draws it), so `NativeHeader` is replaced for every
// test file by plain buttons carrying the item's testID, label and disabled state. The real component
// has its own test (`test/screens/native-header.test.tsx`), which opts out with `jest.unmock`.

import type { ReactElement } from 'react';
import type { NativeHeaderProps } from '../../src/shell/NativeHeader';

jest.mock('../../src/shell/NativeHeader', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const NativeHeader = ({ spec, on }: NativeHeaderProps): ReactElement | null => {
    if (spec === null) return null;
    const items = [...spec.left, ...spec.right];
    return R.createElement(
      RN.View,
      { testID: 'native-header', accessibilityHint: spec.title },
      spec.title === ''
        ? null
        : R.createElement(
            RN.Text,
            { accessibilityRole: 'header', testID: spec.titleTestID },
            spec.title,
          ),
      items.map((item) =>
        R.createElement(
          RN.Pressable,
          {
            key: item.id,
            testID: item.testID,
            accessibilityRole: 'button',
            accessibilityLabel: item.label,
            accessibilityState: { disabled: item.disabled },
            disabled: item.disabled,
            onPress: on[item.id],
          },
          R.createElement(RN.Text, null, item.label),
        ),
      ),
    );
  };
  return { NativeHeader };
});
