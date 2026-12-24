// Write orchestration for the ideas screens (ideas-screens design 6.4, 14.4). Pure TypeScript: no
// React, no clock, no timers of its own. Every write is a DraftWriter draft sent through the
// IdeasSession. The rules below exist because a first idea must never be lost or duplicated.
//
// Ordering and failure rules:
//   - Validate before the first write. A plan that cannot be written (too many labels, a label
//     name or text the data model rejects) fails as invalid_draft with nothing written.
//   - New labels are created first, then the idea, then label removes and adds. A label that was
//     created before a later step failed stays: creating a label is harmless, and a retry reuses
//     it by name instead of creating it again.
//   - A maybe_saved idea write is never retried (a retry could create a second idea). It comes
//     back as saved_unconfirmed and the screen reconciles with confirmSaved.
//   - A failure after the idea saved never reports the save as failed: it is partial.
//   - changeKind creates the new idea before it deletes the old one, so a failure at any point
//     leaves at least one copy (the worst case is a duplicate, never a loss).
//
// Privacy: nothing here logs. No console calls, and no idea text leaves this module except in the
// drafts it hands to the session.

import {
  LIMITS,
  ideaView,
  isOpKey,
  isStarterLabel,
  listLabels,
  observedLabelTags,
} from '@buridan/core';
import type { DraftWriter, IdeaView, Kind, ModelState, OpDraft, Reaction } from '@buridan/core';
import { NEW_LABEL_PREFIX, planChangeKind } from './form-model';
import type { SavePlan } from './form-model';
import { planNewLabel } from './label-ops';
import type { ReactionOverlay } from './reaction-model';
import type { IdeasSession, WriteOutcome } from './session';

export type SaveResult =
  | { status: 'saved'; ideaId: string }
  /**
   * The idea write came back maybe_saved. `labelsSkipped` names the labels that were not
   * attached or detached because the idea write was not confirmed (omitted when there were none).
   */
  | { status: 'saved_unconfirmed'; ideaId: string; counter: number; labelsSkipped?: string[] }
  | { status: 'partial'; ideaId: string; failedLabels: string[] }
  | {
      status: 'failed';
      reason: 'not_started' | 'invalid_draft' | 'payload_too_large' | 'read_only';
      field?: 'notes' | 'name';
    };

type FailedSave = Extract<SaveResult, { status: 'failed' }>;

export type ChangeKindResult =
  | { status: 'changed'; newId: string }
  /**
   * `newId` is set when the new idea exists or may exist (so the old one was kept and the caller
   * holds a duplicate). Reasons: a failed write kind (not_started, read_only, invalid_draft,
   * payload_too_large), 'maybe_saved' (the new idea is unconfirmed, nothing deleted),
   * 'incomplete' (a label or the reaction did not copy, the old idea was kept) and 'delete_failed'
   * (the old idea could not be deleted, both remain).
   */
  | { status: 'failed'; reason: string; newId?: string };

// -- helpers ------------------------------------------------------------------------------------

/**
 * Turns a DraftWriter RangeError into a failed save, naming the field when the message does (the
 * data model words it "invalid op 0x100: notes too long"). Anything that is not a RangeError is a
 * bug and is rethrown.
 */
function draftFailure(e: unknown): FailedSave {
  if (!(e instanceof RangeError)) throw e;
  const field = /^invalid op 0x[0-9a-f]+: (name|notes) /.exec(e.message)?.[1];
  return field === 'name' || field === 'notes'
    ? { status: 'failed', reason: 'invalid_draft', field }
    : { status: 'failed', reason: 'invalid_draft' };
}

function notesAreSet(plan: SavePlan): boolean {
  const notes = (plan.create?.fields ?? plan.edit?.fields)?.notes;
  return typeof notes === 'string' && notes !== '';
}

