import { describe, expect, it } from 'vitest';
import {
  DraftWriter,
  HlcClock,
  OP,
  hlcPack,
  hlcReceive,
  hlcSend,
  applyOp,
  canonicalState,
  createState,
  historyView,
  ideaView,
  lastDone,
  listIdeas,
  listLabels,
  listPresets,
  observedLabelTags,
  reactionView,
  reactionsForDrawing,
  settingView,
  stateFrom,
  type ModelState,
  type Op,
  type OpDraft,
} from '../src';
import { DEV_A, DEV_B, DEV_X, Sequencer, at, roster } from './support';

/** Two phones writing into a shared op list, for readable scenarios. */
class Pair {
  readonly seq = new Sequencer();
  readonly ops: Op[] = [];
  readonly clockA = new HlcClock();
  readonly clockB = new HlcClock();
  readonly a = new DraftWriter(this.clockA);
  readonly b = new DraftWriter(this.clockB);

  /** Writes a draft as the phone would, and lets the other phone's clock see it. */
  send(device: string, draft: OpDraft | null): string {
    if (draft === null) return '';
    this.ops.push(this.seq.op(device, draft.hlc, draft.type, draft.payload));
    (device === DEV_A ? this.clockB : this.clockA).receive(draft.hlc, 2_000_000_000_000);
    return this.seq.keyOfLast(device);
  }

  state(): ModelState {
    return stateFrom(this.ops, roster);
  }
}

describe('ideas', () => {
  it('records who added an idea from the author device, and fills defaults for the kind', () => {
    const p = new Pair();
    const id = p.send(DEV_B, p.b.ideaCreate(1000, 'do', { name: 'Hike' }));
    const view = ideaView(p.state(), id);
    expect(view?.addedBy).toBe(1);
    expect(view?.kind).toBe('do');
    expect(view?.fields).toEqual({
      name: 'Hike',
      link: null,
      notes: null,
      timeOfDay: 'any',
      dayType: 'any',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$',
    });
  });

  it('shows cook time and effort only for ideas cooked at home', () => {
    const p = new Pair();
    const cook = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Lasagne', how: 'cook' }));
    const out = p.send(DEV_A, p.a.ideaCreate(1001, 'eat', { name: 'Diner', how: 'go_out' }));
    const state = p.state();
    expect(ideaView(state, cook)?.fields).toMatchObject({
      how: 'cook',
      cookTime: '30_to_60',
      cookEffort: 'some',
    });
    expect(ideaView(state, out)?.fields).not.toHaveProperty('cookTime');
  });

  it('merges concurrent edits to different fields and settles the same field by hlc', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza', cost: '$$' }));
    p.send(DEV_A, p.a.ideaEdit(2000, id, { cost: '$$$' }));
    p.send(DEV_B, p.b.ideaEdit(3000, id, { cost: '$', cuisine: 'Italian' }));
    p.send(DEV_A, p.a.ideaEdit(1500, id, { name: 'Pizza night' }));
    const view = ideaView(p.state(), id);
    expect(view?.fields).toMatchObject({ name: 'Pizza night', cost: '$', cuisine: 'Italian' });
    expect(view?.changed['cost']?.by).toBe(1);
    expect(view?.changed['name']?.by).toBe(0);
  });

  it('breaks an exact hlc tie by device id, the same way on both phones', () => {
    const seq = new Sequencer();
    const create = seq.op(DEV_A, at(1), OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'X' } });
    const fromA = seq.op(DEV_A, at(50), OP.IDEA_EDIT, {
      idea: `${DEV_A}:1`,
      fields: { cost: '$' },
    });
    const fromB = seq.op(DEV_B, at(50), OP.IDEA_EDIT, {
      idea: `${DEV_A}:1`,
      fields: { cost: '$$$' },
    });
    for (const order of [
      [create, fromA, fromB],
      [fromB, fromA, create],
    ]) {
      expect(ideaView(stateFrom(order, roster), `${DEV_A}:1`)?.fields['cost']).toBe('$$$');
    }
  });

  it('an edit that arrives before the idea waits and then takes effect', () => {
    const seq = new Sequencer();
    const create = seq.op(DEV_A, at(10), OP.IDEA_CREATE, { kind: 'do', fields: { name: 'Walk' } });
    const edit = seq.op(DEV_B, at(20), OP.IDEA_EDIT, {
      idea: `${DEV_A}:1`,
      fields: { notes: 'bring a coat' },
    });
    const state = stateFrom([edit], roster);
    expect(ideaView(state, `${DEV_A}:1`)).toBeUndefined();
    expect(listIdeas(state)).toEqual([]);
    applyOp(state, create, roster);
    expect(ideaView(state, `${DEV_A}:1`)?.fields['notes']).toBe('bring a coat');
  });

  it('delete is a tombstone that edits do not undo, but a later restore does', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'watch', { name: 'Dune' }));
    p.send(DEV_A, p.a.ideaDelete(2000, id));
    p.send(DEV_B, p.b.ideaEdit(2500, id, { genre: 'sci-fi' }));
    let state = p.state();
    expect(ideaView(state, id)?.deleted).toBe(true);
    expect(listIdeas(state)).toHaveLength(0);
    expect(listIdeas(state, { includeDeleted: true })).toHaveLength(1);
    expect(ideaView(state, id)?.fields['genre']).toBe('sci-fi');
    p.send(DEV_B, p.b.ideaRestore(3000, id));
    state = p.state();
    expect(ideaView(state, id)?.deleted).toBe(false);
    // A concurrent delete with a later hlc still wins over the restore.
    p.send(DEV_A, p.a.ideaDelete(4000, id));
    expect(ideaView(p.state(), id)?.deleted).toBe(true);
  });

  it('keeps the kind fixed: an edit cannot change it', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pho' }));
    const state = p.state();
    const result = applyOp(
      state,
      p.seq.op(DEV_B, at(5000), OP.IDEA_EDIT, { idea: id, fields: { kind: 'do' } }),
      roster,
    );
    expect(result.status).toBe('rejected');
    expect(ideaView(state, id)?.kind).toBe('eat');
  });
});

