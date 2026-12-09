import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it } from 'vitest';
import {
  DecodeError,
  concat,
  equalBytes,
  len16,
  len32,
  u16,
  u32,
  u64,
  u8,
  z,
} from '../../src/sync/bytes';
import { hybridSeal } from '../../src/sync/hybrid';
import { coupleIdOf, deviceIdOf, fpOf, kdf, sha256 } from '../../src/sync/kdf';
import { DR_LEN, encodeDR, encodeRoster, verifierOf } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import {
  JoinError,
  QR_LEN,
  WelcomeError,
  aadName,
  aadWelcome,
  confirmKey,
  confirmMac,
  decodeQr,
  derivePairing,
  encodeQr,
  joinHash,
  joinMac,
  namePt,
  openName,
  openWelcome,
  sealName,
  sealWelcome,
  sealWelcomeUnsigned,
  sigJoinInput,
  sigWelcomeInput,
  verifyConfirm,
  verifyJoin,
  welcomePt,
} from '../../src/sync/pairing';
import type { JoinFields } from '../../src/sync/pairing';
import { OpenError } from '../../src/sync/seal';

const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);
const flip = (b: Uint8Array, at = 0): Uint8Array => {
  const c = b.slice();
  c[at] = (c[at] as number) ^ 1;
  return c;
};

type Device = {
  signSk: Uint8Array;
  signPk: Uint8Array;
  kemSk: Uint8Array;
  kemPk: Uint8Array;
  id: Uint8Array;
  dr: (slot: 0 | 1) => Uint8Array;
};
function device(n: number): Device {
  const signSk = ramp(32, n);
  const signPk = ed25519.getPublicKey(signSk);
  const kem = ml_kem768_x25519.keygen(ramp(32, 100 + n));
  const id = deviceIdOf(signPk);
  const rec = (slot: 0 | 1): DeviceRecord => ({ slot, deviceId: id, signPk, kemPk: kem.publicKey });
  return {
    signSk,
    signPk,
    kemSk: kem.secretKey,
    kemPk: kem.publicKey,
    id,
    dr: (slot) => encodeDR(rec(slot)),
  };
}

const A = device(1);
const B = device(2);
const C = device(3);
const drA = A.dr(0);
const drB = B.dr(1);
const drC = C.dr(1);
const fpA = fpOf(drA);

const s = ramp(32, 11);
const coupleNonce = ramp(32, 60);
const coupleId = coupleIdOf(coupleNonce);
const ck = ramp(32, 120);
const P = derivePairing(s, coupleId);
const nameNonce = ramp(24, 150);
const NOW = 1_800_000_000_000n;
const EXPIRES = NOW + 60_000n;

function nameCtFor(dev: Device, displayName = 'Sam', deviceModel = 'Pixel 9'): Uint8Array {
  return sealName({ kn: P.kn, nameNonce, coupleId, deviceId: dev.id, displayName, deviceModel });
}

function joinFor(dev: Device, dr: Uint8Array): Required<JoinFields> {
  const base: JoinFields = {
    coupleId,
    pairId: P.pairId,
    drJoiner: dr,
    nameNonce,
    nameCt: nameCtFor(dev),
  };
  return {
    ...base,
    mac: joinMac(P.mk, base),
    sigJoin: ed25519.sign(sigJoinInput(base), dev.signSk),
  };
}

const goodJoin = joinFor(B, drB);

function verify(fields: JoinFields, over: { nowMs?: bigint; qrExpiresAtMs?: bigint } = {}): void {
  verifyJoin({ fields, mk: P.mk, s, coupleId, nowMs: NOW, qrExpiresAtMs: EXPIRES, ...over });
}

function joinCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof JoinError) return e.code;
    throw e;
  }
  return 'no error';
}

function welcomeCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof WelcomeError) return e.code;
    throw e;
  }
  return 'no error';
}

describe('derivePairing', () => {
  it('derives each value with its own label and ctx = couple_id', () => {
    const none = new Uint8Array(0);
    expect(equalBytes(P.jt, kdf(s, none, 'pair-join', coupleId, 32))).toBe(true);
    expect(equalBytes(P.sk, kdf(s, none, 'pair-seal', coupleId, 32))).toBe(true);
    expect(equalBytes(P.kn, kdf(s, none, 'pair-name', coupleId, 32))).toBe(true);
    expect(equalBytes(P.mk, kdf(s, none, 'pair-mac', coupleId, 32))).toBe(true);
    expect(equalBytes(P.pairId, kdf(s, none, 'pair-id', coupleId, 16))).toBe(true);
    expect(P.pairId.length).toBe(16);
    expect(new Set([P.jt, P.sk, P.kn, P.mk].map(bytesToHex)).size).toBe(4);
  });

  it('depends on s and on couple_id', () => {
    expect(equalBytes(derivePairing(flip(s), coupleId).mk, P.mk)).toBe(false);
    expect(equalBytes(derivePairing(s, flip(coupleId)).pairId, P.pairId)).toBe(false);
  });

  it('feeds VERIFIER = SHA-256(Z(pair-verifier) || jt)', () => {
    expect(equalBytes(verifierOf(P.jt), nobleSha256(concat(z('pair-verifier'), P.jt)))).toBe(true);
  });
});

