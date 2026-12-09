import { compareOps, keyOf, parseOp, type ModelState, type Op, type Roster } from '../src';

/**
 * A deliberately naive second implementation: sort every op, then let later
 * ops overwrite earlier ones. Slow and simple on purpose, so it can serve as
 * the oracle the real incremental merge is checked against.
 */
export function referenceDigest(input: readonly Op[], roster: Roster): unknown {
  const ops = [...input].sort(compareOps);
  const ideas: Record<
    string,
    { kind: string; by: number; fields: Record<string, unknown>; deleted: boolean }
  > = {};
  const loose: Record<string, { fields: Record<string, unknown>; deleted: boolean }> = {};
  const adds: Record<string, Record<string, string[]>> = {};
  const removed: Record<string, Set<string>> = {};
  const reactions: Record<string, unknown> = {};
  const settings: Record<string, unknown> = {};
  const labels: Record<string, { name?: string; removed?: boolean; born: boolean }> = {};
  const presets: Record<
    string,
    { name?: string; conditions?: unknown; deleted: boolean; born: boolean }
  > = {};
  const history = new Set<string>();
  const voided: Record<string, boolean> = {};
  const decisions: Record<string, Set<string>> = {};
  const unsupported = new Set<string>();

  const looseIdea = (id: string) => (loose[id] ??= { fields: {}, deleted: false });
  const writeFields = (id: string, fields: Record<string, unknown>, by: number, hlc: bigint) => {
    for (const [name, value] of Object.entries(fields)) {
      looseIdea(id).fields[name] = { v: value, by, hlc: hlc.toString() };
    }
  };

  for (const op of ops) {
    const by = roster(op.device);
    if (by === undefined) continue;
    const key = keyOf(op);
    const parsed = parseOp(op.type, op.payload);
    if (!parsed.ok) {
      if (parsed.verdict === 'unsupported') unsupported.add(key);
      continue;
    }
    const e = parsed.effect;
    switch (e.t) {
      case 'idea_create':
        ideas[key] = { kind: e.kind, by, fields: {}, deleted: false };
        writeFields(key, e.fields, by, op.hlc);
        break;
      case 'idea_edit':
        writeFields(e.idea, e.fields, by, op.hlc);
        break;
      case 'idea_delete':
        looseIdea(e.idea).deleted = true;
        break;
      case 'idea_restore':
        looseIdea(e.idea).deleted = false;
        break;
      case 'label_add': {
        const byLabel = (adds[e.idea] ??= {});
        (byLabel[e.label] ??= []).push(key);
        break;
      }
      case 'label_remove': {
        // An author cannot have seen its own future ops.
        if (
          e.observed.some(
            (tag) => tag.startsWith(`${op.device}:`) && Number(tag.split(':')[1]) >= op.counter,
          )
        ) {
          break;
        }
        const k = `${e.idea}|${e.label}`;
        const set = (removed[k] ??= new Set());
        for (const tag of e.observed) set.add(tag);
        break;
      }
      case 'reaction_set':
        reactions[`${e.idea}|${by}`] = e.value;
        break;
      case 'label_create':
        labels[key] = { ...(labels[key] ?? {}), name: e.name, born: true };
        break;
      case 'label_edit': {
        const l = (labels[e.label] ??= { born: false });
        if (e.name !== undefined) l.name = e.name;
        if (e.removed !== undefined) l.removed = e.removed;
        break;
      }
      case 'setting_set':
        settings[e.key] = e.value;
        break;
      case 'preset_create':
        presets[key] = {
          ...(presets[key] ?? { deleted: false }),
          name: e.name,
          conditions: e.conditions,
          born: true,
        };
        break;
      case 'preset_edit': {
        const p = (presets[e.preset] ??= { deleted: false, born: false });
        if (e.name !== undefined) p.name = e.name;
        if (e.conditions !== undefined) p.conditions = e.conditions;
        if (e.deleted !== undefined) p.deleted = e.deleted;
        break;
      }
      case 'history_add':
        history.add(key);
        break;
      case 'history_void':
        voided[e.entry] = e.voided;
        break;
      case 'decision_start':
        (decisions[key] ??= new Set()).add(key);
        break;
      case 'decision_event':
        (decisions[e.decision] ??= new Set()).add(key);
        break;
    }
  }

  const outIdeas: Record<string, unknown> = {};
  for (const [id, idea] of Object.entries(ideas)) {
    const rest = loose[id] ?? { fields: {}, deleted: false };
    const live: string[] = [];
    for (const [label, tags] of Object.entries(adds[id] ?? {})) {
      const gone = removed[`${id}|${label}`] ?? new Set<string>();
      if (tags.some((tag) => !gone.has(tag))) live.push(label);
    }
    outIdeas[id] = {
      kind: idea.kind,
      by: idea.by,
      fields: rest.fields,
      deleted: rest.deleted,
      labels: live.sort(),
    };
  }
  return {
    ideas: outIdeas,
    reactions,
    settings,
    labels: Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, v])),
    presets,
    history: [...history].filter((k) => voided[k] !== true).sort(),
    decisions: Object.fromEntries(Object.entries(decisions).map(([k, v]) => [k, [...v].sort()])),
    unsupported: [...unsupported].sort(),
  };
}

/** The same digest read out of a real ModelState. */
export function stateDigest(state: ModelState): unknown {
  const ideas: Record<string, unknown> = {};
  for (const rec of state.ideas.values()) {
    if (!rec.born) continue;
    const fields: Record<string, unknown> = {};
    for (const [name, reg] of rec.fields) {
      fields[name] = { v: reg.value, by: reg.at.by, hlc: reg.at.hlc.toString() };
    }
    const live: string[] = [];
    for (const [label, tags] of rec.labels) {
      if ([...tags.adds].some((tag) => !tags.removed.has(tag))) live.push(label);
    }
    ideas[rec.id] = {
      kind: rec.born.kind,
      by: rec.born.by,
      fields,
      deleted: rec.deleted?.value === true,
      labels: live.sort(),
    };
  }
  const reactions: Record<string, unknown> = {};
  for (const [k, reg] of state.reactions) reactions[k] = reg.value;
  const settings: Record<string, unknown> = {};
  for (const [k, reg] of state.settings) settings[k] = reg.value;
  const labels: Record<string, unknown> = {};
  for (const [id, rec] of state.labels) {
    labels[id] = {
      ...(rec.name ? { name: rec.name.value } : {}),
      ...(rec.removed ? { removed: rec.removed.value } : {}),
      born: rec.born !== undefined,
    };
  }
  const presets: Record<string, unknown> = {};
  for (const [id, rec] of state.presets) {
    presets[id] = {
      ...(rec.name ? { name: rec.name.value } : {}),
      ...(rec.conditions ? { conditions: rec.conditions.value } : {}),
      deleted: rec.deleted?.value === true,
      born: rec.born !== undefined,
    };
  }
  return {
    ideas,
    reactions,
    settings,
    labels,
    presets,
    history: [...state.history.keys()]
      .filter((k) => state.historyVoid.get(k)?.value !== true)
      .sort(),
    decisions: Object.fromEntries([...state.decisions].map(([k, v]) => [k, [...v.keys()].sort()])),
    unsupported: [...state.unsupported.keys()].sort(),
  };
}
