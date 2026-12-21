import { OP, listIdeas, modelFromSolo } from '@buridan/core';
import type { DraftWriter, OpDraft } from '@buridan/core';
import { archiveRecord } from '../../src/runtime/archive-ended';
import { modelWith } from '../support/fake-session';

const SELF = Uint8Array.from({ length: 16 }, (_, i) => i + 1);

describe('archiveRecord: the ended copy as a solo record', () => {
  it('writes every live idea as an ideaCreate by this device, counters 1..n, oldest first', async () => {
    const model = modelWith((w) => [
      w.ideaCreate(1_000, 'eat', { name: 'Ramen', notes: 'the corner place' }),
      w.ideaCreate(2_000, 'watch', { name: 'Dune' }),
      w.ideaCreate(3_000, 'eat', { name: 'Tacos' }),
    ]);
    const rec = await archiveRecord(model, SELF, 5_000);
    expect(rec.deviceId).toEqual(SELF);
    expect(rec.sealedInto).toBeUndefined();
    expect(rec.localCounter).toBe(3n);
    expect(rec.ops.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
    expect(rec.ops.every((o) => o.opType === OP.IDEA_CREATE)).toBe(true);
    const names = rec.ops.map(
      (o) => (JSON.parse(o.payload) as { fields: { name: string } }).fields.name,
    );
    expect(names).toEqual(['Ramen', 'Dune', 'Tacos']);
    expect(rec.hlc).toBe(rec.ops[2]?.hlc);
    // The record reads back as a model with the same ideas, newest first in the list.
    const back = modelFromSolo(rec, SELF).model;
    expect(
      listIdeas(back)
        .map((i) => i.fields['name'])
        .sort(),
    ).toEqual(['Dune', 'Ramen', 'Tacos']);
  });

  it('leaves out deleted ideas and carries no reaction, label or other op', async () => {
    const base = (w: DraftWriter): OpDraft[] => [
      w.ideaCreate(1_000, 'eat', { name: 'Keep' }),
      w.ideaCreate(2_000, 'eat', { name: 'Gone' }),
    ];
    const ids = listIdeas(modelWith(base)).map((i) => i.id);
    const [first, second] = ids;
    if (first === undefined || second === undefined) throw new Error('no ids');
    const model = modelWith((w) => [
      ...base(w),
      w.ideaDelete(3_000, first),
      w.reactionSet(4_000, second, 'love'),
      w.labelCreate(5_000, 'date night'),
    ]);
    expect(listIdeas(model)).toHaveLength(1);
    const rec = await archiveRecord(model, SELF, 9_000);
    expect(rec.ops).toHaveLength(1);
    expect(rec.ops[0]?.opType).toBe(OP.IDEA_CREATE);
    expect(rec.ops[0]?.payload).not.toContain('love');
    expect(rec.ops[0]?.payload).not.toContain('date night');
  });

  it('an empty copy gives an empty, unsealed record (it still replaces a sealed one)', async () => {
    const rec = await archiveRecord(
      modelWith(() => []),
      SELF,
      1,
    );
    expect(rec).toEqual({ deviceId: SELF, localCounter: 0n, hlc: 0n, ops: [] });
  });

  it('keeps two ideas with the same name (no duplicate rule inside one list)', async () => {
    const model = modelWith((w) => [
      w.ideaCreate(1_000, 'eat', { name: 'Pizza' }),
      w.ideaCreate(2_000, 'eat', { name: 'Pizza' }),
    ]);
    expect((await archiveRecord(model, SELF, 3_000)).ops).toHaveLength(2);
  });

  it('never keeps the caller device id buffer', async () => {
    const id = SELF.slice();
    const rec = await archiveRecord(
      modelWith((w) => [w.ideaCreate(1, 'eat', { name: 'A' })]),
      id,
      2,
    );
    id.fill(0);
    expect(rec.deviceId).toEqual(SELF);
  });
});
