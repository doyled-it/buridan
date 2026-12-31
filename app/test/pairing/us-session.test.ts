import type { SyncUiNotice } from '@buridan/core';
import { adaptUs } from '../../src/pairing/us-session';
import { createFakeSession, modelWith } from '../support/fake-session';

describe('adaptUs', () => {
  it('snapshot is stable until subscribe fires, then version increments', () => {
    const fake = createFakeSession();
    const us = adaptUs(fake);
    const seen: number[] = [];
    us.subscribe(() => seen.push(us.snapshot().version));
    const a = us.snapshot();
    expect(us.snapshot()).toBe(a);
    fake.setBanner('cannot_reach');
    const b = us.snapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expect(b.banner).toBe('cannot_reach');
    expect(us.snapshot()).toBe(b);
    expect(seen).toEqual([b.version]);
    expect(adaptUs(fake)).toBe(us);
  });

  it('bigint times convert to numbers', () => {
    const fake = createFakeSession({ mode: 'readonly' });
    fake.setUnreachableSince(1_700_000_123_000n);
    fake.setEnded({ model: modelWith(() => []), endedAtMs: 1_700_000_456_000n, by: 'partner' });
    const snap = adaptUs(fake).snapshot();
    expect(snap.unreachableSinceMs).toBe(1_700_000_123_000);
    expect(typeof snap.unreachableSinceMs).toBe('number');
    expect(snap.ended?.endedAtMs).toBe(1_700_000_456_000);
    expect(snap.ended?.by).toBe('partner');
    expect(typeof snap.nowMs).toBe('number');
    fake.setUnreachableSince(null);
    expect(adaptUs(fake).snapshot().unreachableSinceMs).toBeNull();
  });

  it('earlierIdeaCount counts live ideas only, not deleted ones', () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    const now = 1_700_000_000_000;
    const old = modelWith((w) => [w.ideaCreate(now, 'eat', { name: 'Pizza' })]);
    // The id of an idea is the op key of its create op, so find it and delete it in a second model.
    const ids = [...old.ideas.keys()];
    const withDeleted = modelWith((w) => [
      w.ideaCreate(now, 'eat', { name: 'Pizza' }),
      w.ideaCreate(now, 'eat', { name: 'Tacos' }),
      w.ideaCreate(now, 'do', { name: 'Walk' }),
      w.ideaDelete(now + 1, ids[0] as string),
    ]);
    fake.setSoloCopy(withDeleted);
    const snap = adaptUs(fake).snapshot();
    expect(snap.earlierIdeaCount).toBe(2);
    fake.setSoloCopy(null);
    expect(adaptUs(fake).snapshot().earlierIdeaCount).toBe(0);
  });

  it('ended is null unless mode is readonly', () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setEnded({ model: modelWith(() => []), endedAtMs: 5n, by: 'self' });
    const us = adaptUs(fake);
    expect(us.snapshot().ended).toBeNull();
    fake.setMode('readonly');
    expect(us.snapshot().ended).toEqual({ model: expect.anything(), endedAtMs: 5, by: 'self' });
    fake.setMode('lost');
    expect(us.snapshot().ended).toBeNull();
    fake.setMode('readonly');
    fake.setEnded(null);
    expect(us.snapshot().ended).toBeNull();
  });

  it('earlierModel returns null for a non-joiner', () => {
    const fake = createFakeSession({ mode: 'solo' });
    const us = adaptUs(fake);
    expect(us.earlierModel()).toBeNull();
    const model = modelWith((w) => [w.ideaCreate(1_700_000_000_000, 'eat', { name: 'Soup' })]);
    fake.setSoloCopy(model);
    expect(us.earlierModel()).toBe(model);
    fake.setSoloCopy(null);
    expect(us.earlierModel()).toBeNull();
  });

  it('leave and deleteThisCopy pass through once', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    const us = adaptUs(fake);
    fake.leaveResult({ ok: false, reason: 'network' });
    expect(await us.leave()).toEqual({ ok: false, reason: 'network' });
    fake.leaveResult({ ok: true });
    expect(await us.leave()).toEqual({ ok: true });
    await us.deleteThisCopy();
    await us.startNewSpace();
    expect(fake.calls).toEqual(['leave', 'leave', 'deleteThisCopy', 'startNewSpace']);
  });

  it('a notice array mutated by the caller does not change the snapshot', () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    const input: SyncUiNotice[] = [{ code: 'clock_skew', serverTimeMs: 9n }];
    fake.setNotices(input);
    const us = adaptUs(fake);
    const snap = us.snapshot();
    expect(snap.notices).toEqual([{ code: 'clock_skew', serverTimeMs: 9n }]);
    input.push({ code: 'internal_error' });
    expect(us.snapshot()).toBe(snap);
    expect(snap.notices).toHaveLength(1);
    expect(() => (snap.notices as SyncUiNotice[]).push({ code: 'internal_error' })).toThrow();
    expect(Object.isFrozen(snap.notices[0])).toBe(true);
    // The adapter builds one array per version, not one per read.
    expect(us.snapshot().notices).toBe(snap.notices);
  });

  describe('startNewList', () => {
    const ended = () => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setMode('readonly');
      fake.setEnded({
        model: modelWith((w) => [w.ideaCreate(1_700_000_000_000, 'eat', { name: 'Ramen' })]),
        endedAtMs: 1n,
        by: 'self',
      });
      return fake;
    };

    it('archives the ended copy and goes solo with the ideas', async () => {
      const fake = ended();
      const us = adaptUs(fake);
      expect(await us.startNewList()).toEqual({ ok: true });
      const snap = us.snapshot();
      expect(snap.mode).toBe('solo');
      expect(snap.ended).toBeNull();
      expect(fake.model().ideas.size).toBe(1);
    });

    it('says not_available when the session holds no ended copy, failed for anything else', async () => {
      const solo = createFakeSession();
      expect(await adaptUs(solo).startNewList()).toEqual({ ok: false, reason: 'not_available' });
      const fake = ended();
      fake.startNewListResult({ ok: false, reason: 'failed' });
      expect(await adaptUs(fake).startNewList()).toEqual({ ok: false, reason: 'failed' });
      expect(fake.mode).toBe('readonly');
    });
  });
});

