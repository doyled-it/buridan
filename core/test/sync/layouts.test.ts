import { utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { DecodeError, concat, len16, u16, u32, u64, u8, z } from '../../src/sync/bytes';
import { deviceIdOf, fpOf, sha256 } from '../../src/sync/kdf';
import {
  HDR_LEN,
  aadOp,
  checkDR,
  decodeDR,
  decodeHdr,
  decodeRoster,
  encodeDR,
  encodeHdr,
  encodeRoster,
  originOf,
  parseWelcomeRoster,
  sigCreateInput,
  sigHttpInput,
  sigLeaveInput,
  sigOpInput,
  sigWsInput,
  verifierOf,
} from '../../src/sync/layouts';
import type { DeviceRecord, Hdr, RosterEntry } from '../../src/sync/layouts';

const fill = (n: number, v: number): Uint8Array => new Uint8Array(n).fill(v);

function makeDR(slot: 0 | 1, seed: number): DeviceRecord {
  const signPk = fill(32, seed);
  return { slot, deviceId: deviceIdOf(signPk), signPk, kemPk: fill(1216, seed + 1) };
}

function makeEntry(dr: DeviceRecord): RosterEntry {
  return { dr, status: 0, finalCounter: 0n, authority: 0 };
}

const hdr: Hdr = {
  v: 1,
  kind: 1,
  coupleId: fill(16, 0xa1),
  keyClass: 0,
  epoch: 7,
  deviceId: fill(16, 0xb2),
  counter: 0x0102030405060708n,
};

/** Hand-built welcome roster: count u16, DR, status, final_counter, authority, reg_count. */
function welcomeBytes(
  dr: DeviceRecord,
  o: { count?: number; status?: number; fc?: bigint; auth?: number; reg?: number } = {},
): Uint8Array {
  return concat(
    u16(o.count ?? 1),
    encodeDR(dr),
    u8(o.status ?? 0),
    u64(o.fc ?? 0n),
    u8(o.auth ?? 0),
    u8(o.reg ?? 0),
  );
}

describe('DR', () => {
  it('DR is 1265 bytes', () => {
    const dr = makeDR(1, 3);
    const b = encodeDR(dr);
    expect(b.length).toBe(1265);
    expect(b[0]).toBe(1);
    expect(b.slice(1, 17)).toEqual(dr.deviceId);
    expect(b.slice(17, 49)).toEqual(dr.signPk);
    expect(b.slice(49)).toEqual(dr.kemPk);
    expect(decodeDR(b)).toEqual(dr);
  });

  it('decodeDR rejects a wrong length and a slot other than 0 or 1', () => {
    const b = encodeDR(makeDR(0, 3));
    expect(() => decodeDR(b.slice(0, 1264))).toThrow(DecodeError);
    expect(() => decodeDR(concat(b, u8(0)))).toThrow(DecodeError);
    const bad = b.slice();
    bad[0] = 2;
    expect(() => decodeDR(bad)).toThrow(DecodeError);
  });

  it('encodeDR rejects wrong field sizes', () => {
    const dr = makeDR(0, 3);
    expect(() => encodeDR({ ...dr, deviceId: fill(15, 1) })).toThrow();
    expect(() => encodeDR({ ...dr, signPk: fill(31, 1) })).toThrow();
    expect(() => encodeDR({ ...dr, kemPk: fill(1215, 1) })).toThrow();
  });

  it('checkDR accepts a derived device id and rejects any other', () => {
    const dr = makeDR(0, 3);
    expect(() => checkDR(dr)).not.toThrow();
    expect(() => checkDR({ ...dr, deviceId: fill(16, 9) })).toThrow();
  });
});

describe('ROSTER', () => {
  it('ROSTER with one entry is 1278 bytes', () => {
    const e = makeEntry(makeDR(0, 5));
    const b = encodeRoster([e]);
    expect(b.length).toBe(1278);
    expect(b).toEqual(welcomeBytes(e.dr));
    expect(decodeRoster(b)).toEqual([e]);
  });

  it('round trips two entries with revoked status and authority 1', () => {
    const es: RosterEntry[] = [
      makeEntry(makeDR(0, 5)),
      { dr: makeDR(1, 9), status: 1, finalCounter: 77n, authority: 1 },
    ];
    const b = encodeRoster(es);
    expect(b.length).toBe(2 + 2 * 1275 + 1);
    expect(decodeRoster(b)).toEqual(es);
  });

  it('decodeRoster rejects reg_count other than 0, trailing bytes, truncation and bad enums', () => {
    const dr = makeDR(0, 5);
    expect(() => decodeRoster(welcomeBytes(dr, { reg: 1 }))).toThrow(DecodeError);
    expect(() => decodeRoster(concat(welcomeBytes(dr), u8(0)))).toThrow(DecodeError);
    expect(() => decodeRoster(welcomeBytes(dr).slice(0, 1277))).toThrow(DecodeError);
    expect(() => decodeRoster(welcomeBytes(dr, { status: 2 }))).toThrow(DecodeError);
    expect(() => decodeRoster(welcomeBytes(dr, { auth: 3 }))).toThrow(DecodeError);
    expect(() => decodeRoster(u16(60000))).toThrow(DecodeError);
  });
});

describe('parseWelcomeRoster rejects count 2, status 1, finalCounter 1, authority 1, reg_count 1, a wrong fingerprint, one extra trailing byte and a truncated buffer', () => {
  const dr = makeDR(0, 5);
  const fp = fpOf(encodeDR(dr));

  it('accepts exactly the inviter entry', () => {
    const e = parseWelcomeRoster(welcomeBytes(dr), fp);
    expect(e).toEqual(makeEntry(dr));
  });

  it('rejects count 2', () => {
    expect(() => parseWelcomeRoster(welcomeBytes(dr, { count: 2 }), fp)).toThrow(DecodeError);
  });
  it('rejects status 1', () => {
    expect(() => parseWelcomeRoster(welcomeBytes(dr, { status: 1 }), fp)).toThrow(DecodeError);
  });
  it('rejects finalCounter 1', () => {
    expect(() => parseWelcomeRoster(welcomeBytes(dr, { fc: 1n }), fp)).toThrow(DecodeError);
  });
  it('rejects authority 1', () => {
    expect(() => parseWelcomeRoster(welcomeBytes(dr, { auth: 1 }), fp)).toThrow(DecodeError);
  });
  it('rejects reg_count 1', () => {
    expect(() => parseWelcomeRoster(welcomeBytes(dr, { reg: 1 }), fp)).toThrow(DecodeError);
  });
  it('rejects a wrong fingerprint', () => {
    const other = fp.slice();
    other[31] = (other[31] as number) ^ 1;
    expect(() => parseWelcomeRoster(welcomeBytes(dr), other)).toThrow(DecodeError);
    expect(() => parseWelcomeRoster(welcomeBytes(dr), fp.slice(0, 31))).toThrow(DecodeError);
  });
  it('rejects one extra trailing byte', () => {
    expect(() => parseWelcomeRoster(concat(welcomeBytes(dr), u8(0)), fp)).toThrow(DecodeError);
  });
  it('rejects a truncated buffer', () => {
    expect(() => parseWelcomeRoster(welcomeBytes(dr).slice(0, 1277), fp)).toThrow(DecodeError);
    expect(() => parseWelcomeRoster(new Uint8Array(0), fp)).toThrow(DecodeError);
  });
  it('rejects an entry whose device id is not derived from its signing key', () => {
    const bad = { ...dr, deviceId: fill(16, 9) };
    const badFp = fpOf(encodeDR(bad));
    expect(() => parseWelcomeRoster(welcomeBytes(bad), badFp)).toThrow(DecodeError);
  });
});

describe('HDR', () => {
  it('HDR is 47 bytes and round trips', () => {
    const b = encodeHdr(hdr);
    expect(HDR_LEN).toBe(47);
    expect(b.length).toBe(47);
    expect(b).toEqual(
      concat(
        u8(1),
        u8(1),
        hdr.coupleId,
        u8(0),
        u32(7),
        hdr.deviceId,
        Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8),
      ),
    );
    expect(decodeHdr(b)).toEqual(hdr);
  });

  it('decodeHdr rejects a wrong length', () => {
    const b = encodeHdr(hdr);
    expect(() => decodeHdr(b.slice(0, 46))).toThrow(DecodeError);
    expect(() => decodeHdr(concat(b, u8(0)))).toThrow(DecodeError);
  });

  it('encodeHdr rejects out of range fields and wrong id sizes', () => {
    expect(() => encodeHdr({ ...hdr, epoch: 2 ** 32 })).toThrow();
    expect(() => encodeHdr({ ...hdr, kind: 256 })).toThrow();
    expect(() => encodeHdr({ ...hdr, counter: -1n })).toThrow();
    expect(() => encodeHdr({ ...hdr, coupleId: fill(15, 1) })).toThrow();
    expect(() => encodeHdr({ ...hdr, deviceId: fill(17, 1) })).toThrow();
  });
});

