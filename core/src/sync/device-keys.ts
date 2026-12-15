// The phone's device keys over a `SecretVault` (design 6.2, 6.2.1, 6.2.2).
//
// One vault entry per identity: a version byte (1), the 32-byte Ed25519 seed, the 32-byte X-Wing
// seed. One `put` writes both seeds, so a kill can never leave a new signing seed beside an old
// KEM seed. A wrong length or version is `VaultUnavailable`, never "absent".
//
// Secrets stay in memory only as long as a call needs them and are zero-filled before it
// returns. Public keys are the only thing cached. Nothing here logs, and no error message carries
// a byte value.

import { ed25519 } from '@noble/curves/ed25519.js';
import { xwingKeypair } from './hybrid';
import { deviceIdOf } from './kdf';
import type { Keys } from './ports';
import type { SecretVault, VaultName } from './vault';
import { VaultUnavailable } from './vault';

export type KeySlot = 'device' | 'staged';

export type DeviceProbe =
  | { state: 'absent' }
  | { state: 'present'; signPk: Uint8Array; deviceId: Uint8Array }
  | { state: 'unavailable' };

const VERSION = 1;
const SEED = 32;
const ENTRY_LENGTH = 1 + SEED + SEED;

/** A parsed entry. The seeds are views into `raw`; `wipe` zero-fills all of it. */
type Entry = { sign: Uint8Array; kem: Uint8Array; wipe: () => void };

/** Reads and checks one slot. `null` only when the vault said the entry is absent. */
async function readEntry(vault: SecretVault, slot: VaultName): Promise<Entry | null> {
  let raw: Uint8Array | null;
  try {
    raw = await vault.get(slot);
  } catch {
    // Whatever the platform threw, the read failed. The cause is dropped on purpose.
    throw new VaultUnavailable();
  }
  if (raw === null) return null;
  if (!(raw instanceof Uint8Array)) throw new VaultUnavailable();
  if (raw.length !== ENTRY_LENGTH || raw[0] !== VERSION) {
    raw.fill(0);
    throw new VaultUnavailable('secret vault entry is malformed');
  }
  const held = raw;
  return {
    sign: held.subarray(1, 1 + SEED),
    kem: held.subarray(1 + SEED),
    wipe: () => held.fill(0),
  };
}

function encodeEntry(sign: Uint8Array, kem: Uint8Array): Uint8Array {
  const out = new Uint8Array(ENTRY_LENGTH);
  out[0] = VERSION;
  out.set(sign, 1);
  out.set(kem, 1 + SEED);
  return out;
}

function noKeys(): Error {
  return new Error('no device keys');
}

/** The Ed25519 public key of an entry's signing seed. */
function signPkOf(e: Entry): Uint8Array {
  return ed25519.getPublicKey(e.sign);
}

export function createDeviceKeys(vault: SecretVault, slot: KeySlot): Keys {
  let cachedSignPk: Uint8Array | null = null;

  return {
    async generateDevice(seeds) {
      if (seeds.sign.length !== SEED || seeds.kem.length !== SEED) {
        throw new Error('device seeds must be 32 bytes each');
      }
      const entry = encodeEntry(seeds.sign, seeds.kem);
      let kemSk: Uint8Array | null = null;
      try {
        const signPk = ed25519.getPublicKey(seeds.sign);
        const kp = xwingKeypair(seeds.kem);
        kemSk = kp.kemSk;
        await vault.put(slot, entry);
        cachedSignPk = signPk;
        return { signPk: signPk.slice(), kemPk: kp.kemPk };
      } finally {
        entry.fill(0);
        kemSk?.fill(0);
      }
    },

    async signPk() {
      if (cachedSignPk) return cachedSignPk.slice();
      const e = await readEntry(vault, slot);
      if (!e) throw noKeys();
      try {
        cachedSignPk = signPkOf(e);
      } finally {
        e.wipe();
      }
      return cachedSignPk.slice();
    },

    async sign(message) {
      const e = await readEntry(vault, slot);
      if (!e) throw noKeys();
      try {
        return ed25519.sign(message, e.sign);
      } finally {
        e.wipe();
      }
    },

    async kemSecret() {
      const e = await readEntry(vault, slot);
      if (!e) throw noKeys();
      let kemSk: Uint8Array | null = null;
      try {
        kemSk = xwingKeypair(e.kem).kemSk;
        return kemSk.slice();
      } finally {
        kemSk?.fill(0);
        e.wipe();
      }
    },

    async discard() {
      cachedSignPk?.fill(0);
      cachedSignPk = null;
      await vault.delete(slot);
    },
  };
}

/**
 * Makes the staged identity the device identity (design 6.2.2): `put` of `device` from `staged`,
 * then `beforeDelete(signPk)`, then `delete` of `staged`. Every crash point leaves the old
 * identity or the new one whole. A throw in `beforeDelete` leaves `staged` in place, so a re-run
 * repeats all three steps. The session passes the hook that moves `meta.device_id` to the new
 * device id before the staged copy goes.
 */
export async function promoteStaged(
  vault: SecretVault,
  beforeDelete?: (signPk: Uint8Array) => Promise<void>,
): Promise<'promoted' | 'nothing_staged'> {
  const staged = await readEntry(vault, 'staged');
  if (!staged) return 'nothing_staged';
  try {
    const signPk = signPkOf(staged);
    const copy = encodeEntry(staged.sign, staged.kem);
    try {
      await vault.put('device', copy);
    } finally {
      copy.fill(0);
    }
    if (beforeDelete) await beforeDelete(signPk);
    await vault.delete('staged');
    return 'promoted';
  } finally {
    staged.wipe();
  }
}

/**
 * What identity a slot holds, without exposing a secret. A read that fails or an entry that does
 * not parse is `unavailable`, never `absent`.
 */
export async function probeDevice(vault: SecretVault, slot: KeySlot): Promise<DeviceProbe> {
  let e: Entry | null;
  try {
    e = await readEntry(vault, slot);
  } catch {
    return { state: 'unavailable' };
  }
  if (!e) return { state: 'absent' };
  try {
    const signPk = signPkOf(e);
    return { state: 'present', signPk, deviceId: deviceIdOf(signPk) };
  } finally {
    e.wipe();
  }
}
