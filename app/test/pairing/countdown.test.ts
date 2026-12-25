import { QR_TTL_MS, YESNO_TTL_MS } from '@buridan/core';

import {
  ALLOW_WINDOW_MS,
  YESNO_WINDOW_MS,
  announcement,
  formatClock,
  remainingMs,
} from '../../src/pairing/countdown';

const NONE = { startDone: false, thirtyDone: false };

describe('countdown model', () => {
  it('formatClock prints m:ss and rounds up to the second', () => {
    expect(formatClock(108000)).toBe('1:48');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(100)).toBe('0:01');
    expect(formatClock(1000)).toBe('0:01');
    expect(formatClock(1001)).toBe('0:02');
    expect(formatClock(120000)).toBe('2:00');
  });

  it('formatClock never prints a negative time', () => {
    expect(formatClock(-5000)).toBe('0:00');
  });

  it('remainingMs never goes negative', () => {
    expect(remainingMs(10000, 4000)).toBe(6000);
    expect(remainingMs(10000, 10000)).toBe(0);
    expect(remainingMs(10000, 25000)).toBe(0);
  });

  it('announcement gives start once then null', () => {
    const deadline = 120000;
    expect(announcement(deadline, 0, NONE)).toBe('start');
    expect(announcement(deadline, 1000, { startDone: true, thirtyDone: false })).toBeNull();
  });

  it('announcement gives nothing once the deadline has passed', () => {
    const deadline = 120000;
    expect(announcement(deadline, 120000, NONE)).toBeNull();
    expect(announcement(deadline, 200000, NONE)).toBeNull();
    expect(announcement(deadline, 200000, { startDone: true, thirtyDone: false })).toBeNull();
  });

  it('announcement gives thirty when 30 s or less remain, once', () => {
    const deadline = 120000;
    const started = { startDone: true, thirtyDone: false };
    expect(announcement(deadline, 89999, started)).toBeNull();
    expect(announcement(deadline, 90000, started)).toBe('thirty');
    expect(announcement(deadline, 100000, { startDone: true, thirtyDone: true })).toBeNull();
    expect(announcement(deadline, 119000, { startDone: true, thirtyDone: true })).toBeNull();
  });

  it('a deadline already under 30 s at first render gives start then thirty, never both at once', () => {
    const deadline = 20000;
    const now = 0;
    const first = announcement(deadline, now, NONE);
    expect(first).toBe('start');
    const second = announcement(deadline, now, { startDone: true, thirtyDone: false });
    expect(second).toBe('thirty');
    expect(announcement(deadline, now, { startDone: true, thirtyDone: true })).toBeNull();
  });

  it('the QR window equals QR_TTL_MS', () => {
    expect(ALLOW_WINDOW_MS).toBe(QR_TTL_MS);
    expect(YESNO_WINDOW_MS).toBe(YESNO_TTL_MS);
    expect(QR_TTL_MS).toBe(120000);
  });
});
