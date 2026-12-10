import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { DecodeError, Reader, concat, equalBytes, len16, len32, u32, u8, z } from './bytes';
import { hybridOpen, hybridSeal } from './hybrid';
import { coupleIdOf, fpOf, kdf, sha256 } from './kdf';
import {
  DR_LEN,
  WELCOME_ROSTER_LEN,
  checkDR,
  decodeDR,
  encodeRoster,
  parseWelcomeRoster,
} from './layouts';
import type { RosterEntry } from './layouts';
import { OpenError } from './seal';

// Pairing primitives (sections 2.2 and 6 of the sync protocol): key
// derivation, the joiner's name, JOIN_MAC / SIG_JOIN / JOIN_HASH, the welcome,
// key confirmation and the QR payload. Pure and stateless; the inviter's
// state machine and all I/O live elsewhere. Randomness comes in as arguments.

const ID_LEN = 16;
const KEY_LEN = 32;
const NONCE_LEN = 24;
const MAC_LEN = 32;
const SIG_LEN = 64;
const NAME_MAX = 64;
const NO_SALT = new Uint8Array(0);
/** The only epoch a 1a welcome may carry. */
const EPOCH_1A = 1;
/** NAME_PT at its largest, plus the AEAD tag. */
const NAME_CT_MAX = 2 + NAME_MAX + 2 + NAME_MAX + 16;
/** DR_joiner is slot 1; the DR layout is slot u8 || device_id b16 || sign_pk b32 || kem_pk b1216. */
const SIGN_PK_AT = 1 + ID_LEN;

export const QR_LEN = 84;
const QR_V = 1;
const QR_MODE_PAIR = 1;
const QR_SLOT_JOINER = 1;

function sized(b: Uint8Array, n: number, name: string): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) {
    throw new Error(`${name} must be ${n} bytes`);
  }
  return b;
}

// ---- key derivation ----

export type Pairing = {
  /** Join token the joiner presents to the relay. */
  jt: Uint8Array;
  /** Extra keying material for the welcome's HybridSeal. */
  sk: Uint8Array;
  /** AEAD key for the joiner's name. */
  kn: Uint8Array;
  /** HMAC key for JOIN_MAC. */
  mk: Uint8Array;
  pairId: Uint8Array;
};

/** All five values come from the pairing secret `s`, with ctx = couple_id. */
export function derivePairing(s: Uint8Array, coupleId: Uint8Array): Pairing {
  sized(s, KEY_LEN, 's');
  sized(coupleId, ID_LEN, 'coupleId');
  return {
    jt: kdf(s, NO_SALT, 'pair-join', coupleId, 32),
    sk: kdf(s, NO_SALT, 'pair-seal', coupleId, 32),
    kn: kdf(s, NO_SALT, 'pair-name', coupleId, 32),
    mk: kdf(s, NO_SALT, 'pair-mac', coupleId, 32),
    pairId: kdf(s, NO_SALT, 'pair-id', coupleId, 16),
  };
}

// ---- display names ----

/** Control characters (Cc) and lone surrogates (Cs) never appear in a name. */
const BAD_CHAR = /[\p{Cc}\p{Cs}]/u;

/** At most 64 UTF-8 bytes, no control characters. Throws a plain Error. */
function nameBytes(text: string, what: string): Uint8Array {
  if (typeof text !== 'string') throw new Error(`${what} must be a string`);
  if (BAD_CHAR.test(text)) throw new Error(`${what} has a control or invalid character`);
  const b = utf8ToBytes(text);
  if (b.length > NAME_MAX) throw new Error(`${what} is over ${NAME_MAX} bytes`);
  return b;
}

/** Strict decode: valid canonical UTF-8, at most 64 bytes, no control characters. */
function nameFromBytes(b: Uint8Array): string {
  if (b.length > NAME_MAX) throw new DecodeError('name over 64 bytes');
  const text = bytesToUtf8(b);
  // A lossy decode that re-encodes to different bytes was not valid UTF-8.
  if (!equalBytes(utf8ToBytes(text), b)) throw new DecodeError('name is not valid UTF-8');
  if (BAD_CHAR.test(text)) throw new DecodeError('name has a control character');
  return text;
}

