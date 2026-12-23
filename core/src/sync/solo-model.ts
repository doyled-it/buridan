// The model of a phone's own unsealed writes (app-runtime design 6.1). An unpaired phone keeps its
// ops as JSON text in `PersistedSolo`; on launch the app replays them into a `ModelState` through
// the same bridge the receive path uses (`toModelOp`, then `applyOp`), so the solo list reads
// exactly as it will once the ops are sealed into a space. A joiner's earlier record, left under
// its old device id, is read the same way.
//
// An unpaired phone is the creator of its future space: its own device is slot 0, the slot the
// inviter's record takes at pairing (`createPrePairingOutbox` requires it). Nothing here throws on
// the stored record: an op that does not convert or does not apply is skipped and counted.

import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { HlcClock, isHlc } from '../hlc';
import type { Roster } from '../ops';
import { applyOp, createState } from '../state';
import type { ModelState } from '../state';
import { isDataOpType, toModelOp } from './model-bridge';
import type { PersistedPrePairingOp, PersistedSolo } from './ports';

export type SoloModel = {
  model: ModelState;
  /** At least the record's hlc and the hlc of every op that reached the model. */
  hlc: HlcClock;
  /** Ops that did not convert or did not apply, left out of the model. */
  skipped: number;
};

/**
 * Applies one stored solo op to `model` in place, the same way `modelFromSolo` replays it:
 * `applied` is false for an op that did not convert or did not apply (it is left out of the model).
 * An app that has just saved an op calls this instead of replaying the whole record.
 */
export function applySoloOp(
  model: ModelState,
  selfDeviceId: Uint8Array,
  o: PersistedPrePairingOp,
): { applied: boolean } {
  if (!isDataOpType(o.opType)) return { applied: false };
  const self = bytesToHex(selfDeviceId);
  const m = toModelOp({
    device: self,
    counter: o.counter,
    hlc: o.hlc,
    opType: o.opType,
    flags: 0,
    vv: [],
    payload: utf8ToBytes(o.payload),
  });
  if (!m.ok) return { applied: false };
  const roster: Roster = (device) => (device === self ? 0 : undefined);
  const r = applyOp(model, m.op, roster);
  // `unsupported` is kept by the model (a newer app version may read it), so it is not skipped.
  return { applied: !(r.status === 'rejected' || r.status === 'ignored') };
}

export function modelFromSolo(rec: PersistedSolo | null, selfDeviceId: Uint8Array): SoloModel {
  const model = createState();
  let top = 0n;
  let skipped = 0;
  if (rec === null) return { model, hlc: new HlcClock(0n), skipped };

  if (isHlc(rec.hlc)) top = rec.hlc;
  for (const o of rec.ops) {
    if (isHlc(o.hlc) && o.hlc > top) top = o.hlc;
    if (!applySoloOp(model, selfDeviceId, o).applied) skipped += 1;
  }
  return { model, hlc: new HlcClock(top), skipped };
}
