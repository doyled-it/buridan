import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  FRESH_AFTER_DAYS,
  KINDS,
  drawOptions,
  listIdeas,
  matchesConditions,
  mulberry32,
  profileOf,
  ideaView,
  type Conditions,
  type DrawRequest,
  type Kind,
  type Slot,
} from '../src';
import { Duo } from './duo';

const TODAY = '2026-12-09';

function req(kind: Kind, count: number, conditions: Conditions = {}): DrawRequest {
  return { kind, conditions, count, today: TODAY };
}

/** Marks an idea as done `daysAgo` days before TODAY. */
function done(duo: Duo, slot: Slot, idea: string, daysAgo: number): void {
  const date = new Date(Date.UTC(2026, 11, 9) - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const view = ideaView(duo.model(), idea);
  duo.send(
    slot,
    duo.writers[slot].historyAdd(duo.tick(), {
      idea,
      name: view?.fields['name'] as string,
      kind: view?.kind as Kind,
      date,
    }),
  );
}

describe('conditions table', () => {
  it('reads every kind as energy, time, place and cost', () => {
    const duo = new Duo();
    const check = (kind: Kind, fields: Record<string, string>) => {
      const id = duo.idea(0, kind, 'x', fields as never);
      return profileOf(ideaView(duo.model(), id) as never);
    };
    expect(
      check('eat', { how: 'cook', cookEffort: 'lots', cookTime: 'over_60', cost: '$' }),
    ).toEqual({
      energy: 'lots',
      time: '1_to_3h',
      place: 'home',
      cost: '$',
    });
    expect(check('eat', { how: 'cook', cookTime: '30_to_60' }).time).toBe('under_1h');
    expect(check('eat', { how: 'order_in', cost: '$$$' })).toEqual({
      energy: 'low',
      time: 'under_1h',
      place: 'home',
      cost: '$$$',
    });
    expect(check('eat', { how: 'go_out', cost: '$' })).toEqual({
      energy: 'some',
      time: '1_to_3h',
      place: 'out',
      cost: '$',
    });
    expect(
      check('do', { energy: 'low', timeNeeded: 'half_day', place: 'home', cost: 'free' }),
    ).toEqual({
      energy: 'low',
      time: 'half_day',
      place: 'home',
      cost: 'free',
    });
    expect(check('watch', { length: 'short' })).toEqual({
      energy: 'low',
      time: 'under_1h',
      place: 'home',
      cost: 'free',
    });
    expect(check('watch', { length: 'long' }).time).toBe('1_to_3h');
    expect(check('chore', { choreEffort: 'heavy', timeNeeded: 'under_1h' })).toEqual({
      energy: 'lots',
      time: 'under_1h',
      place: 'home',
      cost: 'free',
    });
    expect(check('chore', { choreEffort: 'light' }).energy).toBe('low');
  });

  it('keeps ideas at or below each ceiling and requires or excludes labels', () => {
    const duo = new Duo();
    const hike = duo.idea(0, 'do', 'Hike', {
      energy: 'lots',
      timeNeeded: 'half_day',
      cost: '$',
      place: 'out',
    });
    duo.send(0, duo.writers[0].labelAdd(duo.tick(), duo.model(), hike, 'std:outdoors'));
    const view = ideaView(duo.model(), hike) as never;
    expect(matchesConditions(view, { energy: 'lots' })).toBe(true);
    expect(matchesConditions(view, { energy: 'some' })).toBe(false);
    expect(matchesConditions(view, { time: '1_to_3h' })).toBe(false);
    expect(matchesConditions(view, { time: 'half_day' })).toBe(true);
    expect(matchesConditions(view, { place: 'home' })).toBe(false);
    expect(matchesConditions(view, { costMax: 'free' })).toBe(false);
    expect(matchesConditions(view, { costMax: '$$' })).toBe(true);
    expect(matchesConditions(view, { require: ['std:outdoors'] })).toBe(true);
    expect(matchesConditions(view, { require: ['std:outdoors', 'std:just-us'] })).toBe(false);
    expect(matchesConditions(view, { exclude: ['std:outdoors'] })).toBe(false);
    expect(matchesConditions(view, { exclude: ['std:alcohol'] })).toBe(true);
  });
});

describe('drawing options', () => {
  it('offers only ideas of the kind that fit and are not deleted', () => {
    const duo = new Duo();
    const a = duo.idea(0, 'eat', 'A', { how: 'go_out' });
    const b = duo.idea(1, 'eat', 'B', { how: 'cook' });
    duo.idea(0, 'do', 'Not food');
    const gone = duo.idea(0, 'eat', 'Gone', { how: 'go_out' });
    duo.send(0, duo.writers[0].ideaDelete(duo.tick(), gone));
    const result = drawOptions(duo.model(), req('eat', 5, { place: 'out' }), mulberry32(1));
    expect(result.options).toEqual([a]);
    expect(result.short).toBe(true);
    expect(drawOptions(duo.model(), req('eat', 5), mulberry32(1)).options.sort()).toEqual(
      [a, b].sort(),
    );
  });

  it('drops anything either partner marked "not for me", except chores', () => {
    const duo = new Duo();
    const a = duo.idea(0, 'eat', 'A');
    const b = duo.idea(0, 'eat', 'B');
    const c = duo.idea(0, 'eat', 'C');
    duo.react(0, a, 'not_for_me');
    duo.react(1, b, 'not_for_me');
    expect(drawOptions(duo.model(), req('eat', 3), mulberry32(1)).options).toEqual([c]);
    const chore = duo.idea(0, 'chore', 'Bins');
    duo.react(1, chore, 'not_for_me');
    expect(drawOptions(duo.model(), req('chore', 3), mulberry32(1)).options).toEqual([chore]);
  });

  it('prefers ideas both love, then one love, then the rest', () => {
    const duo = new Duo();
    duo.send(0, duo.writers[0].settingSet(duo.tick(), 'freshSlot', false));
    const rest = [duo.idea(0, 'eat', 'R1'), duo.idea(0, 'eat', 'R2')];
    const one = [duo.idea(0, 'eat', 'O1'), duo.idea(0, 'eat', 'O2')];
    const both = [duo.idea(0, 'eat', 'B1'), duo.idea(0, 'eat', 'B2')];
    for (const id of one) duo.react(1, id, 'love');
    for (const id of both) {
      duo.react(0, id, 'love');
      duo.react(1, id, 'love');
    }
    for (let seed = 0; seed < 20; seed++) {
      const picked = drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options;
      expect(picked).toHaveLength(3);
      for (const id of both) expect(picked).toContain(id);
      expect(picked.some((id) => one.includes(id))).toBe(true);
      expect(picked.some((id) => rest.includes(id))).toBe(false);
    }
  });

  it('mixes both partners ideas so neither list dominates', () => {
    const duo = new Duo();
    duo.send(0, duo.writers[0].settingSet(duo.tick(), 'freshSlot', false));
    const mine = Array.from({ length: 8 }, (_, i) => duo.idea(0, 'eat', `M${i}`));
    const theirs = duo.idea(1, 'eat', 'Theirs');
    for (const id of mine) {
      duo.react(0, id, 'love');
      duo.react(1, id, 'love');
    }
    for (let seed = 0; seed < 20; seed++) {
      const picked = drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options;
      expect(picked).toContain(theirs);
    }
    for (let seed = 0; seed < 20; seed++) {
      const picked = drawOptions(duo.model(), req('eat', 4), mulberry32(seed)).options;
      const byTheirs = picked.filter((id) => ideaView(duo.model(), id)?.addedBy === 1).length;
      expect(byTheirs).toBeGreaterThanOrEqual(1);
    }
  });

  it('breaks ties at random, evenly between the two partners', () => {
    const duo = new Duo();
    duo.send(0, duo.writers[0].settingSet(duo.tick(), 'freshSlot', false));
    const ids = [
      duo.idea(0, 'eat', 'A'),
      duo.idea(1, 'eat', 'B'),
      duo.idea(0, 'eat', 'C'),
      duo.idea(1, 'eat', 'D'),
    ];
    const firsts = new Map<string, number>();
    for (let seed = 0; seed < 400; seed++) {
      const [pick] = drawOptions(duo.model(), req('eat', 2), mulberry32(seed + 1000)).options;
      void pick;
      const set = drawOptions(duo.model(), req('eat', 2), mulberry32(seed + 1000)).options;
      for (const id of set) firsts.set(id, (firsts.get(id) ?? 0) + 1);
    }
    for (const id of ids) expect(firsts.get(id) ?? 0).toBeGreaterThan(130);
  });

  it('holds back what the last two decisions of that kind offered, unless too few remain', () => {
    const duo = new Duo();
    duo.send(0, duo.writers[0].settingSet(duo.tick(), 'freshSlot', false));
    const ideas = Array.from({ length: 9 }, (_, i) => duo.idea((i % 2) as Slot, 'eat', `I${i}`));
    const close = (d: string) => duo.act(0, (x, m, now) => x.close(now, m, d));
    const d1 = duo.start(0, 'blind_cut', ideas.slice(0, 3));
    close(d1);
    const d2 = duo.start(0, 'blind_cut', ideas.slice(3, 6));
    close(d2);
    const d3 = duo.start(0, 'blind_cut', ideas.slice(6, 9));
    close(d3);
    // d2 and d3 are held back, so only d1's options are fresh, and 3 are asked for.
    for (let seed = 0; seed < 10; seed++) {
      expect(drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options.sort()).toEqual(
        ideas.slice(0, 3).sort(),
      );
    }
    // Asking for 5 uses all 3 fresh ones and tops up from the held-back ones.
    const five = drawOptions(duo.model(), req('eat', 5), mulberry32(4)).options;
    expect(five).toHaveLength(5);
    for (const id of ideas.slice(0, 3)) expect(five).toContain(id);
  });

  it('does not hold back options offered by a decision of another kind', () => {
    const duo = new Duo();
    duo.send(0, duo.writers[0].settingSet(duo.tick(), 'freshSlot', false));
    const food = [duo.idea(0, 'eat', 'F1'), duo.idea(1, 'eat', 'F2'), duo.idea(0, 'eat', 'F3')];
    const things = [duo.idea(0, 'do', 'D1'), duo.idea(1, 'do', 'D2'), duo.idea(0, 'do', 'D3')];
    const d = duo.start(0, 'blind_cut', things, 'do');
    duo.act(0, (x, m, now) => x.close(now, m, d));
    expect(drawOptions(duo.model(), req('eat', 3), mulberry32(1)).options.sort()).toEqual(
      [...food].sort(),
    );
  });

  it('fills one slot with something new or not done in 60 days', () => {
    const duo = new Duo();
    const familiar = Array.from({ length: 6 }, (_, i) =>
      duo.idea((i % 2) as Slot, 'eat', `Fam${i}`),
    );
    const fresh = duo.idea(0, 'eat', 'Fresh');
    const stale = duo.idea(1, 'eat', 'Stale');
    for (const id of familiar) {
      duo.react(0, id, 'love');
      duo.react(1, id, 'love');
      done(duo, 0, id, 10);
    }
    done(duo, 1, stale, FRESH_AFTER_DAYS + 1);
    for (let seed = 0; seed < 30; seed++) {
      const picked = drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options;
      expect(picked.some((id) => id === fresh || id === stale)).toBe(true);
    }
    // 60 days ago exactly does not count as lately-untouched.
    done(duo, 1, fresh, FRESH_AFTER_DAYS);
    done(duo, 1, stale, 5);
    for (let seed = 0; seed < 10; seed++) {
      const picked = drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options;
      expect(picked.every((id) => familiar.includes(id))).toBe(true);
    }
  });

  it('a voided "We did it" no longer counts as done lately', () => {
    const duo = new Duo();
    const familiar = Array.from({ length: 5 }, (_, i) => duo.idea(0, 'eat', `Fam${i}`));
    for (const id of familiar) {
      duo.react(0, id, 'love');
      duo.react(1, id, 'love');
    }
    const target = familiar[0] as string;
    for (const id of familiar) done(duo, 0, id, 3);
    const entry = [...duo.model().history.values()].find((h) => h.idea === target)?.key as string;
    duo.send(0, duo.writers[0].historyVoid(duo.tick(), entry, true));
    for (let seed = 0; seed < 20; seed++) {
      expect(drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options).toContain(target);
    }
  });

  it('can switch the fresh slot off', () => {
    const duo = new Duo();
    duo.send(0, duo.writers[0].settingSet(duo.tick(), 'freshSlot', false));
    const familiar = Array.from({ length: 6 }, (_, i) =>
      duo.idea((i % 2) as Slot, 'eat', `Fam${i}`),
    );
    const fresh = duo.idea(0, 'eat', 'Fresh');
    for (const id of familiar) {
      duo.react(0, id, 'love');
      duo.react(1, id, 'love');
      done(duo, 0, id, 10);
    }
    let included = 0;
    for (let seed = 0; seed < 30; seed++) {
      if (drawOptions(duo.model(), req('eat', 3), mulberry32(seed)).options.includes(fresh))
        included++;
    }
    expect(included).toBe(0);
  });

  it('gives the fresh slot to the most overdue chore', () => {
    const duo = new Duo();
    const chores = ['a', 'b', 'c', 'd', 'e'].map((n, i) => duo.idea((i % 2) as Slot, 'chore', n));
    const [a, b, c, d] = chores as [string, string, string, string, string];
    done(duo, 0, a, 5);
    done(duo, 0, b, 40);
    done(duo, 0, c, 400);
    done(duo, 0, d, 20);
    // e was never done: the most overdue of all.
    for (let seed = 0; seed < 30; seed++) {
      expect(drawOptions(duo.model(), req('chore', 3), mulberry32(seed)).options).toContain(
        chores[4],
      );
    }
    done(duo, 0, chores[4] as string, 1);
    for (let seed = 0; seed < 30; seed++) {
      expect(drawOptions(duo.model(), req('chore', 3), mulberry32(seed)).options).toContain(c);
    }
  });

  it('with two options asked, there is no fresh slot', () => {
    const duo = new Duo();
    const ids = [duo.idea(0, 'eat', 'A'), duo.idea(1, 'eat', 'B'), duo.idea(0, 'eat', 'C')];
    for (const id of ids.slice(0, 2)) {
      duo.react(0, id, 'love');
      duo.react(1, id, 'love');
      done(duo, 0, id, 2);
    }
    for (let seed = 0; seed < 20; seed++) {
      expect(drawOptions(duo.model(), req('eat', 2), mulberry32(seed)).options.sort()).toEqual(
        [ids[0], ids[1]].sort(),
      );
    }
  });

  it('with nothing matching, suggests the one condition that frees up the most ideas', () => {
    const duo = new Duo();
    duo.idea(0, 'eat', 'A', { how: 'go_out', cost: '$$$' });
    duo.idea(1, 'eat', 'B', { how: 'go_out', cost: '$$' });
    duo.idea(0, 'eat', 'C', { how: 'cook', cost: '$$' });
    const result = drawOptions(
      duo.model(),
      req('eat', 3, { place: 'home', costMax: '$' }),
      mulberry32(1),
    );
    expect(result).toEqual({ options: [], short: true, relax: 'costMax' });
    expect(drawOptions(duo.model(), req('watch', 3), mulberry32(1))).toEqual({
      options: [],
      short: true,
      relax: null,
    });
  });

  it('never returns more than 10, and clamps the count to 2 to 10', () => {
    const duo = new Duo();
    for (let i = 0; i < 14; i++) duo.idea((i % 2) as Slot, 'eat', `I${i}`);
    expect(drawOptions(duo.model(), req('eat', 50), mulberry32(1)).options).toHaveLength(10);
    expect(drawOptions(duo.model(), req('eat', 0), mulberry32(1)).options).toHaveLength(2);
  });

  it('gives the same draw for the same seed', () => {
    const duo = new Duo();
    for (let i = 0; i < 12; i++) duo.idea((i % 2) as Slot, 'eat', `I${i}`);
    const draw = (seed: number) => drawOptions(duo.model(), req('eat', 4), mulberry32(seed));
    expect(draw(5)).toEqual(draw(5));
    const variety = new Set(Array.from({ length: 30 }, (_, i) => draw(i).options.join()));
    expect(variety.size).toBeGreaterThan(10);
  });
});

describe('drawing options (properties)', () => {
  const ideaArb = fc.record({
    kind: fc.constantFrom(...KINDS),
    author: fc.constantFrom(0, 1) as fc.Arbitrary<Slot>,
    how: fc.constantFrom('cook', 'order_in', 'go_out'),
    cost: fc.constantFrom('free', '$', '$$', '$$$'),
    energy: fc.constantFrom('low', 'some', 'lots'),
    reaction0: fc.constantFrom(null, 'love', 'fine', 'not_for_me'),
    reaction1: fc.constantFrom(null, 'love', 'fine', 'not_for_me'),
    deleted: fc.boolean(),
    doneDaysAgo: fc.constantFrom(null, 3, 30, 59, 61, 200),
  });
  const conditionsArb = fc.record(
    {
      energy: fc.constantFrom('low', 'some', 'lots'),
      time: fc.constantFrom('under_1h', '1_to_3h', 'half_day', 'all_day'),
      place: fc.constantFrom('home', 'out'),
      costMax: fc.constantFrom('free', '$', '$$', '$$$'),
    },
    { requiredKeys: [] },
  ) as fc.Arbitrary<Conditions>;

  it('only offers fitting, live, unrejected, distinct ideas, as many as exist up to the count', () => {
    fc.assert(
      fc.property(
        fc.array(ideaArb, { minLength: 0, maxLength: 25 }),
        fc.constantFrom(...KINDS),
        conditionsArb,
        fc.integer({ min: 2, max: 10 }),
        fc.integer(),
        (specs, kind, conditions, count, seed) => {
          const duo = new Duo();
          for (const spec of specs) {
            const id = duo.idea(spec.author, spec.kind, 'x', {
              how: spec.how,
              cost: spec.cost,
              energy: spec.energy,
            } as never);
            duo.react(0, id, spec.reaction0 as never);
            duo.react(1, id, spec.reaction1 as never);
            if (spec.doneDaysAgo !== null) done(duo, 0, id, spec.doneDaysAgo);
            if (spec.deleted) duo.send(0, duo.writers[0].ideaDelete(duo.tick(), id));
          }
          const model = duo.model();
          const result = drawOptions(
            model,
            { kind, conditions, count, today: TODAY },
            mulberry32(seed),
          );
          expect(new Set(result.options).size).toBe(result.options.length);
          const fitting = listIdeas(model).filter((idea) => {
            if (idea.kind !== kind || !matchesConditions(idea, conditions)) return false;
            if (kind === 'chore') return true;
            const r0 = model.reactions.get(`${idea.id}|0`)?.value;
            const r1 = model.reactions.get(`${idea.id}|1`)?.value;
            return r0 !== 'not_for_me' && r1 !== 'not_for_me';
          });
          expect(result.options.length).toBe(Math.min(count, fitting.length));
          for (const id of result.options) expect(fitting.map((i) => i.id)).toContain(id);
          expect(result.short).toBe(fitting.length < count);
          const again = drawOptions(
            model,
            { kind, conditions, count, today: TODAY },
            mulberry32(seed),
          );
          expect(again).toEqual(result);
        },
      ),
      { numRuns: 80 },
    );
  });
});

describe('the fresh slot and the holdback', () => {
  it('does not give the fresh slot to a held-back idea while enough others remain', () => {
    const duo = new Duo();
    const older = [0, 1, 2, 3, 4, 5].map((i) => duo.idea((i % 2) as Slot, 'eat', `Done ${i}`));
    const fresh = duo.idea(0, 'eat', 'Never done');
    for (const id of older) done(duo, 0, id, 10);
    // The last decision offered the never-done idea, then was closed.
    const last = duo.start(0, 'blind_cut', [fresh, older[0] as string, older[1] as string]);
    duo.act(1, (x, m, now) => x.close(now, m, last));
    for (let seed = 1; seed <= 20; seed++) {
      const result = drawOptions(duo.model(), req('eat', 3), mulberry32(seed));
      expect(result.options).not.toContain(fresh);
      expect(result.options).toHaveLength(3);
    }
  });

  it('still uses a held-back idea for the fresh slot when too few others remain', () => {
    const duo = new Duo();
    const older = [0, 1].map((i) => duo.idea((i % 2) as Slot, 'eat', `Done ${i}`));
    const fresh = duo.idea(0, 'eat', 'Never done');
    for (const id of older) done(duo, 0, id, 10);
    const last = duo.start(0, 'blind_cut', [fresh, older[0] as string]);
    duo.act(1, (x, m, now) => x.close(now, m, last));
    const result = drawOptions(duo.model(), req('eat', 3), mulberry32(1));
    expect(result.options).toContain(fresh);
  });
});
