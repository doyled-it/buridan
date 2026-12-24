import { OP, ideaView, listIdeas, listLabels, opKey, reactionView } from '@buridan/core';
import type { FieldName, FieldValue, IdeaView, Kind, OpDraft } from '@buridan/core';
import type { SavePlan } from '../../src/ideas/form-model';
import { createReactionOverlay } from '../../src/ideas/reaction-model';
import { adaptSession } from '../../src/ideas/session';
import type { IdeasSession } from '../../src/ideas/session';
import {
  changeKind,
  confirmSaved,
  createLabel,
  deleteIdea,
  removeLabel,
  renameLabel,
  restoreIdea,
  saveIdea,
  setReaction,
  undoChangeKind,
} from '../../src/ideas/write-flow';
import { PARTNER_DEVICE, SELF_DEVICE, createFakeSession } from '../support/fake-session';
import type { FakeOptions, FakeSession } from '../support/fake-session';

function setup(o?: FakeOptions): { fake: FakeSession; s: IdeasSession } {
  const fake = createFakeSession(o);
  return { fake, s: adaptSession(fake) };
}

const selfId = (counter: number): string => opKey(SELF_DEVICE, counter);
const types = (fake: FakeSession): number[] => fake.writes.map((d) => d.type);
const isType =
  (type: number) =>
  (d: OpDraft): boolean =>
    d.type === type;

type FieldMap = Partial<Record<FieldName, FieldValue>>;

function createPlan(fields: FieldMap, extra: Partial<SavePlan> = {}, kind: Kind = 'eat'): SavePlan {
  return { create: { kind, fields }, labelAdds: [], labelRemoves: [], newLabels: [], ...extra };
}

async function seed(
  fake: FakeSession,
  kind: Kind,
  fields: FieldMap,
  labels: string[] = [],
): Promise<IdeaView> {
  const before = listIdeas(fake.model(), { includeDeleted: true }).length;
  const w = fake.drafts();
  const r = await fake.write(w.ideaCreate(Number(fake.nowMs()), kind, fields));
  if (!r.ok) throw new Error('seed failed');
  const id = selfId(Number(r.counter));
  for (const label of labels) {
    const d = w.labelAdd(Number(fake.nowMs()), fake.model(), id, label);
    if (d !== null) await fake.write(d);
  }
  fake.writes.length = 0;
  const view = ideaView(fake.model(), id);
  if (view === undefined) throw new Error('seed idea missing');
  expect(listIdeas(fake.model(), { includeDeleted: true }).length).toBe(before + 1);
  return view;
}

const notStarted = { ok: false, reason: 'not_started' } as const;

