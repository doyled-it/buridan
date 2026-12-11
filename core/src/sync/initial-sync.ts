// The first sync set of a couple (sync-client design, "Pre-pairing ops" and "Cursor"). The pairing
// Outbox needs it for the inviter, the app needs it for the joiner. Both start from a roster with
// exactly one entry: the creator's, slot 0. The joiner learns its own record from the `device_add`
// that the creator sealed for it, so its roster gains slot 1 only when that op applies.

import { cloneData, equalBytes } from './bytes';
import type { RosterEntry } from './layouts';
import type { PersistedJoiner, SyncBatch } from './ports';
import { createReceiverState } from './receive';
import type { ReceiverState } from './receive';
import { encodeReceiverState } from './receiver-codec';

/** The joiner's stored record once the pairing is final. */
export type JoinerFinal = Extract<PersistedJoiner, { phase: 'final' }>;

/**
 * The first commit of a couple's sync set: a receiver state for `roster` and nothing else. Every
 * other field of the set takes the Store's default (cursor 0, counter 0, no outbox, no log).
 * Returns copies only.
 */
export function firstSyncBatch(p: {
  coupleId: Uint8Array;
  selfDeviceId: Uint8Array;
  roster: RosterEntry[];
}): { receiver: ReceiverState; batch: SyncBatch & { receiver: string } } {
  const receiver = createReceiverState({
    coupleId: p.coupleId.slice(),
    selfDeviceId: p.selfDeviceId.slice(),
    roster: cloneData(p.roster),
  });
  return {
    receiver,
    batch: { coupleId: p.coupleId.slice(), receiver: encodeReceiverState(receiver) },
  };
}

/** What the app needs to start the sync driver for the joiner. All buffers are the caller's copies. */
export type JoinerStart = {
  /** For `SyncDriverConfig.coupleId`. */
  coupleId: Uint8Array;
  /** CK_1 for `SyncDriverConfig.coupleKey` (SECRET: the driver copies it; zero this one). */
  coupleKey: Uint8Array;
  /** For `SyncDriverConfig.roster`: exactly the creator's entry. */
  roster: RosterEntry[];
  /** The receiver state the driver starts from. */
  receiver: ReceiverState;
  /** The first commit: `store.commit({ sync: batch })` when `loadSync(coupleId)` is null. */
  batch: SyncBatch;
};

/**
 * The joiner's start state, from its persisted `final` record (the welcome roster is the creator
 * alone). The app calls it after the pairing reports final:
 *
 * ```
 * const rec = await store.load();                       // role 'joiner', phase 'final'
 * const start = initialSyncForJoiner({ joiner: rec, selfDeviceId });
 * if ((await store.loadSync(start.coupleId)) === null) await store.commit({ sync: start.batch });
 * createSyncClient(ports, ui, { coupleId: start.coupleId, coupleKey: start.coupleKey,
 *   selfDeviceId, signPk, model, hlc, roster: start.roster });
 * start.coupleKey.fill(0);
 * ```
 *
 * The driver then connects with `since = 0`, receives the creator's pre-pairing ops and the
 * `device_add` for this phone in order, and its roster gains slot 1. Throws unless the roster is
 * exactly one active creator entry and `selfDeviceId` is not that entry.
 */
export function initialSyncForJoiner(p: {
  joiner: JoinerFinal;
  selfDeviceId: Uint8Array;
}): JoinerStart {
  const { joiner } = p;
  if (joiner.roster.length !== 1) throw new Error('the welcome roster must be exactly the creator');
  const creator = joiner.roster[0] as RosterEntry;
  if (creator.dr.slot !== 0 || creator.status !== 0 || creator.authority !== 0) {
    throw new Error('the welcome roster entry must be the active creator');
  }
  if (equalBytes(creator.dr.deviceId, p.selfDeviceId)) {
    throw new Error('this phone is the creator, not a joiner');
  }
  if (joiner.coupleKeyCk1.length !== 32) throw new Error('coupleKey must be 32 bytes');
  const roster = cloneData(joiner.roster);
  const first = firstSyncBatch({
    coupleId: joiner.coupleId,
    selfDeviceId: p.selfDeviceId,
    roster,
  });
  return {
    coupleId: joiner.coupleId.slice(),
    coupleKey: joiner.coupleKeyCk1.slice(),
    roster: cloneData(roster),
    receiver: first.receiver,
    batch: first.batch,
  };
}
