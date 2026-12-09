import type {
  FieldName,
  FieldValue,
  Kind,
  Reaction,
  SettingKey,
  SettingValue,
  Conditions,
} from './kinds';
import { isHlc } from './hlc';
import {
  compareStamps,
  isCounter,
  isDeviceId,
  keyOf,
  type Op,
  type Roster,
  type Slot,
  type Stamp,
} from './ops';
import { OP, parseOp, type Effect } from './payloads';

/** A last-writer-wins register: the value written by the op that is latest in the total order. */
export interface Reg<T> {
  value: T;
  at: Stamp;
}

export interface Birth {
  by: Slot;
  at: Stamp;
}

export interface IdeaRec {
  id: string;
  /** Present once the create op has arrived. Edits that arrive first wait here. */
  born?: Birth & { kind: Kind };
  fields: Map<string, Reg<FieldValue>>;
  deleted?: Reg<boolean>;
  /** Add-wins set per label: a label is on the idea while some add tag has not been observed by a remove. */
  labels: Map<string, { adds: Set<string>; removed: Set<string> }>;
}

export interface LabelRec {
  id: string;
  born?: Birth;
  name?: Reg<string>;
  removed?: Reg<boolean>;
}

export interface PresetRec {
  id: string;
  born?: Birth;
  name?: Reg<string>;
  conditions?: Reg<Conditions>;
  deleted?: Reg<boolean>;
}

export interface HistoryRec {
  key: string;
  at: Stamp;
  idea: string;
  name: string;
  kind: Kind;
  date: string;
  decision: string | null;
}

/** A decision event as stored. The deciding module gives `body` its meaning. */
export interface DecisionEventRec {
  key: string;
  type: number;
  at: Stamp;
  body: Record<string, unknown>;
}

export interface UnsupportedRec {
  key: string;
  type: number;
  at: Stamp;
  payload: unknown;
}

export interface ModelState {
  ideas: Map<string, IdeaRec>;
  labels: Map<string, LabelRec>;
  /** Keyed `${idea}|${slot}`. Only the author's own slot can ever be written. */
  reactions: Map<string, Reg<Reaction | null>>;
  settings: Map<string, Reg<SettingValue>>;
  presets: Map<string, PresetRec>;
  /** Grow-only: entries are never removed. */
  history: Map<string, HistoryRec>;
  historyVoid: Map<string, Reg<boolean>>;
  /** Decision id to its events by op key. */
  decisions: Map<string, Map<string, DecisionEventRec>>;
  /** Ops of types this version does not know, kept for replay after an update. */
  unsupported: Map<string, UnsupportedRec>;
}

export function createState(): ModelState {
  return {
    ideas: new Map(),
    labels: new Map(),
    reactions: new Map(),
    settings: new Map(),
    presets: new Map(),
    history: new Map(),
    historyVoid: new Map(),
    decisions: new Map(),
    unsupported: new Map(),
  };
}

export type Outcome =
  | { status: 'applied' }
  | { status: 'rejected'; reason: string }
  | { status: 'unsupported' }
  | { status: 'ignored'; reason: 'unknown_device' | 'not_data_op' };

/** Writes `value` to a register unless an op later in the total order already wrote it. */
export function writeReg<T>(map: Map<string, Reg<T>>, key: string, value: T, at: Stamp): void {
  const current = map.get(key);
  if (current === undefined || compareStamps(at, current.at) > 0) {
    map.set(key, { value, at });
  }
}

function setReg<T>(current: Reg<T> | undefined, value: T, at: Stamp): Reg<T> {
  return current === undefined || compareStamps(at, current.at) > 0 ? { value, at } : current;
}

function ideaRec(state: ModelState, id: string): IdeaRec {
  let rec = state.ideas.get(id);
  if (!rec) {
    rec = { id, fields: new Map(), labels: new Map() };
    state.ideas.set(id, rec);
  }
  return rec;
}

function labelRec(state: ModelState, id: string): LabelRec {
  let rec = state.labels.get(id);
  if (!rec) {
    rec = { id };
    state.labels.set(id, rec);
  }
  return rec;
}

function presetRec(state: ModelState, id: string): PresetRec {
  let rec = state.presets.get(id);
  if (!rec) {
    rec = { id };
    state.presets.set(id, rec);
  }
  return rec;
}

function tagSet(idea: IdeaRec, label: string): { adds: Set<string>; removed: Set<string> } {
  let tags = idea.labels.get(label);
  if (!tags) {
    tags = { adds: new Set(), removed: new Set() };
    idea.labels.set(label, tags);
  }
  return tags;
}

function writeFields(
  idea: IdeaRec,
  fields: Partial<Record<FieldName, FieldValue>>,
  at: Stamp,
): void {
  for (const [name, value] of Object.entries(fields)) {
    writeReg(idea.fields, name, value as FieldValue, at);
  }
}

