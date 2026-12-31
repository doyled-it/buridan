import {
  DraftWriter,
  HlcClock,
  OP,
  applyOp,
  createState,
  listIdeas,
  opKey,
  parseOp,
  reactionView,
} from '@buridan/core';
import type { FieldName, FieldValue, Kind, ModelState, Op, OpDraft, Roster } from '@buridan/core';
import { CHUNK, buildDraft, planAddAll } from '../../src/pairing/add-all';
import type { AddAllItem } from '../../src/pairing/add-all';
import { SELF_DEVICE } from '../support/fake-session';

const ROSTER: Roster = (device) => (device === SELF_DEVICE ? 0 : undefined);
const NONE: ReadonlySet<string> = new Set();
const KEEP = { skipDuplicates: false };
const SKIP = { skipDuplicates: true };

/** A model built op by op as the self device, with the same ids a fake session would give. */
class Builder {
  readonly model: ModelState = createState();
  readonly writer = new DraftWriter(new HlcClock(0n));
  private counter = 0;
  private ms = 1_000;

  apply(draft: OpDraft): string {
    this.counter += 1;
    const op: Op = {
      device: SELF_DEVICE,
      counter: this.counter,
      hlc: draft.hlc,
      type: draft.type,
      payload: draft.payload,
    };
    const out = applyOp(this.model, op, ROSTER);
    if (out.status !== 'applied') throw new Error(`not applied: ${JSON.stringify(out)}`);
    return opKey(SELF_DEVICE, this.counter);
  }

  idea(kind: Kind, name: string, fields: Partial<Record<FieldName, FieldValue>> = {}): string {
    this.ms += 1;
    return this.apply(this.writer.ideaCreate(this.ms, kind, { name, ...fields }));
  }

  remove(id: string): void {
    this.ms += 1;
    this.apply(this.writer.ideaDelete(this.ms, id));
  }

  /** Copies what a plan says to add into this model, as the write path would. */
  addAll(items: readonly AddAllItem[]): void {
    for (const item of items) {
      this.ms += 1;
      this.apply(buildDraft(this.writer, this.ms, item));
    }
  }
}

function names(model: ModelState): string[] {
  return listIdeas(model).map((v) => `${v.kind}:${v.fields['name']}`);
}

