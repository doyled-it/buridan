// The Us sheet's body (pairing-screens plan, Task 24; design 6.4, no mockup). A header with Close, a
// scrolling body (so every row is reachable at 200 percent text) and the rows the model lists for the
// mode. The partner's name is drawn by `PeerCard`, which sanitises it; there is no control to change
// either name (rename is deferred). Notices are listed here with their words only; their actions are
// Task 25's `NoticeBanner`.

import { useEffect, useRef, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  ScrollView,
  View,
  type HostInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon, type IconName } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { COPY } from '../copy';
import type { UsModel, UsRowKind } from '../us-model';
import type { UsSheet as UsSheetState } from '../use-us-sheet';
import { PeerCard } from './PeerCard';

const ROW: Record<
  UsRowKind,
  {
    label: () => string;
    variant: 'primary' | 'secondary' | 'destructive';
    icon?: IconName;
  }
> = {
  invite: { label: () => COPY.us.invite, variant: 'primary', icon: 'users' },
  join: { label: () => COPY.extra.usJoin, variant: 'secondary', icon: 'qr-code' },
  earlier: { label: () => COPY.us.earlier, variant: 'secondary', icon: 'history' },
  leave: { label: () => COPY.us.leave, variant: 'destructive' },
  ended: { label: () => COPY.extra.usEndedEntry, variant: 'secondary', icon: 'lock' },
  recovery: { label: () => COPY.extra.recoveryTitle, variant: 'secondary', icon: 'triangle-alert' },
};

function Names({ model }: { model: UsModel }): ReactElement | null {
  const theme = useTheme();
  if (model.mode !== 'paired') return null;
  return (
    <Card testID="us-names" style={{ gap: theme.space[3] }}>
      <View accessible style={{ gap: theme.space[1] }} testID="us-self">
        <AppText variant="caption" tone="ink2">
          {COPY.extra.you}
        </AppText>
        <AppText style={{ fontFamily: fontFamilies.bodyBold }}>
          {model.selfName ?? COPY.extra.thisPhone}
        </AppText>
      </View>
      <View style={{ gap: theme.space[1] }}>
        <AppText variant="caption" tone="ink2">
          {COPY.extra.usPartnerLabel}
        </AppText>
        <PeerCard name={model.partnerName ?? ''} model={null} />
      </View>
    </Card>
  );
}

function Connection({ model }: { model: UsModel }): ReactElement | null {
  const theme = useTheme();
  if (model.connection === null) return null;
  return (
    <View
      testID="us-connection"
      accessible
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
    >
      <Icon name={model.connection.icon} size={20} color={theme.colors.ink2} />
      <AppText>{model.connection.text}</AppText>
    </View>
  );
}

function Notices({ model }: { model: UsModel }): ReactElement | null {
  const theme = useTheme();
  if (model.mode !== 'paired') return null;
  if (model.notices.length === 0) {
    return (
      <AppText tone="ink2" testID="us-no-notices">
        {COPY.extra.noNotices}
      </AppText>
    );
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: theme.space[2] }}>
      {model.notices.map((n) => (
        <View
          key={n.key}
          testID={`us-notice-${n.code}`}
          accessible
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[2] }}
        >
          <Icon
            name={n.severity === 'info' ? 'lightbulb' : 'triangle-alert'}
            size={20}
            color={theme.colors.ink}
          />
          <View style={{ flex: 1 }}>
            <AppText>{n.text}</AppText>
          </View>
        </View>
      ))}
    </View>
  );
}

export function UsSheet({ sheet }: { sheet: UsSheetState }): ReactElement {
  const theme = useTheme();
  const { model } = sheet;
  const titleRef = useRef<HostInstance>(null);

  // Focus moves into the sheet when it opens (Q6); the native sheet gives it back on close.
  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.bg }} edges={['top', 'bottom']}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[2],
        }}
      >
        <View ref={titleRef} accessible accessibilityRole="header" style={{ flex: 1 }}>
          <AppText variant="title">{COPY.extra.usTitle}</AppText>
        </View>
        <Button
          label={COPY.extra.close}
          icon="x"
          variant="quiet"
          onPress={sheet.close}
          testID="us-close"
        />
      </View>
      <ScrollView
        testID="us-body"
        contentContainerStyle={{
          gap: theme.space[4],
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[5],
        }}
      >
        <Names model={model} />
        <Connection model={model} />
        <Notices model={model} />
        <View style={{ gap: theme.space[3] }}>
          {model.rows.map((row) => (
            <Button
              key={row}
              testID={`us-row-${row}`}
              label={ROW[row].label()}
              variant={ROW[row].variant}
              icon={ROW[row].icon}
              onPress={() => sheet.open(row)}
            />
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
