// The seam for the joiner states after a scan (plan Task 22): waiting, check, paired, startover and
// unavailable. THIS IS A STUB. It draws only the shared frame (title and Close) so the route is
// complete and a real flow never shows a blank screen with no way out; Task 22 replaces the body and
// adds the actions (Cancel is `giveUp()` while waiting and checking).

import type { ReactElement } from 'react';
import { View } from 'react-native';
import type { JoinerScreen } from '../flow-model';
import { COPY } from '../copy';
import { PairingFrame } from './PairingFrame';

export type JoinStatesScreen = Extract<
  JoinerScreen,
  'waiting' | 'check' | 'paired' | 'startover' | 'unavailable'
>;

export function JoinStates(p: { screen: JoinStatesScreen; onClose: () => void }): ReactElement {
  return (
    <PairingFrame title={COPY.prescan.title} onClose={p.onClose}>
      <View testID="join-states" />
    </PairingFrame>
  );
}
