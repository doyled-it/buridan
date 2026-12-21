// The seam for the inviter's prompt screens (pairing-screens plan, Task 19 fills it): Allow, Yes/No,
// the calm wait after Yes and the paired screen. The invite route renders this for those views and
// nothing else; the component reports the person's answer upward through `onAnswered`, and the route
// (`use-invite.ts`) sets the ran-out flag before it calls `deny()` or `no()` on the session.
//
// Task 18 ships this as a stub that draws nothing. A user flow can reach these views (a scan on the
// other phone), so the route still draws its own header and Cancel around them; Task 19 replaces the
// body of `InvitePrompts` and must land in the same stack before the branch merges.

import type { ReactElement } from 'react';
import type { PairingView } from '../../runtime/pairing-session';

/** How a prompt ended without Allow or Yes: Don't allow, No, or the screen's own 2:00 timer. */
export type InviteAnswer = 'deny' | 'no' | 'timeout';

/** The views this seam draws. None of them carries the QR bytes. */
export type InvitePromptView = Extract<
  PairingView,
  { kind: 'allow' | 'confirm' | 'confirming' | 'paired' }
>;

export type InvitePromptsProps = {
  view: InvitePromptView;
  /** When the Allow or Yes/No prompt first showed, null for the other views. */
  shownAtMs: number | null;
  /** The route's one clock tick, so the prompt's countdown and the route agree. */
  nowMs: number;
  /** Don't allow, No, or the timer end. The route answers the session and notes the ran-out notice. */
  onAnswered: (answer: InviteAnswer) => void;
};

export function InvitePrompts(props: InvitePromptsProps): ReactElement | null {
  void props;
  return null;
}
