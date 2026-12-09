import { describe, expect, it } from 'vitest';
import { DECISION_OP, KINDS, deriveDecisions, opKey, stateFrom, type Op } from '../src';
import { DEV_A, DEV_B, Sequencer, at, roster } from './support';

/**
 * A long history: one finished decision an hour, alternating who starts and
 * which method runs, so both the supersede check and the next picker replay
 * touch every decision. Measured on a development Mac before the fix: 17 ms at
 * 1,000 decisions, 330 ms at 5,000 and 10 to 19 s at 20,000 (quadratic).
 * After: about 35 ms at 20,000.
 */
function history(count: number): Op[] {
  const seq = new Sequencer();
  const ops: Op[] = [];
  const base = 1_800_000_000_000;
  const idea = (i: number) => opKey('d'.repeat(32), i + 1);
  for (let i = 0; i < count; i++) {
    const t = base + i * 3_600_000;
    const starter = i % 2 === 0 ? DEV_A : DEV_B;
    const other = i % 2 === 0 ? DEV_B : DEV_A;
    const options = [idea(3 * i), idea(3 * i + 1), idea(3 * i + 2)];
    const handOver = i % 2 === 0;
    ops.push(
      seq.op(starter, at(t), DECISION_OP.START, {
        kind: KINDS[i % KINDS.length],
        method: handOver ? 'you_choose' : 'blind_cut',
        conditions: {},
        options,
      }),
    );
    const d = seq.keyOfLast(starter);
    if (handOver) {
      ops.push(seq.op(other, at(t + 1000), DECISION_OP.PICK, { d, idea: options[0] }));
    } else {
      ops.push(seq.op(starter, at(t + 1000), DECISION_OP.CUT, { d, step: 0, idea: options[0] }));
      ops.push(seq.op(other, at(t + 2000), DECISION_OP.CUT, { d, step: 0, idea: options[1] }));
    }
  }
  return ops;
}

describe('deriveDecisions at scale', () => {
  it.each([1000, 5000, 20000])(
    'derives %i decisions well inside a second',
    (count) => {
      const model = stateFrom(history(count), roster);
      const now = 1_800_000_000_000 + count * 3_600_000 + 1000;
      const started = performance.now();
      const derived = deriveDecisions(model, now);
      const elapsed = performance.now() - started;
      expect(derived.order).toHaveLength(count);
      expect([...derived.states.values()].every((s) => s.status === 'done')).toBe(true);
      // The bar: 20,000 decisions (over ten years at five a day) in under a second on a CI runner.
      // It runs in tens of milliseconds, so this only trips on a return to quadratic work.
      expect(elapsed).toBeLessThan(1000);
    },
    60_000,
  );
});
