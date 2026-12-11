// What the solo writer and the pre-pairing outbox share: one serial lane per Store and the shape
// checks of the device's solo record (sync-client design, "Pre-pairing ops").
//
// The lane is the race rule. Both parties read the solo record, decide and commit it back (the
// record is replaced whole), so two of them interleaving would lose an update: a write that
// landed between the outbox's read and its commit would be sealed by no one, or a write could
// clear the `sealedInto` mark. Every read-decide-commit of the record therefore runs through
// `inSoloLane(store, ...)`, one at a time per Store, in call order. A solo write that is called
// before `enqueuePrePairing` takes its turn is in the record the outbox reads, so it is sealed. One
// that takes its turn afterwards finds `sealedInto` and is refused (`closed`).

import { bytesToHex } from '@noble/hashes/utils.js';
import { equalBytes } from './bytes';
import type { PersistedSolo, Store } from './ports';

const lanes = new WeakMap<Store, Promise<unknown>>();

/** Runs `fn` after every earlier turn on this Store has settled. A failed turn does not block the next. */
export function inSoloLane<T>(store: Store, fn: () => Promise<T>): Promise<T> {
  const prev = lanes.get(store) ?? Promise.resolve();
  const turn = prev.then(fn, fn);
  lanes.set(
    store,
    turn.then(
      () => undefined,
      () => undefined,
    ),
  );
  return turn;
}

/** The record of a device that has not written yet. */
export function emptySolo(deviceId: Uint8Array): PersistedSolo {
  return { deviceId: deviceId.slice(), localCounter: 0n, hlc: 0n, ops: [] };
}

/**
 * Throws unless the record is this device's and its ops are exactly counters 1..localCounter in
 * order. The disk is not trusted: a gap or a repeat would put a counter gap or a second op under
 * one counter on the relay.
 */
export function checkSolo(rec: PersistedSolo, deviceId: Uint8Array): void {
  if (!equalBytes(rec.deviceId, deviceId)) throw new Error('solo record belongs to another device');
  if (BigInt(rec.ops.length) !== rec.localCounter) throw new Error('solo record is inconsistent');
  rec.ops.forEach((op, i) => {
    if (op.counter !== BigInt(i + 1)) throw new Error('solo record counters are not 1..n');
  });
}

export const soloKey = (deviceId: Uint8Array): string => bytesToHex(deviceId);