describe('joiner name', () => {
  it('lays NAME_PT out as LEN16(name) || LEN16(model)', () => {
    expect(
      equalBytes(
        namePt('Sam', 'Pixel 9'),
        concat(len16(utf8ToBytes('Sam')), len16(utf8ToBytes('Pixel 9'))),
      ),
    ).toBe(true);
  });

  it('lays AAD_NAME out as Z(join-name-aad) || couple_id || device_id', () => {
    expect(equalBytes(aadName(coupleId, B.id), concat(z('join-name-aad'), coupleId, B.id))).toBe(
      true,
    );
  });

  it('seals and opens, including multi-byte names', () => {
    const ct = nameCtFor(B, 'Zoë 日本', 'iPhone 15');
    const out = openName({ kn: P.kn, nameNonce, nameCt: ct, coupleId, deviceId: B.id });
    expect(out).toEqual({ displayName: 'Zoë 日本', deviceModel: 'iPhone 15' });
  });

  it('accepts exactly 64 bytes and rejects 65', () => {
    expect(() => namePt('a'.repeat(64), 'b'.repeat(64))).not.toThrow();
    expect(() => namePt('a'.repeat(65), 'm')).toThrow(/64 bytes/);
    expect(() => namePt('n', 'b'.repeat(65))).toThrow(/64 bytes/);
  });

  it('name over 64 bytes is rejected (bytes, not characters)', () => {
    // 22 three-byte characters are 66 bytes but only 22 characters.
    expect(() => namePt('€'.repeat(22), 'm')).toThrow(/64 bytes/);
    expect(() => namePt('€'.repeat(21), 'm')).not.toThrow();
    expect(() =>
      sealName({
        kn: P.kn,
        nameNonce,
        coupleId,
        deviceId: B.id,
        displayName: 'x'.repeat(65),
        deviceModel: 'm',
      }),
    ).toThrow(/64 bytes/);
  });

  it('rejects control characters and lone surrogates', () => {
    for (const bad of ['a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\tb', 'a\ud800b']) {
      expect(() => namePt(bad, 'm')).toThrow(/character/);
      expect(() => namePt('n', bad)).toThrow(/character/);
    }
  });

  it('fails to open under the wrong key, nonce, couple_id or device_id', () => {
    const ct = nameCtFor(B);
    const ok = { kn: P.kn, nameNonce, nameCt: ct, coupleId, deviceId: B.id };
    expect(() => openName(ok)).not.toThrow();
    for (const bad of [
      { ...ok, kn: flip(P.kn) },
      { ...ok, nameNonce: flip(nameNonce) },
      { ...ok, coupleId: flip(coupleId) },
      { ...ok, deviceId: flip(B.id) },
      { ...ok, nameCt: flip(ct, 3) },
    ]) {
      expect(() => openName(bad)).toThrow(OpenError);
    }
  });

  it('rejects a decrypted name that is not canonical NAME_PT', () => {
    const raw = (pt: Uint8Array) =>
      openName({
        kn: P.kn,
        nameNonce,
        coupleId,
        deviceId: B.id,
        nameCt: sealRaw(P.kn, nameNonce, aadName(coupleId, B.id), pt),
      });
    expect(() => raw(concat(namePt('a', 'b'), u8(0)))).toThrow(OpenError);
    expect(() => raw(concat(len16(utf8ToBytes('a')), len16(new Uint8Array(65))))).toThrow(
      OpenError,
    );
    expect(() => raw(concat(len16(Uint8Array.of(0xff)), len16(utf8ToBytes('b'))))).toThrow(
      OpenError,
    );
    expect(() => raw(concat(len16(utf8ToBytes('a\n')), len16(utf8ToBytes('b'))))).toThrow(
      OpenError,
    );
    expect(() => raw(namePt('a', 'b').slice(0, 5))).toThrow(OpenError);
  });
});

// Independent AEAD helper so tests can seal arbitrary plaintexts.
function sealRaw(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, pt: Uint8Array): Uint8Array {
  return xchacha20poly1305(key, nonce, aad).encrypt(pt);
}

