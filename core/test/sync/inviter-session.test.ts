import { ed25519 } from '@noble/curves/ed25519.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it } from 'vitest';
import { equalBytes } from '../../src/sync/bytes';
import { step } from '../../src/sync/inviter-session';
import type {
  InviterEffect,
  InviterEvent,
  InviterSelf,
  InviterSessionState,
} from '../../src/sync/inviter-session';
import { coupleIdOf, deviceIdOf, fpOf } from '../../src/sync/kdf';
import { encodeDR, verifierOf } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import { QR_TTL_MS, YESNO_TTL_MS } from '../../src/sync/limits';
import {
  JoinError,
  decodeQr,
  derivePairing,
  joinMac,
  openWelcome,
  sealName,
  sealWelcome,
  sigJoinInput,
  verifyJoin,
} from '../../src/sync/pairing';
import type { JoinFields } from '../../src/sync/pairing';
import type { JoinRequestFields, PersistedInviter } from '../../src/sync/ports';
import { FakeRandom } from './fakes';

const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Device = {
  signSk: Uint8Array;
  kemSk: Uint8Array;
  id: Uint8Array;
  dr: (slot: 0 | 1) => DeviceRecord;
};
function device(n: number): Device {
  const signSk = ramp(32, n);
  const signPk = ed25519.getPublicKey(signSk);
  const kem = ml_kem768_x25519.keygen(ramp(32, 100 + n));
  const id = deviceIdOf(signPk);
  return {
    signSk,
    kemSk: kem.secretKey,
    id,
    dr: (slot) => ({ slot, deviceId: id, signPk, kemPk: kem.publicKey }),
  };
}

const A = device(1);
const B = device(2);
const C = device(3);
const SELF: InviterSelf = { dr: A.dr(0), name: 'Alex', relayId: 0 };
const NOW = 1_800_000_000_000n;
const QR_TTL = BigInt(QR_TTL_MS);
const YESNO_TTL = BigInt(YESNO_TTL_MS);
const rnd = new FakeRandom(7);

/** Fresh entropy for one pairing: s and a couple_nonce nobody used before. */
function entropy() {
  return { s: rnd.bytes(32), coupleNonce: rnd.bytes(32) };
}

const IDLE: PersistedInviter = { role: 'inviter', phase: 'idle', coupleNonce: ramp(32, 200) };

/** A deep copy of plain data, to compare a state before and after a step. */
function copy<T>(value: T): T {
  if (value instanceof Uint8Array) return value.slice() as T;
  if (Array.isArray(value)) return value.map((v) => copy(v)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = copy(v);
    return out as T;
  }
  return value;
}

/** Steps, and checks that neither the old state nor the event was changed in place. */
function run(state: InviterSessionState, event: InviterEvent, now = NOW) {
  const stateBefore = copy(state);
  const eventBefore = copy(event);
  const r = step(state, event, now);
  expect(state).toEqual(stateBefore);
  expect(event).toEqual(eventBefore);
  return r;
}

const types = (effects: InviterEffect[]): string[] => effects.map((e) => e.type);

function find<T extends InviterEffect['type']>(
  effects: InviterEffect[],
  type: T,
): Extract<InviterEffect, { type: T }> {
  const e = effects.find((x) => x.type === type);
  if (!e) throw new Error(`no ${type} effect`);
  return e as Extract<InviterEffect, { type: T }>;
}

function persisted(effects: InviterEffect[]): PersistedInviter {
  return find(effects, 'persist').state;
}

// ---- joins the way a joiner builds them ----

