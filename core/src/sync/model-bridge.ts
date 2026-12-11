import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { equalBytes } from './bytes';
import type { OpFields, ReceiverState } from './receive';
import type { Op, Roster, Slot } from '../ops';
import { otherSlot } from '../ops';

// The seam between the envelope layer (bigint counters, byte payloads, a receiver
// roster) and the data model (`Op`, a JSON payload, a `Roster` function). Nothing
// here throws on peer-controlled bytes: a bad payload is a typed failure that the
// receive path turns into a notice.

/** First and last op type numbers of the data model (sync protocol section 7). */
const DATA_MIN = 0x0100;
const DATA_MAX = 0x7fff;

/** Why an authenticated op could not be turned into a model `Op`. A closed set. */
export type ModelOpFailure = 'counter_range' | 'payload_utf8' | 'payload_json';

export type ModelOpResult = { ok: true; op: Op } | { ok: false; reason: ModelOpFailure };

/** True for the op types the data model reads. System ops (device_add) carry binary payloads. */
export function isDataOpType(opType: number): boolean {
  return opType >= DATA_MIN && opType <= DATA_MAX;
}

/** Strict UTF-8: a decoder that replaces bad bytes, or drops a BOM, fails the round trip. */
function decodeUtf8(bytes: Uint8Array): string | null {
  const text = bytesToUtf8(bytes);
  return equalBytes(utf8ToBytes(text), bytes) ? text : null;
}

/**
 * Maps a receiver outcome to the model's `Op`: the device id as it is (lowercase hex),
 * the counter as a number (it must be a safe integer, which the model also requires),
 * the 64-bit hlc as a bigint, and the opaque payload bytes decoded as UTF-8 JSON.
 */
export function toModelOp(f: OpFields): ModelOpResult {
  if (f.counter > BigInt(Number.MAX_SAFE_INTEGER) || f.counter < 0n) {
    return { ok: false, reason: 'counter_range' };
  }
  const text = decodeUtf8(f.payload);
  if (text === null) return { ok: false, reason: 'payload_utf8' };
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'payload_json' };
  }
  return {
    ok: true,
    op: { device: f.device, counter: Number(f.counter), hlc: f.hlc, type: f.opType, payload },
  };
}

/**
 * The model's roster for a receiver state: every roster entry (revoked ones too, so
 * their old ops keep their slot) plus our own device. Our device is not on the roster
 * until our `device_add` lands, yet our own ops must apply before that, so its slot is
 * the one the roster's other entry leaves free. With an empty roster it is unknown.
 */
export function rosterOf(state: ReceiverState): Roster {
  const slots = new Map<string, Slot>();
  for (const e of state.roster) slots.set(bytesToHex(e.dr.deviceId), e.dr.slot);
  const self = bytesToHex(state.selfDeviceId);
  if (!slots.has(self) && state.roster.length === 1) {
    const only = state.roster[0];
    if (only !== undefined) slots.set(self, otherSlot(only.dr.slot));
  }
  return (device) => slots.get(device);
}
