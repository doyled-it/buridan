// The Add all store and runner (pairing-screens design 6.5): copies the person's read-only earlier
// ideas into the shared list in resumable chunks. It touches the person's data and a list the
// partner reads, so the rule is: never lose an idea, never add one twice, whatever dies when.
//
// How a kill is survived. The first run plans once (`planAddAll`, with the person's duplicate
// choice) and saves that plan: the earlier ids to copy, oldest first. A later run never plans
// again, so the duplicate rule is applied exactly once and cannot skip the second of two
// same-name twins because the first one's copy is now in the list. Each write goes through three
// saved states:
//
//   todo    -> pending (saved BEFORE the write, with how many live ideas share its kind and name)
//   pending -> added   (saved AFTER the write returned ok, with the id of the copy)
//   pending -> unconfirmed (the write answered maybe_saved; the copy's id is known)
//
// An id is never `added` before its write returned ok. A run that died between the write and the
// save leaves a `pending` row. The next run reconciles it: the write landed if more live ideas now
// share its kind and name than when it was saved. An `unconfirmed` row is reconciled by its copy
// id, which is exact: if that idea is in the list the copy landed, otherwise it is written again.
//
// State lives in `buridan-ui.db` beside the starter stack's skipped set (UI-only, excluded from
// backups with it), keyed by device id. It holds earlier idea ids, copy ids and counts. Never an
// idea's name or text.

import { createState, ideaView, listIdeas } from '@buridan/core';
import type { ModelState, Slot, SqlDb } from '@buridan/core';
import type { IdeasSession } from '../ideas/session';
import { CHUNK, buildDraft, planAddAll } from './add-all';
import type { AddAllItem } from './add-all';
import type { UsSnapshot } from './us-session';

type RowState = 'todo' | 'pending' | 'added' | 'unconfirmed';

interface Row {
  earlierId: string;
  state: RowState;
  copyId: string | null;
  before: number | null;
}

export interface AddAllStore {
  /** The earlier ids already copied (state `added`). */
  load(): Promise<ReadonlySet<string>>;
  /** Records earlier ids as copied. Idempotent. Call only for ids whose write returned ok. */
  mark(ids: readonly string[]): Promise<void>;
  /** Forgets everything for this device: the plan, the progress, the set. Delete this copy calls it. */
  clear(): Promise<void>;
  /** How far a saved run is: copies made and copies planned. Both 0 when no run was saved. */
  progress(): Promise<{ added: number; total: number }>;
  /** @internal The runner's view: every saved row in write order, and the skipped count. */
  read(): Promise<{ rows: Row[]; skipped: number }>;
  /** @internal Saves the plan of a first run. */
  begin(todo: readonly string[], skipped: number): Promise<void>;
  /** @internal Saves that a write is about to start. */
  setPending(earlierId: string, before: number): Promise<void>;
  /** @internal Saves how a write ended. `todo` puts a pending row back. */
  settle(earlierId: string, state: RowState, copyId?: string | null): Promise<void>;
  /** @internal Removes a row that can never be written and counts it as skipped. */
  drop(earlierId: string): Promise<void>;
}

const CREATE_ITEM =
  'CREATE TABLE IF NOT EXISTS add_all_item (' +
  'device_id TEXT NOT NULL, earlier_id TEXT NOT NULL, seq INTEGER NOT NULL, ' +
  'state TEXT NOT NULL, copy_id TEXT, before_count INTEGER, PRIMARY KEY (device_id, earlier_id))';
const CREATE_RUN =
  'CREATE TABLE IF NOT EXISTS add_all_run (' +
  'device_id TEXT NOT NULL PRIMARY KEY, skipped INTEGER NOT NULL)';

const stores = new WeakMap<SqlDb, Map<string, AddAllStore>>();

/**
 * The store of one device in one database. Asking again for the same pair returns the same object,
 * so the runner's double tap guard holds however many times a screen asks.
 */
