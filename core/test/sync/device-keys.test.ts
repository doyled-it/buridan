import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { deviceIdOf } from '../../src/sync/kdf';
import { xwingKeypair } from '../../src/sync/hybrid';
import { createDeviceKeys, probeDevice, promoteStaged } from '../../src/sync/device-keys';
import { VaultUnavailable } from '../../src/sync/vault';
import { FakeVault, VaultCrash } from './fake-vault';

function seeds(tag: number): { sign: Uint8Array; kem: Uint8Array } {
  return {
    sign: Uint8Array.from({ length: 32 }, (_, i) => (tag * 37 + i * 3 + 1) & 0xff),
    kem: Uint8Array.from({ length: 32 }, (_, i) => (tag * 91 + i * 5 + 7) & 0xff),
  };
}

function entryOf(s: { sign: Uint8Array; kem: Uint8Array }): Uint8Array {
  const e = new Uint8Array(65);
  e[0] = 1;
  e.set(s.sign, 1);
  e.set(s.kem, 33);
  return e;
}

const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

describe('createDeviceKeys', () => {
  it('generateDevice writes one entry and returns the public keys', async () => {
    const vault = new FakeVault();
    const s = seeds(1);
    const keys = createDeviceKeys(vault, 'device');
    const out = await keys.generateDevice(s);
    expect(vault.calls).toEqual(['put:device']);
    expect(vault.entries.get('device')).toEqual(entryOf(s));
    expect(out.signPk).toEqual(ed25519.getPublicKey(s.sign));
    expect(out.kemPk).toEqual(xwingKeypair(s.kem).kemPk);
    expect(await keys.signPk()).toEqual(out.signPk);
  });

  it('generateDevice on the staged slot leaves the device slot alone', async () => {
    const vault = new FakeVault();
    await createDeviceKeys(vault, 'device').generateDevice(seeds(1));
    const before = vault.entries.get('device')!.slice();
    await createDeviceKeys(vault, 'staged').generateDevice(seeds(2));
    expect(vault.entries.get('device')).toEqual(before);
    expect(vault.entries.get('staged')).toEqual(entryOf(seeds(2)));
  });

  it('sign verifies under signPk and zero-fills its seed copy', async () => {
    const vault = new FakeVault();
    const keys = createDeviceKeys(vault, 'device');
    const { signPk } = await keys.generateDevice(seeds(1));
    vault.handedOut.length = 0;
    const msg = new Uint8Array([1, 2, 3]);
    const sig = await keys.sign(msg);
    expect(ed25519.verify(sig, msg, signPk)).toBe(true);
    expect(vault.handedOut).toHaveLength(1);
    expect(isZero(vault.handedOut[0]!)).toBe(true);
    // The stored entry is untouched.
    expect(vault.entries.get('device')).toEqual(entryOf(seeds(1)));
  });

  it('sign works on a fresh instance over an existing entry', async () => {
    const vault = new FakeVault();
    const { signPk } = await createDeviceKeys(vault, 'device').generateDevice(seeds(3));
    const fresh = createDeviceKeys(vault, 'device');
    expect(await fresh.signPk()).toEqual(signPk);
    const sig = await fresh.sign(new Uint8Array([9]));
    expect(ed25519.verify(sig, new Uint8Array([9]), signPk)).toBe(true);
  });

  it('kemSecret returns a fresh copy each call and zero-fills its seed copy', async () => {
    const vault = new FakeVault();
    const keys = createDeviceKeys(vault, 'device');
    await keys.generateDevice(seeds(1));
    vault.handedOut.length = 0;
    const a = await keys.kemSecret();
    const b = await keys.kemSecret();
    expect(a).toEqual(xwingKeypair(seeds(1).kem).kemSk);
    expect(b).toEqual(a);
    expect(a).not.toBe(b);
    a.fill(0);
    expect(isZero(b)).toBe(false);
    expect(vault.handedOut.every(isZero)).toBe(true);
  });

  it('rejects sign, signPk and kemSecret when no keys exist', async () => {
    const keys = createDeviceKeys(new FakeVault(), 'device');
    await expect(keys.sign(new Uint8Array(1))).rejects.toThrow();
    await expect(keys.signPk()).rejects.toThrow();
    await expect(keys.kemSecret()).rejects.toThrow();
  });

  it('discard on the staged slot leaves device intact', async () => {
    const vault = new FakeVault();
    await createDeviceKeys(vault, 'device').generateDevice(seeds(1));
    const staged = createDeviceKeys(vault, 'staged');
    await staged.generateDevice(seeds(2));
    await staged.discard();
    expect(vault.entries.has('staged')).toBe(false);
    expect(vault.entries.get('device')).toEqual(entryOf(seeds(1)));
    await expect(staged.signPk()).rejects.toThrow();
  });

  it('signPk and deviceId equal a fresh derivation from the same seeds', async () => {
    const vault = new FakeVault();
    const s = seeds(4);
    await createDeviceKeys(vault, 'device').generateDevice(s);
    const probe = await probeDevice(vault, 'device');
    const pk = ed25519.getPublicKey(s.sign);
    expect(probe).toEqual({ state: 'present', signPk: pk, deviceId: deviceIdOf(pk) });
  });
});

