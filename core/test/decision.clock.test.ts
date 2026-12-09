import { describe, expect, it } from 'vitest';
import {
  ClockBehindError,
  canonicalJson,
  drawOptions,
  mulberry32,
  nextPicker,
  DECISION_OP,
  HLC_MAX_FUTURE_MS,
  deriveDecisions,
  hlcMs,
  stateFrom,
  type Slot,
} from '../src';
import { Duo } from './duo';
import { roster } from './support';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Sync protocol 1a rule 7: a received hlc more than 24 hours ahead is flagged
 * and does not move our own clock, so our next op sorts BEFORE it. These tests
 * give the partner (slot 1) a phone clock two days fast.
 */
function skewed() {
  const duo = new Duo();
  const ideas = [0, 1, 2].map((i) => duo.idea((i % 2) as Slot, 'eat', `Idea ${i}`));
  const partnerNow = () => duo.t + 2 * DAY;
  const send1 = (draft: Parameters<Duo['send']>[1]) => duo.send(1, draft);
  return { duo, ideas, partnerNow, send1 };
}

describe('a partner op far ahead of our clock (rule 7)', () => {
  it('is flagged, leaves our clock alone, and our next op sorts before it', () => {
    const { duo, ideas, partnerNow, send1 } = skewed();
    const d = send1(
      duo.drafts[1].start(partnerNow(), {
        kind: 'eat',
        method: 'blind_cut',
        conditions: {},
        options: ideas,
      }),
    );
    expect(duo.clocks[0].value).toBeLessThan(duo.ops[duo.ops.length - 1]?.hlc as bigint);
    expect(hlcMs(duo.ops[duo.ops.length - 1]?.hlc as bigint)).toBeGreaterThan(
      duo.t + HLC_MAX_FUTURE_MS,
    );
    // A move written anyway sorts before the start, so every phone ignores it.
    duo.send(0, {
      type: DECISION_OP.CUT,
      payload: { d, step: 0, idea: ideas[0] },
      hlc: duo.clocks[0].send(duo.tick()),
    });
    expect(duo.decision(d).rounds[0]?.cuts).toEqual({});
  });

  it('makes the drafts refuse the move, naming the decision, the partner and how far ahead', () => {
    const { duo, ideas, partnerNow, send1 } = skewed();
    const d = send1(
      duo.drafts[1].start(partnerNow(), {
        kind: 'eat',
        method: 'blind_cut',
        conditions: {},
        options: ideas,
      }),
    );
    const before = duo.clocks[0].value;
    let caught: unknown;
    try {
      duo.drafts[0].cut(duo.tick(), duo.model(), d, ideas[0] as string);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClockBehindError);
    const err = caught as ClockBehindError;
    expect(err.decision).toBe(d);
    expect(err.by).toBe(1);
    expect(err.aheadMs).toBeGreaterThan(2 * DAY - 10_000);
    expect(err.aheadMs).toBeLessThanOrEqual(2 * DAY);
    // A refused draft does not tick our clock.
    expect(duo.clocks[0].value).toBe(before);
    // Every move type refuses the same way, including "Not tonight".
    expect(() => duo.drafts[0].close(duo.tick(), duo.model(), d)).toThrow(ClockBehindError);
    expect(() => duo.drafts[0].pass(duo.tick(), duo.model(), d)).toThrow(ClockBehindError);
  });

  it('also refuses when the model holds a partner op our clock was never told about', () => {
    const duo = new Duo();
    const ideas = [0, 1, 2].map((i) => duo.idea((i % 2) as Slot, 'eat', `Idea ${i}`));
    const d = duo.start(1, 'blind_cut', ideas);
    // Slot 0's clock never saw slot 1's start (the wiring slipped), so it is behind a near-future op.
    const stale = new Duo();
    stale.ops.push(...duo.ops);
    stale.t = duo.t - 5000;
    expect(() => stale.drafts[0].cut(stale.t, stale.model(), d, ideas[0] as string)).toThrow(
      ClockBehindError,
    );
  });

  it('does not refuse when the clock has seen everything, as in normal use', () => {
    const duo = new Duo();
    const ideas = [0, 1, 2].map((i) => duo.idea((i % 2) as Slot, 'eat', `Idea ${i}`));
    const d = duo.start(1, 'blind_cut', ideas);
    expect(() => duo.drafts[0].cut(duo.tick(), duo.model(), d, ideas[0] as string)).not.toThrow();
  });

  it('leaves the future decision open and flagged, and does not let it block ours', () => {
    const { duo, ideas, partnerNow, send1 } = skewed();
    const ahead = send1(
      duo.drafts[1].start(partnerNow(), {
        kind: 'eat',
        method: 'blind_cut',
        conditions: {},
        options: ideas,
      }),
    );
    const fresh = duo.start(0, 'blind_cut', ideas);

    const check = (ops: typeof duo.ops) => {
      const derived = deriveDecisions(stateFrom(ops, roster), duo.t);
      expect(derived.states.get(fresh)).toMatchObject({ status: 'open', aheadMs: 0 });
      // Not superseded: it starts more than 24 hours after ours, so the supersede rule never reaches it.
      const zombie = derived.states.get(ahead);
      expect(zombie?.status).toBe('open');
      expect(zombie?.closedReason).toBeUndefined();
      expect(zombie?.aheadMs).toBeGreaterThan(2 * DAY - 10_000);
      return JSON.stringify([...derived.states.entries()], (_k, v) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
    };
    // Both phones derive the same thing, whatever order the ops arrive in.
    expect(check([...duo.ops].reverse())).toBe(check(duo.ops));

    // Our own decision is playable: its latest event is not ahead of our clock.
    expect(() =>
      duo.drafts[0].cut(duo.tick(), duo.model(), fresh, ideas[0] as string),
    ).not.toThrow();
    // The future one is not: its start sorts after anything we can write now.
    expect(() => duo.drafts[0].close(duo.tick(), duo.model(), ahead)).toThrow(ClockBehindError);
  });

  it('a partner op that is ahead but inside the 24 hour limit is adopted, so nothing is refused', () => {
    const duo = new Duo();
    const ideas = [0, 1, 2].map((i) => duo.idea((i % 2) as Slot, 'eat', `Idea ${i}`));
    const d = duo.send(
      1,
      duo.drafts[1].start(duo.t + HLC_MAX_FUTURE_MS - 1000, {
        kind: 'eat',
        method: 'blind_cut',
        conditions: {},
        options: ideas,
      }),
    );
    expect(() => duo.drafts[0].cut(duo.tick(), duo.model(), d, ideas[0] as string)).not.toThrow();
    duo.act(0, (x, m, now) => x.cut(now, m, d, ideas[0] as string));
    expect(duo.decision(d).rounds[0]?.cuts[0]).toBe(ideas[0]);
  });
});

/**
 * A decision the partner wrote with a clock two days fast ("the zombie") lives
 * until its time comes and cannot be closed early. It must change nothing
 * about the decisions and draws around it.
 */
describe('a future-dated decision has no side effects', () => {
  type Zombie = 'none' | 'open' | 'finished';

  /**
   * Two ordinary eat decisions, then (optionally) the partner's future one.
   * `pointer1` makes the pick sit with the partner (slot 1) when a new decision
   * starts; otherwise it sits with us and we hold a pass cooldown.
   */
  function world(zombie: Zombie, pointer1: boolean) {
    const duo = new Duo();
    const ideas = Array.from({ length: 9 }, (_, i) => duo.idea((i % 2) as Slot, 'eat', `I${i}`));
    const d0 = duo.start(0, 'blind_cut', [ideas[0], ideas[1]] as string[]);
    if (pointer1) {
      duo.act(0, (x, m, now) => x.pick(now, m, d0, ideas[0] as string));
    } else {
      duo.act(0, (x, m, now) => x.pass(now, m, d0));
      duo.act(1, (x, m, now) => x.pick(now, m, d0, ideas[0] as string));
    }
    const d1 = duo.start(0, 'blind_cut', [ideas[1], ideas[2], ideas[3]] as string[]);
    if (zombie !== 'none') {
      const ahead = duo.t + 2 * DAY;
      const z = duo.send(
        1,
        duo.drafts[1].start(ahead, {
          kind: 'eat',
          method: 'blind_cut',
          conditions: {},
          options:
            zombie === 'finished'
              ? ([ideas[4], ideas[5]] as string[])
              : ([ideas[4], ideas[5], ideas[6]] as string[]),
        }),
      );
      if (zombie === 'finished') {
        duo.send(1, duo.drafts[1].pick(ahead + 1000, duo.model(), z, ideas[4] as string));
      }
    }
    return { duo, ideas, d0, d1 };
  }

  const observe = (w: ReturnType<typeof world>) => {
    const now = w.duo.t;
    const model = w.duo.model();
    const derived = deriveDecisions(model, now);
    const draws = Array.from(
      { length: 12 },
      (_, i) =>
        drawOptions(
          model,
          { kind: 'eat', conditions: {}, count: 3, today: '2027-01-15', nowMs: now },
          mulberry32(i + 1),
        ).options,
    );
    return {
      next: derived.nextPicker,
      nextStandalone: nextPicker(model, now),
      d0: canonicalJson(derived.states.get(w.d0)),
      d1: canonicalJson(derived.states.get(w.d1)),
      picker: derived.states.get(w.d1)?.picker,
      canPass: derived.states.get(w.d1)?.canPass,
      draws,
    };
  };

  it.each([
    ['open', true],
    ['open', false],
    ['finished', true],
  ] as [Zombie, boolean][])(
    'a %s one leaves the pointer, the pass rule, the holdback and the draws alone (pointer1=%s)',
    (zombie, pointer1) => {
      const without = observe(world('none', pointer1));
      const withIt = observe(world(zombie, pointer1));
      expect(withIt).toEqual(without);
      // The pass cooldown case really has one, and the pointer case really points at the partner.
      if (!pointer1) expect(without.canPass).toBe(false);
      expect(without.picker).toBe(pointer1 ? 1 : 0);
      // The zombie's options are not held back: some draw offers them.
      const offered = new Set(withIt.draws.flat());
      expect([...offered].some((id) => id.endsWith(':5') || id.endsWith(':6'))).toBe(true);
    },
  );

  it('without the filter a finished one would have moved the pointer (the test above is not vacuous)', () => {
    const w = world('finished', true);
    // Read with no clock: nothing is judged ahead, so the zombie's pick counts.
    expect(nextPicker(w.duo.model())).toBe(0);
    expect(nextPicker(w.duo.model(), w.duo.t)).toBe(1);
  });

  it('reading at two times in the same day gives the same state apart from aheadMs', () => {
    const w = world('open', true);
    const strip = (now: number) => {
      const derived = deriveDecisions(w.duo.model(), now);
      return canonicalJson([...derived.states].map(([id, s]) => [id, { ...s, aheadMs: 0 }])).concat(
        String(derived.nextPicker),
      );
    };
    const a = deriveDecisions(w.duo.model(), w.duo.t);
    const b = deriveDecisions(w.duo.model(), w.duo.t + 3 * 3_600_000);
    expect(strip(w.duo.t)).toBe(strip(w.duo.t + 3 * 3_600_000));
    const zombie = a.order[a.order.length - 1] as string;
    expect(b.states.get(zombie)?.aheadMs).toBe(
      (a.states.get(zombie)?.aheadMs as number) - 3 * 3_600_000,
    );
  });
});
