import { DecodeError, Reader, concat, equalBytes, u8 } from './bytes';
import { DR_LEN, checkDR, decodeDR, encodeDR, parseWelcomeRoster } from './layouts';
import type { DeviceRecord, RosterEntry } from './layouts';

// The 1a roster (sections 2.2 and 4 of the sync protocol).
//
// A phone's roster starts from the welcome ROSTER, which in 1a is exactly the
// inviter's entry, and grows only through `device_add` (0x0001) ops. Each one
// must be validly signed by an active device of the other slot, and adding
// into an occupied slot is invalid. Every function here is pure and returns
// fresh data, so the roster stays a pure function of the accepted op set.

const ID_LEN = 16;
const REQ_ID_LEN = 16;
const REC_SIG_LEN = 64;
const AUTHORITY_ADDED = 1;

/** device_add payload: DR || authority u8 || req_id b16 || rec_sig b64. */
export const DEVICE_ADD_LEN = DR_LEN + 1 + REQ_ID_LEN + REC_SIG_LEN;

/** The roster a joiner starts from: only the inviter, fingerprint-checked. */
export function rosterFromWelcome(
  welcomeRosterBytes: Uint8Array,
  inviterFp: Uint8Array,
): RosterEntry[] {
  return [parseWelcomeRoster(welcomeRosterBytes, inviterFp)];
}

/** In 1a authority is 1 and `req_id` and `rec_sig` are zero. */
export function encodeDeviceAdd(d: DeviceRecord): Uint8Array {
  return concat(
    encodeDR(d),
    u8(AUTHORITY_ADDED),
    new Uint8Array(REQ_ID_LEN),
    new Uint8Array(REC_SIG_LEN),
  );
}

function allZero(b: Uint8Array): boolean {
  let acc = 0;
  for (const x of b) acc |= x;
  return acc === 0;
}

/**
 * Throws `DecodeError` unless the payload is exactly a 1a device_add. The
 * result never aliases `payload`. `checkDR` is the roster step's job.
 */
export function decodeDeviceAdd(payload: Uint8Array): { dr: DeviceRecord; authority: 1 } {
  if (!(payload instanceof Uint8Array) || payload.length !== DEVICE_ADD_LEN) {
    throw new DecodeError('device_add: wrong length');
  }
  const r = new Reader(payload);
  const dr = decodeDR(r.bytes(DR_LEN).slice());
  if (r.u8() !== AUTHORITY_ADDED) throw new DecodeError('device_add: authority must be 1');
  if (!allZero(r.bytes(REQ_ID_LEN))) throw new DecodeError('device_add: req_id must be zero');
  if (!allZero(r.bytes(REC_SIG_LEN))) throw new DecodeError('device_add: rec_sig must be zero');
  r.end();
  return { dr, authority: AUTHORITY_ADDED };
}

/** True when some slot has no entry at all (a revoked entry still holds its slot). */
export function hasFreeSlot(roster: readonly RosterEntry[]): boolean {
  return [0, 1].some((slot) => !roster.some((e) => e.dr.slot === slot));
}

export type AddDeviceResult =
  | { ok: true; roster: RosterEntry[] }
  | { ok: false; reason: 'malformed' | 'bad_device_id' | 'bad_signer' | 'same_slot' | 'occupied' };

/**
 * Applies one device_add payload signed by `signerId` to `roster`. Never
 * mutates its inputs. The new entry has authority 1, status 0, final counter
 * 0, and the roster stays ordered by slot so its shape does not depend on the
 * order in which ops arrived.
 */
export function addDevice(
  roster: readonly RosterEntry[],
  signerId: Uint8Array,
  payload: Uint8Array,
): AddDeviceResult {
  let added: DeviceRecord;
  try {
    added = decodeDeviceAdd(payload).dr;
  } catch (e) {
    if (e instanceof DecodeError) return { ok: false, reason: 'malformed' };
    throw e;
  }
  try {
    checkDR(added);
  } catch (e) {
    if (e instanceof DecodeError) return { ok: false, reason: 'bad_device_id' };
    throw e;
  }
  if (signerId.length !== ID_LEN) return { ok: false, reason: 'bad_signer' };
  const signer = roster.find((e) => e.status === 0 && equalBytes(e.dr.deviceId, signerId));
  if (signer === undefined) return { ok: false, reason: 'bad_signer' };
  if (signer.dr.slot === added.slot) return { ok: false, reason: 'same_slot' };
  if (roster.some((e) => e.dr.slot === added.slot || equalBytes(e.dr.deviceId, added.deviceId))) {
    return { ok: false, reason: 'occupied' };
  }
  const entry: RosterEntry = {
    dr: added,
    status: 0,
    finalCounter: 0n,
    authority: AUTHORITY_ADDED,
  };
  return { ok: true, roster: [...roster, entry].sort((a, b) => a.dr.slot - b.dr.slot) };
}
