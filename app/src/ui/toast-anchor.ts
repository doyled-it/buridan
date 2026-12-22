// Where the toast may sit on Android. The native tab bar is not part of the screen content: the tab
// screens end at its top edge, while the toast host is a full-window overlay above everything. A tab
// screen reports the window y of its own bottom edge here, and the host lifts the toast that far off
// the bottom, so it clears the tab bar and the system navigation bar together. With no tab screen
// mounted (onboarding, the add form) there is no anchor and the host uses the bottom safe-area inset.

import { useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';

export type ViewRef = ComponentRef<typeof View>;

// Each mounted tab screen reports under its own key, so one unmounting does not clear another's value.
// The most recent report wins.
const reports = new Map<symbol, number>();
let bottom: number | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  const last = [...reports.values()].pop() ?? null;
  if (last === bottom) return;
  bottom = last;
  listeners.forEach((l) => l());
}

export const toastAnchor = {
  get: (): number | null => bottom,
  report(owner: symbol, next: number | null): void {
    reports.delete(owner);
    if (next !== null) reports.set(owner, next);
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
  const measure = (): void => {
    if (Platform.OS !== 'android') return;
    // An unattached view answers with zeros; ignore that.
    ref.current?.measureInWindow((_x, y, _w, h) => {
      if (h > 0) toastAnchor.report(owner, y + h);
    });
  };
  useEffect(() => () => toastAnchor.report(owner, null), [owner]);
  return { ref, onLayout: measure };
}
