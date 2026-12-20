import type { ReactElement } from 'react';
import { View } from 'react-native';
import { AppText } from '../../theme/AppText';
import { COPY } from '../../ideas/copy';

// Stub: replaced by the real ideas list in Task 24 (ideas-screens plan).
export default function Ideas(): ReactElement {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <AppText variant="heading">{COPY.tabs.ideas}</AppText>
    </View>
  );
}
