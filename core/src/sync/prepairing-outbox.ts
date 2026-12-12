// The real pairing `Outbox` (sync-client design, "Pre-pairing ops"; qr-pairing design, "Outbox").
// At the human's Yes the inviter driver calls `enqueuePrePairing`. In ONE `Store.commit` it:
//   1. seals every unsealed solo op, in counter order, with fresh nonces, under CK_1 (the only
//      moment anything is sealed under CK_1: nothing is sealed before Yes);
//   2. seals the `device_add` for the joiner at counter n+1 (authority 1, zero `req_id` and
//      `rec_sig`) with an HLC from the app's clock at that moment;
//   3. puts all of them in the couple's outbox (exact wires), sets the couple's counter to n+1,
//      creates the couple's sync set with a receiver state (the roster is our own record, slot 0),
//      and marks the solo record `sealedInto` this couple so later solo writes are refused.
// The ordinary outbox drain of the sync driver uploads them afterwards.
//
// The race rule. The solo record is read, decided on and committed inside one turn of the lane
// that `solo-record.ts` keeps per Store, the same lane every solo write runs in. A write that was
// called before this call took its turn is in the record read here and is sealed (n counts it).
// A write whose turn comes afterwards finds `sealedInto` and is refused (`closed`); the app then
// writes through the `SyncClient`. No write can land between the read and the commit.
//
// Idempotence. A call for a couple the solo record already names does nothing: the one commit
// holds the outbox, the counter and the mark together, so the mark proves the rest, and sealing
// again with fresh nonces would give a counter a second hash (the partner's receiver reads that
// as equivocation). The driver may call again after a crash between the commit and its own record
// noting it. A call for a DIFFERENT couple (an earlier space was left, or abandoned after Yes)
// seals the same counters again under the new key for the new space and moves the mark; the old
// couple's outbox is not touched. Ids stay `device:counter` in every space.
//
// Secrets: the couple key is copied and the copy zero-filled; nonces, plaintext payloads and
// signature inputs are zero-filled after use, also when the commit fails. Nothing is logged and no
// error carries key material.

import { ed25519 } from '@noble/curves/ed25519.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { hlcSend } from '../hlc';
import type { HlcClock } from '../hlc';
import { equalBytes } from './bytes';
import { firstSyncBatch } from './initial-sync';
import { checkDR } from './layouts';
import type { DeviceRecord } from './layouts';
import type { Clock, Keys, Outbox, Random, Store, StoreBatch } from './ports';
import { encodeDeviceAdd } from './roster';
import { sealOpWith } from './seal';
import { checkSolo, emptySolo, inSoloLane } from './solo-record';

const OP_DEVICE_ADD = 0x0001;

export type PrePairingOutboxPorts = { keys: Keys; clock: Clock; random: Random; store: Store };

export type PrePairingOutboxConfig = {
  /** This phone's own device record (slot 0), the roster of the new set. */
  selfRecord: DeviceRecord;
  /** The app's clock (the one its `DraftWriter` stamps drafts with); it stamps the `device_add`. */
  hlc: HlcClock;
};

function zero(...buffers: Uint8Array[]): void {
  for (const b of buffers) b.fill(0);
}

