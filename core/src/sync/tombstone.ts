import { ed25519 } from '@noble/curves/ed25519.js';
import { equalBytes } from './bytes';
import { sigLeaveInput } from './layouts';
import type { RosterEntry } from './layouts';

// Credential-grade check of a leave tombstone (app-runtime design 6.7, sync protocol
// 5.3). Only a tombstone whose leave_sig verifies against the stored roster makes a copy
// read-only, so everything the relay sends is checked here and nothing it sends is
// trusted. Pure: the clock arrives as an argument, no I/O.

/** `{couple_id, deleted_at, device_id, leave_sig}` as the relay returns it. */
export type Tombstone = {
  coupleId: Uint8Array;
  deletedAtMs: bigint;
  deviceId: Uint8Array;
  leaveSig: Uint8Array;
};

export type TombstoneReason =
  'malformed' | 'wrong_couple' | 'unknown_device' | 'bad_signature' | 'from_the_future';

/** How far ahead of our clock a `deleted_at` may be (the HTTP window, five minutes). */
export const TOMBSTONE_SKEW_MS = 300000n;

export type TombstoneResult =
  { ok: true; deletedAtMs: bigint; byDevice: Uint8Array } | { ok: false; reason: TombstoneReason };

const ID_LEN = 16;
const SIG_LEN = 64;
const U64_MAX = 0xffffffffffffffffn;

const fail = (reason: TombstoneReason): TombstoneResult => ({ ok: false, reason });

const isBytes = (v: unknown, len: number): v is Uint8Array =>
  v instanceof Uint8Array && v.length === len;

/**
 * Verifies a tombstone against the stored roster. Never throws: the tombstone is
 * peer-controlled, so any shape or crypto failure is a typed reason.
 *
 * Checks run in this order, and the first failure is the reason returned:
 * `malformed` (lengths and ranges, so nothing below can throw on a bad shape),
 * `wrong_couple`, `from_the_future` (deleted_at after nowMs + TOMBSTONE_SKEW_MS; exactly
 * on the bound passes), `unknown_device`, `bad_signature`.
 *
 * The key is the signPk of the roster entry whose device id matches, never a key the
 * tombstone carries. A revoked entry is still on the roster, so its leave verifies.
 * The result holds the reason and nothing else; no key bytes leave this function.
 */
export function verifyTombstone(p: {
  tombstone: Tombstone;
  coupleId: Uint8Array;
  roster: RosterEntry[];
  nowMs: bigint;
}): TombstoneResult {
  try {
    const t = p.tombstone;
    if (
      !isBytes(t.coupleId, ID_LEN) ||
      !isBytes(t.deviceId, ID_LEN) ||
      !isBytes(t.leaveSig, SIG_LEN) ||
      typeof t.deletedAtMs !== 'bigint' ||
      t.deletedAtMs < 0n ||
      t.deletedAtMs > U64_MAX
    ) {
      return fail('malformed');
    }
    if (!(p.coupleId instanceof Uint8Array) || !equalBytes(t.coupleId, p.coupleId)) {
      return fail('wrong_couple');
    }
    if (t.deletedAtMs > p.nowMs + TOMBSTONE_SKEW_MS) return fail('from_the_future');

    const entry = p.roster.find((e) => equalBytes(e.dr.deviceId, t.deviceId));
    if (entry === undefined) return fail('unknown_device');

    const ok = ed25519.verify(
      t.leaveSig,
      sigLeaveInput(t.coupleId, t.deletedAtMs),
      entry.dr.signPk,
      {
        zip215: false,
      },
    );
    if (!ok) return fail('bad_signature');
    return { ok: true, deletedAtMs: t.deletedAtMs, byDevice: t.deviceId.slice() };
  } catch {
    // noble throws on a malformed key or point encoding; to the caller that is a
    // signature that does not verify.
    return fail('bad_signature');
  }
}
