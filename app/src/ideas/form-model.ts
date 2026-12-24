// The add and edit form as pure state (ideas-screens design 6.4). No React, no I/O, no clock:
// a reducer, a validator and a save plan. The screen keeps a FormState, feeds it FormActions,
// and hands toSavePlan(state) to the write flow.
//
// Privacy: planChangeKind receives the person's own reaction as a parameter. Nothing here reads
// reactions from a model, and the plan carries that one value and no other.

import {
  FIELD_SPECS,
  KIND_DEFAULTS,
  LIMITS,
  fieldAppliesTo,
  guessKind,
  isFieldName,
} from '@buridan/core';
import type { FieldName, FieldValue, IdeaView, Kind, Reaction } from '@buridan/core';
import { COPY } from './copy';

type FieldMap = Partial<Record<FieldName, FieldValue>>;

export interface FormState {
  mode: 'create' | 'edit';
  ideaId: string | null;
  kind: Kind;
  kindSource: 'guess' | 'filter' | 'last' | 'default' | 'user' | 'existing';
  /** Where the kind comes from when the name matches no guess (the filter chip, the last kind, eat). */
  fallbackKind: Kind;
  fallbackSource: 'filter' | 'last' | 'default' | 'existing';
  name: string;
  /** Values the person set. Only fields in `touched` are read from here. */
  values: FieldMap;
  touched: ReadonlySet<FieldName>;
  link: string;
  notes: string;
  labels: string[];
  baseline: IdeaView | null;
}

export type FormAction =
  | { type: 'name'; value: string }
  | { type: 'kind'; kind: Kind }
  | { type: 'field'; field: FieldName; value: FieldValue }
  | { type: 'link'; value: string }
  | { type: 'notes'; value: string }
  | { type: 'labels'; ids: string[] };

export type FormErrors = Partial<Record<'name' | 'link' | 'notes' | FieldName, string>>;

export interface SavePlan {
  create?: { kind: Kind; fields: FieldMap };
  edit?: { idea: string; fields: FieldMap };
  /**
   * The idea an edit plan is about. Always set on an edit plan, so a plan that only changes
   * labels (no `edit`) still says which idea to attach them to. Absent on a create plan.
   */
  ideaId?: string;
  /**
   * Label ids to attach. A label that does not exist yet appears as `new:<name>` (see
   * NEW_LABEL_PREFIX); the write flow creates it and swaps in the real id.
   */
  labelAdds: string[];
  labelRemoves: string[];
  /** The names of the labels to create first, one per `new:` entry in labelAdds. */
  newLabels: string[];
}

/** Prefix of the placeholder id the label picker uses for a label that is not created yet. */
export const NEW_LABEL_PREFIX = 'new:';

/** The placeholder id for a label that does not exist yet. */
export function newLabelId(name: string): string {
  return `${NEW_LABEL_PREFIX}${name}`;
}

// Fields with their own control or that the screens never show (design 14.1).
const HIDDEN_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'link',
  'notes',
  'timeOfDay',
  'dayType',
]);

