import { describe, expect, it } from 'vitest';
import {
  DECISION_OP,
  QUIET_CLOSE_MS,
  decisionView,
  deriveDecisions,
  mulberry32,
  nextPicker,
  type Slot,
} from '../src';
import { Duo } from './duo';

function setup(n = 3) {
  const duo = new Duo();
  const ideas: string[] = [];
  for (let i = 0; i < n; i++) ideas.push(duo.idea((i % 2) as Slot, 'eat', `Idea ${i}`));
  return { duo, ideas };
}

const cut = (duo: Duo, slot: Slot, d: string, idea: string) =>
  duo.act(slot, (x, m, now) => x.cut(now, m, d, idea));
const pick = (duo: Duo, slot: Slot, d: string, idea: string) =>
  duo.act(slot, (x, m, now) => x.pick(now, m, d, idea));
/** A move written straight into the log, as a phone that had not yet seen the close would send it. */
const rawCut = (duo: Duo, slot: Slot, d: string, step: number, idea: string) =>
  duo.send(slot, {
    type: DECISION_OP.CUT,
    payload: { d, step, idea },
    hlc: duo.clocks[slot].send(duo.tick()),
  });
const pass = (duo: Duo, slot: Slot, d: string) => duo.act(slot, (x, m, now) => x.pass(now, m, d));

describe('blind cut', () => {
  it('with 3 options, different cuts leave the third and nobody decides', () => {
    const { duo, ideas } = setup();
    const [x, y, z] = ideas as [string, string, string];
    const d = duo.start(0, 'blind_cut', [x, y, z]);
    cut(duo, 0, d, x);
    cut(duo, 1, d, y);
    const s = duo.decision(d);
    expect(s.status).toBe('done');
    expect(s.answer).toBe(z);
    expect(s.chosenBy).toBeNull();
  });

  it('with 3 options, the same cut leaves two for the next picker', () => {
    const { duo, ideas } = setup();
    const [x, y, z] = ideas as [string, string, string];
    const d = duo.start(0, 'blind_cut', [x, y, z]);
    cut(duo, 1, d, x);
    cut(duo, 0, d, x);
    let s = duo.decision(d);
    expect(s.phase).toBe('picking');
    expect(s.remaining).toEqual([y, z]);
    expect(s.picker).toBe(0);
    // The partner who does not hold the pick cannot choose, and cannot choose a cut option.
    pick(duo, 1, d, y);
    pick(duo, 0, d, x);
    expect(duo.decision(d).status).toBe('open');
    pick(duo, 0, d, z);
    s = duo.decision(d);
    expect(s).toMatchObject({ status: 'done', answer: z, chosenBy: 0 });
  });

  it('hides a cut until both are in, then reveals the round', () => {
    const { duo, ideas } = setup();
    const [x, y, z] = ideas as [string, string, string];
    const d = duo.start(0, 'blind_cut', [x, y, z]);
    cut(duo, 0, d, x);
    const s = duo.decision(d);
    expect(decisionView(s, 0)).toMatchObject({ myCut: x, partnerHasCut: false, waitingOn: [1] });
    expect(decisionView(s, 1)).toMatchObject({ myCut: null, partnerHasCut: true, waitingOn: [1] });
    expect(decisionView(s, 1).revealed).toEqual([]);
    expect(JSON.stringify(decisionView(s, 1))).not.toContain('"cuts"');
    cut(duo, 1, d, y);
    expect(decisionView(duo.decision(d), 1).revealed).toEqual([{ step: 0, cuts: { 0: x, 1: y } }]);
  });

  it('what the viewer sees does not depend on the partner open cut', () => {
    const run = (partnerCut: number) => {
      const { duo, ideas } = setup(4);
      const d = duo.start(0, 'blind_cut', ideas);
      cut(duo, 1, d, ideas[partnerCut] as string);
      return JSON.stringify(decisionView(duo.decision(d), 0));
    };
    expect(run(0)).toBe(run(1));
    expect(run(1)).toBe(run(3));
  });

  it('keeps cutting in rounds while three or more options remain', () => {
    const { duo, ideas } = setup(5);
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 1, d, ideas[0] as string);
    expect(duo.decision(d)).toMatchObject({ phase: 'cutting', remaining: ideas.slice(1) });
    cut(duo, 0, d, ideas[1] as string);
    cut(duo, 1, d, ideas[2] as string);
    const s = duo.decision(d);
    expect(s.phase).toBe('picking');
    expect(s.remaining).toEqual([ideas[3], ideas[4]]);
  });

  it('with 4 options and different cuts, two remain for the picker', () => {
    const { duo, ideas } = setup(4);
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 1, d, ideas[1] as string);
    expect(duo.decision(d)).toMatchObject({ phase: 'picking', remaining: [ideas[2], ideas[3]] });
  });

  it('ignores a second cut in the same round and a cut of something already cut', () => {
    const { duo, ideas } = setup(5);
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 0, d, ideas[1] as string);
    expect(duo.decision(d).rounds[0]?.cuts).toEqual({ 0: ideas[0] });
    cut(duo, 1, d, ideas[0] as string);
    cut(duo, 0, d, ideas[0] as string);
    expect(duo.decision(d).rounds).toHaveLength(2);
    expect(duo.decision(d).rounds[1]?.cuts).toEqual({});
  });

  it('with two options goes straight to the picker, and with one it is decided', () => {
    const { duo, ideas } = setup(2);
    const d = duo.start(0, 'blind_cut', ideas);
    expect(duo.decision(d)).toMatchObject({ phase: 'picking', picker: 0 });
    const one = duo.start(1, 'blind_cut', [ideas[0] as string], 'do');
    expect(duo.decision(one)).toMatchObject({ status: 'done', answer: ideas[0], chosenBy: null });
  });
});

