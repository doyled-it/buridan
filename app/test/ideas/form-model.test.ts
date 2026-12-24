import { listIdeas } from '@buridan/core';
import type { FieldName, FieldValue, IdeaView, Kind } from '@buridan/core';
import { COPY } from '../../src/ideas/copy';
import {
  displayedValue,
  formReducer,
  initialCreate,
  initialEdit,
  isDirty,
  planChangeKind,
  toSavePlan,
  validateForm,
  visibleFields,
} from '../../src/ideas/form-model';
import type { FormAction, FormState } from '../../src/ideas/form-model';
import { createFakeSession } from '../support/fake-session';

async function makeView(
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<IdeaView> {
  const session = createFakeSession();
  const result = await session.write(
    session.drafts().ideaCreate(Number(session.nowMs()), kind, fields),
  );
  expect(result.ok).toBe(true);
  const [view] = listIdeas(session.model());
  if (view === undefined) throw new Error('idea was not created');
  return view;
}

function run(start: FormState, ...actions: FormAction[]): FormState {
  return actions.reduce(formReducer, start);
}

const blank = (): FormState => initialCreate({ filterKind: null, lastKind: null });

function errorsOf(s: FormState): Record<string, string> {
  const result = validateForm(s);
  return result.ok ? {} : (result.errors as Record<string, string>);
}

describe('create plans', () => {
  it('create with only a name sends only name', () => {
    const plan = toSavePlan(run(blank(), { type: 'name', value: '  Thai takeout  ' }));
    expect(plan).toEqual({
      create: { kind: 'eat', fields: { name: 'Thai takeout' } },
      labelAdds: [],
      labelRemoves: [],
      newLabels: [],
    });
  });

  it('a touched cost is sent and an untouched default is not', () => {
    const s = run(
      blank(),
      { type: 'name', value: 'Pho' },
      { type: 'field', field: 'cost', value: '$$$' },
      { type: 'link', value: ' https://example.com/pho ' },
      { type: 'notes', value: 'Ask for extra herbs' },
    );
    const plan = toSavePlan(s);
    expect(plan?.create?.fields).toEqual({
      name: 'Pho',
      cost: '$$$',
      link: 'https://example.com/pho',
      notes: 'Ask for extra herbs',
    });
    expect(displayedValue(s, 'how')).toBe('go_out');
  });

  it('cook time and effort appear only when how is cook and are not sent otherwise', () => {
    let s = run(blank(), { type: 'name', value: 'Lasagne' });
    expect(visibleFields(s)).toEqual(['how', 'cost', 'cuisine']);
    s = run(
      s,
      { type: 'field', field: 'how', value: 'cook' },
      { type: 'field', field: 'cookTime', value: 'over_60' },
    );
    expect(visibleFields(s)).toEqual(['how', 'cost', 'cuisine', 'cookTime', 'cookEffort']);
    expect(toSavePlan(s)?.create?.fields).toEqual({
      name: 'Lasagne',
      how: 'cook',
      cookTime: 'over_60',
    });
    s = run(s, { type: 'field', field: 'how', value: 'order_in' });
    expect(visibleFields(s)).toEqual(['how', 'cost', 'cuisine']);
    expect(toSavePlan(s)?.create?.fields).toEqual({ name: 'Lasagne', how: 'order_in' });
  });

  it('timeOfDay and dayType are never visible nor sent', () => {
    for (const kind of ['eat', 'do', 'watch', 'chore'] as const) {
      const s = run(blank(), { type: 'kind', kind });
      const visible = visibleFields(s) as string[];
      for (const hidden of ['timeOfDay', 'dayType', 'name', 'link', 'notes']) {
        expect(visible).not.toContain(hidden);
      }
    }
    const s = run(
      blank(),
      { type: 'name', value: 'Dinner' },
      { type: 'field', field: 'timeOfDay', value: 'evening' },
      { type: 'field', field: 'dayType', value: 'weekend' },
    );
    expect(toSavePlan(s)?.create?.fields).toEqual({ name: 'Dinner' });
  });
});

describe('kind guessing and kind changes', () => {
  it('typing "Thai takeout" guesses eat; a later tap on Chore stops the guess for later typing', () => {
    let s = initialCreate({ filterKind: null, lastKind: 'watch' });
    expect(s.kind).toBe('watch');
    s = run(s, { type: 'name', value: 'Thai takeout' });
    expect(s.kind).toBe('eat');
    expect(s.kindSource).toBe('guess');
    s = run(s, { type: 'kind', kind: 'chore' });
    expect(s.kind).toBe('chore');
    expect(s.kindSource).toBe('user');
    s = run(s, { type: 'name', value: 'Thai takeout pizza' });
    expect(s.kind).toBe('chore');
    expect(s.kindSource).toBe('user');
  });

  it('no match keeps the filter kind, else the last kind, else eat', () => {
    expect(initialCreate({ filterKind: 'do', lastKind: 'watch' })).toMatchObject({
      kind: 'do',
      kindSource: 'filter',
    });
    expect(initialCreate({ filterKind: null, lastKind: 'watch' })).toMatchObject({
      kind: 'watch',
      kindSource: 'last',
    });
    expect(blank()).toMatchObject({ kind: 'eat', kindSource: 'default' });
    const typed = run(initialCreate({ filterKind: 'do', lastKind: 'watch' }), {
      type: 'name',
      value: 'Zzz qqq',
    });
    expect(typed.kind).toBe('do');
    const seeded = initialCreate({
      filterKind: 'do',
      lastKind: null,
      initialName: 'Clean the oven',
    });
    expect(seeded).toMatchObject({ kind: 'chore', kindSource: 'guess', name: 'Clean the oven' });
    // A guess that stops matching falls back to the starting kind.
    const guessed = run(initialCreate({ filterKind: 'do', lastKind: null }), {
      type: 'name',
      value: 'pizza',
    });
    expect(guessed.kind).toBe('eat');
    expect(run(guessed, { type: 'name', value: 'pi' }).kind).toBe('do');
  });

  it('changing kind swaps visible fields and re-fills defaults for untouched ones', () => {
    let s = run(
      blank(),
      { type: 'field', field: 'cost', value: '$$$' },
      { type: 'field', field: 'how', value: 'cook' },
      { type: 'field', field: 'cuisine', value: 'Thai' },
    );
    s = run(s, { type: 'kind', kind: 'do' });
    expect(visibleFields(s)).toEqual(['energy', 'timeNeeded', 'place', 'cost']);
    expect(displayedValue(s, 'energy')).toBe('some');
    expect(displayedValue(s, 'place')).toBe('out');
    expect(displayedValue(s, 'cost')).toBe('$$$');
    expect(s.touched.has('how')).toBe(false);
    expect(s.touched.has('cuisine')).toBe(false);
    s = run(s, { type: 'kind', kind: 'watch' });
    expect(visibleFields(s)).toEqual(['format', 'length', 'genre']);
    expect(displayedValue(s, 'cost')).toBeNull();
    expect(displayedValue(s, 'format')).toBe('movie');
  });
});

describe('edit plans', () => {
  it('edit diffs against ideaView: only the changed field is in the plan', async () => {
    const view = await makeView('eat', { name: 'Thai takeout', cost: '$$', how: 'order_in' });
    const s = run(
      initialEdit(view),
      { type: 'field', field: 'cost', value: '$$$' },
      { type: 'field', field: 'how', value: 'order_in' },
    );
    expect(toSavePlan(s)).toEqual({
      edit: { idea: view.id, fields: { cost: '$$$' } },
      ideaId: view.id,
      labelAdds: [],
      labelRemoves: [],
      newLabels: [],
    });
    expect(isDirty(s)).toBe(true);
  });

  it('clearing notes in edit plans notes: null', async () => {
    const view = await makeView('eat', {
      name: 'Pho',
      notes: 'Cash only',
      link: 'https://a.example',
    });
    const cleared = run(initialEdit(view), { type: 'notes', value: '   ' });
    expect(toSavePlan(cleared)?.edit?.fields).toEqual({ notes: null });
    const unlinked = run(initialEdit(view), { type: 'link', value: '' });
    expect(toSavePlan(unlinked)?.edit?.fields).toEqual({ link: null });
  });

  it('an edit that changed nothing returns a null plan and isDirty is false', async () => {
    const view = await makeView('eat', { name: '  Pho ', notes: 'Cash only' });
    const s = initialEdit(view);
    expect(toSavePlan(s)).toBeNull();
    expect(isDirty(s)).toBe(false);
    const same = run(s, { type: 'field', field: 'cost', value: view.fields['cost'] ?? null });
    expect(toSavePlan(same)).toBeNull();
    expect(isDirty(same)).toBe(false);
  });

  it('labels diff gives labelAdds and labelRemoves', async () => {
    const base = await makeView('do', { name: 'Walk' });
    const view: IdeaView = { ...base, labels: ['std:just-us', 'std:alcohol'] };
    const s = run(initialEdit(view), {
      type: 'labels',
      ids: ['std:alcohol', 'std:outdoors', 'new:Rainy day'],
    });
    const plan = toSavePlan(s);
    expect(plan?.labelAdds).toEqual(['std:outdoors', 'new:Rainy day']);
    expect(plan?.labelRemoves).toEqual(['std:just-us']);
    expect(plan?.newLabels).toEqual(['Rainy day']);
    expect(plan?.edit).toBeUndefined();
    expect(plan?.ideaId).toBe(view.id);
    expect(isDirty(s)).toBe(true);
  });
});

describe('validateForm', () => {
  it('a name of only spaces fails with the copy table message', () => {
    expect(errorsOf(run(blank(), { type: 'name', value: '   ' })).name).toBe(COPY.form.nameError);
    expect(validateForm(run(blank(), { type: 'name', value: 'Pho' }))).toEqual({ ok: true });
  });

  it('a 121 code point name fails; 120 emoji passes', () => {
    const emoji = '\u{1F35C}';
    expect(validateForm(run(blank(), { type: 'name', value: emoji.repeat(120) })).ok).toBe(true);
    const long = errorsOf(run(blank(), { type: 'name', value: emoji.repeat(121) }));
    expect(long.name).toBe(COPY.extra.nameTooLong);
    expect(errorsOf(run(blank(), { type: 'name', value: 'a'.repeat(121) })).name).toBeDefined();
    const notes = errorsOf(
      run(blank(), { type: 'name', value: 'Pho' }, { type: 'notes', value: emoji.repeat(2001) }),
    );
    expect(notes.notes).toBe(COPY.extra.notesTooLong);
  });

  it('a pasted lone surrogate fails with a field error and does not throw', () => {
    const lone = 'Pho \uD83D';
    expect(() => validateForm(run(blank(), { type: 'name', value: lone }))).not.toThrow();
    expect(errorsOf(run(blank(), { type: 'name', value: lone })).name).toBe(
      COPY.extra.badCharacters,
    );
    expect(errorsOf(run(blank(), { type: 'name', value: '\uDE00 Pho' })).name).toBe(
      COPY.extra.badCharacters,
    );
    const inNotes = run(
      blank(),
      { type: 'name', value: 'Pho' },
      { type: 'notes', value: 'x\uDC00' },
    );
    expect(errorsOf(inNotes).notes).toBe(COPY.extra.badCharacters);
    const inLink = run(
      blank(),
      { type: 'name', value: 'Pho' },
      { type: 'link', value: 'https://a.example/\uD83D' },
    );
    expect(errorsOf(inLink).link).toBeDefined();
    // A valid pair is fine.
    expect(validateForm(run(blank(), { type: 'name', value: 'Pho \u{1F35C}' })).ok).toBe(true);
  });

  it('newline in name fails', () => {
    expect(errorsOf(run(blank(), { type: 'name', value: 'Thai\ntakeout' })).name).toBe(
      COPY.extra.nameOneLine,
    );
    expect(validateForm(run(blank(), { type: 'name', value: 'Thai takeout\n' })).ok).toBe(true);
  });

  it('a javascript: link fails, https passes', () => {
    const withLink = (value: string): FormState =>
      run(blank(), { type: 'name', value: 'Pho' }, { type: 'link', value });
    expect(errorsOf(withLink('javascript:alert(1)')).link).toBe(COPY.extra.linkInvalid);
    expect(errorsOf(withLink('example.com')).link).toBe(COPY.extra.linkInvalid);
    expect(errorsOf(withLink('https://')).link).toBe(COPY.extra.linkInvalid);
    expect(errorsOf(withLink('https://a.example/with space')).link).toBe(COPY.extra.linkInvalid);
    expect(validateForm(withLink('https://example.com/a?b=1')).ok).toBe(true);
    expect(validateForm(withLink('HTTP://example.com')).ok).toBe(true);
    expect(validateForm(withLink('')).ok).toBe(true);
    expect(errorsOf(withLink(`https://a.example/${'x'.repeat(2048)}`)).link).toBe(
      COPY.extra.linkTooLong,
    );
  });
});

describe('planChangeKind', () => {
  it('planChangeKind drops a partner-visible reaction by carrying only mine and drops not_for_me for chore', async () => {
    const base = await makeView('eat', { name: 'Oven pizza' });
    const view: IdeaView = { ...base, labels: ['std:just-us'] };
    const kept = planChangeKind(view, 'do', 'love');
    expect(Object.keys(kept).sort()).toEqual(['create', 'labelAdds', 'reaction']);
    expect(kept.reaction).toBe('love');
    expect(kept.labelAdds).toEqual(['std:just-us']);
    expect(planChangeKind(view, 'do', null).reaction).toBeNull();
    expect(planChangeKind(view, 'chore', 'not_for_me').reaction).toBeNull();
    expect(planChangeKind(view, 'chore', 'fine').reaction).toBe('fine');
    expect(planChangeKind(view, 'watch', 'not_for_me').reaction).toBe('not_for_me');
  });

  it('planChangeKind keeps cost when eat becomes do and drops how', async () => {
    const view = await makeView('eat', {
      name: 'Thai takeout',
      cost: '$$$',
      how: 'order_in',
      cuisine: 'Thai',
      link: 'https://a.example',
      notes: 'Extra spicy',
    });
    const plan = planChangeKind(view, 'do', null);
    expect(plan.create.kind).toBe('do');
    expect(plan.create.fields).toEqual({
      name: 'Thai takeout',
      cost: '$$$',
      link: 'https://a.example',
      notes: 'Extra spicy',
    });
    expect(plan.create.fields).not.toHaveProperty('how');
    expect(plan.create.fields).not.toHaveProperty('cuisine');
  });
});
