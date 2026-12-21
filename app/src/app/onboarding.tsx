// First launch (ideas-screens design 6.2): the Buri mark, one promise, one name field and two
// actions. Starting or joining saves the name through the session; this screen never navigates. The layout
// guard flips on the boot state the session publishes, which is what leaves this route.

import { useRef, useState, type ReactElement } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COPY } from '../ideas/copy';
import { validateDisplayName } from '../ideas/name';
import { useIdeasSession } from '../ideas/session';
import { joinIntent } from '../pairing/join-intent';
import { AppText } from '../theme/AppText';
import { useLargeText, useTheme } from '../theme/theme';
import { Button } from '../ui/Button';
import { Buri } from '../ui/Buri';
import { announce } from '../ui/feedback';
import { TextField } from '../ui/TextField';

type Failure = 'invalid_name' | 'failed' | null;

function reasonText(reason: 'empty' | 'too_long' | 'bad_chars'): string {
  if (reason === 'empty') return COPY.form.nameError;
  return reason === 'too_long' ? COPY.extra.nameTooLong : COPY.extra.badCharacters;
}

export default function Onboarding(): ReactElement {
  const theme = useTheme();
  const session = useIdeasSession();
  const large = useLargeText();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [tappedEarly, setTappedEarly] = useState(false);
  const [failure, setFailure] = useState<Failure>(null);
  // A ref as well as state: two taps before the first render of `busy` must still call once.
  const inFlight = useRef(false);

  const result = validateDisplayName(name);
  let error: string | undefined;
  if (failure === 'invalid_name') error = COPY.extra.nameTooLong;
  else if (failure === 'failed') error = COPY.extra.startFailed;
  else if (!result.ok && (result.reason !== 'empty' || tappedEarly))
    error = reasonText(result.reason);

  const onChange = (text: string): void => {
    setName(text);
    setFailure(null);
  };

  // Start and Join save the name the same way. Joining also records the wish to open the join route
  // before the save, so the main shell finds it whenever the guard flips; a failed save drops it.
  const save = (joining: boolean): void => {
    if (inFlight.current || !result.ok) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    if (joining) joinIntent.set();
    session.createIdentity(result.name).then(
      () => {
        // Stay busy: the layout guard replaces this screen once the boot state changes.
      },
      (e: unknown) => {
        if (joining) joinIntent.take();
        inFlight.current = false;
        setBusy(false);
        setFailure(e instanceof Error && e.message === 'invalid_name' ? 'invalid_name' : 'failed');
      },
    );
  };
  const onStart = (): void => save(false);
  const onJoin = (): void => save(true);
  // A tap on a disabled button: the field announces an error when it first appears; a repeat tap
  // says it again.
  const onDisabledPress = (): void => {
    if (tappedEarly && !result.ok) announce(reasonText(result.reason));
    setTappedEarly(true);
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          testID="onboarding-scroll"
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: theme.space[5],
            paddingTop: theme.space[3],
            gap: theme.space[4],
          }}
        >
          {large ? null : (
            <View testID="onboarding-buri" style={{ alignItems: 'center' }}>
              <Buri pose="empty" size={220} />
            </View>
          )}
          <AppText variant="heading" accessibilityRole="header">
            {COPY.firstLaunch.title}
          </AppText>
          {large ? null : (
            <AppText tone="ink2" testID="onboarding-intro">
              {COPY.firstLaunch.intro}
            </AppText>
          )}
          <TextField
            testID="onboarding-name"
            label={COPY.firstLaunch.nameLabel}
            hint={COPY.firstLaunch.nameHelp}
            value={name}
            onChangeText={onChange}
            error={error}
            maxCodePoints={40}
          />
        </ScrollView>
        <View
          style={{
            padding: theme.space[5],
            paddingTop: theme.space[3],
            gap: theme.space[2],
          }}
        >
          <Button
            testID="onboarding-start"
            label={COPY.firstLaunch.startList}
            onPress={onStart}
            disabled={!result.ok}
            loading={busy}
            onDisabledPress={onDisabledPress}
          />
          <Button
            testID="onboarding-join"
            label={COPY.firstLaunch.alreadyStarted}
            variant="quiet"
            onPress={onJoin}
            disabled={!result.ok}
            loading={busy}
            onDisabledPress={onDisabledPress}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
