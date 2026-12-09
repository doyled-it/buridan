import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import { ENV_MAX } from '../src/limits';
import {
  b64u,
  coupleIdOf,
  deviceIdOf,
  fromB64u,
  originOf,
  parseDr,
  parseEnvelope,
  parseHdr,
  parseU64,
  sha256,
  sigCreateInput,
  sigHttpInput,
  sigLeaveInput,
  sigOpInput,
  sigWsInput,
  verifierOf,
  verifyStrict,
  z,
} from '../src/wire';
import {
  cat,
  coupleIdFor,
  fromHex,
  makeDevice,
  nonceOf,
  origin,
  sha,
  toHex,
  u16,
  u32,
  u64,
  u8,
  zs,
} from './fixtures';

const enc = new TextEncoder();

function hdrBytes(counter: bigint, deviceId: Uint8Array, coupleId: Uint8Array): Uint8Array {
  // v=1, kind=1, couple_id, key_class=0, epoch=1, device_id, counter
  return cat(u8(1), u8(1), coupleId, u8(0), u32(1), deviceId, u64(counter));
}

describe('base64url', () => {
  it('round trips and is unpadded', () => {
    const bytes = Uint8Array.of(0xfb, 0xff, 0xfe, 0x01);
    expect(b64u(bytes)).toBe('-__-AQ');
    expect(fromB64u('-__-AQ')).toEqual(bytes);
  });

  it('is strict: padding, other alphabets, odd lengths and spare bits are refused', () => {
    expect(fromB64u('-__-AQ==')).toBeNull();
    expect(fromB64u('+//+AQ')).toBeNull();
    expect(fromB64u('AAAAA')).toBeNull();
    expect(fromB64u('AQ ')).toBeNull();
    // 'AR' decodes to 0x01 with non-zero spare bits; only 'AQ' is canonical.
    expect(fromB64u('AR')).toBeNull();
    expect(fromB64u('AQ')).toEqual(Uint8Array.of(1));
    expect(fromB64u('')).toEqual(new Uint8Array(0));
  });
});

describe('identifiers', () => {
  it('z() is the ASCII label with a trailing zero byte', () => {
    expect(toHex(z('x'))).toBe(toHex(cat(enc.encode('buridan/v1/x'), u8(0))));
  });

  it('couple_id and device_id match an independent derivation', async () => {
    const nonce = nonceOf(3);
    expect(coupleIdOf(nonce)).toEqual(await coupleIdFor(nonce));
    const dev = await makeDevice(9);
    expect(deviceIdOf(dev.signPk)).toEqual(dev.deviceId);
  });

  it('sha256 hashes the concatenation of its parts', async () => {
    expect(sha256(Uint8Array.of(1), Uint8Array.of(2, 3))).toEqual(
      await sha(Uint8Array.of(1, 2, 3)),
    );
  });

  it('verifierOf matches SHA-256(Z("pair-verifier") || jt)', async () => {
    const jt = nonceOf(5);
    expect(verifierOf(jt)).toEqual(await sha(zs('pair-verifier'), jt));
  });

  it('originOf lowercases the host and keeps a port', () => {
    expect(originOf('Relay.Test:8443')).toEqual(origin('relay.test:8443'));
    expect(toHex(originOf('a.b'))).toBe('0003612e62');
  });

  it('parseU64 accepts canonical decimal strings only', () => {
    expect(parseU64('0')).toBe(0n);
    expect(parseU64('18446744073709551615')).toBe(18446744073709551615n);
    expect(parseU64('18446744073709551616')).toBeNull();
    expect(parseU64('01')).toBeNull();
    expect(parseU64('-1')).toBeNull();
    expect(parseU64('1.5')).toBeNull();
    expect(parseU64('')).toBeNull();
  });
});