function joinFor(
  dev: Device,
  s: Uint8Array,
  coupleId: Uint8Array,
  over: { name?: string; model?: string; joinId?: number } = {},
): JoinRequestFields {
  const P = derivePairing(s, coupleId);
  const dr = encodeDR(dev.dr(1));
  const nameNonce = ramp(24, 150 + dev.id[0]!);
  const base: JoinFields = {
    coupleId,
    pairId: P.pairId,
    drJoiner: dr,
    nameNonce,
    nameCt: sealName({
      kn: P.kn,
      nameNonce,
      coupleId,
      deviceId: dev.id,
      displayName: over.name ?? 'Sam',
      deviceModel: over.model ?? 'Pixel 9',
    }),
  };
  return {
    joinId: ramp(16, over.joinId ?? 40),
    drJoiner: dr,
    nameNonce,
    nameCt: base.nameCt,
    mac: joinMac(P.mk, base),
    sigJoin: ed25519.sign(sigJoinInput(base), dev.signSk),
  };
}

/** What the driver does on a `verify_join` effect: run verifyJoin with the held secret. */
function verifyLikeDriver(effect: Extract<InviterEffect, { type: 'verify_join' }>, s: Uint8Array) {
  const P = derivePairing(s, effect.coupleId);
  try {
    verifyJoin({
      fields: effect.fields,
      mk: P.mk,
      s,
      coupleId: effect.coupleId,
      nowMs: effect.nowMs,
      qrExpiresAtMs: effect.qrExpiresAtMs,
    });
    return true;
  } catch (e) {
    if (e instanceof JoinError) return false;
    throw e;
  }
}

/** Delivers a join and plays the driver's part of the verify round trip. */
function deliver(
  state: InviterSessionState,
  join: JoinRequestFields,
  kind: 'join_request' | 'join_extra' = 'join_request',
  now = NOW,
) {
  const first = run(state, { type: kind, join }, now);
  const verify = first.effects.find((e) => e.type === 'verify_join');
  if (!verify || verify.type !== 'verify_join') return first;
  if (!('secretS' in state)) throw new Error('no secret to verify with');
  const valid = verifyLikeDriver(verify, state.secretS);
  return run(
    first.state,
    {
      type: 'join_verified',
      valid,
      join,
      pairId: verify.fields.pairId,
      joinerName: 'Sam',
      joinerModel: 'Pixel 9',
    },
    now,
  );
}

// ---- states reached through the reducer ----

function inInvite() {
  const e = entropy();
  const r = run(IDLE, { type: 'start', entropy: e, self: SELF });
  const state = r.state;
  if (state.phase !== 'invite') throw new Error('expected invite');
  return { state, coupleId: coupleIdOf(state.coupleNonce), s: state.secretS };
}

function inLocked(dev: Device = B) {
  const inv = inInvite();
  const join = joinFor(dev, inv.s, inv.coupleId);
  const r = deliver(inv.state, join);
  const state = r.state;
  if (state.phase !== 'locked') throw new Error('expected locked');
  return { ...inv, state, join };
}

/** A record as a crash could leave it: a phase that needs the lock, without the lock. */
function withoutLock(state: PersistedInviter): PersistedInviter {
  const broken: Record<string, unknown> = { ...state };
  delete broken.lock;
  return broken as unknown as PersistedInviter;
}

function allowEvent(): Extract<InviterEvent, { type: 'allow_tapped' }> {
  return {
    type: 'allow_tapped',
    self: SELF,
    ck: rnd.bytes(32),
    msgRand: rnd.bytes(64),
    nonce: rnd.bytes(24),
  };
}

function inAllowed() {
  const l = inLocked();
  const r = run(l.state, allowEvent());
  const state = r.state;
  if (state.phase !== 'allowed') throw new Error('expected allowed');
  return { ...l, state };
}

