import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import inputs from '../vectors/inputs.json';
import vectors from '../vectors/sync-1a.json';
import { deviceIdOf } from '../../src/sync/kdf';
import { DR_LEN, decodeDR, encodeDR } from '../../src/sync/layouts';
import { KEM_PK_LEN, KEM_SK_LEN } from '../../src/sync/hybrid';
import { makeDeviceRecord, xwingKeypair } from '../../src/sync';
import {
  JOIN_POLL_MS,
  JOIN_WAIT_MS,
  JOIN_TTL_MS,
  QR_TTL_MS,
  WELCOME_WAIT_MS,
  YESNO_TTL_MS,
} from '../../src/sync/limits';

const signPk = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const seed = hexToBytes(inputs.creator.xwing_seed);
const vectorDr = (vectors.vectors as Record<string, Record<string, string>>)[
  'dr.creator'
] as Record<string, string>;

describe('pairing helpers', () => {
  it('makeDeviceRecord derives the device id from the sign key', () => {
    const { kemPk } = xwingKeypair(seed);
    const rec = makeDeviceRecord({ slot: 1, signPk, kemPk });
    expect(rec.slot).toBe(1);
    expect(bytesToHex(rec.deviceId)).toBe(bytesToHex(deviceIdOf(signPk)));
    expect(rec.signPk).toEqual(signPk);
    expect(rec.kemPk).toEqual(kemPk);
    const wire = encodeDR(rec);
    expect(wire.length).toBe(DR_LEN);
    expect(decodeDR(wire)).toEqual(rec);
  });

  it('makeDeviceRecord rejects a wrong key length and slot 2', () => {
    const { kemPk } = xwingKeypair(seed);
    expect(() => makeDeviceRecord({ slot: 0, signPk: signPk.slice(0, 31), kemPk })).toThrow(Error);
    expect(() => makeDeviceRecord({ slot: 0, signPk, kemPk: kemPk.slice(0, 1215) })).toThrow(Error);
    expect(() => makeDeviceRecord({ slot: 2 as 0, signPk, kemPk })).toThrow(Error);
  });

  it('xwingKeypair is deterministic and matches the vector kem_pk for the vector seed', () => {
    const a = xwingKeypair(seed);
    const b = xwingKeypair(seed);
    expect(bytesToHex(a.kemPk)).toBe(bytesToHex(b.kemPk));
    expect(bytesToHex(a.kemSk)).toBe(bytesToHex(b.kemSk));
    expect(a.kemPk.length).toBe(KEM_PK_LEN);
    expect(a.kemSk.length).toBe(KEM_SK_LEN);
    expect(bytesToHex(a.kemPk)).toBe(vectorDr['kem_pk']);
    const other = xwingKeypair(hexToBytes(inputs.joiner.xwing_seed));
    expect(bytesToHex(other.kemPk)).not.toBe(bytesToHex(a.kemPk));
    expect(() => xwingKeypair(seed.slice(0, 31))).toThrow(Error);
  });

  it('limits match spec section 4', () => {
    expect(QR_TTL_MS).toBe(120000);
    expect(YESNO_TTL_MS).toBe(120000);
    expect(WELCOME_WAIT_MS).toBe(30000);
    expect(JOIN_TTL_MS).toBe(600000);
    expect(JOIN_POLL_MS).toBe(2000);
    expect(JOIN_WAIT_MS).toBe(120000);
  });
});
