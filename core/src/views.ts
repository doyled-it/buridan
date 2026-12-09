import {
  KIND_DEFAULTS,
  SETTING_DEFAULTS,
  STARTER_LABELS,
  fieldAppliesTo,
  isFieldName,
  isStarterLabel,
  type Conditions,
  type FieldName,
  type FieldValue,
  type Kind,
  type Reaction,
  type SettingKey,
  type SettingValue,
} from './kinds';
import { compareStamps, otherSlot, type Slot, type Stamp } from './ops';
import type { HistoryRec, IdeaRec, ModelState } from './state';

/** Who last changed a value, and when, for the "changed by" display. */
export interface Changed {
  by: Slot;
  hlc: bigint;
}

export interface IdeaView {
  id: string;
  kind: Kind;
  addedBy: Slot;
  deleted: boolean;
  /** Every field the kind uses, defaults filled in. */
  fields: Record<string, FieldValue>;
  /** Who last changed each field shown in `fields`. */
  changed: Record<string, Changed>;
  /** Who last deleted or restored the idea, when anyone has. */
  deletedChanged?: Changed;
  /** Labels on the idea whose definition is not removed. */
  labels: string[];
}

function changedOf(at: Stamp): Changed {
  return { by: at.by, hlc: at.hlc };
}

function liveTags(tags: { adds: Set<string>; removed: Set<string> } | undefined): boolean {
  if (!tags) return false;
  for (const tag of tags.adds) if (!tags.removed.has(tag)) return true;
  return false;
}

/** The add tags a remove must name to take the label off the idea as it stands now. */
export function observedLabelTags(state: ModelState, idea: string, label: string): string[] {
  const tags = state.ideas.get(idea)?.labels.get(label);
  if (!tags) return [];
  return [...tags.adds].filter((tag) => !tags.removed.has(tag)).sort();
}

function labelIsVisible(state: ModelState, id: string): boolean {
  const rec = state.labels.get(id);
  if (isStarterLabel(id)) return rec?.removed?.value !== true;
  return rec?.born !== undefined && rec.removed?.value !== true;
}

function buildIdea(state: ModelState, rec: IdeaRec): IdeaView | undefined {
  const born = rec.born;
  if (!born) return undefined;
  const defaults = KIND_DEFAULTS[born.kind];
  const raw: Record<string, FieldValue> = {};
  const changedRaw: Record<string, Changed> = {};
  for (const [name, reg] of rec.fields) {
    raw[name] = reg.value;
    changedRaw[name] = changedOf(reg.at);
  }
  const fields: Record<string, FieldValue> = {};
  fields['name'] = raw['name'] ?? '';
  for (const name of Object.keys(defaults)) {
    if (!isFieldName(name)) continue;
    const value = raw[name] ?? defaults[name as FieldName] ?? null;
    fields[name] = value;
  }
  // Drop fields that do not apply (for example cook time on a takeout idea).
  for (const name of Object.keys(fields)) {
    if (isFieldName(name) && !fieldAppliesTo(born.kind, name, fields)) delete fields[name];
  }
  const changed: Record<string, Changed> = {};
  for (const name of Object.keys(fields)) {
    const meta = changedRaw[name];
    if (meta) changed[name] = meta;
  }
  const labels = [...rec.labels.entries()]
    .filter(([id, tags]) => liveTags(tags) && labelIsVisible(state, id))
    .map(([id]) => id)
    .sort();
  return {
    id: rec.id,
    kind: born.kind,
    addedBy: born.by,
    deleted: rec.deleted?.value === true,
    fields,
    changed,
    ...(rec.deleted ? { deletedChanged: changedOf(rec.deleted.at) } : {}),
    labels,
  };
}

export function ideaView(state: ModelState, id: string): IdeaView | undefined {
  const rec = state.ideas.get(id);
  return rec ? buildIdea(state, rec) : undefined;
}

/** All ideas that have been created, oldest first by creation order. */
export function listIdeas(
  state: ModelState,
  options: { includeDeleted?: boolean } = {},
): IdeaView[] {
  const out: { view: IdeaView; at: Stamp }[] = [];
  for (const rec of state.ideas.values()) {
    const view = buildIdea(state, rec);
    if (!view || !rec.born) continue;
    if (view.deleted && !options.includeDeleted) continue;
    out.push({ view, at: rec.born.at });
  }
  out.sort((a, b) => compareStamps(a.at, b.at));
  return out.map((entry) => entry.view);
}

export interface ReactionView {
  /** The viewer's own reaction. */
  mine: Reaction | null;
  /** True only when both partners chose "love it". */
  bothLove: boolean;
}

/**
 * What a screen may show about reactions. The partner's own answer is never
 * included: the other partner sees only whether both love the idea.
 */
