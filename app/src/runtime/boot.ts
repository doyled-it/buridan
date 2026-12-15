// Boot: what the phone holds and which state that is (app-runtime design 6.8 and 6.10).
//
// The order is fixed and restart safe:
//   1. keep the database directory out of backups; if that fails, do not open the database;
//   2. open the store (a newer schema is `update_needed`, any other failure `db_unreadable`);
//   3. promote the joiner's staged keys when a final joiner record exists and `staged` is present;
//   4. probe the vault and compare the device id with the database's: `classifyBoot`.
//
// Nothing here writes except the promotion, and nothing here wipes. An unreadable vault is never
// read as "absent" (that would start a fresh identity over a live one). No message or log carries a
// key, an id or a path.

import {
  StoreSchemaError,
  VaultUnavailable,
  createSqlStore,
  deviceIdOf,
  equalBytes,
  probeDevice,
  promoteStaged,
} from '@buridan/core';
import type { DeviceProbe, PersistedPairing, SqlStore } from '@buridan/core';
import type { Platform } from './platform/compose';

export type Mode = 'solo' | 'paired' | 'readonly' | 'lost';

export type BootState =
  | 'first_launch'
  | 'normal'
  | 'keys_present_db_empty'
  | 'lost_keys'
  | 'mismatch'
  | 'keys_unreadable'
  | 'db_unreadable'
  | 'update_needed';

/**
 * The table of design 6.10. `lastCouple` does not change the state; it is the input the screens
 * use to offer "Leave the old list, then start a new one" on `keys_present_db_empty`, kept in the
 * signature so the decision reads in one place.
 */
export function classifyBoot(p: {
  probe: DeviceProbe;
  dbDeviceId: Uint8Array | null;
  lastCouple: Uint8Array | null;
}): BootState {
  const { probe, dbDeviceId } = p;
  // Unreadable is never absent: nothing may be wiped or started over because of it.
  if (probe.state === 'unavailable') return 'keys_unreadable';
  if (probe.state === 'absent') return dbDeviceId === null ? 'first_launch' : 'lost_keys';
  if (dbDeviceId === null) return 'keys_present_db_empty';
  return equalBytes(probe.deviceId, dbDeviceId) ? 'normal' : 'mismatch';
}

export function hexOf(b: Uint8Array): string {
  let out = '';
  for (const x of b) out += x.toString(16).padStart(2, '0');
  return out;
}

/** The result of the part of boot that opens the database. */
export type Opened =
  { ok: true; sql: SqlStore } | { ok: false; state: 'db_unreadable' | 'update_needed' };

/** Steps 1 and 2. A failed exclusion never reaches `openDb`. */
export async function openStore(platform: Platform): Promise<Opened> {
  try {
    await platform.ensureBackupExcluded();
  } catch {
    return { ok: false, state: 'db_unreadable' };
  }
  try {
    const db = await platform.openDb();
    return { ok: true, sql: await createSqlStore(db) };
  } catch (e) {
    if (e instanceof StoreSchemaError && e.kind === 'newer_than_build') {
      return { ok: false, state: 'update_needed' };
    }
    return { ok: false, state: 'db_unreadable' };
  }
}

/** What step 4 found. `probe` is the device slot after any promotion. */
export type Classified = {
  state: BootState;
  probe: DeviceProbe;
  dbDeviceId: Uint8Array | null;
  /** The 16-byte couple id of `last-couple`, or null when absent or unreadable. */
  lastCouple: Uint8Array | null;
  /** The pairing record, for the session to resume from. Null when there is none. */
  pairing: PersistedPairing | null;
  promoted: boolean;
};

const COUPLE_ID_LENGTH = 16;

async function readLastCouple(platform: Platform): Promise<Uint8Array | null> {
  try {
    const raw = await platform.vault.get('last-couple');
    if (raw === null || raw.length !== COUPLE_ID_LENGTH) return null;
    return raw;
  } catch {
    // An unreadable entry only costs the offer to leave the old list; it never decides a state.
    return null;
  }
}

/**
 * Steps 3 and 4. Safe to run again at any time (retry, after a wipe): the promotion is idempotent
 * and the rest only reads.
 */
export async function classifyNow(platform: Platform, sql: SqlStore): Promise<Classified> {
  let pairing: PersistedPairing | null;
  let dbDeviceId: Uint8Array | null;
  try {
    pairing = await sql.store.load();
    dbDeviceId = await sql.deviceId();
  } catch {
    return failed('db_unreadable');
  }

  let promoted = false;
  if (pairing !== null && pairing.role === 'joiner' && pairing.phase === 'final') {
    const staged = await probeDevice(platform.vault, 'staged');
    if (staged.state === 'unavailable') return failed('keys_unreadable', pairing, dbDeviceId);
    if (staged.state === 'present') {
      try {
        // The hook moves meta.device_id to the new id before the staged copy is deleted, so a kill
        // between the two steps boots normal after the repeat.
        await promoteStaged(platform.vault, (signPk) => sql.setDeviceId(deviceIdOf(signPk)));
        promoted = true;
      } catch (e) {
        return failed(
          e instanceof VaultUnavailable ? 'keys_unreadable' : 'db_unreadable',
          pairing,
          dbDeviceId,
        );
      }
      try {
        dbDeviceId = await sql.deviceId();
      } catch {
        return failed('db_unreadable', pairing);
      }
    }
  }

  const probe = await probeDevice(platform.vault, 'device');
  const lastCouple = await readLastCouple(platform);
  const state = classifyBoot({ probe, dbDeviceId, lastCouple });
  return { state, probe, dbDeviceId, lastCouple, pairing, promoted };
}

function failed(
  state: 'db_unreadable' | 'keys_unreadable',
  pairing: PersistedPairing | null = null,
  dbDeviceId: Uint8Array | null = null,
): Classified {
  return {
    state,
    probe: { state: 'unavailable' },
    dbDeviceId,
    lastCouple: null,
    pairing,
    promoted: false,
  };
}
