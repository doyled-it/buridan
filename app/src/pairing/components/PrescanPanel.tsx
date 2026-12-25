// The notice before the camera (design 6.3, mockup p-prescan): what happens to the ideas on this phone
// if the person joins. It is shown only when the phone holds at least one live idea, so the count is
// never zero here. Three plain statements, each with a short detail line; every word is from COPY.
// The body scrolls at large text and the two actions are pinned by the route's frame.

import type { ReactElement } from 'react';
import { PixelRatio, View } from 'react-native';
import { Icon, type IconName } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { COPY } from '../copy';

/** The row icons follow the text size (the mockup's large text draws them bigger), up to twice. */
const ICON_BASE = 24;
const ICON_SCALE_CAP = 2;

function Point(p: {
  icon: IconName;
  text: string;
  detail: string;
  testID: string;
  iconTestID: string;
}): ReactElement {
  const theme = useTheme();
  const size = Math.round(
    ICON_BASE * Math.min(Math.max(PixelRatio.getFontScale(), 1), ICON_SCALE_CAP),
  );
  return (
    <View
      testID={p.testID}
      style={{ flexDirection: 'row', gap: theme.space[3], alignItems: 'flex-start' }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={p.icon} size={size} color={theme.colors.ink2} testID={p.iconTestID} />
      </View>
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <AppText variant="title">{p.text}</AppText>
        <AppText tone="ink2">{p.detail}</AppText>
      </View>
    </View>
  );
}

/** The body: `n` is the phone's own live idea count (at least 1). */
export function PrescanPanel(p: { n: number }): ReactElement {
  const theme = useTheme();
  return (
    <View testID="prescan-panel" style={{ alignSelf: 'stretch', gap: theme.space[4] }}>
      <AppText variant="heading" accessibilityRole="header">
        {COPY.prescan.heading}
      </AppText>
      <AppText tone="ink2">{COPY.prescan.lead(p.n)}</AppText>
      <Card testID="prescan-card" style={{ gap: theme.space[4] }}>
        <Point
          iconTestID="prescan-icon-partner"
          testID="prescan-partner"
          icon="users"
          text={COPY.prescan.startFromPartner}
          detail={COPY.prescan.startFromPartnerDetail}
        />
        <Point
          iconTestID="prescan-icon-copy"
          testID="prescan-copy"
          icon="lock"
          text={COPY.prescan.readOnlyCopy(p.n)}
          detail={COPY.prescan.readOnlyCopyDetail}
        />
        <Point
          iconTestID="prescan-icon-nothing-shared"
          testID="prescan-nothing-shared"
          icon="shield-check"
          text={COPY.prescan.nothingShared}
          detail={COPY.prescan.nothingSharedDetail}
        />
      </Card>
    </View>
  );
}

/** The pinned actions: "Scan the code" is the primary one, "Not now" leaves without touching the camera. */
export function PrescanActions(p: { onScan: () => void; onNotNow: () => void }): ReactElement {
  return (
    <>
      <Button label={COPY.prescan.scan} icon="scan-line" onPress={p.onScan} testID="prescan-scan" />
      <Button
        label={COPY.prescan.notNow}
        variant="quiet"
        onPress={p.onNotNow}
        testID="prescan-not-now"
      />
    </>
  );
}
