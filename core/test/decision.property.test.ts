import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DECISION_OP,
  canonicalJson,
  decisionView,
  deriveDecisions,
  mulberry32,
  nextPicker,
  otherSlot,
  randomInt,
  stateFrom,
  type Method,
  type Rng,
  type Slot,
} from '../src';
import { Duo } from './duo';
import { roster } from './support';

const METHODS: Method[] = ['blind_cut', 'cut_and_pick', 'surprise_me', 'you_choose'];

/** Writes a move straight into the log, legal or not, as a confused or slow phone might. */
function junk(duo: Duo, rng: Rng, d: string, options: string[]): void {
  const slot = randomInt(rng, 2) as Slot;
  const idea = options[randomInt(rng, options.length)] as string;
  const types = [
    DECISION_OP.CUT,
    DECISION_OP.PICK,
    DECISION_OP.PASS,
    DECISION_OP.SWAP_REQUEST,
    DECISION_OP.SWAP_ACCEPT,
    DECISION_OP.SUGGEST,
    DECISION_OP.ACCEPT,
    DECISION_OP.REJECT,
    DECISION_OP.CLOSE,
  ];
  const type = types[randomInt(rng, types.length)] as number;
  const payload: Record<string, unknown> = { d };
  if (
    [
      DECISION_OP.CUT,
      DECISION_OP.PICK,
      DECISION_OP.SUGGEST,
      DECISION_OP.ACCEPT,
      DECISION_OP.REJECT,
    ].includes(type as never)
  ) {
    payload['idea'] = idea;
  }
  if (type === DECISION_OP.CUT) payload['step'] = randomInt(rng, 3);
  // Never write a close here: that is a legal way to end a decision and is covered elsewhere.
  if (type === DECISION_OP.CLOSE) return;
  duo.send(slot, { type, payload, hlc: duo.clocks[slot].send(duo.tick()) });
}

/** Plays one decision to the end with random legal moves, with junk mixed in. Returns the id. */
function play(duo: Duo, rng: Rng, method: Method, n: number, kind: 'eat' | 'do' = 'eat'): string {
  const ideas = Array.from({ length: n }, (_, i) =>
    duo.idea((i % 2) as Slot, kind, `${kind}${i}${randomInt(rng, 1e6)}`),
  );
  const starter = randomInt(rng, 2) as Slot;
  const d = duo.start(starter, method, ideas, kind);
  for (let step = 0; step < 60; step++) {
    if (rng.next() < 0.3) junk(duo, rng, d, ideas);
    const s = duo.decision(d);
    if (s.status !== 'open') break;
    const view = decisionView(s, 0);
    const slot = view.waitingOn[randomInt(rng, view.waitingOn.length)] as Slot;
    const remaining = s.remaining.length > 0 ? s.remaining : s.options;
    const some = () => remaining[randomInt(rng, remaining.length)] as string;
    switch (s.phase) {
      case 'cutting':
      case 'cut_turn':
        duo.act(slot, (x, m, now) => x.cut(now, m, d, some()));
        break;
      case 'picking':
        if (rng.next() < 0.3) duo.act(slot, (x, m, now) => x.pass(now, m, d));
        else if (rng.next() < 0.2)
          duo.act(otherSlot(slot), (x, m, now) => x.swapRequest(now, m, d));
        duo.act(duo.decision(d).picker, (x, m, now) => x.pick(now, m, d, some()));
        break;
      case 'handed':
        duo.act(slot, (x, m, now) => x.pick(now, m, d, some()));
        break;
      case 'suggesting':
        duo.act(slot, (x, m, now) => x.suggest(now, m, d, rng));
        break;
      case 'suggested':
        if (rng.next() < 0.5)
          duo.act(slot, (x, m, now) => x.accept(now, m, d, s.suggestion?.idea as string));
        else duo.act(slot, (x, m, now) => x.reject(now, m, d, s.suggestion?.idea as string));
        break;
      default:
        break;
    }
    if (rng.next() < 0.2 && duo.decision(d).phase === 'cutting') {
      // The first picker may ask for a swap or pass early; either must be harmless.
      junk(duo, rng, d, ideas);
    }
  }
  return d;
}

const seedArb = fc.integer({ min: 0, max: 2 ** 31 });