describe('VaultUnavailable', () => {
  it('is never turned into absent: probe says unavailable, sign and kemSecret reject', async () => {
    const vault = new FakeVault();
    const keys = createDeviceKeys(vault, 'device');
    await keys.generateDevice(seeds(1));
    vault.unavailable = true;
    expect(await probeDevice(vault, 'device')).toEqual({ state: 'unavailable' });
    expect(await probeDevice(vault, 'staged')).toEqual({ state: 'unavailable' });
    await expect(createDeviceKeys(vault, 'device').sign(new Uint8Array(1))).rejects.toBeInstanceOf(
      VaultUnavailable,
    );
    await expect(createDeviceKeys(vault, 'device').kemSecret()).rejects.toBeInstanceOf(
      VaultUnavailable,
    );
    await expect(promoteStaged(vault)).rejects.toBeInstanceOf(VaultUnavailable);
    expect(vault.entries.has('device')).toBe(true);
  });

  it('probe says absent only for a real null', async () => {
    expect(await probeDevice(new FakeVault(), 'device')).toEqual({ state: 'absent' });
  });

  it('a wrong length or version entry is VaultUnavailable, never absent', async () => {
    const bad: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array(64).fill(1),
      new Uint8Array(66).fill(1),
      (() => {
        const e = entryOf(seeds(1));
        e[0] = 2;
        return e;
      })(),
      (() => {
        const e = entryOf(seeds(1));
        e[0] = 0;
        return e;
      })(),
    ];
    for (const b of bad) {
      const vault = new FakeVault();
      vault.entries.set('device', b);
      expect(await probeDevice(vault, 'device')).toEqual({ state: 'unavailable' });
      const keys = createDeviceKeys(vault, 'device');
      await expect(keys.sign(new Uint8Array(1))).rejects.toBeInstanceOf(VaultUnavailable);
      await expect(keys.kemSecret()).rejects.toBeInstanceOf(VaultUnavailable);
      await expect(keys.signPk()).rejects.toBeInstanceOf(VaultUnavailable);
      vault.entries.set('staged', b);
      await expect(promoteStaged(vault)).rejects.toBeInstanceOf(VaultUnavailable);
      expect(vault.entries.has('device')).toBe(true);
      expect(vault.entries.get('device')).toEqual(b);
    }
  });

  it('error messages carry no seed bytes', async () => {
    const s = seeds(5);
    const messages: string[] = [];
    const collect = async (p: Promise<unknown>): Promise<void> => {
      try {
        await p;
      } catch (e) {
        messages.push(e instanceof Error ? `${e.name} ${e.message}` : String(e));
      }
    };
    // A wrong-version entry holding the real seeds, an unavailable vault, an empty vault.
    const wrong = entryOf(s);
    wrong[0] = 9;
    const v1 = new FakeVault();
    v1.entries.set('device', wrong);
    v1.entries.set('staged', wrong);
    const v2 = new FakeVault();
    await createDeviceKeys(v2, 'device').generateDevice(s);
    v2.unavailable = true;
    const v3 = new FakeVault();
    for (const v of [v1, v2, v3]) {
      const k = createDeviceKeys(v, 'device');
      await collect(k.sign(new Uint8Array(1)));
      await collect(k.kemSecret());
      await collect(k.signPk());
      await collect(promoteStaged(v));
    }
    expect(messages.length).toBeGreaterThan(5);
    const hexes = [bytesToHex(s.sign), bytesToHex(s.kem)];
    for (const m of messages) {
      for (const h of hexes) expect(m).not.toContain(h);
      // No run of three or more numeric byte values, the shape of a printed array.
      expect(m).not.toMatch(/\d+\s*,\s*\d+\s*,\s*\d+/);
    }
  });
});