function applyEffect(
  state: ModelState,
  effect: Effect,
  key: string,
  at: Stamp,
  type: number,
): void {
  switch (effect.t) {
    case 'idea_create': {
      const idea = ideaRec(state, key);
      idea.born = { by: at.by, at, kind: effect.kind };
      writeFields(idea, effect.fields, at);
      return;
    }
    case 'idea_edit':
      writeFields(ideaRec(state, effect.idea), effect.fields, at);
      return;
    case 'idea_delete':
    case 'idea_restore': {
      const idea = ideaRec(state, effect.idea);
      idea.deleted = setReg(idea.deleted, effect.t === 'idea_delete', at);
      return;
    }
    case 'label_add':
      tagSet(ideaRec(state, effect.idea), effect.label).adds.add(key);
      return;
    case 'label_remove': {
      const tags = tagSet(ideaRec(state, effect.idea), effect.label);
      for (const tag of effect.observed) tags.removed.add(tag);
      return;
    }
    case 'reaction_set':
      // The slot comes from the author's device, never from the payload.
      writeReg(state.reactions, `${effect.idea}|${at.by}`, effect.value, at);
      return;
    case 'label_create': {
      const label = labelRec(state, key);
      label.born = { by: at.by, at };
      label.name = setReg(label.name, effect.name, at);
      return;
    }
    case 'label_edit': {
      const label = labelRec(state, effect.label);
      if (effect.name !== undefined) label.name = setReg(label.name, effect.name, at);
      if (effect.removed !== undefined) label.removed = setReg(label.removed, effect.removed, at);
      return;
    }
    case 'setting_set':
      writeReg<SettingValue>(state.settings, effect.key satisfies SettingKey, effect.value, at);
      return;
    case 'preset_create': {
      const preset = presetRec(state, key);
      preset.born = { by: at.by, at };
      preset.name = setReg(preset.name, effect.name, at);
      preset.conditions = setReg(preset.conditions, effect.conditions, at);
      return;
    }
    case 'preset_edit': {
      const preset = presetRec(state, effect.preset);
      if (effect.name !== undefined) preset.name = setReg(preset.name, effect.name, at);
      if (effect.conditions !== undefined) {
        preset.conditions = setReg(preset.conditions, effect.conditions, at);
      }
      if (effect.deleted !== undefined) preset.deleted = setReg(preset.deleted, effect.deleted, at);
      return;
    }
    case 'history_add':
      state.history.set(key, {
        key,
        at,
        idea: effect.idea,
        name: effect.name,
        kind: effect.kind,
        date: effect.date,
        decision: effect.decision,
      });
      return;
    case 'history_void':
      writeReg(state.historyVoid, effect.entry, effect.voided, at);
      return;
    case 'decision_start':
    case 'decision_event': {
      const decision = effect.t === 'decision_start' ? key : effect.decision;
      let events = state.decisions.get(decision);
      if (!events) {
        events = new Map();
        state.decisions.set(decision, events);
      }
      events.set(key, { key, type, at, body: effect.body });
      return;
    }
  }
}

/**
 * Applies one authenticated op in place. Every effect is a commutative,
 * idempotent merge, so applying the same set of ops in any order, with any
 * duplicates, leaves the same state. Nothing here reads the clock or a
 * random source, and a bad payload never throws.
 */
export function applyOp(state: ModelState, op: Op, roster: Roster): Outcome {
  // The sync layer should already guarantee these; checking keeps one bad value from
  // making the merge depend on delivery order.
  if (!isDeviceId(op.device) || !isCounter(op.counter) || !isHlc(op.hlc)) {
    return { status: 'rejected', reason: 'malformed op identity' };
  }
  const by = roster(op.device);
  if (by === undefined) return { status: 'ignored', reason: 'unknown_device' };

  const parsed = parseOp(op.type, op.payload);
  if (!parsed.ok) {
    if (parsed.verdict === 'not_data') return { status: 'ignored', reason: 'not_data_op' };
    if (parsed.verdict === 'unsupported') {
      const key = keyOf(op);
      state.unsupported.set(key, {
        key,
        type: op.type,
        at: { hlc: op.hlc, device: op.device, counter: op.counter, by },
        payload: op.payload,
      });
      return { status: 'unsupported' };
    }
    return { status: 'rejected', reason: parsed.reason };
  }

  const at: Stamp = { hlc: op.hlc, device: op.device, counter: op.counter, by };
  if (parsed.effect.t === 'label_remove') {
    // An author cannot have seen its own future ops, so such a tag would pre-cancel a later add.
    const own = `${op.device}:`;
    for (const tag of parsed.effect.observed) {
      if (tag.startsWith(own) && Number(tag.slice(own.length)) >= op.counter) {
        return { status: 'rejected', reason: 'observed tag from the future' };
      }
    }
  }
  applyEffect(state, parsed.effect, keyOf(op), at, op.type);
  return { status: 'applied' };
}

export function applyOps(state: ModelState, ops: Iterable<Op>, roster: Roster): void {
  for (const op of ops) applyOp(state, op, roster);
}

/** Builds a fresh state from a set of ops. */
export function stateFrom(ops: Iterable<Op>, roster: Roster): ModelState {
  const state = createState();
  applyOps(state, ops, roster);
  return state;
}

export { OP };

function canonicalize(value: unknown): unknown {
  if (typeof value === 'bigint') return { $big: value.toString(10) };
  if (value instanceof Map) {
    return {
      $map: [...value.entries()]
        .map(([k, v]) => [String(k), canonicalize(v)] as const)
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    };
  }
  if (value instanceof Set) {
    return { $set: [...value].map((v) => canonicalize(v)).sort(compareJson) };
  }
  if (Array.isArray(value)) return (value as unknown[]).map(canonicalize);
  if (value !== null && typeof value === 'object') {
    // No prototype, so a key called __proto__ is kept as data instead of being swallowed.
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function compareJson(a: unknown, b: unknown): number {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * A deterministic text form of the whole state: sorted keys, bigints as
 * decimals. Two states are equal exactly when their canonical forms are. Also
 * the basis for snapshots later.
 */
export function canonicalState(state: ModelState): string {
  return JSON.stringify(canonicalize(state));
}

/** The same deterministic form for any value (used to compare derived data in tests). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
