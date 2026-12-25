// "Start a new list" from an ended space (pairing-screens plan, Task 29): the solo record that the
// ended copy becomes. Pure of the session: the model, the device id and the time arrive as arguments
// and the record comes back; the caller writes it in the same commit that removes the old space.
//
// The ideas are planned by Add all's planner (Task 12, against an empty list, so nothing is a
// duplicate) and written through core's solo writer over a throwaway in-memory Store, so the record
// has exactly the shape the writer stores: counters 1..n, the payload JSON text as written, the HLC of
// each draft. Only `ideaCreate` ops exist in it. No reaction (the partner's are already stripped from
// an ended copy, and this phone's own are not copied, as Add all does), no label and nothing of the
// old space's keys or roster can be in it.

import { DraftWriter, HlcClock, createSoloWriter, createState, listIdeas } from '@buridan/core';
import type { ModelState, PersistedSolo, PersistedSoloHead, Store } from '@buridan/core';
import { buildDraft, planAddAll } from '../pairing/add-all';

/** A Store that only keeps the solo record the writer commits. Nothing else is ever asked of it. */
function memoryStore(): { store: Store; record(): PersistedSolo | null } {
  let held: PersistedSolo | null = null;
  const copy = (r: PersistedSolo): PersistedSolo => ({
    ...r,
    deviceId: r.deviceId.slice(),
    ops: r.ops.map((o) => ({ ...o })),
  });
  const unused = (): never => {
    throw new Error('not_available');
  };
  return {
    store: {
      load: unused,
      loadSync: unused,
      commit(batch) {
        if (batch.solo !== undefined) held = copy(batch.solo);
        const a = batch.soloAppend;
        if (a !== undefined) {
          const ops = [...(held?.ops ?? []), ...a.ops.map((o) => ({ ...o }))];
          held = { deviceId: a.deviceId.slice(), localCounter: a.localCounter, hlc: a.hlc, ops };
        }
        return Promise.resolve();
      },
      loadSolo: () => Promise.resolve(held === null ? null : copy(held)),
      loadSoloHead: () => {
        if (held === null) return Promise.resolve(null);
        const { deviceId, localCounter, hlc, sealedInto } = copy(held);
        const head: PersistedSoloHead = { deviceId, localCounter, hlc };
        if (sealedInto !== undefined) head.sealedInto = sealedInto;
        return Promise.resolve(head);
      },
    },
    record: () => (held === null ? null : copy(held)),
  };
}

/**
 * The solo record of `deviceId` that holds the live ideas of `model`, oldest first. An empty copy
 * gives an empty, unsealed record (it still has to replace an inviter's sealed one). Rejects with
 * `archive_failed` when the writer refuses an idea, which a planned idea never is. With `onlyAddedBy`
 * only the ideas that slot created are kept ("Not this phone? Start over": nothing the other phone
 * wrote may stay on this one).
 */
export async function archiveRecord(
  model: ModelState,
  deviceId: Uint8Array,
  nowMs: number,
  opts: { onlyAddedBy?: 0 | 1 } = {},
): Promise<PersistedSolo> {
  const self = deviceId.slice();
  const plan = planAddAll(model, createState(), new Set(), { skipDuplicates: false });
  if (opts.onlyAddedBy !== undefined) {
    const mine = new Set(
      listIdeas(model)
        .filter((i) => i.addedBy === opts.onlyAddedBy)
        .map((i) => i.id),
    );
    plan.toAdd = plan.toAdd.filter((i) => mine.has(i.earlierId));
  }
  const held = memoryStore();
  const writer = createSoloWriter({ store: held.store }, { deviceId: self });
  const drafts = new DraftWriter(new HlcClock(0n));
  for (const item of plan.toAdd) {
    const result = await writer.write(buildDraft(drafts, nowMs, item));
    if (!result.ok) throw new Error('archive_failed');
  }
  return held.record() ?? { deviceId: self, localCounter: 0n, hlc: 0n, ops: [] };
}