describe('adaptUs recovery seams (Task 31)', () => {
  it('the snapshot carries the failed tries and whether the old list is recorded', () => {
    const fake = createFakeSession({ boot: 'keys_unreadable', mode: 'lost' });
    const us = adaptUs(fake);
    expect(us.snapshot().keysRetryFailures).toBe(0);
    expect(us.snapshot().oldListRecorded).toBe(false);
    fake.setKeysRetryFailures(2);
    fake.setOldListRecorded(true);
    expect(us.snapshot().keysRetryFailures).toBe(2);
    expect(us.snapshot().oldListRecorded).toBe(true);
  });

  it('retryKeys counts a failure and never rejects', async () => {
    const fake = createFakeSession({ boot: 'keys_unreadable', mode: 'lost' });
    const us = adaptUs(fake);
    await us.retryKeys();
    expect(us.snapshot().keysRetryFailures).toBe(1);
    fake.retryKeys = () => Promise.reject(new Error('boom'));
    await expect(us.retryKeys()).resolves.toBeUndefined();
  });

  it('startFreshList wipes through startNewList, not the archive, and reports a failure as a result', async () => {
    const fake = createFakeSession({ boot: 'lost_keys', mode: 'lost' });
    const us = adaptUs(fake);
    fake.failWipeStart(true);
    expect(await us.startFreshList()).toEqual({ ok: false });
    expect(fake.boot).toBe('lost_keys');
    fake.failWipeStart(false);
    expect(await us.startFreshList()).toEqual({ ok: true });
    expect(fake.boot).toBe('first_launch');
    expect(fake.calls).toEqual(['wipeStartNewList', 'wipeStartNewList']);
  });

  it('leaveOldThenStartNew passes the result through and a rejection is a failure', async () => {
    const fake = createFakeSession({
      boot: 'keys_present_db_empty',
      mode: 'solo',
      oldListRecorded: true,
    });
    const us = adaptUs(fake);
    fake.leaveOldResult({ ok: false });
    expect(await us.leaveOldThenStartNew()).toEqual({ ok: false });
    expect(fake.boot).toBe('keys_present_db_empty');
    fake.leaveOldThenStartNew = () => Promise.reject(new Error('boom'));
    expect(await us.leaveOldThenStartNew()).toEqual({ ok: false });
  });
});
