// Forged welcomes and the hooks that deliver them. The welcome is the one message the relay cannot
// check (it is sealed to B), so B is the verifier and these tests prove B refuses. Each forger
// starts from what a real welcome is made of (the pairing's `sk`, ids and join hash, read from
// A's stored lock) and changes exactly one thing, using core's own sealing functions where it can.
//
// Two ways to deliver a forgery, both modelling a party that is not the relay's honest path:
//   - `replaceDecision`: A's `putDecision` carries the forged welcome instead. The relay stores
//     it as it would any welcome (it checks only sizes), and B's real poll fetches it.
//   - `tamperStatus`: a hostile relay changes what B's poll returns (the inviter_id it reports,
//     or whether the welcome shows at all). The honest answers are kept in `real`.

import {
  aadWelcome,
  coupleIdOf,
  derivePairing,
  decodeDR,
  encodeDR,
  encodeRoster,
  fpOf,
  hybridSeal,
  makeDeviceRecord,
  sealWelcome,
  sealWelcomeUnsigned,
  sigWelcomeInput,
  welcomePt,
  xwingKeypair,
} from '@buridan/core';
import type { DeviceRecord, JoinStatus, PutDecisionRequest } from '@buridan/core';
import { ed25519 } from '@noble/curves/ed25519.js';
import { FakeRandom } from '../../../core/test/sync/fakes';
import type { RelayTransport } from './transport';
import type { Couple } from './scenario';

/** Everything a welcome for the locked join is built from. */
export type WelcomeCtx = {
  coupleId: Uint8Array;
  coupleNonce: Uint8Array;
  pairId: Uint8Array;
  sk: Uint8Array;
  joinHash: Uint8Array;
  /** B's encoded DR (slot 1), from A's stored join. */
  drJoiner: Uint8Array;
  /** A's own DR (slot 0) and signing seed. */
  inviterDr: DeviceRecord;
  inviterSeed: Uint8Array;
};

/** Reads the context from A's stored `locked` (or `allowed`) record. */
export async function welcomeCtx(c: Couple): Promise<WelcomeCtx> {
  const rec = await c.a.store.load();
  if (rec?.role !== 'inviter' || (rec.phase !== 'locked' && rec.phase !== 'allowed')) {
    throw new Error('A must hold a lock');
  }
  const coupleId = coupleIdOf(rec.coupleNonce);
  const p = derivePairing(rec.secretS, coupleId);
  return {
    coupleId,
    coupleNonce: rec.coupleNonce.slice(),
    pairId: p.pairId,
    sk: p.sk,
    joinHash: rec.lock.joinHash.slice(),
    drJoiner: rec.join.drJoiner.slice(),
    inviterDr: c.a.inviterDr(),
    inviterSeed: c.a.keys.signingSeedForTests(),
  };
}

export type Forged = { welcome: Uint8Array; welcomeSig: Uint8Array };

const rand = new FakeRandom(0xf0f0);

/** A device that is not part of the pairing: its record, signing seed and KEM key. */
export function strangerDevice(slot: 0 | 1, seed: number) {
  const r = new FakeRandom(seed);
  const signSeed = r.bytes(32);
  const { kemPk } = xwingKeypair(r.bytes(32));
  const dr = makeDeviceRecord({ slot, signPk: ed25519.getPublicKey(signSeed), kemPk });
  return { dr, signSeed };
}

/**
 * Another pairing's welcome, complete and valid for its own recipient: other couple, other
 * inviter, other joiner, other `s`. It is sealed to a different KEM key, so B cannot open it.
 */
export function welcomeOfAnotherPairing(): Forged {
  const inviter = strangerDevice(0, 0x1001);
  const joiner = strangerDevice(1, 0x1002);
  const nonce = rand.bytes(32);
  const coupleId = coupleIdOf(nonce);
  const p = derivePairing(rand.bytes(32), coupleId);
  return sealWelcome({
    drJoiner: encodeDR(joiner.dr),
    inviterDr: encodeDR(inviter.dr),
    inviterSignSk: inviter.signSeed,
    sk: p.sk,
    coupleId,
    pairId: p.pairId,
    joinHash: rand.bytes(32),
    epoch: 1,
    ck: rand.bytes(32),
    coupleNonce: nonce,
    inviterName: 'Somebody',
    msgRand: rand.bytes(64),
    nonce: rand.bytes(24),
  });
}

/**
 * A welcome whose roster is A's real DR, signed by A, but sealed with an AAD that names another
 * inviter id. B rebuilds the AAD from the `inviter_id` the relay reports; a relay that reports
 * `claimedId` (hostile) makes it decrypt and the roster check then catches the mismatch.
 */
