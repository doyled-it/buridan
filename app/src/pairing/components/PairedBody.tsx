// The body of the paired screen, shared by the inviter and the joiner (design 6.2 and 6.3): the heading
// (screen reader focus moves to it once), "Their phone" with the sanitised `PeerCard` (the model line only
// when one is known), and the line about the list on its way. The caller words the heading and the line
// (the inviter's list goes to the partner, the partner's list comes to the joiner) and owns the footer.
// The line is a polite live region on Android and is announced once on iOS, without moving focus.

import { useEffect, type ReactElement } from 'react';
import { View } from 'react-native';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { announce } from '../../ui/feedback';
import { Button } from '../../ui/Button';
import { COPY } from '../copy';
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
  const { announceLine = false, line } = p;
  useEffect(() => {
    if (announceLine) announce(line);
  }, [announceLine, line]);
  return (
    <View style={{ alignSelf: 'stretch', gap: theme.space[3] }}>
      <PromptHeading text={p.heading} testID="paired-heading" />
      <View style={{ gap: theme.space[1] }}>
        <AppText variant="small" tone="ink2">
          {COPY.paired.theirPhone}
        </AppText>
        <PeerCard name={p.name} model={p.model} />
      </View>
      <AppText tone="ink2" accessibilityLiveRegion="polite" testID="paired-line">
        {line}
      </AppText>
      {p.onStartOver === undefined ? null : (
        <Button
          label={COPY.extra.notThisPhone}
          variant="quiet"
          loading={p.onStartOver.running}
          disabled={p.onStartOver.running}
          onPress={p.onStartOver.ask}
          testID="paired-start-over"
        />
      )}
    </View>
  );
}
