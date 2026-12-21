// The person pressed "Join with a code" on the onboarding name step. The name is saved first, then
// the app has to open the join screen once the main shell is up. This holds that wish across the
// route change. It lives in memory only, on purpose: a killed app returns to onboarding. It has no
// imports, no storage, no clock and no timer.

export interface JoinIntent {
  /** Records the wish. Setting it twice is still one intent. */
  set(): void;
  /** True once if the wish was set, then false until it is set again. */
  take(): boolean;
  /** Reads the wish without consuming it. */
  peek(): boolean;
}

export function createJoinIntent(): JoinIntent {
  let pending = false;
  return {
    set() {
      pending = true;
    },
    take() {
      const was = pending;
      pending = false;
      return was;
    },
    peek: () => pending,
  };
}

let current: JoinIntent = createJoinIntent();

/** The one intent of the app. It delegates, so a test can swap the instance behind it. */
export const joinIntent: JoinIntent = {
  set: () => current.set(),
  take: () => current.take(),
  peek: () => current.peek(),
};

/** Test helper: forgets any pending intent. */
export function resetJoinIntentForTests(): void {
  current = createJoinIntent();
}
