import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DecodeError, concat, len32, u16, u32, u64, u8 } from '../../src/sync/bytes';
import { deviceIdOf } from '../../src/sync/kdf';
import { aadOp, encodeHdr, sigOpInput } from '../../src/sync/layouts';
import { ENV_MAX, MAX_PAYLOAD, PAD_BLOCK } from '../../src/sync/limits';
import {
  OpenError,
  type SealParams,
  openInner,
  parseWire,
  sealOp,
  sealOpWith,
  verifyWireSig,
} from '../../src/sync/seal';

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

const signSk = seed(1);
const signPk = ed25519.getPublicKey(signSk);
const deviceId = deviceIdOf(signPk);
const otherDeviceId = deviceIdOf(ed25519.getPublicKey(seed(2)));
const coupleKey = seed(3);
const coupleId = ramp(16, 100);
const nonce = ramp(24, 50);

function params(over: Partial<SealParams> = {}): SealParams {
  return {
    coupleKey,
    signSk,
    coupleId,
    deviceId,
    counter: 5n,
    hlc: 0x0123456789abcdefn,
    opType: 0x0100,
    flags: 1,
    vv: [{ deviceId: otherDeviceId, counter: 9n }],
    payload: ramp(300),
    nonce,
    ...over,
  };
}

const HDR_END = 47;
const NONCE_END = HDR_END + 24;
const CT_START = NONCE_END + 4;

/** Builds a signed wire around caller-supplied inner plaintext bytes. */
function wireAround(inner: Uint8Array, hdrOver: { counter?: bigint; deviceId?: Uint8Array } = {}) {
  const hdrBytes = encodeHdr({
    v: 1,
    kind: 1,
    coupleId,
    keyClass: 0,
    epoch: 1,
    deviceId: hdrOver.deviceId ?? deviceId,
    counter: hdrOver.counter ?? 5n,
  });
  const ct = xchacha20poly1305(coupleKey, nonce, aadOp(hdrBytes)).encrypt(inner);
  const sig = ed25519.sign(sigOpInput(hdrBytes, nonce, ct), signSk);
  return concat(hdrBytes, nonce, len32(ct), sig);
}

/** Inner plaintext per section 3.2 with every field overridable. */
function innerBytes(
  o: {
    counter?: bigint;
    vvCount?: number;
    vvEntries?: Uint8Array;
    payloadLen?: number;
    payload?: Uint8Array;
    pad?: (b: Uint8Array) => Uint8Array;
    innerV?: number;
  } = {},
): Uint8Array {
  const payload = o.payload ?? ramp(10);
  const vvEntries = o.vvEntries ?? new Uint8Array(0);
  const body = concat(
    u8(o.innerV ?? 1),
    coupleId,
    deviceId,
    u64(o.counter ?? 5n),
    u32(1),
    u64(7n),
    u16(0x0100),
    u8(0),
    u8(o.vvCount ?? 0),
    vvEntries,
    u32(o.payloadLen ?? payload.length),
    payload,
  );
  const padded = new Uint8Array(Math.ceil(body.length / PAD_BLOCK) * PAD_BLOCK);
  padded.set(body);
  return o.pad ? o.pad(padded) : padded;
}

function openCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpenError) return e.code;
    throw e;
  }
  return 'no error';
}

