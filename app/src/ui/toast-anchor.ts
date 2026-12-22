// Where the toast may sit on Android. The native tab bar is not part of the screen content: the tab
// screens end at its top edge, while the toast host is a full-window overlay above everything. A tab
// screen reports the window y of its own bottom edge here, and the host lifts the toast that far off
// the bottom, so it clears the tab bar and the system navigation bar together. With no tab screen
// mounted (onboarding, the add form) there is no anchor and the host uses the bottom safe-area inset.

import { useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';

export type ViewRef = ComponentRef<typeof View>;

let bottom: number | null = null;
const listeners = new Set<() => void>();

export const toastAnchor = {
  get: (): number | null => bottom,
  set(next: number | null): void {
    if (next === bottom) return;
    bottom = next;
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/** Spread the result onto a tab screen's root `View`: `<View ref={a.ref} onLayout={a.onLayout} />`. */
export function useToastAnchor(): { ref: RefObject<ViewRef | null>; onLayout: () => void } {
  const ref = useRef<ViewRef | null>(null);
  const measure = (): void => {
    if (Platform.OS !== 'android') return;
    ref.current?.measureInWindow((_x, y, _w, h) => toastAnchor.set(y + h));
  };
  useEffect(() => () => toastAnchor.set(null), []);
  return { ref, onLayout: measure };
}