describe('join layouts', () => {
  const f: JoinFields = {
    coupleId,
    pairId: P.pairId,
    drJoiner: drB,
    nameNonce,
    nameCt: goodJoin.nameCt,
  };
  const body = concat(coupleId, P.pairId, drB, nameNonce, len32(goodJoin.nameCt));

  it('JOIN_MAC = HMAC(mk, Z(join-mac) || couple_id || pair_id || DR || name_nonce || LEN32(name_ct))', () => {
    expect(equalBytes(joinMac(P.mk, f), hmac(nobleSha256, P.mk, concat(z('join-mac'), body)))).toBe(
      true,
    );
  });

  it('SIG_JOIN input = Z(sig/join) || the same fields', () => {
    expect(equalBytes(sigJoinInput(f), concat(z('sig/join'), body))).toBe(true);
  });

  it('JOIN_HASH adds mac and sig_join and needs both', () => {
    const want = nobleSha256(concat(z('join-hash'), body, goodJoin.mac, goodJoin.sigJoin));
    expect(equalBytes(joinHash(goodJoin), want)).toBe(true);
    expect(() => joinHash(f)).toThrow(/mac/);
    expect(() => joinHash({ ...f, mac: goodJoin.mac })).toThrow(/sigJoin/);
  });

  it('rejects fields of the wrong size', () => {
    expect(() => joinMac(P.mk, { ...f, coupleId: coupleId.slice(1) })).toThrow(/coupleId/);
    expect(() => joinMac(P.mk, { ...f, pairId: new Uint8Array(15) })).toThrow(/pairId/);
    expect(() => joinMac(P.mk, { ...f, drJoiner: drB.slice(1) })).toThrow(/drJoiner/);
    expect(() => joinMac(P.mk, { ...f, nameNonce: nameNonce.slice(1) })).toThrow(/nameNonce/);
    expect(() => joinMac(P.mk.slice(1), f)).toThrow(/mk/);
  });
});

describe('verifyJoin', () => {
  it('accepts a good join', () => {
    expect(() => verify(goodJoin)).not.toThrow();
  });

  it('mac mismatch fails', () => {
    expect(joinCode(() => verify({ ...goodJoin, mac: flip(goodJoin.mac) }))).toBe('mac');
    expect(joinCode(() => verify({ ...goodJoin, mac: goodJoin.mac.slice(1) }))).toBe('mac');
    expect(joinCode(() => verify({ ...goodJoin, mac: undefined }))).toBe('mac');
    // Any field the MAC covers, changed after the fact, fails the MAC first.
    expect(joinCode(() => verify({ ...goodJoin, nameCt: flip(goodJoin.nameCt) }))).toBe('mac');
    expect(joinCode(() => verify({ ...goodJoin, nameNonce: flip(nameNonce) }))).toBe('mac');
    expect(joinCode(() => verify({ ...goodJoin, drJoiner: flip(drB, 40) }))).toBe('mac');
    // A MAC made under the wrong key.
    const bad = { ...goodJoin, mac: joinMac(flip(P.mk), goodJoin) };
    expect(joinCode(() => verify(bad))).toBe('mac');
  });

  it('bad sig_join fails verifyJoin', () => {
    expect(joinCode(() => verify({ ...goodJoin, sigJoin: flip(goodJoin.sigJoin, 10) }))).toBe(
      'sig_join',
    );
    expect(joinCode(() => verify({ ...goodJoin, sigJoin: goodJoin.sigJoin.slice(1) }))).toBe(
      'sig_join',
    );
    expect(joinCode(() => verify({ ...goodJoin, sigJoin: undefined }))).toBe('sig_join');
    // A valid signature, but by a different key than the DR's own sign_pk.
    const other = ed25519.sign(sigJoinInput(goodJoin), C.signSk);
    expect(joinCode(() => verify({ ...goodJoin, sigJoin: other }))).toBe('sig_join');
    // A valid signature over other bytes (the MAC does not cover sig_join).
    const over = ed25519.sign(sigJoinInput({ ...goodJoin, nameNonce: flip(nameNonce) }), B.signSk);
    expect(joinCode(() => verify({ ...goodJoin, sigJoin: over }))).toBe('sig_join');
  });

  it('a device record whose device_id is not derived from sign_pk fails', () => {
    const wrongId = encodeDR({ slot: 1, deviceId: flip(B.id), signPk: B.signPk, kemPk: B.kemPk });
    const base: JoinFields = { ...goodJoin, drJoiner: wrongId };
    const j = {
      ...base,
      mac: joinMac(P.mk, base),
      sigJoin: ed25519.sign(sigJoinInput(base), B.signSk),
    };
    expect(joinCode(() => verify(j))).toBe('device_record');
  });

  it('a device record with slot 0 fails (the joiner is slot 1)', () => {
    const j = joinFor(B, B.dr(0));
    expect(joinCode(() => verify(j))).toBe('device_record');
  });

  it('a device record with a bad slot byte or wrong length fails', () => {
    const badSlot = concat(u8(2), drB.slice(1));
    const base: JoinFields = { ...goodJoin, drJoiner: badSlot };
    const j = {
      ...base,
      mac: joinMac(P.mk, base),
      sigJoin: ed25519.sign(sigJoinInput(base), B.signSk),
    };
    expect(joinCode(() => verify(j))).toBe('device_record');
    expect(joinCode(() => verify({ ...goodJoin, drJoiner: drB.slice(1) }))).toBe('device_record');
    expect(joinCode(() => verify({ ...goodJoin, drJoiner: concat(drB, u8(0)) }))).toBe(
      'device_record',
    );
    expect(DR_LEN).toBe(1265);
  });

  it('a join for another couple_id fails (MAC and signature valid for it)', () => {
    const other = flip(coupleId);
    const base: JoinFields = { ...goodJoin, coupleId: other };
    const j = {
      ...base,
      mac: joinMac(P.mk, base),
      sigJoin: ed25519.sign(sigJoinInput(base), B.signSk),
    };
    expect(joinCode(() => verify(j))).toBe('couple_id');
    expect(joinCode(() => verify({ ...goodJoin, coupleId: coupleId.slice(1) }))).toBe('couple_id');
  });

  it('wrong pair_id fails', () => {
    const base: JoinFields = { ...goodJoin, pairId: flip(P.pairId) };
    const j = {
      ...base,
      mac: joinMac(P.mk, base),
      sigJoin: ed25519.sign(sigJoinInput(base), B.signSk),
    };
    expect(joinCode(() => verify(j))).toBe('pair_id');
    expect(joinCode(() => verify({ ...goodJoin, pairId: P.pairId.slice(1) }))).toBe('pair_id');
  });

  it('malformed name fields fail', () => {
    expect(joinCode(() => verify({ ...goodJoin, nameNonce: nameNonce.slice(1) }))).toBe(
      'malformed',
    );
  });

  it('an expired invite fails, with the expiry instant itself already expired', () => {
    expect(joinCode(() => verify(goodJoin, { nowMs: EXPIRES - 1n }))).toBe('no error');
    expect(joinCode(() => verify(goodJoin, { nowMs: EXPIRES }))).toBe('expired');
    expect(joinCode(() => verify(goodJoin, { nowMs: EXPIRES + 1n }))).toBe('expired');
  });

  it('reports the first failing check in the spec order', () => {
    const j = { ...goodJoin, mac: flip(goodJoin.mac), sigJoin: flip(goodJoin.sigJoin) };
    expect(joinCode(() => verify(j, { nowMs: EXPIRES + 1n }))).toBe('mac');
    const k = { ...goodJoin, sigJoin: flip(goodJoin.sigJoin) };
    expect(joinCode(() => verify(k, { nowMs: EXPIRES + 1n }))).toBe('sig_join');
  });
});

