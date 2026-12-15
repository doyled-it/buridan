import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 as nobleSha256, sha512 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { DecodeError, concat, len32, toB64u, u16, u32, u64, u8, z } from '../../src/sync/bytes';
import { hybridSeal } from '../../src/sync/hybrid';
import {
  inviterOnJoin,
  inviterOnRestart,
  type InviterPhase,
  type InviterState,
} from '../../src/sync/inviter';
import { coupleIdOf, deviceIdOf, fpOf, hList, kdf, sha256 } from '../../src/sync/kdf';
import {
  DR_LEN,
  HDR_LEN,
  ROSTER_ENTRY_LEN,
  WELCOME_ROSTER_LEN,
  aadOp,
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
import {
  type ReceiveOutcome,
  type ReceiverState,
  createReceiverState,
  receiveOp,
} from '../../src/sync/receive';
import { encodeDeviceAdd } from '../../src/sync/roster';
import { OpenError, openInner, parseWire, sealOp } from '../../src/sync/seal';
import type { VvEntry } from '../../src/sync/seal';
import {
  JoinError,
  QR_LEN,
  WelcomeError,
  aadName,
  aadWelcome,
  confirmKey,
  confirmMac,
  derivePairing,
  encodeQr,
  joinHash,
  joinMac,
  namePt,
  openWelcome,
  sealName,
  sealWelcome,
  sigJoinInput,
  sigWelcomeInput,
  verifyConfirm,
  verifyJoin,
  welcomePt,
} from '../../src/sync/pairing';
import type { JoinFields } from '../../src/sync/pairing';
import { PAD_BLOCK } from '../../src/sync/limits';
import { TOMBSTONE_SKEW_MS, verifyTombstone } from '../../src/sync/tombstone';
import type { Tombstone } from '../../src/sync/tombstone';
import draft from '../vectors/xwing-draft.json';
import rawInputs from '../vectors/inputs.json';

// Builds every stage 1a vector from inputs.json with the TypeScript
// implementation, and replays every negative through the real function it
// targets. The Python script (core/vectors-check/verify.py) reproduces the
// `vectors` and `ed25519` sections independently; `negative_setups` and
// `negatives` belong to this side.

// ---- file shape ----

export const SCHEMA = 'buridan-sync-1a-vectors/1';

export type Fields = Record<string, string | boolean>;
export type Section = Record<string, Fields>;

export type NegativeKind =
  | 'receive'
  | 'parse_wire'
  | 'open_inner'
  | 'ed25519_verify'
  | 'welcome_roster'
  | 'open_welcome'
  | 'verify_join'
  | 'inviter_join'
  | 'inviter_restart'
  | 'verify_confirm';

/** One negative: what to run (`kind` plus the input fields) and what must happen (`expect`). */
export type Negative = {
  id: string;
  description: string;
  kind: NegativeKind;
  expect: string;
  [field: string]: unknown;
};

/** The receiver a `receive` negative starts from (everything hex or decimal text). */
export type Setup = {
  description: string;
  couple_id: string;
  self_device_id: string;
  roster: { dr: string; status: number; final_counter: string; authority: number }[];
  couple_key: string;
  now_ms: string;
  highest_sent_counter: string;
  known_op_types: number[];
};

export type Doc = {
  schema: string;
  vectors: Section;
  ed25519: Section;
  negative_setups: Record<string, Setup>;
  negatives: Negative[];
};

// ---- inputs ----

type PartyIn = {
  slot: number;
  display_name: string;
  device_model?: string;
  sign_seed: string;
  xwing_seed: string;
};
type OpIn = {
  id: string;
  author: 'creator' | 'joiner';
  counter: string;
  hlc: string;
  op_type: number;
  flags: number;
  vv: { device: 'creator' | 'joiner'; counter: string }[];
  payload: {
    hex?: string;
    utf8?: string;
    utf8_repeat?: { unit: string; bytes: number };
    device_add_for?: 'joiner';
  };
  nonce: string;
};
type Inputs = {
  relay_host: string;
  creator: PartyIn;
  joiner: PartyIn;
  third: PartyIn;
  couple_nonce: string;
  couple_nonce_other: string;
  ck_1: string;
  ck_1_other: string;
  s: string;
  s_other: string;
  pairing: {
    name_nonce: string;
    welcome_nonce: string;
    welcome_msg_rand: string;
    welcome_xwing_draft_index: number;
  };
  hybrid_standalone: {
    xwing_draft_index: number;
    msg_rand: string;
    extra: string;
    aad: string;
    pt: string;
    nonce: string;
  };
  create: { ts: string };
  http: { method: string; path: string; ts: string; body: string };
  ws: { nonce: string; proto: number; epoch: number; since: string };
  leave: { deleted_at: string; now_ms: string };
  h_list_items: string[];
  ed25519: { message: string; r_scalar: string };
  ops: OpIn[];
};

const I = rawInputs as unknown as Inputs;
const draftVectors = draft.vectors as { seed: string; pk: string }[];

// ---- small helpers ----

const x = hexToBytes;
const h = bytesToHex;
const NO_SALT = new Uint8Array(0);

function must(ok: boolean, what: string): void {
  if (!ok) throw new Error(`vector builder: ${what}`);
}

function same(a: Uint8Array, b: Uint8Array, what: string): void {
  must(h(a) === h(b), `${what} differs`);
}

/** A copy with one bit of `at` flipped. */
function flipBit(b: Uint8Array, at: number, mask = 1): Uint8Array {
  const c = b.slice();
  c[at] = (c[at] as number) ^ mask;
  return c;
}

/** Deterministic nonce for a negative: the leading bytes of a labelled SHA-256, as in inputs.json. */
function negNonce(label: string): Uint8Array {
  return nobleSha256(utf8ToBytes(`buridan envelope test input: neg-${label}`)).slice(0, 24);
}

function leBytes(n: bigint, len = 32): Uint8Array {
  const out = new Uint8Array(len);
  let v = n;
  for (let i = 0; i < len; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function fromLe(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i] as number);
  return v;
}

function fromBe(b: Uint8Array): bigint {
  let v = 0n;
  for (const byte of b) v = (v << 8n) | BigInt(byte);
  return v;
}

// ---- parties ----

type Party = {
  name: string;
  slot: 0 | 1;
  displayName: string;
  deviceModel: string;
  signSk: Uint8Array;
  signPk: Uint8Array;
  id: Uint8Array;
  kemSk: Uint8Array;
  kemPk: Uint8Array;
  record: DeviceRecord;
  dr: Uint8Array;
  fp: Uint8Array;
};

function makeParty(name: string, spec: PartyIn): Party {
  if (spec.slot !== 0 && spec.slot !== 1) throw new Error('slot must be 0 or 1');
  const slot: 0 | 1 = spec.slot;
  const signSk = x(spec.sign_seed);
  const signPk = ed25519.getPublicKey(signSk);
  const kem = ml_kem768_x25519.keygen(x(spec.xwing_seed));
  const record: DeviceRecord = {
    slot,
    deviceId: deviceIdOf(signPk),
    signPk,
    kemPk: kem.publicKey,
  };
  const dr = encodeDR(record);
  return {
    name,
    slot,
    displayName: spec.display_name,
    deviceModel: spec.device_model ?? '',
    signSk,
    signPk,
    id: record.deviceId,
    kemSk: kem.secretKey,
    kemPk: kem.publicKey,
    record,
    dr,
    fp: fpOf(dr),
  };
}

// ---- constants shared by positives and negatives ----

const DATA_TYPE = 0x0100;
const FLAG_CRITICAL = 1;
const NOW_MS = BigInt(I.create.ts);
const HLC_NOW = NOW_MS << 16n;
const HIGHEST_SENT = 5n;
const QR_TTL_MS = 300_000n;
const WELCOME_PT_FIXED = 1352;
const RELAY_ID = 0;
const EPOCH = 1;
const P25519 = 2n ** 255n - 19n;
const L25519 = ed25519.Point.Fn.ORDER;
const ID_CANONICAL = leBytes(1n);
const ID_NONCANONICAL = leBytes(P25519 + 1n);

function entryOf(p: Party, authority: 0 | 1): RosterEntry {
  return { dr: p.record, status: 0, finalCounter: 0n, authority };
}

// ---- Ed25519 hand-built encodings ----

function strictAccepts(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean {
  try {
    return ed25519.verify(sig, msg, pk, { zip215: false });
  } catch {
    return false;
  }
}

function secretScalar(seed: Uint8Array): bigint {
  const head = sha512(seed).slice(0, 32);
  head[0] = (head[0] as number) & 248;
  head[31] = ((head[31] as number) & 127) | 64;
  return fromLe(head);
}

/** Honest key, R is the identity written as `rBytes`, S = k * a mod L with k over those bytes. */
function sigWithIdentityR(seed: Uint8Array, msg: Uint8Array, rBytes: Uint8Array): Uint8Array {
  const pk = ed25519.getPublicKey(seed);
  const k = fromLe(sha512(concat(rBytes, pk, msg))) % L25519;
  return concat(rBytes, leBytes((k * secretScalar(seed)) % L25519));
}

/** S replaced by S + L (same value mod L), everything else untouched. */
function sigWithSPlusL(sig: Uint8Array): Uint8Array {
  const s = fromLe(sig.slice(32)) + L25519;
  must(s < 2n ** 256n, 'S + L fits in 32 bytes');
  return concat(sig.slice(0, 32), leBytes(s));
}

// ---- sealing helpers for negatives ----

type Inner = {
  innerV?: number;
  coupleId: Uint8Array;
  deviceId: Uint8Array;
  counter: bigint;
  epoch: number;
  hlc: bigint;
  opType: number;
  flags: number;
  vv: VvEntry[];
  payload: Uint8Array;
};

function innerBody(f: Inner): Uint8Array {
  return concat(
    u8(f.innerV ?? 1),
    f.coupleId,
    f.deviceId,
    u64(f.counter),
    u32(f.epoch),
    u64(f.hlc),
    u16(f.opType),
    u8(f.flags),
    u8(f.vv.length),
    ...f.vv.flatMap((e) => [e.deviceId, u64(e.counter)]),
    u32(f.payload.length),
    f.payload,
  );
}

function padTo(body: Uint8Array): Uint8Array {
  const padded = new Uint8Array(Math.ceil(body.length / PAD_BLOCK) * PAD_BLOCK);
  padded.set(body);
  return padded;
}

/**
 * A wire with a free choice of header, inner fields and AAD, correctly signed
 * by `signer`. sealOp fixes the header, so negatives that need otherwise use this.
 */
function rawSeal(o: {
  signer: Party;
  hdr: Hdr;
  inner: Inner;
  key: Uint8Array;
  nonce: Uint8Array;
  aadHdr?: Uint8Array;
  tamperPadded?: (padded: Uint8Array) => void;
}): Uint8Array {
  const hdrBytes = encodeHdr(o.hdr);
  const padded = padTo(innerBody(o.inner));
  o.tamperPadded?.(padded);
  const ct = xchacha20poly1305(o.key, o.nonce, aadOp(o.aadHdr ?? hdrBytes)).encrypt(padded);
  const sig = ed25519.sign(sigOpInput(hdrBytes, o.nonce, ct), o.signer.signSk);
  return concat(hdrBytes, o.nonce, len32(ct), sig);
}

// ---- outcome codes ----

export function outcomeCode(o: ReceiveOutcome): string {
  switch (o.type) {
    case 'update_required':
    case 'consumed_bad_item':
    case 'rejected':
      return `${o.type}:${o.reason}`;
    default:
      return o.type;
  }
}

function decodeFailure(e: unknown): string {
  if (e instanceof DecodeError) return `decode_error:${e.message}`;
  throw e;
}

// ---- replaying a negative through the real function ----

function str(e: Negative, key: string): string {
  const v = e[key];
  if (typeof v !== 'string') throw new Error(`${e.id}: field ${key} must be a string`);
  return v;
}
function bytesOf(e: Negative, key: string): Uint8Array {
  return x(str(e, key));
}
function boolOf(e: Negative, key: string): boolean {
  const v = e[key];
  if (typeof v !== 'boolean') throw new Error(`${e.id}: field ${key} must be a boolean`);
  return v;
}
function listOf(e: Negative, key: string): string[] {
  const v = e[key];
  if (!Array.isArray(v) || v.some((s) => typeof s !== 'string')) {
    throw new Error(`${e.id}: field ${key} must be a list of strings`);
  }
  return v as string[];
}

export function receiverFrom(s: Setup): {
  state: ReceiverState;
  ctx: Parameters<typeof receiveOp>[2];
} {
  const roster: RosterEntry[] = s.roster.map((r) => {
    const dr = x(r.dr);
    return {
      dr: {
        slot: dr[0] === 1 ? 1 : 0,
        deviceId: dr.slice(1, 17),
        signPk: dr.slice(17, 49),
        kemPk: dr.slice(49),
      },
      status: r.status === 1 ? 1 : 0,
      finalCounter: BigInt(r.final_counter),
      authority: r.authority === 1 ? 1 : 0,
    };
  });
  return {
    state: createReceiverState({
      coupleId: x(s.couple_id),
      selfDeviceId: x(s.self_device_id),
      roster,
    }),
    ctx: {
      coupleKey: x(s.couple_key),
      nowMs: BigInt(s.now_ms),
      highestSentCounter: BigInt(s.highest_sent_counter),
      knownOpTypes: new Set(s.known_op_types),
    },
  };
}

/** Runs one negative through the function it targets and returns the outcome code. */
export function replay(e: Negative, setups: Record<string, Setup>): string {
  switch (e.kind) {
    case 'receive': {
      const setup = setups[str(e, 'setup')];
      if (setup === undefined) throw new Error(`${e.id}: unknown setup`);
      const start = receiverFrom(setup);
      const { ctx } = start;
      let state = start.state;
      for (const w of listOf(e, 'prelude')) state = receiveOp(state, x(w), ctx).state;
      return outcomeCode(receiveOp(state, bytesOf(e, 'wire'), ctx).outcome);
    }
    case 'parse_wire': {
      try {
        parseWire(bytesOf(e, 'wire'));
        return 'ok';
      } catch (err) {
        return decodeFailure(err);
      }
    }
    case 'open_inner': {
      try {
        openInner(parseWire(bytesOf(e, 'wire')), bytesOf(e, 'key'));
        return 'ok';
      } catch (err) {
        if (err instanceof OpenError) return err.code;
        throw err;
      }
    }
    case 'ed25519_verify':
      return strictAccepts(bytesOf(e, 'pk'), bytesOf(e, 'msg'), bytesOf(e, 'sig'))
        ? 'accept'
        : 'reject';
    case 'welcome_roster': {
      try {
        parseWelcomeRoster(bytesOf(e, 'roster'), bytesOf(e, 'inviter_fp'));
        return 'ok';
      } catch (err) {
        return decodeFailure(err);
      }
    }
    case 'open_welcome': {
      try {
        openWelcome({
          kemSk: bytesOf(e, 'kem_sk'),
          sk: bytesOf(e, 'sk'),
          welcome: bytesOf(e, 'welcome'),
          welcomeSig: bytesOf(e, 'welcome_sig'),
          coupleId: bytesOf(e, 'couple_id'),
          pairId: bytesOf(e, 'pair_id'),
          inviterId: bytesOf(e, 'inviter_id'),
          inviterFp: bytesOf(e, 'inviter_fp'),
          drJoiner: bytesOf(e, 'dr_joiner'),
          joinHash: bytesOf(e, 'join_hash'),
        });
        return 'ok';
      } catch (err) {
        if (err instanceof WelcomeError) return err.code;
        throw err;
      }
    }
    case 'verify_join': {
      try {
        verifyJoin({
          fields: {
            coupleId: bytesOf(e, 'couple_id'),
            pairId: bytesOf(e, 'pair_id'),
            drJoiner: bytesOf(e, 'dr_joiner'),
            nameNonce: bytesOf(e, 'name_nonce'),
            nameCt: bytesOf(e, 'name_ct'),
            mac: bytesOf(e, 'mac'),
            sigJoin: bytesOf(e, 'sig_join'),
          },
          mk: bytesOf(e, 'mk'),
          s: bytesOf(e, 's'),
          coupleId: bytesOf(e, 'inviter_couple_id'),
          nowMs: BigInt(str(e, 'now_ms')),
          qrExpiresAtMs: BigInt(str(e, 'qr_expires_at_ms')),
        });
        return 'ok';
      } catch (err) {
        if (err instanceof JoinError) return err.code;
        throw err;
      }
    }
    case 'inviter_join': {
      const lockHash = e['lock_join_hash'];
      const state: InviterState = {
        phase: str(e, 'phase') as InviterPhase,
        ...(typeof lockHash === 'string'
          ? { lock: { joinHash: x(lockHash), joinerFp: bytesOf(e, 'lock_joiner_fp') } }
          : {}),
      };
      const r = inviterOnJoin(state, {
        valid: boolOf(e, 'join_valid'),
        joinHash: bytesOf(e, 'join_hash'),
        joinerFp: bytesOf(e, 'joiner_fp'),
      });
      must(r.state.phase === str(e, 'expect_phase'), `${e.id}: phase after the join`);
      return r.outcome;
    }
    case 'inviter_restart': {
      const state: InviterState = { phase: str(e, 'phase') as InviterPhase };
      const r = inviterOnRestart(state);
      must(r.state.phase === str(e, 'expect_phase'), `${e.id}: phase after the restart`);
      return r.outcome;
    }
    case 'verify_confirm':
      return verifyConfirm({
        confirmKey: bytesOf(e, 'confirm_key'),
        coupleId: bytesOf(e, 'couple_id'),
        pairId: bytesOf(e, 'pair_id'),
        joinHash: bytesOf(e, 'join_hash'),
        welcomeBlob: bytesOf(e, 'welcome'),
        confirm: bytesOf(e, 'confirm'),
      })
        ? 'confirm_ok'
        : 'confirm_mismatch';
  }
}

// ---- build everything ----

export function build(): Doc {
  const parties = {
    creator: makeParty('creator', I.creator),
    joiner: makeParty('joiner', I.joiner),
    third: makeParty('third', I.third),
  };
  const A = parties.creator;
  const B = parties.joiner;
  const C = parties.third;

  const coupleNonce = x(I.couple_nonce);
  const cid = coupleIdOf(coupleNonce);
  const cidOther = coupleIdOf(x(I.couple_nonce_other));
  const ck = x(I.ck_1);
  const ckOther = x(I.ck_1_other);
  const s = x(I.s);
  const sOther = x(I.s_other);
  const origin = originOf(I.relay_host);

  const vectors: Section = {};
  const add = (id: string, fields: Record<string, Uint8Array | string | boolean>): void => {
    must(vectors[id] === undefined, `duplicate vector id ${id}`);
    const out: Fields = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = v instanceof Uint8Array ? h(v) : v;
    }
    vectors[id] = out;
  };

  // ---- identifiers, records, rosters ----

  add('origin', { host_text: I.relay_host, origin });
  add('id.couple', { couple_nonce: coupleNonce, couple_id: cid });
  add('id.couple_other', {
    couple_nonce: x(I.couple_nonce_other),
    couple_id: cidOther,
  });
  for (const p of [A, B, C]) {
    add(`id.device.${p.name}`, { sign_seed: p.signSk, sign_pk: p.signPk, device_id: p.id });
    add(`dr.${p.name}`, {
      slot: u8(p.slot),
      device_id: p.id,
      sign_pk: p.signPk,
      kem_pk: p.kemPk,
      dr: p.dr,
      fp: p.fp,
    });
  }

  const welcomeRosterBytes = encodeRoster([entryOf(A, 0)]);
  const twoRosterBytes = encodeRoster([entryOf(A, 0), entryOf(B, 1)]);
  const entryBytes = (p: Party, authority: 0 | 1): Uint8Array =>
    concat(p.dr, u8(0), u64(0n), u8(authority));
  add('roster.welcome', { entry: entryBytes(A, 0), roster: welcomeRosterBytes });
  add('roster.two_devices', {
    entry_creator: entryBytes(A, 0),
    entry_joiner: entryBytes(B, 1),
    roster: twoRosterBytes,
  });

  const pairing = derivePairing(s, cid);
  const welcomeName = utf8ToBytes(A.displayName);
  const confirmingKey = confirmKey(ck, cid);

  // The stated anchors are the spec's numbers; the measured ones come from the builders.
  const qrProbe = encodeQr({ relayId: RELAY_ID, coupleId: cid, s, inviterFp: A.fp });
  const welcomePtEmptyName = welcomePt({
    epoch: EPOCH,
    ck,
    coupleNonce,
    inviterName: '',
    roster: welcomeRosterBytes,
  });
  add('anchor.lengths', {
    hdr: u16(47),
    dr: u16(1265),
    roster_entry: u16(1275),
    welcome_roster: u16(1278),
    welcome_pt_fixed: u16(WELCOME_PT_FIXED),
    qr: u16(84),
    measured_hdr: u16(HDR_LEN),
    measured_dr: u16(A.dr.length),
    measured_roster_entry: u16(entryBytes(A, 0).length),
    measured_welcome_roster: u16(welcomeRosterBytes.length),
    measured_welcome_pt_fixed: u16(welcomePtEmptyName.length),
    measured_qr: u16(qrProbe.length),
  });
  must(DR_LEN === A.dr.length, 'DR_LEN');
  must(ROSTER_ENTRY_LEN === entryBytes(A, 0).length, 'ROSTER_ENTRY_LEN');
  must(WELCOME_ROSTER_LEN === welcomeRosterBytes.length, 'WELCOME_ROSTER_LEN');
  must(QR_LEN === qrProbe.length, 'QR_LEN');

  // ---- HybridSeal, standalone ----

  const hs = I.hybrid_standalone;
  const hsSeed = draftVectors[hs.xwing_draft_index];
  must(hsSeed !== undefined, 'hybrid_standalone draft vector exists');
  const hsKem = ml_kem768_x25519.keygen(x((hsSeed as { seed: string }).seed));
  const hsExtra = x(hs.extra);
  const hsAad = x(hs.aad);
  const hsNonce = x(hs.nonce);
  const hsPt = x(hs.pt);
  const hsMsgRand = x(hs.msg_rand);
  const hsSealed = hybridSeal({
    kemPk: hsKem.publicKey,
    extra: hsExtra,
    aad: hsAad,
    pt: hsPt,
    msgRand: hsMsgRand,
    nonce: hsNonce,
  });
  const hsEncaps = ml_kem768_x25519.encapsulate(hsKem.publicKey, hsMsgRand);
  const hsKey = kdf(concat(hsEncaps.sharedSecret, hsExtra), NO_SALT, 'hseal', sha256(hsAad), 32);

  // ---- KDF, one vector per label ----

  const kdfVec = (
    id: string,
    ikm: Uint8Array,
    label: string,
    ctx: Uint8Array,
    n: number,
  ): Uint8Array => {
    const out = kdf(ikm, NO_SALT, label, ctx, n);
    add(id, {
      ikm,
      salt: NO_SALT,
      label_text: label,
      ctx,
      n: u8(n),
      info: concat(z(label), ctx),
      out,
    });
    return out;
  };
  same(kdfVec('kdf.pair-join', s, 'pair-join', cid, 32), pairing.jt, 'jt');
  same(kdfVec('kdf.pair-seal', s, 'pair-seal', cid, 32), pairing.sk, 'sk');
  same(kdfVec('kdf.pair-name', s, 'pair-name', cid, 32), pairing.kn, 'kn');
  same(kdfVec('kdf.pair-mac', s, 'pair-mac', cid, 32), pairing.mk, 'mk');
  same(kdfVec('kdf.pair-id', s, 'pair-id', cid, 16), pairing.pairId, 'pair_id');
  same(kdfVec('kdf.pair-confirm', ck, 'pair-confirm', cid, 32), confirmingKey, 'confirm_key');
  same(
    kdfVec('kdf.hseal', concat(hsEncaps.sharedSecret, hsExtra), 'hseal', sha256(hsAad), 32),
    hsKey,
    'hseal key',
  );
  const hItems = I.h_list_items.map(x);
  add('kdf.h_list', {
    item1: hItems[0] as Uint8Array,
    item2: hItems[1] as Uint8Array,
    out: hList(hItems),
  });

  // ---- sealed operations ----

  for (const spec of I.ops) {
    const author = spec.author === 'creator' ? A : B;
    const counter = BigInt(spec.counter);
    const hlc = BigInt(spec.hlc);
    const vv: VvEntry[] = spec.vv.map((e) => ({
      deviceId: (e.device === 'creator' ? A : B).id,
      counter: BigInt(e.counter),
    }));
    let payload: Uint8Array;
    if (spec.payload.hex !== undefined) payload = x(spec.payload.hex);
    else if (spec.payload.utf8 !== undefined) payload = utf8ToBytes(spec.payload.utf8);
    else if (spec.payload.utf8_repeat !== undefined) {
      const unit = utf8ToBytes(spec.payload.utf8_repeat.unit);
      const n = spec.payload.utf8_repeat.bytes;
      payload = concat(...Array.from({ length: Math.ceil(n / unit.length) }, () => unit)).slice(
        0,
        n,
      );
    } else if (spec.payload.device_add_for === 'joiner') payload = encodeDeviceAdd(B.record);
    else throw new Error(`op ${spec.id}: unknown payload form`);

    const nonce = x(spec.nonce);
    const wire = sealOp({
      coupleKey: ck,
      signSk: author.signSk,
      coupleId: cid,
      deviceId: author.id,
      counter,
      hlc,
      opType: spec.op_type,
      flags: spec.flags,
      vv,
      payload,
      nonce,
    });
    const w = parseWire(wire);
    const vvBytes = concat(...vv.flatMap((e) => [e.deviceId, u64(e.counter)]));
    const inner = innerBody({
      coupleId: cid,
      deviceId: author.id,
      counter,
      epoch: EPOCH,
      hlc,
      opType: spec.op_type,
      flags: spec.flags,
      vv,
      payload,
    });
    const padded = xchacha20poly1305(ck, w.nonce, aadOp(w.hdrBytes)).decrypt(w.ct);
    same(padded, padTo(inner), `op ${spec.id} padded plaintext`);
    add(`op.${spec.id}`, {
      key: ck,
      author_device_id: author.id,
      counter: u64(counter),
      hlc: u64(hlc),
      op_type: u16(spec.op_type),
      flags: u8(spec.flags),
      vv: vvBytes,
      payload,
      hdr: w.hdrBytes,
      aad_op: aadOp(w.hdrBytes),
      inner,
      padded_plaintext: padded,
      nonce: w.nonce,
      ct: w.ct,
      ct_sha256: sha256(w.ct),
      sig_op_input: sigOpInput(w.hdrBytes, w.nonce, w.ct),
      sig: w.sig,
      wire,
      wire_b64url_text: toB64u(wire),
    });
  }

  add('hybrid.standalone', {
    kem_pk: hsKem.publicKey,
    msg_rand: hsMsgRand,
    kct: hsSealed.slice(0, 1120),
    ss: hsEncaps.sharedSecret,
    extra: hsExtra,
    aad: hsAad,
    aad_sha256: sha256(hsAad),
    key: hsKey,
    nonce: hsNonce,
    pt: hsPt,
    aead: hsSealed.slice(1120 + 24),
    sealed: hsSealed,
  });

  // ---- relay signatures ----

  const createIn = sigCreateInput({
    coupleId: cid,
    coupleNonce,
    dr: A.dr,
    tsMs: BigInt(I.create.ts),
    origin,
  });
  add('sig.create', {
    couple_id: cid,
    couple_nonce: coupleNonce,
    dr: A.dr,
    ts: u64(BigInt(I.create.ts)),
    origin,
    input: createIn,
    sig: ed25519.sign(createIn, A.signSk),
  });
  const httpBody = x(I.http.body);
  const httpIn = sigHttpInput({
    origin,
    method: I.http.method,
    path: I.http.path,
    tsMs: BigInt(I.http.ts),
    body: httpBody,
  });
  add('sig.http', {
    origin,
    method: utf8ToBytes(I.http.method),
    path: utf8ToBytes(I.http.path),
    ts: u64(BigInt(I.http.ts)),
    body: httpBody,
    body_sha256: sha256(httpBody),
    input: httpIn,
    sig: ed25519.sign(httpIn, A.signSk),
  });
  const wsIn = sigWsInput({
    coupleId: cid,
    origin,
    nonce: x(I.ws.nonce),
    deviceId: A.id,
    proto: I.ws.proto,
    epoch: I.ws.epoch,
    since: BigInt(I.ws.since),
  });
  add('sig.ws', {
    couple_id: cid,
    origin,
    nonce: x(I.ws.nonce),
    device_id: A.id,
    proto: u8(I.ws.proto),
    epoch: u32(I.ws.epoch),
    since: u64(BigInt(I.ws.since)),
    input: wsIn,
    sig: ed25519.sign(wsIn, A.signSk),
  });
  const leaveIn = sigLeaveInput(cid, BigInt(I.leave.deleted_at));
  add('sig.leave', {
    couple_id: cid,
    deleted_at: u64(BigInt(I.leave.deleted_at)),
    input: leaveIn,
    sig: ed25519.sign(leaveIn, A.signSk),
  });

  // The leave tombstone (design 6.7). Our couple is `cid` and our roster is the creator
  // and the joiner. Each mutation breaks one rule; `expect_text` is what verifyTombstone
  // must answer. Python recomputes every field and checks the signature itself.
  const leaveAt = BigInt(I.leave.deleted_at);
  const leaveNow = BigInt(I.leave.now_ms);
  must(leaveAt <= leaveNow, 'leave.now_ms is not before leave.deleted_at');
  const tombRoster = [entryOf(A, 0), entryOf(B, 1)];
  const addTomb = (
    id: string,
    t: Tombstone,
    signedInput: Uint8Array,
    expect: string,
    nowMs: bigint = leaveNow,
  ): void => {
    const got = verifyTombstone({ tombstone: t, coupleId: cid, roster: tombRoster, nowMs });
    const outcome = got.ok ? 'ok' : got.reason;
    must(outcome === expect, `${id}: expected ${expect}, the code did ${outcome}`);
    add(id, {
      couple_id: cid,
      now_ms: u64(nowMs),
      t_couple_id: t.coupleId,
      t_deleted_at: u64(t.deletedAtMs),
      t_device_id: t.deviceId,
      t_leave_sig: t.leaveSig,
      input: signedInput,
      expect_text: expect,
    });
  };
  const tombIn = (c: Uint8Array, at: bigint): Uint8Array => sigLeaveInput(c, at);
  const tombOf = (signer: Party, c: Uint8Array, at: bigint): Tombstone => ({
    coupleId: c,
    deletedAtMs: at,
    deviceId: signer.id,
    leaveSig: ed25519.sign(tombIn(c, at), signer.signSk),
  });
  const validTomb = tombOf(A, cid, leaveAt);
  addTomb('tombstone.valid', validTomb, tombIn(cid, leaveAt), 'ok');
  const boundAt = leaveNow + TOMBSTONE_SKEW_MS;
  addTomb('tombstone.at_skew_bound', tombOf(A, cid, boundAt), tombIn(cid, boundAt), 'ok');
  addTomb(
    'tombstone.malformed',
    { ...validTomb, leaveSig: validTomb.leaveSig.slice(0, 63) },
    tombIn(cid, leaveAt),
    'malformed',
  );
  addTomb(
    'tombstone.wrong_couple',
    tombOf(A, cidOther, leaveAt),
    tombIn(cidOther, leaveAt),
    'wrong_couple',
  );
  addTomb(
    'tombstone.unknown_device',
    tombOf(C, cid, leaveAt),
    tombIn(cid, leaveAt),
    'unknown_device',
  );
  addTomb(
    'tombstone.bad_signature',
    { ...validTomb, leaveSig: flipBit(validTomb.leaveSig, 0) },
    tombIn(cid, leaveAt),
    'bad_signature',
  );
  const futureAt = boundAt + 1n;
  addTomb(
    'tombstone.from_the_future',
    tombOf(A, cid, futureAt),
    tombIn(cid, futureAt),
    'from_the_future',
  );

  // ---- pairing ----

  add('pair.derive', {
    s,
    couple_id: cid,
    jt: pairing.jt,
    sk: pairing.sk,
    kn: pairing.kn,
    mk: pairing.mk,
    pair_id: pairing.pairId,
  });
  add('pair.verifier', { jt: pairing.jt, verifier: verifierOf(pairing.jt) });
  add('pair.qr', {
    couple_id: cid,
    s,
    inviter_fp: A.fp,
    qr: qrProbe,
    qr_b64url_text: toB64u(qrProbe),
  });

  const nameNonce = x(I.pairing.name_nonce);
  const nameCt = sealName({
    kn: pairing.kn,
    nameNonce,
    coupleId: cid,
    deviceId: B.id,
    displayName: B.displayName,
    deviceModel: B.deviceModel,
  });
  add('pair.name', {
    kn: pairing.kn,
    name_nonce: nameNonce,
    aad_name: aadName(cid, B.id),
    name_pt: namePt(B.displayName, B.deviceModel),
    name_ct: nameCt,
  });

  const join = makeJoin(B, {
    pairId: pairing.pairId,
    coupleId: cid,
    mk: pairing.mk,
    nameCt,
    nameNonce,
  });
  const joinBody = concat(cid, pairing.pairId, B.dr, nameNonce, len32(nameCt));
  const joinMacIn = concat(z('join-mac'), joinBody);
  same(hmac(nobleSha256, pairing.mk, joinMacIn), join.mac, 'JOIN_MAC');
  const joinHashIn = concat(z('join-hash'), joinBody, join.mac, join.sigJoin);
  same(sha256(joinHashIn), join.hash, 'JOIN_HASH');
  add('pair.join', {
    pair_id: pairing.pairId,
    dr_joiner: B.dr,
    name_nonce: nameNonce,
    name_ct: nameCt,
    mk: pairing.mk,
    join_mac_input: joinMacIn,
    mac: join.mac,
    sig_join_input: sigJoinInput(join.fields),
    sig_join: join.sigJoin,
    join_hash_input: joinHashIn,
    join_hash: join.hash,
  });

  const welcomeNonce = x(I.pairing.welcome_nonce);
  const welcomeMsgRand = x(I.pairing.welcome_msg_rand);
  const { welcome, welcomeSig } = sealWelcome({
    drJoiner: B.dr,
    inviterDr: A.dr,
    inviterSignSk: A.signSk,
    sk: pairing.sk,
    coupleId: cid,
    pairId: pairing.pairId,
    joinHash: join.hash,
    epoch: EPOCH,
    ck,
    coupleNonce,
    inviterName: A.displayName,
    msgRand: welcomeMsgRand,
    nonce: welcomeNonce,
  });
  const welcomeHash = sha256(welcome);
  const welcomePtBytes = welcomePt({
    epoch: EPOCH,
    ck,
    coupleNonce,
    inviterName: A.displayName,
    roster: welcomeRosterBytes,
  });
  must(welcomePtBytes.length === WELCOME_PT_FIXED + welcomeName.length, 'WELCOME_PT length');
  const welcomeEncaps = ml_kem768_x25519.encapsulate(B.kemPk, welcomeMsgRand);
  const welcomeAad = aadWelcome({
    coupleId: cid,
    pairId: pairing.pairId,
    inviterId: A.id,
    joinerId: B.id,
    joinerFp: B.fp,
  });
  add('pair.welcome', {
    epoch: u32(EPOCH),
    ck,
    couple_nonce: coupleNonce,
    inviter_name: welcomeName,
    roster: welcomeRosterBytes,
    welcome_pt: welcomePtBytes,
    aad_welcome: welcomeAad,
    kem_pk_joiner: B.kemPk,
    msg_rand: welcomeMsgRand,
    kct: welcome.slice(0, 1120),
    ss: welcomeEncaps.sharedSecret,
    sk: pairing.sk,
    key: kdf(
      concat(welcomeEncaps.sharedSecret, pairing.sk),
      NO_SALT,
      'hseal',
      sha256(welcomeAad),
      32,
    ),
    nonce: welcomeNonce,
    welcome,
    welcome_sha256: welcomeHash,
  });
  const sigWelcomeIn = sigWelcomeInput({
    coupleId: cid,
    pairId: pairing.pairId,
    inviterFp: A.fp,
    joinerFp: B.fp,
    joinHash: join.hash,
    welcomeBlob: welcome,
  });
  must(ed25519.verify(welcomeSig, sigWelcomeIn, A.signPk, { zip215: false }), 'welcome_sig');
  add('pair.sig_welcome', {
    fp_inviter: A.fp,
    fp_joiner: B.fp,
    join_hash: join.hash,
    welcome_sha256: welcomeHash,
    input: sigWelcomeIn,
    sig: welcomeSig,
  });
  const confirmIn = concat(z('pair-confirm-mac'), cid, pairing.pairId, join.hash, welcomeHash);
  const confirm = confirmMac({
    confirmKey: confirmingKey,
    coupleId: cid,
    pairId: pairing.pairId,
    joinHash: join.hash,
    welcomeBlob: welcome,
  });
  same(hmac(nobleSha256, confirmingKey, confirmIn), confirm, 'CONFIRM');
  add('pair.confirm', { confirm_key: confirmingKey, input: confirmIn, confirm });

  // ---- Ed25519 acceptance cases ----

  const edMsg = x(I.ed25519.message);
  const ed: Section = {};
  const addEd = (id: string, pk: Uint8Array, sig: Uint8Array, informational = false): void => {
    ed[id] = {
      pk: h(pk),
      msg: h(edMsg),
      sig: h(sig),
      accept: h(u8(strictAccepts(pk, edMsg, sig) ? 1 : 0)),
      ...(informational ? { informational: true } : {}),
    };
  };
  const goodSig = ed25519.sign(edMsg, A.signSk);
  addEd('ed25519.valid', A.signPk, goodSig);
  const sGeL = sigWithSPlusL(goodSig);
  addEd('ed25519.s_ge_l', A.signPk, sGeL);
  const rScalar = fromBe(x(I.ed25519.r_scalar)) % L25519;
  const aNonCanonicalSig = concat(ed25519.Point.BASE.multiply(rScalar).toBytes(), leBytes(rScalar));
  addEd('ed25519.a_noncanonical', ID_NONCANONICAL, aNonCanonicalSig);
  const rNonCanonicalSig = sigWithIdentityR(A.signSk, edMsg, ID_NONCANONICAL);
  addEd('ed25519.r_noncanonical', A.signPk, rNonCanonicalSig);
  addEd(
    'ed25519.small_order_identity',
    ID_CANONICAL,
    concat(ID_CANONICAL, new Uint8Array(32)),
    true,
  );

  // ---- negatives ----

  const negative_setups: Record<string, Setup> = {};
  const negatives: Negative[] = [];
  const addNeg = (n: Negative): void => {
    must(!negatives.some((o) => o.id === n.id), `duplicate negative id ${n.id}`);
    negatives.push(n);
  };

  const setupOf = (description: string, roster: RosterEntry[], known: number[]): Setup => ({
    description,
    couple_id: h(cid),
    self_device_id: h(B.id),
    roster: roster.map((r) => ({
      dr: h(encodeDR(r.dr)),
      status: r.status,
      final_counter: r.finalCounter.toString(),
      authority: r.authority,
    })),
    couple_key: h(ck),
    now_ms: NOW_MS.toString(),
    highest_sent_counter: HIGHEST_SENT.toString(),
    known_op_types: known,
  });
  negative_setups['recv.paired'] = setupOf(
    'The joiner as receiver after pairing: roster is the creator (slot 0) and the joiner (slot 1), key CK_1, op type 0x0100 known, our highest sent counter 5.',
    [entryOf(A, 0), entryOf(B, 1)],
    [DATA_TYPE],
  );
  negative_setups['recv.welcome_roster'] = setupOf(
    'The joiner as receiver straight after the welcome: the roster is only the creator, slot 1 is free.',
    [entryOf(A, 0)],
    [DATA_TYPE],
  );

  const DEFAULT_PAYLOAD = utf8ToBytes('{"op":"idea.add","id":"n1"}');
  const sealNeg = (o: {
    label: string;
    counter: bigint;
    author?: Party;
    opType?: number;
    flags?: number;
    vv?: VvEntry[];
    payload?: Uint8Array;
    key?: Uint8Array;
    coupleId?: Uint8Array;
  }): Uint8Array => {
    const a = o.author ?? A;
    return sealOp({
      coupleKey: o.key ?? ck,
      signSk: a.signSk,
      coupleId: o.coupleId ?? cid,
      deviceId: a.id,
      counter: o.counter,
      hlc: HLC_NOW,
      opType: o.opType ?? DATA_TYPE,
      flags: o.flags ?? 0,
      vv: o.vv ?? [],
      payload: o.payload ?? DEFAULT_PAYLOAD,
      nonce: negNonce(o.label),
    });
  };
  const baseHdr = (counter: bigint, over: Partial<Hdr> = {}): Hdr => ({
    v: 1,
    kind: 1,
    coupleId: cid,
    keyClass: 0,
    epoch: 1,
    deviceId: A.id,
    counter,
    ...over,
  });
  const baseInner = (counter: bigint, over: Partial<Inner> = {}): Inner => ({
    coupleId: cid,
    deviceId: A.id,
    counter,
    epoch: 1,
    hlc: HLC_NOW,
    opType: DATA_TYPE,
    flags: 0,
    vv: [],
    payload: DEFAULT_PAYLOAD,
    ...over,
  });
  const receiveNeg = (
    id: string,
    description: string,
    wire: Uint8Array,
    expect: string,
    over: { setup?: string; prelude?: Uint8Array[] } = {},
  ): void =>
    addNeg({
      id,
      description,
      kind: 'receive',
      setup: over.setup ?? 'recv.paired',
      prelude: (over.prelude ?? []).map(h),
      wire: h(wire),
      expect,
    });
  const openNeg = (
    id: string,
    description: string,
    wire: Uint8Array,
    key: Uint8Array,
    expect: string,
  ): void => addNeg({ id, description, kind: 'open_inner', wire: h(wire), key: h(key), expect });

  // Each of the 47 header bytes flipped in turn (low bit), under the original signature.
  const base1 = sealNeg({ label: 'base-1', counter: 1n });
  const hdrFlipExpect = (at: number): string => {
    if (at === 0) return 'update_required:version';
    if (at === 1) return 'update_required:kind';
    if (at <= 17) return 'rejected:wrong_couple';
    if (at <= 22) return 'dropped_bad_sig';
    if (at <= 38) return 'rejected:unknown_device';
    return 'dropped_bad_sig';
  };
  const hdrField = (at: number): string => {
    if (at === 0) return 'v';
    if (at === 1) return 'kind';
    if (at <= 17) return 'couple_id';
    if (at === 18) return 'key_class';
    if (at <= 22) return 'epoch';
    if (at <= 38) return 'device_id';
    return 'counter';
  };
  for (let at = 0; at < HDR_LEN; at++) {
    receiveNeg(
      `hdr.flip.${String(at).padStart(2, '0')}`,
      `Header byte ${at} (${hdrField(at)}) has its low bit flipped; the signature and ciphertext are the original.`,
      flipBit(base1, at),
      hdrFlipExpect(at),
    );
  }

  // AEAD: wrong AAD, wrong key.
  openNeg(
    'aead.wrong_aad',
    'Sealed with the AAD of a header whose counter is 2 but carried under a header with counter 1; signature valid.',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n),
      inner: baseInner(1n),
      key: ck,
      nonce: negNonce('wrong-aad'),
      aadHdr: encodeHdr(baseHdr(2n)),
    }),
    ck,
    'aead',
  );
  openNeg(
    'aead.wrong_key',
    'A good op opened with CK_1 of another couple.',
    base1,
    ckOther,
    'aead',
  );
  negative_setups['recv.paired_wrong_key'] = {
    ...(negative_setups['recv.paired'] as Setup),
    description: 'Like recv.paired but the receiver holds the CK_1 of another couple.',
    couple_key: h(ckOther),
  };
  receiveNeg(
    'receive.aead_failure_consumes_counter',
    'The receiver holds the wrong key: the next-in-line op fails to open and its counter is consumed.',
    base1,
    'consumed_bad_item:aead',
    { setup: 'recv.paired_wrong_key' },
  );

  // Duplicates and gaps.
  const base1Other = sealNeg({
    label: 'base-1-other',
    counter: 1n,
    payload: utf8ToBytes('{"op":"idea.add","id":"n2"}'),
  });
  receiveNeg(
    'dup.identical',
    'Counter 1 is applied, then the same bytes arrive again.',
    base1,
    'duplicate',
    { prelude: [base1] },
  );
  receiveNeg(
    'dup.different',
    'Counter 1 is applied, then a different ciphertext for the same (device, counter): equivocation.',
    base1Other,
    'equivocation',
    { prelude: [base1] },
  );
  receiveNeg(
    'gap',
    'Counter 3 arrives with nothing applied: buffered unopened.',
    sealNeg({ label: 'gap-3', counter: 3n }),
    'gap',
  );

  // Swapped device_id and cross-couple.
  const swapped = base1.slice();
  swapped.set(B.id, 23);
  receiveNeg(
    'device_id.swapped',
    "The header device_id is replaced by the joiner's; the signature is the creator's.",
    swapped,
    'dropped_bad_sig',
  );
  receiveNeg(
    'couple.cross',
    "A well-formed op of another couple (its couple_id, its CK_1) reaches this couple's receiver.",
    sealNeg({ label: 'cross-couple', counter: 1n, key: ckOther, coupleId: cidOther }),
    'rejected:wrong_couple',
  );

  // Signature canonicality at the op level.
  const base1Parsed = parseWire(base1);
  const base1Msg = sigOpInput(base1Parsed.hdrBytes, base1Parsed.nonce, base1Parsed.ct);
  const withSig = (wire: Uint8Array, sig: Uint8Array): Uint8Array =>
    concat(wire.slice(0, wire.length - 64), sig);
  receiveNeg(
    'op.sig.s_ge_l',
    'The creator signature with S replaced by S + L (same value mod L).',
    withSig(base1, sigWithSPlusL(base1Parsed.sig)),
    'dropped_bad_sig',
  );
  receiveNeg(
    'op.sig.r_noncanonical',
    'R is the identity written with y = p + 1 and S = k * a mod L: valid for the equation, rejected for the encoding.',
    withSig(base1, sigWithIdentityR(A.signSk, base1Msg, ID_NONCANONICAL)),
    'dropped_bad_sig',
  );
  const edNeg = (id: string, description: string, pk: Uint8Array, sig: Uint8Array): void =>
    addNeg({
      id,
      description,
      kind: 'ed25519_verify',
      pk: h(pk),
      msg: h(edMsg),
      sig: h(sig),
      expect: 'reject',
    });
  edNeg('ed25519.s_ge_l', 'Honest key and R, S replaced by S + L.', A.signPk, sGeL);
  edNeg(
    'ed25519.a_noncanonical',
    'A is the identity written with y = p + 1. noble with zip215: false rejects it (and also rejects the canonical twin as small-order).',
    ID_NONCANONICAL,
    aNonCanonicalSig,
  );
  edNeg(
    'ed25519.r_noncanonical',
    'R is the identity written with y = p + 1; the canonical twin verifies.',
    A.signPk,
    rNonCanonicalSig,
  );

  // Padding and inner fields.
  openNeg(
    'padding.nonzero',
    'The last padding byte is 0x01; everything else is valid and signed.',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n),
      inner: baseInner(1n),
      key: ck,
      nonce: negNonce('padding'),
      tamperPadded: (p) => {
        p[p.length - 1] = 1;
      },
    }),
    ck,
    'padding',
  );
  const innerCases: [string, string, Partial<Inner>][] = [
    ['inner.couple_id', 'inner couple_id is another couple', { coupleId: cidOther }],
    ['inner.device_id', "inner device_id is the joiner's", { deviceId: B.id }],
    ['inner.counter', 'inner counter is 2 under header counter 1', { counter: 2n }],
    ['inner.epoch', 'inner epoch is 2 under header epoch 1', { epoch: 2 }],
  ];
  for (const [id, what, over] of innerCases) {
    openNeg(
      id,
      `A validly signed op whose ${what}.`,
      rawSeal({
        signer: A,
        hdr: baseHdr(1n),
        inner: baseInner(1n, over),
        key: ck,
        nonce: negNonce(id),
      }),
      ck,
      'inner_mismatch',
    );
  }
  receiveNeg(
    'receive.inner_mismatch_consumes_counter',
    'A validly signed op with an inner counter that disagrees with the header: counter consumed, nothing applied.',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n),
      inner: baseInner(1n, { counter: 2n }),
      key: ck,
      nonce: negNonce('inner.counter'),
    }),
    'consumed_bad_item:inner_mismatch',
  );
  receiveNeg(
    'receive.padding_consumes_counter',
    'A validly signed op with a non-zero padding byte: counter consumed, nothing applied.',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n),
      inner: baseInner(1n),
      key: ck,
      nonce: negNonce('padding'),
      tamperPadded: (p) => {
        p[p.length - 1] = 1;
      },
    }),
    'consumed_bad_item:padding',
  );

  // Versions, kinds, types, reserved fields.
  receiveNeg(
    'v.unknown',
    'A validly signed op whose header v is 2.',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n, { v: 2 }),
      inner: baseInner(1n),
      key: ck,
      nonce: negNonce('v2'),
    }),
    'update_required:version',
  );
  receiveNeg(
    'kind.unknown',
    'A validly signed op whose header kind is 2 (reserved for 1b).',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n, { kind: 2 }),
      inner: baseInner(1n),
      key: ck,
      nonce: negNonce('kind2'),
    }),
    'update_required:kind',
  );
  receiveNeg(
    'op_type.unknown_no_critical',
    'Unknown data type 0x0150 with CRITICAL clear: skipped, counter consumed.',
    sealNeg({ label: 'unknown-data', counter: 1n, opType: 0x0150 }),
    'skipped_unknown_type',
  );
  receiveNeg(
    'op_type.unknown_critical',
    'Unknown data type 0x0150 with CRITICAL set: the author stream stops.',
    sealNeg({ label: 'unknown-critical', counter: 1n, opType: 0x0150, flags: FLAG_CRITICAL }),
    'update_required:unknown_critical_type',
  );
  receiveNeg(
    'op_type.unknown_system',
    'Unknown system type 0x0002 with CRITICAL clear: unknown system ops always stop the stream.',
    sealNeg({ label: 'unknown-system', counter: 1n, opType: 0x0002 }),
    'update_required:unknown_critical_type',
  );
  receiveNeg(
    'key_class.1',
    'A validly signed op with key_class 1 (reserved for 1b).',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n, { keyClass: 1 }),
      inner: baseInner(1n),
      key: ck,
      nonce: negNonce('key-class-1'),
    }),
    'update_required:key_class',
  );
  receiveNeg(
    'epoch.2',
    'A validly signed op with epoch 2 (reserved for 1b).',
    rawSeal({
      signer: A,
      hdr: baseHdr(1n, { epoch: 2 }),
      inner: baseInner(1n, { epoch: 2 }),
      key: ck,
      nonce: negNonce('epoch-2'),
    }),
    'update_required:epoch',
  );
  receiveNeg(
    'vv.ahead',
    'The op claims to have seen joiner counter 6 but the receiver (the joiner) has only sent 5.',
    sealNeg({
      label: 'vv-ahead',
      counter: 1n,
      vv: [{ deviceId: B.id, counter: HIGHEST_SENT + 1n }],
    }),
    'consumed_bad_item:vv_ahead',
  );

  // Wire structure.
  const wireNeg = (id: string, description: string, wire: Uint8Array, expect: string): void =>
    addNeg({ id, description, kind: 'parse_wire', wire: h(wire), expect });
  wireNeg(
    'wire.len32_mismatch',
    'LEN32(ct) says one more byte than the buffer holds.',
    (() => {
      const w = base1.slice();
      w[HDR_LEN + 24 + 3] = (w[HDR_LEN + 24 + 3] as number) + 1;
      return w;
    })(),
    'decode_error:LEN32(ct) disagrees with the buffer',
  );
  wireNeg(
    'wire.truncated',
    'The last byte of the signature is missing.',
    base1.slice(0, base1.length - 1),
    'decode_error:LEN32(ct) disagrees with the buffer',
  );
  wireNeg(
    'wire.trailing_byte',
    'One byte after the signature.',
    concat(base1, u8(0)),
    'decode_error:LEN32(ct) disagrees with the buffer',
  );

  // device_add into an occupied slot (and from the same slot).
  const deviceAddFor = (label: string, counter: bigint, who: Party): Uint8Array =>
    sealNeg({
      label,
      counter,
      opType: 1,
      flags: FLAG_CRITICAL,
      payload: encodeDeviceAdd(who.record),
    });
  const pairedAdd = x((vectors['op.device-add'] as Fields)['wire'] as string);
  receiveNeg(
    'device_add.occupied',
    'The joiner is added by device_add 1; a second device_add for another slot 1 device (the third) arrives at counter 2.',
    deviceAddFor('device-add-third', 2n, C),
    'consumed_bad_item:occupied',
    { setup: 'recv.welcome_roster', prelude: [pairedAdd] },
  );
  const sameSlotDevice = makeParty('same_slot', { ...I.third, slot: 0 });
  receiveNeg(
    'device_add.same_slot',
    'The creator (slot 0) adds another slot 0 device: a device_add must come from the other slot.',
    deviceAddFor('device-add-same-slot', 1n, sameSlotDevice),
    'consumed_bad_item:same_slot',
    { setup: 'recv.welcome_roster' },
  );

  // Welcome roster rules, on the roster bytes alone.
  const rosterNeg = (id: string, description: string, roster: Uint8Array, expect: string): void =>
    addNeg({
      id,
      description,
      kind: 'welcome_roster',
      roster: h(roster),
      inviter_fp: h(A.fp),
      expect,
    });
  const rosterVariants = welcomeRosterVariants(A, B, C);
  for (const v of rosterVariants) {
    rosterNeg(
      `welcome_roster.${v.id}`,
      `A welcome roster that is not exactly the inviter entry: ${v.what}.`,
      v.bytes,
      v.parseExpect,
    );
  }

  // The same variants inside a real, signed welcome.
  const jh = join.hash;
  const welcomeNeg = (
    id: string,
    description: string,
    blob: { welcome: Uint8Array; welcomeSig: Uint8Array },
    expect: string,
    over: {
      pairId?: Uint8Array;
      inviterId?: Uint8Array;
      inviterFp?: Uint8Array;
      joinHash?: Uint8Array;
    } = {},
  ): void =>
    addNeg({
      id,
      description,
      kind: 'open_welcome',
      kem_sk: h(B.kemSk),
      sk: h(pairing.sk),
      welcome: h(blob.welcome),
      welcome_sig: h(blob.welcomeSig),
      couple_id: h(cid),
      pair_id: h(over.pairId ?? pairing.pairId),
      inviter_id: h(over.inviterId ?? A.id),
      inviter_fp: h(over.inviterFp ?? A.fp),
      dr_joiner: h(B.dr),
      join_hash: h(over.joinHash ?? jh),
      expect,
    });
  const makeWelcome = (o: {
    label: string;
    roster?: Uint8Array;
    epoch?: number;
    aadJoiner?: Party;
    sigJoinerFp?: Uint8Array;
    sigJoinHash?: Uint8Array;
  }): { welcome: Uint8Array; welcomeSig: Uint8Array } => {
    const aadJoiner = o.aadJoiner ?? B;
    const pt = welcomePt({
      epoch: o.epoch ?? EPOCH,
      ck,
      coupleNonce,
      inviterName: A.displayName,
      roster: o.roster ?? welcomeRosterBytes,
    });
    const blob = hybridSeal({
      kemPk: B.kemPk,
      extra: pairing.sk,
      aad: aadWelcome({
        coupleId: cid,
        pairId: pairing.pairId,
        inviterId: A.id,
        joinerId: aadJoiner.id,
        joinerFp: aadJoiner.fp,
      }),
      pt,
      msgRand: welcomeMsgRand,
      nonce: welcomeNonce,
    });
    const sig = ed25519.sign(
      sigWelcomeInput({
        coupleId: cid,
        pairId: pairing.pairId,
        inviterFp: A.fp,
        joinerFp: o.sigJoinerFp ?? B.fp,
        joinHash: o.sigJoinHash ?? jh,
        welcomeBlob: blob,
      }),
      A.signSk,
    );
    return { welcome: blob, welcomeSig: sig };
  };
  for (const v of rosterVariants) {
    welcomeNeg(
      `welcome.${v.id}`,
      `A signed welcome that opens, with a roster that is not exactly the inviter entry: ${v.what}.`,
      makeWelcome({ label: v.id, roster: v.bytes }),
      v.openExpect,
    );
  }
  const thirdJoin = makeJoin(C, {
    pairId: pairing.pairId,
    coupleId: cid,
    mk: pairing.mk,
    nameCt: sealName({
      kn: pairing.kn,
      nameNonce: negNonce('third-name'),
      coupleId: cid,
      deviceId: C.id,
      displayName: C.displayName,
      deviceModel: C.deviceModel,
    }),
    nameNonce: negNonce('third-name'),
  });
  welcomeNeg(
    'welcome.other_joiner_fp_in_aad',
    "The welcome is sealed to this joiner's KEM key but bound to another joiner's id and FP(DR_joiner).",
    makeWelcome({ label: 'other-joiner', aadJoiner: C, sigJoinerFp: C.fp }),
    'decrypt',
  );
  welcomeNeg(
    'welcome.other_joiner_fp_in_sig',
    'The AAD is right but SIG_WELCOME binds another joiner FP(DR_joiner).',
    makeWelcome({ label: 'other-joiner-sig', sigJoinerFp: C.fp }),
    'welcome_sig',
  );
  welcomeNeg(
    'welcome.other_join_hash',
    'The AAD is right but SIG_WELCOME binds the JOIN_HASH of another join.',
    makeWelcome({ label: 'other-join-hash', sigJoinHash: thirdJoin.hash }),
    'welcome_sig',
  );
  welcomeNeg(
    'welcome.wrong_inviter_id',
    'The joiner rebuilds AAD_WELCOME with an inviter_id that is not the one sealed in: the welcome does not open.',
    makeWelcome({ label: 'honest' }),
    'decrypt',
    { inviterId: B.id },
  );
  welcomeNeg(
    'welcome.wrong_pair_id',
    "The joiner's pair_id is not the one in AAD_WELCOME (derived from another pairing secret).",
    makeWelcome({ label: 'honest' }),
    'decrypt',
    { pairId: derivePairing(sOther, cid).pairId },
  );
  welcomeNeg(
    'welcome.bad_welcome_sig',
    'One bit of welcome_sig is flipped.',
    (() => {
      const w = makeWelcome({ label: 'honest' });
      return { welcome: w.welcome, welcomeSig: flipBit(w.welcomeSig, 0) };
    })(),
    'welcome_sig',
  );
  welcomeNeg(
    'welcome.epoch_2',
    'A signed welcome that opens but carries epoch 2.',
    makeWelcome({ label: 'epoch-2', epoch: 2 }),
    'epoch',
  );
  welcomeNeg(
    'welcome.wrong_join_hash_expected',
    'The joiner expects a different JOIN_HASH than the inviter signed (its own join was not the one accepted).',
    makeWelcome({ label: 'honest' }),
    'welcome_sig',
    { joinHash: thirdJoin.hash },
  );

  // Joins.
  const joinNeg = (
    id: string,
    description: string,
    j: JoinMade,
    expect: string,
    over: { nowMs?: bigint; sigJoin?: Uint8Array; mac?: Uint8Array; coupleId?: Uint8Array } = {},
  ): void =>
    addNeg({
      id,
      description,
      kind: 'verify_join',
      couple_id: h(j.fields.coupleId),
      pair_id: h(j.fields.pairId),
      dr_joiner: h(j.fields.drJoiner),
      name_nonce: h(j.fields.nameNonce),
      name_ct: h(j.fields.nameCt),
      mac: h(over.mac ?? j.mac),
      sig_join: h(over.sigJoin ?? j.sigJoin),
      mk: h(pairing.mk),
      s: h(s),
      inviter_couple_id: h(cid),
      now_ms: (over.nowMs ?? NOW_MS).toString(),
      qr_expires_at_ms: (NOW_MS + QR_TTL_MS).toString(),
      expect,
    });
  const joinPieces = { coupleId: cid, mk: pairing.mk, nameCt, nameNonce };
  joinNeg(
    'join.wrong_pair_id',
    'The join carries pair_id from another pairing secret; its MAC (right mk) and sig_join are valid over it.',
    makeJoin(B, { ...joinPieces, pairId: derivePairing(sOther, cid).pairId }),
    'pair_id',
  );
  joinNeg(
    'join.bad_sig_join',
    'One bit of sig_join is flipped; the MAC does not cover sig_join, so it passes first.',
    join,
    'sig_join',
    { sigJoin: flipBit(join.sigJoin, 0) },
  );
  joinNeg('join.bad_mac', 'One bit of the JOIN_MAC is flipped.', join, 'mac', {
    mac: flipBit(join.mac, 0),
  });
  joinNeg(
    'join.wrong_couple_id',
    'The join names another couple; MAC and sig_join are valid over that.',
    makeJoin(B, { ...joinPieces, pairId: pairing.pairId, coupleId: cidOther }),
    'couple_id',
  );
  joinNeg(
    'join.expired',
    'A valid join arrives after the QR expiry on the inviter clock.',
    join,
    'expired',
    { nowMs: NOW_MS + QR_TTL_MS },
  );
  joinNeg(
    'join.device_id_not_derived',
    "The DR's device_id does not derive from its sign_pk; MAC and sig_join are valid over it.",
    makeJoin(B, {
      ...joinPieces,
      pairId: pairing.pairId,
      dr: encodeDR({ ...B.record, deviceId: A.id }),
    }),
    'device_record',
  );

  // Inviter transitions.
  const lock = { lock_join_hash: h(join.hash), lock_joiner_fp: h(B.fp) };
  const secondJoin = { join_hash: h(thirdJoin.hash), joiner_fp: h(C.fp) };
  const inviterJoinNeg = (
    id: string,
    description: string,
    phase: string,
    withLock: boolean,
    join_valid: boolean,
    j: { join_hash: string; joiner_fp: string },
    expect: string,
    expect_phase: string,
  ): void =>
    addNeg({
      id,
      description,
      kind: 'inviter_join',
      phase,
      ...(withLock ? lock : {}),
      join_valid,
      ...j,
      expect,
      expect_phase,
    });
  inviterJoinNeg(
    'inviter.second_valid_join_locked',
    'The inviter has locked on the first join; a second valid join from another device arrives: alarm and abort.',
    'locked',
    true,
    true,
    secondJoin,
    'alarm_abort',
    'idle',
  );
  inviterJoinNeg(
    'inviter.second_valid_join_allowed',
    'Allow was sent; a second valid join arrives: alarm and abort.',
    'allowed',
    true,
    true,
    secondJoin,
    'alarm_abort',
    'idle',
  );
  inviterJoinNeg(
    'inviter.invalid_join_after_lock',
    'An invalid join after the lock is a notice and the pairing continues.',
    'locked',
    true,
    false,
    secondJoin,
    'notice_continue',
    'locked',
  );
  inviterJoinNeg(
    'inviter.join_in_final',
    'A join after the pairing finished is ignored.',
    'final',
    false,
    true,
    secondJoin,
    'ignored',
    'final',
  );
  inviterJoinNeg(
    'inviter.redelivered_join',
    'The relay re-sends the locked join: ignored, not a second party.',
    'locked',
    true,
    true,
    { join_hash: h(join.hash), joiner_fp: h(B.fp) },
    'ignored',
    'locked',
  );
  const restartNeg = (
    id: string,
    description: string,
    phase: string,
    expect: string,
    expect_phase: string,
  ): void => addNeg({ id, description, kind: 'inviter_restart', phase, expect, expect_phase });
  restartNeg(
    'inviter.restart_without_lock',
    'The app restarts in locked with no persisted lock: abort.',
    'locked',
    'abort',
    'idle',
  );
  restartNeg(
    'inviter.restart_allowed_without_lock',
    'The app restarts after Allow with no persisted lock: discard the space.',
    'allowed',
    'discard_space',
    'idle',
  );

  // CONFIRM.
  const confirmNeg = (
    id: string,
    description: string,
    over: { confirm?: Uint8Array; key?: Uint8Array },
  ): void =>
    addNeg({
      id,
      description,
      kind: 'verify_confirm',
      confirm_key: h(over.key ?? confirmingKey),
      couple_id: h(cid),
      pair_id: h(pairing.pairId),
      join_hash: h(jh),
      welcome: h(welcome),
      confirm: h(over.confirm ?? confirm),
      expect: 'confirm_mismatch',
    });
  confirmNeg('confirm.wrong', 'One bit of CONFIRM is flipped.', { confirm: flipBit(confirm, 0) });
  confirmNeg('confirm.truncated', 'CONFIRM is 31 bytes.', { confirm: confirm.slice(0, 31) });
  confirmNeg('confirm.wrong_key', 'CONFIRM computed under the confirm_key of another CK_1.', {
    confirm: confirmMac({
      confirmKey: confirmKey(ckOther, cid),
      coupleId: cid,
      pairId: pairing.pairId,
      joinHash: jh,
      welcomeBlob: welcome,
    }),
  });

  // The generator checks that every negative it wrote does what it says.
  for (const n of negatives) {
    const got = replay(n, negative_setups);
    must(got === n.expect, `negative ${n.id}: expected ${n.expect}, the code did ${got}`);
  }

  return { schema: SCHEMA, vectors, ed25519: ed, negative_setups, negatives };
}

