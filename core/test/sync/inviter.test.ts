import { describe, expect, it } from 'vitest';
import { inviterOnJoin, inviterOnRestart } from '../../src/sync/inviter';
import type { InviterState } from '../../src/sync/inviter';

const hash = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const join = (valid: boolean, n: number) => ({
  valid,
  joinHash: hash(n),
  joinerFp: hash(n + 100),
});
const lockOf = (n: number) => ({ joinHash: hash(n), joinerFp: hash(n + 100) });

describe('inviterOnJoin', () => {
  it('the first valid join in invite locks and records the join', () => {
    const state: InviterState = { phase: 'invite' };
    const r = inviterOnJoin(state, join(true, 1));
    expect(r.outcome).toBe('locked');
    expect(r.state.phase).toBe('locked');
    expect(r.state.lock).toEqual(lockOf(1));
  });

  it('an invalid join in invite is a notice and the pairing continues', () => {
    const state: InviterState = { phase: 'invite' };
    const r = inviterOnJoin(state, join(false, 1));
    expect(r.outcome).toBe('notice_continue');
    expect(r.state).toEqual({ phase: 'invite' });
  });

  it('second valid join after the lock raises the alarm and aborts', () => {
    const locked = inviterOnJoin({ phase: 'invite' }, join(true, 1)).state;
    const r = inviterOnJoin(locked, join(true, 2));
    expect(r.outcome).toBe('alarm_abort');
    expect(r.state).toEqual({ phase: 'idle' });
    const allowed: InviterState = { phase: 'allowed', lock: lockOf(1) };
    const r2 = inviterOnJoin(allowed, join(true, 2));
    expect(r2.outcome).toBe('alarm_abort');
    expect(r2.state).toEqual({ phase: 'idle' });
  });

  it('identical redelivery of the locked join is ignored and leaves the lock', () => {
    for (const phase of ['locked', 'allowed'] as const) {
      const state: InviterState = { phase, lock: lockOf(1) };
      const r = inviterOnJoin(state, join(true, 1));
      expect(r.outcome).toBe('ignored');
      expect(r.state).toEqual({ phase, lock: lockOf(1) });
    }
  });

  it('valid join with the same joinHash but a different joinerFp alarms', () => {
    for (const phase of ['locked', 'allowed'] as const) {
      const state: InviterState = { phase, lock: lockOf(1) };
      const r = inviterOnJoin(state, { valid: true, joinHash: hash(1), joinerFp: hash(9) });
      expect(r.outcome).toBe('alarm_abort');
      expect(r.state).toEqual({ phase: 'idle' });
    }
  });

  it('valid join with a different joinHash and the same joinerFp alarms', () => {
    for (const phase of ['locked', 'allowed'] as const) {
      const state: InviterState = { phase, lock: lockOf(1) };
      const r = inviterOnJoin(state, { valid: true, joinHash: hash(9), joinerFp: hash(101) });
      expect(r.outcome).toBe('alarm_abort');
      expect(r.state).toEqual({ phase: 'idle' });
    }
  });

  it('second invalid join is a notice and the pairing continues', () => {
    for (const phase of ['locked', 'allowed'] as const) {
      const state: InviterState = { phase, lock: lockOf(1) };
      const r = inviterOnJoin(state, join(false, 2));
      expect(r.outcome).toBe('notice_continue');
      expect(r.state).toEqual(state);
    }
  });

  it('join in final is ignored', () => {
    const state: InviterState = { phase: 'final' };
    for (const valid of [true, false]) {
      const r = inviterOnJoin(state, join(valid, 1));
      expect(r.outcome).toBe('ignored');
      expect(r.state).toEqual(state);
    }
  });

  it('join in idle is ignored', () => {
    const state: InviterState = { phase: 'idle' };
    for (const valid of [true, false]) {
      const r = inviterOnJoin(state, join(valid, 1));
      expect(r.outcome).toBe('ignored');
      expect(r.state).toEqual(state);
    }
  });

  it('never mutates the state or the join, and does not alias the join bytes', () => {
    const state: InviterState = { phase: 'invite' };
    const j = join(true, 7);
    const r = inviterOnJoin(state, j);
    expect(state).toEqual({ phase: 'invite' });
    j.joinHash.fill(0);
    j.joinerFp.fill(0);
    expect(r.state.lock).toEqual(lockOf(7));
    const locked: InviterState = { phase: 'locked', lock: lockOf(1) };
    const frozen = structuredClone(locked);
    inviterOnJoin(locked, join(true, 2));
    inviterOnJoin(locked, join(false, 2));
    expect(locked).toEqual(frozen);
  });
});

describe('inviterOnRestart', () => {
  it('restart in locked without a persisted lock aborts', () => {
    const r = inviterOnRestart({ phase: 'locked' });
    expect(r.outcome).toBe('abort');
    expect(r.state).toEqual({ phase: 'idle' });
  });

  it('restart in allowed without a lock discards the space', () => {
    const r = inviterOnRestart({ phase: 'allowed' });
    expect(r.outcome).toBe('discard_space');
    expect(r.state).toEqual({ phase: 'idle' });
  });

  it('restart with the persisted lock leaves the state unchanged', () => {
    for (const phase of ['locked', 'allowed'] as const) {
      const state: InviterState = { phase, lock: lockOf(3) };
      const r = inviterOnRestart(state);
      expect(r.outcome).toBe('unchanged');
      expect(r.state).toEqual(state);
    }
  });

  it('restart in idle, invite or final is unchanged', () => {
    for (const phase of ['idle', 'invite', 'final'] as const) {
      const state: InviterState = { phase };
      const r = inviterOnRestart(state);
      expect(r.outcome).toBe('unchanged');
      expect(r.state).toEqual(state);
    }
  });
});