export function createAddAllStore(db: SqlDb, deviceId: string): AddAllStore {
  let byDevice = stores.get(db);
  if (byDevice === undefined) {
    byDevice = new Map();
    stores.set(db, byDevice);
  }
  const existing = byDevice.get(deviceId);
  if (existing !== undefined) return existing;

  let ready: Promise<void> | null = null;
  // One creation per store; a failure is not remembered, so the next call retries.
  const ensure = (): Promise<void> => {
    if (ready === null) {
      ready = (async () => {
        await db.exec(CREATE_ITEM);
        await db.exec(CREATE_RUN);
      })().catch((e: unknown) => {
        ready = null;
        throw e;
      });
    }
    return ready;
  };

  const store: AddAllStore = {
    async load() {
      await ensure();
      const rows = await db.all<{ earlier_id: string }>(
        "SELECT earlier_id FROM add_all_item WHERE device_id = ? AND state = 'added'",
        [deviceId],
      );
      return new Set(rows.map((r) => r.earlier_id));
    },
    async mark(ids) {
      await ensure();
      const unique = [...new Set(ids)];
      if (unique.length === 0) return;
      await db.transaction(async (tx) => {
        for (const id of unique) {
          // An id outside a saved plan gets a row after the plan's own (seq is only an order).
          await tx.run(
            'INSERT INTO add_all_item (device_id, earlier_id, seq, state) ' +
              "VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM add_all_item WHERE device_id = ?), 'added') " +
              "ON CONFLICT (device_id, earlier_id) DO UPDATE SET state = 'added', before_count = NULL",
            [deviceId, id, deviceId],
          );
        }
      });
    },
    async clear() {
      await ensure();
      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM add_all_item WHERE device_id = ?', [deviceId]);
        await tx.run('DELETE FROM add_all_run WHERE device_id = ?', [deviceId]);
      });
    },
    async progress() {
      await ensure();
      const rows = await db.all<{ state: string; n: number }>(
        'SELECT state, COUNT(*) AS n FROM add_all_item WHERE device_id = ? GROUP BY state',
        [deviceId],
      );
      let added = 0;
      let total = 0;
      for (const r of rows) {
        total += Number(r.n);
        if (r.state === 'added') added += Number(r.n);
      }
      return { added, total };
    },
    async read() {
      await ensure();
      const rows = await db.all<{
        earlier_id: string;
        state: string;
        copy_id: string | null;
        before_count: number | null;
      }>(
        'SELECT earlier_id, state, copy_id, before_count FROM add_all_item WHERE device_id = ? ORDER BY seq',
        [deviceId],
      );
      const run = await db.all<{ skipped: number }>(
        'SELECT skipped FROM add_all_run WHERE device_id = ?',
        [deviceId],
      );
      return {
        rows: rows.map((r) => ({
          earlierId: r.earlier_id,
          state: r.state as RowState,
          copyId: r.copy_id,
          before: r.before_count === null ? null : Number(r.before_count),
        })),
        skipped: run[0] === undefined ? 0 : Number(run[0].skipped),
      };
    },
    async begin(todo, skipped) {
      await ensure();
      await db.transaction(async (tx) => {
        await tx.run('INSERT OR REPLACE INTO add_all_run (device_id, skipped) VALUES (?, ?)', [
          deviceId,
          skipped,
        ]);
        let seq = 0;
        for (const id of todo) {
          seq += 1;
          await tx.run(
            'INSERT OR IGNORE INTO add_all_item (device_id, earlier_id, seq, state) ' +
              "VALUES (?, ?, ?, 'todo')",
            [deviceId, id, seq],
          );
        }
      });
    },
    async setPending(earlierId, before) {
      await ensure();
      await db.run(
        "UPDATE add_all_item SET state = 'pending', copy_id = NULL, before_count = ? " +
          'WHERE device_id = ? AND earlier_id = ?',
        [before, deviceId, earlierId],
      );
    },
    async settle(earlierId, state, copyId = null) {
      await ensure();
      await db.transaction(async (tx) => {
        await tx.run(
          'UPDATE add_all_item SET state = ?, copy_id = ?, before_count = NULL ' +
            'WHERE device_id = ? AND earlier_id = ?',
          [state, copyId, deviceId, earlierId],
        );
      });
    },
    async drop(earlierId) {
      await ensure();
      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM add_all_item WHERE device_id = ? AND earlier_id = ?', [
          deviceId,
          earlierId,
        ]);
        await tx.run('UPDATE add_all_run SET skipped = skipped + 1 WHERE device_id = ?', [
          deviceId,
        ]);
      });
    },
  };
  byDevice.set(deviceId, store);
  return store;
}

