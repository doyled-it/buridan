// One sync notice with its action (pairing-screens plan, Task 26; design 7.1). The words and the button
// label come from `notice-map` (and so from `copy.ts`); what the button does is `use-notice-actions`.
// A notice never takes focus when it appears: the Us sheet lists them in one polite live region and
// announces a new one. Words plus an icon, never colour alone. Buttons keep the 44 point target from
// `Button`.
//
// `equivocation` is the loud one: the alarm sheet shows both its choices once, and the banner that stays
// has the one choice that is an action, "Leave this list". "Ask first" is advice, not a button.

import type { ReactElement, Ref } from 'react';
import { View, type HostInstance } from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import type { SyncNoticeView } from '../notice-map';

/** The label of the one button a notice's banner shows, or null when it has none. */
export function bannerButtonLabel(view: SyncNoticeView): string | null {
  if (view.action === 'none') return null;
  const label = view.action === 'ask_first' ? view.actionLabels[1] : view.actionLabels[0];
  return label ?? null;
}

export function NoticeBanner(p: {
  view: SyncNoticeView;
  onAction: (view: SyncNoticeView) => void;
  busy?: boolean;
  failed?: boolean;
  /** The details line for `copy_details`, once asked for. */
  details?: string | null;
  /** The words, for a screen that moves focus back to this notice. */
  textRef?: Ref<HostInstance>;
}): ReactElement {
  const theme = useTheme();
  const { view } = p;
  const label = bannerButtonLabel(view);
  return (
    <View
      testID={`us-notice-${view.code}`}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[2] }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon
          name={view.severity === 'info' ? 'lightbulb' : 'triangle-alert'}
          size={20}
          color={view.severity === 'alarm' ? theme.colors.cut : theme.colors.ink}
        />
      </View>
      <View style={{ flex: 1, gap: theme.space[2] }}>
        <View ref={p.textRef} testID={`notice-text-${view.code}`} accessible>
          <AppText>{view.text}</AppText>
        </View>
        {p.details === null || p.details === undefined ? null : (
          <AppText testID="notice-details" selectable tone="ink2">
            {p.details}
          </AppText>
        )}
        {p.failed === true ? (
          <View accessibilityLiveRegion="polite" testID="notice-action-failed">
            <AppText style={{ color: theme.colors.cut }}>{COPY.extra.noticeActionFailed}</AppText>
          </View>
        ) : null}
        {label === null ? null : (
          <Button
            testID={`notice-action-${view.code}`}
            label={label}
            variant={view.action === 'ask_first' ? 'secondary' : 'quiet'}
            loading={p.busy === true}
            onPress={() => p.onAction(view)}
          />
        )}
      </View>
    </View>
  );
}
