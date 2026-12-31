// Countdown model for the pairing screens: the time left on a deadline, its m:ss text, and the two
// polite live-region announcements (one at the start, one at 30 seconds). Pure: the caller passes
// `nowMs` and holds the announcement flags, so nothing here reads a clock or a timer. The windows
// mirror core: the QR lives for `QR_TTL_MS` and the Yes/No prompt for `YESNO_TTL_MS`.

/** The Allow prompt's own 2:00 timer (the QR window is `QR_TTL_MS`, also 2:00). */
export const ALLOW_WINDOW_MS = 120000;

/** The Yes/No prompt's 2:00 timer, mirrors core's `YESNO_TTL_MS`. */
export const YESNO_WINDOW_MS = 120000;

const THIRTY_SECONDS_MS = 30000;

export type Announcement = 'start' | 'thirty' | null;

export type AnnouncementState = { startDone: boolean; thirtyDone: boolean };

/** Milliseconds left until `deadlineMs`, never negative. */
export function remainingMs(deadlineMs: number, nowMs: number): number {
  return Math.max(0, deadlineMs - nowMs);
}

/** `m:ss` for a span in milliseconds, rounded up to the next whole second. */
export function formatClock(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`;
}

/**
 * Which announcement, if any, is due now. It returns one value per call and never both:
 * `start` comes first, once; `thirty` follows on a later call, once, when 30 s or less remain.
 * A deadline already under 30 s at first render therefore gives `start` now and `thirty` on the
 * next call, after the caller has set `startDone`. A deadline that has passed gives null. The
 * function does not change `state`.
 */
export function announcement(
  deadlineMs: number,
  nowMs: number,
  state: AnnouncementState,
): Announcement {
  const left = remainingMs(deadlineMs, nowMs);
  // Nothing to announce for a deadline that has already passed.
  if (left === 0) return null;
  if (!state.startDone) return 'start';
  if (!state.thirtyDone && left <= THIRTY_SECONDS_MS) return 'thirty';
  return null;
}