describe('saveIdea', () => {
  it('create sends ideaCreate then labelAdd for each chosen label with the id from the counter', async () => {
    const { fake, s } = setup();
    const result = await saveIdea(
      s,
      createPlan({ name: 'Thai takeout' }, { labelAdds: ['std:outdoors', 'std:date-night'] }),
    );
    expect(result).toEqual({ status: 'saved', ideaId: selfId(1) });
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.LABEL_ADD, OP.LABEL_ADD]);
    expect(fake.writes[1]?.payload).toEqual({ idea: selfId(1), label: 'std:outdoors' });
    expect(fake.writes[2]?.payload).toEqual({ idea: selfId(1), label: 'std:date-night' });
    expect(ideaView(fake.model(), selfId(1))?.labels).toEqual(['std:date-night', 'std:outdoors']);
  });

  it('a new label is labelCreate then ideaCreate then labelAdd', async () => {
    const { fake, s } = setup();
    const result = await saveIdea(
      s,
      createPlan(
        { name: 'Walk' },
        { labelAdds: ['new:Rainy day'], newLabels: ['Rainy day'] },
        'do',
      ),
    );
    expect(result).toEqual({ status: 'saved', ideaId: selfId(2) });
    expect(types(fake)).toEqual([OP.LABEL_CREATE, OP.IDEA_CREATE, OP.LABEL_ADD]);
    expect(fake.writes[0]?.payload).toEqual({ name: 'Rainy day' });
    expect(fake.writes[2]?.payload).toEqual({ idea: selfId(2), label: selfId(1) });
    expect(listLabels(fake.model()).some((l) => l.name === 'Rainy day')).toBe(true);
  });

  it('a failed labelAdd after a saved idea returns partial with the label names', async () => {
    const { fake, s } = setup();
    fake.scriptWhere(isType(OP.LABEL_ADD), notStarted);
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors', 'std:date-night'] }),
    );
    expect(result).toEqual({ status: 'partial', ideaId: selfId(1), failedLabels: ['Outdoors'] });
    expect(ideaView(fake.model(), selfId(1))?.labels).toEqual(['std:date-night']);
  });

  it('not_started leaves nothing saved and returns failed not_started', async () => {
    const { fake, s } = setup();
    fake.script(notStarted);
    const result = await saveIdea(s, createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors'] }));
    expect(result).toEqual({ status: 'failed', reason: 'not_started' });
    expect(fake.writes).toHaveLength(1);
    expect(listIdeas(fake.model(), { includeDeleted: true })).toHaveLength(0);
  });

  it('maybe_saved returns saved_unconfirmed with the counter and is not retried', async () => {
    const { fake, s } = setup();
    fake.script({ ok: false, reason: 'maybe_saved', counter: 5n });
    const result = await saveIdea(s, createPlan({ name: 'Pho' }));
    expect(result).toEqual({ status: 'saved_unconfirmed', ideaId: selfId(5), counter: 5 });
    expect(fake.writes).toHaveLength(1);
  });

  it('maybe_saved on the idea create reports the ids, skips labels and never writes again', async () => {
    const { fake, s } = setup();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 5n });
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors', 'std:date-night'] }),
    );
    expect(result).toEqual({
      status: 'saved_unconfirmed',
      ideaId: selfId(5),
      counter: 5,
      labelsSkipped: ['Outdoors', 'Date night'],
    });
    expect(fake.writes).toHaveLength(1);
  });

  it('maybe_saved on an edit is saved_unconfirmed for that idea and is not retried', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    fake.script({ ok: false, reason: 'maybe_saved', counter: 9n });
    const result = await saveIdea(s, {
      edit: { idea: view.id, fields: { cost: '$$$' } },
      ideaId: view.id,
      labelAdds: [],
      labelRemoves: [],
      newLabels: [],
    });
    expect(result).toEqual({ status: 'saved_unconfirmed', ideaId: view.id, counter: 9 });
    expect(fake.writes).toHaveLength(1);
  });

  it('read_only while saving returns failed read_only and the plan is untouched', async () => {
    const { fake, s } = setup();
    fake.setMode('readonly');
    const plan = createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors'] });
    const before = JSON.stringify(plan);
    const result = await saveIdea(s, plan);
    expect(result).toEqual({ status: 'failed', reason: 'read_only' });
    expect(JSON.stringify(plan)).toBe(before);
    expect(fake.writes).toHaveLength(1);
  });

  it('read_only after the idea saved reports the labels as failed, not a failed save', async () => {
    const { fake, s } = setup();
    fake.scriptWhere(isType(OP.LABEL_ADD), { ok: false, reason: 'space_deleted' });
    const result = await saveIdea(s, createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors'] }));
    expect(result).toEqual({ status: 'partial', ideaId: selfId(1), failedLabels: ['Outdoors'] });
  });

  it('invalid text becomes invalid_draft, not a thrown error', async () => {
    const { fake, s } = setup();
    await expect(saveIdea(s, createPlan({ name: 'Bad\u0000name' }))).resolves.toEqual({
      status: 'failed',
      reason: 'invalid_draft',
      field: 'name',
    });
    await expect(saveIdea(s, createPlan({ name: 'Fine', notes: 'x\u0001y' }))).resolves.toEqual({
      status: 'failed',
      reason: 'invalid_draft',
      field: 'notes',
    });
    expect(fake.writes).toHaveLength(0);
  });

  it('invalid text with new labels writes nothing, not even the labels', async () => {
    const { fake, s } = setup();
    const result = await saveIdea(
      s,
      createPlan({ name: '' }, { labelAdds: ['new:Rainy'], newLabels: ['Rainy'] }),
    );
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });

  it('payload_too_large reports field notes when notes are set', async () => {
    const { fake, s } = setup();
    fake.script({ ok: false, reason: 'payload_too_large' });
    await expect(saveIdea(s, createPlan({ name: 'Pho', notes: 'long' }))).resolves.toEqual({
      status: 'failed',
      reason: 'payload_too_large',
      field: 'notes',
    });
    fake.script({ ok: false, reason: 'payload_too_large' });
    await expect(saveIdea(s, createPlan({ name: 'Pho' }))).resolves.toEqual({
      status: 'failed',
      reason: 'payload_too_large',
      field: 'name',
    });
  });

  it('edit sends only plan.edit.fields', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho', notes: 'Cash only' });
    const result = await saveIdea(s, {
      edit: { idea: view.id, fields: { cost: '$$$' } },
      ideaId: view.id,
      labelAdds: [],
      labelRemoves: [],
      newLabels: [],
    });
    expect(result).toEqual({ status: 'saved', ideaId: view.id });
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.type).toBe(OP.IDEA_EDIT);
    expect(fake.writes[0]?.payload).toEqual({ idea: view.id, fields: { cost: '$$$' } });
  });

  it('a labels only edit attaches and detaches labels without an idea write', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' }, ['std:just-us']);
    const result = await saveIdea(s, {
      ideaId: view.id,
      labelAdds: ['std:outdoors'],
      labelRemoves: ['std:just-us'],
      newLabels: [],
    });
    expect(result).toEqual({ status: 'saved', ideaId: view.id });
    expect(types(fake).sort()).toEqual([OP.LABEL_ADD, OP.LABEL_REMOVE]);
    expect(ideaView(fake.model(), view.id)?.labels).toEqual(['std:outdoors']);
  });

  it('a plan that names no idea and creates none is invalid_draft with no write', async () => {
    const { fake, s } = setup();
    const result = await saveIdea(s, {
      labelAdds: ['std:outdoors'],
      labelRemoves: [],
      newLabels: [],
    });
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });

  it('more than 20 labels is invalid_draft before any write, new labels included', async () => {
    const { fake, s } = setup();
    const adds = Array.from({ length: 20 }, (_, i) => `new:Label ${i}`);
    const plan = createPlan(
      { name: 'Pho' },
      { labelAdds: [...adds, 'std:outdoors'], newLabels: adds.map((a) => a.slice(4)) },
    );
    expect(await saveIdea(s, plan)).toEqual({ status: 'failed', reason: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });

  it('exactly 20 labels is accepted', async () => {
    const { fake, s } = setup();
    const names = Array.from({ length: 20 }, (_, i) => `Label ${i}`);
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: names.map((n) => `new:${n}`), newLabels: names }),
    );
    expect(result).toEqual({ status: 'saved', ideaId: selfId(21) });
    expect(ideaView(fake.model(), selfId(21))?.labels).toHaveLength(20);
  });

  it('an edit that would pass 20 labels counts the labels already on the idea', async () => {
    const { fake, s } = setup();
    const ids: string[] = [];
    const w = fake.drafts();
    for (let i = 0; i < 20; i++) {
      const r = await fake.write(w.labelCreate(Number(fake.nowMs()), `L${i}`));
      if (r.ok) ids.push(selfId(Number(r.counter)));
    }
    const view = await seed(fake, 'eat', { name: 'Pho' }, ids);
    expect(view.labels).toHaveLength(20);
    const result = await saveIdea(s, {
      ideaId: view.id,
      labelAdds: ['std:outdoors'],
      labelRemoves: [],
      newLabels: [],
    });
    expect(result).toEqual({ status: 'failed', reason: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });

  it('swapping a label at 20 labels works because removes run first', async () => {
    const { fake, s } = setup();
    const ids: string[] = [];
    const w = fake.drafts();
    for (let i = 0; i < 20; i++) {
      const r = await fake.write(w.labelCreate(Number(fake.nowMs()), `L${i}`));
      if (r.ok) ids.push(selfId(Number(r.counter)));
    }
    const view = await seed(fake, 'eat', { name: 'Pho' }, ids);
    const result = await saveIdea(s, {
      ideaId: view.id,
      labelAdds: ['std:outdoors'],
      labelRemoves: [ids[0] ?? ''],
      newLabels: [],
    });
    expect(result).toEqual({ status: 'saved', ideaId: view.id });
    expect(types(fake)).toEqual([OP.LABEL_REMOVE, OP.LABEL_ADD]);
  });

  it('a label name over 40 code points is invalid_draft before any write', async () => {
    const { fake, s } = setup();
    const name = 'x'.repeat(41);
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: [`new:${name}`], newLabels: [name] }),
    );
    expect(result).toEqual({ status: 'failed', reason: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });

  it('a label name of 40 emoji code points is accepted', async () => {
    const { s } = setup();
    const name = '\u{1F355}'.repeat(40);
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: [`new:${name}`], newLabels: [name] }),
    );
    expect(result.status).toBe('saved');
  });

  it('a new label that already exists by name is reused, not created twice', async () => {
    const { fake, s } = setup();
    const first = await saveIdea(
      s,
      createPlan({ name: 'A' }, { labelAdds: ['new:Rainy day'], newLabels: ['Rainy day'] }),
    );
    expect(first.status).toBe('saved');
    fake.writes.length = 0;
    const second = await saveIdea(
      s,
      createPlan({ name: 'B' }, { labelAdds: ['new:rainy DAY'], newLabels: ['rainy DAY'] }),
    );
    expect(second.status).toBe('saved');
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.LABEL_ADD]);
    expect(fake.writes[1]?.payload).toMatchObject({ label: selfId(1) });
  });

  it('a retry after not_started on the idea does not create the label twice', async () => {
    const { fake, s } = setup();
    fake.scriptWhere(isType(OP.IDEA_CREATE), notStarted);
    const make = (): SavePlan =>
      createPlan({ name: 'Pho' }, { labelAdds: ['new:Rainy'], newLabels: ['Rainy'] });
    expect(await saveIdea(s, make())).toEqual({ status: 'failed', reason: 'not_started' });
    expect(types(fake)).toEqual([OP.LABEL_CREATE, OP.IDEA_CREATE]);
    const retry = await saveIdea(s, make());
    expect(retry.status).toBe('saved');
    expect(types(fake).filter((t) => t === OP.LABEL_CREATE)).toHaveLength(1);
  });

  it('a label create that is not confirmed stops before the idea is written', async () => {
    const { fake, s } = setup();
    fake.scriptWhere(isType(OP.LABEL_CREATE), { ok: false, reason: 'maybe_saved', counter: 1n });
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: ['new:Rainy'], newLabels: ['Rainy'] }),
    );
    expect(result).toEqual({ status: 'failed', reason: 'not_started' });
    expect(types(fake)).toEqual([OP.LABEL_CREATE]);
  });

  it('a label create that fails with read_only reports read_only and writes no idea', async () => {
    const { fake, s } = setup();
    fake.scriptWhere(isType(OP.LABEL_CREATE), { ok: false, reason: 'space_deleted' });
    const result = await saveIdea(
      s,
      createPlan({ name: 'Pho' }, { labelAdds: ['new:Rainy'], newLabels: ['Rainy'] }),
    );
    expect(result).toEqual({ status: 'failed', reason: 'read_only' });
    expect(types(fake)).toEqual([OP.LABEL_CREATE]);
  });

  it('a labelAdd that hits the 20 label limit after the idea saved is partial, not thrown', async () => {
    const { fake, s } = setup();
    // The partner fills the idea with 20 labels the moment our idea write lands.
    const racing: IdeasSession = {
      ...s,
      async write(draft) {
        const outcome = await s.write(draft);
        if (draft.type === OP.IDEA_CREATE) {
          fake.partnerWrites((w) => {
            const drafts: OpDraft[] = [];
            for (let i = 0; i < 20; i++) drafts.push(w.labelCreate(1_700_000_000_000 + i, `P${i}`));
            for (let i = 0; i < 20; i++) {
              const state = fake.model();
              const add = w.labelAdd(
                1_700_000_000_100 + i,
                state,
                selfId(1),
                opKey(PARTNER_DEVICE, i + 1),
              );
              if (add !== null) drafts.push(add);
            }
            return drafts;
          });
        }
        return outcome;
      },
    };
    // partnerWrites applies every draft in the list after building them all, so the adds are
    // built against a model that has none of the partner's labels yet: all 20 attach.
    const result = await saveIdea(
      racing,
      createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors'] }),
    );
    expect(result).toEqual({ status: 'partial', ideaId: selfId(1), failedLabels: ['Outdoors'] });
  });

  it('two rapid saveIdea calls with the same plan write once', async () => {
    const { fake, s } = setup();
    const plan = createPlan({ name: 'Pho' }, { labelAdds: ['std:outdoors'] });
    const a = saveIdea(s, plan);
    const b = saveIdea(s, plan);
    expect(b).toBe(a);
    await expect(a).resolves.toEqual({ status: 'saved', ideaId: selfId(1) });
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.LABEL_ADD]);
  });

  it('the same plan object after a save does not write the idea again', async () => {
    const { fake, s } = setup();
    const plan = createPlan({ name: 'Pho' });
    const first = await saveIdea(s, plan);
    const again = await saveIdea(s, plan);
    expect(again).toEqual(first);
    expect(fake.writes).toHaveLength(1);
  });

  it('the same plan object after a failure writes again, so Try again works', async () => {
    const { fake, s } = setup();
    const plan = createPlan({ name: 'Pho' });
    fake.script(notStarted);
    expect(await saveIdea(s, plan)).toEqual({ status: 'failed', reason: 'not_started' });
    expect(await saveIdea(s, plan)).toEqual({ status: 'saved', ideaId: selfId(1) });
    expect(fake.writes).toHaveLength(2);
  });
});