describe('labels', () => {
  it('a remove only cancels the adds it saw: a concurrent add stays (add wins)', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'do', { name: 'Hike' }));
    const before = p.state();
    // Both phones add the label without seeing each other.
    p.send(DEV_A, p.a.labelAdd(2000, before, id, 'std:outdoors'));
    const afterA = p.state();
    p.send(DEV_B, p.b.labelAdd(2001, before, id, 'std:outdoors'));
    // A removes it having seen only its own add.
    p.send(DEV_A, p.a.labelRemove(3000, afterA, id, 'std:outdoors'));
    expect(ideaView(p.state(), id)?.labels).toEqual(['std:outdoors']);
  });

  it('a remove after seeing every add takes the label off, and a later add puts it back', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'do', { name: 'Hike' }));
    const before = p.state();
    p.send(DEV_A, p.a.labelAdd(2000, before, id, 'std:outdoors'));
    p.send(DEV_B, p.b.labelAdd(2100, before, id, 'std:outdoors'));
    p.send(DEV_B, p.b.labelRemove(3000, p.state(), id, 'std:outdoors'));
    expect(ideaView(p.state(), id)?.labels).toEqual([]);
    expect(observedLabelTags(p.state(), id, 'std:outdoors')).toEqual([]);
    p.send(DEV_A, p.a.labelAdd(4000, p.state(), id, 'std:outdoors'));
    expect(ideaView(p.state(), id)?.labels).toEqual(['std:outdoors']);
  });

  it('adding a label that is already on writes nothing, so tags never pile up', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'do', { name: 'Hike' }));
    p.send(DEV_A, p.a.labelAdd(2000, p.state(), id, 'std:outdoors'));
    for (let i = 0; i < 40; i++) {
      expect(p.a.labelAdd(3000 + i, p.state(), id, 'std:outdoors')).toBeNull();
    }
    p.send(DEV_B, p.b.labelRemove(5000, p.state(), id, 'std:outdoors'));
    expect(ideaView(p.state(), id)?.labels).toEqual([]);
  });

  it('rejects a remove that names an add by the same author from its own future', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'do', { name: 'Hike' }));
    const state = p.state();
    const future = `${DEV_A}:99`;
    const op = p.seq.op(DEV_A, at(5000), OP.LABEL_REMOVE, {
      idea: id,
      label: 'std:outdoors',
      observed: [future],
    });
    expect(applyOp(state, op, roster)).toMatchObject({ status: 'rejected' });
  });

  it('refuses a 21st label on an idea when writing locally', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'do', { name: 'Hike' }));
    const custom: string[] = [];
    for (let i = 0; i < 20; i++) {
      custom.push(p.send(DEV_A, p.a.labelCreate(1100 + i, `L${i}`)));
    }
    for (const label of custom) p.send(DEV_A, p.a.labelAdd(2000, p.state(), id, label));
    expect(ideaView(p.state(), id)?.labels).toHaveLength(20);
    expect(() => p.a.labelAdd(3000, p.state(), id, 'std:just-us')).toThrow(RangeError);
    expect(p.a.labelAdd(3000, p.state(), id, custom[0] as string)).toBeNull();
  });

  it('lists the starter labels, lets either partner rename or remove one, and keeps links when removed', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Tacos' }));
    p.send(DEV_A, p.a.labelAdd(1100, p.state(), id, 'std:date-night'));
    expect(listLabels(p.state()).map((l) => l.name)).toEqual(
      ['Alcohol', 'Date night', 'No alcohol', 'Outdoors', 'Just us', 'With friends'].sort(),
    );
    p.send(DEV_B, p.b.labelEdit(2000, 'std:date-night', { name: 'Date' }));
    expect(listLabels(p.state()).find((l) => l.id === 'std:date-night')?.name).toBe('Date');
    expect(listLabels(p.state()).find((l) => l.id === 'std:date-night')?.changed?.by).toBe(1);
    p.send(DEV_B, p.b.labelEdit(3000, 'std:date-night', { removed: true }));
    expect(listLabels(p.state()).some((l) => l.id === 'std:date-night')).toBe(false);
    expect(ideaView(p.state(), id)?.labels).toEqual([]);
    p.send(DEV_A, p.a.labelEdit(4000, 'std:date-night', { removed: false }));
    expect(ideaView(p.state(), id)?.labels).toEqual(['std:date-night']);
  });

  it('creates custom labels named by their op, hidden until created', () => {
    const p = new Pair();
    const label = p.send(DEV_B, p.b.labelCreate(1000, 'Cheap'));
    expect(listLabels(p.state()).find((l) => l.id === label)).toMatchObject({
      name: 'Cheap',
      starter: false,
    });
    const ghost = `${'e'.repeat(32)}:9`;
    const id = p.send(DEV_A, p.a.ideaCreate(1100, 'eat', { name: 'Soup' }));
    p.send(DEV_A, p.a.labelAdd(1200, p.state(), id, ghost));
    expect(ideaView(p.state(), id)?.labels).toEqual([]);
  });
});