/** NAME_PT = LEN16(display name) || LEN16(device model), each at most 64 UTF-8 bytes. */
export function namePt(displayName: string, deviceModel: string): Uint8Array {
  return concat(
    len16(nameBytes(displayName, 'display name')),
    len16(nameBytes(deviceModel, 'device model')),
  );
}

/** AAD_NAME = Z("join-name-aad") || couple_id || device_id. */
export function aadName(coupleId: Uint8Array, deviceId: Uint8Array): Uint8Array {
  return concat(
    z('join-name-aad'),
    sized(coupleId, ID_LEN, 'coupleId'),
    sized(deviceId, ID_LEN, 'deviceId'),
  );
}

export type SealNameParams = {
  kn: Uint8Array;
  nameNonce: Uint8Array;
  coupleId: Uint8Array;
  /** The joiner's device_id. */
  deviceId: Uint8Array;
  displayName: string;
  deviceModel: string;
};

/** name_ct = AEAD(kn, name_nonce, AAD_NAME, NAME_PT). */
export function sealName(p: SealNameParams): Uint8Array {
  sized(p.kn, KEY_LEN, 'kn');
  sized(p.nameNonce, NONCE_LEN, 'nameNonce');
  return xchacha20poly1305(p.kn, p.nameNonce, aadName(p.coupleId, p.deviceId)).encrypt(
    namePt(p.displayName, p.deviceModel),
  );
}

export type OpenNameParams = {
  kn: Uint8Array;
  nameNonce: Uint8Array;
  nameCt: Uint8Array;
  coupleId: Uint8Array;
  deviceId: Uint8Array;
};

/** Throws OpenError: `aead` if it does not decrypt, `malformed` if NAME_PT is not canonical. */
export function openName(p: OpenNameParams): { displayName: string; deviceModel: string } {
  sized(p.kn, KEY_LEN, 'kn');
  sized(p.nameNonce, NONCE_LEN, 'nameNonce');
  const aad = aadName(p.coupleId, p.deviceId);
  if (!(p.nameCt instanceof Uint8Array) || p.nameCt.length > NAME_CT_MAX) {
    throw new OpenError('malformed', 'name_ct is too long');
  }
  let pt: Uint8Array;
  try {
    pt = xchacha20poly1305(p.kn, p.nameNonce, aad).decrypt(p.nameCt);
  } catch {
    throw new OpenError('aead', 'name open failed');
  }
  try {
    const r = new Reader(pt);
    const displayName = nameFromBytes(r.len16());
    const deviceModel = nameFromBytes(r.len16());
    r.end();
    return { displayName, deviceModel };
  } catch (e) {
    if (e instanceof DecodeError) throw new OpenError('malformed', e.message);
    throw e;
  }
}

// ---- the join request ----

export type JoinFields = {
  coupleId: Uint8Array;
  pairId: Uint8Array;
  /** The encoded DR of the joiner (1265 bytes, slot 1). */
  drJoiner: Uint8Array;
  nameNonce: Uint8Array;
  nameCt: Uint8Array;
  /** JOIN_MAC, 32 bytes. Needed by `joinHash` and checked by `verifyJoin`. */
  mac?: Uint8Array;
  /** SIG_JOIN, 64 bytes. Needed by `joinHash` and checked by `verifyJoin`. */
  sigJoin?: Uint8Array;
};

/** couple_id || pair_id || DR_joiner || name_nonce || LEN32(name_ct). */
function joinBody(f: JoinFields): Uint8Array {
  if (!(f.nameCt instanceof Uint8Array)) throw new Error('nameCt must be bytes');
  return concat(
    sized(f.coupleId, ID_LEN, 'coupleId'),
    sized(f.pairId, ID_LEN, 'pairId'),
    sized(f.drJoiner, DR_LEN, 'drJoiner'),
    sized(f.nameNonce, NONCE_LEN, 'nameNonce'),
    len32(f.nameCt),
  );
}

/** JOIN_MAC = HMAC-SHA-256(mk, Z("join-mac") || couple_id || pair_id || DR_joiner || name_nonce || LEN32(name_ct)). */
export function joinMac(mk: Uint8Array, f: JoinFields): Uint8Array {
  sized(mk, KEY_LEN, 'mk');
  return hmac(nobleSha256, mk, concat(z('join-mac'), joinBody(f)));
}