describe('InviterSession: invite', () => {
  it('start persists, creates the space, puts the invite and shows the QR in that order', () => {
    const e = entropy();
    const r = run(IDLE, { type: 'start', entropy: e, self: SELF });
    expect(types(r.effects)).toEqual(['persist', 'create_space', 'put_invite', 'show_qr']);
    const state = persisted(r.effects);
    expect(state).toBe(r.state);
    if (state.phase !== 'invite') throw new Error('expected invite');
    expect(state.qrExpiresAtMs).toBe(NOW + QR_TTL);
    expect(equalBytes(state.secretS, e.s)).toBe(true);
    expect(equalBytes(state.coupleNonce, e.coupleNonce)).toBe(true);

    const coupleId = coupleIdOf(e.coupleNonce);
    const create = find(r.effects, 'create_space');
    expect(equalBytes(create.request.coupleId, coupleId)).toBe(true);
    expect(equalBytes(create.request.coupleNonce, e.coupleNonce)).toBe(true);
    expect(create.request.dr).toEqual(SELF.dr);

    const invite = find(r.effects, 'put_invite');
    const P = derivePairing(e.s, coupleId);
    expect(equalBytes(invite.request.verifier, verifierOf(P.jt))).toBe(true);
    expect(equalBytes(invite.request.coupleId, coupleId)).toBe(true);
    expect(invite.request.expiresAtMs).toBe(NOW + QR_TTL);

    const qr = decodeQr(find(r.effects, 'show_qr').qr);
    expect(equalBytes(qr.s, e.s)).toBe(true);
    expect(equalBytes(qr.coupleId, coupleId)).toBe(true);
    expect(equalBytes(qr.inviterFp, fpOf(encodeDR(SELF.dr)))).toBe(true);
    expect(qr.relayId).toBe(0);
  });

  it('start outside idle changes nothing', () => {
    const inv = inInvite();
    const again = run(inv.state, { type: 'start', entropy: entropy(), self: SELF });
    expect(again.state).toBe(inv.state);
    expect(again.effects).toEqual([]);
  });

  it('start refuses an inviter DR that is not slot 0', () => {
    expect(() =>
      step(IDLE, { type: 'start', entropy: entropy(), self: { ...SELF, dr: B.dr(1) } }, NOW),
    ).toThrow(/slot 0/);
  });

  it('qr regenerates with a fresh s only in invite', () => {
    const inv = inInvite();
    const e = entropy();
    const at = inv.state.qrExpiresAtMs;
    const r = run(inv.state, { type: 'qr_expired', entropy: { s: e.s }, self: SELF }, at);
    expect(types(r.effects)).toEqual(['persist', 'wipe', 'put_invite', 'show_qr']);
    const next = persisted(r.effects);
    expect(next).toBe(r.state);
    if (next.phase !== 'invite') throw new Error('expected invite');
    expect(equalBytes(next.secretS, e.s)).toBe(true);
    expect(equalBytes(next.secretS, inv.s)).toBe(false);
    expect(equalBytes(next.coupleNonce, inv.state.coupleNonce)).toBe(true);
    expect(next.qrExpiresAtMs).toBe(at + QR_TTL);
    // The old secret is the buffer the wipe names; the new QR carries the new s.
    expect(find(r.effects, 'wipe').buffers).toContain(inv.state.secretS);
    expect(equalBytes(decodeQr(find(r.effects, 'show_qr').qr).s, e.s)).toBe(true);
    expect(find(r.effects, 'put_invite').request.expiresAtMs).toBe(at + QR_TTL);
    // No second create_space: the space exists.
    expect(types(r.effects)).not.toContain('create_space');

    // Before the deadline, and in every other phase, nothing happens.
    const early = run(inv.state, { type: 'qr_expired', entropy: { s: e.s }, self: SELF }, at - 1n);
    expect(early.effects).toEqual([]);
    expect(early.state).toBe(inv.state);
    for (const state of [IDLE, inLocked().state, inAllowed().state]) {
      const r2 = run(
        state,
        { type: 'qr_expired', entropy: { s: e.s }, self: SELF },
        at + 1_000_000n,
      );
      expect(r2.effects).toEqual([]);
      expect(r2.state).toBe(state);
    }
  });

  it('qr regeneration refuses a repeated s', () => {
    const inv = inInvite();
    expect(() =>
      step(
        inv.state,
        { type: 'qr_expired', entropy: { s: inv.s.slice() }, self: SELF },
        inv.state.qrExpiresAtMs,
      ),
    ).toThrow(/fresh/);
  });

  it('qr_expired in locked does not regenerate', () => {
    for (const l of [inLocked(), inAllowed()]) {
      const r = run(
        l.state,
        { type: 'qr_expired', entropy: { s: entropy().s }, self: SELF },
        NOW + QR_TTL * 10n,
      );
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(l.state);
    }
  });
});

