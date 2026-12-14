// Encodings of the SQLite Store (app-runtime design 6.3). Disk is not trusted: every decoder is
// strict and throws `DecodeError` (never a message that carries a value). The caller maps that to
// `StoreSchemaError('corrupt_row')`.
//
// Counters, seqs and HLC values are u64 stored as decimal text, read back with a strict regex and
// a range check. The `pairing` row is one versioned, tagged binary body built from the sync
// `bytes.ts` helpers; the joiner's roster reuses the `encodeRoster` layout.

import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { DecodeError, Reader, concat, equalBytes, len16, len32, u32, u64, u8 } from './bytes';
import { decodeRoster, encodeRoster } from './layouts';
import type {
  PersistedInviter,
  PersistedJoin,
  PersistedJoiner,
  PersistedPairing,
  PersistedUnreachable,
} from './ports';

// ---- u64 as decimal text ----

const U64_TEXT = /^(0|[1-9][0-9]{0,19})$/;
const U64_MAX = 0xffffffffffffffffn;

/** Canonical decimal text of a u64. Throws RangeError (without the value) outside the range. */
export function u64ToText(v: bigint): string {
  if (typeof v !== 'bigint' || v < 0n || v > U64_MAX) throw new RangeError('u64 out of range');
  return v.toString();
}

/** Strict: canonical decimal, at most u64 max. Anything else is a DecodeError. */
export function u64FromText(s: unknown): bigint {
  if (typeof s !== 'string' || !U64_TEXT.test(s)) throw new DecodeError('not a canonical u64');
  const v = BigInt(s);
  if (v > U64_MAX) throw new DecodeError('u64 out of range');
  return v;
}

// ---- device ids and the two seq maps ----

const DEVICE_HEX = /^[0-9a-f]{32}$/;

/** A device id as the lowercase hex of the sync records, to its 16 bytes. */
export function deviceToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string' || !DEVICE_HEX.test(hex)) {
    throw new RangeError('device id must be 32 lowercase hex characters');
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function deviceFromBytes(b: unknown): string {
  if (!(b instanceof Uint8Array) || b.length !== 16) throw new DecodeError('bad device id');
  return bytesToHex(b);
}

/** A map of device id (hex) to u64, as JSON text with sorted keys. */
export function encodeSeqMap(m: Record<string, bigint>): string {
  const out: Record<string, string> = {};
  for (const key of Object.keys(m).sort()) {
    if (!DEVICE_HEX.test(key))
      throw new RangeError('device id must be 32 lowercase hex characters');
    out[key] = u64ToText(m[key] as bigint);
  }
  return JSON.stringify(out);
}

function parseObject(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string') throw new DecodeError('not text');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DecodeError('not JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new DecodeError('not an object');
  }
  return parsed as Record<string, unknown>;
}

export function decodeSeqMap(text: unknown): Record<string, bigint> {
  const parsed = parseObject(text);
  const out: Record<string, bigint> = {};
  for (const key of Object.keys(parsed)) {
    if (!DEVICE_HEX.test(key)) throw new DecodeError('bad map key');
    out[key] = u64FromText(parsed[key]);
  }
  return out;
}

// ---- the refused-handshake streak ----

const LAUNCH_MAX = 128;

export function encodeUnreachable(u: PersistedUnreachable): string {
  if (!Number.isSafeInteger(u.attempts) || u.attempts < 0) throw new RangeError('bad attempts');
  if (!Number.isSafeInteger(u.launches) || u.launches < 0) throw new RangeError('bad launches');
  if (typeof u.lastLaunch !== 'string' || u.lastLaunch.length > LAUNCH_MAX) {
    throw new RangeError('bad launch id');
  }
  return JSON.stringify({
    sinceMs: u64ToText(u.sinceMs),
    attempts: u.attempts,
    launches: u.launches,
    lastLaunch: u.lastLaunch,
  });
}