describe('signed and AAD layouts', () => {
  const h = encodeHdr(hdr);
  const nonce = fill(24, 0x33);
  const ct = fill(300, 0x44);

  it('aadOp equals Z("op-aad") || HDR', () => {
    expect(aadOp(h)).toEqual(concat(utf8ToBytes('buridan/v1/op-aad'), new Uint8Array(1), h));
  });

  it('sigOpInput equals Z("sig/op") || HDR || nonce || LEN32(ct)', () => {
    const expected = concat(
      utf8ToBytes('buridan/v1/sig/op'),
      Uint8Array.of(0),
      h,
      nonce,
      Uint8Array.of(0, 0, 0x01, 0x2c),
      ct,
    );
    expect(sigOpInput(h, nonce, ct)).toEqual(expected);
  });

  it('sigOpInput rejects a wrong header or nonce size', () => {
    expect(() => sigOpInput(h.slice(1), nonce, ct)).toThrow();
    expect(() => sigOpInput(h, nonce.slice(1), ct)).toThrow();
    expect(() => aadOp(h.slice(1))).toThrow();
  });

  it('originOf("Relay.Example:8787") equals LEN16("relay.example:8787")', () => {
    expect(originOf('Relay.Example:8787')).toEqual(len16(utf8ToBytes('relay.example:8787')));
  });

  const origin = originOf('relay.example');
  const dr = encodeDR(makeDR(0, 5));
  const coupleNonce = fill(32, 0x55);

  it('sigCreateInput lists couple_id, couple_nonce, DR, ts, origin', () => {
    expect(
      sigCreateInput({ coupleId: hdr.coupleId, coupleNonce, dr, tsMs: 1234n, origin }),
    ).toEqual(concat(z('sig/create'), hdr.coupleId, coupleNonce, dr, u64(1234n), origin));
  });

  it('sigHttpInput lists origin, method, path, ts, SHA-256(body)', () => {
    const body = utf8ToBytes('{"a":1}');
    expect(sigHttpInput({ origin, method: 'POST', path: '/v1/spaces/x', tsMs: 99n, body })).toEqual(
      concat(
        z('sig/http'),
        origin,
        len16(utf8ToBytes('POST')),
        len16(utf8ToBytes('/v1/spaces/x')),
        u64(99n),
        sha256(body),
      ),
    );
  });

  it('sigWsInput lists couple_id, origin, nonce, device_id, proto, epoch, since', () => {
    const n32 = fill(32, 0x66);
    expect(
      sigWsInput({
        coupleId: hdr.coupleId,
        origin,
        nonce: n32,
        deviceId: hdr.deviceId,
        proto: 1,
        epoch: 7,
        since: 42n,
      }),
    ).toEqual(
      concat(z('sig/ws'), hdr.coupleId, origin, n32, hdr.deviceId, u8(1), u32(7), u64(42n)),
    );
  });

  it('sigLeaveInput lists couple_id then deleted_at', () => {
    expect(sigLeaveInput(hdr.coupleId, 5n)).toEqual(concat(z('sig/leave'), hdr.coupleId, u64(5n)));
  });

  it('verifierOf is SHA-256(Z("pair-verifier") || jt)', () => {
    const jt = fill(32, 0x77);
    expect(verifierOf(jt)).toEqual(sha256(z('pair-verifier'), jt));
  });

  it('rejects wrong field sizes in signed inputs', () => {
    expect(() =>
      sigCreateInput({ coupleId: hdr.coupleId, coupleNonce: fill(31, 1), dr, tsMs: 1n, origin }),
    ).toThrow();
    expect(() =>
      sigCreateInput({ coupleId: hdr.coupleId, coupleNonce, dr: dr.slice(1), tsMs: 1n, origin }),
    ).toThrow();
    expect(() =>
      sigWsInput({
        coupleId: hdr.coupleId,
        origin,
        nonce: fill(31, 1),
        deviceId: hdr.deviceId,
        proto: 1,
        epoch: 1,
        since: 0n,
      }),
    ).toThrow();
    expect(() => sigLeaveInput(fill(15, 1), 1n)).toThrow();
  });
});
