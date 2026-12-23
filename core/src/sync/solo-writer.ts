// Writes before pairing (sync-client design, "Pre-pairing ops"). A phone is useful alone, so the
// app writes real ops before any space exists. They get counters 1..n like any op, and are stored
// UNSEALED in the device's solo record: nothing may be sealed under CK_1 before the human's Yes
// (qr-pairing 6.2 step 7). The payload is kept as the JSON text exactly as written and the HLC is
// the draft's, fixed now. `createPrePairingOutbox` seals them at Yes.
//
// Restart safe: a writer reads the whole record once and checks it (`checkSolo`), and every write
// after that reads only the record's head, so a restart continues at the next counter and no
// counter is reused or skipped. A write adds its one op with `StoreBatch.soloAppend`, so its cost
// does not grow with the number of ideas. If the head is not where this writer left it (another
// writer, a restart of the Store), the whole record is read and checked again. Once the outbox has
// sealed the ops into a couple the record is closed and `write` says so; the app then writes
// through the `SyncClient`.

import { utf8ToBytes } from '@noble/hashes/utils.js';
import { isHlc } from '../hlc';
import type { OpDraft } from '../writer';
import type { PersistedSoloHead, Store } from './ports';
import { MAX_PAYLOAD } from './limits';
import { isDataOpType } from './model-bridge';
import { checkSolo, emptySolo, inSoloLane } from './solo-record';

/**
 * What `SoloWriter.write` resolves to, mirroring the sync driver's `WriteResult`:
 *   - `{ ok: true, counter }`: saved with that counter;
 *   - `closed`: the ops were sealed into a space; write through the `SyncClient` instead;
 *   - `invalid_draft`, `payload_too_large`: refused, nothing used;
 *   - `not_started`: the Store said no (or could not be read) and the op is not saved: write it
 *     again;
 *   - `maybe_saved` with a counter: the commit failed and the record could not be read back to
 *     tell. Do NOT write it again blindly; look for the counter after the next load.
 */
export type SoloWriteResult =
  | { readonly ok: true; readonly counter: bigint }
  | {
      readonly ok: false;
      readonly reason: 'closed' | 'invalid_draft' | 'payload_too_large' | 'not_started';
    }
  | { readonly ok: false; readonly reason: 'maybe_saved'; readonly counter: bigint };

export interface SoloWriter {
  write(draft: OpDraft): Promise<SoloWriteResult>;
}

export function createSoloWriter(
  ports: { store: Store },
  config: { deviceId: Uint8Array },
): SoloWriter {
  const { store } = ports;
  if (config.deviceId.length !== 16) throw new Error('deviceId must be 16 bytes');
  const deviceId = config.deviceId.slice();
  // The counter up to which this writer has checked the whole record; null means check it again.
  let checkedTo: bigint | null = null;

  return {
    write(draft) {
      // The bytes are fixed now, so a draft the app changes later cannot change what is stored.
      let text: string | undefined;
      try {
        if (
          !Number.isInteger(draft.type) ||
          !isDataOpType(draft.type) ||
          !isHlc(draft.hlc) ||
          typeof draft.payload !== 'object' ||
          draft.payload === null
        ) {
          return Promise.resolve<SoloWriteResult>({ ok: false, reason: 'invalid_draft' });
        }
        text = JSON.stringify(draft.payload);
      } catch {
        return Promise.resolve<SoloWriteResult>({ ok: false, reason: 'invalid_draft' });
      }
      if (typeof text !== 'string') {
        return Promise.resolve<SoloWriteResult>({ ok: false, reason: 'invalid_draft' });
      }
      if (utf8ToBytes(text).length > MAX_PAYLOAD) {
        return Promise.resolve<SoloWriteResult>({ ok: false, reason: 'payload_too_large' });
      }
      const payload = text;
      const { type, hlc } = draft;

      return inSoloLane(store, async (): Promise<SoloWriteResult> => {
        let head: PersistedSoloHead;
        try {
          const read = await store.loadSoloHead(deviceId);
          head = read ?? { deviceId: deviceId.slice(), localCounter: 0n, hlc: 0n };
          if (checkedTo === null || head.localCounter !== checkedTo) {
            // First write of this writer, or the record moved under it: check all of it.
            checkedTo = null;
            const rec = (await store.loadSolo(deviceId)) ?? emptySolo(deviceId);
            checkSolo(rec, deviceId);
            head = rec;
            checkedTo = rec.localCounter;
          }
        } catch {
          checkedTo = null;
          return { ok: false, reason: 'not_started' };
        }
        if (head.sealedInto !== undefined) return { ok: false, reason: 'closed' };
        const counter = head.localCounter + 1n;
        try {
          await store.commit({
            soloAppend: {
              deviceId: deviceId.slice(),
              fromCounter: head.localCounter,
              localCounter: counter,
              hlc: hlc > head.hlc ? hlc : head.hlc,
              ops: [{ counter, hlc, opType: type, payload }],
            },
          });
          checkedTo = counter;
          return { ok: true, counter };
        } catch {
          // A rejection means nothing was applied, but a failure can still hide a commit that
          // landed. Read it back before saying the op is not saved.
          checkedTo = null;
          try {
            const now = await store.loadSolo(deviceId);
            const landed = now?.ops.some((o) => o.counter === counter && o.payload === payload);
            return landed ? { ok: true, counter } : { ok: false, reason: 'not_started' };
          } catch {
            return { ok: false, reason: 'maybe_saved', counter };
          }
        }
      });
    },
  };
}
