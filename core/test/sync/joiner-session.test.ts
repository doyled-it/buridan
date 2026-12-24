import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it, vi } from 'vitest';
import { equalBytes } from '../../src/sync/bytes';
import { hybridSeal, xwingKeypair } from '../../src/sync/hybrid';
import { step } from '../../src/sync/joiner-session';
import type {
  JoinerEffect,
  JoinerEntropy,
  JoinerEvent,
  JoinerSelf,
  JoinerSessionState,
} from '../../src/sync/joiner-session';
import { coupleIdOf, deviceIdOf, fpOf } from '../../src/sync/kdf';
import { encodeDR, encodeRoster } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import { JOIN_POLL_MS, JOIN_WAIT_MS, QR_TTL_MS, WELCOME_WAIT_MS } from '../../src/sync/limits';
import {
  JoinError,
  WelcomeError,
  aadWelcome,
  confirmKey,
  confirmMac,
  decodeQr,
  derivePairing,
  encodeQr,
  joinHash,
  openName,
  openWelcome,
  sealWelcome,
  sigWelcomeInput,
  verifyConfirm,
  verifyJoin,
  welcomePt,
} from '../../src/sync/pairing';
import type { JoinFields } from '../../src/sync/pairing';
import type { JoinStatus, PersistedJoiner, RelayErrorCode } from '../../src/sync/ports';

// Wrap decodeQr so a test can see the buffers it hands the reducer.
vi.mock('../../src/sync/pairing', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sync/pairing')>();
  return { ...real, decodeQr: vi.fn(real.decodeQr) };
});

const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Device = {
  signSeed: Uint8Array;
  kemSeed: Uint8Array;
  signPk: Uint8Array;
  kemPk: Uint8Array;
  kemSk: Uint8Array;
  id: Uint8Array;
  dr: (slot: 0 | 1) => DeviceRecord;
};
function device(n: number): Device {
  const signSeed = ramp(32, n);
  const signPk = ed25519.getPublicKey(signSeed);
  const kemSeed = ramp(32, 100 + n);
  const kem = xwingKeypair(kemSeed);
  const id = deviceIdOf(signPk);
  return {
    signSeed,
    kemSeed,
    signPk,
    kemPk: kem.kemPk,
    kemSk: kem.kemSk,
    id,
    dr: (slot) => ({ slot, deviceId: id, signPk, kemPk: kem.kemPk }),
  };
}

const A = device(1); // the inviter
const B = device(2); // this joiner
const C = device(3); // some other device
const s = ramp(32, 11);
const coupleNonce = ramp(32, 60);
const coupleId = coupleIdOf(coupleNonce);
const P = derivePairing(s, coupleId);
const inviterFp = fpOf(encodeDR(A.dr(0)));
const CK = ramp(32, 120);
const JOIN_ID = ramp(16, 40);
const NAME_NONCE = ramp(24, 150);
const NOW = 1_800_000_000_000n;
const WELCOME_WAIT = BigInt(WELCOME_WAIT_MS);
const JOIN_WAIT = BigInt(JOIN_WAIT_MS);
const QR_TTL = BigInt(QR_TTL_MS);

const QR = encodeQr({ relayId: 0, coupleId, s, inviterFp });
const SELF: JoinerSelf = { name: 'Sam', model: 'Pixel 9' };
const entropy = (): JoinerEntropy => ({
  signSeed: B.signSeed.slice(),
  kemSeed: B.kemSeed.slice(),
  nameNonce: NAME_NONCE.slice(),
});
const IDLE: JoinerSessionState = { persisted: null };

/** A deep copy of plain data, to compare a state or an event before and after a step. */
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
function run(state: JoinerSessionState, event: JoinerEvent, now = NOW) {
  const stateBefore = copy(state);
  const eventBefore = copy(event);
  const r = step(state, event, now);
  expect(state).toEqual(stateBefore);
  expect(event).toEqual(eventBefore);
  return r;
}

const types = (effects: JoinerEffect[]): string[] => effects.map((e) => e.type);

function find<T extends JoinerEffect['type']>(
  effects: JoinerEffect[],
  type: T,
): Extract<JoinerEffect, { type: T }> {
  const e = effects.find((x) => x.type === type);
  if (!e) throw new Error(`no ${type} effect`);
  return e as Extract<JoinerEffect, { type: T }>;
}

// ---- driving a session the way the driver would ----

const statusEvent = (join: JoinStatus): JoinerEvent => ({
  type: 'status',
  result: { ok: true, join },
});
const failure = (error: RelayErrorCode, retryAfterMs?: number): JoinerEvent => ({
  type: 'status',
  result: { ok: false, error, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
});

type Joined = {
  state: JoinerSessionState;
  drJoiner: Uint8Array;
  joinHash: Uint8Array;
  fields: Required<JoinFields>;
  /** What the relay holds, as the inviter would read it. */
  qrExpiresFor: (nowMs: bigint, qrExpiresAtMs: bigint) => void;
};

/** Scan, keys, post: the joiner waits for the inviter. Uses real keys and a real signature. */
function joined(now = NOW): Joined {
  const r1 = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() }, now);
  const r2 = run(r1.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk }, now);
  const post = find(r2.effects, 'post_join');
  const sigJoin = ed25519.sign(post.signInput, B.signSeed);
  const r3 = run(r2.state, { type: 'join_posted', joinId: JOIN_ID.slice(), sigJoin }, now);
  const fields: Required<JoinFields> = {
    coupleId,
    pairId: P.pairId,
    drJoiner: post.request.drJoiner,
    nameNonce: post.request.nameNonce,
    nameCt: post.request.nameCt,
    mac: post.request.mac,
    sigJoin,
  };
  return {
    state: r3.state,
    drJoiner: post.request.drJoiner,
    joinHash: joinHash(fields),
    fields,
    qrExpiresFor: (nowMs, qrExpiresAtMs) =>
      verifyJoin({ fields, mk: P.mk, s, coupleId, nowMs, qrExpiresAtMs }),
  };
}

type Welcome = { welcome: Uint8Array; welcomeSig: Uint8Array };