export function decodeUnreachable(text: unknown): PersistedUnreachable {
  const o = parseObject(text);
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'attempts,lastLaunch,launches,sinceMs') throw new DecodeError('bad streak');
  const { attempts, launches, lastLaunch } = o;
  if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0) {
    throw new DecodeError('bad attempts');
  }
  if (typeof launches !== 'number' || !Number.isSafeInteger(launches) || launches < 0) {
    throw new DecodeError('bad launches');
  }
  if (typeof lastLaunch !== 'string' || lastLaunch.length > LAUNCH_MAX) {
    throw new DecodeError('bad launch id');
  }
  return { sinceMs: u64FromText(o.sinceMs), attempts, launches, lastLaunch };
}

// ---- the pairing body ----
//
// version u8 (1) || role u8 (1 inviter, 2 joiner) || role fields. Byte strings are LEN16, text is
// LEN16 of strict UTF-8, flags are one byte of 0 or 1, optional values are a flag then the value,
// and nothing may trail. The roster is LEN32 of `encodeRoster`.

const BODY_VERSION = 1;
const ROLE_INVITER = 1;
const ROLE_JOINER = 2;

const INVITER_PHASES = { idle: 0, invite: 1, locked: 2, allowed: 3, final: 4 } as const;
const JOINER_PHASES = { joining: 1, final: 2 } as const;

const LONE_SURROGATE = /\p{Cs}/u;

function textBytes(text: string): Uint8Array {
  if (typeof text !== 'string' || LONE_SURROGATE.test(text)) {
    throw new RangeError('text is not valid Unicode');
  }
  return len16(utf8ToBytes(text));
}

function readText(r: Reader): string {
  const b = r.len16();
  const text = bytesToUtf8(b);
  // A lossy decode that re-encodes to other bytes was not valid UTF-8.
  if (!equalBytes(utf8ToBytes(text), b)) throw new DecodeError('text is not valid UTF-8');
  return text;
}

function flag(on: boolean): Uint8Array {
  return u8(on ? 1 : 0);
}

function readFlag(r: Reader): boolean {
  const v = r.u8();
  if (v !== 0 && v !== 1) throw new DecodeError('bad flag');
  return v === 1;
}

function optBytes(b: Uint8Array | null | undefined): Uint8Array {
  return b === undefined || b === null ? flag(false) : concat(flag(true), len16(b));
}

function readOptBytes(r: Reader): Uint8Array | null {
  return readFlag(r) ? r.len16() : null;
}

function encodeJoin(j: PersistedJoin): Uint8Array {
  return concat(
    len16(j.joinId),
    len16(j.drJoiner),
    len16(j.nameNonce),
    len16(j.nameCt),
    len16(j.mac),
    len16(j.sigJoin),
    textBytes(j.joinerName),
    textBytes(j.joinerModel),
  );
}

function readJoin(r: Reader): PersistedJoin {
  return {
    joinId: r.len16(),
    drJoiner: r.len16(),
    nameNonce: r.len16(),
    nameCt: r.len16(),
    mac: r.len16(),
    sigJoin: r.len16(),
    joinerName: readText(r),
    joinerModel: readText(r),
  };
}

function encodeLock(l: { joinHash: Uint8Array; joinerFp: Uint8Array }): Uint8Array {
  return concat(len16(l.joinHash), len16(l.joinerFp));
}

function readLock(r: Reader): { joinHash: Uint8Array; joinerFp: Uint8Array } {
  return { joinHash: r.len16(), joinerFp: r.len16() };
}

function encodeInviter(p: PersistedInviter): Uint8Array {
  const head = concat(u8(ROLE_INVITER), u8(INVITER_PHASES[p.phase]), len16(p.coupleNonce));
  switch (p.phase) {
    case 'idle':
      return head;
    case 'invite':
      return concat(head, len16(p.secretS), u64(p.qrExpiresAtMs));
    case 'locked':
      return concat(
        head,
        len16(p.secretS),
        encodeLock(p.lock),
        encodeJoin(p.join),
        u64(p.lockedAtMs),
      );
    case 'allowed':
      return concat(
        head,
        len16(p.secretS),
        encodeLock(p.lock),
        encodeJoin(p.join),
        len16(p.coupleKeyCk),
        u64(p.yesNoDeadlineMs),
        optBytes(p.welcomeSha256),
        // confirmed: 0 absent, 1 false, 2 true.
        u8(p.confirmed === undefined ? 0 : p.confirmed ? 2 : 1),
      );
    case 'final':
      return concat(head, encodeJoin(p.join), len16(p.coupleKeyCk), flag(p.prePairingEnqueued));
  }
}

