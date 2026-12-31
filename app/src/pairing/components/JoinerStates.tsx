// The joiner's states after a scan (pairing-screens plan, Task 22; design 6.3 and 7.3, mockups p-check,
// p-paired and p-startover): waiting, check, paired, start over and unavailable. This replaces the
// Task 21 stub (`JoinStates`) in place; `JoinScreen` draws it.
//
//  - waiting: the calm Buri and "Waiting for the other phone". Cancel is `giveUp()`.
//  - check: "Paired with <inviter>." and "<inviter> still has to confirm", keep it open. Cancel is
//    `giveUp()`. No "See our list" yet and nothing is shared.
//  - paired: heading, "Their phone" with the `PeerCard` (the model only when known; the joiner never
//    learns it), "<inviter>'s list is on its way", and "See our list". "Not this phone? Start over" is
//    not drawn (plan Appendix 6).
//  - startover: one sentence from `failureText` for the joiner, one "Start over", and a "Details"
//    line only for `welcome_rejected`.
//
// The inviter's name and the phone model are the other phone's own text: only sanitised forms are drawn.
// Every action disables after a press (the hook guards re-entry); screen reader focus moves to the
// heading or sentence when a state appears and the status line is announced without moving focus.

import { useEffect, type ReactElement } from 'react';
import { View } from 'react-native';
import { Icon } from '../../icons/Icon';
import type { PairingFailure } from '../../runtime/pairing-session';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useLargeText, useTheme } from '../../theme/theme';
import { Buri } from '../../ui/Buri';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { useSnapshot } from '../../ideas/session';
import { announce } from '../../ui/feedback';
import { usePairedStartOver } from '../use-paired-start-over';
import type { JoinerScreen } from '../flow-model';
import { COPY } from '../copy';
import { failureText } from '../notice-map';
import { peerName, peerNameInline } from '../peer-display';
import { PairAvatars } from './PairAvatars';
import { PairedBody } from './PairedBody';
import { PairingFrame } from './PairingFrame';
import { PromptHeading } from './PromptParts';
import { StartOverMessage } from './StartOverMessage';

export type JoinStatesScreen = Extract<
  JoinerScreen,
  'waiting' | 'check' | 'paired' | 'startover' | 'unavailable'
>;

/** What the states need from the join route's hook. Names are raw; this file sanitises them. */
export type JoinStatesModel = {
  /** The inviter's name as the phone last saw it (check, paired), or null. */
  readonly peerName: string | null;
  /** The other phone's model, on the paired view: null for the joiner in practice, shown only if known. */
  readonly peerModel: string | null;
  /** Set while the screen is `startover` or `unavailable`. */
  readonly failure: { readonly reason: PairingFailure; readonly welcomeCode?: string } | null;
  /** Cancel while waiting or checking: the session's `giveUp()`. Once per state. */
  readonly giveUp: () => void;
  /** True after Cancel was pressed in this state. */
  readonly giveUpPending: boolean;
  /** "Start over": back to the first step of the joiner. */
  readonly startOver: () => void;
  /** "See our list": leave the route for the Ideas tab. */
  readonly seeList: () => void;
  readonly seeListPending: boolean;
};

export function JoinerStates(p: {
  screen: JoinStatesScreen;
  states: JoinStatesModel;
  onClose: () => void;
}): ReactElement {
  const { screen, states: m, onClose } = p;
  switch (screen) {
    case 'waiting':
      return <Waiting m={m} onClose={onClose} />;
    case 'check':
      return <Check m={m} onClose={onClose} />;
    case 'paired':
      return <Paired m={m} onClose={onClose} />;
    case 'startover':
    case 'unavailable':
      return <Failed m={m} onClose={onClose} startOver={screen === 'startover'} />;
    default: {
      const never: never = screen;
      throw new Error(`unhandled joiner state: ${String(never)}`);
    }
  }
}

type Part = { m: JoinStatesModel; onClose: () => void };