/** SIG_JOIN input (signed by the joiner's device key): Z("sig/join") || the same fields. */
export function sigJoinInput(f: JoinFields): Uint8Array {
  return concat(z('sig/join'), joinBody(f));
}

/** JOIN_HASH = SHA-256(Z("join-hash") || the same fields || mac b32 || sig_join b64). */
export function joinHash(f: JoinFields): Uint8Array {
  return sha256(
    z('join-hash'),
    joinBody(f),
    sized(f.mac as Uint8Array, MAC_LEN, 'mac'),
    sized(f.sigJoin as Uint8Array, SIG_LEN, 'sigJoin'),
  );
}

export type JoinErrorCode =
  'mac' | 'sig_join' | 'device_record' | 'couple_id' | 'pair_id' | 'expired' | 'malformed';

/** Thrown by verifyJoin. `code` says which 6.2 step 3 check failed. */
export class JoinError extends Error {
  readonly code: JoinErrorCode;

  constructor(code: JoinErrorCode, message: string) {
    super(message);
    this.name = 'JoinError';
    this.code = code;
  }
}

export type VerifyJoinParams = {
  /** Straight from the relay: untrusted, so any shape may arrive. */
  fields: JoinFields;
  mk: Uint8Array;
  s: Uint8Array;
  /** The inviter's own couple_id. */
  coupleId: Uint8Array;
  nowMs: bigint;
  /** Expiry of the QR by the inviter's own clock. */
  qrExpiresAtMs: bigint;
};

function isBytes(b: unknown, n: number): b is Uint8Array {
  return b instanceof Uint8Array && b.length === n;
}

/**
 * The 6.2 step 3 checks on one join, in the spec's order: MAC, sig_join under
 * the DR's own sign_pk, the device record, couple_id, (pair_id), the local
 * expiry. "First join of the session" is the inviter state's job. Throws
 * JoinError, never reads a field past its length.
 */
export function verifyJoin(p: VerifyJoinParams): void {
  sized(p.mk, KEY_LEN, 'mk');
  sized(p.coupleId, ID_LEN, 'coupleId');
  const f = p.fields;
  // Shape first, so the layouts below can be built from untrusted input.
  if (!isBytes(f.coupleId, ID_LEN))
    throw new JoinError('couple_id', 'couple_id has the wrong size');
  if (!isBytes(f.pairId, ID_LEN)) throw new JoinError('pair_id', 'pair_id has the wrong size');
  if (!isBytes(f.drJoiner, DR_LEN)) throw new JoinError('device_record', 'DR has the wrong size');
  if (!isBytes(f.nameNonce, NONCE_LEN) || !(f.nameCt instanceof Uint8Array)) {
    throw new JoinError('malformed', 'name fields have the wrong shape');
  }

  if (!isBytes(f.mac, MAC_LEN) || !equalBytes(joinMac(p.mk, f), f.mac)) {
    throw new JoinError('mac', 'join MAC does not verify');
  }

  let sigOk = false;
  if (isBytes(f.sigJoin, SIG_LEN)) {
    try {
      sigOk = ed25519.verify(
        f.sigJoin,
        sigJoinInput(f),
        f.drJoiner.subarray(SIGN_PK_AT, SIGN_PK_AT + 32),
        { zip215: false },
      );
    } catch {
      sigOk = false;
    }
  }
  if (!sigOk) throw new JoinError('sig_join', 'sig_join does not verify under the DR sign_pk');

  try {
    const dr = decodeDR(f.drJoiner);
    checkDR(dr);
    if (dr.slot !== 1) throw new DecodeError('DR: the joiner must be slot 1');
  } catch (e) {
    if (e instanceof DecodeError) throw new JoinError('device_record', e.message);
    throw e;
  }

  if (!equalBytes(f.coupleId, p.coupleId)) throw new JoinError('couple_id', 'wrong couple_id');
  const pairId = kdf(sized(p.s, KEY_LEN, 's'), NO_SALT, 'pair-id', p.coupleId, 16);
  if (!equalBytes(f.pairId, pairId)) throw new JoinError('pair_id', 'wrong pair_id');

  if (p.nowMs >= p.qrExpiresAtMs) throw new JoinError('expired', 'the invite has expired');
}