export function createPrePairingOutbox(
  ports: PrePairingOutboxPorts,
  config: PrePairingOutboxConfig,
): Outbox {
  const { keys, clock, random, store } = ports;
  checkDR(config.selfRecord);
  if (config.selfRecord.slot !== 0) throw new Error('the creator is slot 0');
  const self = config.selfRecord;
  const selfId = self.deviceId.slice();

  /** Seals one op: the first pass learns SIG_OP, `Keys.sign` signs it, the second pass seals. */
  async function seal(
    coupleId: Uint8Array,
    coupleKey: Uint8Array,
    f: { counter: bigint; hlc: bigint; opType: number; payload: Uint8Array },
  ): Promise<Uint8Array> {
    let nonce: Uint8Array | null = null;
    let message: Uint8Array | null = null;
    try {
      nonce = random.bytes(24);
      const params = {
        coupleKey,
        coupleId,
        deviceId: selfId,
        counter: f.counter,
        hlc: f.hlc,
        opType: f.opType,
        flags: 0,
        vv: [],
        payload: f.payload,
        nonce,
      };
      sealOpWith(params, (m) => {
        message = m.slice();
        return new Uint8Array(64);
      });
      if (message === null) throw new Error('no signature input');
      const sig = await keys.sign(message);
      if (!ed25519.verify(sig, message, self.signPk, { zip215: false })) {
        throw new Error('signature does not verify');
      }
      return sealOpWith(params, () => sig);
    } finally {
      if (nonce !== null) zero(nonce);
      if (message !== null) zero(message);
      zero(f.payload);
    }
  }

  async function turn(
    coupleId: Uint8Array,
    coupleKey: Uint8Array,
    deviceAddFor: DeviceRecord,
  ): Promise<void> {
    const solo = (await store.loadSolo(selfId)) ?? emptySolo(selfId);
    checkSolo(solo, selfId);
    if (solo.sealedInto !== undefined && equalBytes(solo.sealedInto, coupleId)) return;
    const existing = await store.loadSync(coupleId);
    if (existing !== null && (existing.localCounter > 0n || existing.outbox.length > 0)) {
      throw new Error('this couple already has ops of ours');
    }

    const n = solo.localCounter;
    const nowMs = Number(clock.now());
    const base = config.hlc.value > solo.hlc ? config.hlc.value : solo.hlc;
    const addHlc = hlcSend(base, nowMs);

    const add: Array<{ counter: bigint; wire: Uint8Array }> = [];
    for (const op of solo.ops) {
      const wire = await seal(coupleId, coupleKey, {
        counter: op.counter,
        hlc: op.hlc,
        opType: op.opType,
        payload: utf8ToBytes(op.payload),
      });
      add.push({ counter: op.counter, wire });
    }
    const addCounter = n + 1n;
    add.push({
      counter: addCounter,
      wire: await seal(coupleId, coupleKey, {
        counter: addCounter,
        hlc: addHlc,
        opType: OP_DEVICE_ADD,
        payload: encodeDeviceAdd(deviceAddFor),
      }),
    });

    // `existing` has no ops of ours (checked above) and a receiver is only ever committed together
    // with the counter, so this couple has no receiver yet: always build the first one.
    const first = firstSyncBatch({ coupleId, selfDeviceId: selfId, roster: [ownEntry()] });
    const batch: StoreBatch = {
      solo: {
        deviceId: selfId.slice(),
        localCounter: solo.localCounter,
        hlc: solo.hlc,
        ops: solo.ops.map((o) => ({ ...o })),
        sealedInto: coupleId.slice(),
      },
      sync: {
        coupleId: coupleId.slice(),
        receiver: first.batch.receiver,
        outbox: { add },
        localCounter: addCounter,
        hlc: addHlc,
      },
    };
    await store.commit(batch);
    // The clock the app stamps drafts with moves on to what was issued, only after it is saved.
    // `HlcClock` has no direct advance, so this goes through `receive`. It adopts `addHlc` because
    // `addHlc` was just built from that clock's own value at the same `nowMs`: it is ahead of
    // `nowMs` only by what the clock already was, which the app has accepted.
    config.hlc.receive(addHlc, nowMs);
  }

  function ownEntry() {
    return { dr: self, status: 0 as const, finalCounter: 0n, authority: 0 as const };
  }

  return {
    async enqueuePrePairing(p) {
      if (p.coupleId.length !== 16) throw new Error('coupleId must be 16 bytes');
      if (p.coupleKey.length !== 32) throw new Error('coupleKey must be 32 bytes');
      checkDR(p.deviceAddFor);
      if (p.deviceAddFor.slot !== 1 || equalBytes(p.deviceAddFor.deviceId, selfId)) {
        throw new Error('the device_add is for the other slot');
      }
      const coupleId = p.coupleId.slice();
      const coupleKey = p.coupleKey.slice();
      const deviceAddFor: DeviceRecord = {
        slot: p.deviceAddFor.slot,
        deviceId: p.deviceAddFor.deviceId.slice(),
        signPk: p.deviceAddFor.signPk.slice(),
        kemPk: p.deviceAddFor.kemPk.slice(),
      };
      try {
        await inSoloLane(store, () => turn(coupleId, coupleKey, deviceAddFor));
      } finally {
        zero(coupleKey);
      }
    },
  };
}
