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
import { coupleIdOf, deviceIdOf, fpOf, sha256 } from '../../src/sync/kdf';
import { encodeDR, verifierOf } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import { QR_TTL_MS, YESNO_TTL_MS } from '../../src/sync/limits';
import {
  JoinError,
  confirmKey,
  confirmMac,
  decodeQr,
  derivePairing,
  joinMac,
  openWelcome,
  sealName,
  sealWelcome,
  sigJoinInput,
  verifyConfirmFromHash,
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

/** What the driver does for `seal_welcome`: seal with A's signing key. */
function sealLikeDriver(effect: Extract<InviterEffect, { type: 'seal_welcome' }>) {
  return sealWelcome({ ...effect.seal, inviterSignSk: A.signSk });
}

/** The lock, Allow, the seal and the persisted hash: `allowed` as a restart would load it. */
function inAllowed() {
  const l = inLocked();
  const ev = allowEvent();
  const first = run(l.state, ev);
  const seal = find(first.effects, 'seal_welcome');
  const sealed = sealLikeDriver(seal);
  const r = run(first.state, {
    type: 'welcome_sealed',
    joinId: seal.joinId,
    welcome: sealed.welcome,
    welcomeSig: sealed.welcomeSig,
  });
  const state = r.state;
  if (state.phase !== 'allowed') throw new Error('expected allowed');
  return {
    ...l,
    state,
    ck: ev.ck,
    welcome: sealed.welcome,
    welcomeSig: sealed.welcomeSig,
    pairId: seal.seal.pairId,
    effects: r.effects,
  };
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

  it('join_extra in invite is ignored', () => {
    const inv = inInvite();
    const join = joinFor(B, inv.s, inv.coupleId);
    const r = run(inv.state, { type: 'join_extra', join });
    expect(r.state).toBe(inv.state);
    expect(r.effects).toEqual([]);
    // The same join as a join_request locks, so only the frame kind makes the difference.
    const first = deliver(inv.state, join, 'join_request');
    expect(first.state.phase).toBe('locked');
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
      prePairingEnqueued: false,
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

  it('join_extra after the lock still raises the second party alarm', () => {
    for (const l of [inLocked(), inAllowed()]) {
      const other = joinFor(C, l.s, l.coupleId, { name: 'Eve', model: 'Galaxy S25', joinId: 92 });
      const r = deliver(l.state, other, 'join_extra');
      expect(types(r.effects)).toEqual(['persist', 'wipe', 'notice', 'abort_pairing']);
      expect(find(r.effects, 'notice').code).toBe('second_party_alarm');
      expect(r.state.phase).toBe('idle');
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
  it('allow_tapped emits seal_welcome and nothing sent yet', () => {
    const l = inLocked();
    const ev = allowEvent();
    const later = NOW + 5000n;
    const r = run(l.state, ev, later);
    // Nothing is persisted and nothing leaves the phone until the driver has sealed.
    expect(types(r.effects)).toEqual(['seal_welcome']);
    const seal = find(r.effects, 'seal_welcome');
    expect(seal.joinId).toEqual(l.join.joinId);
    expect(seal.seal.epoch).toBe(1);
    expect(seal.seal.inviterName).toBe('Alex');
    expect(equalBytes(seal.seal.joinHash, l.state.lock.joinHash)).toBe(true);
    expect(equalBytes(seal.seal.ck, ev.ck)).toBe(true);
    expect(seal.seal.ck).not.toBe(ev.ck);
    expect(r.state.phase).toBe('allowed');
    if (r.state.phase !== 'allowed') throw new Error('expected allowed');
    expect(equalBytes(r.state.coupleKeyCk, ev.ck)).toBe(true);
    expect(r.state.coupleKeyCk).not.toBe(ev.ck);
    expect(r.state.yesNoDeadlineMs).toBe(later + YESNO_TTL);
    expect(r.state.welcomeSha256).toBeUndefined();
    expect(r.state.lock).toEqual(l.state.lock);
    expect(r.state.join).toEqual(l.state.join);

    // The driver adds the signing key and seals; the joiner opens it.
    const sealed = sealLikeDriver(seal);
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

  it('welcome_sealed persists the welcome hash before put_decision', () => {
    const l = inLocked();
    const first = run(l.state, allowEvent());
    const seal = find(first.effects, 'seal_welcome');
    const sealed = sealLikeDriver(seal);
    const at = NOW + 5100n;
    const r = run(
      first.state,
      {
        type: 'welcome_sealed',
        joinId: seal.joinId,
        welcome: sealed.welcome,
        welcomeSig: sealed.welcomeSig,
      },
      at,
    );
    expect(types(r.effects)).toEqual(['persist', 'put_decision']);
    const state = persisted(r.effects);
    expect(state).toBe(r.state);
    if (state.phase !== 'allowed') throw new Error('expected allowed');
    expect(state.welcomeSha256).toEqual(sha256(sealed.welcome));
    expect(equalBytes(state.coupleKeyCk, seal.seal.ck)).toBe(true);
    const d = find(r.effects, 'put_decision');
    if (!d.approve) throw new Error('expected approve');
    expect(d.joinId).toEqual(l.join.joinId);
    expect(d.welcome).toEqual(sealed.welcome);
    expect(d.welcomeSig).toEqual(sealed.welcomeSig);
    expect('seal' in d).toBe(false);
  });

  it('a stale welcome_sealed in another phase is ignored', () => {
    const a = inAllowed();
    const seal = { joinId: a.join.joinId, welcome: a.welcome, welcomeSig: a.welcomeSig };
    const l = inLocked();
    const wrongJoin = { ...seal, joinId: ramp(16, 99) };
    const fresh = run(l.state, allowEvent());
    const wrong = run(fresh.state, { type: 'welcome_sealed', ...wrongJoin });
    expect(wrong.effects).toEqual([]);
    expect(wrong.state).toBe(fresh.state);
    // Late: after the deadline the question is moot.
    const late = run(
      fresh.state,
      { type: 'welcome_sealed', ...seal, joinId: l.join.joinId },
      NOW + YESNO_TTL + 1n,
    );
    expect(late.effects).toEqual([]);
    for (const state of [
      IDLE,
      inInvite().state,
      l.state,
      a.state, // already sealed once: a repeat does not send a second decision
      inConfirmed().state,
    ]) {
      const r = run(state, { type: 'welcome_sealed', ...seal });
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(state);
    }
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

// ---- confirm, yes or no, final ----

const inSealed = inAllowed;

type Sealed = ReturnType<typeof inSealed>;

/** The CONFIRM that B would post. */
function confirmOf(a: Sealed, over: { ck?: Uint8Array } = {}): Uint8Array {
  return confirmMac({
    confirmKey: confirmKey(over.ck ?? a.ck, a.coupleId),
    coupleId: a.coupleId,
    pairId: a.pairId,
    joinHash: a.state.lock.joinHash,
    welcomeBlob: a.welcome,
  });
}

/** What the driver does with `verify_confirm`: verifyConfirm with the welcome it sealed. */
function verifyConfirmLikeDriver(
  effect: Extract<InviterEffect, { type: 'verify_confirm' }>,
  welcomeBlob: Uint8Array,
): boolean {
  expect(effect.welcomeHash).toEqual(sha256(welcomeBlob));
  return verifyConfirmFromHash({
    confirmKey: confirmKey(effect.ck, effect.coupleId),
    coupleId: effect.coupleId,
    pairId: effect.pairId,
    joinHash: effect.joinHash,
    welcomeHash: effect.welcomeHash,
    confirm: effect.confirm,
  });
}

/** Delivers a CONFIRM frame and plays the verify round trip. */
function deliverConfirm(
  state: InviterSessionState,
  a: Sealed,
  confirm: Uint8Array,
  now = NOW + 1000n,
) {
  const first = run(state, { type: 'join_confirm', joinId: a.join.joinId, confirm }, now);
  const verify = first.effects.find((e) => e.type === 'verify_confirm');
  if (!verify || verify.type !== 'verify_confirm') return first;
  return run(
    first.state,
    {
      type: 'confirm_verified',
      valid: verifyConfirmLikeDriver(verify, a.welcome),
      joinId: verify.joinId,
    },
    now,
  );
}

function inConfirmed(now = NOW + 1000n) {
  const a = inSealed();
  const r = deliverConfirm(a.state, a, confirmOf(a), now);
  const state = r.state;
  if (state.phase !== 'allowed' || !state.confirmed) throw new Error('expected confirmed');
  return { ...a, state, confirmedAt: now };
}

const NO_SEALING = ['enqueue_prepairing', 'put_decision'];

describe('InviterSession: confirm', () => {
  it('invalid confirm in allowed is ignored', () => {
    const a = inSealed();
    const bad = confirmOf(a, { ck: rnd.bytes(32) });
    const first = run(a.state, { type: 'join_confirm', joinId: a.join.joinId, confirm: bad });
    expect(types(first.effects)).toEqual(['verify_confirm']);
    expect(first.state).toBe(a.state);
    const verify = find(first.effects, 'verify_confirm');
    expect(verifyConfirmLikeDriver(verify, a.welcome)).toBe(false);

    const answered = run(first.state, {
      type: 'confirm_verified',
      valid: false,
      joinId: verify.joinId,
    });
    expect(answered.effects).toEqual([]);
    expect(answered.state).toBe(a.state);

    // A wrong-length or garbage CONFIRM fails the same way.
    for (const confirm of [new Uint8Array(32), new Uint8Array(5)]) {
      const r = deliverConfirm(a.state, a, confirm);
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(a.state);
    }
  });

  it('verify_confirm carries what verifyConfirm needs and copies of CK_1', () => {
    const a = inSealed();
    const confirm = confirmOf(a);
    const r = run(a.state, { type: 'join_confirm', joinId: a.join.joinId, confirm });
    const v = find(r.effects, 'verify_confirm');
    expect(equalBytes(v.confirm, confirm)).toBe(true);
    expect(equalBytes(v.ck, a.ck)).toBe(true);
    expect(v.ck).not.toBe(a.state.coupleKeyCk);
    expect(equalBytes(v.coupleId, a.coupleId)).toBe(true);
    expect(equalBytes(v.pairId, a.pairId)).toBe(true);
    expect(equalBytes(v.joinHash, a.state.lock.joinHash)).toBe(true);
    expect(v.joinId).toEqual(a.join.joinId);
    expect(verifyConfirmLikeDriver(v, a.welcome)).toBe(true);
  });

  it('a confirm for another join, or outside allowed, is ignored', () => {
    const a = inSealed();
    const other = run(a.state, {
      type: 'join_confirm',
      joinId: ramp(16, 99),
      confirm: confirmOf(a),
    });
    expect(other.effects).toEqual([]);
    expect(other.state).toBe(a.state);
    for (const state of [IDLE, inInvite().state, inLocked().state]) {
      const r = run(state, {
        type: 'join_confirm',
        joinId: a.join.joinId,
        confirm: confirmOf(a),
      });
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(state);
    }
  });

  it('valid confirm asks the human once', () => {
    const a = inSealed();
    const at = NOW + 1000n;
    const r = deliverConfirm(a.state, a, confirmOf(a), at);
    expect(types(r.effects)).toEqual(['persist', 'prompt_yesno']);
    const state = persisted(r.effects);
    expect(state).toBe(r.state);
    if (state.phase !== 'allowed') throw new Error('expected allowed');
    expect(state.confirmed).toBe(true);
    // The human gets a full YESNO_TTL from the moment of the question.
    expect(state.yesNoDeadlineMs).toBe(at + YESNO_TTL);
    expect(equalBytes(state.coupleKeyCk, a.ck)).toBe(true);
    expect(find(r.effects, 'prompt_yesno')).toEqual({
      type: 'prompt_yesno',
      joinerName: 'Sam',
      joinerModel: 'Pixel 9',
    });

    // The relay re-sends join_confirm after a reconnect: nothing, however it is answered.
    const again = run(
      r.state,
      { type: 'join_confirm', joinId: a.join.joinId, confirm: confirmOf(a) },
      at + 50n,
    );
    expect(again.effects).toEqual([]);
    expect(again.state).toBe(r.state);
    const answeredAgain = run(
      r.state,
      { type: 'confirm_verified', valid: true, joinId: a.join.joinId },
      at + 60n,
    );
    expect(answeredAgain.effects).toEqual([]);
    expect(answeredAgain.state).toBe(r.state);
  });

  it('a valid confirm after a restart in allowed still verifies using the persisted hash', () => {
    const a = inSealed();
    // The record as the store hands it back after the process died; the welcome blob is gone.
    const loaded = copy(a.state);
    const restarted = run(loaded, { type: 'restart', self: SELF }, NOW + 1000n);
    expect(restarted.effects).toEqual([]);
    const r = run(
      restarted.state,
      { type: 'join_confirm', joinId: a.join.joinId, confirm: confirmOf(a) },
      NOW + 2000n,
    );
    const v = find(r.effects, 'verify_confirm');
    expect(v.welcomeHash).toEqual(sha256(a.welcome));
    expect(
      verifyConfirmFromHash({
        confirmKey: confirmKey(v.ck, v.coupleId),
        coupleId: v.coupleId,
        pairId: v.pairId,
        joinHash: v.joinHash,
        welcomeHash: v.welcomeHash,
        confirm: v.confirm,
      }),
    ).toBe(true);
    const answered = run(
      r.state,
      { type: 'confirm_verified', valid: true, joinId: v.joinId },
      NOW + 2000n,
    );
    expect(types(answered.effects)).toEqual(['persist', 'prompt_yesno']);
    // A confirm before the hash is stored (the seal is still in flight) is not checked at all.
    const l = inLocked();
    const unsealed = run(l.state, allowEvent());
    const early = run(
      unsealed.state,
      { type: 'join_confirm', joinId: l.join.joinId, confirm: confirmOf(a) },
      NOW + 100n,
    );
    expect(early.effects).toEqual([]);
  });

  it('a verified answer for another join, or after the deadline, is dropped', () => {
    const a = inSealed();
    const stale = run(a.state, {
      type: 'confirm_verified',
      valid: true,
      joinId: ramp(16, 99),
    });
    expect(stale.effects).toEqual([]);
    expect(stale.state).toBe(a.state);
    const late = run(
      a.state,
      { type: 'confirm_verified', valid: true, joinId: a.join.joinId },
      a.state.yesNoDeadlineMs,
    );
    expect(late.effects).toEqual([]);
    expect(late.state).toBe(a.state);
  });
});

describe('InviterSession: yes or no', () => {
  it('nothing is sealed before yes_tapped', () => {
    const a = inSealed();
    const c = inConfirmed();
    const seen: InviterEffect[] = [];
    const feed = (state: InviterSessionState, event: InviterEvent, now = NOW + 2000n) => {
      const r = run(state, event, now);
      seen.push(...r.effects);
      return r;
    };
    // Before the confirm, and after it, none of these seals or enqueues anything.
    feed(a.state, { type: 'yes_tapped' });
    feed(a.state, allowEvent());
    feed(a.state, { type: 'restart', self: SELF });
    feed(c.state, allowEvent());
    feed(c.state, { type: 'restart', self: SELF });
    feed(c.state, { type: 'join_confirm', joinId: c.join.joinId, confirm: confirmOf(c) });
    feed(c.state, { type: 'prepairing_enqueued' });
    expect(seen.map((e) => e.type)).not.toContain('enqueue_prepairing');
    expect(seen.map((e) => e.type)).not.toContain('put_decision');
    // Even the confirm round trip itself seals nothing.
    const confirmed = deliverConfirm(a.state, a, confirmOf(a));
    expect(types(confirmed.effects).filter((t) => NO_SEALING.includes(t))).toEqual([]);

    // Yes before the confirm, or after the deadline, does nothing at all.
    const early = run(a.state, { type: 'yes_tapped' }, NOW + 2000n);
    expect(early.effects).toEqual([]);
    expect(early.state).toBe(a.state);
    const late = run(c.state, { type: 'yes_tapped' }, c.state.yesNoDeadlineMs);
    expect(late.effects).toEqual([]);
    expect(late.state).toBe(c.state);
  });

  it('yes_tapped finalizes then enqueues the pre-pairing ops then reports final', () => {
    const c = inConfirmed();
    const yes = run(c.state, { type: 'yes_tapped' }, NOW + 5000n);
    expect(types(yes.effects)).toEqual(['finalize']);
    expect(yes.state).toBe(c.state);
    const fin = find(yes.effects, 'finalize');
    expect(equalBytes(fin.coupleId, c.coupleId)).toBe(true);
    expect(fin.joinId).toEqual(c.join.joinId);

    const ok = run(yes.state, { type: 'finalize_result', ok: true }, NOW + 5100n);
    expect(types(ok.effects)).toEqual(['persist', 'wipe', 'enqueue_prepairing']);
    const final = persisted(ok.effects);
    expect(final).toBe(ok.state);
    if (final.phase !== 'final') throw new Error('expected final');
    expect(equalBytes(final.coupleKeyCk, c.ck)).toBe(true);
    expect(final.prePairingEnqueued).toBe(false);
    expect(final.join).toEqual(c.state.join);
    // The pairing secret does not survive into the final record, and is wiped.
    expect('secretS' in final).toBe(false);
    expect(find(ok.effects, 'wipe').buffers).toEqual([c.state.secretS]);
    const enq = find(ok.effects, 'enqueue_prepairing');
    expect(equalBytes(enq.coupleKey, c.ck)).toBe(true);
    expect(enq.coupleKey).not.toBe(final.coupleKeyCk);
    expect(enq.deviceAddFor).toEqual(B.dr(1));

    const done = run(ok.state, { type: 'prepairing_enqueued' }, NOW + 5200n);
    expect(types(done.effects)).toEqual(['persist', 'wipe', 'report_final']);
    const stored = persisted(done.effects);
    expect(stored).toBe(done.state);
    if (stored.phase !== 'final') throw new Error('expected final');
    expect(stored.prePairingEnqueued).toBe(true);
    expect(find(done.effects, 'wipe').buffers).toContain(stored.coupleKeyCk);
    expect(find(done.effects, 'report_final')).toEqual({
      type: 'report_final',
      joinerName: 'Sam',
      joinerModel: 'Pixel 9',
    });
    // The enqueue answer repeated changes nothing.
    const again = run(done.state, { type: 'prepairing_enqueued' }, NOW + 5300n);
    expect(again.effects).toEqual([]);
    expect(again.state).toBe(done.state);
  });

  it('prepairing_enqueued outside final does nothing, and final ignores everything else', () => {
    const c = inConfirmed();
    const early = run(c.state, { type: 'prepairing_enqueued' });
    expect(early.effects).toEqual([]);
    expect(early.state).toBe(c.state);

    const fin = run(c.state, { type: 'finalize_result', ok: true }, NOW + 5100n).state;
    const events: InviterEvent[] = [
      { type: 'join_request', join: c.join },
      { type: 'join_extra', join: c.join },
      { type: 'join_confirm', joinId: c.join.joinId, confirm: confirmOf(c) },
      { type: 'confirm_verified', valid: true, joinId: c.join.joinId },
      { type: 'yes_tapped' },
      { type: 'no_tapped', entropy: entropy(), self: SELF },
      { type: 'yesno_expired', entropy: entropy(), self: SELF },
      { type: 'finalize_result', ok: true },
      allowEvent(),
      { type: 'deny_tapped', entropy: entropy(), self: SELF },
      { type: 'qr_expired', entropy: { s: rnd.bytes(32) }, self: SELF },
      { type: 'start', entropy: entropy(), self: SELF },
    ];
    for (const e of events) {
      const r = run(fin, e, NOW + 10_000_000n);
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(fin);
    }
  });

  it('no_tapped and yesno_expired abort and restart with a new couple_nonce', () => {
    const c = inConfirmed();
    const cases: Array<[string, InviterEvent, bigint]> = [
      ['no_tapped', { type: 'no_tapped', entropy: entropy(), self: SELF }, NOW + 6000n],
      [
        'yesno_expired',
        { type: 'yesno_expired', entropy: entropy(), self: SELF },
        c.state.yesNoDeadlineMs,
      ],
    ];
    for (const [name, event, at] of cases) {
      const r = run(c.state, event, at);
      expect(types(r.effects), name).toEqual([
        'persist',
        'wipe',
        'notice',
        'abort_pairing',
        'create_space',
        'put_invite',
        'show_qr',
      ]);
      const state = persisted(r.effects);
      expect(state).toBe(r.state);
      if (state.phase !== 'invite') throw new Error('expected invite');
      if (event.type !== 'no_tapped' && event.type !== 'yesno_expired') throw new Error('x');
      expect(equalBytes(state.coupleNonce, event.entropy.coupleNonce)).toBe(true);
      expect(equalBytes(state.coupleNonce, c.state.coupleNonce)).toBe(false);
      expect(equalBytes(state.secretS, event.entropy.s)).toBe(true);
      expect(state.qrExpiresAtMs).toBe(at + QR_TTL);
      expect(find(r.effects, 'notice').code).toBe('pairing_did_not_finish');
      const abort = find(r.effects, 'abort_pairing');
      expect(abort.discardSpace).toBe(true);
      expect(abort.joinId).toEqual(c.join.joinId);
      expect(equalBytes(abort.coupleId, c.coupleId)).toBe(true);
      const newId = coupleIdOf(event.entropy.coupleNonce);
      expect(equalBytes(find(r.effects, 'create_space').request.coupleId, newId)).toBe(true);
      expect(equalBytes(decodeQr(find(r.effects, 'show_qr').qr).coupleId, newId)).toBe(true);
      expect(types(r.effects)).not.toContain('enqueue_prepairing');
    }
    expect(find(run(c.state, cases[0]![1], NOW + 6000n).effects, 'abort_pairing').reason).toBe(
      'no',
    );
    expect(
      find(run(c.state, cases[1]![1], NOW + 6000n + YESNO_TTL).effects, 'abort_pairing').reason,
    ).toBe('expired');
  });

  it('yesno_expired counts only once the deadline is reached, and also before the confirm', () => {
    const a = inSealed();
    const early = run(
      a.state,
      { type: 'yesno_expired', entropy: entropy(), self: SELF },
      a.state.yesNoDeadlineMs - 1n,
    );
    expect(early.effects).toEqual([]);
    expect(early.state).toBe(a.state);
    // An unconfirmed pairing times out the same way (no valid CONFIRM within YESNO_TTL).
    const r = run(
      a.state,
      { type: 'yesno_expired', entropy: entropy(), self: SELF },
      a.state.yesNoDeadlineMs,
    );
    expect(types(r.effects)).toContain('abort_pairing');
    expect(r.state.phase).toBe('invite');
  });

  it('no_tapped refuses the old couple_nonce, yesno_expired ends in idle, other phases ignore both', () => {
    const c = inConfirmed();
    for (const type of ['no_tapped', 'yesno_expired'] as const) {
      const old = {
        type,
        entropy: { s: entropy().s, coupleNonce: c.state.coupleNonce.slice() },
        self: SELF,
      };
      if (type === 'no_tapped') {
        expect(() => step(c.state, old, c.state.yesNoDeadlineMs)).toThrow(/couple_nonce/);
      } else {
        // The deadline's timer fires once: the reducer must not refuse it and leave `allowed`
        // with nothing armed. Without a usable couple_nonce the pairing ends in idle.
        const r = step(c.state, old, c.state.yesNoDeadlineMs);
        expect(r.state).toEqual({
          role: 'inviter',
          phase: 'idle',
          coupleNonce: c.state.coupleNonce,
        });
        expect(types(r.effects)).toEqual(['persist', 'wipe', 'notice', 'abort_pairing']);
        const abort = r.effects.find((x) => x.type === 'abort_pairing');
        expect(abort).toMatchObject({ discardSpace: true, reason: 'expired' });
        expect(r.effects.find((x) => x.type === 'notice')).toMatchObject({
          code: 'pairing_did_not_finish',
        });
      }
      for (const state of [IDLE, inInvite().state, inLocked().state]) {
        const r = run(state, { type, entropy: entropy(), self: SELF }, NOW + 1_000_000n);
        expect(r.state).toBe(state);
        expect(r.effects).toEqual([]);
      }
    }
    // The human cannot say No to a question that was never asked.
    const a = inSealed();
    const r = run(a.state, { type: 'no_tapped', entropy: entropy(), self: SELF });
    expect(r.state).toBe(a.state);
    expect(r.effects).toEqual([]);
  });

  it('finalize expired takes the no path', () => {
    const c = inConfirmed();
    const no = run(c.state, { type: 'no_tapped', entropy: entropy(), self: SELF }, NOW + 6000n);
    for (const error of ['expired', 'pair_aborted', 'exists', 'rate_limited'] as const) {
      const e = entropy();
      const r = run(
        c.state,
        { type: 'finalize_result', ok: false, error, entropy: e, self: SELF },
        NOW + 6000n,
      );
      expect(types(r.effects), error).toEqual(types(no.effects));
      expect(r.state.phase).toBe('invite');
      expect(find(r.effects, 'abort_pairing').discardSpace).toBe(true);
      expect(find(r.effects, 'notice').code).toBe('pairing_did_not_finish');
      expect(types(r.effects)).not.toContain('enqueue_prepairing');
      expect(types(r.effects)).not.toContain('report_final');
    }
  });

  it('a finalize result outside a confirmed allowed state is ignored', () => {
    const a = inSealed();
    for (const state of [IDLE, inInvite().state, inLocked().state, a.state]) {
      for (const event of [
        { type: 'finalize_result', ok: true },
        {
          type: 'finalize_result',
          ok: false,
          error: 'expired',
          entropy: entropy(),
          self: SELF,
        },
      ] as InviterEvent[]) {
        const r = run(state, event);
        expect(r.state).toBe(state);
        expect(r.effects).toEqual([]);
      }
    }
  });
});

describe('InviterSession: restart in allowed', () => {
  it('restart in allowed with the lock keeps waiting inside the remaining YESNO_TTL', () => {
    const a = inSealed();
    const mid = a.state.yesNoDeadlineMs - 1n;
    const r = run(a.state, { type: 'restart', self: SELF }, mid);
    expect(r.state).toBe(a.state);
    expect(r.effects).toEqual([]);

    // Once asked, the human is asked again, with the deadline already stored.
    const c = inConfirmed();
    const again = run(c.state, { type: 'restart', self: SELF }, c.state.yesNoDeadlineMs - 1n);
    expect(again.state).toBe(c.state);
    expect(types(again.effects)).toEqual(['prompt_yesno']);
    expect(find(again.effects, 'prompt_yesno').joinerName).toBe('Sam');

    // The yes tap still works after the restart.
    const yes = run(again.state, { type: 'yes_tapped' }, c.state.yesNoDeadlineMs - 1n);
    expect(types(yes.effects)).toEqual(['finalize']);
  });

  it('restart in allowed past the deadline gives up', () => {
    for (const make of [() => inSealed(), () => inConfirmed()]) {
      const a = make();
      const r = run(a.state, { type: 'restart', self: SELF }, a.state.yesNoDeadlineMs);
      expect(types(r.effects)).toEqual(['persist', 'wipe', 'notice', 'abort_pairing']);
      expect(r.state.phase).toBe('idle');
      expect(find(r.effects, 'notice').code).toBe('pairing_did_not_finish');
      expect(find(r.effects, 'abort_pairing').discardSpace).toBe(true);
      expect(find(r.effects, 'wipe').buffers).toContain(a.state.secretS);
    }
  });
});

describe('InviterSession: restart in final', () => {
  function inFinal() {
    const c = inConfirmed();
    const ok = run(c.state, { type: 'finalize_result', ok: true }, NOW + 5100n);
    const state = ok.state;
    if (state.phase !== 'final') throw new Error('expected final');
    return { ...c, state, okEffects: ok.effects };
  }

  it('restart in final before the enqueue completed re-enqueues', () => {
    const f = inFinal();
    // The record as the store holds it after a crash: copied, not the in-memory buffers.
    const loaded = copy(f.state);
    const r = run(loaded, { type: 'restart', self: SELF }, NOW + 60_000n);
    expect(types(r.effects)).toEqual(['enqueue_prepairing']);
    expect(r.state).toBe(loaded);
    const enq = find(r.effects, 'enqueue_prepairing');
    expect(equalBytes(enq.coupleKey, f.ck)).toBe(true);
    expect(enq.coupleKey).not.toBe(loaded.coupleKeyCk);
    expect(enq.deviceAddFor).toEqual(B.dr(1));
    // The answer then completes the record as usual.
    const done = run(r.state, { type: 'prepairing_enqueued' }, NOW + 60_100n);
    expect(types(done.effects)).toEqual(['persist', 'wipe', 'report_final']);
  });

  it('restart in final after the enqueue does nothing', () => {
    const f = inFinal();
    const done = run(f.state, { type: 'prepairing_enqueued' });
    const loaded = copy(persisted(done.effects));
    const r = run(loaded, { type: 'restart', self: SELF }, NOW + 60_000n);
    expect(r.effects).toEqual([]);
    expect(r.state).toBe(loaded);
  });

  it('ck is wiped only after prepairing_enqueued', () => {
    const f = inFinal();
    const ck = f.state.coupleKeyCk;
    // Finalize: only s is wiped, CK_1 stays readable for the enqueue.
    expect(find(f.okEffects, 'wipe').buffers).not.toContain(ck);
    expect(equalBytes(ck, f.ck)).toBe(true);
    // A restart that re-enqueues does not wipe it either.
    const re = run(f.state, { type: 'restart', self: SELF });
    expect(types(re.effects)).toEqual(['enqueue_prepairing']);
    expect(equalBytes(f.state.coupleKeyCk, f.ck)).toBe(true);
    // The wipe effect arrives with the answer, and names the final record's buffer.
    const done = run(f.state, { type: 'prepairing_enqueued' });
    expect(find(done.effects, 'wipe').buffers).toContain(ck);
  });
});

describe('InviterSession: wiping', () => {
  it('wipe fires on final, abort and expiry', () => {
    const c = inConfirmed();
    // final: s now, CK_1 once the ops are queued.
    const ok = run(c.state, { type: 'finalize_result', ok: true });
    expect(find(ok.effects, 'wipe').buffers).toContain(c.state.secretS);
    const done = run(ok.state, { type: 'prepairing_enqueued' });
    if (ok.state.phase !== 'final') throw new Error('expected final');
    expect(find(done.effects, 'wipe').buffers).toContain(ok.state.coupleKeyCk);

    // abort and expiry: both secrets, by reference.
    const events: Array<[InviterEvent, bigint]> = [
      [{ type: 'no_tapped', entropy: entropy(), self: SELF }, NOW + 6000n],
      [{ type: 'yesno_expired', entropy: entropy(), self: SELF }, c.state.yesNoDeadlineMs],
      [
        { type: 'finalize_result', ok: false, error: 'expired', entropy: entropy(), self: SELF },
        NOW + 6000n,
      ],
    ];
    for (const [event, at] of events) {
      const r = run(c.state, event, at);
      const buffers = find(r.effects, 'wipe').buffers;
      expect(buffers).toContain(c.state.secretS);
      expect(buffers).toContain(c.state.coupleKeyCk);
    }
  });
});