// ---- the welcome ----

export type WelcomePtParams = {
  epoch: number;
  ck: Uint8Array;
  coupleNonce: Uint8Array;
  inviterName: string;
  /** The encoded ROSTER (exactly the inviter's entry in 1a). */
  roster: Uint8Array;
};

/** WELCOME_PT = epoch u32 || CK b32 || couple_nonce b32 || LEN16(inviter name) || LEN32(ROSTER). */
export function welcomePt(p: WelcomePtParams): Uint8Array {
  if (!(p.roster instanceof Uint8Array)) throw new Error('roster must be bytes');
  return concat(
    u32(p.epoch),
    sized(p.ck, KEY_LEN, 'ck'),
    sized(p.coupleNonce, KEY_LEN, 'coupleNonce'),
    len16(nameBytes(p.inviterName, 'inviter name')),
    len32(p.roster),
  );
}

/** AAD_WELCOME = Z("welcome-aad") || couple_id || pair_id || inviter_id || joiner_id || FP(DR_joiner). */
export function aadWelcome(p: {
  coupleId: Uint8Array;
  pairId: Uint8Array;
  inviterId: Uint8Array;
  joinerId: Uint8Array;
  joinerFp: Uint8Array;
}): Uint8Array {
  return concat(
    z('welcome-aad'),
    sized(p.coupleId, ID_LEN, 'coupleId'),
    sized(p.pairId, ID_LEN, 'pairId'),
    sized(p.inviterId, ID_LEN, 'inviterId'),
    sized(p.joinerId, ID_LEN, 'joinerId'),
    sized(p.joinerFp, 32, 'joinerFp'),
  );
}

/** SIG_WELCOME input = Z("sig/welcome") || couple_id || pair_id || FP(inviter DR) || FP(DR_joiner) || JOIN_HASH || SHA-256(welcome blob). */
export function sigWelcomeInput(p: {
  coupleId: Uint8Array;
  pairId: Uint8Array;
  inviterFp: Uint8Array;
  joinerFp: Uint8Array;
  joinHash: Uint8Array;
  welcomeBlob: Uint8Array;
}): Uint8Array {
  return concat(
    z('sig/welcome'),
    sized(p.coupleId, ID_LEN, 'coupleId'),
    sized(p.pairId, ID_LEN, 'pairId'),
    sized(p.inviterFp, 32, 'inviterFp'),
    sized(p.joinerFp, 32, 'joinerFp'),
    sized(p.joinHash, 32, 'joinHash'),
    sha256(p.welcomeBlob),
  );
}

export type SealWelcomeParams = {
  /** The joiner's encoded DR (slot 1). Its kem_pk is the recipient. */
  drJoiner: Uint8Array;
  /** The inviter's own encoded DR (slot 0); the welcome ROSTER is exactly this entry. */
  inviterDr: Uint8Array;
  /** The inviter's Ed25519 secret key (32 bytes). */
  inviterSignSk: Uint8Array;
  /** `sk` from derivePairing. */
  sk: Uint8Array;
  coupleId: Uint8Array;
  pairId: Uint8Array;
  /** JOIN_HASH of the join the inviter accepted. */
  joinHash: Uint8Array;
  epoch: number;
  ck: Uint8Array;
  coupleNonce: Uint8Array;
  inviterName: string;
  /** 64 random bytes. */
  msgRand: Uint8Array;
  /** 24 random bytes. */
  nonce: Uint8Array;
};

/**
 * The welcome without its signature: the sealed blob and the exact SIG_WELCOME input. The caller
 * signs `sigInput` with the inviter's Ed25519 key, which may live behind a port that never hands
 * the secret out. Every `sealWelcome` check runs except the one that compares the signing secret
 * with the inviter DR, since there is no secret here; whoever signs checks the signature against
 * the DR's `sign_pk` (the driver does).
 */
