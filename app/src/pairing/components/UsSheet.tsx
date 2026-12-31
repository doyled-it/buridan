// The Us sheet's body (pairing-screens plan, Task 24; design 6.4, no mockup). A header with Close, a
// scrolling body (so every row is reachable at 200 percent text) and the rows the model lists for the
// mode. The partner's name is drawn by `PeerCard`, which sanitises it; there is no control to change
// either name (rename is deferred). Notices are listed as `NoticeBanner`s with their actions, and the
// loud ones open the `AlarmSheet` once (Task 26). "Leave this list" from either goes through the sheet's
// `open('leave')`, the same seam as the row, and opens the `LeaveDialog` (Task 27) over this sheet.

import { useCallback, useEffect, useRef, type ReactElement, type RefObject } from 'react';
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
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';
import type { SyncNoticeView } from '../notice-map';
import { useAlarmSheet, isAlarm } from '../use-alarm-sheet';
import { noticeDetails, useNoticeActions } from '../use-notice-actions';
import type { UsModel, UsRowKind } from '../us-model';
import type { UsSheet as UsSheetState } from '../use-us-sheet';
import { AlarmSheet } from './AlarmSheet';
import { LeaveDialog } from './LeaveDialog';
import { NoticeBanner } from './NoticeBanner';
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

/** Speaks a notice that appears while the sheet is open (iOS; Android reads the live region). Never moves focus. */
function useAnnounceNew(notices: readonly SyncNoticeView[]): void {
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(notices.map((n) => n.key));
    // The notices already there when the sheet opens are the sheet's content, not news.
    if (known.current !== null) {
      for (const n of notices) if (!known.current.has(n.key)) announce(n.text);
    }
    known.current = now;
  }, [notices]);
}

function Notices(p: {
  model: UsModel;
  onLeave: () => void;
  alarmTextRef: RefObject<HostInstance | null>;
}): ReactElement | null {
  const { model } = p;
  const theme = useTheme();
  const actions = useNoticeActions({ onLeave: p.onLeave });
  useAnnounceNew(model.notices);
  if (model.mode !== 'paired') return null;
  if (model.notices.length === 0) {
    // "Everything is working" is a claim about the connection: only a live one earns it.
    if (model.connection?.status !== 'live') return null;
    return (
      <AppText tone="ink2" testID="us-no-notices">
        {COPY.extra.noNotices}
      </AppText>
    );
  }
  return (
    <View testID="us-notices" accessibilityLiveRegion="polite" style={{ gap: theme.space[3] }}>
      {model.notices.map((n) => (
        <NoticeBanner
          key={n.key}
          view={n}
          onAction={actions.run}
          busy={actions.busyKey === n.key}
          failed={actions.failedKey === n.key}
          details={actions.detailsKey === n.key ? noticeDetails(n) : null}
          textRef={isAlarm(n) ? p.alarmTextRef : undefined}
        />
      ))}
    </View>
  );
}

export function UsSheet({ sheet }: { sheet: UsSheetState }): ReactElement {
  const theme = useTheme();
  const { model } = sheet;
  const titleRef = useRef<HostInstance>(null);
  const alarmTextRef = useRef<HostInstance>(null);
  const leaveRowRef = useRef<HostInstance>(null);
  const alarm = useAlarmSheet(model.notices);
  const open = sheet.open;
  const leave = useCallback(() => open('leave'), [open]);

  // Focus moves into the sheet when it opens (Q6); the native sheet gives it back on close.
  useEffect(() => {
    const node = findNodeHandle(titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, []);

  // Only a paired phone can leave: if the space ends under an open question, the question goes with it.
  const asking = sheet.leaveRequested && model.mode === 'paired';
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking === wasAsking.current) return;
    wasAsking.current = asking;
    if (asking) return;
    // Focus goes back to the Leave row when the question closes (Q6). After a send the row is gone
    // (the copy is read-only), so it lands on the sheet's title instead.
    const node = findNodeHandle(leaveRowRef.current ?? titleRef.current);
    if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
  }, [asking]);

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
        <Notices model={model} onLeave={leave} alarmTextRef={alarmTextRef} />
        <View style={{ gap: theme.space[3] }}>
          {model.rows.map((row) => (
            <Button
              key={row}
              testID={`us-row-${row}`}
              label={ROW[row].label()}
              variant={ROW[row].variant}
              icon={ROW[row].icon}
              buttonRef={row === 'leave' ? leaveRowRef : undefined}
              onPress={() => sheet.open(row)}
            />
          ))}
        </View>
      </ScrollView>
      {alarm.alarm === null ? null : (
        <AlarmSheet
          text={alarm.alarm.text}
          askLabel={alarm.alarm.actionLabels[0] ?? ''}
          leaveLabel={alarm.alarm.actionLabels[1] ?? COPY.us.leave}
          returnTo={alarmTextRef}
          onAskFirst={alarm.close}
          onLeave={() => {
            alarm.close();
            leave();
          }}
        />
      )}
      {asking ? (
        <LeaveDialog
          partnerName={model.partnerName}
          running={sheet.leave.running}
          failure={sheet.leave.failure}
          onConfirm={sheet.leave.confirm}
          onCancel={sheet.dismissLeave}
        />
      ) : null}
    </SafeAreaView>
  );
}