describe('reactions', () => {
  it('an op writes only its author partner slot, whatever the payload says', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pho' }));
    p.send(DEV_B, p.b.reactionSet(2000, id, 'love'));
    const state = p.state();
    expect(reactionsForDrawing(state, id)).toEqual({ 0: null, 1: 'love' });
    // A payload that tries to name a partner is invalid, not obeyed.
    const forged = applyOp(
      state,
      p.seq.op(DEV_B, at(3000), OP.REACTION_SET, { idea: id, value: 'fine', slot: 0 }),
      roster,
    );
    expect(forged.status).toBe('rejected');
    expect(reactionsForDrawing(state, id)).toEqual({ 0: null, 1: 'love' });
  });

  it('a screen sees the viewer own reaction and only "both love", never the partner single answer', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pho' }));
    p.send(DEV_B, p.b.reactionSet(2000, id, 'not_for_me'));
    let state = p.state();
    expect(reactionView(state, id, 0)).toEqual({ mine: null, bothLove: false });
    expect(reactionView(state, id, 1)).toEqual({ mine: 'not_for_me', bothLove: false });
    p.send(DEV_B, p.b.reactionSet(3000, id, 'love'));
    p.send(DEV_A, p.a.reactionSet(3100, id, 'love'));
    state = p.state();
    expect(reactionView(state, id, 0)).toEqual({ mine: 'love', bothLove: true });
    expect(reactionView(state, id, 1)).toEqual({ mine: 'love', bothLove: true });
    p.send(DEV_B, p.b.reactionSet(4000, id, null));
    expect(reactionView(p.state(), id, 0)).toEqual({ mine: 'love', bothLove: false });
  });

  it('the view of one partner never depends on the other partner single answer, except "both love" (exhaustive)', () => {
    const values = [null, 'love', 'fine', 'not_for_me'] as const;
    for (const mine of values) {
      const seen = new Set<string>();
      for (const theirs of values) {
        const p = new Pair();
        const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pho' }));
        p.send(DEV_A, p.a.reactionSet(1500, id, mine));
        p.send(DEV_B, p.b.reactionSet(2000, id, theirs));
        const view = reactionView(p.state(), id, 0);
        expect(view.mine).toBe(mine);
        seen.add(JSON.stringify(view));
        expect(view.bothLove).toBe(mine === 'love' && theirs === 'love');
      }
      // Across all four partner answers the viewer sees at most two different screens (both love or not).
      expect(seen.size).toBe(mine === 'love' ? 2 : 1);
    }
  });
});

