// The behaviour the Allow and Yes/No prompts share (design 6.2 and 10): one answer per prompt, the
// screen's own 2:00 timer, and Android back as the prompt's refusal.
//
//  - `act` runs the first answer and ignores the rest. The guard is a ref, because a disabled button
//    only takes effect on the next frame and a double tap lands inside it.
//  - The timer has no clock of its own: the parent passes `nowMs`, and the deadline fires once when
//    `nowMs` reaches it, if nothing answered first. The component leaving the screen ends it.
//  - Back always answers the prompt (and is swallowed); it is never silently ignored.

import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';

export type PromptPending<A extends string> = A | 'timeout' | null;

export function usePrompt<A extends string>(p: {
  deadlineMs: number;
  nowMs: number;
  /** The refusal back maps to: runs through `act`, so it counts as the one answer. */
  onBack: () => void;
  onTimeout: () => void;
}): { pending: PromptPending<A>; act: (answer: A, run: () => void) => void } {
  const [pending, setPending] = useState<PromptPending<A>>(null);
  const acted = useRef(false);

  const act = useCallback((answer: A, run: () => void): void => {
    if (acted.current) return;
    acted.current = true;
    setPending(answer);
    run();
  }, []);

  const latest = useRef({ onBack: p.onBack, onTimeout: p.onTimeout });
  useEffect(() => {
    latest.current = { onBack: p.onBack, onTimeout: p.onTimeout };
  });

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      latest.current.onBack();
      return true;
    });
    return () => sub.remove();
  }, []);

  const { deadlineMs, nowMs } = p;
  useEffect(() => {
    if (nowMs < deadlineMs || acted.current) return;
    acted.current = true;
    setPending('timeout');
    latest.current.onTimeout();
  }, [nowMs, deadlineMs]);

  return { pending, act };
}