function goodWelcome(j: Joined): Welcome {
  return sealWelcome({
    drJoiner: j.drJoiner,
    inviterDr: encodeDR(A.dr(0)),
    inviterSignSk: A.signSeed,
    sk: P.sk,
    coupleId,
    pairId: P.pairId,
    joinHash: j.joinHash,
    epoch: 1,
    ck: CK,
    coupleNonce,
    inviterName: 'Alex',
    msgRand: ramp(64, 5),
    nonce: ramp(24, 77),
  });
}

type WelcomeOver = {
  /** The inviter_id the AAD is built with (and the one the relay reports). */
  inviterId?: Uint8Array;
  /** The device whose DR is the roster entry, and which signs. Default A. */
  rosterDevice?: Device;
  /** What the signature covers instead of the joiner's own JOIN_HASH. */
  sigJoinHash?: Uint8Array;
};

/** A welcome built from the low-level pieces, with chosen faults. */
function handWelcome(j: Joined, o: WelcomeOver = {}): Welcome & { inviterId: Uint8Array } {
  const signer = o.rosterDevice ?? A;
  const inviterId = o.inviterId ?? signer.id;
  const roster = encodeRoster([{ dr: signer.dr(0), status: 0, finalCounter: 0n, authority: 0 }]);
  const welcome = hybridSeal({
    kemPk: B.kemPk,
    extra: P.sk,
    aad: aadWelcome({
      coupleId,
      pairId: P.pairId,
      inviterId,
      joinerId: B.id,
      joinerFp: fpOf(j.drJoiner),
    }),
    pt: welcomePt({ epoch: 1, ck: CK, coupleNonce, inviterName: 'Alex', roster }),
    msgRand: ramp(64, 5),
    nonce: ramp(24, 77),
  });
  const welcomeSig = ed25519.sign(
    sigWelcomeInput({
      coupleId,
      pairId: P.pairId,
      inviterFp: inviterFp,
      joinerFp: fpOf(j.drJoiner),
      joinHash: o.sigJoinHash ?? j.joinHash,
      welcomeBlob: welcome,
    }),
    signer.signSeed,
  );
  return { welcome, welcomeSig, inviterId };
}

const approved = (w: Welcome, inviterId: Uint8Array = A.id): JoinerEvent =>
  statusEvent({
    status: 'approved',
    inviterId: inviterId.slice(),
    welcome: w.welcome.slice(),
    welcomeSig: w.welcomeSig.slice(),
  });

/** What the driver does with `open_welcome`: openWelcome with the KEM secret, then re-enter. */
function driverOpens(effect: Extract<JoinerEffect, { type: 'open_welcome' }>): JoinerEvent {
  try {
    const opened = openWelcome({ ...effect.open, kemSk: B.kemSk.slice() });
    return { type: 'welcome_opened', opened };
  } catch (e) {
    if (e instanceof WelcomeError) return { type: 'welcome_failed', code: e.code };
    throw e;
  }
}

/** Approved at `at`, welcome opened by the driver: the joiner confirms and waits for final. */
function confirming(j: Joined, at = NOW + 5000n) {
  const r1 = run(j.state, approved(goodWelcome(j)), at);
  const open = find(r1.effects, 'open_welcome');
  const r2 = run(r1.state, driverOpens(open), at);
  return { open, r1, r2, state: r2.state };
}

const FINAL: JoinerEvent = statusEvent({ status: 'final' });

/** Every byte string reachable in a value, for "does this secret appear anywhere" checks. */
function allBytes(value: unknown, out: Uint8Array[] = []): Uint8Array[] {
  if (value instanceof Uint8Array) out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => allBytes(v, out));
  else if (value !== null && typeof value === 'object') {
    Object.values(value).forEach((v) => allBytes(v, out));
  }
  return out;
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (equalBytes(haystack.subarray(i, i + needle.length), needle)) return true;
  }
  return false;
}

const carries = (value: unknown, secret: Uint8Array): boolean =>
  allBytes(value).some((b) => contains(b, secret));

/** The secret buffers a state holds in memory, by reference. */
function memorySecrets(state: JoinerSessionState): Uint8Array[] {
  const m = state.memory as Record<string, unknown> | undefined;
  if (!m) return [];
  return ['s', 'kn', 'mk', 'jt', 'sk', 'ck']
    .map((k) => m[k])
    .filter((v): v is Uint8Array => v instanceof Uint8Array);
}

// ---- scan, keys and the join ----