describe('deleteIdea and restoreIdea', () => {
  it('deleteIdea and restoreIdea send one write each and return the outcome', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    expect(await deleteIdea(s, view.id)).toEqual({ kind: 'ok', counter: 2 });
    expect(ideaView(fake.model(), view.id)?.deleted).toBe(true);
    expect(await restoreIdea(s, view.id)).toEqual({ kind: 'ok', counter: 3 });
    expect(ideaView(fake.model(), view.id)?.deleted).toBe(false);
    expect(types(fake)).toEqual([OP.IDEA_DELETE, OP.IDEA_RESTORE]);
  });

  it('a failed delete returns the outcome as is and writes once', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    fake.script(notStarted);
    expect(await deleteIdea(s, view.id)).toEqual({ kind: 'not_started' });
    expect(fake.writes).toHaveLength(1);
  });

  it('a malformed id is invalid_draft, not a thrown error, with no write', async () => {
    const { fake, s } = setup();
    expect(await deleteIdea(s, 'nope')).toEqual({ kind: 'invalid_draft' });
    expect(await restoreIdea(s, 'nope')).toEqual({ kind: 'invalid_draft' });
    expect(await removeLabel(s, 'nope')).toEqual({ kind: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });
});

describe('setReaction', () => {
  it('setReaction applies the overlay before the write resolves and reverts it on not_started', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const overlay = createReactionOverlay();
    fake.script(notStarted);
    const pending = setReaction(s, overlay, view.id, 'love');
    expect(overlay.get(view.id)).toBe('love');
    expect(await pending).toEqual({ kind: 'not_started' });
    expect(overlay.get(view.id)).toBeUndefined();
    expect(reactionView(fake.model(), view.id, 0).mine).toBeNull();
  });

  it('clears the overlay when the write resolves ok and the model holds the reaction', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const overlay = createReactionOverlay();
    const pending = setReaction(s, overlay, view.id, 'fine');
    expect(overlay.get(view.id)).toBe('fine');
    expect(await pending).toMatchObject({ kind: 'ok' });
    expect(overlay.get(view.id)).toBeUndefined();
    expect(reactionView(fake.model(), view.id, 0).mine).toBe('fine');
  });

  it('null clears the reaction and the overlay shows null while it is pending', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const overlay = createReactionOverlay();
    await setReaction(s, overlay, view.id, 'love');
    const pending = setReaction(s, overlay, view.id, null);
    expect(overlay.get(view.id)).toBeNull();
    await pending;
    expect(reactionView(fake.model(), view.id, 0).mine).toBeNull();
    expect(fake.writes[1]?.payload).toEqual({ idea: view.id, value: null });
  });

  it('a read_only or maybe_saved write also clears the overlay', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const overlay = createReactionOverlay();
    fake.script({ ok: false, reason: 'read_only' });
    expect(await setReaction(s, overlay, view.id, 'love')).toEqual({ kind: 'read_only' });
    expect(overlay.get(view.id)).toBeUndefined();
    fake.script({ ok: false, reason: 'maybe_saved', counter: 4n });
    expect(await setReaction(s, overlay, view.id, 'love')).toEqual({
      kind: 'maybe_saved',
      counter: 4,
    });
    expect(overlay.get(view.id)).toBeUndefined();
  });

  it('a slower first write does not clear the overlay of a newer reaction on the same idea', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const overlay = createReactionOverlay();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const slowSecond: IdeasSession = {
      ...s,
      async write(draft) {
        calls += 1;
        if (calls === 2) await gate;
        return s.write(draft);
      },
    };
    const a = setReaction(slowSecond, overlay, view.id, 'love');
    const b = setReaction(slowSecond, overlay, view.id, 'fine');
    expect(overlay.get(view.id)).toBe('fine');
    await a;
    // The older write finished, but the newer one is still pending: its overlay stays.
    expect(overlay.get(view.id)).toBe('fine');
    release();
    await b;
    expect(overlay.get(view.id)).toBeUndefined();
    expect(reactionView(fake.model(), view.id, 0).mine).toBe('fine');
  });

  it('setReaction on a chore never sends not_for_me', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'chore', { name: 'Bins' });
    const overlay = createReactionOverlay();
    expect(await setReaction(s, overlay, view.id, 'not_for_me')).toEqual({
      kind: 'invalid_draft',
    });
    expect(fake.writes).toHaveLength(0);
    expect(overlay.get(view.id)).toBeUndefined();
    expect(await setReaction(s, overlay, view.id, 'love')).toMatchObject({ kind: 'ok' });
    expect(fake.writes).toHaveLength(1);
  });

  it('not_for_me on a non chore is sent', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    expect(await setReaction(s, createReactionOverlay(), view.id, 'not_for_me')).toMatchObject({
      kind: 'ok',
    });
    expect(reactionView(fake.model(), view.id, 0).mine).toBe('not_for_me');
  });
});