describe('sealOp and openInner', () => {
  it('seal then open round trips', () => {
    const p = params();
    const wire = sealOp(p);
    const w = parseWire(wire);
    expect(w.hdr).toEqual({
      v: 1,
      kind: 1,
      coupleId,
      keyClass: 0,
      epoch: 1,
      deviceId,
      counter: 5n,
    });
    expect(w.nonce).toEqual(nonce);
    expect(verifyWireSig(w, signPk)).toBe(true);
    const inner = openInner(w, coupleKey);
    expect(inner).toEqual({
      coupleId,
      deviceId,
      counter: 5n,
      epoch: 1,
      hlc: p.hlc,
      opType: 0x0100,
      flags: 1,
      vv: p.vv,
      payload: p.payload,
    });
  });

  it('round trips an empty payload with no vv and with two vv entries', () => {
    for (const vv of [
      [],
      [
        { deviceId: otherDeviceId, counter: 1n },
        { deviceId, counter: 0xffffffffffffffffn },
      ],
    ]) {
      const p = params({ vv, payload: new Uint8Array(0) });
      const w = parseWire(sealOp(p));
      const inner = openInner(w, coupleKey);
      expect(inner.vv).toEqual(vv);
      expect(inner.payload).toEqual(new Uint8Array(0));
    }
  });

  it('ciphertext length is a multiple of 256 plus 16', () => {
    for (const n of [0, 1, 100, 170, 171, 255, 256, 1000, MAX_PAYLOAD]) {
      const wire = sealOp(params({ payload: ramp(n) }));
      const w = parseWire(wire);
      expect((w.ct.length - 16) % PAD_BLOCK).toBe(0);
      expect(w.ct.length).toBeGreaterThanOrEqual(PAD_BLOCK + 16);
      expect(wire.length).toBe(47 + 24 + 4 + w.ct.length + 64);
    }
  });

  it('flipping any single byte of HDR, nonce, ct or sig makes open or verify fail', () => {
    const wire = sealOp(params());
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: wire.length - 1 }),
        fc.integer({ min: 0, max: 7 }),
        (pos, bit) => {
          const bad = wire.slice();
          bad[pos] = (bad[pos] as number) ^ (1 << bit);
          let w;
          try {
            w = parseWire(bad);
          } catch (e) {
            return e instanceof DecodeError;
          }
          if (!verifyWireSig(w, signPk)) return true;
          try {
            openInner(w, coupleKey);
          } catch (e) {
            return e instanceof OpenError;
          }
          return false;
        },
      ),
      { numRuns: 500 },
    );
  });

  it('every byte position fails when flipped', () => {
    const wire = sealOp(params({ payload: ramp(20) }));
    for (let pos = 0; pos < wire.length; pos++) {
      const bad = wire.slice();
      bad[pos] = (bad[pos] as number) ^ 0x01;
      let rejected: boolean;
      try {
        const w = parseWire(bad);
        if (verifyWireSig(w, signPk)) {
          openInner(w, coupleKey);
          rejected = false;
        } else {
          rejected = true;
        }
      } catch {
        rejected = true;
      }
      expect(rejected, `position ${pos}`).toBe(true);
    }
  });

  it('wrong key fails with aead', () => {
    const w = parseWire(sealOp(params()));
    expect(openCode(() => openInner(w, seed(4)))).toBe('aead');
  });

  it('swapped header device_id fails', () => {
    const wire = sealOp(params());
    const bad = wire.slice();
    bad.set(otherDeviceId, 1 + 1 + 16 + 1 + 4);
    const w = parseWire(bad);
    expect(w.hdr.deviceId).toEqual(otherDeviceId);
    expect(openCode(() => openInner(w, coupleKey))).toBe('aead');
    expect(verifyWireSig(w, signPk)).toBe(false);
  });

  it('non-zero padding byte fails with padding', () => {
    const inner = innerBytes({
      pad: (b) => {
        b[b.length - 1] = 1;
        return b;
      },
    });
    const w = parseWire(wireAround(inner));
    expect(openCode(() => openInner(w, coupleKey))).toBe('padding');
  });

  it('plaintext that is not a multiple of 256 fails with padding', () => {
    const inner = innerBytes().slice(0, 255);
    const w = parseWire(wireAround(inner));
    expect(openCode(() => openInner(w, coupleKey))).toBe('padding');
  });

  it('inner counter differing from header fails with inner_mismatch', () => {
    const w = parseWire(wireAround(innerBytes({ counter: 6n })));
    expect(openCode(() => openInner(w, coupleKey))).toBe('inner_mismatch');
  });

  it('inner device_id and couple_id differing from header fail with inner_mismatch', () => {
    const base = innerBytes();
    const badDevice = base.slice();
    badDevice[1 + 16] = (badDevice[1 + 16] as number) ^ 1;
    const badCouple = base.slice();
    badCouple[1] = (badCouple[1] as number) ^ 1;
    for (const inner of [badDevice, badCouple]) {
      const w = parseWire(wireAround(inner));
      expect(openCode(() => openInner(w, coupleKey))).toBe('inner_mismatch');
    }
  });

  it('inner epoch differing from header fails with inner_mismatch', () => {
    const inner = innerBytes();
    inner[1 + 16 + 16 + 8 + 3] = 2;
    const w = parseWire(wireAround(inner));
    expect(openCode(() => openInner(w, coupleKey))).toBe('inner_mismatch');
  });

  it('well-formed AEAD with malformed inner fails with malformed', () => {
    const cases: Uint8Array[] = [
      innerBytes({ innerV: 2 }),
      innerBytes({ payloadLen: 100000 }),
      innerBytes({ payloadLen: 300 }),
      innerBytes({ vvCount: 3, vvEntries: new Uint8Array(72) }),
      new Uint8Array(PAD_BLOCK).slice(0, 10),
      new Uint8Array(0),
    ];
    for (const inner of cases) {
      const w = parseWire(wireAround(inner));
      expect(openCode(() => openInner(w, coupleKey))).toBe('malformed');
    }
  });

  it('duplicate vv device ids fail with malformed', () => {
    const entry = concat(otherDeviceId, u64(1n));
    const inner = innerBytes({ vvCount: 2, vvEntries: concat(entry, entry) });
    const w = parseWire(wireAround(inner));
    expect(openCode(() => openInner(w, coupleKey))).toBe('malformed');
  });

  it('payload of 16385 bytes throws', () => {
    expect(() => sealOp(params({ payload: ramp(MAX_PAYLOAD + 1) }))).toThrow();
  });

  it('three vv entries throws', () => {
    const e = { deviceId: otherDeviceId, counter: 1n };
    expect(() => sealOp(params({ vv: [e, e, e] }))).toThrow();
  });

  it('ENV_MAX boundary: largest payload that fits seals, one more byte throws', () => {
    // With MAX_PAYLOAD at 16384 the payload cap binds before ENV_MAX does.
    const worst = params({
      payload: ramp(MAX_PAYLOAD),
      vv: [
        { deviceId: otherDeviceId, counter: 1n },
        { deviceId, counter: 2n },
      ],
    });
    const wire = sealOp(worst);
    expect(wire.length).toBeLessThanOrEqual(ENV_MAX);
    const w = parseWire(wire);
    expect(openInner(w, coupleKey).payload).toEqual(worst.payload);
    expect(() => sealOp({ ...worst, payload: ramp(MAX_PAYLOAD + 1) })).toThrow();
  });

  it('rejects bad argument sizes', () => {
    expect(() => sealOp(params({ nonce: ramp(23) }))).toThrow();
    expect(() => sealOp(params({ coupleKey: ramp(31) }))).toThrow();
    expect(() => sealOp(params({ signSk: ramp(31) }))).toThrow();
    expect(() => sealOp(params({ coupleId: ramp(15) }))).toThrow();
    expect(() => sealOp(params({ opType: 0x10000 }))).toThrow();
    expect(() => sealOp(params({ flags: 256 }))).toThrow();
    expect(() => sealOp(params({ counter: -1n }))).toThrow();
  });
});