describe('InviterSession: the first join', () => {
  it('a join in invite asks the driver to verify it and changes nothing yet', () => {
    const inv = inInvite();
    const join = joinFor(B, inv.s, inv.coupleId);
    const r = run(inv.state, { type: 'join_request', join });
    expect(r.state).toBe(inv.state);
    expect(types(r.effects)).toEqual(['verify_join']);
    const v = find(r.effects, 'verify_join');
    expect(equalBytes(v.coupleId, inv.coupleId)).toBe(true);
    expect(v.nowMs).toBe(NOW);
    expect(v.qrExpiresAtMs).toBe(inv.state.qrExpiresAtMs);
    expect(v.fields.drJoiner).toEqual(join.drJoiner);
    expect(verifyLikeDriver(v, inv.s)).toBe(true);
  });

  it('persist precedes prompt_allow in the same step', () => {
    const inv = inInvite();
    const join = joinFor(B, inv.s, inv.coupleId, { name: 'Sam', model: 'Pixel 9' });
    const r = deliver(inv.state, join);
    expect(types(r.effects)).toEqual(['persist', 'prompt_allow']);
    const state = persisted(r.effects);
    expect(state).toBe(r.state);
    if (state.phase !== 'locked') throw new Error('expected locked');
    expect(state.lockedAtMs).toBe(NOW);
    expect(equalBytes(state.secretS, inv.s)).toBe(true);
    expect(state.join.joinerName).toBe('Sam');
    expect(state.join.joinerModel).toBe('Pixel 9');
    expect(state.join.joinId).toEqual(join.joinId);
    expect(state.join.drJoiner).toEqual(join.drJoiner);
    // The lock is the join hash and the joiner's fingerprint.
    expect(equalBytes(state.lock.joinerFp, fpOf(join.drJoiner))).toBe(true);
    expect(state.lock.joinHash).toHaveLength(32);
    expect(find(r.effects, 'prompt_allow')).toEqual({
      type: 'prompt_allow',
      joinerName: 'Sam',
      joinerModel: 'Pixel 9',
    });
  });

  it('a valid join after the QR deadline is a notice, not a lock', () => {
    const inv = inInvite();
    const join = joinFor(B, inv.s, inv.coupleId);
    const late = inv.state.qrExpiresAtMs + 1n;
    // The driver verified it in time; the QR ran out before the answer came back.
    const r = run(
      inv.state,
      {
        type: 'join_verified',
        valid: true,
        join,
        pairId: derivePairing(inv.s, inv.coupleId).pairId,
        joinerName: 'Sam',
        joinerModel: 'Pixel 9',
      },
      late,
    );
    expect(r.state).toBe(inv.state);
    expect(r.effects).toEqual([{ type: 'notice', code: 'join_attempt_failed' }]);
  });

  it('an answer for an older s is dropped', () => {
    const inv = inInvite();
    const join = joinFor(B, inv.s, inv.coupleId);
    const regen = run(
      inv.state,
      { type: 'qr_expired', entropy: { s: entropy().s }, self: SELF },
      inv.state.qrExpiresAtMs,
    );
    const r = run(regen.state, {
      type: 'join_verified',
      valid: true,
      join,
      pairId: derivePairing(inv.s, inv.coupleId).pairId,
      joinerName: 'Sam',
      joinerModel: 'Pixel 9',
    });
    expect(r.state).toBe(regen.state);
    expect(r.effects).toEqual([]);
  });

  it('a join in idle or final is ignored', () => {
    const l = inLocked();
    const join = joinFor(B, l.s, l.coupleId);
    const final: PersistedInviter = {
      role: 'inviter',
      phase: 'final',
      coupleNonce: l.state.coupleNonce,
      join: l.state.join,
      coupleKeyCk: ramp(32, 9),
    };
    for (const state of [IDLE, final]) {
      const r = run(state, { type: 'join_request', join });
      expect(r.state).toBe(state);
      expect(r.effects).toEqual([]);
    }
  });
});