// The same pattern core accepts for a link, so the form never passes a link core would reject.
// A plain pattern, not `new URL`: it needs nothing from Hermes and cannot disagree with core.
const LINK_PATTERN = /^https?:\/\/[^/\s?#]+\S*$/i;

/** True for an http or https address, the only kind of link the form makes tappable. */
export function isWebLink(text: string): boolean {
  const link = text.trim();
  return link !== '' && LINK_PATTERN.test(link);
}

function kindFields(kind: Kind): FieldName[] {
  return Object.keys(KIND_DEFAULTS[kind]).filter(isFieldName);
}

function withKind(s: FormState, kind: Kind, source: FormState['kindSource']): FormState {
  if (kind === s.kind) return source === s.kindSource ? s : { ...s, kindSource: source };
  const allowed = new Set<string>(kindFields(kind));
  const touched = new Set<FieldName>();
  const values: FieldMap = {};
  for (const f of s.touched) {
    if (!allowed.has(f)) continue;
    touched.add(f);
    values[f] = s.values[f] ?? null;
  }
  return { ...s, kind, kindSource: source, touched, values };
}

/**
 * A new idea form. The kind is the active filter chip, else the kind used last, else eat; a
 * name that guessKind recognises overrides it. Nothing is touched yet.
 */
export function initialCreate(p: {
  filterKind: Kind | null;
  lastKind: Kind | null;
  initialName?: string;
}): FormState {
  const [fallbackKind, fallbackSource] =
    p.filterKind !== null
      ? ([p.filterKind, 'filter'] as const)
      : p.lastKind !== null
        ? ([p.lastKind, 'last'] as const)
        : (['eat', 'default'] as const);
  const base: FormState = {
    mode: 'create',
    ideaId: null,
    kind: fallbackKind,
    kindSource: fallbackSource,
    fallbackKind,
    fallbackSource,
    name: '',
    values: {},
    touched: new Set(),
    link: '',
    notes: '',
    labels: [],
    baseline: null,
  };
  if (p.initialName === undefined) return base;
  return formReducer(base, { type: 'name', value: p.initialName });
}

/** An edit form for an existing idea. The kind is fixed; nothing is touched until the person edits. */
export function initialEdit(view: IdeaView): FormState {
  return {
    mode: 'edit',
    ideaId: view.id,
    kind: view.kind,
    kindSource: 'existing',
    fallbackKind: view.kind,
    fallbackSource: 'existing',
    name: view.fields['name'] ?? '',
    values: {},
    touched: new Set(),
    link: view.fields['link'] ?? '',
    notes: view.fields['notes'] ?? '',
    labels: [...view.labels],
    baseline: view,
  };
}

/**
 * Applies one action. A name change re-runs guessKind until the person taps a kind chip, and a
 * guess that stops matching returns to the fallback kind. A kind change keeps touched fields
 * the new kind also has (cost) and drops the rest. In edit mode the kind never changes.
 */
export function formReducer(s: FormState, a: FormAction): FormState {
  switch (a.type) {
    case 'name': {
      const next = { ...s, name: a.value };
      if (s.mode !== 'create' || s.kindSource === 'user') return next;
      const guess = guessKind(a.value);
      return guess !== null
        ? withKind(next, guess, 'guess')
        : withKind(next, s.fallbackKind, s.fallbackSource);
    }
    case 'kind':
      return s.mode === 'edit' ? s : withKind(s, a.kind, 'user');
    case 'field': {
      if (HIDDEN_FIELDS.has(a.field) || !(a.field in KIND_DEFAULTS[s.kind])) return s;
      const touched = new Set(s.touched);
      touched.add(a.field);
      return { ...s, touched, values: { ...s.values, [a.field]: a.value } };
    }
    case 'link':
      return { ...s, link: a.value };
    case 'notes':
      return { ...s, notes: a.value };
    case 'labels':
      return { ...s, labels: [...a.ids] };
  }
}

/**
 * The value a field control shows: the person's value if touched, else the saved idea's value
 * (edit), else the kind's default. The name, link and notes read from their own state.
 */
export function displayedValue(s: FormState, f: FieldName): FieldValue {
  if (f === 'name') return s.name;
  if (f === 'link') return s.link === '' ? null : s.link;
  if (f === 'notes') return s.notes === '' ? null : s.notes;
  if (s.touched.has(f)) return s.values[f] ?? null;
  const saved = s.baseline?.fields[f];
  if (saved !== undefined) return saved;
  return KIND_DEFAULTS[s.kind][f] ?? null;
}

/**
 * The fields the form draws as chips or inputs, in the kind's order. Never name, link, notes,
 * timeOfDay or dayType. Cook time and effort show only while the effective How is cook.
 */
export function visibleFields(s: FormState): FieldName[] {
  const effective: Record<string, FieldValue> = {};
  for (const f of kindFields(s.kind)) effective[f] = displayedValue(s, f);
  return kindFields(s.kind).filter(
    (f) => !HIDDEN_FIELDS.has(f) && fieldAppliesTo(s.kind, f, effective),
  );
}

type TextProblem = 'bad' | 'newline' | null;

// Lone surrogates, control characters and bidi overrides (the same units core rejects) are
// 'bad'; a tab or newline in a one-line field is 'newline'. A plain loop, no property escapes.
function textProblem(value: string, multiline: boolean): TextProblem {
  let newline = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return 'bad';
      i += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return 'bad';
    if (code === 0x09 || code === 0x0a) {
      if (!multiline) newline = true;
      continue;
    }
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return 'bad';
    }
  }
  return newline ? 'newline' : null;
}