describe('promoteStaged', () => {
  async function withStaged(): Promise<FakeVault> {
    const vault = new FakeVault();
    await createDeviceKeys(vault, 'device').generateDevice(seeds(1));
    await createDeviceKeys(vault, 'staged').generateDevice(seeds(2));
    return vault;
  }

  it('is idempotent and a second call returns nothing_staged', async () => {
    const vault = await withStaged();
    expect(await promoteStaged(vault)).toBe('promoted');
    expect(vault.entries.get('device')).toEqual(entryOf(seeds(2)));
    expect(vault.entries.has('staged')).toBe(false);
    expect(await promoteStaged(vault)).toBe('nothing_staged');
    expect(vault.entries.get('device')).toEqual(entryOf(seeds(2)));
  });

  it('returns nothing_staged with no staged entry and touches nothing', async () => {
    const vault = new FakeVault();
    await createDeviceKeys(vault, 'device').generateDevice(seeds(1));
    vault.calls.length = 0;
    expect(await promoteStaged(vault)).toBe('nothing_staged');
    expect(vault.calls).toEqual(['get:staged']);
  });

  it('runs put device, then beforeDelete(signPk), then delete staged', async () => {
    const vault = await withStaged();
    const order: string[] = [];
    let got: Uint8Array | null = null;
    vault.calls.length = 0;
    await promoteStaged(vault, async (signPk) => {
      order.push(`hook after ${vault.calls.join(',')}`);
      got = signPk.slice();
      // The device entry already holds the new identity when the hook runs.
      expect(vault.entries.get('device')).toEqual(entryOf(seeds(2)));
      expect(vault.entries.has('staged')).toBe(true);
      await Promise.resolve();
    });
    expect(order).toEqual(['hook after get:staged,put:device']);
    expect(got).toEqual(ed25519.getPublicKey(seeds(2).sign));
    expect(vault.calls).toEqual(['get:staged', 'put:device', 'delete:staged']);
  });

  it('a throw in beforeDelete leaves staged in place and a re-run repeats all three', async () => {
    const vault = await withStaged();
    await expect(
      promoteStaged(vault, () => Promise.reject(new Error('meta write failed'))),
    ).rejects.toThrow('meta write failed');
    expect(vault.entries.has('staged')).toBe(true);
    expect(vault.entries.get('device')).toEqual(entryOf(seeds(2)));
    vault.calls.length = 0;
    const hook: Uint8Array[] = [];
    expect(
      await promoteStaged(vault, (pk) => {
        hook.push(pk.slice());
        return Promise.resolve();
      }),
    ).toBe('promoted');
    expect(vault.calls).toEqual(['get:staged', 'put:device', 'delete:staged']);
    expect(hook).toHaveLength(1);
    expect(vault.entries.has('staged')).toBe(false);
  });

  it('zero-fills the staged copy it read', async () => {
    const vault = await withStaged();
    vault.handedOut.length = 0;
    await promoteStaged(vault);
    expect(vault.handedOut.length).toBeGreaterThan(0);
    expect(vault.handedOut.every(isZero)).toBe(true);
  });
});

