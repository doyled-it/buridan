// Where search lives. The iOS search role becomes a real system search tab from iOS 26.1 (Task 11's
// report); before that it would be an unlabelled plain tab. So the tab exists only where the system
// draws it, and everywhere else (Android and older iOS) the Ideas tab shows its own search bar.

import { Platform } from 'react-native';

/** True on iOS 26.1 and later. Takes the platform as arguments so a test needs no global change. */
export function hasSystemSearchTab(
  os: string = Platform.OS,
  version: string | number = Platform.Version,
): boolean {
  if (os !== 'ios') return false;
  const [major = 0, minor = 0] = String(version)
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  return major > 26 || (major === 26 && minor >= 1);
}