export function sealWelcomeUnsigned(p: Omit<SealWelcomeParams, 'inviterSignSk'>): {
  welcome: Uint8Array;
  sigInput: Uint8Array;
} {
  const joiner = decodeDR(p.drJoiner);
  const inviter = decodeDR(p.inviterDr);
  checkDR(joiner);
  checkDR(inviter);
  if (joiner.slot !== 1) throw new Error('the joiner must be slot 1');
  if (inviter.slot !== 0) throw new Error('the inviter must be slot 0');
  if (!equalBytes(coupleIdOf(sized(p.coupleNonce, KEY_LEN, 'coupleNonce')), p.coupleId)) {
    throw new Error('couple_nonce does not derive couple_id');
  }
  const joinerFp = fpOf(p.drJoiner);
  const pt = welcomePt({
    epoch: p.epoch,
    ck: p.ck,
    coupleNonce: p.coupleNonce,
    inviterName: p.inviterName,
    roster: encodeRoster([{ dr: inviter, status: 0, finalCounter: 0n, authority: 0 }]),
  });
  const welcome = hybridSeal({
    kemPk: joiner.kemPk,
    extra: sized(p.sk, KEY_LEN, 'sk'),
    aad: aadWelcome({
      coupleId: p.coupleId,
      pairId: p.pairId,
      inviterId: inviter.deviceId,
      joinerId: joiner.deviceId,
      joinerFp,
    }),
    pt,
    msgRand: p.msgRand,
    nonce: p.nonce,
  });
  const sigInput = sigWelcomeInput({
    coupleId: p.coupleId,
    pairId: p.pairId,
    inviterFp: fpOf(p.inviterDr),
    joinerFp,
    joinHash: p.joinHash,
    welcomeBlob: welcome,
  });
  return { welcome, sigInput };
}

/** welcome = HybridSeal(joiner kem_pk, extra = sk, AAD_WELCOME, WELCOME_PT) and welcome_sig = SIG_WELCOME. */
export function sealWelcome(p: SealWelcomeParams): { welcome: Uint8Array; welcomeSig: Uint8Array } {
  const { inviterSignSk, ...unsigned } = p;
  sized(inviterSignSk, KEY_LEN, 'inviterSignSk');
  if (!equalBytes(ed25519.getPublicKey(inviterSignSk), decodeDR(p.inviterDr).signPk)) {
    throw new Error('inviterSignSk does not match the inviter DR sign_pk');
  }
  const { welcome, sigInput } = sealWelcomeUnsigned(unsigned);
  return { welcome, welcomeSig: ed25519.sign(sigInput, inviterSignSk) };
}

export type WelcomeErrorCode =
  | 'decrypt'
  | 'malformed'
  | 'roster'
  | 'inviter_fp'
  | 'inviter_slot'
  | 'inviter_id'
  | 'welcome_sig'
  | 'epoch'
  | 'couple_nonce';

/** Thrown by openWelcome. `code` says which 6.2 step 5 check failed. */
export class WelcomeError extends Error {
  readonly code: WelcomeErrorCode;

  constructor(code: WelcomeErrorCode, message: string) {
    super(message);
    this.name = 'WelcomeError';
    this.code = code;
  }
}

export type OpenWelcomeParams = {
  /** The joiner's own X-Wing secret key. */
  kemSk: Uint8Array;
  /** `sk` from derivePairing. */
  sk: Uint8Array;
  welcome: Uint8Array;
  welcomeSig: Uint8Array;
  coupleId: Uint8Array;
  /** The joiner's own pair_id. */
  pairId: Uint8Array;
  /**
   * The inviter's device_id, which AAD_WELCOME binds. The QR carries only
   * inviter_fp, so the caller must learn this from the relay. It is a hint:
   * a wrong value fails to decrypt, and the roster DR must derive to it.
   */
  inviterId: Uint8Array;
  /** `inviter_fp` from the QR. */
  inviterFp: Uint8Array;
  /** The joiner's own encoded DR. */
  drJoiner: Uint8Array;
  /** The joiner's own JOIN_HASH. */
  joinHash: Uint8Array;
};

export type OpenedWelcome = {
  epoch: number;
  ck: Uint8Array;
  coupleNonce: Uint8Array;
  inviterName: string;
  inviter: RosterEntry;
  roster: RosterEntry[];
};