describe('cut and pick', () => {
  it('with 3 options the partner cuts first and the picker takes the last', () => {
    const { duo, ideas } = setup();
    const [x, y, z] = ideas as [string, string, string];
    const d = duo.start(0, 'cut_and_pick', [x, y, z]);
    expect(decisionView(duo.decision(d), 0).waitingOn).toEqual([1]);
    cut(duo, 0, d, x); // out of turn: ignored
    expect(duo.decision(d).cutsMade).toHaveLength(0);
    cut(duo, 1, d, x);
    expect(decisionView(duo.decision(d), 0).waitingOn).toEqual([0]);
    cut(duo, 0, d, y);
    expect(duo.decision(d)).toMatchObject({ status: 'done', answer: z, chosenBy: 0 });
  });

  it('the picker always makes the last cut, for any number of options', () => {
    for (const n of [2, 3, 4, 5, 6, 7, 10]) {
      const { duo, ideas } = setup(n);
      const d = duo.start(0, 'cut_and_pick', ideas);
      const turns: Slot[] = [];
      for (let i = 0; i < n - 1; i++) {
        const [who] = decisionView(duo.decision(d), 0).waitingOn;
        turns.push(who as Slot);
        cut(duo, who as Slot, d, duo.decision(d).remaining[0] as string);
      }
      const s = duo.decision(d);
      expect(s.status).toBe('done');
      expect(turns[turns.length - 1]).toBe(s.picker);
      expect(turns.every((t, i) => i === 0 || t !== turns[i - 1])).toBe(true);
    }
  });

  it('a pass before the first cut swaps who cuts first and who makes the last cut', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'cut_and_pick', ideas);
    pass(duo, 0, d);
    expect(decisionView(duo.decision(d), 0)).toMatchObject({ picker: 1, waitingOn: [0] });
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 1, d, ideas[1] as string);
    expect(duo.decision(d)).toMatchObject({ status: 'done', chosenBy: 1 });
  });

  it('does not allow a pass once cutting has begun', () => {
    const { duo, ideas } = setup(4);
    const d = duo.start(0, 'cut_and_pick', ideas);
    cut(duo, 0, d, ideas[0] as string);
    pass(duo, 0, d);
    expect(duo.decision(d).passedBy).toBeUndefined();
  });
});

