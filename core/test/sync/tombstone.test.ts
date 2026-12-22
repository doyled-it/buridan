import { ed25519 } from '@noble/curves/ed25519.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deviceIdOf } from '../../src/sync/kdf';
import { sigLeaveInput } from '../../src/sync/layouts';
import type { RosterEntry } from '../../src/sync/layouts';
import { TOMBSTONE_SKEW_MS, verifyTombstone } from '../../src/sync/tombstone';
import type { Tombstone } from '../../src/sync/tombstone';

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + n) & 255);
const ramp = (n: number, start: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Who = { sk: Uint8Array; pk: Uint8Array; id: Uint8Array };
function who(n: number): Who {
  const sk = seed(n);
  const pk = ed25519.getPublicKey(sk);
  return { sk, pk, id: deviceIdOf(pk) };
}

const A = who(1);
const B = who(2);
const STRANGER = who(9);
const COUPLE = ramp(16, 10);
const OTHER_COUPLE = ramp(16, 200);
const NOW = 1_800_000_000_000n;
const DELETED_AT = NOW - 1_000n;

function entry(w: Who, slot: 0 | 1, status: 0 | 1 = 0): RosterEntry {
  return {
    dr: { slot, deviceId: w.id, signPk: w.pk, kemPk: new Uint8Array(1216) },
    status,
    finalCounter: 0n,
    authority: slot === 0 ? 0 : 1,
  };
}

const ROSTER = [entry(A, 0), entry(B, 1)];

function sign(w: Who, coupleId: Uint8Array, deletedAtMs: bigint): Tombstone {
  return {
    coupleId,
    deletedAtMs,
    deviceId: w.id,
    leaveSig: ed25519.sign(sigLeaveInput(coupleId, deletedAtMs), w.sk),
  };
}

const genuine = (): Tombstone => sign(A, COUPLE, DELETED_AT);

function verify(
  tombstone: Tombstone,
  over: { roster?: RosterEntry[]; nowMs?: bigint; coupleId?: Uint8Array } = {},
): ReturnType<typeof verifyTombstone> {
  return verifyTombstone({
    tombstone,
    coupleId: over.coupleId ?? COUPLE,
    roster: over.roster ?? ROSTER,
    nowMs: over.nowMs ?? NOW,
  });
}

describe('verifyTombstone', () => {
  it('accepts a genuine leave and reports its time and device', () => {
    const r = verify(genuine());
    expect(r).toEqual({ ok: true, deletedAtMs: DELETED_AT, byDevice: A.id });
  });

  it('has a skew allowance of five minutes', () => {
    expect(TOMBSTONE_SKEW_MS).toBe(300_000n);
  });

  describe('malformed', () => {
    it('rejects wrong field lengths without throwing', () => {
      const t = genuine();
      const bad: Tombstone[] = [
        { ...t, coupleId: t.coupleId.slice(0, 15) },
        { ...t, coupleId: new Uint8Array(17) },
        { ...t, deviceId: t.deviceId.slice(0, 15) },
        { ...t, deviceId: new Uint8Array(0) },
        { ...t, leaveSig: t.leaveSig.slice(0, 63) },
        { ...t, leaveSig: new Uint8Array(65) },
      ];
      for (const b of bad) expect(verify(b)).toEqual({ ok: false, reason: 'malformed' });
    });

    it('rejects a time outside u64 and a field that is not bytes', () => {
      const t = genuine();
      expect(verify({ ...t, deletedAtMs: -1n })).toEqual({ ok: false, reason: 'malformed' });
      expect(verify({ ...t, deletedAtMs: 1n << 64n })).toEqual({ ok: false, reason: 'malformed' });
      const junk = { ...t, leaveSig: 'nope' as unknown as Uint8Array };
      expect(verify(junk)).toEqual({ ok: false, reason: 'malformed' });
      const noTime = { ...t, deletedAtMs: 5 as unknown as bigint };
      expect(verify(noTime)).toEqual({ ok: false, reason: 'malformed' });
    });

    it('checks lengths before anything else', () => {
      const t = genuine();
      const r = verify({ ...t, coupleId: OTHER_COUPLE, leaveSig: t.leaveSig.slice(1) });
      expect(r).toEqual({ ok: false, reason: 'malformed' });
    });
  });

  it('wrong_couple: the couple id is not ours', () => {
    expect(verify(sign(A, OTHER_COUPLE, DELETED_AT))).toEqual({
      ok: false,
      reason: 'wrong_couple',
    });
  });

  it('a genuine tombstone for another couple space does not verify for ours', () => {
    // Same device, a real signature, but over the other couple's id. Relabelling
    // it as ours breaks the signature; leaving it as is names the wrong couple.
    const real = sign(A, OTHER_COUPLE, DELETED_AT);
    expect(verify(real).ok).toBe(false);
    expect(verify({ ...real, coupleId: COUPLE })).toEqual({ ok: false, reason: 'bad_signature' });
    const theirRoster = verify(real, { coupleId: OTHER_COUPLE });
    expect(theirRoster.ok).toBe(true);
  });

  describe('from_the_future', () => {
    it('is ok at exactly now plus the skew', () => {
      const t = sign(A, COUPLE, NOW + TOMBSTONE_SKEW_MS);
      expect(verify(t).ok).toBe(true);
    });

    it('fails one millisecond past the bound', () => {
      const t = sign(A, COUPLE, NOW + TOMBSTONE_SKEW_MS + 1n);
      expect(verify(t)).toEqual({ ok: false, reason: 'from_the_future' });
    });
  });

  it('unknown_device: the device is not on the roster', () => {
    expect(verify(sign(STRANGER, COUPLE, DELETED_AT))).toEqual({
      ok: false,
      reason: 'unknown_device',
    });
    expect(verify(genuine(), { roster: [] })).toEqual({ ok: false, reason: 'unknown_device' });
  });

  it('bad_signature: the signature does not verify', () => {
    const t = genuine();
    const sig = t.leaveSig.slice();
    sig[0] = (sig[0] as number) ^ 1;
    expect(verify({ ...t, leaveSig: sig })).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('bad_signature: a signature by the wrong roster device', () => {
    // B signs, but the tombstone claims A. Only A's roster key is tried.
    const t = { ...sign(B, COUPLE, DELETED_AT), deviceId: A.id };
    expect(verify(t)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('bad_signature: a non-canonical or all-zero signature never throws', () => {
    const t = genuine();
    expect(verify({ ...t, leaveSig: new Uint8Array(64) })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    expect(verify({ ...t, leaveSig: new Uint8Array(64).fill(255) })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('bad_signature: a roster entry with a broken key never throws', () => {
    const broken: RosterEntry = {
      ...entry(A, 0),
      dr: { ...entry(A, 0).dr, signPk: new Uint8Array(5) },
    };
    expect(verify(genuine(), { roster: [broken, entry(B, 1)] })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('checks the reasons in a fixed order', () => {
    // wrong_couple beats from_the_future, unknown_device and bad_signature.
    const wrongEverything: Tombstone = {
      coupleId: OTHER_COUPLE,
      deletedAtMs: NOW + TOMBSTONE_SKEW_MS + 1n,
      deviceId: STRANGER.id,
      leaveSig: new Uint8Array(64),
    };
    expect(verify(wrongEverything)).toEqual({ ok: false, reason: 'wrong_couple' });
    // from_the_future beats unknown_device and bad_signature.
    const future = { ...wrongEverything, coupleId: COUPLE };
    expect(verify(future)).toEqual({ ok: false, reason: 'from_the_future' });
    // unknown_device beats bad_signature.
    const stranger = { ...future, deletedAtMs: DELETED_AT };
    expect(verify(stranger)).toEqual({ ok: false, reason: 'unknown_device' });
  });

  it('a revoked roster entry still verifies', () => {
    // Protocol 5.3: only a verified leave_sig against the stored roster counts. A
    // revoked device is still on the roster, so its leave is real.
    const revoked = [entry(A, 0, 1), entry(B, 1)];
    expect(verify(genuine(), { roster: revoked }).ok).toBe(true);
  });

  it('uses only the roster key, never anything carried by the tombstone', () => {
    // The tombstone's own device id is the lookup key. Signing with a key whose id is
    // not on the roster cannot be rescued by putting a roster id on it.
    const t = { ...sign(STRANGER, COUPLE, DELETED_AT), deviceId: A.id };
    expect(verify(t)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('does not mutate its input', () => {
    const t = genuine();
    const snapshot = { ...t, coupleId: t.coupleId.slice(), leaveSig: t.leaveSig.slice() };
    verify(t);
    expect(t.coupleId).toEqual(snapshot.coupleId);
    expect(t.leaveSig).toEqual(snapshot.leaveSig);
  });

  it('flipping any single bit of any tombstone field never verifies', () => {
    const base = genuine();
    const fields = ['coupleId', 'deviceId', 'leaveSig', 'deletedAtMs'] as const;
    const sizes = { coupleId: 128, deviceId: 128, leaveSig: 512, deletedAtMs: 64 };
    fc.assert(
      fc.property(fc.constantFrom(...fields), fc.nat({ max: 511 }), (field, rawBit) => {
        const bit = rawBit % sizes[field];
        const t: Tombstone = {
          coupleId: base.coupleId.slice(),
          deletedAtMs: base.deletedAtMs,
          deviceId: base.deviceId.slice(),
          leaveSig: base.leaveSig.slice(),
        };
        if (field === 'deletedAtMs') {
          t.deletedAtMs = base.deletedAtMs ^ (1n << BigInt(bit));
        } else {
          const bytes = t[field];
          bytes[bit >> 3] = (bytes[bit >> 3] as number) ^ (1 << (bit & 7));
        }
        return !verify(t).ok;
      }),
      { numRuns: 2000 },
    );
  });

  it('never throws on arbitrary peer input', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ maxLength: 80 }),
        fc.uint8Array({ maxLength: 80 }),
        fc.uint8Array({ maxLength: 80 }),
        fc.bigInt({ min: -(1n << 70n), max: 1n << 70n }),
        (coupleId, deviceId, leaveSig, deletedAtMs) => {
          const r = verify({ coupleId, deviceId, leaveSig, deletedAtMs });
          return r.ok === false;
        },
      ),
    );
  });

  it('carries nothing but the typed reason on failure', () => {
    const r = verify({ ...genuine(), leaveSig: new Uint8Array(64) });
    expect(Object.keys(r).sort()).toEqual(['ok', 'reason']);
  });
});
