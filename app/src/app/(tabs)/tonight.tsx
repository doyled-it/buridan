import { useCallback, useRef } from 'react';
import type { ReactElement } from 'react';
import { AccessibilityInfo, findNodeHandle, Platform, View, type HostInstance } from 'react-native';
import { Link, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { UsHeaderButton } from '../../pairing/components/UsHeaderButton';
import { PlaceholderScreen } from '../../shell/PlaceholderScreen';
import { useTheme } from '../../theme/theme';

// placeholder: replaced by decide-screens. Tonight is where picking will live. The toolbar holds the
// avatars button that opens the Us sheet; focus goes back to it when the sheet closes.
export default function Tonight(): ReactElement {
  const theme = useTheme();
  const usControl = useRef<HostInstance | null>(null);
  const usOpened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!usOpened.current) return;
      usOpened.current = false;
      const node = findNodeHandle(usControl.current);
      if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
    }, []),
  );
  return (
    <SafeAreaView
      edges={Platform.OS === 'ios' ? ['top'] : []}
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
    >
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'flex-end',
          paddingHorizontal: theme.space[4],
          paddingTop: theme.space[3],
        }}
      >
        <UsHeaderButton
          buttonRef={usControl}
          onOpen={() => {
            usOpened.current = true;
          }}
        />
      </View>
      <PlaceholderScreen>
        {/* Only a build made with the flag has the route; elsewhere Metro folds this branch away. */}
        {process.env.EXPO_PUBLIC_RUNTIME_CHECK === '1' ? (
          <Link href="/runtime-check">Runtime check</Link>
        ) : null}
      </PlaceholderScreen>
    </SafeAreaView>
  );
}
