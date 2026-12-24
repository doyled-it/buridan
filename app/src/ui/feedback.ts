import { AccessibilityInfo, Platform } from 'react-native';

/**
 * Speaks a short status message to a screen reader without moving focus. On iOS this calls
 * `announceForAccessibility`. On Android the toast text carries `accessibilityLiveRegion="polite"`
 * instead, so this does nothing there; calling both would read the message twice.
 */
export function announce(message: string): void {
  if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
}

/**
 * Haptic tick seam. Haptics are deferred (no `expo-haptics`), so this does nothing. Call sites can
 * use it now and a later change fills it in without touching them.
 */
export function tick(): void {
  // Intentionally empty.
}