export type AddAllResult =
  | {
      status: 'done';
      /** Copies made over every run of this plan. */
      added: number;
      /** Earlier ideas left out: duplicates when asked, names the data model cannot keep. */
      skipped: number;
      /** Writes whose outcome is not known yet; the next run settles them. 0 when all is certain. */
      unconfirmed: number;
    }
  | { status: 'paused_quota'; added: number }
  | { status: 'cancelled'; added: number }
  | {
      status: 'failed';
      reason: 'not_started' | 'read_only' | 'store_failed';
      added: number;
    };

export interface AddAllDeps {
  /** The person's choice. It applies to the first run only; a saved plan is never planned again. */
  skipDuplicates: boolean;
  ideas: IdeasSession;
  /** The read-only copy to take ideas from. */
  earlier: ModelState;
  store: AddAllStore;
  /** True while the relay's daily cap is holding writes back (the `quota_full` notice). */
  quotaFull(): boolean;
  /** Copies made so far and copies planned. Called after each chunk and when the run stops. */
  onProgress(done: number, total: number): void;
  /** Set `cancelled` to stop; checked before every write. */
  signal: { cancelled: boolean };
}

/** True while the sync client reports the relay's daily write cap (the screen pauses Add all). */
export function isQuotaFull(snapshot: Pick<UsSnapshot, 'notices'>): boolean {
  return snapshot.notices.some((n) => n.code === 'quota_full');
}

function keyOf(kind: string, name: string): string {
  // A name is one line (core rejects a line break), so the separator cannot occur inside it.
  return `${kind}\n${name}`;
}

/**
 * How many live ideas this phone added share each kind and name. Only this phone's own: the
 * partner adding the same name while a copy runs must not look like a copy that landed.
 */