describe('parseHdr and parseEnvelope', () => {
  it('parses a header', async () => {
    const dev = await makeDevice(1);
    const coupleId = await coupleIdFor(nonceOf(1));
    const hdr = parseHdr(hdrBytes(7n, dev.deviceId, coupleId));
    expect(hdr).toEqual({
      v: 1,
      kind: 1,
      coupleId,
      keyClass: 0,
      epoch: 1,
      deviceId: dev.deviceId,
      counter: 7n,
    });
    expect(parseHdr(new Uint8Array(46))).toBeNull();
    expect(parseHdr(new Uint8Array(48))).toBeNull();
  });

  async function envelope(ctLen: number, lenField = ctLen) {
    const dev = await makeDevice(1);
    const coupleId = await coupleIdFor(nonceOf(1));
    const hdr = hdrBytes(1n, dev.deviceId, coupleId);
    const nonce = new Uint8Array(24).fill(2);
    const ct = new Uint8Array(ctLen).fill(3);
    const sig = new Uint8Array(64).fill(4);
    return { hdr, nonce, ct, sig, bytes: cat(hdr, nonce, u32(lenField), ct, sig) };
  }

  it('parses a well-formed envelope', async () => {
    const e = await envelope(256);
    const parsed = parseEnvelope(e.bytes);
    expect(parsed).not.toBeNull();
    expect(parsed?.hdrBytes).toEqual(e.hdr);
    expect(parsed?.hdr.counter).toBe(1n);
    expect(parsed?.nonce).toEqual(e.nonce);
    expect(parsed?.ct).toEqual(e.ct);
    expect(parsed?.sig).toEqual(e.sig);
  });

  it('parseEnvelope rejects LEN32 that overruns', async () => {
    const real = await envelope(256);
    // Claims 257 bytes of ciphertext but only 256 + 64 follow: the signature would be short.
    expect(parseEnvelope((await envelope(256, 257)).bytes)).toBeNull();
    expect(parseEnvelope((await envelope(256, 0xffffffff)).bytes)).toBeNull();
    // Claims fewer bytes than present: trailing bytes after the signature.
    expect(parseEnvelope((await envelope(256, 255)).bytes)).toBeNull();
    // Trailing byte after a correct envelope.
    expect(parseEnvelope(cat(real.bytes, u8(0)))).toBeNull();
    // Truncated in every part.
    expect(parseEnvelope(real.bytes.subarray(0, real.bytes.length - 1))).toBeNull();
    expect(parseEnvelope(real.bytes.subarray(0, 60))).toBeNull();
    expect(parseEnvelope(new Uint8Array(0))).toBeNull();
  });

  it('parseEnvelope refuses anything over ENV_MAX', async () => {
    const dev = await makeDevice(1);
    const coupleId = await coupleIdFor(nonceOf(1));
    const fixed = 47 + 24 + 4 + 64;
    const ok = cat(
      hdrBytes(1n, dev.deviceId, coupleId),
      new Uint8Array(24),
      u32(ENV_MAX - fixed),
      new Uint8Array(ENV_MAX - fixed),
      new Uint8Array(64),
    );
    expect(ok.length).toBe(ENV_MAX);
    expect(parseEnvelope(ok)).not.toBeNull();
    const big = cat(
      hdrBytes(1n, dev.deviceId, coupleId),
      new Uint8Array(24),
      u32(ENV_MAX - fixed + 1),
      new Uint8Array(ENV_MAX - fixed + 1),
      new Uint8Array(64),
    );
    expect(parseEnvelope(big)).toBeNull();
  });
});

describe('parseDr', () => {
  it('splits a 1265 byte DR and refuses other lengths', async () => {
    const dev = await makeDevice(2, 1);
    const dr = parseDr(dev.dr);
    expect(dr?.slot).toBe(1);
    expect(dr?.deviceId).toEqual(dev.deviceId);
    expect(dr?.signPk).toEqual(dev.signPk);
    expect(dr?.kemPk).toEqual(dev.kemPk);
    expect(parseDr(dev.dr.subarray(0, 1264))).toBeNull();
    expect(parseDr(cat(dev.dr, u8(0)))).toBeNull();
  });
});

