// The Add all planner (pairing-screens design 6.5): which of the person's earlier ideas to copy
// into the shared list. Pure TypeScript: no React, no clock, no I/O. `nowMs` is an argument.
//
// What is copied: ideas only. The kind and the fields the data model keeps (name, link, notes,
// cost and so on). Labels and reactions are never read, so they cannot be copied.
//
// Idempotence: a retry after a crash must never add an idea twice. Two facts guard that, and the
// caller uses both. `added` is the set of earlier ids already copied; an id in it is never planned
// again. The duplicate rule (same kind and exact name as a live idea in the current list) catches
// a copy that landed just before `added` was saved. Run with `skipDuplicates` true on a resume.
//
// Order: the shared list shows ideas newest first by creation order, and a copy is created when it
// is written. So `toAdd` is oldest first (the write order); written in that order the copies keep
// the same newest first order they had in the earlier list.
//
// Validation is core's own. A field is kept only when `ideaCreate` would accept it (the same
// parseOp the draft writer and the receiving phone run), so no limit is repeated here. A field
// that fails is dropped, never truncated. The name is required; an idea whose name cannot be kept
// is left out and counted in `skipped`.
//
// Privacy: nothing here logs or keeps idea text beyond the plan it returns.

import { KIND_DEFAULTS, OP, isFieldName, listIdeas, parseOp } from '@buridan/core';
import type {
  DraftWriter,
  FieldName,
  FieldValue,
  IdeaView,
  Kind,
  ModelState,
  OpDraft,
} from '@buridan/core';

/** How many copies one write batch holds (the add-all store writes this many, then saves progress). */
export const CHUNK = 25;

type FieldMap = Partial<Record<FieldName, FieldValue>>;

export interface AddAllItem {
  /** The id of the earlier idea this copies, recorded in `added` once the copy is written. */
  earlierId: string;
  kind: Kind;
  fields: FieldMap;
}

export interface AddAllPlan {
  /** What to write, in write order (oldest first). */
  toAdd: AddAllItem[];
  /** Earlier ideas matching a live idea in the current list by kind and exact name. Always counted. */
  duplicates: number;
  /** Earlier ideas whose id is already in `added`. */
  alreadyAdded: number;
  /** Earlier ideas left out because the data model cannot keep their name. */
  skipped: number;
}

function accepts(kind: Kind, fields: FieldMap): boolean {
  return parseOp(OP.IDEA_CREATE, { kind, fields }).ok;
}

/**
 * The fields to copy, or null when the name cannot be kept. Values equal to the kind's default
 * are left out (the copy shows the same value), and a field `ideaCreate` would refuse is dropped.
 */
function copyableFields(view: IdeaView): FieldMap | null {
  const name = view.fields['name'];
  if (typeof name !== 'string' || !accepts(view.kind, { name })) return null;
  const defaults = KIND_DEFAULTS[view.kind];
  const wanted: FieldMap = { name };
  for (const [field, value] of Object.entries(view.fields)) {
    if (field === 'name' || !isFieldName(field)) continue;
    if (value === (defaults[field] ?? null)) continue;
    wanted[field] = value;
  }
  // Common case: everything is acceptable, one check.
  if (accepts(view.kind, wanted)) return wanted;
  const kept: FieldMap = { name };
  for (const field of Object.keys(wanted) as FieldName[]) {
    if (field === 'name') continue;
    const value = wanted[field] as FieldValue;
    if (accepts(view.kind, { name, [field]: value })) kept[field] = value;
  }
  return kept;
}

function duplicateKey(kind: Kind, name: string): string {
  // A name is one line (core rejects a line break), so the separator cannot occur inside it.
  return `${kind}\n${name}`;
}

/**
 * Plans the copy. `earlier` is the read-only copy, `current` the shared list as it is now,
 * `added` the earlier ids already copied. With `skipDuplicates` true, duplicates are left out of
 * `toAdd`; either way they are counted so the screen can ask first.
 */
export function planAddAll(
  earlier: ModelState,
  current: ModelState,
  added: ReadonlySet<string>,
  opts: { skipDuplicates: boolean },
): AddAllPlan {
  const live = new Set<string>();
  for (const idea of listIdeas(current)) {
    const name = idea.fields['name'];
    if (typeof name === 'string') live.add(duplicateKey(idea.kind, name));
  }
  const plan: AddAllPlan = { toAdd: [], duplicates: 0, alreadyAdded: 0, skipped: 0 };
  for (const idea of listIdeas(earlier)) {
    if (added.has(idea.id)) {
      plan.alreadyAdded += 1;
      continue;
    }
    const fields = copyableFields(idea);
    if (fields === null) {
      plan.skipped += 1;
      continue;
    }
    if (live.has(duplicateKey(idea.kind, fields['name'] as string))) {
      plan.duplicates += 1;
      if (opts.skipDuplicates) continue;
    }
    plan.toAdd.push({ earlierId: idea.id, kind: idea.kind, fields });
  }
  return plan;
}

/**
 * The `ideaCreate` draft for one planned copy, built the way the ideas screens build one. Throws
 * a RangeError only if core refuses it, which a planned item never is.
 */
export function buildDraft(w: DraftWriter, nowMs: number, item: AddAllItem): OpDraft {
  return w.ideaCreate(nowMs, item.kind, item.fields);
}