// Length in code points, with a cheap exit for a string that cannot fit even as code points.
function exceeds(value: string, max: number): boolean {
  if (value.length > max * 2) return true;
  return Array.from(value).length > max;
}

function textFieldValue(v: FieldValue | undefined): string | null {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Checks what the person typed. Name: not blank, one line, no stray surrogates or control
 * characters, at most LIMITS.name code points. Link: empty, or an http or https address within
 * LIMITS.link. Notes: within LIMITS.notes. Visible text fields (cuisine, genre) within their
 * limits. Errors are keyed by field, with copy from COPY.
 */
export function validateForm(s: FormState): { ok: true } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};

  const name = s.name.trim();
  if (name === '') errors.name = COPY.form.nameError;
  else {
    const problem = textProblem(name, false);
    if (problem === 'bad') errors.name = COPY.extra.badCharacters;
    else if (problem === 'newline') errors.name = COPY.extra.nameOneLine;
    else if (exceeds(name, LIMITS.name)) errors.name = COPY.extra.nameTooLong;
  }

  const link = s.link.trim();
  if (link !== '') {
    if (textProblem(link, false) === 'bad') errors.link = COPY.extra.badCharacters;
    else if (exceeds(link, LIMITS.link)) errors.link = COPY.extra.linkTooLong;
    else if (!LINK_PATTERN.test(link)) errors.link = COPY.extra.linkInvalid;
  }

  if (s.notes.trim() !== '') {
    if (textProblem(s.notes, true) === 'bad') errors.notes = COPY.extra.badCharacters;
    else if (exceeds(s.notes, LIMITS.notes)) errors.notes = COPY.extra.notesTooLong;
  }

  for (const f of visibleFields(s)) {
    const spec = FIELD_SPECS[f];
    if (spec.type !== 'text' || !s.touched.has(f)) continue;
    const value = textFieldValue(s.values[f]);
    if (value === null) continue;
    if (textProblem(value, false) !== null) errors[f] = COPY.extra.badCharacters;
    else if (exceeds(value, spec.max)) errors[f] = COPY.extra.fieldTooLong;
  }

  return Object.keys(errors).length === 0 ? { ok: true } : { ok: false, errors };
}

// The value to send for a touched visible field: text is trimmed and an empty one becomes null.
function sendableValue(s: FormState, f: FieldName): FieldValue {
  const value = displayedValue(s, f);
  return FIELD_SPECS[f].type === 'text' ? textFieldValue(value) : value;
}

function labelDiff(s: FormState): Pick<SavePlan, 'labelAdds' | 'labelRemoves' | 'newLabels'> {
  const before = new Set(s.baseline?.labels ?? []);
  const after = new Set(s.labels);
  const labelAdds = [...after].filter((id) => !before.has(id));
  const labelRemoves = [...before].filter((id) => !after.has(id));
  const newLabels = labelAdds
    .filter((id) => id.startsWith(NEW_LABEL_PREFIX))
    .map((id) => id.slice(NEW_LABEL_PREFIX.length));
  return { labelAdds, labelRemoves, newLabels };
}

