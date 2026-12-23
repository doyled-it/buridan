// How far an iOS sheet's content must be lifted so its pinned footer clears the software keyboard.
//
// React Native's KeyboardAvoidingView compares its parent-relative layout y with the keyboard's screen y.
// Inside a form sheet the two differ by the sheet's top offset, so it under-pads and Save stays under the
// keys. A sheet's bottom edge is the window's bottom edge once the keyboard opens (the sheet grows to its
// full detent), so the padding is simply the part of the window the keyboard covers.

import { useEffect, useState } from 'react';
import { Dimensions, Keyboard, Platform, type KeyboardEvent } from 'react-native';

/** The window height the keyboard covers, from its end frame. Pure, for the test. */
export function keyboardCover(windowHeight: number, keyboardScreenY: number): number {
  return Math.max(0, Math.round(windowHeight - keyboardScreenY));
}

/** The covered height while the iOS keyboard is up, or null while it is hidden (and always on Android). */
export function useKeyboardCover(): number | null {
  const [cover, setCover] = useState<number | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const change = (e: KeyboardEvent): void => {
      const next = keyboardCover(Dimensions.get('window').height, e.endCoordinates.screenY);
      setCover(next > 0 ? next : null);
    };
    const subs = [
      Keyboard.addListener('keyboardWillChangeFrame', change),
      Keyboard.addListener('keyboardWillShow', change),
      Keyboard.addListener('keyboardWillHide', () => setCover(null)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);
  return cover;
}