export function reactionView(state: ModelState, idea: string, viewer: Slot): ReactionView {
  const mine = state.reactions.get(`${idea}|${viewer}`)?.value ?? null;
  const theirs = state.reactions.get(`${idea}|${otherSlot(viewer)}`)?.value ?? null;
  return { mine, bothLove: mine === 'love' && theirs === 'love' };
}

/**
 * Both partners' reactions, for drawing options only (design 7.1). Never pass
 * this to a screen: "not for me" must stay private.
 */
export function reactionsForDrawing(
  state: ModelState,
  idea: string,
): Record<Slot, Reaction | null> {
  return {
    0: state.reactions.get(`${idea}|0`)?.value ?? null,
    1: state.reactions.get(`${idea}|1`)?.value ?? null,
  };
}

export interface LabelView {
  id: string;
  name: string;
  starter: boolean;
  changed?: Changed;
  /** Who last removed or restored the label, when anyone has. */
  removedChanged?: Changed;
}

/** Starter labels plus the custom ones created so far, minus removed ones, by name. */
export function listLabels(state: ModelState): LabelView[] {
  const out: LabelView[] = [];
  const ids = new Set<string>([...Object.keys(STARTER_LABELS), ...state.labels.keys()]);
  for (const id of ids) {
    if (!labelIsVisible(state, id)) continue;
    const rec = state.labels.get(id);
    const name = rec?.name?.value ?? STARTER_LABELS[id];
    if (name === undefined) continue;
    const view: LabelView = { id, name, starter: isStarterLabel(id) };
    if (rec?.name) view.changed = changedOf(rec.name.at);
    if (rec?.removed) view.removedChanged = changedOf(rec.removed.at);
    out.push(view);
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
}

export interface SettingView {
  value: SettingValue;
  changed?: Changed;
}

export function settingView(state: ModelState, key: SettingKey): SettingView {
  const reg = state.settings.get(key);
  if (!reg) return { value: SETTING_DEFAULTS[key] };
  return { value: reg.value, changed: changedOf(reg.at) };
}

export interface PresetView {
  id: string;
  name: string;
  conditions: Conditions;
  /** Who last changed the name (kept for older callers) and each part. */
  changed?: Changed;
  changedBy: { name?: Changed; conditions?: Changed };
}

export function listPresets(state: ModelState): PresetView[] {
  const out: { view: PresetView; at: Stamp }[] = [];
  for (const rec of state.presets.values()) {
    if (!rec.born || rec.deleted?.value === true) continue;
    out.push({
      at: rec.born.at,
      view: {
        id: rec.id,
        name: rec.name?.value ?? '',
        conditions: rec.conditions?.value ?? {},
        ...(rec.name ? { changed: changedOf(rec.name.at) } : {}),
        changedBy: {
          ...(rec.name ? { name: changedOf(rec.name.at) } : {}),
          ...(rec.conditions ? { conditions: changedOf(rec.conditions.at) } : {}),
        },
      },
    });
  }
  out.sort((a, b) => compareStamps(a.at, b.at));
  return out.map((entry) => entry.view);
}

export interface HistoryView extends Omit<HistoryRec, 'at'> {
  by: Slot;
}

/**
 * The timeline, newest first. Voided entries are hidden, and two entries for
 * the same decision (both partners tapped "We did it") show once. The
 * underlying log only ever grows.
 */
export function historyView(state: ModelState, filter: { kind?: Kind } = {}): HistoryView[] {
  const live = [...state.history.values()].filter(
    (entry) => state.historyVoid.get(entry.key)?.value !== true,
  );
  const firstForDecision = new Map<string, HistoryRec>();
  for (const entry of live) {
    if (entry.decision === null) continue;
    const seen = firstForDecision.get(entry.decision);
    if (!seen || compareStamps(entry.at, seen.at) < 0) firstForDecision.set(entry.decision, entry);
  }
  const shown = live.filter(
    (entry) => entry.decision === null || firstForDecision.get(entry.decision) === entry,
  );
  if (filter.kind) {
    for (let i = shown.length - 1; i >= 0; i--)
      if (shown[i]?.kind !== filter.kind) shown.splice(i, 1);
  }
  shown.sort((a, b) =>
    a.date !== b.date ? (a.date < b.date ? 1 : -1) : compareStamps(b.at, a.at),
  );
  return shown.map(({ at, ...rest }) => ({ ...rest, by: at.by }));
}

/** The latest date (YYYY-MM-DD) an idea was done, ignoring voided entries, or null. */
export function lastDone(state: ModelState, idea: string): string | null {
  let best: string | null = null;
  for (const entry of state.history.values()) {
    if (entry.idea !== idea || state.historyVoid.get(entry.key)?.value === true) continue;
    if (best === null || entry.date > best) best = entry.date;
  }
  return best;
}
