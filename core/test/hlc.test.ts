import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  HLC_MAX_FUTURE_MS,
  HlcClock,
  hlcFromJson,
  hlcLogical,
  hlcMs,
  hlcPack,
  hlcReceive,
  hlcSend,
  hlcToJson,
  isHlc,
} from '../src';

const msArb = fc.integer({ min: 0, max: 2 ** 47 });
const logicalArb = fc.integer({ min: 0, max: 0xffff });
const hlcArb = fc.tuple(msArb, logicalArb).map(([ms, l]) => hlcPack(ms, l));

describe('hlc', () => {
  it('packs as (unix ms << 16) | logical and unpacks', () => {
    expect(hlcPack(1, 0)).toBe(65536n);
    expect(hlcPack(0, 7)).toBe(7n);
    fc.assert(
      fc.property(msArb, logicalArb, (ms, l) => {
        const h = hlcPack(ms, l);
        expect(hlcMs(h)).toBe(ms);
        expect(hlcLogical(h)).toBe(l);
        expect(isHlc(h)).toBe(true);
      }),
    );
  });

  it('rejects values outside the layout', () => {
    expect(() => hlcPack(-1, 0)).toThrow(RangeError);
    expect(() => hlcPack(0, 0x10000)).toThrow(RangeError);
    expect(() => hlcPack(2 ** 48, 0)).toThrow(RangeError);
    expect(isHlc(-1n)).toBe(false);
    expect(isHlc(1n << 64n)).toBe(false);
    expect(isHlc(5)).toBe(false);
  });

  it('orders like the u64 it stands for (property)', () => {
    fc.assert(
      fc.property(msArb, logicalArb, msArb, logicalArb, (m1, l1, m2, l2) => {
        const a = hlcPack(m1, l1);
        const b = hlcPack(m2, l2);
        const byFields = m1 !== m2 ? m1 - m2 : l1 - l2;
        expect(Math.sign(Number(a - b))).toBe(Math.sign(byFields));
      }),
    );
  });

  it('send is strictly increasing even when the wall clock stands still or goes back (property)', () => {
    fc.assert(
      fc.property(
        hlcArb,
        fc.array(fc.integer({ min: 0, max: 2 ** 47 }), { minLength: 1, maxLength: 30 }),
        (start, nows) => {
          let last = start;
          for (const now of nows) {
            const next = hlcSend(last, now);
            expect(next).toBeGreaterThan(last);
            expect(hlcMs(next)).toBeGreaterThanOrEqual(now);
            last = next;
          }
        },
      ),
    );
  });

  it('carries into the millisecond part when the logical counter overflows', () => {
    const full = hlcPack(1000, 0xffff);
    expect(hlcSend(full, 900)).toBe(hlcPack(1001, 0));
    expect(hlcSend(hlcPack(1000, 4), 1000)).toBe(hlcPack(1000, 5));
    expect(hlcSend(hlcPack(1000, 4), 2000)).toBe(hlcPack(2000, 0));
  });

  it('receive keeps the larger clock and never exceeds what it was given (property)', () => {
    fc.assert(
      fc.property(hlcArb, hlcArb, msArb, (last, remote, now) => {
        const { hlc, flagged } = hlcReceive(last, remote, now);
        expect(hlc).toBeGreaterThanOrEqual(last);
        if (!flagged) expect(hlc).toBeGreaterThanOrEqual(remote);
        expect(hlc === last || hlc === remote).toBe(true);
      }),
    );
  });

  it('flags a remote clock more than 24 hours ahead and refuses to adopt it', () => {
    const now = 1_800_000_000_000;
    const last = hlcPack(now, 0);
    const near = hlcPack(now + HLC_MAX_FUTURE_MS, 0);
    const far = hlcPack(now + HLC_MAX_FUTURE_MS + 1, 0);
    expect(hlcReceive(last, near, now)).toEqual({ hlc: near, flagged: false });
    expect(hlcReceive(last, far, now)).toEqual({ hlc: last, flagged: true });
  });

  it('a clock that has seen a partner op stamps later ops after it', () => {
    const clock = new HlcClock();
    const partner = hlcPack(5000, 3);
    expect(clock.receive(partner, 1000)).toBe(false);
    expect(clock.send(1000)).toBeGreaterThan(partner);
  });

  it('round-trips through its decimal JSON form and rejects bad text', () => {
    fc.assert(
      fc.property(hlcArb, (h) => {
        expect(hlcFromJson(hlcToJson(h))).toBe(h);
      }),
    );
    for (const bad of ['', '-1', '01', '1.5', 'abc', '18446744073709551616', ' 1']) {
      expect(() => hlcFromJson(bad)).toThrow(RangeError);
    }
  });
});