export function welcomeBoundToOtherInviterId(ctx: WelcomeCtx, claimedId: Uint8Array): Forged {
  const joiner = decodeDR(ctx.drJoiner);
  const pt = welcomePt({
    epoch: 1,
    ck: rand.bytes(32),
    coupleNonce: ctx.coupleNonce,
    inviterName: 'Alex',
    roster: encodeRoster([{ dr: ctx.inviterDr, status: 0, finalCounter: 0n, authority: 0 }]),
  });
  const joinerFp = fpOf(ctx.drJoiner);
  const welcome = hybridSeal({
    kemPk: joiner.kemPk,
    extra: ctx.sk,
    aad: aadWelcome({
      coupleId: ctx.coupleId,
      pairId: ctx.pairId,
      inviterId: claimedId,
      joinerId: joiner.deviceId,
      joinerFp,
    }),
    pt,
    msgRand: rand.bytes(64),
    nonce: rand.bytes(24),
  });
  const sig = ed25519.sign(
    sigWelcomeInput({
      coupleId: ctx.coupleId,
      pairId: ctx.pairId,
      inviterFp: fpOf(encodeDR(ctx.inviterDr)),
      joinerFp,
      joinHash: ctx.joinHash,
      welcomeBlob: welcome,
    }),
    ctx.inviterSeed,
  );
  return { welcome, welcomeSig: sig };
}

/**
 * A complete, self-consistent welcome from a different inviter device (its own DR, its own key),
 * sealed to B for B's join. Only the fingerprint B holds from the QR tells it from A's. The
 * relay is made to report this device's id (`inviter.dr.deviceId`) so that B can decrypt it.
 */
export function welcomeFromStrangerInviter(ctx: WelcomeCtx) {
  const inviter = strangerDevice(0, 0x2001);
  const forged = sealWelcome({
    drJoiner: ctx.drJoiner,
    inviterDr: encodeDR(inviter.dr),
    inviterSignSk: inviter.signSeed,
    sk: ctx.sk,
    coupleId: ctx.coupleId,
    pairId: ctx.pairId,
    joinHash: ctx.joinHash,
    epoch: 1,
    ck: rand.bytes(32),
    coupleNonce: ctx.coupleNonce,
    inviterName: 'Alex',
    msgRand: rand.bytes(64),
    nonce: rand.bytes(24),
  });
  return { ...forged, inviterId: inviter.dr.deviceId, inviterDr: inviter.dr };
}

/**
 * A welcome that decrypts and names A, signed by A, but whose signature covers another joiner's
 * fingerprint: the signature was made for a different join.
 */
export function welcomeSignedForAnotherJoiner(ctx: WelcomeCtx): Forged {
  const other = strangerDevice(1, 0x3001);
  const { welcome, sigInput } = sealWelcomeUnsigned({
    drJoiner: ctx.drJoiner,
    inviterDr: encodeDR(ctx.inviterDr),
    sk: ctx.sk,
    coupleId: ctx.coupleId,
    pairId: ctx.pairId,
    joinHash: ctx.joinHash,
    epoch: 1,
    ck: rand.bytes(32),
    coupleNonce: ctx.coupleNonce,
    inviterName: 'Alex',
    msgRand: rand.bytes(64),
    nonce: rand.bytes(24),
  });
  // Same fields, but the fingerprint in the signed input is the other joiner's.
  const forgedInput = sigWelcomeInput({
    coupleId: ctx.coupleId,
    pairId: ctx.pairId,
    inviterFp: fpOf(encodeDR(ctx.inviterDr)),
    joinerFp: fpOf(encodeDR(other.dr)),
    joinHash: ctx.joinHash,
    welcomeBlob: welcome,
  });
  if (forgedInput.length !== sigInput.length) throw new Error('forged input has another shape');
  return { welcome, welcomeSig: ed25519.sign(forgedInput, ctx.inviterSeed) };
}

// ---- delivery hooks ----

/** What A's `putDecision` was asked to send and what the relay answered. */
export type DecisionTap = {
  /** The requests as A built them (the honest welcome). */
  asked: PutDecisionRequest[];
  /** The relay's answers to what was actually sent. */
  answers: Array<{ ok: boolean }>;
};

/** Makes A's approval carry `forged` instead of the welcome A sealed. Returns the tap. */
export function replaceDecision(a: { transport: RelayTransport }, forged: Forged): DecisionTap {
  const t = a.transport;
  const original = t.putDecision.bind(t);
  const tap: DecisionTap = { asked: [], answers: [] };
  t.putDecision = async (r) => {
    tap.asked.push(r);
    const sent: PutDecisionRequest = r.approve
      ? { ...r, welcome: forged.welcome, welcomeSig: forged.welcomeSig }
      : r;
    const out = await original(sent);
    tap.answers.push({ ok: out.ok });
    return out;
  };
  return tap;
}

/** B's polls as the relay really answered them, and what B was shown instead. */
export type StatusTap = { real: JoinStatus[]; shown: JoinStatus[] };

/** A hostile relay between B and the real one: `change` sees every successful status. */
export function tamperStatus(
  b: { transport: RelayTransport },
  change: (real: JoinStatus) => JoinStatus,
): StatusTap {
  const t = b.transport;
  const original = t.getJoin.bind(t);
  const tap: StatusTap = { real: [], shown: [] };
  t.getJoin = async (r) => {
    const out = await original(r);
    if (!out.ok) return out;
    tap.real.push(out.join);
    const join = change(out.join);
    tap.shown.push(join);
    return { ok: true, join };
  };
  return tap;
}