/**
 * Every 6.2 step 5 check, in order: decrypt (needs sk and the KEM secret key,
 * and binds couple_id, pair_id, both device ids and FP(DR_joiner)), WELCOME_PT
 * shape, the 1a ROSTER rule, FP(DR) equals inviter_fp, welcome_sig under that
 * DR over B's own pair_id, FP(DR_joiner) and JOIN_HASH, then epoch and
 * couple_nonce. Throws WelcomeError.
 *
 * pair_id, FP(DR_joiner) and JOIN_HASH are not sent, so a mismatch in them
 * cannot be told apart from another: the first two fail `decrypt` (they are
 * in the AAD) and all three fail `welcome_sig` (they are signed).
 */
export function openWelcome(p: OpenWelcomeParams): OpenedWelcome {
  sized(p.coupleId, ID_LEN, 'coupleId');
  sized(p.pairId, ID_LEN, 'pairId');
  sized(p.inviterId, ID_LEN, 'inviterId');
  sized(p.inviterFp, 32, 'inviterFp');
  sized(p.joinHash, 32, 'joinHash');
  const joiner = decodeDR(p.drJoiner);
  const joinerFp = fpOf(p.drJoiner);

  let pt: Uint8Array;
  try {
    pt = hybridOpen({
      kemSk: p.kemSk,
      extra: sized(p.sk, KEY_LEN, 'sk'),
      aad: aadWelcome({
        coupleId: p.coupleId,
        pairId: p.pairId,
        inviterId: p.inviterId,
        joinerId: joiner.deviceId,
        joinerFp,
      }),
      sealed: p.welcome,
    });
  } catch (e) {
    if (e instanceof OpenError) throw new WelcomeError('decrypt', e.message);
    throw e;
  }

  let epoch: number;
  let ck: Uint8Array;
  let coupleNonce: Uint8Array;
  let inviterName: string;
  let rosterBytes: Uint8Array;
  try {
    const r = new Reader(pt);
    epoch = r.u32();
    ck = r.bytes(KEY_LEN);
    coupleNonce = r.bytes(KEY_LEN);
    inviterName = nameFromBytes(r.len16());
    rosterBytes = r.len32();
    r.end();
  } catch (e) {
    if (e instanceof DecodeError) throw new WelcomeError('malformed', e.message);
    throw e;
  }

  // The roster rule, then the fingerprint against the one B holds from the QR.
  let inviter: RosterEntry;
  try {
    if (rosterBytes.length !== WELCOME_ROSTER_LEN) throw new DecodeError('roster: wrong length');
    const drBytes = rosterBytes.slice(2, 2 + DR_LEN);
    decodeDR(drBytes);
    inviter = parseWelcomeRoster(rosterBytes, fpOf(drBytes));
  } catch (e) {
    if (e instanceof DecodeError) throw new WelcomeError('roster', e.message);
    throw e;
  }
  if (!equalBytes(fpOf(rosterBytes.subarray(2, 2 + DR_LEN)), p.inviterFp)) {
    throw new WelcomeError('inviter_fp', 'FP(DR) in the roster is not inviter_fp');
  }
  if (inviter.dr.slot !== 0) throw new WelcomeError('inviter_slot', 'the inviter must be slot 0');
  if (!equalBytes(inviter.dr.deviceId, p.inviterId)) {
    throw new WelcomeError(
      'inviter_id',
      'the roster DR is not the inviter_id the welcome was bound to',
    );
  }

  let sigOk = false;
  if (isBytes(p.welcomeSig, SIG_LEN)) {
    try {
      sigOk = ed25519.verify(
        p.welcomeSig,
        sigWelcomeInput({
          coupleId: p.coupleId,
          pairId: p.pairId,
          inviterFp: p.inviterFp,
          joinerFp,
          joinHash: p.joinHash,
          welcomeBlob: p.welcome,
        }),
        inviter.dr.signPk,
        { zip215: false },
      );
    } catch {
      sigOk = false;
    }
  }
  if (!sigOk) throw new WelcomeError('welcome_sig', 'welcome_sig does not verify');

  if (epoch !== EPOCH_1A) throw new WelcomeError('epoch', 'epoch must be 1');
  if (!equalBytes(coupleIdOf(coupleNonce), p.coupleId)) {
    throw new WelcomeError('couple_nonce', 'couple_nonce does not derive couple_id');
  }

  return { epoch, ck, coupleNonce, inviterName, inviter, roster: [inviter] };
}

// ---- key confirmation ----

