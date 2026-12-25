// A countdown as text (design 10): `formatClock` of the time left, nothing animated, no timer of its
// own. The parent ticks and passes `nowMs`. Screen readers hear it twice at most: once at the start and
// once at 30 seconds, through `announceForAccessibility`, never per second. The ticking text is not a
// live region (a live region would read every change on Android); the two announcements are the only
// spoken output. The flags live in a ref and reset when the deadline changes (a new code, a new prompt).

import { useEffect, useRef, type ReactElement } from 'react';
import { AccessibilityInfo } from 'react-native';
import { AppText, type TextTone } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { announcement, formatClock, remainingMs, type AnnouncementState } from '../countdown';

export function Countdown(p: {
  deadlineMs: number;
  nowMs: number;
  /** Builds the visible line from the clock text, for example `COPY.invite.expiresIn`. */
  label: (mmss: string) => string;
  /** Spoken at the start. Defaults to the visible line. */
  announceStart?: string;
  /** Spoken at 30 seconds. Defaults to the visible line. */
  announceThirty?: string;
  tone?: TextTone;
  /** The timer rows of the mockups are semibold small text. */
  semibold?: boolean;
  testID?: string;
}): ReactElement {
  const left = remainingMs(p.deadlineMs, p.nowMs);
  const line = p.label(formatClock(left));
  const flags = useRef<AnnouncementState & { deadline: number }>({
    startDone: false,
    thirtyDone: false,
    deadline: p.deadlineMs,
  });

  const { deadlineMs, nowMs, announceStart, announceThirty } = p;
  useEffect(() => {
    const state = flags.current;
    if (state.deadline !== deadlineMs) {
      state.deadline = deadlineMs;
      state.startDone = false;
      state.thirtyDone = false;
    }
    const remaining = remainingMs(deadlineMs, nowMs);
    if (remaining <= 0) return;
    const which = announcement(deadlineMs, nowMs, state);
    if (which === null) return;
    // Set the flag before speaking, so a repeated effect run cannot say it twice.
    if (which === 'start') state.startDone = true;
    else state.thirtyDone = true;
    const spoken = which === 'start' ? announceStart : announceThirty;
    AccessibilityInfo.announceForAccessibility(spoken ?? line);
  }, [deadlineMs, nowMs, announceStart, announceThirty, line]);

  return (
    <AppText
      testID={p.testID ?? 'countdown'}
      tone={p.tone ?? 'ink2'}
      variant={p.semibold === true ? 'small' : 'body'}
      style={p.semibold === true ? { fontFamily: fontFamilies.bodySemi } : undefined}
      accessibilityRole="timer"
      accessibilityLiveRegion="none"
    >
      {line}
    </AppText>
  );
}