describe('parseWire', () => {
  const wire = sealOp(params());

  it('rejects truncation at every length', () => {
    for (let n = 0; n < wire.length; n++) {
      expect(() => parseWire(wire.slice(0, n)), `length ${n}`).toThrow(DecodeError);
    }
  });

  it('rejects trailing bytes', () => {
    expect(() => parseWire(concat(wire, u8(0)))).toThrow(DecodeError);
  });

  it('rejects a LEN32 that disagrees with the buffer', () => {
    for (const delta of [-256, -1, 1, 256]) {
      const bad = wire.slice();
      const len = parseWire(wire).ct.length + delta;
      bad.set(u32(len), NONCE_END);
      expect(() => parseWire(bad)).toThrow(DecodeError);
    }
  });

  it('rejects a ct shorter than 16 bytes', () => {
    const hdr = wire.slice(0, HDR_END);
    const short = concat(hdr, nonce, len32(ramp(15)), new Uint8Array(64));
    expect(() => parseWire(short)).toThrow(DecodeError);
  });

  it('rejects an envelope over ENV_MAX', () => {
    const hdr = wire.slice(0, HDR_END);
    const big = concat(hdr, nonce, len32(new Uint8Array(ENV_MAX)), new Uint8Array(64));
    expect(big.length).toBeGreaterThan(ENV_MAX);
    expect(() => parseWire(big)).toThrow(DecodeError);
  });

  it('accepts an envelope of exactly ENV_MAX and rejects one byte more', () => {
    const hdr = wire.slice(0, HDR_END);
    const ctLen = ENV_MAX - HDR_END - 24 - 4 - 64;
    const edge = concat(hdr, nonce, len32(new Uint8Array(ctLen)), new Uint8Array(64));
    expect(edge.length).toBe(ENV_MAX);
    expect(parseWire(edge).ct.length).toBe(ctLen);
    const over = concat(hdr, nonce, len32(new Uint8Array(ctLen + 1)), new Uint8Array(64));
    expect(() => parseWire(over)).toThrow(DecodeError);
  });

  it('exposes the header bytes as signed', () => {
    const w = parseWire(wire);
    expect(w.hdrBytes).toEqual(wire.slice(0, HDR_END));
    expect(w.ct).toEqual(wire.slice(CT_START, wire.length - 64));
    expect(w.sig).toEqual(wire.slice(wire.length - 64));
  });
});