describe('planAddAll', () => {
  it('plans every live earlier idea once', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos', { cuisine: 'Mexican' });
    earlier.idea('watch', 'Heat');
    earlier.idea('do', 'Hike');
    const plan = planAddAll(earlier.model, createState(), NONE, KEEP);
    expect(plan.toAdd).toHaveLength(3);
    expect(new Set(plan.toAdd.map((i) => i.earlierId)).size).toBe(3);
    expect(plan.duplicates).toBe(0);
    expect(plan.alreadyAdded).toBe(0);
    expect(plan.skipped).toBe(0);
    const tacos = plan.toAdd.find((i) => i.fields.name === 'Tacos');
    expect(tacos).toMatchObject({ kind: 'eat', fields: { name: 'Tacos', cuisine: 'Mexican' } });
  });

  it('a duplicate by kind and exact name is counted in duplicates and left out of toAdd only when skipDuplicates is true', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos');
    earlier.idea('eat', 'Pho');
    const current = new Builder();
    current.idea('eat', 'Tacos');
    const skip = planAddAll(earlier.model, current.model, NONE, SKIP);
    expect(skip.duplicates).toBe(1);
    expect(skip.toAdd.map((i) => i.fields.name)).toEqual(['Pho']);
    const keep = planAddAll(earlier.model, current.model, NONE, KEEP);
    expect(keep.duplicates).toBe(1);
  });

  it('with skipDuplicates false the duplicates are added', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos');
    const current = new Builder();
    current.idea('eat', 'Tacos');
    const plan = planAddAll(earlier.model, current.model, NONE, KEEP);
    expect(plan.toAdd.map((i) => i.fields.name)).toEqual(['Tacos']);
    expect(plan.duplicates).toBe(1);
  });

  it('the same name with a different kind is added', () => {
    const earlier = new Builder();
    earlier.idea('watch', 'Dinner');
    const current = new Builder();
    current.idea('eat', 'Dinner');
    const plan = planAddAll(earlier.model, current.model, NONE, SKIP);
    expect(plan.toAdd).toHaveLength(1);
    expect(plan.duplicates).toBe(0);
  });

  it('a duplicate needs the exact name: case and spaces differ', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'tacos');
    earlier.idea('eat', 'Tacos ');
    const current = new Builder();
    current.idea('eat', 'Tacos');
    const plan = planAddAll(earlier.model, current.model, NONE, SKIP);
    expect(plan.toAdd).toHaveLength(2);
    expect(plan.duplicates).toBe(0);
  });

  it('a deleted idea in the current list is not a duplicate', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos');
    const current = new Builder();
    current.remove(current.idea('eat', 'Tacos'));
    const plan = planAddAll(earlier.model, current.model, NONE, SKIP);
    expect(plan.toAdd).toHaveLength(1);
    expect(plan.duplicates).toBe(0);
  });

  it('ids in added are skipped', () => {
    const earlier = new Builder();
    const a = earlier.idea('eat', 'Tacos');
    const b = earlier.idea('eat', 'Pho');
    const plan = planAddAll(earlier.model, createState(), new Set([a]), KEEP);
    expect(plan.toAdd.map((i) => i.earlierId)).toEqual([b]);
    expect(plan.alreadyAdded).toBe(1);
    expect(plan.duplicates).toBe(0);
  });

  it('an id in added that is also a duplicate counts once, as alreadyAdded', () => {
    const earlier = new Builder();
    const a = earlier.idea('eat', 'Tacos');
    const current = new Builder();
    current.idea('eat', 'Tacos');
    const plan = planAddAll(earlier.model, current.model, new Set([a]), SKIP);
    expect(plan.alreadyAdded).toBe(1);
    expect(plan.duplicates).toBe(0);
    expect(plan.toAdd).toEqual([]);
  });

  it('deleted earlier ideas are ignored', () => {
    const earlier = new Builder();
    earlier.remove(earlier.idea('eat', 'Gone'));
    earlier.idea('eat', 'Here');
    const plan = planAddAll(earlier.model, createState(), NONE, KEEP);
    expect(plan.toAdd.map((i) => i.fields.name)).toEqual(['Here']);
    expect(plan.duplicates).toBe(0);
    expect(plan.alreadyAdded).toBe(0);
  });

  it('running the plan twice against the updated current list with skipDuplicates true adds nothing', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos');
    earlier.idea('watch', 'Heat');
    earlier.idea('do', 'Hike');
    const current = new Builder();
    current.idea('eat', 'Pho');
    const first = planAddAll(earlier.model, current.model, NONE, SKIP);
    expect(first.toAdd).toHaveLength(3);
    current.addAll(first.toAdd);
    // A crash before `added` was saved: the second run knows nothing but the current list.
    const second = planAddAll(earlier.model, current.model, NONE, SKIP);
    expect(second.toAdd).toEqual([]);
    expect(second.duplicates).toBe(3);
    // With `added` saved as well, nothing is left and nothing is a duplicate.
    const added = new Set(first.toAdd.map((i) => i.earlierId));
    const third = planAddAll(earlier.model, current.model, added, SKIP);
    expect(third.toAdd).toEqual([]);
    expect(third.alreadyAdded).toBe(3);
    expect(listIdeas(current.model)).toHaveLength(4);
  });

  it('resuming after a halfway kill adds only the rest', () => {
    const earlier = new Builder();
    for (let i = 0; i < 6; i += 1) earlier.idea('eat', `Idea ${i}`);
    const current = new Builder();
    const plan = planAddAll(earlier.model, current.model, NONE, SKIP);
    const firstHalf = plan.toAdd.slice(0, 3);
    current.addAll(firstHalf);
    const added = new Set(firstHalf.map((i) => i.earlierId));
    const rest = planAddAll(earlier.model, current.model, added, SKIP);
    expect(rest.toAdd).toHaveLength(3);
    current.addAll(rest.toAdd);
    expect(names(current.model).sort()).toEqual(names(earlier.model).sort());
  });

  it('order: copies are written oldest first, so the shared list shows them newest first as before', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'First');
    earlier.idea('watch', 'Second');
    earlier.idea('do', 'Third');
    const current = new Builder();
    current.idea('eat', 'Already here');
    const plan = planAddAll(earlier.model, current.model, NONE, KEEP);
    expect(plan.toAdd.map((i) => i.fields.name)).toEqual(['First', 'Second', 'Third']);
    current.addAll(plan.toAdd);
    // The list screens show newest first (the reverse of listIdeas): Third, Second, First.
    expect(names(current.model).slice(1)).toEqual(['eat:First', 'watch:Second', 'do:Third']);
  });

  it('a 2000 idea earlier list plans in under 200 ms', () => {
    const earlier = new Builder();
    for (let i = 0; i < 2000; i += 1) {
      earlier.idea(['eat', 'do', 'watch', 'chore'][i % 4] as Kind, `Idea number ${i}`, {
        notes: `Some notes for idea ${i}`,
      });
    }
    const current = new Builder();
    for (let i = 0; i < 100; i += 1) current.idea('eat', `Idea number ${i * 4}`);
    const t0 = performance.now();
    const plan = planAddAll(earlier.model, current.model, NONE, SKIP);
    const ms = performance.now() - t0;
    expect(plan.toAdd).toHaveLength(1900);
    expect(plan.duplicates).toBe(100);
    expect(ms).toBeLessThan(200);
  });

  it('every built draft parses with parseOp', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos', { how: 'cook', cookTime: 'under_30', cuisine: 'Mexican' });
    earlier.idea('watch', 'Heat', {
      format: 'movie',
      genre: 'Crime',
      link: 'https://example.com/x',
    });
    earlier.idea('do', 'Hike', { energy: 'lots', place: 'out', notes: 'Bring water' });
    earlier.idea('chore', 'Gutters', { choreEffort: 'heavy' });
    const plan = planAddAll(earlier.model, createState(), NONE, KEEP);
    expect(plan.toAdd).toHaveLength(4);
    const w = new DraftWriter(new HlcClock(0n));
    for (const item of plan.toAdd) {
      const draft = buildDraft(w, 5_000, item);
      expect(draft.type).toBe(OP.IDEA_CREATE);
      expect(parseOp(draft.type, draft.payload).ok).toBe(true);
    }
  });

  it('copies the kind specific fields so the view matches the original', () => {
    const earlier = new Builder();
    earlier.idea('eat', 'Tacos', {
      how: 'cook',
      cookTime: 'under_30',
      cuisine: 'Mexican',
      cost: '$',
    });
    earlier.idea('watch', 'Heat', { format: 'show', genre: 'Crime' });
    const current = new Builder();
    current.addAll(planAddAll(earlier.model, current.model, NONE, KEEP).toAdd);
    const a = listIdeas(earlier.model).map((v) => [v.kind, v.fields]);
    const b = listIdeas(current.model).map((v) => [v.kind, v.fields]);
    expect(b).toEqual(a);
  });

  it('labels and reactions of earlier ideas are not copied', () => {
    const earlier = new Builder();
    const id = earlier.idea('eat', 'Tacos');
    earlier.apply(earlier.writer.labelAdd(2_000, earlier.model, id, 'std:outdoors') as OpDraft);
    earlier.apply(earlier.writer.reactionSet(2_001, id, 'love'));
    expect(listIdeas(earlier.model)[0]?.labels).toEqual(['std:outdoors']);
    const plan = planAddAll(earlier.model, createState(), NONE, KEEP);
    expect(plan.toAdd).toHaveLength(1);
    const item = plan.toAdd[0] as AddAllItem;
    expect(Object.keys(item).sort()).toEqual(['earlierId', 'fields', 'kind']);
    expect(Object.keys(item.fields)).toEqual(['name']);
    const current = new Builder();
    current.addAll(plan.toAdd);
    expect(listIdeas(current.model)[0]?.labels).toEqual([]);
    expect(reactionView(current.model, listIdeas(current.model)[0]?.id ?? '', 0).mine).toBeNull();
    expect(JSON.stringify(plan)).not.toMatch(/love|outdoors|reaction|label/i);
  });

  // The model only ever holds values core accepted, so these two tests reach into a record to
  // stand in for a value a later core would refuse.
  function setField(model: ModelState, id: string, field: string, value: FieldValue): void {
    const rec = model.ideas.get(id) as unknown as {
      fields: Map<string, { value: FieldValue; at: unknown }>;
    };
    const reg = rec.fields.get(field) as { value: FieldValue; at: unknown };
    rec.fields.set(field, { ...reg, value });
  }

  it('a name the data model cannot keep leaves the idea out and counts it in skipped', () => {
    const b = new Builder();
    const long = b.idea('eat', 'Too long');
    const blank = b.idea('eat', 'Blank');
    b.idea('eat', 'Fine');
    setField(b.model, long, 'name', 'x'.repeat(500));
    setField(b.model, blank, 'name', '   ');
    const plan = planAddAll(b.model, createState(), NONE, KEEP);
    expect(plan.toAdd.map((i) => i.fields.name)).toEqual(['Fine']);
    expect(plan.skipped).toBe(2);
  });

  it('a field over its limit is dropped, not truncated, and the name is kept', () => {
    const b = new Builder();
    const id = b.idea('eat', 'Tacos', { cuisine: 'Mexican' });
    setField(b.model, id, 'cuisine', 'c'.repeat(200));
    const plan = planAddAll(b.model, createState(), NONE, KEEP);
    expect(plan.skipped).toBe(0);
    expect(plan.toAdd).toHaveLength(1);
    expect(plan.toAdd[0]?.fields).toEqual({ name: 'Tacos' });
  });

  it('CHUNK is 25', () => {
    expect(CHUNK).toBe(25);
  });
});