describe('changeKind', () => {
  async function richIdea(fake: FakeSession): Promise<IdeaView> {
    const view = await seed(
      fake,
      'eat',
      { name: 'Pho', link: 'https://a.example', notes: 'Cash only', cost: '$$$' },
      ['std:outdoors', 'std:date-night'],
    );
    await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), view.id, 'love'));
    fake.writes.length = 0;
    return view;
  }

  it('changeKind creates the new idea with name, link, notes, labels, shared fields and my reaction, then deletes the old one', async () => {
    const { fake, s } = setup();
    const view = await richIdea(fake);
    const result = await changeKind(s, view, 'do', 'love');
    expect(result.status).toBe('changed');
    if (result.status !== 'changed') return;
    expect(types(fake)).toEqual([
      OP.IDEA_CREATE,
      OP.LABEL_ADD,
      OP.LABEL_ADD,
      OP.REACTION_SET,
      OP.IDEA_DELETE,
    ]);
    const fresh = ideaView(fake.model(), result.newId);
    expect(fresh?.kind).toBe('do');
    expect(fresh?.fields['name']).toBe('Pho');
    expect(fresh?.fields['link']).toBe('https://a.example');
    expect(fresh?.fields['notes']).toBe('Cash only');
    expect(fresh?.fields['cost']).toBe('$$$');
    expect(fresh?.labels).toEqual(['std:date-night', 'std:outdoors']);
    expect(reactionView(fake.model(), result.newId, 0).mine).toBe('love');
    expect(ideaView(fake.model(), view.id)?.deleted).toBe(true);
    expect(fake.writes[4]?.payload).toEqual({ idea: view.id });
  });

  it('changeKind with no labels and no reaction is a create then a delete', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const result = await changeKind(s, view, 'watch', null);
    expect(result.status).toBe('changed');
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.IDEA_DELETE]);
  });

  it('changeKind to a chore drops not_for_me', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Dishes' });
    const result = await changeKind(s, view, 'chore', 'not_for_me');
    expect(result.status).toBe('changed');
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.IDEA_DELETE]);
  });

  it('changeKind where the delete fails leaves both ideas and returns failed', async () => {
    const { fake, s } = setup();
    const view = await richIdea(fake);
    fake.scriptWhere(isType(OP.IDEA_DELETE), notStarted);
    const result = await changeKind(s, view, 'do', 'love');
    expect(result).toEqual({ status: 'failed', reason: 'delete_failed', newId: selfId(5) });
    const live = listIdeas(fake.model());
    expect(live.map((i) => i.id).sort()).toEqual([view.id, selfId(5)].sort());
  });

  it('changeKind where the delete is unconfirmed keeps the old idea and reports failed', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    fake.scriptWhere(isType(OP.IDEA_DELETE), { ok: false, reason: 'maybe_saved', counter: 3n });
    const result = await changeKind(s, view, 'do', null);
    expect(result).toMatchObject({ status: 'failed', reason: 'delete_failed' });
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.IDEA_DELETE]);
  });

  it('changeKind where the create fails leaves the old idea untouched and writes nothing else', async () => {
    const { fake, s } = setup();
    const view = await richIdea(fake);
    fake.scriptWhere(isType(OP.IDEA_CREATE), notStarted);
    const result = await changeKind(s, view, 'do', 'love');
    expect(result).toEqual({ status: 'failed', reason: 'not_started' });
    expect(types(fake)).toEqual([OP.IDEA_CREATE]);
    expect(listIdeas(fake.model()).map((i) => i.id)).toEqual([view.id]);
  });

  it('changeKind where the create is unconfirmed does not delete the old idea', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 2n });
    const result = await changeKind(s, view, 'do', null);
    expect(result).toEqual({ status: 'failed', reason: 'maybe_saved', newId: selfId(2) });
    expect(types(fake)).toEqual([OP.IDEA_CREATE]);
  });

  it('changeKind keeps the old idea when a label cannot be attached to the new one', async () => {
    const { fake, s } = setup();
    const view = await richIdea(fake);
    fake.scriptWhere(isType(OP.LABEL_ADD), notStarted);
    const result = await changeKind(s, view, 'do', 'love');
    expect(result).toEqual({ status: 'failed', reason: 'incomplete', newId: selfId(5) });
    expect(types(fake)).not.toContain(OP.IDEA_DELETE);
    expect(ideaView(fake.model(), view.id)?.deleted).toBe(false);
  });

  it('changeKind keeps the old idea when the reaction cannot be copied', async () => {
    const { fake, s } = setup();
    const view = await richIdea(fake);
    fake.scriptWhere(isType(OP.REACTION_SET), notStarted);
    const result = await changeKind(s, view, 'do', 'love');
    expect(result).toEqual({ status: 'failed', reason: 'incomplete', newId: selfId(5) });
    expect(types(fake)).not.toContain(OP.IDEA_DELETE);
  });

  it('changeKind to the same kind is refused with no write', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    expect(await changeKind(s, view, 'eat', null)).toEqual({
      status: 'failed',
      reason: 'invalid_draft',
    });
    expect(fake.writes).toHaveLength(0);
  });
});

