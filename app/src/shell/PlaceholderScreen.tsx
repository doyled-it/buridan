// placeholder: replaced by decide-screens. Tonight and History say that picking is not here yet.

import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import { COPY } from '../ideas/copy';
import { AppText } from '../theme/AppText';
import { useTheme } from '../theme/theme';
import { Buri } from '../ui/Buri';
import { useToastAnchor } from '../ui/toast-anchor';

export function PlaceholderScreen({ children }: { children?: ReactNode }): ReactElement {
  const theme = useTheme();
  const toastAnchored = useToastAnchor();
  return (
    <View
      ref={toastAnchored.ref}
      onLayout={toastAnchored.onLayout}
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: theme.space[5],
        backgroundColor: theme.colors.bg,
      }}
    >
      <Buri pose="empty" size={120} />
      <AppText
        variant="body"
        tone="ink2"
        style={{ textAlign: 'center', marginTop: theme.space[4] }}
      >
        {COPY.extra.pickingLater}
      </AppText>
      {children}
    </View>
  );
}