function CancelButton(p: { m: JoinStatesModel }): ReactElement {
  return (
    <Button
      label={COPY.check.cancel}
      variant="quiet"
      loading={p.m.giveUpPending}
      disabled={p.m.giveUpPending}
      onPress={p.m.giveUp}
      testID="join-cancel"
    />
  );
}

function Waiting({ m, onClose }: Part): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  return (
    <PairingFrame title={COPY.startOver.title} onClose={onClose} footer={<CancelButton m={m} />}>
      <View
        style={{
          alignSelf: 'stretch',
          alignItems: 'center',
          gap: theme.space[4],
          paddingTop: theme.space[5],
        }}
      >
        {large ? null : (
          <View testID="waiting-buri">
            <Buri pose="empty" size={160} />
          </View>
        )}
        <PromptHeading text={COPY.check.waiting} testID="waiting-heading" />
      </View>
    </PairingFrame>
  );
}

function Check({ m, onClose }: Part): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  const selfName = useSnapshot().selfName;
  const inline = peerNameInline(m.peerName ?? '').text;
  const lead = peerName(m.peerName ?? '').text;
  const still = COPY.check.stillToConfirm(lead);
  useEffect(() => {
    announce(still);
  }, [still]);
  return (
    // The mockup (p-check) shows no title; the X stays so there is a way out besides Cancel.
    <PairingFrame title={null} onClose={onClose} footer={<CancelButton m={m} />}>
      <View
        testID="check-body"
        style={{
          alignSelf: 'stretch',
          flexGrow: 1,
          justifyContent: 'center',
          gap: theme.space[4],
        }}
      >
        {large ? null : <PairAvatars selfName={selfName} partnerName={m.peerName ?? ''} />}
        <PromptHeading text={COPY.check.headline(inline)} testID="check-heading" />
        <Card
          testID="check-card"
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}
        >
          <Icon name="hourglass" size={24} color={theme.colors.ink2} />
          <View style={{ flex: 1, gap: theme.space[1] }} accessibilityLiveRegion="polite">
            <AppText style={{ fontFamily: fontFamilies.bodyBold }}>{still}</AppText>
            <AppText tone="ink2">{COPY.extra.checkWillLook(lead)}</AppText>
          </View>
        </Card>
        <AppText tone="ink2" variant="small">
          {COPY.extra.checkNothingShared(lead)}
        </AppText>
      </View>
    </PairingFrame>
  );
}

function Paired({ m, onClose }: Part): ReactElement {
  const name = m.peerName ?? '';
  const label = peerName(name).text;
  const startOver = usePairedStartOver(onClose, m.seeList);
  return (
    <PairingFrame
      title={null}
      onClose={startOver.close}
      footer={
        <Button
          label={COPY.paired.seeList}
          loading={m.seeListPending}
          disabled={m.seeListPending}
          onPress={startOver.seeList}
          testID="paired-done"
        />
      }
    >
      <PairedBody
        heading={COPY.paired.heading(peerNameInline(name).text)}
        name={name}
        model={m.peerModel}
        line={COPY.extra.onItsWayJoiner(label)}
        announceLine
        onStartOver={startOver}
      />
    </PairingFrame>
  );
}

function Failed(p: Part & { startOver: boolean }): ReactElement {
  const { m, onClose } = p;
  const failure = m.failure;
  const words =
    failure === null
      ? { primary: '' }
      : failureText(failure.reason, m.peerName, failure.welcomeCode, 'joiner');
  return (
    <PairingFrame
      title={COPY.startOver.title}
      onClose={onClose}
      footer={
        p.startOver ? (
          <>
            <Button
              label={COPY.startOver.startOver}
              icon="refresh-cw"
              onPress={m.startOver}
              testID="join-start-over"
            />
            <Button
              label={COPY.startOver.cancel}
              variant="quiet"
              onPress={onClose}
              testID="join-start-over-cancel"
            />
          </>
        ) : undefined
      }
    >
      <StartOverMessage text={words.primary} details={words.details} />
    </PairingFrame>
  );
}