describe('InviterSession: after the lock', () => {
  it('identical join redelivery is ignored', () => {
    for (const l of [inLocked(), inAllowed()]) {
      for (const kind of ['join_request', 'join_extra'] as const) {
        const r = run(l.state, { type: kind, join: l.join });
        expect(r.state).toBe(l.state);
        expect(r.effects).toEqual([]);
      }
    }
  });

  it('a redelivery arriving late, after the QR deadline, is still ignored', () => {
    const l = inLocked();
    const r = run(l.state, { type: 'join_request', join: l.join }, NOW + QR_TTL * 5n);
    expect(r.state).toBe(l.state);
    expect(r.effects).toEqual([]);
  });

  it('different valid second join aborts with alarm and wipes', () => {
    for (const phase of ['locked', 'allowed'] as const) {
      const l = phase === 'locked' ? inLocked() : inAllowed();
      const other = joinFor(C, l.s, l.coupleId, { name: 'Eve', model: 'Galaxy S25', joinId: 90 });
      const kind = phase === 'locked' ? 'join_extra' : 'join_request';
      const r = deliver(l.state, other, kind);
      expect(types(r.effects)).toEqual(['persist', 'wipe', 'notice', 'abort_pairing']);
      expect(r.state).toBe(persisted(r.effects));
      expect(r.state.phase).toBe('idle');
      expect(find(r.effects, 'notice').code).toBe('second_party_alarm');
      // Every secret of the old state is named for zeroing; nothing secret is left in the new one.
      const wiped = find(r.effects, 'wipe').buffers;
      expect(wiped).toContain(l.state.secretS);
      if (l.state.phase === 'allowed') expect(wiped).toContain(l.state.coupleKeyCk);
      expect(JSON.stringify(Object.keys(r.state))).not.toMatch(/secret|Ck|lock|join/);
      const abort = find(r.effects, 'abort_pairing');
      expect(abort.joinId).toEqual(l.join.joinId);
      expect(abort.discardSpace).toBe(true);
      expect(equalBytes(abort.coupleId, l.coupleId)).toBe(true);
    }
  });

  it('a second join that fails verification does not alarm', () => {
    const l = inLocked();
    const good = joinFor(C, l.s, l.coupleId, { joinId: 91 });
    const bad = { ...good, mac: good.mac.map((b, i) => (i === 0 ? b ^ 1 : b)) };
    const r = deliver(l.state, bad);
    expect(r.state).toBe(l.state);
    expect(r.effects).toEqual([{ type: 'notice', code: 'join_attempt_failed' }]);
  });

  it('invalid join is a notice and the pairing continues', () => {
    // In invite.
    const inv = inInvite();
    const good = joinFor(B, inv.s, inv.coupleId);
    const wrongSecret = joinFor(B, rnd.bytes(32), inv.coupleId);
    for (const join of [wrongSecret, { ...good, sigJoin: good.sigJoin.slice(0, 10) }]) {
      const r = deliver(inv.state, join);
      expect(r.state).toBe(inv.state);
      expect(r.state.phase).toBe('invite');
      expect(r.effects).toEqual([{ type: 'notice', code: 'join_attempt_failed' }]);
    }
    // In locked and allowed.
    for (const l of [inLocked(), inAllowed()]) {
      const garbage = joinFor(C, rnd.bytes(32), l.coupleId, { joinId: 92 });
      const r = deliver(l.state, garbage);
      expect(r.state).toBe(l.state);
      expect(r.effects).toEqual([{ type: 'notice', code: 'join_attempt_failed' }]);
    }
  });

  it('a notice never carries free text', () => {
    const inv = inInvite();
    const r = deliver(inv.state, joinFor(B, rnd.bytes(32), inv.coupleId));
    expect(Object.keys(find(r.effects, 'notice')).sort()).toEqual(['code', 'type']);
  });
});