describe('undoChangeKind', () => {
  it('undoChangeKind restores the old idea and deletes the new one', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const changed = await changeKind(s, view, 'do', null);
    if (changed.status !== 'changed') throw new Error('change failed');
    fake.writes.length = 0;
    const outcome = await undoChangeKind(s, view.id, changed.newId);
    expect(outcome).toMatchObject({ kind: 'ok' });
    expect(types(fake)).toEqual([OP.IDEA_RESTORE, OP.IDEA_DELETE]);
    expect(fake.writes[0]?.payload).toEqual({ idea: view.id });
    expect(fake.writes[1]?.payload).toEqual({ idea: changed.newId });
    expect(listIdeas(fake.model()).map((i) => i.id)).toEqual([view.id]);
  });

  it('undoChangeKind does not delete the new idea when the restore fails', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const changed = await changeKind(s, view, 'do', null);
    if (changed.status !== 'changed') throw new Error('change failed');
    fake.writes.length = 0;
    fake.scriptWhere(isType(OP.IDEA_RESTORE), notStarted);
    expect(await undoChangeKind(s, view.id, changed.newId)).toEqual({ kind: 'not_started' });
    expect(types(fake)).toEqual([OP.IDEA_RESTORE]);
    expect(listIdeas(fake.model()).map((i) => i.id)).toEqual([changed.newId]);
  });

  it('undoChangeKind does not delete the new idea when the restore is unconfirmed', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const changed = await changeKind(s, view, 'do', null);
    if (changed.status !== 'changed') throw new Error('change failed');
    fake.writes.length = 0;
    fake.scriptWhere(isType(OP.IDEA_RESTORE), { ok: false, reason: 'maybe_saved', counter: 9n });
    expect(await undoChangeKind(s, view.id, changed.newId)).toEqual({
      kind: 'maybe_saved',
      counter: 9,
    });
    expect(types(fake)).toEqual([OP.IDEA_RESTORE]);
  });

  it('undoChangeKind returns the delete outcome when removing the new idea fails', async () => {
    const { fake, s } = setup();
    const view = await seed(fake, 'eat', { name: 'Pho' });
    const changed = await changeKind(s, view, 'do', null);
    if (changed.status !== 'changed') throw new Error('change failed');
    fake.writes.length = 0;
    fake.scriptWhere(isType(OP.IDEA_DELETE), notStarted);
    expect(await undoChangeKind(s, view.id, changed.newId)).toEqual({ kind: 'not_started' });
    expect(listIdeas(fake.model())).toHaveLength(2);
  });
});

