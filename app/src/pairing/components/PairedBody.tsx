// The body of the paired screen, shared by the inviter and the joiner (design 6.2 and 6.3, mockup p-paired):
// the avatar pair, the heading (screen reader focus moves to it once), one card with "Their phone" and the
// sanitised `PeerCard` as a single line "name, model" (the model only when one is known), the line about the
// list on its way and the link "Not this phone? Start over". The content is centred in the room it has. The
// caller words the heading and the line (the inviter's list goes to the partner, the partner's list comes to
// the joiner) and owns the footer. The line is a polite live region on Android and is announced once on iOS,
// without moving focus. At large text the avatars go, so the sentence keeps its room (design 10).

import { useEffect, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { useSnapshot } from '../../ideas/session';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useLargeText, useTheme } from '../../theme/theme';
import { announce } from '../../ui/feedback';
import { Card } from '../../ui/Card';
import { COPY } from '../copy';
import { PairAvatars } from './PairAvatars';
import { PeerCard } from './PeerCard';
import { PromptHeading } from './PromptParts';

export function PairedBody(p: {
  heading: string;
  /** Raw, untrusted: `PeerCard` sanitises it. */
  name: string;
  /** Raw, untrusted; null when the model is not known. */
  model: string | null;
  line: string;
  /** Speak the line on iOS when the screen appears. */
  announceLine?: boolean;
  /** "Not this phone? Start over": shown under the line when given. */
  onStartOver?: { ask: () => void; running: boolean };
}): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  const selfName = useSnapshot().selfName;
  const { announceLine = false, line } = p;
  useEffect(() => {
    if (announceLine) announce(line);
  }, [announceLine, line]);
  const start = p.onStartOver;
  return (
    <View
      testID="paired-body"
      style={{ alignSelf: 'stretch', flexGrow: 1, justifyContent: 'center', gap: theme.space[4] }}
    >
      {large ? null : <PairAvatars selfName={selfName} partnerName={p.name} />}
      <PromptHeading text={p.heading} testID="paired-heading" />
      <Card testID="paired-card" style={{ gap: theme.space[1] }}>
        <AppText variant="small" style={{ fontFamily: fontFamilies.bodyBold }}>
          {COPY.paired.theirPhone}
        </AppText>
        <PeerCard name={p.name} model={p.model} layout="line" />
      </Card>
      <AppText tone="ink2" accessibilityLiveRegion="polite" testID="paired-line">
        {line}
      </AppText>
      {start === undefined ? null : (
        <Pressable
          testID="paired-start-over"
          accessibilityRole="button"
          accessibilityLabel={COPY.extra.notThisPhone}
          accessibilityState={{ disabled: start.running, busy: start.running }}
          disabled={start.running}
          onPress={start.ask}
          style={({ pressed }) => ({
            alignSelf: 'flex-start',
            minHeight: theme.hit,
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          {start.running ? (
            <ActivityIndicator color={theme.colors.accentText} />
          ) : (
            <AppText tone="accent" style={{ fontFamily: fontFamilies.bodyBold }}>
              {COPY.extra.notThisPhone}
            </AppText>
          )}
        </Pressable>
      )}
    </View>
  );
}
