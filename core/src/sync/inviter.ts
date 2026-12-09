// Pure inviter transitions for pairing (spec 6.2 steps 1 and 3). No I/O, no
// timers, no persistence: the caller persists the returned state (the lock
// before the Allow prompt) and computes `valid` from verifyJoin.

import { equalBytes } from './bytes';

export type InviterPhase = 'idle' | 'invite' | 'locked' | 'allowed' | 'final';

export type InviterLock = { joinHash: Uint8Array; joinerFp: Uint8Array };

export type InviterState = { phase: InviterPhase; lock?: InviterLock };

export type InviterJoin = { valid: boolean; joinHash: Uint8Array; joinerFp: Uint8Array };

export type InviterJoinOutcome = 'locked' | 'alarm_abort' | 'notice_continue' | 'ignored';

export type InviterRestartOutcome = 'abort' | 'discard_space' | 'unchanged';

// The state after an abort or a discarded space: nothing is pending.
const IDLE: InviterState = { phase: 'idle' };

export function inviterOnJoin(
  state: InviterState,
  join: InviterJoin,
): { state: InviterState; outcome: InviterJoinOutcome } {
  switch (state.phase) {
    case 'idle':
    case 'final':
      return { state, outcome: 'ignored' };
    case 'invite':
      if (!join.valid) return { state, outcome: 'notice_continue' };
      return {
        state: {
          phase: 'locked',
          lock: { joinHash: join.joinHash.slice(), joinerFp: join.joinerFp.slice() },
        },
        outcome: 'locked',
      };
    case 'locked':
    case 'allowed':
      // Garbage from anyone who knows jt is a notice and the pairing continues.
      if (!join.valid) return { state, outcome: 'notice_continue' };
      // The relay re-sends a stored join_request after a reconnect. A valid
      // join identical to the locked one (the joiner's device key is inside
      // the join hash) is that redelivery, not a second party: ignore it.
      if (
        state.lock !== undefined &&
        equalBytes(state.lock.joinHash, join.joinHash) &&
        equalBytes(state.lock.joinerFp, join.joinerFp)
      ) {
        return { state, outcome: 'ignored' };
      }
      // Any other valid join means two parties know s: alarm and abort.
      return { state: { ...IDLE }, outcome: 'alarm_abort' };
  }
}

export function inviterOnRestart(state: InviterState): {
  state: InviterState;
  outcome: InviterRestartOutcome;
} {
  if (state.lock === undefined) {
    if (state.phase === 'locked') return { state: { ...IDLE }, outcome: 'abort' };
    if (state.phase === 'allowed') return { state: { ...IDLE }, outcome: 'discard_space' };
  }
  return { state, outcome: 'unchanged' };
}