// ---- welcome ----

type WelcomeOver = {
  roster?: Uint8Array;
  epoch?: number;
  couplenonce?: Uint8Array;
  inviterName?: string;
  aadInviterId?: Uint8Array;
  aadPairId?: Uint8Array;
  aadJoinerFp?: Uint8Array;
  sigJoinerFp?: Uint8Array;
  sigPairId?: Uint8Array;
  sigJoinHash?: Uint8Array;
  sigInviterFp?: Uint8Array;
  sigKey?: Uint8Array;
  ptOverride?: Uint8Array;
};

const JH = joinHash(goodJoin);
const rosterA = encodeRoster([
  {
    dr: { slot: 0, deviceId: A.id, signPk: A.signPk, kemPk: A.kemPk },
    status: 0,
    finalCounter: 0n,
    authority: 0,
  },
]);
const msgRand = ramp(64, 5);
const sealNonce = ramp(24, 77);

/** Builds a welcome by hand from the lower-level pieces, with chosen faults. */
function handWelcome(o: WelcomeOver = {}): { welcome: Uint8Array; welcomeSig: Uint8Array } {
  const pt =
    o.ptOverride ??
    welcomePt({
      epoch: o.epoch ?? 1,
      ck,
      coupleNonce: o.couplenonce ?? coupleNonce,
      inviterName: o.inviterName ?? 'Alex',
      roster: o.roster ?? rosterA,
    });
  const aad = aadWelcome({
    coupleId,
    pairId: o.aadPairId ?? P.pairId,
    inviterId: o.aadInviterId ?? A.id,
    joinerId: B.id,
    joinerFp: o.aadJoinerFp ?? fpOf(drB),
  });
  const welcome = hybridSeal({ kemPk: B.kemPk, extra: P.sk, aad, pt, msgRand, nonce: sealNonce });
  const welcomeSig = ed25519.sign(
    sigWelcomeInput({
      coupleId,
      pairId: o.sigPairId ?? P.pairId,
      inviterFp: o.sigInviterFp ?? fpA,
      joinerFp: o.sigJoinerFp ?? fpOf(drB),
      joinHash: o.sigJoinHash ?? JH,
      welcomeBlob: welcome,
    }),
    o.sigKey ?? A.signSk,
  );
  return { welcome, welcomeSig };
}

