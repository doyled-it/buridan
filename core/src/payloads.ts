import {
  COSTS,
  FIELD_SPECS,
  LEVELS,
  LIMITS,
  METHODS,
  PLACES,
  SETTING_DEFAULTS,
  TIME_NEEDED,
  isFieldName,
  isKind,
  isReaction,
  isSettingKey,
  isStarterLabel,
  type Conditions,
  type FieldName,
  type FieldValue,
  type Kind,
  type Reaction,
  type SettingKey,
  type SettingValue,
} from './kinds';
import { isOpKey, utf8Length } from './ops';

/** Operation type numbers in the data-model range of the sync protocol (0x0100 to 0x7FFF). */
export const OP = {
  IDEA_CREATE: 0x0100,
  IDEA_EDIT: 0x0101,
  IDEA_DELETE: 0x0102,
  IDEA_RESTORE: 0x0103,
  LABEL_ADD: 0x0110,
  LABEL_REMOVE: 0x0111,
  REACTION_SET: 0x0120,
  LABEL_CREATE: 0x0130,
  LABEL_EDIT: 0x0131,
  SETTING_SET: 0x0140,
  PRESET_CREATE: 0x0150,
  PRESET_EDIT: 0x0151,
  HISTORY_ADD: 0x0160,
  HISTORY_VOID: 0x0161,
  /** 0x0200 to 0x02FF: private ideas (privacy epic). Reserved, kept but not applied. */
  PRIVATE_FIRST: 0x0200,
  PRIVATE_LAST: 0x02ff,
  /** 0x0300: starts a decision. 0x0301 to 0x03FF: later events of a decision (the deciding issue). */
  DECISION_START: 0x0300,
  DECISION_EVENT_FIRST: 0x0301,
  DECISION_EVENT_LAST: 0x03ff,
  /** 0x0400 to 0x04FF: chore preferences (chores epic). Reserved, kept but not applied. */
  CHORE_PREFS_FIRST: 0x0400,
  CHORE_PREFS_LAST: 0x04ff,
} as const;

export type Effect =
  | { t: 'idea_create'; kind: Kind; fields: Partial<Record<FieldName, FieldValue>> }
  | { t: 'idea_edit'; idea: string; fields: Partial<Record<FieldName, FieldValue>> }
  | { t: 'idea_delete'; idea: string }
  | { t: 'idea_restore'; idea: string }
  | { t: 'label_add'; idea: string; label: string }
  | { t: 'label_remove'; idea: string; label: string; observed: string[] }
  | { t: 'reaction_set'; idea: string; value: Reaction | null }
  | { t: 'label_create'; name: string }
  | { t: 'label_edit'; label: string; name?: string; removed?: boolean }
  | { t: 'setting_set'; key: SettingKey; value: SettingValue }
  | { t: 'preset_create'; name: string; conditions: Conditions }
  | { t: 'preset_edit'; preset: string; name?: string; conditions?: Conditions; deleted?: boolean }
  | {
      t: 'history_add';
      idea: string;
      name: string;
      kind: Kind;
      date: string;
      decision: string | null;
    }
  | { t: 'history_void'; entry: string; voided: boolean }
  | { t: 'decision_start'; body: Record<string, unknown> }
  | { t: 'decision_event'; decision: string; body: Record<string, unknown> };

export type Parsed =
  | { ok: true; effect: Effect }
  /** Valid type, bad payload: dropped the same way on every phone. */
  | { ok: false; verdict: 'invalid'; reason: string }
  /** A type this version does not know: kept and re-applied after an update. */
  | { ok: false; verdict: 'unsupported' }
  /** Not a data-model type at all (system or later-stage ranges): not for the core. */
  | { ok: false; verdict: 'not_data' };

type R<T> = { ok: true; value: T } | { ok: false; reason: string };
const ok = <T>(value: T): R<T> => ({ ok: true, value });
const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

function isPlainObject(x: unknown): x is Record<string, unknown> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x) as unknown;
  return proto === Object.prototype || proto === null;
}

function checkKeys(
  obj: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): string | null {
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return `missing ${key}`;
  }
  for (const key of Object.keys(obj)) {
    if (!required.includes(key) && !optional.includes(key)) return `unknown key ${key}`;
  }
  return null;
}