describe('InviterSession: restart', () => {
  it('restart in locked with the lock re-emits prompt_allow', () => {
    const l = inLocked();
    const r = run(l.state, { type: 'restart', self: SELF });
    expect(r.state).toBe(l.state);
    expect(r.effects).toEqual([
      { type: 'prompt_allow', joinerName: 'Sam', joinerModel: 'Pixel 9' },
    ]);
    // No second persist: the lock is already stored.
    expect(types(r.effects)).not.toContain('persist');
  });

  it('restart in locked without the lock aborts', () => {
    const l = inLocked();
    const broken = withoutLock(l.state);
    const r = run(broken, { type: 'restart', self: SELF });
    expect(types(r.effects)).toEqual(['persist', 'wipe', 'abort_pairing']);
    expect(r.state.phase).toBe('idle');
    expect(r.state).toBe(persisted(r.effects));
    const abort = find(r.effects, 'abort_pairing');
    expect(abort.discardSpace).toBe(false);
    expect(abort.joinId).toEqual(l.join.joinId);
    expect(find(r.effects, 'wipe').buffers).toContain(l.state.secretS);
  });

  it('restart in allowed without the lock discards the space', () => {
    const a = inAllowed();
    const broken = withoutLock(a.state);
    const r = run(broken, { type: 'restart', self: SELF });
    expect(types(r.effects)).toEqual(['persist', 'wipe', 'abort_pairing']);
    expect(r.state.phase).toBe('idle');
    const abort = find(r.effects, 'abort_pairing');
    expect(abort.discardSpace).toBe(true);
    expect(equalBytes(abort.coupleId, a.coupleId)).toBe(true);
    const wiped = find(r.effects, 'wipe').buffers;
    expect(wiped).toContain(a.state.secretS);
    expect(wiped).toContain(a.state.coupleKeyCk);
  });

  it('restart in allowed with the lock keeps waiting and emits nothing', () => {
    const a = inAllowed();
    const r = run(a.state, { type: 'restart', self: SELF });
    expect(r.state).toBe(a.state);
    expect(r.effects).toEqual([]);
  });

  it('restart in invite shows the QR again while it is valid and does nothing after', () => {
    const inv = inInvite();
    const r = run(inv.state, { type: 'restart', self: SELF }, NOW + 1000n);
    expect(types(r.effects)).toEqual(['show_qr']);
    expect(equalBytes(decodeQr(find(r.effects, 'show_qr').qr).s, inv.s)).toBe(true);
    const late = run(inv.state, { type: 'restart', self: SELF }, inv.state.qrExpiresAtMs);
    expect(late.effects).toEqual([]);
    expect(late.state).toBe(inv.state);
  });

  it('restart in idle or final does nothing', () => {
    const r = run(IDLE, { type: 'restart', self: SELF });
    expect(r.state).toBe(IDLE);
    expect(r.effects).toEqual([]);
  });
});