type OpenOver = Partial<Parameters<typeof openWelcome>[0]>;
function open(w: { welcome: Uint8Array; welcomeSig: Uint8Array }, over: OpenOver = {}) {
  return openWelcome({
    kemSk: B.kemSk,
    sk: P.sk,
    welcome: w.welcome,
    welcomeSig: w.welcomeSig,
    coupleId,
    pairId: P.pairId,
    inviterId: A.id,
    inviterFp: fpA,
    drJoiner: drB,
    joinHash: JH,
    ...over,
  });
}

const sealed = (): { welcome: Uint8Array; welcomeSig: Uint8Array } =>
  sealWelcome({
    drJoiner: drB,
    inviterDr: drA,
    inviterSignSk: A.signSk,
    sk: P.sk,
    coupleId,
    pairId: P.pairId,
    joinHash: JH,
    epoch: 1,
    ck,
    coupleNonce,
    inviterName: 'Alex',
    msgRand,
    nonce: sealNonce,
  });

describe('welcome layouts', () => {
  it('WELCOME_PT = epoch || CK || couple_nonce || LEN16(name) || LEN32(ROSTER), 1352 plus the name', () => {
    const pt = welcomePt({ epoch: 1, ck, coupleNonce, inviterName: 'Alex', roster: rosterA });
    expect(pt.length).toBe(1352 + 4);
    expect(
      equalBytes(pt, concat(u32(1), ck, coupleNonce, len16(utf8ToBytes('Alex')), len32(rosterA))),
    ).toBe(true);
  });

  it('rejects an inviter name over 64 bytes or with control characters', () => {
    const mk = (inviterName: string) =>
      welcomePt({ epoch: 1, ck, coupleNonce, inviterName, roster: rosterA });
    expect(() => mk('a'.repeat(65))).toThrow(/64 bytes/);
    expect(() => mk('a\nb')).toThrow(/character/);
  });

  it('AAD_WELCOME and SIG_WELCOME follow the table', () => {
    const fpB = fpOf(drB);
    expect(
      equalBytes(
        aadWelcome({ coupleId, pairId: P.pairId, inviterId: A.id, joinerId: B.id, joinerFp: fpB }),
        concat(z('welcome-aad'), coupleId, P.pairId, A.id, B.id, fpB),
      ),
    ).toBe(true);
    const blob = ramp(50);
    expect(
      equalBytes(
        sigWelcomeInput({
          coupleId,
          pairId: P.pairId,
          inviterFp: fpA,
          joinerFp: fpB,
          joinHash: JH,
          welcomeBlob: blob,
        }),
        concat(z('sig/welcome'), coupleId, P.pairId, fpA, fpB, JH, nobleSha256(blob)),
      ),
    ).toBe(true);
  });

  it('sealWelcome builds exactly what the hand-built layouts build', () => {
    const a = sealed();
    const b = handWelcome();
    expect(bytesToHex(a.welcome)).toBe(bytesToHex(b.welcome));
    expect(bytesToHex(a.welcomeSig)).toBe(bytesToHex(b.welcomeSig));
    expect(a.welcome.length).toBe(1120 + 24 + 1356 + 16);
  });

  it('sealWelcomeUnsigned plus a signature over sigInput equals sealWelcome', () => {
    const { welcome, sigInput } = sealWelcomeUnsigned({
      drJoiner: drB,
      inviterDr: drA,
      sk: P.sk,
      coupleId,
      pairId: P.pairId,
      joinHash: JH,
      epoch: 1,
      ck,
      coupleNonce,
      inviterName: 'Alex',
      msgRand,
      nonce: sealNonce,
    });
    const whole = sealed();
    expect(bytesToHex(welcome)).toBe(bytesToHex(whole.welcome));
    expect(bytesToHex(ed25519.sign(sigInput, A.signSk))).toBe(bytesToHex(whole.welcomeSig));
    // The unsigned seal still refuses what it can check without the signing key.
    const bad = {
      drJoiner: drB,
      inviterDr: drA,
      sk: P.sk,
      coupleId: flip(coupleId),
      pairId: P.pairId,
      joinHash: JH,
      epoch: 1,
      ck,
      coupleNonce,
      inviterName: 'Alex',
      msgRand,
      nonce: sealNonce,
    };
    expect(() => sealWelcomeUnsigned(bad)).toThrow(/couple/);
    expect(() => sealWelcomeUnsigned({ ...bad, coupleId, inviterDr: A.dr(1) })).toThrow(/slot/);
  });

  it('sealWelcome refuses inconsistent inputs', () => {
    const base = {
      drJoiner: drB,
      inviterDr: drA,
      inviterSignSk: A.signSk,
      sk: P.sk,
      coupleId,
      pairId: P.pairId,
      joinHash: JH,
      epoch: 1,
      ck,
      coupleNonce,
      inviterName: 'Alex',
      msgRand,
      nonce: sealNonce,
    };
    expect(() => sealWelcome({ ...base, inviterSignSk: B.signSk })).toThrow(/sign/);
    expect(() => sealWelcome({ ...base, coupleId: flip(coupleId) })).toThrow(/couple/);
    expect(() => sealWelcome({ ...base, inviterDr: A.dr(1) })).toThrow(/slot/);
    expect(() => sealWelcome({ ...base, drJoiner: B.dr(0) })).toThrow(/slot/);
    expect(() => sealWelcome({ ...base, ck: ck.slice(1) })).toThrow(/ck/);
  });
});