/**
 * What to write. Create: the trimmed name, each touched visible field, and a non-empty link and
 * notes; untouched defaults are not sent. Edit: only values that differ from the idea as saved,
 * a cleared link, notes or text field as null; null when nothing at all changed (labels
 * included). The plan assumes validateForm passed.
 */
export function toSavePlan(s: FormState): SavePlan | null {
  const labels = labelDiff(s);
  const link = textFieldValue(s.link);
  const notes = s.notes.trim() === '' ? null : s.notes;

  if (s.mode === 'create') {
    const fields: FieldMap = { name: s.name.trim() };
    for (const f of visibleFields(s)) {
      if (!s.touched.has(f)) continue;
      const value = sendableValue(s, f);
      if (value !== null) fields[f] = value;
    }
    if (link !== null) fields.link = link;
    if (notes !== null) fields.notes = notes;
    return { create: { kind: s.kind, fields }, ...labels };
  }

  const base = s.baseline;
  if (base === null || s.ideaId === null) return null;
  const fields: FieldMap = {};
  const savedName = base.fields['name'] ?? '';
  if (s.name !== savedName && s.name.trim() !== savedName) fields.name = s.name.trim();
  for (const f of visibleFields(s)) {
    if (!s.touched.has(f)) continue;
    const value = sendableValue(s, f);
    const saved = base.fields[f] ?? KIND_DEFAULTS[s.kind][f] ?? null;
    if (value !== saved) fields[f] = value;
  }
  if (link !== (base.fields['link'] ?? null)) fields.link = link;
  if (notes !== (base.fields['notes'] ?? null)) fields.notes = notes;

  const hasFields = Object.keys(fields).length > 0;
  const hasLabels = labels.labelAdds.length > 0 || labels.labelRemoves.length > 0;
  if (!hasFields && !hasLabels) return null;
  return {
    ...(hasFields ? { edit: { idea: s.ideaId, fields } } : {}),
    ideaId: s.ideaId,
    ...labels,
  };
}

/**
 * True when closing the form would lose something. Create: any text, touched field or label.
 * Edit: the plan is not null.
 */
export function isDirty(s: FormState): boolean {
  if (s.mode === 'edit') return toSavePlan(s) !== null;
  return (
    s.name.trim() !== '' ||
    s.link.trim() !== '' ||
    s.notes.trim() !== '' ||
    s.touched.size > 0 ||
    s.labels.length > 0
  );
}

/**
 * The plan for "Change kind" (kind is immutable, so this is a new idea). It carries the name,
 * link, notes, labels, the fields both kinds have with the saved values, and only the person's
 * own reaction, passed in by the caller. A not_for_me does not exist for a chore, so it is
 * dropped there. A time of day or day type of "any" is the default and is not carried.
 */
export function planChangeKind(
  view: IdeaView,
  newKind: Kind,
  mine: Reaction | null,
): {
  create: { kind: Kind; fields: FieldMap };
  labelAdds: string[];
  reaction: Reaction | null;
} {
  const fields: FieldMap = { name: view.fields['name'] ?? '' };
  const had = new Set<string>(kindFields(view.kind));
  for (const f of kindFields(newKind)) {
    if (f === 'name' || !had.has(f)) continue;
    const value = view.fields[f];
    if (value === undefined || value === null) continue;
    if ((f === 'timeOfDay' || f === 'dayType') && value === 'any') continue;
    fields[f] = value;
  }
  const merged: Record<string, FieldValue> = { ...KIND_DEFAULTS[newKind], ...fields };
  for (const f of Object.keys(fields).filter(isFieldName)) {
    if (!fieldAppliesTo(newKind, f, merged)) delete fields[f];
  }
  return {
    create: { kind: newKind, fields },
    labelAdds: [...view.labels],
    reaction: newKind === 'chore' && mine === 'not_for_me' ? null : mine,
  };
}
