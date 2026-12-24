import { LIMITS, listLabels, opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind, LabelView } from '@buridan/core';
import { COPY } from '../../src/ideas/copy';
import { attachLimit, labelCounts, planNewLabel, planRename } from '../../src/ideas/label-ops';
import { SELF_DEVICE, createFakeSession } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function attach(s: FakeSession, idea: string, id: string): Promise<void> {
  const draft = s.drafts().labelAdd(Number(s.nowMs()), s.model(), idea, id);
  if (draft === null) throw new Error('label already there');
  const r = await s.write(draft);
  if (!r.ok) throw new Error('label add failed');
}

const LABELS: LabelView[] = [
  { id: 'std:just-us', name: 'Just us', starter: true },
  { id: 'std:outdoors', name: 'Outdoors', starter: true },
  { id: 'custom-1', name: 'Rainy day', starter: false },
];

describe('labelCounts', () => {
  it('counts ignore deleted ideas', async () => {
    const s = createFakeSession();
    const a = await add(s, 'eat', { name: 'Pizza' });
    const b = await add(s, 'eat', { name: 'Tacos' });
    const gone = await add(s, 'eat', { name: 'Soup' });
    await attach(s, a, 'std:just-us');
    await attach(s, b, 'std:just-us');
    await attach(s, gone, 'std:just-us');
    await attach(s, a, 'std:outdoors');
    await s.write(s.drafts().ideaDelete(Number(s.nowMs()), gone));
    const counts = labelCounts(s.model());
    expect(counts.get('std:just-us')).toBe(2);
    expect(counts.get('std:outdoors')).toBe(1);
    expect(counts.get('std:alcohol')).toBeUndefined();
    expect(listLabels(s.model()).length).toBeGreaterThan(0);
  });
});

describe('planNewLabel', () => {
  it('a new name equal to "just us" ignoring case selects std:just-us', () => {
    expect(planNewLabel(LABELS, 'JUST US')).toEqual({ kind: 'select', id: 'std:just-us' });
    expect(planNewLabel(LABELS, '  just us ')).toEqual({ kind: 'select', id: 'std:just-us' });
  });

  it('trims and creates "Rainy day"', () => {
    expect(planNewLabel([], '  Rainy day  ')).toEqual({ kind: 'create', name: 'Rainy day' });
  });

  it('rejects empty and 41 code points', () => {
    expect(planNewLabel(LABELS, '')).toEqual({ kind: 'invalid', reason: 'empty' });
    expect(planNewLabel(LABELS, '   ')).toEqual({ kind: 'invalid', reason: 'empty' });
    expect(planNewLabel(LABELS, 'a'.repeat(LIMITS.labelName + 1))).toEqual({
      kind: 'invalid',
      reason: 'too_long',
    });
  });

  it('accepts 40 emoji code points', () => {
    const name = '\u{1F355}'.repeat(LIMITS.labelName);
    expect(planNewLabel([], name)).toEqual({ kind: 'create', name });
    expect(planNewLabel([], name + '\u{1F355}')).toEqual({ kind: 'invalid', reason: 'too_long' });
  });

  it('treats accents as different names', () => {
    expect(planNewLabel(LABELS, 'Outdoórs')).toEqual({ kind: 'create', name: 'Outdoórs' });
  });
});

describe('planRename', () => {
  it("rename to its own name is ok, to a different label's name is duplicate", () => {
    expect(planRename(LABELS, 'custom-1', 'rainy DAY')).toEqual({ ok: true, name: 'rainy DAY' });
    expect(planRename(LABELS, 'custom-1', 'Rainy day')).toEqual({ ok: true, name: 'Rainy day' });
    expect(planRename(LABELS, 'custom-1', ' outdoors ')).toEqual({
      ok: false,
      reason: 'duplicate',
    });
    expect(planRename(LABELS, 'custom-1', '')).toEqual({ ok: false, reason: 'empty' });
    expect(planRename(LABELS, 'custom-1', 'x'.repeat(LIMITS.labelName + 1))).toEqual({
      ok: false,
      reason: 'too_long',
    });
  });

  it('starter labels can be renamed and removed like any label', () => {
    expect(planRename(LABELS, 'std:just-us', 'Date night')).toEqual({
      ok: true,
      name: 'Date night',
    });
    expect(planRename(LABELS, 'std:just-us', 'JUST US')).toEqual({ ok: true, name: 'JUST US' });
    expect(planRename(LABELS, 'std:just-us', 'outdoors')).toEqual({
      ok: false,
      reason: 'duplicate',
    });
  });
});

describe('attachLimit', () => {
  it('atLimit is true at 20 selected and gives the message', () => {
    const ids = Array.from({ length: LIMITS.labelsPerIdea }, (_, i) => `l${i}`);
    expect(attachLimit(ids.slice(0, 19))).toEqual({ atLimit: false, message: null });
    expect(attachLimit(ids)).toEqual({
      atLimit: true,
      message: COPY.extra.labelLimit,
    });
    expect(COPY.extra.labelLimit).toBe('An idea can have 20 labels');
  });
});
