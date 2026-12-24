// The camera permission for the scan screen, mapped to the flow model's `Permission`. The hook never
// asks the OS by itself: `request()` runs only when the scan screen calls it (after the first-time
// sentence and Continue), so nothing prompts at launch or in onboarding. The microphone is not part of
// this: only the camera hook is used (design 9; the plugin config leaves the microphone off).

import { useCameraPermissions } from 'expo-camera';
import { useCallback, useEffect } from 'react';
import { AppState, Linking } from 'react-native';
import type { Permission } from './flow-model';

export type PairingPermission = {
  state: Permission;
  /** False until the OS has said what the permission is. */
  loaded: boolean;
  /** Asks the OS once. Does nothing when the OS cannot ask again, or the camera is already allowed. */
  request(): Promise<void>;
  /** Opens this app's page in the system settings. */
  openSettings(): void;
};

/** The OS answer as the flow model's four states. `null` (not read yet) is `undetermined`. */
export function mapPermission(
  p: { status: string; granted: boolean; canAskAgain: boolean } | null,
): Permission {
  if (p === null) return 'undetermined';
  if (p.granted || p.status === 'granted') return 'granted';
  if (p.status === 'denied') return p.canAskAgain ? 'denied' : 'denied_blocked';
  return 'undetermined';
}

export function usePairingPermission(): PairingPermission {
  const [permission, requestPermission, getPermission] = useCameraPermissions({
    get: true,
    request: false,
  });
  const state = mapPermission(permission);

  // The person can grant the camera in Settings and come back: read it again on every return to the
  // foreground, so the panel does not keep saying the camera is off.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') getPermission().catch(() => undefined);
    });
    return () => sub.remove();
  }, [getPermission]);

  const request = useCallback(async (): Promise<void> => {
    if (state === 'denied_blocked' || state === 'granted') return;
    await requestPermission();
  }, [state, requestPermission]);

  const openSettings = useCallback((): void => {
    // A phone that cannot open Settings leaves the panel as it was; there is nothing to tell the person.
    Linking.openSettings().catch(() => undefined);
  }, []);

  return { state, loaded: permission !== null, request, openSettings };
}
