// The camera permission panel on the joiner's scan route (design 7.3). Calm in every state: no error
// colour, no Buri, no alarm icon. First time it gives the one sentence and Continue (the only way to the
// OS prompt). After a refusal it says the camera is off and offers Open Settings and Not now. When the OS
// will not ask again it adds the line that only Settings can change it, and offers no Continue, so
// nothing can call the OS prompt that would do nothing.

import type { ReactElement } from 'react';
import { View } from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import type { Permission } from '../flow-model';

export function PermissionPanel(p: {
  state: Permission;
  onContinue: () => void;
  onOpenSettings: () => void;
  onNotNow: () => void;
  /** The OS prompt is open: Continue shows its pending state and ignores presses. */
  busy?: boolean;
}): ReactElement | null {
  const theme = useTheme();
  if (p.state === 'granted') return null;
  const denied = p.state === 'denied' || p.state === 'denied_blocked';

  return (
    <View
      testID="permission-panel"
      style={{ alignSelf: 'stretch', gap: theme.space[4], paddingVertical: theme.space[4] }}
    >
      <View style={{ alignItems: 'center' }}>
        <Icon name={denied ? 'lock' : 'camera'} size={40} color={theme.colors.ink2} />
      </View>
      <AppText variant="title" accessibilityRole="header" style={{ textAlign: 'center' }}>
        {COPY.extra.permissionTitle}
      </AppText>
      {denied ? (
        <View style={{ gap: theme.space[3] }}>
          <AppText style={{ textAlign: 'center' }}>{COPY.extra.permissionDenied}</AppText>
          {p.state === 'denied_blocked' ? (
            <AppText tone="ink2" style={{ textAlign: 'center' }}>
              {COPY.extra.permissionSettings}
            </AppText>
          ) : null}
        </View>
      ) : (
        <AppText style={{ textAlign: 'center' }}>{COPY.permission.priming}</AppText>
      )}
      <View style={{ gap: theme.space[2] }}>
        {denied ? (
          <>
            <Button label={COPY.permission.openSettings} onPress={p.onOpenSettings} />
            <Button label={COPY.permission.notNow} variant="quiet" onPress={p.onNotNow} />
          </>
        ) : (
          <Button label={COPY.permission.continue} loading={p.busy} onPress={p.onContinue} />
        )}
      </View>
    </View>
  );
}