/** confirm_key = KDF(CK_1, "", "pair-confirm", couple_id, 32). */
export function confirmKey(ck: Uint8Array, coupleId: Uint8Array): Uint8Array {
  sized(ck, KEY_LEN, 'ck');
  sized(coupleId, ID_LEN, 'coupleId');
  return kdf(ck, NO_SALT, 'pair-confirm', coupleId, 32);
}

export type ConfirmParams = {
  confirmKey: Uint8Array;
  coupleId: Uint8Array;
  pairId: Uint8Array;
  joinHash: Uint8Array;
  welcomeBlob: Uint8Array;
};

/** The CONFIRM inputs when only SHA-256(welcome blob) is at hand (the inviter persists the hash). */
export type ConfirmHashParams = Omit<ConfirmParams, 'welcomeBlob'> & {
  /** SHA-256 of the welcome blob, 32 bytes. */
  welcomeHash: Uint8Array;
};

/** CONFIRM = HMAC-SHA-256(confirm_key, Z("pair-confirm-mac") || couple_id || pair_id || JOIN_HASH || SHA-256(welcome blob)). */
export function confirmMac(p: ConfirmParams): Uint8Array {
  return confirmMacFromHash({
    confirmKey: p.confirmKey,
    coupleId: p.coupleId,
    pairId: p.pairId,
    joinHash: p.joinHash,
    welcomeHash: sha256(p.welcomeBlob),
  });
}

/** `confirmMac` from the hash of the welcome blob; the same bytes. */
export function confirmMacFromHash(p: ConfirmHashParams): Uint8Array {
  return hmac(
    nobleSha256,
    sized(p.confirmKey, KEY_LEN, 'confirmKey'),
    concat(
      z('pair-confirm-mac'),
      sized(p.coupleId, ID_LEN, 'coupleId'),
      sized(p.pairId, ID_LEN, 'pairId'),
      sized(p.joinHash, 32, 'joinHash'),
      sized(p.welcomeHash, 32, 'welcomeHash'),
    ),
  );
}

/** True only for the exact CONFIRM; any malformed value is simply false (A ignores it). */
export function verifyConfirm(p: ConfirmParams & { confirm: Uint8Array }): boolean {
  if (!isBytes(p.confirm, MAC_LEN)) return false;
  return equalBytes(confirmMac(p), p.confirm);
}

/** `verifyConfirm` from the hash of the welcome blob. */
export function verifyConfirmFromHash(p: ConfirmHashParams & { confirm: Uint8Array }): boolean {
  if (!isBytes(p.confirm, MAC_LEN)) return false;
  return equalBytes(confirmMacFromHash(p), p.confirm);
}

// ---- the QR payload ----

export type QrPayload = {
  /** 0 is production. */
  relayId: number;
  coupleId: Uint8Array;
  s: Uint8Array;
  /** FP(inviter DR). */
  inviterFp: Uint8Array;
};

/** qr_v u8=1 || mode u8=1 || slot u8=1 || relay_id u8 || couple_id b16 || s b32 || inviter_fp b32 (84 bytes). */
export function encodeQr(q: QrPayload): Uint8Array {
  return concat(
    u8(QR_V),
    u8(QR_MODE_PAIR),
    u8(QR_SLOT_JOINER),
    u8(q.relayId),
    sized(q.coupleId, ID_LEN, 'coupleId'),
    sized(q.s, KEY_LEN, 's'),
    sized(q.inviterFp, 32, 'inviterFp'),
  );
}

/** Only qr_v 1, mode 1 (pair) and slot 1 are accepted; mode 2 is reserved for 1b. */
export function decodeQr(b: Uint8Array): QrPayload {
  if (!(b instanceof Uint8Array) || b.length !== QR_LEN) throw new DecodeError('QR: wrong length');
  const r = new Reader(b);
  if (r.u8() !== QR_V) throw new DecodeError('QR: unknown qr_v');
  if (r.u8() !== QR_MODE_PAIR) throw new DecodeError('QR: unsupported mode');
  if (r.u8() !== QR_SLOT_JOINER) throw new DecodeError('QR: slot must be 1');
  const relayId = r.u8();
  const coupleId = r.bytes(ID_LEN);
  const s = r.bytes(KEY_LEN);
  const inviterFp = r.bytes(32);
  r.end();
  return { relayId, coupleId, s, inviterFp };
}