describe('crash injection', () => {
  const OLD = entryOf(seeds(1));
  const NEW = entryOf(seeds(2));

  /** The device slot is whole: absent, or exactly one of the whole entries, and it probes present. */
  async function expectWhole(vault: FakeVault, allowed: Uint8Array[]): Promise<void> {
    const e = vault.entries.get('device');
    if (e) {
      expect(allowed.some((a) => bytesToHex(a) === bytesToHex(e))).toBe(true);
      const p = await probeDevice(vault, 'device');
      expect(p.state).toBe('present');
      if (p.state === 'present') {
        const s = e.subarray(1, 33);
        expect(p.signPk).toEqual(ed25519.getPublicKey(s));
      }
    }
  }

  it.each([['before'], ['after']] as const)(
    'generateDevice, crash %s every vault call: the identity is whole, old or new',
    async (when) => {
      // One call in generateDevice; sweep indices past the end to prove the sweep is complete.
      for (let k = 0; k < 3; k++) {
        const vault = new FakeVault();
        await createDeviceKeys(vault, 'device').generateDevice(seeds(1));
        vault.armCrash(k, when);
        const keys = createDeviceKeys(vault, 'device');
        let crashed = false;
        try {
          await keys.generateDevice(seeds(2));
        } catch (e) {
          crashed = e instanceof VaultCrash;
          if (!crashed) throw e;
        }
        expect(vault.calls).toEqual(['put:device']);
        vault.disarm();
        await expectWhole(vault, [OLD, NEW]);
        if (!crashed) expect(vault.entries.get('device')).toEqual(NEW);
      }
    },
  );

  it.each([['before'], ['after']] as const)(
    'promoteStaged, crash %s every vault call: whole identity, and a re-run converges',
    async (when) => {
      // get staged, put device, delete staged: three calls; k=3 never crashes.
      let crashes = 0;
      for (let k = 0; k < 4; k++) {
        const vault = new FakeVault();
        await createDeviceKeys(vault, 'device').generateDevice(seeds(1));
        await createDeviceKeys(vault, 'staged').generateDevice(seeds(2));
        vault.armCrash(k, when);
        const hooked: string[] = [];
        try {
          await promoteStaged(vault, (pk) => {
            hooked.push(bytesToHex(pk));
            return Promise.resolve();
          });
        } catch (e) {
          // A crash inside `get` surfaces as VaultUnavailable (the read failed), not as the crash.
          if (!(e instanceof VaultCrash) && !(e instanceof VaultUnavailable)) throw e;
          crashes++;
        }
        vault.disarm();
        await expectWhole(vault, [OLD, NEW]);
        // Staged is either still whole (and promotable) or gone.
        const st = vault.entries.get('staged');
        if (st) expect(bytesToHex(st)).toBe(bytesToHex(NEW));
        // A boot re-run converges to: device is NEW, staged is gone.
        await promoteStaged(vault);
        expect(vault.entries.get('device')).toEqual(NEW);
        expect(vault.entries.has('staged')).toBe(false);
        // The hook never ran before the new identity was in the device slot.
        for (const h of hooked) expect(h).toBe(bytesToHex(ed25519.getPublicKey(seeds(2).sign)));
      }
      expect(crashes).toBe(3);
    },
  );

  it('a crash before the first-ever generateDevice put leaves no identity, never a half one', async () => {
    const vault = new FakeVault();
    vault.armCrash(0, 'before');
    await expect(createDeviceKeys(vault, 'device').generateDevice(seeds(1))).rejects.toBeInstanceOf(
      VaultCrash,
    );
    vault.disarm();
    expect(await probeDevice(vault, 'device')).toEqual({ state: 'absent' });
  });
});