describe('decision engine (properties)', () => {
  it('every method ends with an answer from its own options, or runs out of options (Surprise me)', () => {
    fc.assert(
      fc.property(
        seedArb,
        fc.constantFrom(...METHODS),
        fc.integer({ min: 1, max: 10 }),
        (seed, method, n) => {
          const duo = new Duo();
          const d = play(duo, mulberry32(seed), method, n);
          const s = duo.decision(d);
          expect(['done', 'closed']).toContain(s.status);
          if (s.status === 'done') {
            expect(s.options).toContain(s.answer);
            if (method === 'blind_cut' || method === 'cut_and_pick') {
              expect(s.remaining).toContain(s.answer);
            }
            // Nobody chose exactly when the answer came from the cuts or the dice.
            const picked = s.chosenBy !== null && s.chosenBy !== undefined;
            if (method === 'surprise_me' || n === 1) expect(picked).toBe(false);
            if (method === 'you_choose' && n > 1) expect(s.chosenBy).toBe(otherSlot(s.startedBy));
            if (method === 'cut_and_pick' && n > 1) expect(s.chosenBy).toBe(s.picker);
            if (method === 'blind_cut' && n > 1) expect(picked).toBe(s.remaining.length > 1);
          } else {
            expect(s.closedReason).toBe('exhausted');
            expect(method).toBe('surprise_me');
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('blind cut with 3 options: different cuts decide without a picker, the same cut needs the picker', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 }), (a, b) => {
        const duo = new Duo();
        const ideas = [0, 1, 2].map((i) => duo.idea((i % 2) as Slot, 'eat', `I${i}`));
        const d = duo.start(0, 'blind_cut', ideas);
        duo.act(0, (x, m, now) => x.cut(now, m, d, ideas[a] as string));
        duo.act(1, (x, m, now) => x.cut(now, m, d, ideas[b] as string));
        const s = duo.decision(d);
        if (a !== b) {
          expect(s).toMatchObject({ status: 'done', chosenBy: null });
          expect(s.answer).toBe(ideas.find((_, i) => i !== a && i !== b));
        } else {
          expect(s).toMatchObject({ status: 'open', phase: 'picking' });
          expect(s.remaining).toEqual(ideas.filter((_, i) => i !== a));
        }
      }),
    );
  });

  it('the picker is always consistent with at most one pass or one swap', () => {
    fc.assert(
      fc.property(
        seedArb,
        fc.constantFrom('blind_cut', 'cut_and_pick') as fc.Arbitrary<Method>,
        (seed, method) => {
          const rng = mulberry32(seed);
          const duo = new Duo();
          const ideas = [0, 1, 2, 3].map((i) => duo.idea((i % 2) as Slot, 'eat', `I${i}`));
          const d = duo.start(0, method, ideas);
          for (let i = 0; i < 25; i++) junk(duo, rng, d, ideas);
          const s = duo.decision(d);
          expect(s.passedBy !== undefined && s.swapped).toBe(false);
          const moved = s.passedBy !== undefined || s.swapped;
          expect(s.picker).toBe(moved ? otherSlot(s.initialPicker) : s.initialPicker);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('what a viewer sees mid-round does not depend on the partner open cut (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 8 }),
        fc.nat(7),
        fc.nat(7),
        fc.constantFrom(0, 1) as fc.Arbitrary<Slot>,
        (n, x, y, viewer) => {
          const render = (pick: number) => {
            const duo = new Duo();
            const ideas = Array.from({ length: n }, (_, i) =>
              duo.idea((i % 2) as Slot, 'eat', `I${i}`),
            );
            const d = duo.start(0, 'blind_cut', ideas);
            duo.act(otherSlot(viewer), (f, m, now) => f.cut(now, m, d, ideas[pick % n] as string));
            return JSON.stringify(decisionView(duo.decision(d), viewer));
          };
          expect(render(x)).toBe(render(y));
        },
      ),
    );
  });

  it('any order and any duplicates of the same log give the same decisions and next picker (property)', () => {
    fc.assert(
      fc.property(
        seedArb,
        fc.array(fc.constantFrom(...METHODS), { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 1, max: 10 }),
        fc.integer(),
        (seed, methods, n, shuffleSeed) => {
          const rng = mulberry32(seed);
          const duo = new Duo();
          methods.forEach((method, i) => play(duo, rng, method, n, i % 2 === 0 ? 'eat' : 'do'));
          const baseline = stateFrom(duo.ops, roster);
          const now = duo.t;
          const reference = deriveDecisions(baseline, now);
          const shuffleRng = mulberry32(shuffleSeed);
          const scrambled = [...duo.ops, ...duo.ops.filter(() => shuffleRng.next() < 0.3)];
          for (let i = scrambled.length - 1; i > 0; i--) {
            const j = randomInt(shuffleRng, i + 1);
            [scrambled[i], scrambled[j]] = [scrambled[j]!, scrambled[i]!];
          }
          const again = deriveDecisions(stateFrom(scrambled, roster), now);
          expect(canonicalJson([...again.states])).toBe(canonicalJson([...reference.states]));
          expect(again.nextPicker).toBe(reference.nextPicker);
          expect(nextPicker(stateFrom(scrambled, roster))).toBe(nextPicker(baseline));
        },
      ),
      { numRuns: 120 },
    );
  });

  it('a decision that is closed, done or superseded never changes again', () => {
    fc.assert(
      fc.property(seedArb, fc.constantFrom(...METHODS), (seed, method) => {
        const rng = mulberry32(seed);
        const duo = new Duo();
        const d = play(duo, rng, method, 5);
        const before = canonicalJson(duo.decision(d));
        for (let i = 0; i < 15; i++) junk(duo, rng, d, duo.decision(d).options);
        expect(canonicalJson(duo.decision(d))).toBe(before);
      }),
      { numRuns: 80 },
    );
  });
});
