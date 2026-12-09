import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DECISION_OP,
  DecisionDrafts,
  HlcClock,
  KINDS,
  QUIET_CLOSE_MS,
  deriveDecisions,
  nextPicker,
  opKey,
  stateFrom,
  type Op,
} from '../src';
import { DEV_A, DEV_B, Sequencer, at, roster } from './support';

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
const fake = (i: number) => opKey('d'.repeat(32), i + 1);

/**
 * Decisions written on two phones that had not yet seen each other, as raw ops
 * with chosen times. Nothing here adopts the other phone's clock.
 */
describe('decisions started offline on both phones', () => {
  function offline() {
    const seq = new Sequencer();
    const ops: Op[] = [];
    // Phone 0 starts an eat decision; an hour later phone 1, which never saw it, starts another and finishes it.
    ops.push(
      seq.op(DEV_A, at(T0), DECISION_OP.START, {
        kind: 'eat',
        method: 'blind_cut',
        conditions: {},
        options: [fake(0), fake(1), fake(2)],
      }),
    );
    const first = seq.keyOfLast(DEV_A);
    ops.push(
      seq.op(DEV_B, at(T0 + HOUR), DECISION_OP.START, {
        kind: 'eat',
        method: 'you_choose',
        conditions: {},
        options: [fake(3), fake(4)],
      }),
    );
    const second = seq.keyOfLast(DEV_B);
    ops.push(seq.op(DEV_A, at(T0 + HOUR + 1000), DECISION_OP.PICK, { d: second, idea: fake(3) }));
    return { ops, first, second };
  }

  it('supersede the later one at every time of reading, and the pointer does not move back', () => {
    const { ops, first, second } = offline();
    const model = stateFrom(ops, roster);
    const nows = [
      T0 + 2 * HOUR,
      T0 + QUIET_CLOSE_MS - 1,
      T0 + QUIET_CLOSE_MS + HOUR,
      T0 + 48 * HOUR,
    ];
    for (const now of nows) {
      const derived = deriveDecisions(model, now);
      expect(derived.states.get(second)).toMatchObject({
        status: 'closed',
        closedReason: 'superseded',
      });
      expect(derived.states.get(first)?.status).toBe(
        now >= T0 + QUIET_CLOSE_MS ? 'closed' : 'open',
      );
      expect(derived.nextPicker).toBe(0);
    }
    expect(nextPicker(model)).toBe(0);
  });

  const planArb = fc.array(
    fc.record({
      gap: fc.constantFrom(500, 60_000, HOUR, 20 * HOUR, 25 * HOUR),
      starter: fc.constantFrom(0, 1),
      kind: fc.constantFrom(0, 1),
      method: fc.constantFrom('you_choose', 'blind_cut', 'cut_and_pick', 'surprise_me'),
      close: fc.boolean(),
      delay: fc.constantFrom(1000, HOUR, 26 * HOUR),
    }),
    { minLength: 1, maxLength: 20 },
  );

  it('what is superseded or done, and who picks next, does not depend on when it is read (property)', () => {
    fc.assert(
      fc.property(planArb, (plan) => {
        const seq = new Sequencer();
        const ops: Op[] = [];
        let t = T0;
        plan.forEach((p, i) => {
          t += p.gap;
          const st = p.starter === 0 ? DEV_A : DEV_B;
          const ot = p.starter === 0 ? DEV_B : DEV_A;
          const o = [fake(3 * i), fake(3 * i + 1), fake(3 * i + 2)];
          ops.push(
            seq.op(st, at(t), DECISION_OP.START, {
              kind: KINDS[p.kind],
              method: p.method,
              conditions: {},
              options: o,
            }),
          );
          const d = seq.keyOfLast(st);
          const u = t + p.delay;
          if (p.close) ops.push(seq.op(ot, at(u), DECISION_OP.CLOSE, { d }));
          else {
            ops.push(seq.op(st, at(u), DECISION_OP.CUT, { d, step: 0, idea: o[0] }));
            ops.push(seq.op(ot, at(u + 1), DECISION_OP.CUT, { d, step: 0, idea: o[1] }));
            ops.push(seq.op(ot, at(u + 2), DECISION_OP.PICK, { d, idea: o[0] }));
            ops.push(seq.op(st, at(u + 3), DECISION_OP.SUGGEST, { d, idea: o[1] }));
            ops.push(seq.op(ot, at(u + 4), DECISION_OP.ACCEPT, { d, idea: o[1] }));
          }
        });
        const model = stateFrom(ops, roster);
        const view = (now: number) => {
          const derived = deriveDecisions(model, now);
          return {
            superseded: [...derived.states]
              .filter(([, s]) => s.closedReason === 'superseded')
              .map(([id]) => id),
            answers: [...derived.states]
              .filter(([, s]) => s.status === 'done')
              .map(([id, s]) => [id, s.answer, s.chosenBy]),
            next: derived.nextPicker,
          };
        };
        const early = view(t + 1000);
        for (const later of [t + HOUR, t + 30 * HOUR, t + 500 * HOUR]) {
          const l = view(later);
          expect(l.superseded).toEqual(early.superseded);
          expect(l.answers).toEqual(early.answers);
          expect(l.next).toBe(early.next);
        }
        expect(nextPicker(model)).toBe(early.next);
      }),
      { numRuns: 400 },
    );
  });
});

describe('DecisionDrafts.start', () => {
  const drafts = new DecisionDrafts(new HlcClock());
  const ok = {
    kind: 'eat',
    method: 'blind_cut',
    conditions: {},
    options: [fake(0), fake(1)],
  } as const;

  it('writes a well formed start', () => {
    expect(() => drafts.start(T0, { ...ok, options: [...ok.options] })).not.toThrow();
  });

  it('refuses a start every phone would ignore', () => {
    expect(() => drafts.start(T0, { ...ok, options: [] })).toThrow(RangeError);
    expect(() => drafts.start(T0, { ...ok, options: [fake(0), fake(0)] })).toThrow(RangeError);
    expect(() =>
      drafts.start(T0, { ...ok, options: Array.from({ length: 11 }, (_, i) => fake(i)) }),
    ).toThrow(RangeError);
    expect(() => drafts.start(T0, { ...ok, options: ['nope'] })).toThrow(RangeError);
  });
});