describe('openWelcome', () => {
  it('opens a good welcome and returns the installed values', () => {
    const out = open(sealed());
    expect(out.epoch).toBe(1);
    expect(equalBytes(out.ck, ck)).toBe(true);
    expect(equalBytes(out.coupleNonce, coupleNonce)).toBe(true);
    expect(out.inviterName).toBe('Alex');
    expect(equalBytes(out.inviter.dr.deviceId, A.id)).toBe(true);
    expect(out.inviter.dr.slot).toBe(0);
    expect(out.roster.length).toBe(1);
  });

  it('a welcome sealed to another joiner fails to decrypt', () => {
    const base = sealed();
    // Sealed to C's KEM key and bound to C: B cannot open it.
    const forC = sealWelcome({
      drJoiner: drC,
      inviterDr: drA,
      inviterSignSk: A.signSk,
      sk: P.sk,
      coupleId,
      pairId: P.pairId,
      joinHash: joinHash(joinFor(C, drC)),
      epoch: 1,
      ck,
      coupleNonce,
      inviterName: 'Alex',
      msgRand,
      nonce: sealNonce,
    });
    expect(welcomeCode(() => open(forC))).toBe('decrypt');
    expect(welcomeCode(() => open(base, { kemSk: C.kemSk }))).toBe('decrypt');
    expect(welcomeCode(() => open(base, { sk: flip(P.sk) }))).toBe('decrypt');
  });

  it('a welcome bound to another joiner fails on FP(DR_joiner)', () => {
    // Opens fine for B (right KEM key, right AAD) but A signed it for C's fingerprint.
    const w = handWelcome({ sigJoinerFp: fpOf(drC) });
    expect(welcomeCode(() => open(w))).toBe('welcome_sig');
    // And a welcome whose AAD carries C's fingerprint cannot be opened by B at all.
    expect(welcomeCode(() => open(handWelcome({ aadJoinerFp: fpOf(drC) })))).toBe('decrypt');
    // B holding C's record instead of its own fails the same way.
    expect(welcomeCode(() => open(sealed(), { drJoiner: drC }))).toBe('decrypt');
  });

  it('a welcome bound to another joiner fails on JOIN_HASH', () => {
    const other = joinHash(joinFor(C, drC));
    const w = handWelcome({ sigJoinHash: other });
    expect(welcomeCode(() => open(w))).toBe('welcome_sig');
    // B's own join hash differs from the one A signed.
    expect(welcomeCode(() => open(sealed(), { joinHash: other }))).toBe('welcome_sig');
    expect(welcomeCode(() => open(sealed(), { joinHash: flip(JH) }))).toBe('welcome_sig');
  });

  it('wrong pair_id fails', () => {
    // The AAD binds pair_id, so a welcome for another pairing does not decrypt.
    expect(welcomeCode(() => open(sealed(), { pairId: flip(P.pairId) }))).toBe('decrypt');
    expect(welcomeCode(() => open(handWelcome({ aadPairId: flip(P.pairId) })))).toBe('decrypt');
    // With the right AAD but a signature over another pair_id.
    expect(welcomeCode(() => open(handWelcome({ sigPairId: flip(P.pairId) })))).toBe('welcome_sig');
  });

  it('a welcome with another couple_id fails', () => {
    expect(welcomeCode(() => open(sealed(), { coupleId: flip(coupleId) }))).toBe('decrypt');
  });

  it('welcome with two roster entries fails', () => {
    const two = encodeRoster([
      {
        dr: { slot: 0, deviceId: A.id, signPk: A.signPk, kemPk: A.kemPk },
        status: 0,
        finalCounter: 0n,
        authority: 0,
      },
      {
        dr: { slot: 1, deviceId: B.id, signPk: B.signPk, kemPk: B.kemPk },
        status: 0,
        finalCounter: 0n,
        authority: 1,
      },
    ]);
    expect(welcomeCode(() => open(handWelcome({ roster: two })))).toBe('roster');
  });

  it('any other roster than exactly the inviter entry fails', () => {
    const dr = { slot: 0 as const, deviceId: A.id, signPk: A.signPk, kemPk: A.kemPk };
    const entry = { dr, status: 0 as const, finalCounter: 0n, authority: 0 as const };
    const bad: Uint8Array[] = [
      encodeRoster([]),
      encodeRoster([{ ...entry, status: 1 }]),
      encodeRoster([{ ...entry, finalCounter: 1n }]),
      encodeRoster([{ ...entry, authority: 1 }]),
      concat(rosterA.slice(0, -1), u8(1)),
      concat(rosterA, u8(0)),
      rosterA.slice(0, -1),
      new Uint8Array(0),
    ];
    for (const roster of bad) {
      expect(welcomeCode(() => open(handWelcome({ roster })))).toBe('roster');
    }
  });

  it('a roster entry whose device_id is not derived from sign_pk fails', () => {
    const roster = encodeRoster([
      {
        dr: { slot: 0, deviceId: flip(A.id), signPk: A.signPk, kemPk: A.kemPk },
        status: 0,
        finalCounter: 0n,
        authority: 0,
      },
    ]);
    expect(welcomeCode(() => open(handWelcome({ roster })))).toBe('roster');
  });

  it('a roster DR that does not hash to inviter_fp fails', () => {
    const rosterC = encodeRoster([
      {
        dr: { slot: 0, deviceId: C.id, signPk: C.signPk, kemPk: C.kemPk },
        status: 0,
        finalCounter: 0n,
        authority: 0,
      },
    ]);
    const w = handWelcome({ roster: rosterC, sigKey: C.signSk, sigInviterFp: fpOf(C.dr(0)) });
    expect(welcomeCode(() => open(w))).toBe('inviter_fp');
    // The QR's fingerprint, not the welcome's, is what B trusts.
    expect(welcomeCode(() => open(sealed(), { inviterFp: fpOf(C.dr(0)) }))).toBe('inviter_fp');
  });

  it('an inviter record in slot 1 fails', () => {
    const roster = encodeRoster([
      {
        dr: { slot: 1, deviceId: A.id, signPk: A.signPk, kemPk: A.kemPk },
        status: 0,
        finalCounter: 0n,
        authority: 0,
      },
    ]);
    const w = handWelcome({ roster, sigInviterFp: fpOf(A.dr(1)) });
    expect(welcomeCode(() => open(w, { inviterFp: fpOf(A.dr(1)) }))).toBe('inviter_slot');
  });

  it('an inviter_id that is not the roster DR device_id fails', () => {
    const w = handWelcome({ aadInviterId: C.id });
    expect(welcomeCode(() => open(w, { inviterId: C.id }))).toBe('inviter_id');
    expect(welcomeCode(() => open(w))).toBe('decrypt');
  });

  it('an epoch other than 1 fails', () => {
    expect(welcomeCode(() => open(handWelcome({ epoch: 2 })))).toBe('epoch');
    expect(welcomeCode(() => open(handWelcome({ epoch: 0 })))).toBe('epoch');
  });

  it('a couple_nonce that does not derive couple_id fails', () => {
    expect(welcomeCode(() => open(handWelcome({ couplenonce: flip(coupleNonce) })))).toBe(
      'couple_nonce',
    );
  });

  it('a bad welcome_sig fails', () => {
    const w = sealed();
    expect(welcomeCode(() => open({ ...w, welcomeSig: flip(w.welcomeSig, 5) }))).toBe(
      'welcome_sig',
    );
    expect(welcomeCode(() => open({ ...w, welcomeSig: w.welcomeSig.slice(1) }))).toBe(
      'welcome_sig',
    );
    expect(welcomeCode(() => open({ ...w, welcomeSig: new Uint8Array(0) }))).toBe('welcome_sig');
    // Signed by someone else (a valid signature, but not under the roster DR).
    expect(welcomeCode(() => open(handWelcome({ sigKey: C.signSk })))).toBe('welcome_sig');
    // Signed over a different inviter fingerprint.
    expect(welcomeCode(() => open(handWelcome({ sigInviterFp: fpOf(C.dr(0)) })))).toBe(
      'welcome_sig',
    );
  });

  it('a tampered or truncated blob fails to decrypt', () => {
    const w = sealed();
    expect(welcomeCode(() => open({ ...w, welcome: flip(w.welcome, 1200) }))).toBe('decrypt');
    expect(welcomeCode(() => open({ ...w, welcome: w.welcome.slice(0, 1000) }))).toBe('decrypt');
    expect(welcomeCode(() => open({ ...w, welcome: new Uint8Array(0) }))).toBe('decrypt');
  });

  it('a decrypted plaintext that is not exactly WELCOME_PT fails', () => {
    const good = welcomePt({ epoch: 1, ck, coupleNonce, inviterName: 'Alex', roster: rosterA });
    const cases: Uint8Array[] = [
      concat(good, u8(0)),
      good.slice(0, good.length - 1),
      good.slice(0, 20),
      concat(u32(1), ck, coupleNonce, len16(new Uint8Array(65)), len32(rosterA)),
      concat(u32(1), ck, coupleNonce, len16(utf8ToBytes('A\nb')), len32(rosterA)),
      concat(u32(1), ck, coupleNonce, len16(Uint8Array.of(0xc3)), len32(rosterA)),
      concat(u32(1), ck, coupleNonce, len16(utf8ToBytes('Alex')), u32(0xffffffff), rosterA),
    ];
    for (const ptOverride of cases) {
      expect(welcomeCode(() => open(handWelcome({ ptOverride })))).toBe('malformed');
    }
    expect(u16(0).length + u64(0n).length).toBe(10);
  });
});

