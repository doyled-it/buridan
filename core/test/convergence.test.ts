import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyOps, canonicalState, createState, stateFrom, type Op } from '../src';
import { referenceDigest, stateDigest } from './reference';
import { arrangementsArb, opSetArb, roster } from './support';

const NUM_RUNS = 300;

describe('convergence', () => {
  it('any order of the same ops gives the same state (property)', () => {
    fc.assert(
      fc.property(arrangementsArb, ([ops, orderA, orderB]) => {
        const a = canonicalState(stateFrom(orderA, roster));
        const b = canonicalState(stateFrom(orderB, roster));
        expect(b).toBe(a);
        expect(canonicalState(stateFrom(ops, roster))).toBe(a);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('duplicates anywhere change nothing (property)', () => {
    fc.assert(
      fc.property(arrangementsArb, ([ops, order, , dupIndexes]) => {
        const clean = canonicalState(stateFrom(order, roster));
        const duplicated: Op[] = [...order];
        for (const i of dupIndexes) {
          const dup = ops[i];
          if (dup) duplicated.splice((i * 7) % (duplicated.length + 1), 0, dup);
        }
        expect(canonicalState(stateFrom(duplicated, roster))).toBe(clean);
        // Applying everything a second time is also a no-op.
        const twice = stateFrom(duplicated, roster);
        applyOps(twice, duplicated, roster);
        expect(canonicalState(twice)).toBe(clean);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('two replicas that exchange ops in different orders end equal (property)', () => {
    fc.assert(
      fc.property(
        opSetArb,
        fc.array(fc.boolean(), { minLength: 60, maxLength: 60 }),
        (ops, mask) => {
          // Each replica starts with the ops its own phone wrote, then receives the rest in reverse.
          const mine = ops.filter((_, i) => mask[i % mask.length]);
          const theirs = ops.filter((_, i) => !mask[i % mask.length]);
          const one = stateFrom(mine, roster);
          applyOps(one, [...theirs].reverse(), roster);
          const two = stateFrom(theirs, roster);
          applyOps(two, mine, roster);
          expect(canonicalState(one)).toBe(canonicalState(two));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('the incremental state matches a separate naive reference (property)', () => {
    fc.assert(
      fc.property(arrangementsArb, ([ops, order]) => {
        expect(stateDigest(stateFrom(order, roster))).toEqual(referenceDigest(ops, roster));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('applying a prefix then the rest equals applying everything at once (property)', () => {
    fc.assert(
      fc.property(arrangementsArb, fc.nat(60), ([, order], cut) => {
        const split = createState();
        applyOps(split, order.slice(0, cut), roster);
        applyOps(split, order.slice(cut), roster);
        expect(canonicalState(split)).toBe(canonicalState(stateFrom(order, roster)));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