describe('removeLabel', () => {
  it('removeLabel sends labelEdit removed true', async () => {
    const { fake, s } = setup();
    const made = await fake.write(fake.drafts().labelCreate(Number(fake.nowMs()), 'Rainy'));
    expect(made.ok).toBe(true);
    fake.writes.length = 0;
    const outcome = await removeLabel(s, selfId(1));
    expect(outcome).toMatchObject({ kind: 'ok' });
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.type).toBe(OP.LABEL_EDIT);
    expect(fake.writes[0]?.payload).toEqual({ label: selfId(1), removed: true });
    expect(listLabels(fake.model()).some((l) => l.name === 'Rainy')).toBe(false);
  });
});

describe('confirmSaved', () => {
  function manualTimer(): {
    setTimer: (f: () => void, ms: number) => () => void;
    fire: () => void;
    delays: number[];
    cancelled: () => boolean;
  } {
    let pending: (() => void) | null = null;
    let wasCancelled = false;
    const delays: number[] = [];
    return {
      setTimer(f, ms) {
        pending = f;
        delays.push(ms);
        return () => {
          pending = null;
          wasCancelled = true;
        };
      },
      fire() {
        const f = pending;
        pending = null;
        f?.();
      },
      delays,
      cancelled: () => wasCancelled,
    };
  }

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it('confirmSaved: present after a reload is confirmed; absent in solo is missing at once; absent in paired is missing only after waitMs', async () => {
    // Present after a reload.
    {
      const { fake, s } = setup();
      fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 1n });
      const saved = await saveIdea(s, createPlan({ name: 'Pho' }));
      if (saved.status !== 'saved_unconfirmed') throw new Error('expected unconfirmed');
      fake.loadSaved((w) => [w.ideaCreate(1_700_000_000_000, 'eat', { name: 'Pho' })]);
      const t = manualTimer();
      await expect(
        confirmSaved(s, saved.ideaId, { waitMs: 20_000, setTimer: t.setTimer }),
      ).resolves.toBe('confirmed');
      expect(t.delays).toEqual([]);
    }
    // Absent in solo: missing at once, no timer.
    {
      const { s } = setup({ mode: 'solo' });
      const t = manualTimer();
      await expect(
        confirmSaved(s, selfId(3), { waitMs: 20_000, setTimer: t.setTimer }),
      ).resolves.toBe('missing');
      expect(t.delays).toEqual([]);
    }
    // Absent in paired: missing only after waitMs.
    {
      const { s } = setup({ mode: 'paired', partnerName: 'Alex' });
      const t = manualTimer();
      let settled: string | null = null;
      const p = confirmSaved(s, selfId(3), { waitMs: 20_000, setTimer: t.setTimer }).then((r) => {
        settled = r;
        return r;
      });
      await flush();
      expect(settled).toBeNull();
      expect(t.delays).toEqual([20_000]);
      t.fire();
      await expect(p).resolves.toBe('missing');
    }
  });

  it('paired: the idea arriving before the timer is confirmed and the timer is cancelled', async () => {
    const { fake, s } = setup({ mode: 'paired', partnerName: 'Alex' });
    const t = manualTimer();
    const p = confirmSaved(s, selfId(1), { waitMs: 20_000, setTimer: t.setTimer });
    await flush();
    fake.loadSaved((w) => [w.ideaCreate(1_700_000_000_000, 'eat', { name: 'Pho' })]);
    await expect(p).resolves.toBe('confirmed');
    expect(t.cancelled()).toBe(true);
    t.fire();
  });

  it('a deleted idea still counts as present', async () => {
    const { fake, s } = setup({ mode: 'paired', partnerName: 'Alex' });
    const view = await seed(fake, 'eat', { name: 'Pho' });
    await deleteIdea(s, view.id);
    const t = manualTimer();
    await expect(confirmSaved(s, view.id, { waitMs: 20_000, setTimer: t.setTimer })).resolves.toBe(
      'confirmed',
    );
  });

  it('stops listening once settled', async () => {
    const { s } = setup({ mode: 'paired', partnerName: 'Alex' });
    let listeners = 0;
    const counting: IdeasSession = {
      ...s,
      subscribe(l) {
        listeners += 1;
        const off = s.subscribe(l);
        return () => {
          listeners -= 1;
          off();
        };
      },
    };
    const t = manualTimer();
    const p = confirmSaved(counting, selfId(1), { waitMs: 20_000, setTimer: t.setTimer });
    await flush();
    expect(listeners).toBe(1);
    t.fire();
    await expect(p).resolves.toBe('missing');
    expect(listeners).toBe(0);
  });
});

