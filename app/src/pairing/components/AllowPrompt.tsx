// p-allow (design 6.2): "<Name> wants to join", the other phone, the safety sentence, and two
// actions of equal reach, "Allow <Name>" and "Don't allow". The name and model are untrusted text,
// so they only reach the screen through the sanitiser (`PeerCard`, `peerName`). Focus lands on the
// heading, never on Allow. Both buttons disable once one is pressed; the guard is in `usePrompt`.
// Android back and Close both mean Don't allow. The screen's 2:00 deadline is passed in; at the
// deadline `onTimeout` runs once, unless a button answered first.

import type { ReactElement } from 'react';
import { View } from 'react-native';
import { AppText } from '../../theme/AppText';
import { useLargeText, useTheme } from '../../theme/theme';
import { fontFamilies } from '../../theme/fonts';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { COPY } from '../copy';
import { peerName, peerNameInline } from '../peer-display';
import { usePrompt } from '../use-prompt';
import { PartnerAvatar } from './PairAvatars';
import { PairingFrame } from './PairingFrame';
import { PeerCard } from './PeerCard';
import { PromptHeading, TimerRow } from './PromptParts';

export type AllowPromptProps = {
  /** Raw and untrusted. */
  name: string;
  /** Raw and untrusted. */
  model: string;
  deadlineMs: number;
  nowMs: number;
  onAllow: () => void;
  /** Don't allow, Close and Android back. */
  onDeny: () => void;
  /** The deadline passed with no answer. */
  onTimeout: () => void;
};

export function AllowPrompt(p: AllowPromptProps): ReactElement {
  const theme = useTheme();
  const { pending, act } = usePrompt<'allow' | 'deny'>({
    deadlineMs: p.deadlineMs,
    nowMs: p.nowMs,
    onBack: () => act('deny', p.onDeny),
    onTimeout: p.onTimeout,
  });
  const heading = peerName(p.name).text;
  const inline = peerNameInline(p.name).text;
  const busy = pending !== null;
  // At large text the sentence the person must read and the timer come first; the label and the
  // sharing line, which can wait, go below or away (design 10).
  const large = useLargeText();
  const sharing = <AppText tone="ink2">{COPY.allow.sharing}</AppText>;

  return (
    <PairingFrame
      title={COPY.allow.title}
      onClose={() => act('deny', p.onDeny)}
      footer={
        <>
          <Button
            label={COPY.allow.allow(inline)}
            icon="check"
            loading={pending === 'allow'}
            disabled={busy}
            onPress={() => act('allow', p.onAllow)}
            testID="allow-button"
          />
          <Button
            label={COPY.allow.deny}
            variant="secondary"
            loading={pending === 'deny'}
            disabled={busy}
            onPress={() => act('deny', p.onDeny)}
            testID="deny-button"
          />
        </>
      }
    >
      <View style={{ alignSelf: 'stretch', gap: theme.space[4], paddingTop: theme.space[3] }}>
        {large ? null : <PartnerAvatar name={p.name} />}
        <PromptHeading text={COPY.allow.heading(heading)} testID="allow-heading" />
        <Card testID="allow-card" style={{ gap: theme.space[1] }}>
          {large ? null : (
            <AppText variant="small" style={{ fontFamily: fontFamilies.bodyBold }}>
              {COPY.allow.theirPhone}
            </AppText>
          )}
          <PeerCard name={p.name} model={p.model} layout="line" strong />
        </Card>
        <AppText tone="ink2">{COPY.allow.safety(inline)}</AppText>
        {large ? null : sharing}
        <TimerRow
          deadlineMs={p.deadlineMs}
          nowMs={p.nowMs}
          label={COPY.allow.expires}
          announceStart={COPY.extra.requestExpiresAnnounceStart}
          announceThirty={COPY.extra.requestExpiresAnnounce30}
        />
        {large ? sharing : null}
      </View>
    </PairingFrame>
  );
}
