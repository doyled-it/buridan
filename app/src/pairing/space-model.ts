// The status of a paired copy for the banner and the read-only screens (pairing-screens plan,
// Task 11). Pure: a `UsSnapshot` in, kinds and numbers out. This file holds no prose (the words are
// in `copy.ts`) and reads no clock (the snapshot carries `nowMs`, and `formatDate` takes the instant
// from its argument).
//
// The tombstone rule (owner, 2026-12-13; sync protocol 5.2 and 5.3): a copy turns read-only only
// when the snapshot says `readonly` AND carries an ended record, which the session writes only after
// a tombstone whose `leave_sig` verified or the person's own Leave. An unverifiable tombstone is the
// banner `relay_unproven_end` (or `_clock`) and the copy stays editable. `cannot_reach` stays
// editable too. So `editable` is false in exactly two cases: `readonly` (with or without a record,
// a record-less one is shown as `lost` so it is never mistaken for a live copy) and `lost`.
//
// `offerStartNew` is true exactly when the banner is `cannot_reach`. The runtime decides that (it
// offers a new space on any `cannot_reach`, `bannerNow()` and the `startNewSpace()` guard in
// `app-session.ts`); this model never recomputes the timing.

import type { UsSnapshot } from './us-session';

export type SpaceBanner =
  | 'none'
  | 'cannot_reach'
  | 'not_reaching_partner'
  | 'relay_unproven_end'
  | 'relay_unproven_end_clock'
  | 'ended_self'
  | 'ended_partner'
  | 'lost';

export interface SpaceStatus {
  /** False only for a read-only copy (ended or lost). Never derived from a banner. */
  editable: boolean;
  banner: SpaceBanner;
  /** For `cannot_reach`: when the streak began, or null when the session has no record of it. */
  sinceMs: number | null;
  /** For `ended_self` and `ended_partner`: the signed end time. */
  endedAtMs: number | null;
  /** True exactly when the banner is `cannot_reach`. */
  offerStartNew: boolean;
  /** A "Try again" is meaningful: the relay cannot be reached and the client keeps retrying. */
  retry: boolean;
}

export type ReadOnlyCopyKind = 'left' | 'ended_by_partner';

export function readOnlyCopyKind(s: UsSnapshot): ReadOnlyCopyKind | null {
  if (s.mode !== 'readonly' || s.ended === null) return null;
  return s.ended.by === 'self' ? 'left' : 'ended_by_partner';
}

const LOST: SpaceStatus = {
  editable: false,
  banner: 'lost',
  sinceMs: null,
  endedAtMs: null,
  offerStartNew: false,
  retry: false,
};

export function spaceStatus(s: UsSnapshot): SpaceStatus {
  switch (s.mode) {
    case 'lost':
      return { ...LOST };
    case 'readonly': {
      // A read-only copy without an ended record is not a known ending: show it as lost, and
      // never as editable.
      if (s.ended === null) return { ...LOST };
      return {
        editable: false,
        banner: s.ended.by === 'self' ? 'ended_self' : 'ended_partner',
        sinceMs: null,
        endedAtMs: s.ended.endedAtMs,
        offerStartNew: false,
        retry: false,
      };
    }
    case 'solo':
      // The runtime reports no banner for a solo copy; a stale one is ignored.
      return quiet('none', s);
    case 'paired':
      return quiet(s.banner, s);
  }
}

/** A live copy: always editable, with the banner the runtime chose. */
function quiet(banner: UsSnapshot['banner'], s: UsSnapshot): SpaceStatus {
  const unreachable = banner === 'cannot_reach';
  return {
    editable: true,
    banner,
    sinceMs: unreachable ? s.unreachableSinceMs : null,
    endedAtMs: null,
    offerStartNew: unreachable,
    retry: unreachable,
  };
}

/**
 * A short date such as "Dec 3" for the instant `ms` (the snapshot's clock, or a stored time). The
 * locale defaults to 'en-US' so the text does not drift with the phone's settings. The timezone is
 * the device's local one unless a caller passes `timeZone` (tests pass 'UTC'), so a person sees
 * their own calendar day.
 */
export function formatDate(ms: number, locale: string = 'en-US', timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone }).format(ms);
}