describe('authors and unknown ops', () => {
  it('ignores ops from a device that is not on the roster', () => {
    const seq = new Sequencer();
    const state = createState();
    const result = applyOp(
      state,
      seq.op(DEV_X, at(1), OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'Hi' } }),
      roster,
    );
    expect(result).toEqual({ status: 'ignored', reason: 'unknown_device' });
    expect(canonicalState(state)).toBe(canonicalState(createState()));
  });

  it('leaves system and later-stage type numbers to other layers', () => {
    const seq = new Sequencer();
    const state = createState();
    for (const type of [0x0001, 0x00ff, 0x8000, 0xffff]) {
      expect(applyOp(state, seq.op(DEV_A, at(1), type, {}), roster)).toEqual({
        status: 'ignored',
        reason: 'not_data_op',
      });
    }
  });

  it('keeps ops of unknown or reserved types out of the state but retains them for replay', () => {
    const seq = new Sequencer();
    const state = createState();
    const unknown = seq.op(DEV_A, at(1), 0x0170, { a: 1 });
    const priv = seq.op(DEV_B, at(2), OP.PRIVATE_FIRST, { sealed: 'x' });
    const prefs = seq.op(DEV_B, at(3), OP.CHORE_PREFS_FIRST, { x: 1 });
    for (const op of [unknown, priv, prefs]) {
      expect(applyOp(state, op, roster)).toEqual({ status: 'unsupported' });
    }
    expect([...state.unsupported.values()].map((r) => r.type).sort((x, y) => x - y)).toEqual([
      0x0170, 0x0200, 0x0400,
    ]);
    expect(listIdeas(state)).toEqual([]);
  });

  it('stores decision events per decision for the deciding module', () => {
    const seq = new Sequencer();
    const state = createState();
    const start = seq.op(DEV_A, at(1), OP.DECISION_START, { kind: 'eat' });
    const cut = seq.op(DEV_B, at(2), OP.DECISION_EVENT_FIRST, { d: `${DEV_A}:1`, idea: 'x' });
    const orphan = seq.op(DEV_B, at(3), OP.DECISION_EVENT_FIRST, { idea: 'x' });
    expect(applyOp(state, cut, roster).status).toBe('applied');
    expect(applyOp(state, start, roster).status).toBe('applied');
    expect(applyOp(state, orphan, roster).status).toBe('rejected');
    expect([...(state.decisions.get(`${DEV_A}:1`)?.keys() ?? [])].sort()).toEqual([
      `${DEV_A}:1`,
      `${DEV_B}:1`,
    ]);
  });
});

describe('history', () => {
  const entry = (idea: string, date: string, decision?: string) => ({
    idea,
    name: 'Pizza',
    kind: 'eat' as const,
    date,
    ...(decision ? { decision } : {}),
  });

  it('is newest first, filterable by kind, and survives deleting the idea', () => {
    const p = new Pair();
    const eat = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza' }));
    const hike = p.send(DEV_A, p.a.ideaCreate(1001, 'do', { name: 'Hike' }));
    p.send(DEV_A, p.a.historyAdd(2000, entry(eat, '2026-12-01')));
    p.send(DEV_B, p.b.historyAdd(2100, { ...entry(hike, '2026-12-05'), name: 'Hike', kind: 'do' }));
    p.send(DEV_A, p.a.ideaDelete(3000, eat));
    const state = p.state();
    expect(historyView(state).map((h) => h.date)).toEqual(['2026-12-05', '2026-12-01']);
    expect(historyView(state, { kind: 'eat' }).map((h) => h.name)).toEqual(['Pizza']);
  });

  it('voiding hides an entry and stops it counting for last done; the log keeps it; a later unvoid restores it', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza' }));
    const older = p.send(DEV_A, p.a.historyAdd(2000, entry(id, '2026-10-01')));
    const newer = p.send(DEV_A, p.a.historyAdd(2100, entry(id, '2026-12-01')));
    expect(lastDone(p.state(), id)).toBe('2026-12-01');
    p.send(DEV_B, p.b.historyVoid(3000, newer, true));
    let state = p.state();
    expect(lastDone(state, id)).toBe('2026-10-01');
    expect(historyView(state).map((h) => h.key)).toEqual([older]);
    expect(state.history.has(newer)).toBe(true);
    p.send(DEV_A, p.a.historyVoid(4000, newer, false));
    state = p.state();
    expect(lastDone(state, id)).toBe('2026-12-01');
  });

  it('a void that arrives before its entry still applies', () => {
    const seq = new Sequencer();
    const add = seq.op(DEV_A, at(1), OP.HISTORY_ADD, {
      idea: `${DEV_A}:9`,
      name: 'P',
      kind: 'eat',
      date: '2026-12-01',
    });
    const voidOp = seq.op(DEV_B, at(2), OP.HISTORY_VOID, { entry: `${DEV_A}:1`, voided: true });
    const state = stateFrom([voidOp, add], roster);
    expect(historyView(state)).toEqual([]);
  });

  it('shows one entry when both partners tap "We did it" for the same decision', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza' }));
    const decision = `${DEV_A}:77`;
    p.send(DEV_B, p.b.historyAdd(2100, entry(id, '2026-12-01', decision)));
    p.send(DEV_A, p.a.historyAdd(2000, entry(id, '2026-12-01', decision)));
    expect(historyView(p.state())).toHaveLength(1);
    expect(p.state().history.size).toBe(2);
  });

  it('never removes entries: applying more ops only adds to the history log', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza' }));
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      p.send(i % 2 ? DEV_A : DEV_B, p.a.historyAdd(2000 + i, entry(id, '2026-12-01')));
      p.send(DEV_A, p.a.historyVoid(3000 + i, p.seq.keyOfLast(i % 2 ? DEV_A : DEV_B), i % 2 === 0));
      const keys = new Set(p.state().history.keys());
      for (const key of seen) expect(keys.has(key)).toBe(true);
      keys.forEach((k) => seen.add(k));
    }
  });
});