function readInviter(r: Reader): PersistedInviter {
  const phase = r.u8();
  const coupleNonce = r.len16();
  switch (phase) {
    case INVITER_PHASES.idle:
      return { role: 'inviter', phase: 'idle', coupleNonce };
    case INVITER_PHASES.invite:
      return {
        role: 'inviter',
        phase: 'invite',
        coupleNonce,
        secretS: r.len16(),
        qrExpiresAtMs: r.u64(),
      };
    case INVITER_PHASES.locked:
      return {
        role: 'inviter',
        phase: 'locked',
        coupleNonce,
        secretS: r.len16(),
        lock: readLock(r),
        join: readJoin(r),
        lockedAtMs: r.u64(),
      };
    case INVITER_PHASES.allowed: {
      const secretS = r.len16();
      const lock = readLock(r);
      const join = readJoin(r);
      const coupleKeyCk = r.len16();
      const yesNoDeadlineMs = r.u64();
      const welcomeSha256 = readOptBytes(r);
      const confirmed = r.u8();
      if (confirmed > 2) throw new DecodeError('bad confirmed tag');
      return {
        role: 'inviter',
        phase: 'allowed',
        coupleNonce,
        secretS,
        lock,
        join,
        coupleKeyCk,
        yesNoDeadlineMs,
        ...(welcomeSha256 === null ? {} : { welcomeSha256 }),
        ...(confirmed === 0 ? {} : { confirmed: confirmed === 2 }),
      };
    }
    case INVITER_PHASES.final:
      return {
        role: 'inviter',
        phase: 'final',
        coupleNonce,
        join: readJoin(r),
        coupleKeyCk: r.len16(),
        prePairingEnqueued: readFlag(r),
      };
    default:
      throw new DecodeError('unknown inviter phase');
  }
}

function encodeJoiner(p: PersistedJoiner): Uint8Array {
  const head = concat(u8(ROLE_JOINER), u8(JOINER_PHASES[p.phase]), len16(p.coupleId));
  if (p.phase === 'joining') {
    return concat(
      head,
      len16(p.pairId),
      len16(p.inviterFp),
      optBytes(p.joinId),
      u64(p.startedAtMs),
    );
  }
  return concat(
    head,
    len16(p.coupleNonce),
    u32(p.epoch),
    len16(p.coupleKeyCk1),
    len32(encodeRoster(p.roster)),
  );
}

function readJoiner(r: Reader): PersistedJoiner {
  const phase = r.u8();
  const coupleId = r.len16();
  if (phase === JOINER_PHASES.joining) {
    return {
      role: 'joiner',
      phase: 'joining',
      coupleId,
      pairId: r.len16(),
      inviterFp: r.len16(),
      joinId: readOptBytes(r),
      startedAtMs: r.u64(),
    };
  }
  if (phase === JOINER_PHASES.final) {
    return {
      role: 'joiner',
      phase: 'final',
      coupleId,
      coupleNonce: r.len16(),
      epoch: r.u32(),
      coupleKeyCk1: r.len16(),
      roster: decodeRoster(r.len32()),
    };
  }
  throw new DecodeError('unknown joiner phase');
}

/** The body of the one `pairing` row. A fresh buffer that shares nothing with `p`. */
export function encodePairing(p: PersistedPairing): Uint8Array {
  const body = p.role === 'inviter' ? encodeInviter(p) : encodeJoiner(p);
  return concat(u8(BODY_VERSION), body);
}

/** Strict inverse of `encodePairing`: unknown version, tag or flag, or a short or long body, throws. */
export function decodePairing(b: Uint8Array): PersistedPairing {
  const r = new Reader(b);
  if (r.u8() !== BODY_VERSION) throw new DecodeError('unknown body version');
  const role = r.u8();
  let out: PersistedPairing;
  if (role === ROLE_INVITER) out = readInviter(r);
  else if (role === ROLE_JOINER) out = readJoiner(r);
  else throw new DecodeError('unknown role');
  r.end();
  return out;
}