describe('createLabel and renameLabel', () => {
  it('createLabel sends labelCreate and the counter gives the new id', async () => {
    const { fake, s } = setup();
    const out = await createLabel(s, 'Rainy day');
    expect(out).toMatchObject({ kind: 'ok' });
    expect(fake.writes.map((d) => d.type)).toEqual([OP.LABEL_CREATE]);
    const id = out.kind === 'ok' ? s.ideaIdFor(out.counter) : '';
    expect(listLabels(fake.model()).find((l) => l.id === id)?.name).toBe('Rainy day');
  });

  it('renameLabel sends labelEdit with the name, starter labels included', async () => {
    const { fake, s } = setup();
    expect(await renameLabel(s, 'std:alcohol', 'Booze')).toMatchObject({ kind: 'ok' });
    expect(fake.writes[0]?.type).toBe(OP.LABEL_EDIT);
    expect(fake.writes[0]?.payload).toEqual({ label: 'std:alcohol', name: 'Booze' });
    expect(listLabels(fake.model()).some((l) => l.name === 'Booze')).toBe(true);
  });

  it('a name the data model rejects is invalid_draft with nothing written', async () => {
    const { fake, s } = setup();
    expect(await createLabel(s, 'x'.repeat(41))).toEqual({ kind: 'invalid_draft' });
    expect(await renameLabel(s, 'nope', 'Fine')).toEqual({ kind: 'invalid_draft' });
    expect(fake.writes).toHaveLength(0);
  });
});
