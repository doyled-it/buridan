// The joiner route's body (design 6.3). It draws the states of `useJoin`: a wait while the camera
// permission is read, the pre-scan notice, the permission panel, the dark scanner, and the seam for the
// states after a scan (`JoinerStates`, Task 22). Every word is from COPY.

import type { ReactElement } from 'react';
import { ActivityIndicator, StatusBar, View } from 'react-native';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';
import type { JoinModel } from '../use-join';
import { JoinerStates } from './JoinerStates';
import { PairingFrame } from './PairingFrame';
import { PermissionPanel } from './PermissionPanel';
import { PrescanActions, PrescanPanel } from './PrescanPanel';
import { Scanner } from './Scanner';

const noop = (): void => undefined;

export function JoinScreen(p: { join: JoinModel }): ReactElement {
  const theme = useTheme();
  const m = p.join;

  switch (m.screen) {
    case 'loading':
      return (
        <PairingFrame title={COPY.prescan.title} onClose={m.close}>
          <View style={{ alignItems: 'center', gap: theme.space[3], paddingTop: theme.space[6] }}>
            <ActivityIndicator color={theme.colors.ink2} />
            <AppText tone="ink2" accessibilityLiveRegion="polite">
              {COPY.extra.starting}
            </AppText>
          </View>
        </PairingFrame>
      );
    case 'prescan':
      return (
        <PairingFrame
          title={COPY.prescan.title}
          onClose={m.close}
          footer={<PrescanActions onScan={m.passPrescan} onNotNow={m.close} />}
        >
          <PrescanPanel n={m.n} />
        </PairingFrame>
      );
    case 'permission':
    case 'denied':
    case 'denied_blocked':
      return (
        <PairingFrame title={COPY.scan.title} onClose={m.close}>
          <PermissionPanel
            state={m.screen === 'permission' ? 'undetermined' : m.screen}
            busy={m.permissionBusy}
            onContinue={m.onContinue}
            onOpenSettings={m.openSettings}
            onNotNow={m.close}
          />
        </PairingFrame>
      );
    case 'scanning':
      return (
        <>
          <StatusBar barStyle="light-content" />
          <Scanner onCode={m.onCode} onWrongCode={noop} active={m.active} onClose={m.close} />
        </>
      );
    case 'waiting':
    case 'check':
    case 'paired':
    case 'startover':
    case 'unavailable':
      return <JoinerStates screen={m.screen} states={m.states} onClose={m.close} />;
    default: {
      const never: never = m.screen;
      throw new Error(`unhandled join screen: ${String(never)}`);
    }
  }
}