describe('settings and presets', () => {
  it('uses defaults until set, then last writer wins with who and when', () => {
    const p = new Pair();
    expect(settingView(p.state(), 'defaultOptionCount').value).toBe(3);
    expect(settingView(p.state(), 'defaultMethod').value).toBe('blind_cut');
    p.send(DEV_A, p.a.settingSet(1000, 'defaultOptionCount', 5));
    p.send(DEV_B, p.b.settingSet(2000, 'defaultOptionCount', 4));
    const view = settingView(p.state(), 'defaultOptionCount');
    expect(view.value).toBe(4);
    expect(view.changed?.by).toBe(1);
  });

  it('rejects out-of-range or unknown settings', () => {
    const seq = new Sequencer();
    const state = createState();
    const bad = [
      { key: 'defaultOptionCount', value: 11 },
      { key: 'defaultOptionCount', value: 1 },
      { key: 'defaultOptionCount', value: 2.5 },
      { key: 'defaultMethod', value: 'coin_flip' },
      { key: 'ratingMode', value: 'x' },
      { key: 'freshSlot', value: 'yes' },
      { key: 'nope', value: 1 },
    ];
    for (const payload of bad) {
      expect(applyOp(state, seq.op(DEV_A, at(1), OP.SETTING_SET, payload), roster).status).toBe(
        'rejected',
      );
    }
    expect(state.settings.size).toBe(0);
  });

  it('keeps presets with per-field merge and deletion', () => {
    const p = new Pair();
    const preset = p.send(
      DEV_A,
      p.a.presetCreate(1000, 'Weeknight in', { kind: 'eat', place: 'home', costMax: '$$' }),
    );
    p.send(DEV_B, p.b.presetEdit(2000, preset, { name: 'Quiet night in' }));
    p.send(DEV_A, p.a.presetEdit(1500, preset, { conditions: { kind: 'eat', place: 'home' } }));
    const [view] = listPresets(p.state());
    expect(view).toMatchObject({
      name: 'Quiet night in',
      conditions: { kind: 'eat', place: 'home' },
    });
    p.send(DEV_A, p.a.presetEdit(3000, preset, { deleted: true }));
    expect(listPresets(p.state())).toEqual([]);
  });
});

