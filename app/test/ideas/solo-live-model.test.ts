// A solo write may mutate the session's model in place (a paired phone always does, and a solo one
// does once a saved op is added to it instead of replaying the record): the model object can keep its
// identity across notifications. These cases drive the real AppSession in solo mode
// through the ideas adapter and check that what the screens derive follows every kind of write.
// Anything the screens memoised on the model object instead of the notify version would go stale here.

import { createAppSession } from '../../src/runtime/app-session';
import { adaptSession } from '../../src/ideas/session';
import type { Snapshot } from '../../src/ideas/session';
import { deriveRows, listState } from '../../src/ideas/derive';
import type { Filters } from '../../src/ideas/derive';
import { ideaView, listLabels } from '@buridan/core';
import { labelCounts } from '../../src/ideas/label-ops';
import { liveIdeasFor } from '../../src/ideas/live-ideas';
import { PROD_CONFIG, makeFixture, seedIdentity } from '../runtime/session-fixtures';

const ALL: Filters = { kind: null, labelIds: [], query: '' };

async function open() {
  const fx = makeFixture();
  await seedIdentity(fx);
  const app = await createAppSession({ platform: fx.platform, config: PROD_CONFIG });
  const ideas = adaptSession(app);
  const at = Number(fx.clockMs.value);
  const rowsOf = (s: Snapshot, f: Filters = ALL) => deriveRows(s.model, s.slot, f);
  const must = async (d: ReturnType<typeof app.drafts>['ideaCreate']) => d;
  void must;
  return { app, ideas, at, rowsOf };
}

describe('the ideas screens follow an in-place solo model', () => {
  it('every kind of write reaches the derived rows', async () => {
    const { ideas, at, rowsOf } = await open();
    const first = ideas.snapshot();
    expect(first.mode).toBe('solo');
    expect(listState(first.model, ALL)).toBe('empty');

    // add
    const a = await ideas.write(ideas.drafts().ideaCreate(at + 1, 'eat', { name: 'Tacos' }));
    expect(a.kind).toBe('ok');
    const afterAdd = ideas.snapshot();
    expect(afterAdd.version).toBeGreaterThan(first.version);
    expect(afterAdd).not.toBe(first);
    expect(rowsOf(afterAdd).map((r) => r.view.fields['name'])).toEqual(['Tacos']);
    expect(listState(afterAdd.model, ALL)).toBe('list');
    const id = rowsOf(afterAdd)[0]?.id as string;

    // edit
    const stampBefore = rowsOf(afterAdd)[0]?.stamp;
    await ideas.write(ideas.drafts().ideaEdit(at + 2, id, { name: 'Fish tacos' }));
    const afterEdit = ideas.snapshot();
    expect(afterEdit.version).toBeGreaterThan(afterAdd.version);
    const editedRow = rowsOf(afterEdit)[0];
    expect(editedRow?.view.fields['name']).toBe('Fish tacos');
    expect(editedRow?.stamp).not.toBe(stampBefore);

    // reaction
    await ideas.write(ideas.drafts().reactionSet(at + 3, id, 'love'));
    const afterReact = ideas.snapshot();
    expect(rowsOf(afterReact)[0]?.mine).toBe('love');
    expect(rowsOf(afterReact)[0]?.stamp).not.toBe(editedRow?.stamp);

    // label create, then assign
    const l = await ideas.write(ideas.drafts().labelCreate(at + 4, 'Date night'));
    expect(l.kind).toBe('ok');
    const afterLabel = ideas.snapshot();
    const labelId = listLabels(afterLabel.model).find((x) => x.name === 'Date night')?.id as string;
    expect(labelId).toBeDefined();
    const assign = ideas.drafts().labelAdd(at + 5, afterLabel.model, id, labelId);
    expect(assign).not.toBeNull();
    await ideas.write(assign as NonNullable<typeof assign>);
    const afterAssign = ideas.snapshot();
    expect(rowsOf(afterAssign)[0]?.labelNames).toEqual(['Date night']);
    expect(labelCounts(afterAssign.model).get(labelId)).toBe(1);
    expect(rowsOf(afterAssign, { ...ALL, labelIds: [labelId] })).toHaveLength(1);

    // label rename shows on the row
    await ideas.write(ideas.drafts().labelEdit(at + 6, labelId, { name: 'Dinner' }));
    expect(rowsOf(ideas.snapshot())[0]?.labelNames).toEqual(['Dinner']);

    // delete
    await ideas.write(ideas.drafts().ideaDelete(at + 7, id));
    const afterDelete = ideas.snapshot();
    expect(rowsOf(afterDelete)).toHaveLength(0);
    expect(listState(afterDelete.model, ALL)).toBe('empty');
  });

  it('the shared live list is built once per notification and follows each write', async () => {
    const { ideas, at } = await open();
    const empty = ideas.snapshot();
    expect(liveIdeasFor(empty)).toBe(liveIdeasFor(empty));
    expect(liveIdeasFor(empty)).toHaveLength(0);

    await ideas.write(ideas.drafts().ideaCreate(at + 1, 'eat', { name: 'One' }));
    const one = ideas.snapshot();
    expect(liveIdeasFor(one).map((v) => v.fields['name'])).toEqual(['One']);
    // The earlier snapshot keeps its own answer; the new one is not the old list.
    expect(liveIdeasFor(empty)).toHaveLength(0);

    const id = liveIdeasFor(one)[0]?.id as string;
    await ideas.write(ideas.drafts().ideaEdit(at + 2, id, { name: 'Uno' }));
    expect(liveIdeasFor(ideas.snapshot()).map((v) => v.fields['name'])).toEqual(['Uno']);
    await ideas.write(ideas.drafts().ideaDelete(at + 3, id));
    expect(liveIdeasFor(ideas.snapshot())).toHaveLength(0);
  });

  it('an idea read for the edit form is a copy, not a window onto the changing model', async () => {
    const { ideas, at } = await open();
    await ideas.write(ideas.drafts().ideaCreate(at + 1, 'eat', { name: 'Tacos' }));
    const id = liveIdeasFor(ideas.snapshot())[0]?.id as string;
    const opened = ideaView(ideas.snapshot().model, id);
    await ideas.write(ideas.drafts().ideaEdit(at + 2, id, { name: 'Changed by the partner' }));
    expect(opened?.fields['name']).toBe('Tacos');
  });

  it('notifies once per write so a screen sees each version', async () => {
    const { ideas, at } = await open();
    const versions: number[] = [];
    const off = ideas.subscribe(() => versions.push(ideas.snapshot().version));
    await ideas.write(ideas.drafts().ideaCreate(at + 1, 'eat', { name: 'One' }));
    await ideas.write(ideas.drafts().ideaCreate(at + 2, 'eat', { name: 'Two' }));
    off();
    expect(versions).toHaveLength(2);
    expect(versions[1]).toBeGreaterThan(versions[0] as number);
  });
});
