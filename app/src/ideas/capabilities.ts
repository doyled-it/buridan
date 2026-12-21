// What a session may do, in one place (ideas-screens design 6.8). Every screen asks this instead of
// reading `editable`, `mode` or `boot` on its own, so a read-only copy, a lost session and a boot
// that is not normal all lose the same controls and show the same notice.
//
// Pure: a snapshot's three fields in, five booleans and a notice out. The hook reads the live
// snapshot, so a session that turns read-only while a screen is open disables its writes at once.

import { useSnapshot } from './session';
import type { Snapshot } from './session';

export interface Capabilities {
  /** The add controls (plus button, FAB, empty-state buttons, the starter link) and Keep. */
  canAdd: boolean;
  /** The reaction button and its popover. */
  canReact: boolean;
  /** Opening an idea to change it, and Save. */
  canEdit: boolean;
  /** Swipe delete, Delete idea and Change kind. */
  canDelete: boolean;
  /** Rename, remove and New label. Choosing a label to filter by writes nothing and stays. */
  canLabel: boolean;
  notice: 'none' | 'read_only';
}

const ALL: Capabilities = {
  canAdd: true,
  canReact: true,
  canEdit: true,
  canDelete: true,
  canLabel: true,
  notice: 'none',
};

const NOTHING: Capabilities = {
  canAdd: false,
  canReact: false,
  canEdit: false,
  canDelete: false,
  canLabel: false,
  notice: 'read_only',
};

/**
 * Everything is allowed only when the session is editable (solo or paired with a normal boot).
 * Otherwise nothing is, and the notice says why. A boot that is not normal gives nothing even if a
 * stale `editable` said otherwise.
 */
export function capabilities(s: Pick<Snapshot, 'editable' | 'mode' | 'boot'>): Capabilities {
  return s.editable && s.boot === 'normal' && (s.mode === 'solo' || s.mode === 'paired')
    ? ALL
    : NOTHING;
}

/** The capabilities of the live snapshot. */
export function useCapabilities(): Capabilities {
  return capabilities(useSnapshot());
}