describe('verifyWireSig', () => {
  it('rejects a signature by another key', () => {
    const w = parseWire(sealOp(params()));
    expect(verifyWireSig(w, ed25519.getPublicKey(seed(9)))).toBe(false);
  });

  it('returns false for a malformed public key rather than throwing', () => {
    const w = parseWire(sealOp(params()));
    expect(verifyWireSig(w, new Uint8Array(31))).toBe(false);
    expect(verifyWireSig(w, new Uint8Array(32).fill(0xff))).toBe(false);
  });

  it('rejects a non-canonical S (S + L)', () => {
    const wire = sealOp(params());
    const w = parseWire(wire);
    const L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(w.sig[32 + i] as number);
    const sPlus = s + L;
    const sig = w.sig.slice();
    let v = sPlus;
    for (let i = 0; i < 32; i++) {
      sig[32 + i] = Number(v & 0xffn);
      v >>= 8n;
    }
    // S + L still fits in 256 bits for almost every S; a lax verifier accepts it.
    expect(sPlus < 1n << 256n).toBe(true);
    expect(verifyWireSig({ ...w, sig }, signPk)).toBe(false);
  });
});

describe('sealOpWith', () => {
  it('sealOpWith with a signer equals sealOp bytes', () => {
    const p = params();
    const { signSk: sk, ...rest } = p;
    const viaSigner = sealOpWith(rest, (m) => ed25519.sign(m, sk));
    expect(viaSigner).toEqual(sealOp(p));
    expect(verifyWireSig(parseWire(viaSigner), signPk)).toBe(true);
  });

  it('sealOpWith hands the signer exactly the signed input and checks the signature size', () => {
    const { signSk: sk, ...rest } = params();
    let seen: Uint8Array | undefined;
    const wire = sealOpWith(rest, (m) => {
      seen = m.slice();
      return ed25519.sign(m, sk);
    });
    const w = parseWire(wire);
    expect(seen).toEqual(sigOpInput(w.hdrBytes, w.nonce, w.ct));
    expect(() => sealOpWith(rest, () => new Uint8Array(63))).toThrow();
    expect(() => sealOpWith(rest, () => new Uint8Array(65))).toThrow();
  });

  it('sealOpWith validates its inputs like sealOp', () => {
    const rest: Omit<SealParams, 'signSk'> = params();
    const sign = (m: Uint8Array) => ed25519.sign(m, signSk);
    expect(() => sealOpWith({ ...rest, nonce: ramp(23) }, sign)).toThrow();
    expect(() => sealOpWith({ ...rest, coupleKey: ramp(31) }, sign)).toThrow();
  });
});