describe('validation', () => {
  const seq = new Sequencer();
  const run = (type: number, payload: unknown) =>
    applyOp(createState(), seq.op(DEV_A, at(1), type, payload), roster).status;

  it('accepts a well-formed op of every type', () => {
    const idea = `${DEV_A}:1`;
    const good: [number, unknown][] = [
      [OP.IDEA_CREATE, { kind: 'chore', fields: { name: 'Dishes', choreEffort: 'light' } }],
      [OP.IDEA_EDIT, { idea, fields: { notes: null } }],
      [OP.IDEA_DELETE, { idea }],
      [OP.IDEA_RESTORE, { idea }],
      [OP.LABEL_ADD, { idea, label: 'std:just-us' }],
      [OP.LABEL_REMOVE, { idea, label: idea, observed: [idea] }],
      [OP.REACTION_SET, { idea, value: null }],
      [OP.LABEL_CREATE, { name: 'Cheap' }],
      [OP.LABEL_EDIT, { label: 'std:alcohol', name: 'Booze' }],
      [OP.SETTING_SET, { key: 'freshSlot', value: false }],
      [OP.PRESET_CREATE, { name: 'Out', conditions: { place: 'out', require: ['std:just-us'] } }],
      [OP.PRESET_EDIT, { preset: idea, deleted: true }],
      [OP.HISTORY_ADD, { idea, name: 'Dishes', kind: 'chore', date: '2026-02-28' }],
      [OP.HISTORY_VOID, { entry: idea, voided: true }],
      [OP.DECISION_START, { kind: 'eat' }],
      [OP.DECISION_EVENT_FIRST, { d: idea }],
    ];
    for (const [type, payload] of good)
      expect([type, run(type, payload)]).toEqual([type, 'applied']);
  });

  it('rejects malformed payloads without throwing', () => {
    const idea = `${DEV_A}:1`;
    const longName = 'x'.repeat(121);
    const bad: [number, unknown][] = [
      [OP.IDEA_CREATE, { kind: 'chore' }],
      [OP.IDEA_CREATE, { kind: 'pet', fields: { name: 'x' } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { cost: '$' } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: '   ' } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: longName } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'ok', extra: 1 } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'ok', cost: '$$$$' } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: null } }],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'ok' }, id: 'forged' }],
      [OP.IDEA_EDIT, { idea, fields: {} }],
      [OP.IDEA_EDIT, { idea: 'nope', fields: { cost: '$' } }],
      [OP.IDEA_EDIT, { idea, fields: { name: 'a\u0000b' } }],
      [OP.LABEL_ADD, { idea, label: 'std:nonexistent' }],
      [OP.LABEL_REMOVE, { idea, label: 'std:just-us', observed: 'all' }],
      [OP.LABEL_REMOVE, { idea, label: 'std:just-us', observed: Array(33).fill(idea) }],
      [OP.REACTION_SET, { idea, value: 'adore' }],
      [OP.LABEL_CREATE, { name: '' }],
      [OP.LABEL_EDIT, { label: 'std:alcohol' }],
      [OP.PRESET_CREATE, { name: 'x', conditions: { place: 'moon' } }],
      [OP.PRESET_CREATE, { name: 'x', conditions: { require: Array(21).fill('std:just-us') } }],
      [OP.HISTORY_ADD, { idea, name: 'x', kind: 'eat', date: '2026-02-30' }],
      [OP.HISTORY_ADD, { idea, name: 'x', kind: 'eat', date: '26-02-01' }],
      [OP.HISTORY_VOID, { entry: idea, voided: 'yes' }],
      [OP.DECISION_EVENT_FIRST, { x: 1 }],
      [OP.IDEA_CREATE, null],
      [OP.IDEA_CREATE, 'text'],
      [OP.IDEA_CREATE, [1, 2]],
      [OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'x'.repeat(20000) } }],
    ];
    for (const [type, payload] of bad)
      expect([type, run(type, payload)]).toEqual([type, 'rejected']);
  });

  it('never throws on arbitrary JSON-like junk and never changes state when it rejects', async () => {
    const fc = (await import('fast-check')).default;
    const types = [
      OP.IDEA_CREATE,
      OP.IDEA_EDIT,
      OP.LABEL_REMOVE,
      OP.REACTION_SET,
      OP.PRESET_CREATE,
      OP.HISTORY_ADD,
      OP.DECISION_EVENT_FIRST,
      0x0170,
      0x0200,
      0x7fff,
    ];
    fc.assert(
      fc.property(fc.constantFrom(...types), fc.anything({ maxDepth: 4 }), (type, payload) => {
        const state = createState();
        const before = canonicalState(state);
        const result = applyOp(state, seq.op(DEV_B, at(9), type, payload), roster);
        if (result.status === 'rejected') expect(canonicalState(state)).toBe(before);
      }),
      { numRuns: 500 },
    );
  });
});

describe('draft writer', () => {
  it('refuses to build an op the receiver would drop', () => {
    const w = new DraftWriter(new HlcClock());
    expect(() => w.ideaCreate(1, 'eat', { name: '' })).toThrow(RangeError);
    expect(() => w.settingSet(1, 'defaultOptionCount', 99)).toThrow(RangeError);
    expect(() =>
      w.historyAdd(1, { idea: 'bad', name: 'x', kind: 'eat', date: '2026-01-01' }),
    ).toThrow(RangeError);
  });

  it('stamps strictly increasing hlcs even when the phone clock stalls', () => {
    const w = new DraftWriter(new HlcClock());
    const a = w.ideaCreate(5000, 'eat', { name: 'A' });
    const b = w.ideaCreate(5000, 'eat', { name: 'B' });
    const c = w.ideaCreate(4000, 'eat', { name: 'C' });
    expect(b.hlc).toBeGreaterThan(a.hlc);
    expect(c.hlc).toBeGreaterThan(b.hlc);
  });
});