type JoinMade = { fields: JoinFields; mac: Uint8Array; sigJoin: Uint8Array; hash: Uint8Array };

/** A join request from `p`: MAC under mk, SIG_JOIN under p's key, and its JOIN_HASH. */
function makeJoin(
  p: Party,
  o: {
    pairId: Uint8Array;
    coupleId: Uint8Array;
    mk: Uint8Array;
    nameCt: Uint8Array;
    nameNonce: Uint8Array;
    dr?: Uint8Array;
  },
): JoinMade {
  const fields: JoinFields = {
    coupleId: o.coupleId,
    pairId: o.pairId,
    drJoiner: o.dr ?? p.dr,
    nameNonce: o.nameNonce,
    nameCt: o.nameCt,
  };
  const mac = joinMac(o.mk, fields);
  const sigJoin = ed25519.sign(sigJoinInput(fields), p.signSk);
  const hash = joinHash({ ...fields, mac, sigJoin });
  return { fields, mac, sigJoin, hash };
}

type RosterVariant = {
  id: string;
  what: string;
  bytes: Uint8Array;
  /** Outcome of parseWelcomeRoster with the creator's FP. */
  parseExpect: string;
  /** Outcome of openWelcome on a signed welcome carrying these roster bytes. */
  openExpect: string;
};