describe('Surprise me', () => {
  it('suggests, lets a partner turn it down, never repeats, and ends when one is accepted', () => {
    const { duo, ideas } = setup();
    const rng = mulberry32(7);
    const d = duo.start(0, 'surprise_me', ideas);
    const seen: string[] = [];
    duo.act(0, (x, m, now) => x.suggest(now, m, d, rng));
    seen.push(duo.decision(d).suggestion?.idea as string);
    expect(decisionView(duo.decision(d), 1).waitingOn).toEqual([1]);
    duo.act(1, (x, m, now) => x.reject(now, m, d, seen[0] as string));
    duo.act(0, (x, m, now) => x.suggest(now, m, d, rng));
    seen.push(duo.decision(d).suggestion?.idea as string);
    expect(new Set(seen).size).toBe(2);
    duo.act(1, (x, m, now) => x.accept(now, m, d, seen[1] as string));
    expect(duo.decision(d)).toMatchObject({ status: 'done', answer: seen[1], chosenBy: null });
  });

  it('ends with no choice when every option has been turned down', () => {
    const { duo, ideas } = setup();
    const rng = mulberry32(3);
    const d = duo.start(0, 'surprise_me', ideas);
    for (let i = 0; i < 3; i++) {
      duo.act(0, (x, m, now) => x.suggest(now, m, d, rng));
      const idea = duo.decision(d).suggestion?.idea as string;
      duo.act(1, (x, m, now) => x.reject(now, m, d, idea));
    }
    expect(duo.decision(d)).toMatchObject({ status: 'closed', closedReason: 'exhausted' });
  });

  it('ignores accepting something that was not the suggestion', () => {
    const { duo, ideas } = setup();
    const rng = mulberry32(1);
    const d = duo.start(0, 'surprise_me', ideas);
    duo.act(0, (x, m, now) => x.suggest(now, m, d, rng));
    const other = ideas.find((i) => i !== duo.decision(d).suggestion?.idea) as string;
    duo.act(1, (x, m, now) => x.accept(now, m, d, other));
    expect(duo.decision(d).status).toBe('open');
  });

  it('leans toward ideas both love (weights 3, 2, 1)', () => {
    const { duo, ideas } = setup();
    const [x, y] = ideas as [string, string, string];
    duo.react(0, x, 'love');
    duo.react(1, x, 'love');
    duo.react(0, y, 'love');
    const d = duo.start(0, 'surprise_me', ideas);
    const counts = new Map<string, number>();
    const rng = mulberry32(99);
    for (let i = 0; i < 6000; i++) {
      const draft = duo.drafts[0].suggest(duo.tick(), duo.model(), d, rng);
      const id = draft.payload['idea'] as string;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const total = 6000;
    expect((counts.get(x) ?? 0) / total).toBeGreaterThan(0.45);
    expect((counts.get(x) ?? 0) / total).toBeLessThan(0.55);
    expect((counts.get(y) ?? 0) / total).toBeGreaterThan(0.28);
    expect((counts.get(y) ?? 0) / total).toBeLessThan(0.38);
  });
});

describe('You choose for us', () => {
  it('the other partner picks; the starter cannot', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'you_choose', ideas);
    expect(decisionView(duo.decision(d), 0).waitingOn).toEqual([1]);
    pick(duo, 0, d, ideas[0] as string);
    expect(duo.decision(d).status).toBe('open');
    pick(duo, 1, d, ideas[2] as string);
    expect(duo.decision(d)).toMatchObject({ status: 'done', answer: ideas[2], chosenBy: 1 });
  });

  it('cannot be passed back', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'you_choose', ideas);
    pass(duo, 1, d);
    expect(duo.decision(d).passedBy).toBeUndefined();
  });
});

describe('pass and swap', () => {
  const tied = (duo: Duo, ideas: string[]) => {
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 1, d, ideas[0] as string);
    return d;
  };

  it('the picker may pass once; the partner then holds the pick and cannot pass back', () => {
    const { duo, ideas } = setup();
    const d = tied(duo, ideas);
    pass(duo, 1, d); // not the picker
    expect(duo.decision(d).passedBy).toBeUndefined();
    pass(duo, 0, d);
    expect(duo.decision(d)).toMatchObject({ picker: 1, passedBy: 0 });
    pass(duo, 1, d);
    expect(duo.decision(d)).toMatchObject({ picker: 1, passedBy: 0 });
    pick(duo, 1, d, ideas[1] as string);
    expect(duo.decision(d)).toMatchObject({ status: 'done', chosenBy: 1 });
  });

  it('a swap asked by the non-picker and accepted by the picker moves the pick, once', () => {
    const { duo, ideas } = setup();
    const d = tied(duo, ideas);
    duo.act(0, (x, m, now) => x.swapRequest(now, m, d)); // picker cannot ask
    expect(duo.decision(d).swapRequestedBy).toBeUndefined();
    duo.act(1, (x, m, now) => x.swapRequest(now, m, d));
    expect(duo.decision(d).swapRequestedBy).toBe(1);
    duo.act(1, (x, m, now) => x.swapAccept(now, m, d)); // only the picker accepts
    expect(duo.decision(d).picker).toBe(0);
    duo.act(0, (x, m, now) => x.swapAccept(now, m, d));
    expect(duo.decision(d)).toMatchObject({ picker: 1, swapped: true });
    duo.act(0, (x, m, now) => x.swapRequest(now, m, d));
    duo.act(1, (x, m, now) => x.swapAccept(now, m, d));
    expect(duo.decision(d).picker).toBe(1);
  });

  it('no swap after a pass, so the pick cannot ping-pong', () => {
    const { duo, ideas } = setup();
    const d = tied(duo, ideas);
    pass(duo, 0, d);
    duo.act(0, (x, m, now) => x.swapRequest(now, m, d));
    expect(duo.decision(d).swapRequestedBy).toBeUndefined();
  });
});