describe('confirmation', () => {
  const w = sealed();
  const ckey = confirmKey(ck, coupleId);
  const c = confirmMac({
    confirmKey: ckey,
    coupleId,
    pairId: P.pairId,
    joinHash: JH,
    welcomeBlob: w.welcome,
  });
  const args = {
    confirmKey: ckey,
    coupleId,
    pairId: P.pairId,
    joinHash: JH,
    welcomeBlob: w.welcome,
  };

  it('confirm_key = KDF(CK, empty, pair-confirm, couple_id, 32)', () => {
    expect(equalBytes(ckey, kdf(ck, new Uint8Array(0), 'pair-confirm', coupleId, 32))).toBe(true);
  });

  it('CONFIRM = HMAC(confirm_key, Z(pair-confirm-mac) || couple_id || pair_id || JOIN_HASH || SHA-256(blob))', () => {
    const want = hmac(
      nobleSha256,
      ckey,
      concat(z('pair-confirm-mac'), coupleId, P.pairId, JH, sha256(w.welcome)),
    );
    expect(equalBytes(c, want)).toBe(true);
    expect(c.length).toBe(32);
  });

  it('accepts the right CONFIRM', () => {
    expect(verifyConfirm({ ...args, confirm: c })).toBe(true);
  });

  it('wrong CONFIRM fails', () => {
    expect(verifyConfirm({ ...args, confirm: flip(c) })).toBe(false);
    expect(verifyConfirm({ ...args, confirm: c.slice(1) })).toBe(false);
    expect(verifyConfirm({ ...args, confirm: new Uint8Array(0) })).toBe(false);
    expect(verifyConfirm({ ...args, confirm: concat(c, u8(0)) })).toBe(false);
    // Computed under another key, pair, join or blob.
    expect(verifyConfirm({ ...args, confirmKey: confirmKey(flip(ck), coupleId), confirm: c })).toBe(
      false,
    );
    expect(verifyConfirm({ ...args, pairId: flip(P.pairId), confirm: c })).toBe(false);
    expect(verifyConfirm({ ...args, joinHash: flip(JH), confirm: c })).toBe(false);
    expect(verifyConfirm({ ...args, welcomeBlob: flip(w.welcome), confirm: c })).toBe(false);
    expect(verifyConfirm({ ...args, coupleId: flip(coupleId), confirm: c })).toBe(false);
  });
});