describe('hostile and odd input', () => {
  const seq = new Sequencer();
  const nest = (depth: number): unknown => {
    let value: unknown = 'x';
    for (let i = 0; i < depth; i++) value = [value];
    return value;
  };

  it('judges payload depth by a fixed limit, never by how much stack is left', () => {
    const idea = `${DEV_A}:1`;
    const deep = { d: idea, junk: nest(40) };
    const fine = { d: idea, junk: nest(20) };
    const run = (payload: unknown, type: number = OP.DECISION_EVENT_FIRST) =>
      applyOp(createState(), seq.op(DEV_B, at(1), type, payload), roster).status;
    expect(run(fine)).toBe('applied');
    expect(run(deep)).toBe('rejected');
    expect(run(nest(3500))).toBe('rejected');
    // Unsupported types are held to the same limits.
    expect(run(nest(40), OP.PRIVATE_FIRST)).toBe('rejected');
    expect(run({ a: 'x'.repeat(20000) }, OP.PRIVATE_FIRST)).toBe('rejected');
    // The same verdict from a much deeper call stack.
    const verdictDeep = (n: number): string => (n === 0 ? run(deep) : verdictDeep(n - 1));
    expect(verdictDeep(1500)).toBe('rejected');
    // And the accepted payload can always be turned into its canonical text.
    const state = createState();
    applyOp(state, seq.op(DEV_B, at(1), OP.DECISION_EVENT_FIRST, fine), roster);
    expect(() => canonicalState(state)).not.toThrow();
  });

  it('keeps a __proto__ key as data in the canonical form', () => {
    const d = `${DEV_A}:1`;
    const make = (x: number) =>
      stateFrom(
        [
          seq.op(
            DEV_B,
            at(1),
            OP.DECISION_EVENT_FIRST,
            JSON.parse(`{"d":"${d}","__proto__":{"x":${x}}}`),
          ),
        ],
        roster,
      );
    expect(canonicalState(make(1))).not.toBe(canonicalState(make(2)));
    expect(canonicalState(make(1))).toContain('__proto__');
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });

  it('rejects an op whose identity is malformed', () => {
    const good = { type: OP.IDEA_CREATE, payload: { kind: 'eat', fields: { name: 'x' } } };
    const cases: Op[] = [
      { ...good, device: DEV_A, counter: 1, hlc: 5 as unknown as bigint },
      { ...good, device: DEV_A, counter: 0, hlc: 5n },
      { ...good, device: DEV_A, counter: 1.5, hlc: 5n },
      { ...good, device: DEV_A, counter: 2 ** 53, hlc: 5n },
      { ...good, device: DEV_A, counter: 1, hlc: -1n },
      { ...good, device: DEV_A, counter: 1, hlc: 1n << 64n },
      { ...good, device: DEV_A.toUpperCase(), counter: 1, hlc: 5n },
    ];
    for (const op of cases) {
      const state = createState();
      const roster2 = () => 0 as const;
      expect(applyOp(state, op, roster2).status).toBe('rejected');
      expect(canonicalState(state)).toBe(canonicalState(createState()));
    }
  });

  it('counts text in characters, and refuses control, bidi and lone-surrogate characters', () => {
    const create = (fields: Record<string, unknown>) =>
      applyOp(createState(), seq.op(DEV_A, at(1), OP.IDEA_CREATE, { kind: 'eat', fields }), roster)
        .status;
    expect(create({ name: '🍕'.repeat(120) })).toBe('applied');
    expect(create({ name: '🍕'.repeat(121) })).toBe('rejected');
    expect(create({ name: 'a\u0007b' })).toBe('rejected');
    expect(create({ name: 'a\u0085b' })).toBe('rejected');
    expect(create({ name: 'evil‮gnp.exe' })).toBe('rejected');
    expect(create({ name: 'bad\ud800' })).toBe('rejected');
    expect(create({ name: 'two\nlines' })).toBe('rejected');
    expect(create({ name: 'a\u2028b' })).toBe('rejected');
    expect(create({ name: 'ok', notes: 'a\u2029b' })).toBe('rejected');
    expect(create({ name: 'ok', link: 'https:///nohost' })).toBe('rejected');
    expect(create({ name: 'ok', notes: 'two\nlines\tand a tab' })).toBe('applied');
    expect(create({ name: 'ok', link: 'https://example.com/a?b=c' })).toBe('applied');
    expect(create({ name: 'ok', link: 'http://example.com' })).toBe('applied');
    for (const link of [
      'javascript:alert(1)',
      'intent://x',
      'file:///etc/passwd',
      'example.com',
      'https://a b',
    ]) {
      expect(create({ name: 'ok', link })).toBe('rejected');
    }
  });

  it('refuses a clock value that is not a u64', () => {
    expect(() => hlcSend((1n << 64n) + 5n, 0)).toThrow(RangeError);
    expect(() => hlcSend(-1n, 0)).toThrow(RangeError);
    expect(() => new HlcClock(1n << 64n)).toThrow(RangeError);
    expect(() => hlcReceive(5n, 1n << 64n, 0)).toThrow(RangeError);
  });

  it('refuses hlc inputs outside the u64 and whole milliseconds', () => {
    expect(() => hlcSend(0n, 2 ** 50)).toThrow(RangeError);
    expect(() => hlcSend(0n, 1.5)).toThrow(RangeError);
    expect(() => hlcSend(0n, Number.NaN)).toThrow(RangeError);
    expect(() => hlcSend(0n, -1)).toThrow(RangeError);
    expect(() => hlcReceive(0n, 5n, 1.5)).toThrow(RangeError);
    const top = hlcPack(2 ** 48 - 1, 0xffff);
    expect(() => hlcSend(top, 0)).toThrow(RangeError);
    expect(hlcSend(0n, 2 ** 48 - 1)).toBeLessThan(1n << 64n);
  });
});