describe('ending a decision', () => {
  it('"Not tonight" closes it for good', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'blind_cut', ideas);
    duo.act(1, (x, m, now) => x.close(now, m, d));
    expect(duo.decision(d)).toMatchObject({ status: 'closed', closedReason: 'not_tonight' });
    rawCut(duo, 0, d, 0, ideas[0] as string);
    expect(duo.decision(d).rounds[0]?.cuts).toEqual({});
  });

  it('closes quietly after 24 hours without a move, by the clock and by a late event', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'blind_cut', ideas);
    expect(duo.decision(d, duo.t + QUIET_CLOSE_MS - 1).status).toBe('open');
    expect(duo.decision(d, duo.t + QUIET_CLOSE_MS)).toMatchObject({
      status: 'closed',
      closedReason: 'quiet',
    });
    duo.tick(QUIET_CLOSE_MS + 5000);
    rawCut(duo, 0, d, 0, ideas[0] as string);
    expect(duo.decision(d, duo.t)).toMatchObject({ status: 'closed', closedReason: 'quiet' });
    expect(duo.decision(d, duo.t).rounds[0]?.cuts).toEqual({});
  });

  it('a move resets the 24 hour clock', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'blind_cut', ideas);
    duo.tick(QUIET_CLOSE_MS - 5000);
    cut(duo, 0, d, ideas[0] as string);
    duo.tick(QUIET_CLOSE_MS - 5000);
    expect(duo.decision(d).status).toBe('open');
    cut(duo, 1, d, ideas[1] as string);
    expect(duo.decision(d).status).toBe('done');
  });

  it('the earlier of two same-kind decisions started together wins; the other is superseded', () => {
    const { duo, ideas } = setup();
    const first = duo.start(0, 'blind_cut', ideas);
    const second = duo.start(1, 'cut_and_pick', ideas);
    expect(duo.decision(first).status).toBe('open');
    expect(duo.decision(second)).toMatchObject({ status: 'closed', closedReason: 'superseded' });
    const other = duo.start(1, 'blind_cut', ideas, 'do');
    expect(duo.decision(other).status).toBe('open');
    duo.act(0, (x, m, now) => x.close(now, m, first));
    const later = duo.start(1, 'blind_cut', ideas);
    expect(duo.decision(later).status).toBe('open');
  });

  it('a decision left open for over a day no longer blocks a new one', () => {
    const { duo, ideas } = setup();
    const old = duo.start(0, 'blind_cut', ideas);
    duo.tick(QUIET_CLOSE_MS + 1000);
    const fresh = duo.start(1, 'blind_cut', ideas);
    expect(duo.decision(fresh, duo.t).status).toBe('open');
    expect(duo.decision(old, duo.t).closedReason).toBe('quiet');
  });

  it('keeps a start from a future method but does not run it', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'knockout', ideas);
    expect(duo.decision(d).status).toBe('unsupported');
    expect(nextPicker(duo.model())).toBe(0);
  });
});