describe('QR payload', () => {
  const qr = { relayId: 0, coupleId, s, inviterFp: fpA };

  it('QR payload is 84 bytes and mode 2 is rejected', () => {
    const b = encodeQr(qr);
    expect(b.length).toBe(84);
    expect(QR_LEN).toBe(84);
    expect(b.slice(0, 4)).toEqual(Uint8Array.of(1, 1, 1, 0));
    expect(equalBytes(b.slice(4, 20), coupleId)).toBe(true);
    expect(equalBytes(b.slice(20, 52), s)).toBe(true);
    expect(equalBytes(b.slice(52, 84), fpA)).toBe(true);
    expect(decodeQr(b)).toEqual(qr);
    const mode2 = b.slice();
    mode2[1] = 2;
    expect(() => decodeQr(mode2)).toThrow(DecodeError);
  });

  it('rejects any other version, mode, slot or length', () => {
    const b = encodeQr(qr);
    for (const [at, val] of [
      [0, 0],
      [0, 2],
      [1, 0],
      [1, 3],
      [2, 0],
      [2, 2],
    ] as const) {
      const bad = b.slice();
      bad[at] = val;
      expect(() => decodeQr(bad)).toThrow(DecodeError);
    }
    expect(() => decodeQr(b.slice(0, 83))).toThrow(DecodeError);
    expect(() => decodeQr(concat(b, u8(0)))).toThrow(DecodeError);
    expect(() => decodeQr(new Uint8Array(0))).toThrow(DecodeError);
  });

  it('round trips a non-zero relay_id and rejects wrongly sized fields on encode', () => {
    expect(decodeQr(encodeQr({ ...qr, relayId: 7 })).relayId).toBe(7);
    expect(() => encodeQr({ ...qr, relayId: 256 })).toThrow();
    expect(() => encodeQr({ ...qr, s: s.slice(1) })).toThrow(/s must be/);
    expect(() => encodeQr({ ...qr, coupleId: coupleId.slice(1) })).toThrow(/coupleId/);
    expect(() => encodeQr({ ...qr, inviterFp: fpA.slice(1) })).toThrow(/inviterFp/);
  });
});
