// Where the toast may sit on Android. The native tab bar is not part of the screen content: the tab
// screens end at its top edge, while the toast host is a full-window overlay above everything. A tab
// screen reports the window y of its own bottom edge here, and the host lifts the toast that far off
// the bottom, so it clears the tab bar and the system navigation bar together. With no tab screen
// mounted (onboarding, the add form) there is no anchor and the host uses the bottom safe-area inset.
//
// iOS: the tab bar floats over the screen on iOS 26, so the screen may run under it and its measured
// bottom edge says nothing. The screen also reports the bottom safe-area inset it sees (the tab bar is
// part of it), and the host clears the larger of the measured gap and that inset.

import { useContext, useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

export type ViewRef = ComponentRef<typeof View>;

// Each mounted tab screen reports under its own key, so one unmounting does not clear another's value.
// The most recent report wins.
const reports = new Map<symbol, { bottom: number; inset: number }>();
let bottom: number | null = null;
let inset = 0;
const listeners = new Set<() => void>();

function publish(): void {
  const last = [...reports.values()].pop();
  const nextBottom = last?.bottom ?? null;
  const nextInset = last?.inset ?? 0;
  if (nextBottom === bottom && nextInset === inset) return;
  bottom = nextBottom;
  inset = nextInset;
  listeners.forEach((l) => l());
}

export const toastAnchor = {
  get: (): number | null => bottom,
  /** The bottom safe-area inset the reporting tab screen sees (iOS only; 0 otherwise). */
  getInset: (): number => inset,
  report(owner: symbol, next: number | null, tabInset = 0): void {
    reports.delete(owner);
    if (next !== null) reports.set(owner, { bottom: next, inset: tabInset });
    publish();
  },
  clear(): void {
    reports.clear();
    publish();
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/** Spread the result onto a tab screen's root `View`: `<View ref={a.ref} onLayout={a.onLayout} />`. */
export function useToastAnchor(): { ref: RefObject<ViewRef | null>; onLayout: () => void } {
  const ref = useRef<ViewRef | null>(null);
  const owner = useRef(Symbol('toast-anchor')).current;
  const seen = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const tabInset = Platform.OS === 'ios' ? seen : 0;
  const lastBottom = useRef<number | null>(null);
  const measure = (): void => {
    // An unattached view answers with zeros; ignore that.
    ref.current?.measureInWindow((_x, y, _w, h) => {
      if (h <= 0) return;
      lastBottom.current = y + h;
      toastAnchor.report(owner, y + h, tabInset);
    });
  };
  // The inset can change after the layout (rotation, the bar showing), so republish with it.
  useEffect(() => {
    if (lastBottom.current !== null) toastAnchor.report(owner, lastBottom.current, tabInset);
  }, [owner, tabInset]);
  useEffect(() => () => toastAnchor.report(owner, null), [owner]);
  return { ref, onLayout: measure };
}