describe('InviterSession: allow and deny', () => {
  it('allow_tapped persists allowed with CK_1, then puts the decision', () => {
    const l = inLocked();
    const ev = allowEvent();
    const later = NOW + 5000n;
    const r = run(l.state, ev, later);
    expect(types(r.effects)).toEqual(['persist', 'put_decision']);
    const state = persisted(r.effects);
    expect(state).toBe(r.state);
    if (state.phase !== 'allowed') throw new Error('expected allowed');
    expect(equalBytes(state.coupleKeyCk, ev.ck)).toBe(true);
    expect(state.coupleKeyCk).not.toBe(ev.ck);
    expect(state.yesNoDeadlineMs).toBe(later + YESNO_TTL);
    expect(state.lock).toEqual(l.state.lock);
    expect(state.join).toEqual(l.state.join);

    const d = find(r.effects, 'put_decision');
    if (!d.approve) throw new Error('expected approve');
    expect(d.joinId).toEqual(l.join.joinId);
    expect(d.seal.epoch).toBe(1);
    expect(d.seal.inviterName).toBe('Alex');
    expect(equalBytes(d.seal.joinHash, l.state.lock.joinHash)).toBe(true);

    // The driver adds the signing key and seals; the joiner opens it.
    const sealed = sealWelcome({ ...d.seal, inviterSignSk: A.signSk });
    const P = derivePairing(l.s, l.coupleId);
    const opened = openWelcome({
      kemSk: B.kemSk,
      sk: P.sk,
      welcome: sealed.welcome,
      welcomeSig: sealed.welcomeSig,
      coupleId: l.coupleId,
      pairId: P.pairId,
      inviterId: A.id,
      inviterFp: fpOf(encodeDR(SELF.dr)),
      drJoiner: l.join.drJoiner,
      joinHash: l.state.lock.joinHash,
    });
    expect(equalBytes(opened.ck, ev.ck)).toBe(true);
    expect(equalBytes(opened.coupleNonce, l.state.coupleNonce)).toBe(true);
  });

  it('allow_tapped outside locked does nothing', () => {
    for (const state of [IDLE, inInvite().state, inAllowed().state]) {
      const r = run(state, allowEvent());
      expect(r.state).toBe(state);
      expect(r.effects).toEqual([]);
    }
  });

  it('allow_tapped refuses wrong-sized randomness', () => {
    const l = inLocked();
    expect(() => step(l.state, { ...allowEvent(), ck: new Uint8Array(31) }, NOW)).toThrow(/ck/);
    expect(() => step(l.state, { ...allowEvent(), msgRand: new Uint8Array(32) }, NOW)).toThrow(
      /msgRand/,
    );
    expect(() => step(l.state, { ...allowEvent(), nonce: new Uint8Array(12) }, NOW)).toThrow(
      /nonce/,
    );
  });

  it('deny_tapped aborts and starts over with a new couple nonce', () => {
    const l = inLocked();
    const e = entropy();
    const later = NOW + 9000n;
    const r = run(l.state, { type: 'deny_tapped', entropy: e, self: SELF }, later);
    expect(types(r.effects)).toEqual([
      'persist',
      'wipe',
      'abort_pairing',
      'create_space',
      'put_invite',
      'show_qr',
    ]);
    const state = persisted(r.effects);
    expect(state).toBe(r.state);
    if (state.phase !== 'invite') throw new Error('expected invite');
    expect(equalBytes(state.coupleNonce, e.coupleNonce)).toBe(true);
    expect(equalBytes(state.coupleNonce, l.state.coupleNonce)).toBe(false);
    expect(equalBytes(state.secretS, e.s)).toBe(true);
    expect(state.qrExpiresAtMs).toBe(later + QR_TTL);

    const abort = find(r.effects, 'abort_pairing');
    expect(equalBytes(abort.coupleId, l.coupleId)).toBe(true);
    expect(abort.joinId).toEqual(l.join.joinId);
    expect(abort.discardSpace).toBe(true);
    expect(find(r.effects, 'wipe').buffers).toContain(l.state.secretS);

    const newId = coupleIdOf(e.coupleNonce);
    expect(equalBytes(find(r.effects, 'create_space').request.coupleId, newId)).toBe(true);
    expect(equalBytes(find(r.effects, 'put_invite').request.coupleId, newId)).toBe(true);
    expect(equalBytes(decodeQr(find(r.effects, 'show_qr').qr).coupleId, newId)).toBe(true);
  });

  it('deny_tapped refuses the old couple nonce and ignores other phases', () => {
    const l = inLocked();
    expect(() =>
      step(
        l.state,
        {
          type: 'deny_tapped',
          entropy: { s: entropy().s, coupleNonce: l.state.coupleNonce.slice() },
          self: SELF,
        },
        NOW,
      ),
    ).toThrow(/couple_nonce/);
    for (const state of [IDLE, inInvite().state, inAllowed().state]) {
      const r = run(state, { type: 'deny_tapped', entropy: entropy(), self: SELF });
      expect(r.state).toBe(state);
      expect(r.effects).toEqual([]);
    }
  });
});
