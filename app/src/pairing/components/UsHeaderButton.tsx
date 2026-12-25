// The avatars button in the Ideas header and the Tonight toolbar (pairing-screens plan, Task 24). Its
// accessible name is "Us", or "Us, needs attention" while a notice or banner is active, so the badge dot
// is never the only signal. A press opens the Us sheet; the screen that holds the button gives focus
// back to it when the sheet closes (`buttonRef`, `onOpen`).

import { useEffect, useRef, useState, type ReactElement, type Ref } from 'react';
import { Platform, Pressable, View, type HostInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { Icon } from '../../icons/Icon';
import { useTheme } from '../../theme/theme';
import { COPY } from '../copy';
import { usNeedsAttention, US_ROUTES } from '../us-model';
import { useUsSnapshot } from '../us-session';
import { PairAvatars } from './PairAvatars';

/** A second tap inside this time does not open a second sheet. */
const REOPEN_GUARD_MS = 800;
const DOT = 10;
const HEADER_AVATAR = 28;
const HEADER_OVERLAP = 8;

/**
 * Opens the Us sheet, ignoring a second press inside `REOPEN_GUARD_MS`. The Android button and the iOS
 * header item both use it, so a double tap never pushes the sheet twice.
 */
export function useOpenUs(onOpen?: () => void): () => void {
  const router = useRouter();
  const guard = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (guard.current !== null) clearTimeout(guard.current);
    },
    [],
  );

  return () => {
    if (guard.current !== null) return;
    guard.current = setTimeout(() => {
      guard.current = null;
    }, REOPEN_GUARD_MS);
    onOpen?.();
    router.push(US_ROUTES.us);
  };
}

export function UsHeaderButton(p: {
  /** The button's native node, so the screen can return accessibility focus to it. */
  buttonRef?: Ref<HostInstance>;
  /** Told when a press opens the sheet. */
  onOpen?: () => void;
}): ReactElement {
  const theme = useTheme();
  const snapshot = useUsSnapshot();
  const attention = usNeedsAttention(snapshot);
  // Android shows the pair (you, then your partner) once paired; iOS keeps its system header item, and a
  // solo phone has no partner to show.
  const partner = snapshot.partner;
  const [focused, setFocused] = useState(false);
  const press = useOpenUs(p.onOpen);

  return (
    <Pressable
      ref={p.buttonRef}
      testID="us-button"
      accessibilityRole="button"
      accessibilityLabel={attention ? COPY.extra.usNeedsAttention : COPY.extra.usTitle}
      onPress={press}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => ({
        width: theme.hit,
        height: theme.hit,
        borderRadius: theme.radius.full,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.6 : 1,
        backgroundColor: pressed ? theme.colors.surface2 : 'transparent',
        ...(focused
          ? {
              outlineWidth: 3,
              outlineOffset: 2,
              outlineColor: theme.colors.accentText,
              outlineStyle: 'solid' as const,
            }
          : { outlineWidth: 0 }),
      })}
    >
      {Platform.OS === 'android' && partner !== null ? (
        <PairAvatars
          selfName={snapshot.selfName}
          partnerName={partner.name}
          size={HEADER_AVATAR}
          overlap={HEADER_OVERLAP}
        />
      ) : (
        <Icon name="users" size={24} color={theme.colors.ink} />
      )}
      {attention ? (
        <View
          testID="us-badge"
          style={{
            position: 'absolute',
            top: theme.space[1],
            right: theme.space[1],
            width: DOT,
            height: DOT,
            borderRadius: DOT / 2,
            backgroundColor: theme.colors.cut,
            borderWidth: 2,
            borderColor: theme.colors.bg,
          }}
        />
      ) : null}
    </Pressable>
  );
}