describe('JoinerSession: scan, keys and the join', () => {
  it('a scan persists a non-secret joining record and asks for keys', () => {
    const r = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    expect(types(r.effects)).toEqual(['persist', 'generate_keys']);
    const rec = find(r.effects, 'persist').record;
    expect(rec).toEqual({
      role: 'joiner',
      phase: 'joining',
      coupleId,
      pairId: P.pairId,
      inviterFp,
      joinId: null,
      startedAtMs: NOW,
    });
    const gen = find(r.effects, 'generate_keys');
    expect(gen.signSeed).toEqual(B.signSeed);
    expect(gen.kemSeed).toEqual(B.kemSeed);
    expect(gen.relayId).toBe(0);
    expect(r.state.persisted).toEqual(rec);
    expect(r.state.memory?.stage).toBe('keys');
  });

  it('a QR that does not decode is start over and changes nothing', () => {
    const bad = [QR.slice(0, 83), new Uint8Array(84), Uint8Array.from([...QR.slice(0, 83), 0, 1])];
    for (const qr of bad) {
      const r = run(IDLE, { type: 'scanned', qr, self: SELF, entropy: entropy() });
      expect(r.effects).toEqual([{ type: 'show_start_over', reason: 'bad_qr' }]);
      expect(r.state).toEqual(IDLE);
    }
    // Mode 2 (1b) and slot 0 are not pairing QRs for this device.
    const mode2 = QR.slice();
    mode2[1] = 2;
    const r = run(IDLE, { type: 'scanned', qr: mode2, self: SELF, entropy: entropy() });
    expect(r.effects).toEqual([{ type: 'show_start_over', reason: 'bad_qr' }]);
  });

  it('a scan is ignored while a pairing is live', () => {
    const j = joined();
    const r = run(j.state, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    expect(r.effects).toEqual([]);
    expect(r.state).toBe(j.state);
  });

  it('rejects entropy of the wrong size and names the inviter would refuse', () => {
    const scan = (e: JoinerEntropy, self = SELF) =>
      step(IDLE, { type: 'scanned', qr: QR.slice(), self, entropy: e }, NOW);
    expect(() => scan({ ...entropy(), signSeed: ramp(31) })).toThrow(/signSeed/);
    expect(() => scan({ ...entropy(), kemSeed: ramp(33) })).toThrow(/kemSeed/);
    expect(() => scan({ ...entropy(), nameNonce: ramp(23) })).toThrow(/nameNonce/);
    expect(() => scan(entropy(), { name: 'a\u0000b', model: 'x' })).toThrow(/name/);
    expect(() => scan(entropy(), { name: 'x', model: 'y'.repeat(65) })).toThrow(/model/);
  });

  it('onScanned zeroes the decoded pairing secret s or hands it to memory.s', () => {
    const decode = vi.mocked(decodeQr);
    decode.mockClear();
    const r1 = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    expect(decode).toHaveBeenCalledTimes(1);
    const decoded = decode.mock.results[0]!.value as ReturnType<typeof decodeQr>;
    const mem = r1.state.memory as { s: Uint8Array };
    // Either memory.s is the one decoded buffer, or the decoded buffer is zeroed: never a
    // second live copy of s.
    expect(mem.s).toEqual(s);
    if (decoded.s !== mem.s) expect(decoded.s.every((b) => b === 0)).toBe(true);
    // wipe still zeroes every secret buffer, memory.s included.
    const before = memorySecrets(r1.state);
    const r2 = run(r1.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    const wipe = find(r2.effects, 'wipe');
    expect(wipe.buffers).toContain(mem.s);
    for (const b of before) if (b === mem.s) expect(wipe.buffers).toContain(b);
  });

  it('keys_ready builds a join the inviter accepts, and wipes s, kn and mk at once', () => {
    const r1 = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    const before = memorySecrets(r1.state);
    const r2 = run(r1.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    expect(types(r2.effects)).toEqual(['wipe', 'post_join']);
    const wipe = find(r2.effects, 'wipe');
    for (const b of [before[0]!, before[1]!, before[2]!]) expect(wipe.buffers).toContain(b);
    expect(wipe.buffers).toHaveLength(3);

    const post = find(r2.effects, 'post_join');
    expect(post.request.coupleId).toEqual(coupleId);
    expect(post.request.jt).toEqual(P.jt);
    expect(post.request.drJoiner).toEqual(encodeDR(B.dr(1)));
    // The name opens under kn, bound to this device.
    const name = openName({
      kn: P.kn,
      nameNonce: post.request.nameNonce,
      nameCt: post.request.nameCt,
      coupleId,
      deviceId: B.id,
    });
    expect(name).toEqual({ displayName: 'Sam', deviceModel: 'Pixel 9' });
    // The driver signs `signInput`; with that signature the inviter's own checks pass.
    const sigJoin = ed25519.sign(post.signInput, B.signSeed);
    const fields = { ...post.request, pairId: P.pairId, sigJoin };
    expect(() =>
      verifyJoin({ fields, mk: P.mk, s, coupleId, nowMs: NOW, qrExpiresAtMs: NOW + QR_TTL }),
    ).not.toThrow();
    // The secret pairing values do not stay in the state.
    expect(r2.state.memory?.stage).toBe('posting');
    expect(carries(r2.state, s)).toBe(false);
    expect(carries(r2.state, P.kn)).toBe(false);
    expect(carries(r2.state, P.mk)).toBe(false);
  });

  it('keys_ready with a malformed key throws and keeps the session', () => {
    const r1 = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    expect(() =>
      step(r1.state, { type: 'keys_ready', signPk: ramp(31), kemPk: B.kemPk }, NOW),
    ).toThrow();
  });

  it('join_posted records the join id, persists it and starts polling', () => {
    const j = joined();
    expect(j.state.memory?.stage).toBe('waiting');
    expect(j.state.persisted).toMatchObject({ phase: 'joining', joinId: JOIN_ID });
    const r1 = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    const r2 = run(r1.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    const sigJoin = ed25519.sign(find(r2.effects, 'post_join').signInput, B.signSeed);
    const r3 = run(r2.state, { type: 'join_posted', joinId: JOIN_ID.slice(), sigJoin });
    expect(types(r3.effects)).toEqual(['persist', 'set_timer', 'poll_status']);
    expect(find(r3.effects, 'set_timer')).toEqual({
      type: 'set_timer',
      id: 'join_wait',
      atMs: NOW + JOIN_WAIT,
    });
    expect(find(r3.effects, 'persist').record).toMatchObject({ joinId: JOIN_ID });
    expect(find(r3.effects, 'poll_status')).toEqual({
      type: 'poll_status',
      call: { coupleId, joinId: JOIN_ID, jt: P.jt },
      pollAfterMs: JOIN_POLL_MS,
    });
  });

  it('a relay refusal of the join is start over', () => {
    const r1 = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    const r2 = run(r1.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    for (const [error, reason] of [
      ['expired', 'expired'],
      ['gone', 'expired'],
      ['pair_aborted', 'aborted'],
      ['used', 'relay_refused'],
      ['rate_limited', 'relay_refused'],
    ] as const) {
      const r = run(r2.state, { type: 'join_failed', error });
      expect(find(r.effects, 'show_start_over').reason).toBe(reason);
      expect(r.state).toEqual(IDLE);
    }
  });

  it("qr older than QR_TTL by the joiner's own clock is still accepted only by the inviter's rule", () => {
    // The QR carries no time. The joiner scans it "long after" it was shown and does not mind.
    const shownAt = NOW;
    const qrExpiresAtMs = shownAt + QR_TTL;
    const late = shownAt + QR_TTL * 10n;
    const onTime = run(
      IDLE,
      { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() },
      shownAt,
    );
    const tooLate = run(
      IDLE,
      { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() },
      late,
    );
    expect(types(tooLate.effects)).toEqual(types(onTime.effects));
    expect(types(tooLate.effects)).toEqual(['persist', 'generate_keys']);
    // It goes on to post its join with no age check at any later step.
    const j = joined(late);
    expect(j.state.memory?.stage).toBe('waiting');
    // The inviter's rule, with its own clock, is what refuses the late join.
    expect(() => j.qrExpiresFor(shownAt + 1000n, qrExpiresAtMs)).not.toThrow();
    let code = '';
    try {
      j.qrExpiresFor(late, qrExpiresAtMs);
    } catch (e) {
      code = e instanceof JoinError ? e.code : 'other';
    }
    expect(code).toBe('expired');
  });
});

// ---- polling ----

describe('JoinerSession: polling', () => {
  it('status pending keeps polling without state change', () => {
    const j = joined();
    const r = run(j.state, statusEvent({ status: 'pending' }), NOW + 2000n);
    expect(r.state).toBe(j.state);
    expect(r.effects).toEqual([
      {
        type: 'poll_status',
        call: { coupleId, joinId: JOIN_ID, jt: P.jt },
        pollAfterMs: JOIN_POLL_MS,
      },
    ]);
  });

  it("a rate limit slows the poll to the relay's hint, within a bound", () => {
    const j = joined();
    const slow = run(j.state, failure('rate_limited', 5000));
    expect(find(slow.effects, 'poll_status').pollAfterMs).toBe(5000);
    expect(slow.state).toBe(j.state);
    const quick = run(j.state, failure('rate_limited', 10));
    expect(find(quick.effects, 'poll_status').pollAfterMs).toBe(JOIN_POLL_MS);
    const hostile = run(j.state, failure('rate_limited', 3_600_000));
    expect(find(hostile.effects, 'poll_status').pollAfterMs).toBeLessThanOrEqual(30_000);
  });

  it('status pair_aborted starts over and wipes', () => {
    const j = joined();
    const secrets = memorySecrets(j.state);
    expect(secrets.length).toBeGreaterThan(0);
    const r = run(j.state, failure('pair_aborted'));
    expect(r.state).toEqual(IDLE);
    expect(types(r.effects)).toEqual([
      'persist',
      'wipe',
      'discard_keys',
      'cancel_timer',
      'cancel_timer',
      'cancel_timer',
      'show_start_over',
    ]);
    expect(find(r.effects, 'persist').record).toBeNull();
    for (const b of secrets) expect(find(r.effects, 'wipe').buffers).toContain(b);
    expect(find(r.effects, 'show_start_over')).toEqual({
      type: 'show_start_over',
      reason: 'aborted',
    });
  });

  it('status aborted, expired and the relay refusals that end a pairing start over', () => {
    const j = joined();
    const cases: Array<[JoinerEvent, string]> = [
      [statusEvent({ status: 'aborted' }), 'aborted'],
      [statusEvent({ status: 'expired' }), 'expired'],
      [failure('pair_aborted'), 'aborted'],
      [failure('expired'), 'expired'],
      // The space vanishing under a poll is the inviter ending the pairing (No, Cancel, its own
      // window): the code did not run out (rerun problem E). A real expiry says `expired`.
      [failure('gone'), 'aborted'],
      [failure('not_found'), 'aborted'],
      [failure('forbidden'), 'relay_refused'],
      [failure('unauthenticated'), 'relay_refused'],
      [failure('bad_request'), 'relay_refused'],
    ];
    for (const [event, reason] of cases) {
      const r = run(j.state, event);
      expect(find(r.effects, 'show_start_over').reason).toBe(reason);
      expect(r.state).toEqual(IDLE);
    }
  });

  it('a final status before the joiner confirmed is a protocol violation, not a pairing', () => {
    const j = joined();
    const r = run(j.state, FINAL);
    expect(r.state).toEqual(IDLE);
    expect(find(r.effects, 'show_start_over').reason).toBe('relay_refused');
    expect(types(r.effects)).not.toContain('persist_paired');
  });

  it('events that do not belong to the stage change nothing', () => {
    const j = joined();
    const stray: JoinerEvent[] = [
      { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk },
      { type: 'join_posted', joinId: JOIN_ID.slice(), sigJoin: ramp(64) },
      { type: 'join_failed', error: 'expired' },
      { type: 'welcome_failed', code: 'decrypt' },
      { type: 'confirm_failed', error: 'expired' },
      { type: 'welcome_wait_expired' },
    ];
    for (const event of stray) {
      const r = run(j.state, event, NOW + WELCOME_WAIT * 10n);
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(j.state);
    }
    expect(run(IDLE, { type: 'welcome_wait_expired' }).effects).toEqual([]);
    expect(run(IDLE, statusEvent({ status: 'pending' })).effects).toEqual([]);
  });
});

// ---- the welcome ----

describe('JoinerSession: the welcome', () => {
  it('an approved status opens the welcome with the inviter_id the relay reported', () => {
    const j = joined();
    const w = goodWelcome(j);
    const at = NOW + 7000n;
    const r = run(j.state, approved(w), at);
    expect(types(r.effects)).toEqual(['cancel_timer', 'set_timer', 'open_welcome']);
    expect(find(r.effects, 'set_timer')).toEqual({
      type: 'set_timer',
      id: 'welcome_wait',
      atMs: at + WELCOME_WAIT,
    });
    const open = find(r.effects, 'open_welcome').open;
    expect(open.inviterId).toEqual(A.id);
    expect(open.inviterFp).toEqual(inviterFp);
    expect(open.coupleId).toEqual(coupleId);
    expect(open.pairId).toEqual(P.pairId);
    expect(open.sk).toEqual(P.sk);
    expect(open.welcome).toEqual(w.welcome);
    expect(open.welcomeSig).toEqual(w.welcomeSig);
    expect(open.drJoiner).toEqual(j.drJoiner);
    expect(open.joinHash).toEqual(j.joinHash);
    expect('kemSk' in open).toBe(false);
    expect(r.state.memory).toMatchObject({ stage: 'opening', approvedAtMs: at });
  });

  it('approved_gone before the welcome is open starts over', () => {
    const j = joined();
    const gone = statusEvent({ status: 'approved_gone' });

    // Waiting: the relay says approved but holds no welcome, and this phone never opened one.
    const r1 = run(j.state, gone);
    expect(find(r1.effects, 'show_start_over').reason).toBe('welcome_rejected');
    expect(types(r1.effects)).not.toContain('open_welcome');
    expect(r1.state.persisted).toBeNull();

    // Opening: the welcome was read but is not open yet, so the same ruling holds.
    const opening = run(j.state, approved(goodWelcome(j)), NOW + 1000n);
    const r2 = run(opening.state, gone, NOW + 2000n);
    expect(find(r2.effects, 'show_start_over').reason).toBe('welcome_rejected');
    expect(r2.state.persisted).toBeNull();
  });

  it('a malformed approved status starts over without opening anything', () => {
    const j = joined();
    const w = goodWelcome(j);
    const bad: JoinerEvent[] = [
      statusEvent({
        status: 'approved',
        inviterId: ramp(15),
        welcome: w.welcome,
        welcomeSig: w.welcomeSig,
      }),
      statusEvent({
        status: 'approved',
        inviterId: A.id,
        welcome: w.welcome,
        welcomeSig: ramp(63),
      }),
      statusEvent({
        status: 'approved',
        inviterId: A.id,
        welcome: new Uint8Array(0),
        welcomeSig: w.welcomeSig,
      }),
    ];
    for (const event of bad) {
      const r = run(j.state, event);
      expect(find(r.effects, 'show_start_over').reason).toBe('welcome_rejected');
      expect(types(r.effects)).not.toContain('open_welcome');
    }
  });

  it('a repeated approved status while opening does nothing', () => {
    const j = joined();
    const w = goodWelcome(j);
    const r1 = run(j.state, approved(w), NOW + 1000n);
    const r2 = run(r1.state, approved(w), NOW + 3000n);
    expect(r2.effects).toEqual([]);
    expect(r2.state).toBe(r1.state);
    // The deadline stays where the first approval put it.
    expect(r2.state.memory).toMatchObject({ approvedAtMs: NOW + 1000n });
  });

  it('welcome with a wrong inviter_id starts over', () => {
    const j = joined();
    // Sealed with another device's id in the AAD but A's DR in the roster: it decrypts for a
    // joiner told that id, and the roster check refuses it.
    const w = handWelcome(j, { inviterId: C.id });
    const r1 = run(j.state, approved(w, w.inviterId));
    const event = driverOpens(find(r1.effects, 'open_welcome'));
    expect(event).toEqual({ type: 'welcome_failed', code: 'inviter_id' });
    const r2 = run(r1.state, event);
    expect(find(r2.effects, 'show_start_over')).toEqual({
      type: 'show_start_over',
      reason: 'welcome_rejected',
      welcomeCode: 'inviter_id',
    });
    expect(r2.state).toEqual(IDLE);
    // A relay that reports a different inviter_id for a good welcome fails to decrypt.
    const good = goodWelcome(j);
    const r3 = run(j.state, approved(good, C.id));
    expect(driverOpens(find(r3.effects, 'open_welcome'))).toEqual({
      type: 'welcome_failed',
      code: 'decrypt',
    });
  });

  it('welcome whose DR does not hash to inviter_fp starts over', () => {
    const j = joined();
    // A genuine, self-consistent welcome from a device the QR did not name.
    const w = handWelcome(j, { rosterDevice: C });
    const r1 = run(j.state, approved(w, w.inviterId));
    const event = driverOpens(find(r1.effects, 'open_welcome'));
    expect(event).toEqual({ type: 'welcome_failed', code: 'inviter_fp' });
    const r2 = run(r1.state, event);
    expect(find(r2.effects, 'show_start_over').reason).toBe('welcome_rejected');
    expect(r2.state).toEqual(IDLE);
  });

  it('welcome signed for another joiner starts over', () => {
    const j = joined();
    const w = handWelcome(j, { sigJoinHash: ramp(32, 9) });
    const r1 = run(j.state, approved(w, w.inviterId));
    const event = driverOpens(find(r1.effects, 'open_welcome'));
    expect(event).toEqual({ type: 'welcome_failed', code: 'welcome_sig' });
    const r2 = run(r1.state, event);
    expect(find(r2.effects, 'show_start_over').reason).toBe('welcome_rejected');
    expect(r2.state).toEqual(IDLE);
    // The same for a welcome sealed to another joiner's keys.
    const other = device(9);
    const otherJoin = { ...j, drJoiner: encodeDR(other.dr(1)) };
    const foreign = goodWelcome(otherJoin);
    const r3 = run(j.state, approved(foreign));
    expect(driverOpens(find(r3.effects, 'open_welcome'))).toMatchObject({ type: 'welcome_failed' });
  });

  it('welcome_failed wipes everything and discards the keys', () => {
    const j = joined();
    const r1 = run(j.state, approved(goodWelcome(j)));
    const secrets = memorySecrets(r1.state);
    const r2 = run(r1.state, { type: 'welcome_failed', code: 'decrypt' });
    expect(types(r2.effects)).toEqual([
      'persist',
      'wipe',
      'discard_keys',
      'cancel_timer',
      'cancel_timer',
      'cancel_timer',
      'show_start_over',
    ]);
    for (const b of secrets) expect(find(r2.effects, 'wipe').buffers).toContain(b);
    expect(find(r2.effects, 'persist').record).toBeNull();
  });

  it('no valid welcome within WELCOME_WAIT after approval starts over', () => {
    const j = joined();
    const approvedAt = NOW + 4000n;
    const r1 = run(j.state, approved(goodWelcome(j)), approvedAt);
    // Early: the timer cannot fire before its deadline, so an early event changes nothing.
    const early = run(r1.state, { type: 'welcome_wait_expired' }, approvedAt + WELCOME_WAIT - 1n);
    expect(early.effects).toEqual([]);
    expect(early.state).toBe(r1.state);
    const r2 = run(r1.state, { type: 'welcome_wait_expired' }, approvedAt + WELCOME_WAIT);
    expect(find(r2.effects, 'show_start_over').reason).toBe('welcome_timeout');
    expect(types(r2.effects)).toContain('wipe');
    expect(r2.state).toEqual(IDLE);
  });

  it('no valid welcome 2 minutes after the join was posted starts over even if approval never came', () => {
    const postedAt = NOW + 1000n;
    const j = joined(postedAt);
    expect(j.state.memory).toMatchObject({
      stage: 'waiting',
      joinDeadlineMs: postedAt + JOIN_WAIT,
    });
    // Pending answers do not move the deadline.
    const pending = run(j.state, statusEvent({ status: 'pending' }), postedAt + 60_000n);
    expect(pending.state).toBe(j.state);
    const early = run(j.state, { type: 'join_wait_expired' }, postedAt + JOIN_WAIT - 1n);
    expect(early.effects).toEqual([]);
    expect(early.state).toBe(j.state);
    const secrets = memorySecrets(j.state);
    const r = run(j.state, { type: 'join_wait_expired' }, postedAt + JOIN_WAIT);
    expect(find(r.effects, 'show_start_over').reason).toBe('welcome_timeout');
    expect(types(r.effects)).toContain('wipe');
    for (const b of secrets) expect(find(r.effects, 'wipe').buffers).toContain(b);
    expect(r.effects.filter((e) => e.type === 'cancel_timer')).toContainEqual({
      type: 'cancel_timer',
      id: 'join_wait',
    });
    expect(r.state).toEqual(IDLE);
    // It also bounds an approval whose welcome is still being opened.
    const opening = run(j.state, approved(goodWelcome(j)), postedAt + JOIN_WAIT - 1000n);
    const late = run(opening.state, { type: 'join_wait_expired' }, postedAt + JOIN_WAIT);
    expect(find(late.effects, 'show_start_over').reason).toBe('welcome_timeout');
  });

  it('join_wait is cancelled when the welcome opens', () => {
    const j = joined();
    const c = confirming(j);
    expect(c.r2.effects).toContainEqual({ type: 'cancel_timer', id: 'join_wait' });
    // And it is cancelled on every start over.
    const r = run(j.state, { type: 'give_up' });
    expect(r.effects).toContainEqual({ type: 'cancel_timer', id: 'join_wait' });
  });

  it('join_wait_expired after the welcome opened is ignored', () => {
    const c = confirming(joined());
    const r = run(c.state, { type: 'join_wait_expired' }, NOW + JOIN_WAIT * 5n);
    expect(r.effects).toEqual([]);
    expect(r.state).toBe(c.state);
    const done = run(c.state, FINAL).state;
    expect(run(done, { type: 'join_wait_expired' }, NOW + JOIN_WAIT * 5n).effects).toEqual([]);
    expect(run(IDLE, { type: 'join_wait_expired' }, NOW + JOIN_WAIT * 5n).effects).toEqual([]);
  });

  it('welcome_wait_expired after the welcome opened is ignored', () => {
    const c = confirming(joined());
    const r = run(c.state, { type: 'welcome_wait_expired' }, NOW + WELCOME_WAIT * 5n);
    expect(r.effects).toEqual([]);
    expect(r.state).toBe(c.state);
  });

  it('a driver that reports an opened welcome with the wrong inviter or couple is refused', () => {
    const j = joined();
    const r1 = run(j.state, approved(goodWelcome(j)));
    const opened = openWelcome({ ...find(r1.effects, 'open_welcome').open, kemSk: B.kemSk });
    const wrongFp = {
      ...opened,
      inviter: { ...opened.inviter, dr: C.dr(0) },
      roster: [{ ...opened.inviter, dr: C.dr(0) }],
    };
    const wrongNonce = { ...opened, coupleNonce: ramp(32, 99) };
    const wrongEpoch = { ...opened, epoch: 2 };
    const noRoster = { ...opened, roster: [] };
    for (const bad of [wrongFp, wrongNonce, wrongEpoch, noRoster]) {
      const r = run(r1.state, { type: 'welcome_opened', opened: bad });
      expect(find(r.effects, 'show_start_over').reason).toBe('welcome_rejected');
      expect(types(r.effects)).not.toContain('post_confirm');
    }
  });
});

// ---- confirm, final and the hand-off of CK_1 ----

describe('JoinerSession: confirm and final', () => {
  it('a good welcome deletes the welcome, confirms and keeps polling', () => {
    const j = joined();
    const c = confirming(j);
    expect(types(c.r2.effects)).toEqual([
      'cancel_timer',
      'cancel_timer',
      'wipe',
      'delete_welcome',
      'post_confirm',
      'poll_status',
    ]);
    const call = { coupleId, joinId: JOIN_ID, jt: P.jt };
    expect(c.r2.effects.filter((e) => e.type === 'cancel_timer')).toEqual([
      { type: 'cancel_timer', id: 'welcome_wait' },
      { type: 'cancel_timer', id: 'join_wait' },
    ]);
    expect(find(c.r2.effects, 'delete_welcome').call).toEqual(call);
    expect(find(c.r2.effects, 'post_confirm').call).toEqual(call);
    expect(find(c.r2.effects, 'poll_status')).toEqual({
      type: 'poll_status',
      call,
      pollAfterMs: JOIN_POLL_MS,
    });
    // The wipe drops sk, which the joiner no longer needs.
    expect(find(c.r2.effects, 'wipe').buffers).toEqual([P.sk]);
  });

  it('CONFIRM is the one the inviter verifies with its own CK_1', () => {
    const j = joined();
    const c = confirming(j);
    const w = goodWelcome(j);
    const confirm = find(c.r2.effects, 'post_confirm').confirm;
    const params = {
      confirmKey: confirmKey(CK, coupleId),
      coupleId,
      pairId: P.pairId,
      joinHash: j.joinHash,
      welcomeBlob: w.welcome,
    };
    expect(confirm).toEqual(confirmMac(params));
    expect(verifyConfirm({ ...params, confirm })).toBe(true);
  });

  it('ck_1 is held in memory until status final then persisted before show_paired', () => {
    const j = joined();
    const c = confirming(j);
    // Held in memory, not in anything that persists.
    expect(c.state.memory).toMatchObject({ stage: 'confirming' });
    expect(equalBytes((c.state.memory as { ck: Uint8Array }).ck, CK)).toBe(true);
    expect(c.state.persisted).toMatchObject({ phase: 'joining' });
    expect(carries(c.state.persisted, CK)).toBe(false);
    for (const e of [...c.r1.effects, ...c.r2.effects]) {
      if (e.type === 'persist') expect(carries(e.record, CK)).toBe(false);
      expect(e.type).not.toBe('persist_paired');
    }
    // Pending and a repeated approved status keep waiting.
    const wait = run(c.state, statusEvent({ status: 'pending' }), NOW + 9000n);
    expect(types(wait.effects)).toEqual(['poll_status']);
    expect(wait.state).toBe(c.state);
    // So does approved with the welcome already deleted: it is this phone's own deletion.
    const gone = run(c.state, statusEvent({ status: 'approved_gone' }), NOW + 9500n);
    expect(types(gone.effects)).toEqual(['poll_status']);
    expect(gone.state).toBe(c.state);

    const r = run(c.state, FINAL, NOW + 12_000n);
    expect(types(r.effects)).toEqual(['persist_paired', 'wipe', 'cancel_timer', 'show_paired']);
    const record = find(r.effects, 'persist_paired').record;
    expect(record).toEqual({
      role: 'joiner',
      coupleId,
      phase: 'final',
      coupleNonce,
      epoch: 1,
      coupleKeyCk1: CK,
      roster: [{ dr: A.dr(0), status: 0, finalCounter: 0n, authority: 0 }],
    });
    expect(find(r.effects, 'show_paired')).toEqual({ type: 'show_paired', inviterName: 'Alex' });
    expect(r.state).toEqual({ persisted: record });
  });

  it('persist_paired is the only effect that carries secrets and precedes show_paired', () => {
    const j = joined();
    const all: JoinerEffect[] = [];
    const first = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    all.push(...first.effects);
    const c = confirming(j);
    all.push(...c.r1.effects, ...c.r2.effects);
    const fin = run(c.state, FINAL);
    all.push(...fin.effects);
    const idx = (t: string) => all.findIndex((e) => e.type === t);
    expect(idx('persist_paired')).toBeGreaterThanOrEqual(0);
    expect(idx('persist_paired')).toBeLessThan(idx('show_paired'));
    // Of every effect, only persist_paired (to store it) and wipe (to zero the memory copy) hold
    // the couple key. Nothing else the driver sees carries CK_1.
    for (const e of all) {
      if (e.type === 'persist_paired') expect(carries(e, CK)).toBe(true);
      else if (e.type === 'wipe') continue;
      else expect(carries(e, CK)).toBe(false);
    }
    expect(all.filter((e) => e.type === 'persist_paired')).toHaveLength(1);
    // The persisted record is a copy, so the driver can zero the memory buffer (wipe) afterwards.
    const wipe = find(fin.effects, 'wipe');
    const rec = find(fin.effects, 'persist_paired').record;
    expect(wipe.buffers).not.toContain(rec.coupleKeyCk1);
    expect(wipe.buffers.some((b) => equalBytes(b, CK))).toBe(true);
  });

  it('nothing is persisted before final', () => {
    // Every persist effect of a whole pairing before `final` is a joining record: ids and
    // fingerprints, none of s, jt, sk, mk, kn, CK_1 or the keys.
    const j = joined();
    const c = confirming(j);
    const scan = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    const k = run(scan.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    const sig = ed25519.sign(find(k.effects, 'post_join').signInput, B.signSeed);
    const p = run(k.state, { type: 'join_posted', joinId: JOIN_ID.slice(), sigJoin: sig });
    const persists = [
      ...scan.effects,
      ...k.effects,
      ...p.effects,
      ...c.r1.effects,
      ...c.r2.effects,
    ].filter((e) => e.type === 'persist' || e.type === 'persist_paired');
    expect(persists.length).toBeGreaterThan(0);
    for (const e of persists) {
      expect(e.type).toBe('persist');
      if (e.type !== 'persist') continue;
      expect(e.record?.phase).toBe('joining');
      for (const secret of [s, P.jt, P.sk, P.mk, P.kn, CK, B.signSeed, B.kemSeed, B.kemSk]) {
        expect(carries(e.record, secret)).toBe(false);
      }
    }
    // And the state's persisted half stays a joining record until final.
    for (const st of [scan.state, k.state, p.state, c.state]) {
      expect(st.persisted?.phase).toBe('joining');
    }
  });

  it('after final the state holds nothing in memory and the pairing secrets are wiped', () => {
    const c = confirming(joined());
    const secrets = memorySecrets(c.state);
    expect(secrets.length).toBeGreaterThan(0);
    const r = run(c.state, FINAL);
    expect(r.state.memory).toBeUndefined();
    for (const b of secrets) expect(find(r.effects, 'wipe').buffers).toContain(b);
  });

  it('a rejected CONFIRM is start over', () => {
    const c = confirming(joined());
    const r = run(c.state, { type: 'confirm_failed', error: 'pair_aborted' });
    expect(find(r.effects, 'show_start_over').reason).toBe('aborted');
    expect(types(r.effects)).toContain('wipe');
    expect(r.state).toEqual(IDLE);
  });

  it('status aborted after the confirm is start over and wipes CK_1', () => {
    const c = confirming(joined());
    const secrets = memorySecrets(c.state);
    const r = run(c.state, statusEvent({ status: 'aborted' }));
    expect(r.state).toEqual(IDLE);
    for (const b of secrets) expect(find(r.effects, 'wipe').buffers).toContain(b);
    expect(types(r.effects)).not.toContain('persist_paired');
  });

  it('a repeated final after pairing changes nothing', () => {
    const c = confirming(joined());
    const done = run(c.state, FINAL);
    const again = run(done.state, FINAL);
    expect(again.effects).toEqual([]);
    expect(again.state).toBe(done.state);
  });
});

// ---- show_confirming ----

const CONFIRM_POSTED: JoinerEvent = { type: 'confirm_posted' };

describe('JoinerSession: show_confirming', () => {
  it('emits show_confirming once, when the relay accepted CONFIRM, with the inviter name opened from the welcome', () => {
    const c = confirming(joined());
    // Opening the welcome only sends CONFIRM; the relay has not said yes yet.
    expect(types([...c.r1.effects, ...c.r2.effects])).not.toContain('show_confirming');
    const r = run(c.state, CONFIRM_POSTED, NOW + 6000n);
    expect(r.effects).toEqual([{ type: 'show_confirming', inviterName: 'Alex' }]);
    // The pairing carries on: still confirming, still holding CK_1, nothing stored.
    expect(r.state.memory).toMatchObject({ stage: 'confirming' });
    expect(r.state.persisted).toBe(c.state.persisted);
    expect(equalBytes((r.state.memory as { ck: Uint8Array }).ck, CK)).toBe(true);
  });

  it('never emits show_confirming before a verified welcome', () => {
    const j = joined();
    const scan = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    const keys = run(scan.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    const r1 = run(j.state, approved(goodWelcome(j)), NOW + 5000n);
    const open = find(r1.effects, 'open_welcome');
    const bad = run(r1.state, { type: 'welcome_failed', code: 'welcome_sig' }, NOW + 5000n);
    // Idle, keys, posting, waiting and opening states, and a welcome that failed to open.
    for (const state of [IDLE, scan.state, keys.state, j.state, r1.state, bad.state]) {
      const r = run(state, CONFIRM_POSTED, NOW + 5000n);
      expect(r.effects).toEqual([]);
      expect(r.state).toBe(state);
    }
    // A welcome that opens but fails the reducer's own checks never reaches confirming either.
    const opened = driverOpens(open);
    if (opened.type !== 'welcome_opened') throw new Error('welcome did not open');
    const wrongEpoch = run(r1.state, {
      type: 'welcome_opened',
      opened: { ...opened.opened, epoch: 2 },
    });
    expect(types(wrongEpoch.effects)).not.toContain('show_confirming');
    expect(run(wrongEpoch.state, CONFIRM_POSTED).effects).toEqual([]);
  });

  it('does not emit it again on a CONFIRM retry', () => {
    const c = confirming(joined());
    const first = run(c.state, CONFIRM_POSTED, NOW + 6000n);
    expect(types(first.effects)).toEqual(['show_confirming']);
    // A retried POST that the relay accepts later answers the same event again.
    const again = run(first.state, CONFIRM_POSTED, NOW + 16_000n);
    expect(again.effects).toEqual([]);
    expect(again.state).toBe(first.state);
    // Polling carries on and nothing else re-emits it.
    const pending = run(first.state, statusEvent({ status: 'pending' }), NOW + 17_000n);
    expect(types(pending.effects)).toEqual(['poll_status']);
  });

  it('does not emit it after start over', () => {
    const c = confirming(joined());
    for (const over of [
      { type: 'give_up' } as JoinerEvent,
      { type: 'confirm_failed', error: 'pair_aborted' } as JoinerEvent,
      statusEvent({ status: 'aborted' }),
    ]) {
      const dropped = run(c.state, over);
      expect(dropped.state).toEqual(IDLE);
      const late = run(dropped.state, CONFIRM_POSTED);
      expect(late.effects).toEqual([]);
      expect(late.state).toBe(dropped.state);
    }
    // After final the pairing is stored and a late answer changes nothing.
    const done = run(c.state, FINAL);
    expect(run(done.state, CONFIRM_POSTED).effects).toEqual([]);
  });
});

// ---- the human and restarts ----

describe('JoinerSession: give up and restart', () => {
  it('give_up starts over from every live stage and wipes every secret buffer', () => {
    const j = joined();
    const scan = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    const keys = run(scan.state, { type: 'keys_ready', signPk: B.signPk, kemPk: B.kemPk });
    const opening = run(j.state, approved(goodWelcome(j)));
    const conf = confirming(j);
    const stages = [scan.state, keys.state, j.state, opening.state, conf.state];
    expect(stages.map((x) => x.memory?.stage)).toEqual([
      'keys',
      'posting',
      'waiting',
      'opening',
      'confirming',
    ]);
    for (const state of stages) {
      const secrets = memorySecrets(state);
      expect(secrets.length).toBeGreaterThan(0);
      const r = run(state, { type: 'give_up' });
      expect(find(r.effects, 'show_start_over').reason).toBe('gave_up');
      expect(find(r.effects, 'persist').record).toBeNull();
      expect(types(r.effects)).toContain('discard_keys');
      const wipe = find(r.effects, 'wipe');
      for (const b of secrets) expect(wipe.buffers).toContain(b);
      expect(r.state).toEqual(IDLE);
    }
  });

  it('wipe carries every secret buffer', () => {
    // The driver zero-fills what `wipe` names. Afterwards no secret byte string is left in the
    // memory the old state held.
    const builders: Array<() => JoinerSessionState> = [
      () => joined().state,
      () => {
        const j = joined();
        return run(j.state, approved(goodWelcome(j))).state;
      },
      () => confirming(joined()).state,
    ];
    for (const build of builders) {
      const state = build();
      const secrets = memorySecrets(state);
      expect(secrets.length).toBeGreaterThan(0);
      expect(secrets.some((b) => b.some((x) => x !== 0))).toBe(true);
      const r = step(state, { type: 'give_up' }, NOW);
      for (const b of find(r.effects, 'wipe').buffers) b.fill(0);
      for (const b of secrets) expect(b.every((x) => x === 0)).toBe(true);
    }
  });

  it('give_up with no live pairing, or after pairing, does nothing', () => {
    expect(run(IDLE, { type: 'give_up' }).effects).toEqual([]);
    const done = run(confirming(joined()).state, FINAL).state;
    const r = run(done, { type: 'give_up' });
    expect(r.effects).toEqual([]);
    expect(r.state).toBe(done);
  });

  it('restart while joining is start over', () => {
    // A reloaded record: the secrets were memory only, so there is nothing to resume.
    const reloaded: JoinerSessionState = {
      persisted: {
        role: 'joiner',
        coupleId,
        phase: 'joining',
        pairId: P.pairId,
        inviterFp,
        joinId: JOIN_ID,
        startedAtMs: NOW,
      },
    };
    const r = run(reloaded, { type: 'restart' }, NOW + 60_000n);
    expect(types(r.effects)).toEqual(['persist', 'discard_keys', 'show_start_over']);
    expect(find(r.effects, 'persist').record).toBeNull();
    expect(find(r.effects, 'show_start_over').reason).toBe('restart');
    expect(r.state).toEqual(IDLE);
    // Before the join id is known too.
    const early = run(
      { persisted: { ...(reloaded.persisted as object), joinId: null } as PersistedJoiner },
      { type: 'restart' },
    );
    expect(find(early.effects, 'show_start_over').reason).toBe('restart');
  });

  it('restart with nothing stored, or with a finished pairing, does nothing', () => {
    expect(run(IDLE, { type: 'restart' }).effects).toEqual([]);
    const done = run(confirming(joined()).state, FINAL).state;
    expect(run(done, { type: 'restart' }).effects).toEqual([]);
  });
});

describe('JoinerSession: the QR payload', () => {
  it('uses what the QR says and nothing else about the inviter', () => {
    const qr = decodeQr(QR);
    expect(qr.inviterFp).toEqual(inviterFp);
    const r = run(IDLE, { type: 'scanned', qr: QR.slice(), self: SELF, entropy: entropy() });
    expect(find(r.effects, 'persist').record).toMatchObject({ inviterFp, coupleId });
  });
});