describe('verifyStrict', () => {
  // The group order L of Ed25519, little endian.
  const L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;

  function addL(sig: Uint8Array): Uint8Array {
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(sig[32 + i]!);
    s += L;
    const out = sig.slice();
    for (let i = 0; i < 32; i++) {
      out[32 + i] = Number(s & 0xffn);
      s >>= 8n;
    }
    return out;
  }

  it('accepts a valid signature and refuses a changed message', async () => {
    const dev = await makeDevice(4);
    const msg = enc.encode('hello');
    const sig = ed25519.sign(msg, dev.seed);
    expect(verifyStrict(sig, msg, dev.signPk)).toBe(true);
    expect(verifyStrict(sig, enc.encode('hellp'), dev.signPk)).toBe(false);
  });

  it('verifyStrict rejects S >= L', async () => {
    const dev = await makeDevice(4);
    const msg = enc.encode('hello');
    const sig = ed25519.sign(msg, dev.seed);
    const malleable = addL(sig);
    expect(malleable).not.toEqual(sig);
    expect(verifyStrict(malleable, msg, dev.signPk)).toBe(false);
  });

  it('returns false instead of throwing on bad lengths', async () => {
    const dev = await makeDevice(4);
    const msg = enc.encode('hello');
    const sig = ed25519.sign(msg, dev.seed);
    expect(verifyStrict(sig.subarray(0, 63), msg, dev.signPk)).toBe(false);
    expect(verifyStrict(sig, msg, dev.signPk.subarray(0, 31))).toBe(false);
  });
});

describe('signed layouts', () => {
  it('sigHttpInput matches independently built bytes', async () => {
    const body = enc.encode('{"a":1}');
    const ts = 1_800_000_000_123n;
    // Hand assembled from the spec row, with literal length prefixes:
    // Z("sig/http") || origin || LEN16(method) || LEN16(path) || ts || SHA-256(body)
    const expected = cat(
      enc.encode('buridan/v1/sig/http'),
      fromHex('00'),
      fromHex('000f'),
      enc.encode('relay.test:8443'),
      fromHex('0003'),
      enc.encode('PUT'),
      fromHex('0021'),
      enc.encode('/v1/spaces/AAAAAAAAAAAAAAAAAAAAAA'),
      fromHex('0000 01a3 185c 507b'),
      await sha(body),
    );
    const got = sigHttpInput(
      originOf('relay.test:8443'),
      'PUT',
      '/v1/spaces/AAAAAAAAAAAAAAAAAAAAAA',
      ts,
      body,
    );
    expect(toHex(got)).toBe(toHex(expected));
  });

  it('sigHttpInput agrees with the fixture builder for a port host', async () => {
    const body = new Uint8Array(0);
    const ts = BigInt(1_800_000_000_000);
    const path = '/v1/spaces/x/devices/me/push';
    const expected = cat(
      zs('sig/http'),
      origin('relay.test:8443'),
      u16(6),
      enc.encode('DELETE'),
      u16(path.length),
      enc.encode(path),
      u64(ts),
      await sha(body),
    );
    expect(toHex(sigHttpInput(originOf('Relay.Test:8443'), 'DELETE', path, ts, body))).toBe(
      toHex(expected),
    );
  });

  it('builds SIG_OP, SIG_CREATE, SIG_WS and SIG_LEAVE per the spec rows', async () => {
    const dev = await makeDevice(6);
    const coupleId = await coupleIdFor(nonceOf(2));
    const nonce = nonceOf(2);
    const hdr = hdrBytes(2n, dev.deviceId, coupleId);
    const n24 = new Uint8Array(24).fill(8);
    const ct = new Uint8Array(256).fill(9);
    expect(toHex(sigOpInput(hdr, n24, ct))).toBe(toHex(cat(zs('sig/op'), hdr, n24, u32(256), ct)));
    expect(toHex(sigCreateInput(coupleId, nonce, dev.dr, 5n, origin('relay.test')))).toBe(
      toHex(cat(zs('sig/create'), coupleId, nonce, dev.dr, u64(5n), origin('relay.test'))),
    );
    const n32 = new Uint8Array(32).fill(7);
    expect(toHex(sigWsInput(coupleId, origin('relay.test'), n32, dev.deviceId, 1, 1, 12n))).toBe(
      toHex(
        cat(
          zs('sig/ws'),
          coupleId,
          origin('relay.test'),
          n32,
          dev.deviceId,
          u8(1),
          u32(1),
          u64(12n),
        ),
      ),
    );
    expect(toHex(sigLeaveInput(coupleId, 99n))).toBe(
      toHex(cat(zs('sig/leave'), coupleId, u64(99n))),
    );
  });
});