describe('who changed what', () => {
  it('keeps who and when for deletion, label removal and presets, and lists only fields the kind uses', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'watch', { name: 'Dune' }));
    p.send(DEV_A, p.a.ideaEdit(1100, id, { energy: 'lots' }));
    p.send(DEV_B, p.b.ideaDelete(2000, id));
    const view = ideaView(p.state(), id);
    expect(view?.deletedChanged?.by).toBe(1);
    expect(Object.keys(view?.changed ?? {})).toContain('name');
    expect(Object.keys(view?.changed ?? {})).not.toContain('energy');
    p.send(DEV_B, p.b.labelEdit(3000, 'std:alcohol', { removed: true }));
    expect(listLabels(p.state()).find((l) => l.id === 'std:alcohol')).toBeUndefined();
    p.send(DEV_A, p.a.labelEdit(3100, 'std:alcohol', { removed: false }));
    expect(listLabels(p.state()).find((l) => l.id === 'std:alcohol')?.removedChanged?.by).toBe(0);
    const preset = p.send(DEV_A, p.a.presetCreate(4000, 'Out', { place: 'out' }));
    p.send(DEV_B, p.b.presetEdit(4100, preset, { conditions: { place: 'home' } }));
    const [pv] = listPresets(p.state());
    expect(pv?.changedBy.conditions?.by).toBe(1);
    expect(pv?.changedBy.name?.by).toBe(0);
  });

  it('undoing a "We did it" both partners tapped voids both entries', () => {
    const p = new Pair();
    const id = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza' }));
    const decision = `${DEV_A}:77`;
    const entry = { idea: id, name: 'Pizza', kind: 'eat' as const, date: '2026-12-01', decision };
    const first = p.send(DEV_A, p.a.historyAdd(2000, entry));
    p.send(DEV_B, p.b.historyAdd(2100, entry));
    for (const draft of p.b.historyUndo(3000, p.state(), first)) p.send(DEV_B, draft);
    expect(historyView(p.state())).toEqual([]);
    expect(lastDone(p.state(), id)).toBeNull();
    expect(p.state().history.size).toBe(2);
    expect(p.b.historyUndo(3100, p.state(), first)).toEqual([]);
  });

  it('undo matches the view: entries for one decision are one entry, even for different ideas', () => {
    const p = new Pair();
    const a = p.send(DEV_A, p.a.ideaCreate(1000, 'eat', { name: 'Pizza' }));
    const b = p.send(DEV_A, p.a.ideaCreate(1001, 'eat', { name: 'Tacos' }));
    const decision = `${DEV_A}:77`;
    const entry = (idea: string, name: string) => ({
      idea,
      name,
      kind: 'eat' as const,
      date: '2026-12-01',
      decision,
    });
    const first = p.send(DEV_A, p.a.historyAdd(2000, entry(a, 'Pizza')));
    p.send(DEV_B, p.b.historyAdd(2100, entry(b, 'Tacos')));
    expect(historyView(p.state())).toHaveLength(1);
    for (const draft of p.a.historyUndo(3000, p.state(), first)) p.send(DEV_A, draft);
    expect(historyView(p.state())).toEqual([]);
  });
});