/** The failed save for a write that did not succeed. maybe_saved is handled by each caller. */
function failedSave(
  out: Exclude<WriteOutcome, { kind: 'ok' }>,
  field?: 'notes' | 'name',
): FailedSave {
  switch (out.kind) {
    case 'payload_too_large':
      return field === undefined
        ? { status: 'failed', reason: 'payload_too_large' }
        : { status: 'failed', reason: 'payload_too_large', field };
    case 'read_only':
      return { status: 'failed', reason: 'read_only' };
    case 'invalid_draft':
      return { status: 'failed', reason: 'invalid_draft' };
    case 'not_started':
    case 'maybe_saved':
      return { status: 'failed', reason: 'not_started' };
  }
}

/** Ids of the labels an idea carries a live add tag for: the same count DraftWriter limits. */
function liveLabelIds(model: ModelState, idea: string): string[] {
  const labels = model.ideas.get(idea)?.labels;
  if (labels === undefined) return [];
  return [...labels.keys()].filter((label) => observedLabelTags(model, idea, label).length > 0);
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

function singleWrite(
  s: IdeasSession,
  build: (w: DraftWriter, nowMs: number) => OpDraft,
): Promise<WriteOutcome> {
  let draft: OpDraft;
  try {
    draft = build(s.drafts(), s.nowMs());
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return Promise.resolve({ kind: 'invalid_draft' });
  }
  return s.write(draft);
}

// -- save ---------------------------------------------------------------------------------------

// Saves in flight or finished with a result that wrote something, keyed by the plan object. A
// failed save is forgotten so "Try again" with the same plan writes again.
const saves = new WeakMap<SavePlan, Promise<SaveResult>>();

/**
 * Saves a plan. Never throws for a bad draft. Two calls with the same plan object share one
 * write: the second returns the first's promise, and so does a later call once it finished with
 * anything but `failed` (the idea is already written, a second write would duplicate it).
 */
export function saveIdea(s: IdeasSession, plan: SavePlan): Promise<SaveResult> {
  const known = saves.get(plan);
  if (known !== undefined) return known;
  const run = runSave(s, plan);
  saves.set(plan, run);
  const forget = (): void => {
    if (saves.get(plan) === run) saves.delete(plan);
  };
  run.then((r) => {
    if (r.status === 'failed') forget();
  }, forget);
  return run;
}

interface PendingLabel {
  name: string;
  id: string | null;
}

async function runSave(s: IdeasSession, plan: SavePlan): Promise<SaveResult> {
  const invalid: FailedSave = { status: 'failed', reason: 'invalid_draft' };
  const before = s.snapshot().model;

  // 1. Validate everything that can be validated before the first write.
  if (plan.create !== undefined && plan.edit !== undefined) return invalid;
  const target = plan.edit?.idea ?? plan.ideaId;
  if (plan.create === undefined && target === undefined) return invalid;
  if (plan.edit !== undefined && plan.ideaId !== undefined && plan.edit.idea !== plan.ideaId) {
    return invalid;
  }

  // Resolve each `new:` placeholder to an existing label (same name, case aside) or a label to
  // create. Existing labels make a retry safe: a label created by an earlier attempt is reused.
  const known = listLabels(before);
  const rawNames = unique([
    ...plan.newLabels,
    ...plan.labelAdds.filter((id) => id.startsWith(NEW_LABEL_PREFIX)).map((id) => id.slice(4)),
  ]);
  const creating = new Map<string, PendingLabel>(); // lower case name to the label to create
  const placeholder = new Map<string, string>(); // raw name to an existing id or `create:<key>`
  for (const raw of rawNames) {
    const decision = planNewLabel(known, raw);
    if (decision.kind === 'invalid') return invalid;
    if (decision.kind === 'select') {
      placeholder.set(raw, decision.id);
      continue;
    }
    const key = decision.name.toLowerCase();
    if (!creating.has(key)) creating.set(key, { name: decision.name, id: null });
    placeholder.set(raw, `create:${key}`);
  }

  const tokenOf = (id: string): string | null => {
    if (!id.startsWith(NEW_LABEL_PREFIX)) return isStarterLabel(id) || isOpKey(id) ? id : null;
    return placeholder.get(id.slice(NEW_LABEL_PREFIX.length)) ?? null;
  };
  const addTokens: string[] = [];
  for (const id of plan.labelAdds) {
    const token = tokenOf(id);
    if (token === null) return invalid;
    addTokens.push(token);
  }
  const removeIds: string[] = [];
  for (const id of plan.labelRemoves) {
    if (!isStarterLabel(id) && !isOpKey(id)) return invalid;
    removeIds.push(id);
  }
  const adds = unique(addTokens);
  const removes = unique(removeIds);

  const finalLabels =
    plan.create !== undefined || target === undefined
      ? new Set(adds)
      : new Set([...liveLabelIds(before, target).filter((l) => !removes.includes(l)), ...adds]);
  if (finalLabels.size > LIMITS.labelsPerIdea) return invalid;

  // Build the drafts that need no live state now, so a draft the data model rejects stops the
  // save before anything is written.
  let labelDrafts: { entry: PendingLabel; draft: OpDraft }[];
  let ideaDraft: OpDraft | null;
  try {
    const w = s.drafts();
    labelDrafts = [...creating.values()].map((entry) => ({
      entry,
      draft: w.labelCreate(s.nowMs(), entry.name),
    }));
    ideaDraft =
      plan.create !== undefined
        ? w.ideaCreate(s.nowMs(), plan.create.kind, plan.create.fields)
        : plan.edit !== undefined
          ? w.ideaEdit(s.nowMs(), plan.edit.idea, plan.edit.fields)
          : null;
  } catch (e) {
    return draftFailure(e);
  }

  // 2. New labels first. Their ids come from the counter of the create op.
  for (const { entry, draft } of labelDrafts) {
    const out = await s.write(draft);
    if (out.kind !== 'ok') return failedSave(out);
    entry.id = s.ideaIdFor(out.counter);
  }
  const realId = (token: string): string | null =>
    token.startsWith('create:') ? (creating.get(token.slice(7))?.id ?? null) : token;
  const nameOf = (id: string, model: ModelState): string => {
    for (const entry of creating.values()) if (entry.id === id) return entry.name;
    return listLabels(model).find((l) => l.id === id)?.name ?? id;
  };

  // 3. The idea itself.
  let ideaId: string;
  if (ideaDraft === null) {
    if (target === undefined) return invalid;
    ideaId = target;
  } else {
    const out = await s.write(ideaDraft);
    const created = plan.create !== undefined;
    if (out.kind === 'maybe_saved') {
      // Never retried: a second write could make a second idea. Labels wait for the person.
      const id = created ? s.ideaIdFor(out.counter) : (target ?? '');
      const model = s.snapshot().model;
      const skipped = unique(
        [...removes, ...adds.map((t) => realId(t))].flatMap((l) =>
          l === null ? [] : [nameOf(l, model)],
        ),
      );
      return {
        status: 'saved_unconfirmed',
        ideaId: id,
        counter: out.counter,
        ...(skipped.length > 0 ? { labelsSkipped: skipped } : {}),
      };
    }
    if (out.kind !== 'ok') return failedSave(out, notesAreSet(plan) ? 'notes' : 'name');
    ideaId = created ? s.ideaIdFor(out.counter) : (target ?? '');
  }

  // 4. Labels, read against the live model. The idea is saved: from here nothing is a failure of
  // the save. Removes run before adds so swapping a label at the limit of 20 works.
  const failed: string[] = [];
  const attempt = async (
    id: string,
    build: (w: DraftWriter, model: ModelState, now: number) => OpDraft | null,
  ): Promise<void> => {
    try {
      const model = s.snapshot().model;
      const draft = build(s.drafts(), model, s.nowMs());
      if (draft === null) return;
      const out = await s.write(draft);
      if (out.kind !== 'ok') failed.push(nameOf(id, s.snapshot().model));
    } catch {
      // A RangeError (the 20 label limit reached by a partner's concurrent add) or a rejected
      // write: either way the idea is saved, so report this label and carry on.
      failed.push(nameOf(id, s.snapshot().model));
    }
  };
  for (const label of removes) {
    await attempt(label, (w, model, now) =>
      observedLabelTags(model, ideaId, label).length === 0
        ? null
        : w.labelRemove(now, model, ideaId, label),
    );
  }
  for (const token of adds) {
    const label = realId(token);
    if (label === null) continue;
    await attempt(label, (w, model, now) => w.labelAdd(now, model, ideaId, label));
  }
  // A label whose create never produced an id cannot happen here (a failed create returned above).
  return failed.length > 0
    ? { status: 'partial', ideaId, failedLabels: unique(failed) }
    : { status: 'saved', ideaId };
}

// -- delete, restore, labels --------------------------------------------------------------------

export function deleteIdea(s: IdeasSession, id: string): Promise<WriteOutcome> {
  return singleWrite(s, (w, now) => w.ideaDelete(now, id));
}

export function restoreIdea(s: IdeasSession, id: string): Promise<WriteOutcome> {
  return singleWrite(s, (w, now) => w.ideaRestore(now, id));
}

export function removeLabel(s: IdeasSession, id: string): Promise<WriteOutcome> {
  return singleWrite(s, (w, now) => w.labelEdit(now, id, { removed: true }));
}

/** Creates a label. The new label's id is `s.ideaIdFor(counter)` of an ok outcome. */
export function createLabel(s: IdeasSession, name: string): Promise<WriteOutcome> {
  return singleWrite(s, (w, now) => w.labelCreate(now, name));
}

export function renameLabel(s: IdeasSession, id: string, name: string): Promise<WriteOutcome> {
  return singleWrite(s, (w, now) => w.labelEdit(now, id, { name }));
}

// -- reactions ----------------------------------------------------------------------------------

// The newest reaction write per overlay and idea. An older write that finishes while a newer one
// is pending must not clear the newer one's optimistic value.
const newest = new WeakMap<ReactionOverlay, Map<string, number>>();
let reactionWrites = 0;

/**
 * Sets (or with null clears) the person's own reaction. The overlay shows the value at once and
 * is cleared when the write resolves, whatever the outcome: on success the model now holds the
 * value, on any failure the model still holds the old one, so clearing is the revert. A chore
 * has no not_for_me: that is refused (invalid_draft) with no write and no overlay change.
 */
export async function setReaction(
  s: IdeasSession,
  overlay: ReactionOverlay,
  id: string,
  v: Reaction | null,
): Promise<WriteOutcome> {
  if (v === 'not_for_me' && ideaView(s.snapshot().model, id)?.kind === 'chore') {
    return { kind: 'invalid_draft' };
  }
  let draft: OpDraft;
  try {
    draft = s.drafts().reactionSet(s.nowMs(), id, v);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { kind: 'invalid_draft' };
  }
  let latest = newest.get(overlay);
  if (latest === undefined) {
    latest = new Map();
    newest.set(overlay, latest);
  }
  reactionWrites += 1;
  const mine = reactionWrites;
  latest.set(id, mine);
  overlay.set(id, v);
  try {
    return await s.write(draft);
  } finally {
    if (latest.get(id) === mine) {
      latest.delete(id);
      overlay.clear(id);
    }
  }
}

// -- change kind --------------------------------------------------------------------------------

/**
 * Kind is immutable, so this makes a new idea and deletes the old one. Order: create the new
 * idea, attach its labels, copy the person's own reaction, then delete the old idea. The old idea
 * is deleted only when all of that succeeded, so every failure leaves the old idea in place and
 * the worst case is two copies (a duplicate the person can delete), never none. A maybe_saved on
 * the create or the delete is treated as a failure for the same reason.
 */
export async function changeKind(
  s: IdeasSession,
  view: IdeaView,
  newKind: Kind,
  mine: Reaction | null,
): Promise<ChangeKindResult> {
  if (newKind === view.kind) return { status: 'failed', reason: 'invalid_draft' };
  const plan = planChangeKind(view, newKind, mine);
  let createDraft: OpDraft;
  try {
    createDraft = s.drafts().ideaCreate(s.nowMs(), plan.create.kind, plan.create.fields);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { status: 'failed', reason: 'invalid_draft' };
  }
  const created = await s.write(createDraft);
  if (created.kind === 'maybe_saved') {
    return { status: 'failed', reason: 'maybe_saved', newId: s.ideaIdFor(created.counter) };
  }
  if (created.kind !== 'ok') return { status: 'failed', reason: created.kind };
  const newId = s.ideaIdFor(created.counter);

  let complete = true;
  const step = async (
    build: (w: DraftWriter, model: ModelState, now: number) => OpDraft | null,
  ) => {
    try {
      const draft = build(s.drafts(), s.snapshot().model, s.nowMs());
      if (draft === null) return;
      const out = await s.write(draft);
      if (out.kind !== 'ok') complete = false;
    } catch {
      complete = false;
    }
  };
  for (const label of plan.labelAdds) {
    await step((w, model, now) => w.labelAdd(now, model, newId, label));
  }
  if (plan.reaction !== null) {
    const value = plan.reaction;
    await step((w, _model, now) => w.reactionSet(now, newId, value));
  }
  if (!complete) return { status: 'failed', reason: 'incomplete', newId };

  let removed: WriteOutcome;
  try {
    removed = await singleWrite(s, (w, now) => w.ideaDelete(now, view.id));
  } catch {
    return { status: 'failed', reason: 'delete_failed', newId };
  }
  if (removed.kind !== 'ok') return { status: 'failed', reason: 'delete_failed', newId };
  return { status: 'changed', newId };
}

/**
 * Undoes changeKind: restore the old idea first, then delete the new one, so the person is never
 * left with neither. If the restore does not succeed the new idea is not deleted.
 */
export async function undoChangeKind(
  s: IdeasSession,
  oldId: string,
  newId: string,
): Promise<WriteOutcome> {
  const restored = await restoreIdea(s, oldId);
  if (restored.kind !== 'ok') return restored;
  return deleteIdea(s, newId);
}

// -- reconcile ----------------------------------------------------------------------------------

/**
 * Settles a maybe_saved idea. 'confirmed' as soon as any snapshot holds the idea (deleted or not,
 * someone wrote it). In solo mode an absent idea is 'missing' at once, since nothing else can
 * bring it. Otherwise the idea may still arrive through sync, so 'missing' only after `waitMs`,
 * timed by the injected `setTimer` (which returns its cancel function).
 */
export function confirmSaved(
  s: IdeasSession,
  ideaId: string,
  o: { waitMs: number; setTimer: (f: () => void, ms: number) => () => void },
): Promise<'confirmed' | 'missing'> {
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | null = null;
    let cancelTimer: (() => void) | null = null;
    const finish = (result: 'confirmed' | 'missing'): void => {
      if (done) return;
      done = true;
      unsubscribe?.();
      cancelTimer?.();
      resolve(result);
    };
    const present = (): boolean => ideaView(s.snapshot().model, ideaId) !== undefined;

    // Subscribe before the first look so a change between the two cannot be missed.
    unsubscribe = s.subscribe(() => {
      if (present()) finish('confirmed');
    });
    if (done) {
      unsubscribe();
      return;
    }
    if (present()) return finish('confirmed');
    if (s.snapshot().mode === 'solo') return finish('missing');
    cancelTimer = o.setTimer(() => finish('missing'), o.waitMs);
    if (done) cancelTimer();
  });
}
