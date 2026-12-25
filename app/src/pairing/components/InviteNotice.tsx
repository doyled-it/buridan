// A short status banner on the invite screen: words plus an icon, read out politely when it appears
// and never taking focus (Q5, Q8). It carries an optional action ("Try again") and an optional OK
// button that dismisses it. Android reads the live region; iOS is told by hand (see `announce`).

import { useEffect, type ReactElement } from 'react';
import { View } from 'react-native';
import { Icon, type IconName } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { announce } from '../../ui/feedback';

export function InviteNotice(p: {
  testID: string;
  text: string;
  icon?: IconName;
  action?: { label: string; onPress: () => void };
  dismiss?: { label: string; onPress: () => void };
}): ReactElement {
  const theme = useTheme();
  useEffect(() => {
    announce(p.text);
  }, [p.text]);
  return (
    <View
      testID={p.testID}
      accessibilityLiveRegion="polite"
      style={{
        alignSelf: 'stretch',
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.field,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[2] }}>
        <View style={{ paddingTop: 2 }}>
          <Icon name={p.icon ?? 'triangle-alert'} size={18} color={theme.colors.ink2} />
        </View>
        <View style={{ flex: 1 }}>
          <AppText variant="small">{p.text}</AppText>
        </View>
      </View>
      {p.action !== undefined || p.dismiss !== undefined ? (
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space[2] }}>
          {p.action !== undefined ? (
            <Button label={p.action.label} variant="quiet" onPress={p.action.onPress} />
          ) : null}
          {p.dismiss !== undefined ? (
            <Button label={p.dismiss.label} variant="quiet" onPress={p.dismiss.onPress} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