describe('next picker', () => {
  it('starts with the creating phone and follows the final choice', () => {
    const { duo, ideas } = setup();
    expect(nextPicker(duo.model())).toBe(0);
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 1, d, ideas[0] as string);
    expect(nextPicker(duo.model())).toBe(0); // not chosen yet
    pick(duo, 0, d, ideas[1] as string);
    expect(nextPicker(duo.model())).toBe(1);
    const e = duo.start(0, 'cut_and_pick', ideas);
    cut(duo, 0, e, ideas[0] as string); // picker is 1, so slot 0 cuts first
    cut(duo, 1, e, ideas[1] as string);
    expect(duo.decision(e).chosenBy).toBe(1);
    expect(nextPicker(duo.model())).toBe(0);
  });

  it('is unchanged when nobody chose: a cut result, Surprise me, or a closed decision', () => {
    const { duo, ideas } = setup();
    const a = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, a, ideas[0] as string);
    cut(duo, 1, a, ideas[1] as string);
    expect(duo.decision(a).chosenBy).toBeNull();
    expect(nextPicker(duo.model())).toBe(0);
    const b = duo.start(1, 'surprise_me', ideas);
    duo.act(0, (x, m, now) => x.suggest(now, m, b, mulberry32(2)));
    duo.act(1, (x, m, now) => x.accept(now, m, b, duo.decision(b).suggestion?.idea as string));
    expect(nextPicker(duo.model())).toBe(0);
    const c = duo.start(0, 'blind_cut', ideas);
    duo.act(1, (x, m, now) => x.close(now, m, c));
    expect(nextPicker(duo.model())).toBe(0);
  });

  it('counts a hand-over choice as the recipient choosing', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'you_choose', ideas);
    pick(duo, 1, d, ideas[0] as string);
    expect(nextPicker(duo.model())).toBe(0);
    const e = duo.start(1, 'you_choose', ideas);
    pick(duo, 0, e, ideas[0] as string);
    expect(nextPicker(duo.model())).toBe(1);
  });

  it('is derived from the log: nothing about it is stored in the model', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    cut(duo, 1, d, ideas[0] as string);
    pick(duo, 0, d, ideas[1] as string);
    const model = duo.model();
    expect(Object.keys(model).sort()).toEqual([
      'decisions',
      'history',
      'historyVoid',
      'ideas',
      'labels',
      'presets',
      'reactions',
      'settings',
      'unsupported',
    ]);
    expect(nextPicker(model)).toBe(1);
  });

  it('takes the pick at a decision start from decisions finished before it started', () => {
    const { duo, ideas } = setup();
    const eat = duo.start(0, 'blind_cut', ideas);
    const doIdeas = [0, 1, 2].map((i) => duo.idea(1, 'do', `Do ${i}`));
    const doing = duo.start(1, 'blind_cut', doIdeas, 'do');
    cut(duo, 0, eat, ideas[0] as string);
    cut(duo, 1, eat, ideas[0] as string);
    pick(duo, 0, eat, ideas[1] as string);
    // The eat decision finished after the do decision started, so the do one began with the creator holding the pick.
    expect(duo.decision(doing).initialPicker).toBe(0);
    expect(nextPicker(duo.model())).toBe(1);
  });
});

describe('one partner who always passes', () => {
  for (const passer of [0, 1] as Slot[]) {
    it(`never leaves the other making every final choice over 20 decisions (partner ${passer})`, () => {
      const { duo, ideas } = setup();
      const choosers: Slot[] = [];
      for (let i = 0; i < 20; i++) {
        const d = duo.start(0, 'blind_cut', ideas);
        cut(duo, 0, d, ideas[0] as string);
        cut(duo, 1, d, ideas[0] as string);
        if (decisionView(duo.decision(d), passer).picker === passer) pass(duo, passer, d);
        const picker = duo.decision(d).picker;
        pick(duo, picker, d, ideas[1] as string);
        const done = duo.decision(d);
        expect(done.status).toBe('done');
        choosers.push(done.chosenBy as Slot);
        duo.tick(1000);
      }
      expect(new Set(choosers).size).toBe(2);
      expect(choosers.filter((c) => c === passer).length).toBeGreaterThanOrEqual(6);
    });
  }

  it('may not pass twice in a row, but may pass again after taking a turn', () => {
    const { duo, ideas } = setup();
    const run = () => {
      const d = duo.start(0, 'blind_cut', ideas);
      cut(duo, 0, d, ideas[0] as string);
      cut(duo, 1, d, ideas[0] as string);
      return d;
    };
    const d1 = run();
    pass(duo, 0, d1);
    pick(duo, 1, d1, ideas[1] as string);
    const d2 = run();
    expect(duo.decision(d2)).toMatchObject({ picker: 0, canPass: false });
    pass(duo, 0, d2);
    expect(duo.decision(d2).passedBy).toBeUndefined();
    pick(duo, 0, d2, ideas[1] as string);
    const d3 = run(); // pointer is with 1; 0 is not picker
    pick(duo, 1, d3, ideas[1] as string);
    const d4 = run();
    expect(duo.decision(d4)).toMatchObject({ picker: 0, canPass: true });
  });
});

describe('derived decisions', () => {
  it('is a pure function of the model', () => {
    const { duo, ideas } = setup();
    const d = duo.start(0, 'blind_cut', ideas);
    cut(duo, 0, d, ideas[0] as string);
    const a = deriveDecisions(duo.model(), duo.t);
    const b = deriveDecisions(duo.model(), duo.t);
    expect(
      JSON.stringify([...a.states], (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).toBe(JSON.stringify([...b.states], (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
  });
});