function keyCounts(model: ModelState, slot: Slot): Map<string, number> {
  const counts = new Map<string, number>();
  for (const idea of listIdeas(model)) {
    if (idea.addedBy !== slot) continue;
    const name = idea.fields['name'];
    if (typeof name !== 'string') continue;
    const k = keyOf(idea.kind, name);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

function itemKey(item: AddAllItem): string {
  return keyOf(item.kind, String(item.fields['name']));
}

/**
 * Settles the rows a dead or unsure run left behind, against the list as it is now. Returns the
 * rows with their new states (and saves them).
 */
async function reconcile(
  store: AddAllStore,
  rows: Row[],
  current: ModelState,
  slot: Slot,
  items: ReadonlyMap<string, AddAllItem>,
  /** True at the start of a run: a write that did not land goes back to `todo`. False at its end: it stays unsure. */
  demote: boolean,
): Promise<Row[]> {
  if (!rows.some((r) => r.state === 'pending' || r.state === 'unconfirmed')) return rows;
  const counts = keyCounts(current, slot);
  const out: Row[] = [];
  for (const row of rows) {
    if (row.state !== 'pending' && row.state !== 'unconfirmed') {
      out.push(row);
      continue;
    }
    let landed: boolean;
    if (row.state === 'unconfirmed' && row.copyId !== null) {
      // The copy's id is in the model (even if someone deleted it since) and holds this idea. The
      // id alone is not enough: a write that did not land frees its counter for the next one.
      const view = ideaView(current, row.copyId);
      const item = items.get(row.earlierId);
      landed =
        view !== undefined &&
        item !== undefined &&
        view.kind === item.kind &&
        view.fields['name'] === item.fields['name'];
    } else {
      const item = items.get(row.earlierId);
      landed = item !== undefined && (counts.get(itemKey(item)) ?? 0) > (row.before ?? 0);
    }
    if (landed) {
      await store.settle(row.earlierId, 'added', row.copyId);
      out.push({ ...row, state: 'added', before: null });
    } else if (!demote) {
      out.push(row);
    } else {
      await store.settle(row.earlierId, 'todo');
      out.push({ ...row, state: 'todo', copyId: null, before: null });
    }
  }
  return out;
}

const inFlight = new WeakMap<AddAllStore, Promise<AddAllResult>>();

/**
 * Copies the earlier ideas into the shared list. A second call while one is running returns the
 * same promise (a double tap runs once). The promise rejects only if the session's `write` itself
 * throws, in which case the row stays `pending` and the next run reconciles it.
 */
export function runAddAll(deps: AddAllDeps): Promise<AddAllResult> {
  const running = inFlight.get(deps.store);
  if (running !== undefined) return running;
  const promise = run(deps).finally(() => {
    inFlight.delete(deps.store);
  });
  inFlight.set(deps.store, promise);
  return promise;
}

async function run(deps: AddAllDeps): Promise<AddAllResult> {
  const { store, ideas, signal } = deps;
  const all = new Map<string, AddAllItem>();
  for (const item of planAddAll(deps.earlier, createState(), new Set(), { skipDuplicates: false })
    .toAdd) {
    all.set(item.earlierId, item);
  }

  let saved = await store.read();
  if (saved.rows.length === 0) {
    // First run: plan once against the shared list as it is now, and save the plan.
    const plan = planAddAll(deps.earlier, ideas.snapshot().model, new Set(), {
      skipDuplicates: deps.skipDuplicates,
    });
    const skipped = plan.skipped + (deps.skipDuplicates ? plan.duplicates : 0);
    if (plan.toAdd.length === 0) return { status: 'done', added: 0, skipped, unconfirmed: 0 };
    await store.begin(
      plan.toAdd.map((i) => i.earlierId),
      skipped,
    );
    saved = await store.read();
  }

  const rows = await reconcile(
    store,
    saved.rows,
    ideas.snapshot().model,
    ideas.snapshot().slot,
    all,
    true,
  );
  const total = rows.length;
  let added = rows.filter((r) => r.state === 'added').length;
  let skipped = saved.skipped;

  const emit = (): void => {
    try {
      deps.onProgress(added, total);
    } catch {
      // A screen going away must not stop a copy half way.
    }
  };

  const queue = rows.filter((r) => r.state === 'todo');
  for (let start = 0; start < queue.length; start += CHUNK) {
    const counts = keyCounts(ideas.snapshot().model, ideas.snapshot().slot);
    for (const row of queue.slice(start, start + CHUNK)) {
      if (signal.cancelled) {
        emit();
        return { status: 'cancelled', added };
      }
      if (deps.quotaFull()) {
        emit();
        return { status: 'paused_quota', added };
      }
      const item = all.get(row.earlierId);
      if (item === undefined) {
        // The earlier copy no longer has this idea in a form that can be kept.
        await store.drop(row.earlierId);
        skipped += 1;
        continue;
      }
      const key = itemKey(item);
      try {
        await store.setPending(row.earlierId, counts.get(key) ?? 0);
      } catch {
        emit();
        return { status: 'failed', reason: 'store_failed', added };
      }
      const outcome = await ideas.write(buildDraft(ideas.drafts(), ideas.nowMs(), item));
      switch (outcome.kind) {
        case 'ok':
          counts.set(key, (counts.get(key) ?? 0) + 1);
          try {
            await store.settle(row.earlierId, 'added', ideas.ideaIdFor(outcome.counter));
          } catch {
            // The write landed and the save did not. The row stays pending; the next run sees the
            // copy in the list and marks it. Stop rather than write on without a record.
            emit();
            return { status: 'failed', reason: 'store_failed', added };
          }
          added += 1;
          break;
        case 'maybe_saved':
          counts.set(key, (counts.get(key) ?? 0) + 1);
          try {
            await store.settle(row.earlierId, 'unconfirmed', ideas.ideaIdFor(outcome.counter));
          } catch {
            emit();
            return { status: 'failed', reason: 'store_failed', added };
          }
          break;
        case 'read_only':
        case 'not_started':
          await store.settle(row.earlierId, 'todo').catch(() => undefined);
          emit();
          return { status: 'failed', reason: outcome.kind, added };
        case 'invalid_draft':
        case 'payload_too_large':
          // This idea can never be written; leave it out and carry on with the rest.
          await store.drop(row.earlierId);
          skipped += 1;
          break;
      }
    }
    emit();
  }

  // A write that answered maybe_saved may have shown up in the list since: look once more. One
  // that has not stays unconfirmed; the next run decides, so a slow sync cannot make a duplicate.
  let unconfirmed = 0;
  if (rows.length > 0) {
    const after = await reconcile(
      store,
      (await store.read()).rows,
      ideas.snapshot().model,
      ideas.snapshot().slot,
      all,
      false,
    );
    added = after.filter((r) => r.state === 'added').length;
    unconfirmed = after.filter((r) => r.state === 'unconfirmed').length;
  }
  emit();
  return { status: 'done', added, skipped, unconfirmed };
}
