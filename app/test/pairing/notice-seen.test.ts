// First-seen tracking for the notices (pairing-screens plan, Task 25): a notice carries no age, so the
// Us adapter keeps when each one first appeared, which is what ages a `gap` (design 7.1, one hour).

import type { SyncUiNotice } from '@buridan/core';
import { createFirstSeen } from '../../src/pairing/notice-seen';
import { usModel } from '../../src/pairing/us-model';
import { adaptUs } from '../../src/pairing/us-session';
import { createFakeSession, PARTNER_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { GAP_VISIBLE_AFTER_MS, noticeKey, visibleNotices } from '../../src/pairing/notice-map';

const PARTNER = 'b2'.repeat(16);
const gap: SyncUiNotice = { code: 'gap', device: PARTNER };
const quota: SyncUiNotice = { code: 'quota_full' };

describe('createFirstSeen', () => {
  it('records the first time a notice is seen and keeps it while the notice stays', () => {
    const seen = createFirstSeen();
    expect(seen.observe([gap], 1000).get(noticeKey(gap))).toBe(1000);
    expect(seen.observe([gap, quota], 5000).get(noticeKey(gap))).toBe(1000);
    expect(seen.observe([gap, quota], 5000).get(noticeKey(quota))).toBe(5000);
  });

  it('forgets a notice that went away, so a returning one starts its hour again', () => {
    const seen = createFirstSeen();
    seen.observe([gap], 1000);
    expect(seen.observe([], 2000).size).toBe(0);
    expect(seen.observe([gap], 9000).get(noticeKey(gap))).toBe(9000);
  });

  it('returns a copy a caller cannot use to change the tracker', () => {
    const seen = createFirstSeen();
    const view = seen.observe([gap], 1000) as Map<string, number>;
    expect(Object.isFrozen(view)).toBe(true);
    expect(seen.observe([gap], 2000).get(noticeKey(gap))).toBe(1000);
  });

  it('feeds visibleNotices: a gap shows only after an hour', () => {
    const seen = createFirstSeen();
    const ctx = (nowMs: number, firstSeenMs: ReadonlyMap<string, number>) => ({
      partnerName: 'Alex',
      partnerDeviceId: PARTNER,
      nowMs,
      firstSeenMs,
    });
    const early = seen.observe([gap], 0);
    expect(visibleNotices([gap], ctx(GAP_VISIBLE_AFTER_MS - 1, early))).toHaveLength(0);
    const later = seen.observe([gap], GAP_VISIBLE_AFTER_MS);
    expect(visibleNotices([gap], ctx(GAP_VISIBLE_AFTER_MS, later))).toHaveLength(1);
  });
});

describe('the Us adapter', () => {
  it('lists a gap in the Us notices only once it has lasted an hour', () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    let now = 1_700_000_000_000;
    const port = Object.create(fake, { nowMs: { value: () => BigInt(now) } }) as FakeSession;
    const us = adaptUs(port);
    fake.setNotices([{ code: 'gap', device: PARTNER_DEVICE }]);
    expect(usModel(us.snapshot()).notices).toHaveLength(0);
    now += GAP_VISIBLE_AFTER_MS - 1;
    fake.setStatus('live');
    expect(usModel(us.snapshot()).notices).toHaveLength(0);
    now += 1;
    fake.setStatus('catching_up');
    const model = usModel(us.snapshot());
    expect(model.notices.map((n) => n.code)).toEqual(['gap']);
    expect(model.attention).toBe(true);
  });
});