/** C0 and C1 controls other than tab and newline, and the bidi override characters. */
function isForbiddenUnit(code: number): boolean {
  return (
    (code <= 0x1f && code !== 0x09 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function hasForbiddenText(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (isForbiddenUnit(code)) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true; // lone high surrogate
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true; // lone low surrogate
    }
  }
  return false;
}

const LINE_BREAKS = /[\t\n]/;

function codePointLength(value: string): number {
  let n = 0;
  for (const _ of value) {
    void _;
    n += 1;
  }
  return n;
}

function text(
  value: unknown,
  max: number,
  label: string,
  mustHaveContent = false,
  multiline = false,
): R<string> {
  if (typeof value !== 'string') return bad(`${label} must be a string`);
  // A string over twice the limit cannot fit even in code points; reject before walking it.
  if (value.length > max * 2 || codePointLength(value) > max) return bad(`${label} too long`);
  if (hasForbiddenText(value)) return bad(`${label} has bad characters`);
  if (!multiline && LINE_BREAKS.test(value)) return bad(`${label} must be one line`);
  if (mustHaveContent && value.trim().length === 0) return bad(`${label} is empty`);
  return ok(value);
}

function fieldValue(name: FieldName, value: unknown): R<FieldValue> {
  const spec = FIELD_SPECS[name];
  if (spec.type === 'enum') {
    if (typeof value === 'string' && (spec.values as readonly string[]).includes(value)) {
      return ok(value);
    }
    return bad(`bad value for ${name}`);
  }
  if (value === null) return spec.nullable ? ok(null) : bad(`${name} cannot be null`);
  const checked = text(value, spec.max, name, name === 'name', name === 'notes');
  if (!checked.ok) return checked;
  // Only web links: the app opens these, so no javascript: or intent: schemes.
  if (name === 'link' && !/^https?:\/\/[^/\s?#]+\S*$/i.test(checked.value))
    return bad('link must be http or https');
  return ok(checked.value);
}

function fieldMap(
  value: unknown,
  mode: 'create' | 'edit',
): R<Partial<Record<FieldName, FieldValue>>> {
  if (!isPlainObject(value)) return bad('fields must be an object');
  const names = Object.keys(value);
  if (mode === 'edit' && names.length === 0) return bad('no fields');
  if (mode === 'create' && !names.includes('name')) return bad('create needs a name');
  const out: Partial<Record<FieldName, FieldValue>> = {};
  for (const key of names) {
    if (!isFieldName(key)) return bad(`unknown field ${key}`);
    const checked = fieldValue(key, value[key]);
    if (!checked.ok) return checked;
    out[key] = checked.value;
  }
  return ok(out);
}

function ideaId(value: unknown): R<string> {
  return isOpKey(value) ? ok(value) : bad('bad idea id');
}

function labelId(value: unknown): R<string> {
  if (isOpKey(value)) return ok(value);
  if (typeof value === 'string' && isStarterLabel(value)) return ok(value);
  return bad('bad label id');
}

function isEnumValue(values: readonly string[], value: unknown): value is string {
  return typeof value === 'string' && values.includes(value);
}

function labelList(value: unknown, label: string): R<string[]> {
  if (!Array.isArray(value)) return bad(`${label} must be a list`);
  if (value.length > LIMITS.conditionLabels) return bad(`${label} too long`);
  const out: string[] = [];
  for (const item of value as unknown[]) {
    const id = labelId(item);
    if (!id.ok) return id;
    out.push(id.value);
  }
  const sorted = [...new Set(out)].sort();
  return ok(sorted);
}

/** Validates and normalises tonight's conditions (also used by presets). */
export function parseConditions(value: unknown): R<Conditions> {
  if (!isPlainObject(value)) return bad('conditions must be an object');
  const keyError = checkKeys(
    value,
    [],
    ['kind', 'energy', 'time', 'place', 'costMax', 'require', 'exclude'],
  );
  if (keyError) return bad(keyError);
  const out: Conditions = {};
  if (value['kind'] !== undefined) {
    if (!isKind(value['kind'])) return bad('bad kind');
    out.kind = value['kind'];
  }
  if (value['energy'] !== undefined) {
    if (!isEnumValue(LEVELS, value['energy'])) return bad('bad energy');
    out.energy = value['energy'] as Conditions['energy'];
  }
  if (value['time'] !== undefined) {
    if (!isEnumValue(TIME_NEEDED, value['time'])) return bad('bad time');
    out.time = value['time'] as Conditions['time'];
  }
  if (value['place'] !== undefined) {
    if (!isEnumValue(PLACES, value['place'])) return bad('bad place');
    out.place = value['place'] as Conditions['place'];
  }
  if (value['costMax'] !== undefined) {
    if (!isEnumValue(COSTS, value['costMax'])) return bad('bad cost');
    out.costMax = value['costMax'] as Conditions['costMax'];
  }
  if (value['require'] !== undefined) {
    const list = labelList(value['require'], 'require');
    if (!list.ok) return list;
    out.require = list.value;
  }
  if (value['exclude'] !== undefined) {
    const list = labelList(value['exclude'], 'exclude');
    if (!list.ok) return list;
    out.exclude = list.value;
  }
  return ok(out);
}

function settingValue(key: SettingKey, value: unknown): R<SettingValue> {
  switch (key) {
    case 'defaultOptionCount':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= LIMITS.minOptions &&
        value <= LIMITS.maxOptions
        ? ok(value)
        : bad('option count must be 2 to 10');
    case 'defaultMethod':
      return isEnumValue(METHODS, value) ? ok(value) : bad('unknown method');
    case 'ratingMode':
      return value === 'balanced' || value === 'safe' ? ok(value) : bad('bad rating mode');
    case 'freshSlot':
      return typeof value === 'boolean' ? ok(value) : bad('freshSlot must be true or false');
  }
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    y >= 2000 &&
    y <= 9999 &&
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

function boolean(value: unknown, label: string): R<boolean> {
  return typeof value === 'boolean' ? ok(value) : bad(`${label} must be true or false`);
}

function parseIdeaOps(type: number, p: Record<string, unknown>): R<Effect> {
  switch (type) {
    case OP.IDEA_CREATE: {
      const err = checkKeys(p, ['kind', 'fields']);
      if (err) return bad(err);
      if (!isKind(p['kind'])) return bad('bad kind');
      const fields = fieldMap(p['fields'], 'create');
      if (!fields.ok) return fields;
      return ok({ t: 'idea_create', kind: p['kind'], fields: fields.value });
    }
    case OP.IDEA_EDIT: {
      const err = checkKeys(p, ['idea', 'fields']);
      if (err) return bad(err);
      const idea = ideaId(p['idea']);
      if (!idea.ok) return idea;
      const fields = fieldMap(p['fields'], 'edit');
      if (!fields.ok) return fields;
      return ok({ t: 'idea_edit', idea: idea.value, fields: fields.value });
    }
    case OP.IDEA_DELETE:
    case OP.IDEA_RESTORE: {
      const err = checkKeys(p, ['idea']);
      if (err) return bad(err);
      const idea = ideaId(p['idea']);
      if (!idea.ok) return idea;
      return ok({ t: type === OP.IDEA_DELETE ? 'idea_delete' : 'idea_restore', idea: idea.value });
    }
    case OP.LABEL_ADD: {
      const err = checkKeys(p, ['idea', 'label']);
      if (err) return bad(err);
      const idea = ideaId(p['idea']);
      if (!idea.ok) return idea;
      const label = labelId(p['label']);
      if (!label.ok) return label;
      return ok({ t: 'label_add', idea: idea.value, label: label.value });
    }
    case OP.LABEL_REMOVE: {
      const err = checkKeys(p, ['idea', 'label', 'observed']);
      if (err) return bad(err);
      const idea = ideaId(p['idea']);
      if (!idea.ok) return idea;
      const label = labelId(p['label']);
      if (!label.ok) return label;
      const observed = p['observed'];
      if (!Array.isArray(observed) || observed.length > LIMITS.observedTags) {
        return bad('observed must be a short list');
      }
      if (!(observed as unknown[]).every(isOpKey)) return bad('bad observed tag');
      return ok({
        t: 'label_remove',
        idea: idea.value,
        label: label.value,
        observed: [...new Set(observed as string[])].sort(),
      });
    }
    case OP.REACTION_SET: {
      const err = checkKeys(p, ['idea', 'value']);
      if (err) return bad(err);
      const idea = ideaId(p['idea']);
      if (!idea.ok) return idea;
      const value = p['value'];
      if (value !== null && !isReaction(value)) return bad('bad reaction');
      return ok({ t: 'reaction_set', idea: idea.value, value });
    }
  }
  return bad('not an idea op');
}

function parseOther(type: number, p: Record<string, unknown>): R<Effect> {
  switch (type) {
    case OP.LABEL_CREATE: {
      const err = checkKeys(p, ['name']);
      if (err) return bad(err);
      const name = text(p['name'], LIMITS.labelName, 'name', true);
      if (!name.ok) return name;
      return ok({ t: 'label_create', name: name.value });
    }
    case OP.LABEL_EDIT: {
      const err = checkKeys(p, ['label'], ['name', 'removed']);
      if (err) return bad(err);
      const label = labelId(p['label']);
      if (!label.ok) return label;
      if (p['name'] === undefined && p['removed'] === undefined) return bad('no change');
      const effect: Effect = { t: 'label_edit', label: label.value };
      if (p['name'] !== undefined) {
        const name = text(p['name'], LIMITS.labelName, 'name', true);
        if (!name.ok) return name;
        effect.name = name.value;
      }
      if (p['removed'] !== undefined) {
        const removed = boolean(p['removed'], 'removed');
        if (!removed.ok) return removed;
        effect.removed = removed.value;
      }
      return ok(effect);
    }
    case OP.SETTING_SET: {
      const err = checkKeys(p, ['key', 'value']);
      if (err) return bad(err);
      const key = p['key'];
      if (typeof key !== 'string' || !isSettingKey(key)) return bad('unknown setting');
      const value = settingValue(key, p['value']);
      if (!value.ok) return value;
      return ok({ t: 'setting_set', key, value: value.value });
    }
    case OP.PRESET_CREATE: {
      const err = checkKeys(p, ['name', 'conditions']);
      if (err) return bad(err);
      const name = text(p['name'], LIMITS.presetName, 'name', true);
      if (!name.ok) return name;
      const conditions = parseConditions(p['conditions']);
      if (!conditions.ok) return conditions;
      return ok({ t: 'preset_create', name: name.value, conditions: conditions.value });
    }
    case OP.PRESET_EDIT: {
      const err = checkKeys(p, ['preset'], ['name', 'conditions', 'deleted']);
      if (err) return bad(err);
      const preset = ideaId(p['preset']);
      if (!preset.ok) return bad('bad preset id');
      if (p['name'] === undefined && p['conditions'] === undefined && p['deleted'] === undefined) {
        return bad('no change');
      }
      const effect: Effect = { t: 'preset_edit', preset: preset.value };
      if (p['name'] !== undefined) {
        const name = text(p['name'], LIMITS.presetName, 'name', true);
        if (!name.ok) return name;
        effect.name = name.value;
      }
      if (p['conditions'] !== undefined) {
        const conditions = parseConditions(p['conditions']);
        if (!conditions.ok) return conditions;
        effect.conditions = conditions.value;
      }
      if (p['deleted'] !== undefined) {
        const deleted = boolean(p['deleted'], 'deleted');
        if (!deleted.ok) return deleted;
        effect.deleted = deleted.value;
      }
      return ok(effect);
    }
    case OP.HISTORY_ADD: {
      const err = checkKeys(p, ['idea', 'name', 'kind', 'date'], ['decision']);
      if (err) return bad(err);
      const idea = ideaId(p['idea']);
      if (!idea.ok) return idea;
      const name = text(p['name'], LIMITS.name, 'name', true);
      if (!name.ok) return name;
      if (!isKind(p['kind'])) return bad('bad kind');
      if (!isRealDate(p['date'])) return bad('bad date');
      let decision: string | null = null;
      if (p['decision'] !== undefined) {
        if (!isOpKey(p['decision'])) return bad('bad decision id');
        decision = p['decision'];
      }
      return ok({
        t: 'history_add',
        idea: idea.value,
        name: name.value,
        kind: p['kind'],
        date: p['date'],
        decision,
      });
    }
    case OP.HISTORY_VOID: {
      const err = checkKeys(p, ['entry', 'voided']);
      if (err) return bad(err);
      if (!isOpKey(p['entry'])) return bad('bad entry id');
      const voided = boolean(p['voided'], 'voided');
      if (!voided.ok) return voided;
      return ok({ t: 'history_void', entry: p['entry'], voided: voided.value });
    }
  }
  return bad('not a known op');
}

const KNOWN_TYPES: ReadonlySet<number> = new Set<number>([
  OP.IDEA_CREATE,
  OP.IDEA_EDIT,
  OP.IDEA_DELETE,
  OP.IDEA_RESTORE,
  OP.LABEL_ADD,
  OP.LABEL_REMOVE,
  OP.REACTION_SET,
  OP.LABEL_CREATE,
  OP.LABEL_EDIT,
  OP.SETTING_SET,
  OP.PRESET_CREATE,
  OP.PRESET_EDIT,
  OP.HISTORY_ADD,
  OP.HISTORY_VOID,
]);

/**
 * Every op type this version understands: the set the sync client passes to the
 * receiver as `knownOpTypes`. It equals `isKnownType` over the whole u16 range
 * (a test checks that). `device_add` (0x0001) is the envelope layer's, not here.
 */
export const KNOWN_OP_TYPES: ReadonlySet<number> = new Set<number>([
  ...KNOWN_TYPES,
  OP.DECISION_START,
  ...Array.from(
    { length: OP.DECISION_EVENT_LAST - OP.DECISION_EVENT_FIRST + 1 },
    (_, i) => OP.DECISION_EVENT_FIRST + i,
  ),
]);

/** True for type numbers this version understands. Used by tests to cover the whole registry. */
export function isKnownType(type: number): boolean {
  return KNOWN_TYPES.has(type) || type === OP.DECISION_START || isDecisionEventType(type);
}

export function isDecisionEventType(type: number): boolean {
  return type >= OP.DECISION_EVENT_FIRST && type <= OP.DECISION_EVENT_LAST;
}

/** Maximum nesting of a payload. Keeps every later walk (stringify, canonical form) safely shallow. */
export const PAYLOAD_MAX_DEPTH = 32;

function withinDepth(value: unknown, depth: number): boolean {
  if (typeof value !== 'object' || value === null) return true;
  if (depth > PAYLOAD_MAX_DEPTH) return false;
  const children = Array.isArray(value) ? (value as unknown[]) : Object.values(value);
  return children.every((child) => withinDepth(child, depth + 1));
}

function jsonSize(payload: unknown): number | null {
  if (!withinDepth(payload, 1)) return null;
  try {
    const encoded = JSON.stringify(payload);
    return encoded === undefined ? null : utf8Length(encoded);
  } catch {
    return null;
  }
}

/**
 * Checks an op's type and payload. Pure: it looks at nothing but its inputs, so
 * every phone reaches the same verdict.
 */
export function parseOp(type: number, payload: unknown): Parsed {
  if (!Number.isInteger(type) || type < 0x0100 || type > 0x7fff) {
    return { ok: false, verdict: 'not_data' };
  }
  const size = jsonSize(payload);
  if (size === null || size > LIMITS.payloadBytes) {
    return { ok: false, verdict: 'invalid', reason: 'payload too large, too deep or not JSON' };
  }
  const reserved =
    (type >= OP.PRIVATE_FIRST && type <= OP.PRIVATE_LAST) ||
    (type >= OP.CHORE_PREFS_FIRST && type <= OP.CHORE_PREFS_LAST);
  if (reserved || !isKnownType(type)) return { ok: false, verdict: 'unsupported' };
  if (!isPlainObject(payload)) {
    return { ok: false, verdict: 'invalid', reason: 'payload must be an object' };
  }

  if (type === OP.DECISION_START) {
    return { ok: true, effect: { t: 'decision_start', body: payload } };
  }
  if (isDecisionEventType(type)) {
    const decision = payload['d'];
    if (!isOpKey(decision)) return { ok: false, verdict: 'invalid', reason: 'bad decision id' };
    return { ok: true, effect: { t: 'decision_event', decision, body: payload } };
  }

  const parsed =
    type <= OP.REACTION_SET && type !== OP.LABEL_CREATE
      ? parseIdeaOps(type, payload)
      : parseOther(type, payload);
  return parsed.ok
    ? { ok: true, effect: parsed.value }
    : { ok: false, verdict: 'invalid', reason: parsed.reason };
}

export { SETTING_DEFAULTS };
