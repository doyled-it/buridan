// p-confirm (design 6.2): the inviter looks at the other phone and says whether it shows "Paired with
// <the inviter's name>". "Yes, it says that" is primary, "No" has equal reach; nothing is shared until
// Yes. The other phone's name and model are untrusted and only reach the screen sanitised. Focus lands
// on the heading. Android back and Close mean No. The 2:00 deadline is passed in, as for Allow.

import type { ReactElement } from 'react';
import { View } from 'react-native';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
import { peerModel, peerNameInline } from '../peer-display';
import { usePrompt } from '../use-prompt';
import { PairingFrame } from './PairingFrame';
import { PromptHeading, TimerRow } from './PromptParts';

export type ConfirmPromptProps = {
  /** Raw and untrusted. */
  name: string;
  /** Raw and untrusted. */
  model: string;
  /** This phone's own name, the words the other phone should show; null when not known. */
  inviterName: string | null;
  deadlineMs: number;
  nowMs: number;
  onYes: () => void;
  /** No, Close and Android back. */
  onNo: () => void;
  /** The deadline passed with no answer. */
  onTimeout: () => void;
};

export function ConfirmPrompt(p: ConfirmPromptProps): ReactElement {
  const theme = useTheme();
  const { pending, act } = usePrompt<'yes' | 'no'>({
    deadlineMs: p.deadlineMs,
    nowMs: p.nowMs,
    onBack: () => act('no', p.onNo),
    onTimeout: p.onTimeout,
  });
  const name = peerNameInline(p.name).text;
  const model = peerModel(p.model);
  const busy = pending !== null;

  return (
    <PairingFrame
      title={COPY.confirm.title}
      onClose={() => act('no', p.onNo)}
      footer={
        <>
          <Button
            label={COPY.confirm.yes}
            icon="check"
            loading={pending === 'yes'}
            disabled={busy}
            onPress={() => act('yes', p.onYes)}
            testID="yes-button"
          />
          <Button
            label={COPY.confirm.no}
            icon="x"
            variant="secondary"
            loading={pending === 'no'}
            disabled={busy}
            onPress={() => act('no', p.onNo)}
            testID="no-button"
          />
        </>
      }
    >
      <View style={{ alignSelf: 'stretch', gap: theme.space[3] }}>
        <PromptHeading text={COPY.confirm.heading(name)} testID="confirm-heading" />
        <AppText tone="ink2">
          {model === null
            ? COPY.extra.confirmQuestionNoModel(name)
            : COPY.confirm.question(name, model)}
        </AppText>
        {p.inviterName === null ? null : (
          <View
            testID="confirm-phrase"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[3],
              padding: theme.space[4],
              borderRadius: theme.radius.card,
              backgroundColor: theme.colors.cardBg,
              borderWidth: 1,
              borderColor: theme.colors.line,
            }}
          >
            <Icon name="circle-check" size={24} color={theme.colors.ink2} />
            <View style={{ flex: 1 }}>
              <AppText style={{ fontFamily: fontFamilies.bodyBold }}>
                {COPY.confirm.phrase(p.inviterName)}
              </AppText>
            </View>
          </View>
        )}
        <AppText variant="small" tone="ink2">
          {COPY.confirm.hint}
        </AppText>
        <TimerRow
          deadlineMs={p.deadlineMs}
          nowMs={p.nowMs}
          label={COPY.confirm.answerWithin}
          announceStart={COPY.extra.answerAnnounceStart}
          announceThirty={COPY.extra.answerAnnounce30}
        />
      </View>
    </PairingFrame>
  );
}