/** Every welcome roster the joiner must reject, except the honest one. */
function welcomeRosterVariants(A: Party, B: Party, C: Party): RosterVariant[] {
  const entry = (over: Partial<RosterEntry> = {}): RosterEntry => ({ ...entryOf(A, 0), ...over });
  const DEC = 'decode_error:welcome roster: ';
  const lengthWrong = `${DEC}wrong length`;
  const reg1 = encodeRoster([entry()]);
  reg1[reg1.length - 1] = 1;
  const wrongDeviceId = encodeRoster([entry({ dr: { ...A.record, deviceId: B.id } })]);
  return [
    {
      id: 'count_0',
      what: 'count 0',
      bytes: concat(u16(0), u8(0)),
      parseExpect: lengthWrong,
      openExpect: 'roster',
    },
    {
      id: 'count_2',
      what: 'both devices',
      bytes: encodeRoster([entry(), entryOf(B, 1)]),
      parseExpect: lengthWrong,
      openExpect: 'roster',
    },
    {
      id: 'status_1',
      what: 'inviter status 1 (revoked)',
      bytes: encodeRoster([entry({ status: 1 })]),
      parseExpect: `${DEC}status must be 0`,
      openExpect: 'roster',
    },
    {
      id: 'final_counter_1',
      what: 'final_counter 1',
      bytes: encodeRoster([entry({ finalCounter: 1n })]),
      parseExpect: `${DEC}final_counter must be 0`,
      openExpect: 'roster',
    },
    {
      id: 'authority_1',
      what: 'authority 1',
      bytes: encodeRoster([entry({ authority: 1 })]),
      parseExpect: `${DEC}authority must be 0`,
      openExpect: 'roster',
    },
    {
      id: 'reg_count_1',
      what: 'reg_count 1',
      bytes: reg1,
      parseExpect: `${DEC}reg_count must be 0`,
      openExpect: 'roster',
    },
    {
      id: 'trailing_byte',
      what: 'one trailing byte',
      bytes: concat(encodeRoster([entry()]), u8(0)),
      parseExpect: lengthWrong,
      openExpect: 'roster',
    },
    {
      id: 'truncated',
      what: 'the last byte missing',
      bytes: encodeRoster([entry()]).slice(0, -1),
      parseExpect: lengthWrong,
      openExpect: 'roster',
    },
    {
      id: 'device_id_not_derived',
      what: "the DR's device_id does not derive from its sign_pk",
      bytes: wrongDeviceId,
      parseExpect: 'decode_error:DR: device_id does not match sign_pk',
      openExpect: 'roster',
    },
    {
      id: 'dr_not_inviter_fp',
      what: 'a well-formed entry of another device, so FP(DR) is not inviter_fp',
      bytes: encodeRoster([{ ...entryOf(C, 0) }]),
      parseExpect: `${DEC}fingerprint mismatch`,
      openExpect: 'inviter_fp',
    },
  ];
}
