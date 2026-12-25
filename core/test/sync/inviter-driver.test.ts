import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it, vi } from 'vitest';
import { equalBytes } from '../../src/sync/bytes';
import { xwingKeypair } from '../../src/sync/hybrid';
import {
  createInviterDriver,
  FINALIZE_RETRY_MIN_MS,
  FINALIZE_SLOW_MS,
  FINALIZE_TIMER,
  QR_TIMER,
  YESNO_TIMER,
} from '../../src/sync/inviter-driver';
import type { InviterUi } from '../../src/sync/inviter-driver';
import type { InviterSelf } from '../../src/sync/inviter-session';
import { coupleIdOf, fpOf } from '../../src/sync/kdf';
import { encodeDR, makeDeviceRecord } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import { QR_TTL_MS, YESNO_TTL_MS } from '../../src/sync/limits';
import {
  confirmKey,
  confirmMac,
  decodeQr,
  joinHash,
  joinMac,
  openWelcome,
  sealName,
  sigJoinInput,
} from '../../src/sync/pairing';
import type { JoinFields, Pairing } from '../../src/sync/pairing';
import type { PersistedInviter, PersistedPairing, RelayMessage } from '../../src/sync/ports';
import { allZero, flush, hex, ramp } from './driver-helpers';
import {
  FakeClock,
  FakeKeys,
  FakeOutbox,
  FakeRandom,
  FakeStore,
  FakeTimer,
  ReferenceStore,
} from './fakes';
import { ScriptedTransport } from './scripted-transport';

// The driver is observed through two spies on pure modules: every pairing derivation (to prove
// jt, sk, kn and mk end up zeroed) and every `wipe` effect the reducer returns (to prove the
// buffers it names end up zeroed, and that they held real secrets when it named them).
const spy = vi.hoisted(() => ({
  recording: true,
  derived: [] as Array<{ keys: Pairing; snapshot: Pairing }>,
  wipes: [] as Array<{ buffers: Uint8Array[]; snapshots: Uint8Array[] }>,
}));

vi.mock('../../src/sync/pairing', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sync/pairing')>();
  return {
    ...real,
    derivePairing: (s: Uint8Array, coupleId: Uint8Array) => {
      const keys = real.derivePairing(s, coupleId);
      if (spy.recording) {
        spy.derived.push({
          keys,
          snapshot: {
            jt: keys.jt.slice(),
            sk: keys.sk.slice(),
            kn: keys.kn.slice(),
            mk: keys.mk.slice(),
            pairId: keys.pairId.slice(),
          },
        });
      }
      return keys;
    },
  };
});

vi.mock('../../src/sync/inviter-session', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sync/inviter-session')>();
  return {
    ...real,
    step: (...args: Parameters<typeof real.step>) => {
      const r = real.step(...args);
      for (const e of r.effects) {
        if (e.type === 'wipe') {
          spy.wipes.push({ buffers: e.buffers, snapshots: e.buffers.map((b) => b.slice()) });
        }
      }
      return r;
    },
  };
});

declare const console: Record<
  'log' | 'info' | 'warn' | 'error' | 'debug',
  (...a: unknown[]) => void
>;

/** Derives without the spy seeing it: the joiner's own work is not the driver's. */
function unrecorded<T>(fn: () => T): T {
  spy.recording = false;
  try {
    return fn();
  } finally {
    spy.recording = true;
  }
}

const NOW = 1_800_000_000_000n;
const QR_TTL = BigInt(QR_TTL_MS);
const YESNO_TTL = BigInt(YESNO_TTL_MS);

// ---- the joiner's device, as the test plays it ----

type Joiner = {
  signSk: Uint8Array;
  kemSk: Uint8Array;
  dr: DeviceRecord;
};

function joinerDevice(n: number): Joiner {
  const signSk = ramp(32, n);
  const signPk = ed25519.getPublicKey(signSk);
  const { kemPk, kemSk } = xwingKeypair(ramp(32, 100 + n));
  return { signSk, kemSk, dr: makeDeviceRecord({ slot: 1, signPk, kemPk }) };
}

const B = joinerDevice(2);
const C = joinerDevice(3);

/** What a joiner holds after reading the QR and building its join. */
type Join = {
  frame: Extract<RelayMessage, { t: 'join_request' }>;
  fields: JoinFields;
  P: Pairing;
  coupleId: Uint8Array;
  hash: Uint8Array;
  s: Uint8Array;
};

function buildJoin(dev: Joiner, qr: Uint8Array, joinIdAt = 40): Join {
  return unrecorded(() => {
    const q = decodeQr(qr);
    // The relay's join id is its own; the joiner derives from the QR.
    const { derivePairing } = realPairing;
    const P = derivePairing(q.s, q.coupleId);
    const drJoiner = encodeDR(dev.dr);
    const nameNonce = ramp(24, 150 + dev.dr.deviceId[0]!);
    const nameCt = sealName({
      kn: P.kn,
      nameNonce,
      coupleId: q.coupleId,
      deviceId: dev.dr.deviceId,
      displayName: 'Sam',
      deviceModel: 'Pixel 9',
    });
    const base: JoinFields = {
      coupleId: q.coupleId,
      pairId: P.pairId,
      drJoiner,
      nameNonce,
      nameCt,
    };
    const mac = joinMac(P.mk, base);
    const sigJoin = ed25519.sign(sigJoinInput(base), dev.signSk);
    const fields: JoinFields = { ...base, mac, sigJoin };
    return {
      frame: {
        t: 'join_request',
        joinId: ramp(16, joinIdAt),
        drJoiner,
        nameNonce,
        nameCt,
        mac,
        sigJoin,
      },
      fields,
      P,
      coupleId: q.coupleId,
      hash: joinHash(fields),
      s: q.s,
    };
  });
}

// `vi.mock` replaced `derivePairing` for the driver; the joiner side uses the real one.
const realPairing =
  await vi.importActual<typeof import('../../src/sync/pairing')>('../../src/sync/pairing');

// ---- ports and the UI recorder ----

class FlakyKeys extends FakeKeys {
  failSign: Error | null = null;

  override sign(message: Uint8Array): Promise<Uint8Array> {
    if (this.failSign) {
      const e = this.failSign;
      this.failSign = null;
      return Promise.reject(e);
    }
    return super.sign(message);
  }
}

class FlakyOutbox extends FakeOutbox {
  failNext = false;
  attempts = 0;

  override enqueuePrePairing(p: Parameters<FakeOutbox['enqueuePrePairing']>[0]): Promise<void> {
    this.attempts += 1;
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('disk full'));
    }
    return super.enqueuePrePairing(p);
  }
}

function makeUi() {
  const log = {
    qrs: [] as Array<{ copy: Uint8Array; ref: Uint8Array; expiresAtMs: bigint }>,
    allow: [] as Array<[string, string]>,
    yesno: [] as Array<[string, string]>,
    notices: [] as string[],
    noticeDetails: [] as Array<{ retryAfterMs?: number } | undefined>,
    paired: [] as Array<[string, string]>,
  };
  const ui: InviterUi = {
    showQr: (qr, expiresAtMs) => log.qrs.push({ copy: qr.slice(), ref: qr, expiresAtMs }),
    promptAllow: (n, m) => log.allow.push([n, m]),
    promptYesNo: (n, m) => log.yesno.push([n, m]),
    notice: (c, detail) => {
      log.notices.push(c);
      log.noticeDetails.push(detail);
    },
    paired: (n, m) => log.paired.push([n, m]),
  };
  return { ui, log };
}

type Shared = {
  store?: FakeStore;
  keys?: FlakyKeys;
  clock?: FakeClock;
  transport?: ScriptedTransport;
  outbox?: FlakyOutbox;
  random?: FakeRandom;
  self?: InviterSelf;
};

async function makeRig(shared: Shared = {}) {
  const clock = shared.clock ?? new FakeClock(NOW);
  const timer = new FakeTimer(clock);
  const store = shared.store ?? new FakeStore();
  const transport = shared.transport ?? new ScriptedTransport();
  const keys = shared.keys ?? new FlakyKeys();
  const outbox = shared.outbox ?? new FlakyOutbox();
  const random = shared.random ?? new FakeRandom(9);
  let self = shared.self;
  if (!self) {
    const { signPk, kemPk } = await keys.generateDevice({ sign: ramp(32, 1), kem: ramp(32, 101) });
    self = { dr: makeDeviceRecord({ slot: 0, signPk, kemPk }), name: 'Alex', relayId: 0 };
  }
  const { ui, log } = makeUi();
  const driver = createInviterDriver({ transport, keys, clock, timer, random, store, outbox }, ui, {
    self,
  });
  return { driver, clock, timer, store, transport, keys, outbox, random, ui, log, self };
}
type Rig = Awaited<ReturnType<typeof makeRig>>;

async function stored(store: FakeStore): Promise<PersistedInviter> {
  const rec: PersistedPairing | null = await store.load();
  if (!rec || rec.role !== 'inviter') throw new Error('no inviter record stored');
  return rec;
}

const lastQr = (r: Rig) => {
  const q = r.log.qrs[r.log.qrs.length - 1];
  if (!q) throw new Error('no QR shown');
  return q.copy;
};

/** start(), then the joiner reads the QR and posts its join; the Allow prompt is up. */
async function toLocked(r: Rig, dev: Joiner = B): Promise<Join> {
  await r.driver.start();
  await flush();
  const join = buildJoin(dev, lastQr(r));
  r.transport.push(join.frame);
  await flush();
  return join;
}

/** Allow, the joiner opens the welcome and sends CONFIRM; the yes/no question is up. */
async function toAskedYesNo(r: Rig, join: Join, dev: Joiner = B) {
  await r.driver.allow();
  await flush();
  const decision = r.transport.named('putDecision')[0];
  if (!decision || !decision.approve) throw new Error('no approval sent');
  const opened = unrecorded(() =>
    openWelcome({
      kemSk: dev.kemSk,
      sk: join.P.sk,
      welcome: decision.welcome,
      welcomeSig: decision.welcomeSig,
      coupleId: join.coupleId,
      pairId: join.P.pairId,
      inviterId: r.self.dr.deviceId,
      inviterFp: fpOf(encodeDR(r.self.dr)),
      drJoiner: encodeDR(dev.dr),
      joinHash: join.hash,
    }),
  );
  const confirm = confirmMac({
    confirmKey: confirmKey(opened.ck, join.coupleId),
    coupleId: join.coupleId,
    pairId: join.P.pairId,
    joinHash: join.hash,
    welcomeBlob: decision.welcome,
  });
  r.transport.push({ t: 'join_confirm', joinId: join.frame.joinId, confirm });
  await flush();
  return { ck: opened.ck, confirm, welcome: decision.welcome };
}

async function toPaired(r: Rig) {
  const join = await toLocked(r);
  const asked = await toAskedYesNo(r, join);
  await r.driver.yes();
  await flush();
  return { join, ...asked };
}

describe('the inviter driver', () => {
  it('commit rejects: the Allow prompt is never shown', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    const join = buildJoin(B, lastQr(r));

    r.store.failNextCommit(new Error('disk full'));
    r.transport.push(join.frame);
    await flush();

    expect(r.log.allow).toEqual([]);
    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.driver.phase()).toBe('invite');
    expect((await stored(r.store)).phase).toBe('invite');

    // The relay re-sends the join after a reconnect: now the lock is stored, then the prompt shows.
    r.transport.push(join.frame);
    await flush();
    expect((await stored(r.store)).phase).toBe('locked');
    expect(r.log.allow).toEqual([['Sam', 'Pixel 9']]);
  });

  it('wipe zero-fills s, sk, mk, kn and CK', async () => {
    const r = await makeRig();
    const { join, ck } = await toPaired(r);
    expect(r.log.paired).toEqual([['Sam', 'Pixel 9']]);

    // Every buffer a `wipe` effect named is zero now, and held a real value when it was named.
    expect(spy.wipes.length).toBeGreaterThan(0);
    for (const w of spy.wipes) {
      w.buffers.forEach((b, i) => {
        expect(allZero(b)).toBe(true);
        expect(allZero(w.snapshots[i]!)).toBe(false);
      });
    }
    const wiped = spy.wipes.flatMap((w) => w.snapshots);
    expect(wiped.some((b) => equalBytes(b, join.s))).toBe(true);
    expect(wiped.some((b) => equalBytes(b, ck))).toBe(true);

    // Every key the driver and the reducer derived from s is zero: jt, sk, kn and mk.
    expect(spy.derived.length).toBeGreaterThan(0);
    for (const d of spy.derived) {
      for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
        expect(allZero(d.snapshot[k])).toBe(false);
        expect(allZero(d.keys[k])).toBe(true);
      }
    }
    // The sk, kn and mk the joiner derived for itself are the same values, held by the test.
    expect(spy.derived.some((d) => equalBytes(d.snapshot.sk, join.P.sk))).toBe(true);
    expect(spy.derived.some((d) => equalBytes(d.snapshot.kn, join.P.kn))).toBe(true);
    expect(spy.derived.some((d) => equalBytes(d.snapshot.mk, join.P.mk))).toBe(true);
  });

  it('show_qr zero-fills its buffer once the UI callback returned', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    const shown = r.log.qrs[0]!;
    expect(allZero(shown.copy)).toBe(false);
    expect(allZero(shown.ref)).toBe(true);
  });

  it('runs a full inviter pairing against the scripted transport', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    expect(r.log.qrs).toHaveLength(1);
    expect(r.log.qrs[0]!.expiresAtMs).toBe(NOW + QR_TTL);
    const join = buildJoin(B, lastQr(r));
    expect(equalBytes(join.coupleId, coupleIdOf((await stored(r.store)).coupleNonce))).toBe(true);

    r.transport.push(join.frame);
    await flush();
    expect(r.log.allow).toEqual([['Sam', 'Pixel 9']]);
    const locked = await stored(r.store);
    expect(locked.phase).toBe('locked');
    expect(r.transport.named('putDecision')).toEqual([]);

    const { welcome } = await toAskedYesNo(r, join);
    expect(r.log.yesno).toEqual([['Sam', 'Pixel 9']]);
    const allowed = await stored(r.store);
    expect(allowed.phase).toBe('allowed');
    expect(allowed.phase === 'allowed' && allowed.confirmed).toBe(true);
    expect(r.outbox.calls).toEqual([]);
    expect(r.transport.named('finalize')).toEqual([]);

    await r.driver.yes();
    await flush();
    expect(r.transport.named('finalize')).toHaveLength(1);
    expect(r.outbox.calls).toHaveLength(1);
    expect(r.outbox.calls[0]!.deviceAddFor).toEqual(B.dr);
    expect(r.outbox.calls[0]!.coupleId).toEqual(join.coupleId);
    expect(r.log.paired).toEqual([['Sam', 'Pixel 9']]);
    expect(r.driver.phase()).toBe('final');

    const final = await stored(r.store);
    expect(final.phase === 'final' && final.prePairingEnqueued).toBe(true);
    // The welcome the relay got is the one the joiner opened, signed by the device key.
    const sent = r.transport.named('putDecision')[0]!;
    expect(sent.approve && equalBytes(sent.welcome, welcome)).toBe(true);
    expect(r.transport.calls.map((c) => c.name)).toEqual([
      'createSpace',
      'putInvite',
      'putDecision',
      'finalize',
    ]);
    expect(r.timer.pending()).toEqual([]);
    expect(r.log.notices).toEqual([]);
  });

  it('a throwing effect leaves the session in its previous persisted state', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    const before = await stored(r.store);
    expect(before.phase).toBe('locked');

    r.keys.failSign = new Error('keystore locked');
    await r.driver.allow();
    await flush();

    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.driver.phase()).toBe('locked');
    expect(await stored(r.store)).toEqual(before);
    expect(r.transport.named('putDecision')).toEqual([]);
    expect(r.timer.pending()).toEqual([]);

    // The human can tap Allow again, and this time it goes through.
    await r.driver.allow();
    await flush();
    expect(r.transport.named('putDecision')).toHaveLength(1);
    expect((await stored(r.store)).phase).toBe('allowed');
    expect(r.timer.pending()).toEqual([YESNO_TIMER]);
    expect(join.frame.joinId).toEqual(r.transport.named('putDecision')[0]!.joinId);
  });

  it('a relay that cannot be reached on start is a notice and the invite is abandoned (rerun problem F)', async () => {
    const r = await makeRig();
    r.transport.script.createSpace = 'throw';
    await r.driver.start();
    await flush();
    expect(r.log.notices).toEqual(['connection_problem']);
    expect(r.log.qrs).toEqual([]);
    expect(r.driver.phase()).toBe('idle');
    expect((await r.store.load())?.phase).toBe('idle');
  });

  it('a relay that rate limits the new space is a notice with the wait it sent (rerun problem F)', async () => {
    const r = await makeRig();
    r.transport.script.createSpace = { error: 'rate_limited', retryAfterMs: 1_800_000 };
    await r.driver.start();
    await flush();
    expect(r.log.notices).toEqual(['rate_limited']);
    expect(r.log.noticeDetails).toEqual([{ retryAfterMs: 1_800_000 }]);
    expect(r.driver.phase()).toBe('idle');
    expect(r.log.qrs).toEqual([]);

    // A later start works once the relay answers.
    r.transport.script.createSpace = 'ok';
    await r.driver.start();
    await flush();
    expect(r.log.qrs).toHaveLength(1);
  });

  it('an unanswered finalize is asked again, not given up (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    const before = await stored(r.store);

    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();
    expect(r.transport.named('finalize')).toHaveLength(1);
    expect(await stored(r.store)).toEqual(before);
    expect(r.outbox.calls).toEqual([]);
    expect(r.timer.pending()).toContain(FINALIZE_TIMER);

    // The relay answers on the next try.
    r.transport.script.finalize = 'ok';
    r.timer.advanceTo(r.clock.now() + BigInt(FINALIZE_RETRY_MIN_MS));
    await flush();
    expect(r.transport.named('finalize')).toHaveLength(2);
    expect(r.outbox.calls).toHaveLength(1);
    expect(r.log.paired).toHaveLength(1);
    expect(r.driver.phase()).toBe('final');
    expect(r.timer.pending()).toEqual([]);
  });

  it('the Yes deadline does not discard the space while a finalize is unanswered (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);

    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();
    // Past the Yes window: nothing was aborted or deleted, and the finalize is still being asked.
    for (let i = 0; i < 30; i++) {
      r.timer.advanceTo(r.clock.now() + 5000n);
      await flush();
    }
    expect(r.clock.now() > BigInt(YESNO_TTL_MS)).toBe(true);
    expect(r.transport.named('abort')).toEqual([]);
    expect(r.transport.named('deleteSpace')).toEqual([]);
    expect(r.transport.named('createSpace')).toHaveLength(1);
    expect(r.transport.named('finalize').length).toBeGreaterThan(5);

    // The relay had accepted it all along: both phones end paired.
    r.transport.script.finalize = 'ok';
    r.timer.advanceTo(r.clock.now() + 20000n);
    await flush();
    expect(r.log.paired).toHaveLength(1);
    expect(r.driver.phase()).toBe('final');
    expect(r.transport.named('deleteSpace')).toEqual([]);
  });

  it('says it is still trying once after thirty seconds without an answer (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();
    expect(r.log.notices).toEqual([]);
    for (let i = 0; i < 40; i++) {
      r.timer.advanceTo(r.clock.now() + 2000n);
      await flush();
    }
    expect(r.clock.now() - NOW > BigInt(FINALIZE_SLOW_MS)).toBe(true);
    expect(r.log.notices).toEqual(['still_trying']);
  });

  it('a relay verdict ends the retrying: expired starts over (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();
    r.transport.script.finalize = { error: 'expired' };
    r.timer.advanceTo(r.clock.now() + BigInt(FINALIZE_RETRY_MIN_MS));
    await flush();
    expect(r.outbox.calls).toEqual([]);
    expect(r.log.notices).toEqual(['pairing_did_not_finish']);
    expect(r.driver.phase()).toBe('invite');
    expect(r.transport.named('createSpace')).toHaveLength(2);
  });

  it('Cancel while a finalize is unanswered and the relay says the join is final ends as paired (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();

    // The finalize had landed at the relay: the abort is refused as `used`.
    r.transport.script.abort = { error: 'used' };
    await r.driver.cancel();
    await flush();
    expect(r.driver.phase()).toBe('final');
    expect(r.outbox.calls).toHaveLength(1);
    expect(r.log.paired).toHaveLength(1);
    expect(r.transport.named('deleteSpace')).toEqual([]);
    expect(r.timer.pending()).toEqual([]);
  });

  it('Cancel while a finalize is unanswered and the relay aborts the join ends as cancelled (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();
    const asked = r.transport.named('finalize').length;

    await r.driver.cancel();
    await flush();
    expect(r.driver.phase()).toBe('idle');
    expect(r.outbox.calls).toEqual([]);
    expect(r.log.paired).toEqual([]);
    expect(r.transport.named('deleteSpace')).toHaveLength(1);
    expect(r.transport.named('finalize')).toHaveLength(asked);
    expect(r.timer.pending()).toEqual([]);
  });

  it('a finalize that answers ok wins over a Cancel whose abort got no answer (review 3)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    let answer: (v: { ok: true }) => void = () => undefined;
    (r.transport as unknown as { finalize: () => Promise<{ ok: true }> }).finalize = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    void r.driver.yes();
    await flush();

    // The abort fails first, so Cancel has no verdict from the relay. Then the finalize answers ok:
    // the relay did pair, so the pairing stands on both phones.
    r.transport.script.abort = 'throw';
    const cancelled = r.driver.cancel();
    await flush();
    answer({ ok: true });
    await cancelled;
    await flush();
    expect(r.driver.phase()).toBe('final');
    expect(r.log.paired).toHaveLength(1);
    expect(r.transport.named('deleteSpace')).toEqual([]);
  });

  it('stop ends an unanswered finalize without a verdict (rerun problem D)', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    r.transport.script.finalize = 'throw';
    void r.driver.yes();
    await flush();
    await r.driver.stop();
    expect(r.timer.pending()).toEqual([]);
    expect(r.outbox.calls).toEqual([]);
    expect(r.transport.named('deleteSpace')).toEqual([]);
  });

  it('a relay refusal of finalize takes the No path with a new space', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);

    r.transport.script.finalize = { error: 'expired' };
    await r.driver.yes();
    await flush();
    expect(r.outbox.calls).toEqual([]);
    expect(r.log.notices).toEqual(['pairing_did_not_finish']);
    expect(r.transport.named('abort')).toHaveLength(1);
    expect(r.transport.named('deleteSpace')).toHaveLength(1);
    expect(r.transport.named('createSpace')).toHaveLength(2);
    expect(r.log.qrs).toHaveLength(2);
    expect(r.driver.phase()).toBe('invite');
    expect(r.transport.streams).toHaveLength(2);
    expect(r.transport.streams[0]!.closed).toBe(true);
  });

  it('finalize_result only answers a finalize effect', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    const before = await stored(r.store);

    // A relay frame that claims to be the answer maps to no event.
    r.transport.push({ t: 'finalize_result', ok: true } as unknown as RelayMessage);
    // Nor does dispatch take it, or any other answer to an effect.
    await r.driver.dispatch({ type: 'finalize_result', ok: true } as never);
    await r.driver.dispatch({ type: 'prepairing_enqueued' } as never);
    await r.driver.dispatch({
      type: 'confirm_verified',
      valid: true,
      joinId: join.frame.joinId,
    } as never);
    await flush();

    expect(r.outbox.calls).toEqual([]);
    expect(r.outbox.attempts).toBe(0);
    expect(r.log.paired).toEqual([]);
    expect(r.driver.phase()).toBe('allowed');
    expect(await stored(r.store)).toEqual(before);
    expect(r.transport.named('finalize')).toEqual([]);

    // Only Yes produces it.
    await r.driver.yes();
    await flush();
    expect(r.outbox.calls).toHaveLength(1);
  });

  it('timer fires qr_expired and regenerates only in invite', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    expect(r.timer.pending()).toEqual([QR_TIMER]);
    const first = decodeQr(lastQr(r));

    r.timer.advanceTo(NOW + QR_TTL);
    await flush();
    expect(r.log.qrs).toHaveLength(2);
    const second = decodeQr(lastQr(r));
    expect(equalBytes(second.coupleId, first.coupleId)).toBe(true);
    expect(equalBytes(second.s, first.s)).toBe(false);
    expect(r.log.qrs[1]!.expiresAtMs).toBe(NOW + 2n * QR_TTL);
    const invites = r.transport.named('putInvite');
    expect(invites).toHaveLength(2);
    expect(equalBytes(invites[0]!.verifier, invites[1]!.verifier)).toBe(false);
    expect(r.transport.named('createSpace')).toHaveLength(1);
    expect(r.timer.pending()).toEqual([QR_TIMER]);

    // Once a join is locked the QR no longer regenerates: its timer is gone.
    buildJoin(B, lastQr(r));
    const join = buildJoin(B, lastQr(r));
    r.transport.push(join.frame);
    await flush();
    expect((await stored(r.store)).phase).toBe('locked');
    expect(r.timer.pending()).toEqual([]);
    r.timer.advanceTo(NOW + 10n * QR_TTL);
    await flush();
    expect(r.log.qrs).toHaveLength(2);
    expect(r.transport.named('putInvite')).toHaveLength(2);
    expect((await stored(r.store)).phase).toBe('locked');
  });

  it('restart in invite after the QR deadline regenerates it through the timer', async () => {
    const first = await makeRig();
    await first.driver.start();
    await flush();
    await first.driver.stop();
    first.clock.set(NOW + QR_TTL + 1n);

    const second = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      random: first.random,
      self: first.self,
    });
    await second.driver.restart();
    await flush();
    expect(second.log.qrs).toEqual([]);
    expect(second.timer.pending()).toEqual([QR_TIMER]);

    second.timer.advanceTo(NOW + QR_TTL + 1n);
    await flush();
    expect(second.log.qrs).toHaveLength(1);
    expect(second.transport.named('putInvite')).toHaveLength(2);
    expect(second.transport.streams).toHaveLength(2);
  });

  it('cancel in invite stores idle, deletes the space and arms no timer (finding 8)', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    expect(r.timer.pending()).toEqual([QR_TIMER]);

    await r.driver.cancel();
    await flush();
    expect((await stored(r.store)).phase).toBe('idle');
    expect(r.driver.phase()).toBe('idle');
    expect(r.timer.pending()).toEqual([]);
    expect(r.transport.named('deleteSpace')).toHaveLength(1);
    expect(r.log.qrs).toHaveLength(1);

    // No fresh invite follows the deadline.
    r.timer.advanceTo(NOW + 10n * QR_TTL);
    await flush();
    expect(r.transport.named('putInvite')).toHaveLength(1);
  });

  it('cancel in locked aborts the pending join and deletes the space', async () => {
    const r = await makeRig();
    await toLocked(r);
    await r.driver.cancel();
    await flush();
    expect((await stored(r.store)).phase).toBe('idle');
    expect(r.transport.named('abort')).toHaveLength(1);
    expect(r.transport.named('deleteSpace')).toHaveLength(1);
    expect(r.log.allow).toHaveLength(1);
  });

  it('cancel in idle or final does nothing', async () => {
    const r = await makeRig();
    await r.driver.cancel();
    await flush();
    expect(r.transport.named('deleteSpace')).toEqual([]);
    expect(r.store.commits).toBe(0);
  });

  it('start over a stored invite from a stopped driver abandons it and shows a fresh code in a new space (finding 8)', async () => {
    const first = await makeRig();
    await first.driver.start();
    await flush();
    const old = decodeQr(lastQr(first));
    await first.driver.stop();

    const second = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      random: first.random,
      self: first.self,
    });
    await second.driver.start();
    await flush();
    expect(second.log.qrs).toHaveLength(1);
    const fresh = decodeQr(lastQr(second));
    expect(equalBytes(fresh.coupleId, old.coupleId)).toBe(false);
    expect(equalBytes(fresh.s, old.s)).toBe(false);
    expect(second.transport.named('deleteSpace')).toHaveLength(1);
    expect(second.transport.named('createSpace')).toHaveLength(2);
    expect((await stored(second.store)).phase).toBe('invite');
  });

  it('a YESNO_TTL expiry aborts and starts over in a new space', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    await toAskedYesNo(r, join);
    const deadline = (await stored(r.store)) as Extract<PersistedInviter, { phase: 'allowed' }>;
    expect(r.timer.pending()).toEqual([YESNO_TIMER]);

    r.timer.advanceTo(deadline.yesNoDeadlineMs);
    await flush();
    expect(r.log.notices).toEqual(['pairing_did_not_finish']);
    expect(r.transport.named('abort')).toHaveLength(1);
    expect(r.transport.named('deleteSpace')).toHaveLength(1);
    expect(r.transport.named('createSpace')).toHaveLength(2);
    expect(r.driver.phase()).toBe('invite');
    expect(r.timer.pending()).toEqual([QR_TIMER]);
    expect(r.outbox.calls).toEqual([]);
    expect(deadline.yesNoDeadlineMs).toBeLessThanOrEqual(NOW + 2n * YESNO_TTL);
  });

  it('restart with the lock in locked re-prompts Allow', async () => {
    const first = await makeRig();
    await toLocked(first);
    await first.driver.stop();
    const before = await stored(first.store);
    const commits = first.store.commits;

    const second = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      self: first.self,
    });
    await second.driver.restart();
    await flush();

    expect(second.log.allow).toEqual([['Sam', 'Pixel 9']]);
    expect(second.driver.phase()).toBe('locked');
    expect(first.store.commits).toBe(commits);
    expect(await stored(first.store)).toEqual(before);
    expect(second.transport.named('abort')).toEqual([]);
    expect(second.timer.pending()).toEqual([]);

    // And the restarted driver can finish the pairing.
    await second.driver.allow();
    await flush();
    expect(second.transport.named('putDecision')).toHaveLength(1);
  });

  it('a restarted inviter opens messages for its persisted couple id without createSpace', async () => {
    const first = await makeRig();
    await toLocked(first);
    await first.driver.stop();
    const record = await stored(first.store);
    const coupleId = coupleIdOf(record.coupleNonce);
    expect(first.transport.messageCouples).toEqual([coupleId]);

    // A new process: a transport that has never seen createSpace.
    const second = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      self: first.self,
    });
    await second.driver.restart();
    await flush();

    expect(second.transport.named('createSpace')).toEqual([]);
    expect(second.transport.messageCouples).toEqual([coupleId]);
    expect(second.driver.phase()).toBe('locked');
  });

  it('restart in allowed with the lock verifies a CONFIRM from the stored hash', async () => {
    const first = await makeRig();
    const join = await toLocked(first);
    await first.driver.allow();
    await flush();
    await first.driver.stop();
    const welcome = (() => {
      const d = first.transport.named('putDecision')[0]!;
      if (!d.approve) throw new Error('expected approval');
      return d.welcome;
    })();

    const second = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      self: first.self,
      outbox: first.outbox,
    });
    await second.driver.restart();
    await flush();
    expect(second.driver.phase()).toBe('allowed');
    expect(second.timer.pending()).toEqual([YESNO_TIMER]);
    expect(second.log.yesno).toEqual([]);

    const decision = first.transport.named('putDecision')[0]!;
    if (!decision.approve) throw new Error('expected approval');
    const opened = unrecorded(() =>
      openWelcome({
        kemSk: B.kemSk,
        sk: join.P.sk,
        welcome: decision.welcome,
        welcomeSig: decision.welcomeSig,
        coupleId: join.coupleId,
        pairId: join.P.pairId,
        inviterId: first.self.dr.deviceId,
        inviterFp: fpOf(encodeDR(first.self.dr)),
        drJoiner: encodeDR(B.dr),
        joinHash: join.hash,
      }),
    );
    const confirm = confirmMac({
      confirmKey: confirmKey(opened.ck, join.coupleId),
      coupleId: join.coupleId,
      pairId: join.P.pairId,
      joinHash: join.hash,
      welcomeBlob: welcome,
    });
    first.transport.push({ t: 'join_confirm', joinId: join.frame.joinId, confirm });
    await flush();
    expect(second.log.yesno).toEqual([['Sam', 'Pixel 9']]);
  });

  // The welcome was sealed and its hash stored, but the decision may never have gone out (the
  // process died between the commit and the call, or the call did not get through). The Store
  // cannot say which, and the welcome is not stored, so it cannot be sent again. The restart rule
  // keeps waiting for a CONFIRM inside the remaining YESNO_TTL; when none comes the deadline ends
  // the pairing cleanly. The restarted process has entropy of its own.
  describe('restart in allowed with a stored welcome hash and a decision that never went out', () => {
    async function killedBeforeTheDecision() {
      const first = await makeRig();
      await toLocked(first);
      first.transport.script.putDecision = 'throw';
      await first.driver.allow();
      await flush();
      await first.driver.stop();
      const rec = await stored(first.store);
      if (rec.phase !== 'allowed' || rec.welcomeSha256 === undefined) throw new Error('state');
      return { first, rec, coupleId: coupleIdOf(rec.coupleNonce) };
    }
    const rigOver = (first: Rig, extra: Partial<Parameters<typeof makeRig>[0]> = {}) =>
      makeRig({
        store: first.store,
        keys: first.keys,
        clock: first.clock,
        transport: first.transport,
        self: first.self,
        outbox: first.outbox,
        ...extra,
      });

    it('waits for a CONFIRM, then at the deadline starts over in a new space', async () => {
      const { first, rec, coupleId } = await killedBeforeTheDecision();
      const second = await rigOver(first, { random: new FakeRandom(77) });
      await second.driver.restart();
      await flush();
      expect(second.driver.phase()).toBe('allowed');
      expect(second.timer.pending()).toEqual([YESNO_TIMER]);
      expect(second.log.notices).toEqual([]);

      second.timer.advanceTo(rec.yesNoDeadlineMs);
      await flush();
      expect(second.log.notices).toEqual(['pairing_did_not_finish']);
      expect(second.driver.phase()).toBe('invite');
      expect(second.timer.pending()).toEqual([QR_TIMER]);
      const dropped = second.transport.named('deleteSpace');
      expect(dropped).toHaveLength(1);
      expect(dropped[0]!.coupleId).toEqual(coupleId);
      expect(second.transport.named('abort')).toHaveLength(1);
      expect(second.transport.named('createSpace')).toHaveLength(2);
      const now = await stored(first.store);
      expect(now.phase).toBe('invite');
      expect(equalBytes(now.coupleNonce, rec.coupleNonce)).toBe(false);
      expect(second.outbox.calls).toEqual([]);
    });

    it('with entropy the reducer refuses, the deadline still ends the pairing in idle', async () => {
      // A Random that repeats an earlier process's output hands back the stored couple_nonce. A
      // new space is out of the question then, but the pairing must not stay stuck in allowed
      // with no timer: it ends in idle and the next start brings a new couple_nonce.
      const { first, rec, coupleId } = await killedBeforeTheDecision();
      const second = await rigOver(first);
      await second.driver.restart();
      await flush();
      expect(second.driver.phase()).toBe('allowed');

      second.timer.advanceTo(rec.yesNoDeadlineMs);
      await flush();
      expect(second.log.notices).toEqual(['pairing_did_not_finish']);
      expect(second.driver.phase()).toBe('idle');
      expect(second.timer.pending()).toEqual([]);
      const idle = await stored(first.store);
      expect(idle).toEqual({
        role: 'inviter',
        phase: 'idle',
        coupleNonce: rec.coupleNonce,
      });
      const dropped = second.transport.named('deleteSpace');
      expect(dropped).toHaveLength(1);
      expect(dropped[0]!.coupleId).toEqual(coupleId);
      expect(second.transport.named('abort')).toHaveLength(1);
      expect(second.transport.named('createSpace')).toHaveLength(1);
      expect(second.outbox.calls).toEqual([]);
    });

    it('restarted past the deadline it ends in idle at once', async () => {
      const { first, rec } = await killedBeforeTheDecision();
      first.clock.advance(YESNO_TTL + 1n);
      const second = await rigOver(first);
      await second.driver.restart();
      await flush();
      expect(second.driver.phase()).toBe('idle');
      expect(second.log.notices).toEqual(['pairing_did_not_finish']);
      expect(second.timer.pending()).toEqual([]);
      expect((await stored(first.store)).phase).toBe('idle');
      expect(second.transport.named('deleteSpace')).toHaveLength(1);
      expect(rec.phase).toBe('allowed');
    });
  });

  it('restart in final before the enqueue completed calls enqueuePrePairing again', async () => {
    const first = await makeRig();
    first.outbox.failNext = true;
    const join = await toLocked(first);
    await toAskedYesNo(first, join);
    await first.driver.yes();
    await flush();

    expect(first.outbox.attempts).toBe(1);
    expect(first.log.paired).toEqual([]);
    expect(first.log.notices).toEqual(['internal_error']);
    const mid = await stored(first.store);
    expect(mid.phase === 'final' && mid.prePairingEnqueued).toBe(false);
    await first.driver.stop();

    const second = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      outbox: first.outbox,
      self: first.self,
    });
    await second.driver.restart();
    await flush();

    expect(first.outbox.attempts).toBe(2);
    expect(first.outbox.calls).toHaveLength(1);
    expect(first.outbox.calls[0]!.deviceAddFor).toEqual(B.dr);
    expect(second.log.paired).toEqual([['Sam', 'Pixel 9']]);
    const done = await stored(first.store);
    expect(done.phase === 'final' && done.prePairingEnqueued).toBe(true);

    // A third start finds the note and does nothing more.
    await second.driver.stop();
    const third = await makeRig({
      store: first.store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      outbox: first.outbox,
      self: first.self,
    });
    await third.driver.restart();
    await flush();
    expect(first.outbox.attempts).toBe(2);
    expect(third.log.paired).toEqual([]);
  });

  it('redelivered join_request after the lock is ignored', async () => {
    const r = await makeRig();
    const join = await toLocked(r);
    const before = await stored(r.store);
    const commits = r.store.commits;
    const derivations = spy.derived.length;

    r.transport.push(join.frame);
    r.transport.push(join.frame);
    await flush();

    expect(r.log.allow).toHaveLength(1);
    expect(r.log.notices).toEqual([]);
    expect(r.store.commits).toBe(commits);
    expect(await stored(r.store)).toEqual(before);
    expect(r.transport.named('abort')).toEqual([]);
    expect(r.driver.phase()).toBe('locked');
    // The reducer ignored it without asking the driver to verify it again.
    expect(spy.derived.length - derivations).toBe(2);
  });

  it('a different valid second join raises the alarm and aborts', async () => {
    const r = await makeRig();
    const first = await toLocked(r);
    const second = buildJoin(C, lastQr(r), 41);
    expect(equalBytes(first.s, second.s)).toBe(true);

    r.transport.push({ ...second.frame, t: 'join_extra' });
    await flush();

    expect(r.log.notices).toEqual(['second_party_alarm']);
    expect(r.driver.phase()).toBe('idle');
    expect((await stored(r.store)).phase).toBe('idle');
    expect(r.transport.named('abort')).toHaveLength(1);
    expect(r.transport.named('deleteSpace')).toHaveLength(1);
    expect(r.timer.pending()).toEqual([]);
    expect(r.transport.streams.every((s) => s.closed)).toBe(true);
  });

  it('garbage frames are dropped without a notice', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    const commits = r.store.commits;

    r.transport.push({ t: 'join_request', joinId: new Uint8Array(3) } as unknown as RelayMessage);
    r.transport.push({ t: 'join_confirm', joinId: 'nope', confirm: 1 } as unknown as RelayMessage);
    r.transport.push({ t: 'space_deleted', deletedAtMs: 1n });
    r.transport.push(null as unknown as RelayMessage);
    // Well-formed but not a valid join (no MAC under s): the reducer says so with a notice.
    const bad = buildJoin(B, lastQr(r));
    r.transport.push({ ...bad.frame, mac: new Uint8Array(32) });
    await flush();

    expect(r.log.notices).toEqual(['join_attempt_failed']);
    expect(r.store.commits).toBe(commits);
    expect(r.driver.phase()).toBe('invite');
  });

  it('a failed create_space stores idle again so start works', async () => {
    const r = await makeRig();
    r.transport.script.createSpace = 'throw';
    await r.driver.start();
    await flush();

    expect(r.log.notices).toEqual(['connection_problem']);
    expect(r.log.qrs).toEqual([]);
    expect(r.driver.phase()).toBe('idle');
    expect((await stored(r.store)).phase).toBe('idle');
    expect(r.timer.pending()).toEqual([]);

    r.transport.script.createSpace = 'ok';
    await r.driver.start();
    await flush();
    expect(r.log.qrs).toHaveLength(1);
    expect(r.driver.phase()).toBe('invite');
  });

  it('dispatch ignores an answer to an effect', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    const before = await stored(r.store);
    await r.driver.dispatch({
      type: 'welcome_sealed',
      joinId: ramp(16),
      welcome: ramp(10),
      welcomeSig: ramp(64),
    } as never);
    expect(await stored(r.store)).toEqual(before);
    expect(r.log.notices).toEqual([]);
  });

  it('the driver never logs or embeds secrets in notices', async () => {
    const logged: unknown[][] = [];
    const saved = { ...console };
    for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      console[k] = (...a: unknown[]) => {
        logged.push(a);
      };
    }
    const marker = 'TOP-SECRET-MARKER';
    const notices: string[] = [];
    const secrets: Uint8Array[] = [];
    try {
      // A full pairing, a storage failure, a signing failure and a relay refusal, each carrying
      // the marker in the error text the ports throw.
      const a = await makeRig();
      const join = await toLocked(a);
      a.keys.failSign = new Error(marker);
      await a.driver.allow();
      await flush();
      const { ck } = await toAskedYesNo(a, join);
      a.transport.script.finalize = 'throw';
      void a.driver.yes();
      await flush();
      a.transport.script.finalize = 'ok';
      a.timer.advanceTo(a.clock.now() + BigInt(FINALIZE_RETRY_MIN_MS));
      await flush();
      notices.push(...a.log.notices);
      secrets.push(join.s, ck, join.P.sk, join.P.kn, join.P.mk, join.P.jt);

      const b = await makeRig();
      await b.driver.start();
      await flush();
      b.store.failNextCommit(new Error(marker));
      b.transport.push(buildJoin(B, lastQr(b)).frame);
      await flush();
      b.transport.script.putInvite = 'throw';
      b.timer.advanceTo(NOW + QR_TTL);
      await flush();
      notices.push(...b.log.notices);
    } finally {
      for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) console[k] = saved[k];
    }

    expect(logged).toEqual([]);
    const known = new Set([
      'join_attempt_failed',
      'second_party_alarm',
      'pairing_did_not_finish',
      'connection_problem',
      'relay_refused',
      'internal_error',
    ]);
    expect(notices.length).toBeGreaterThan(0);
    for (const n of notices) {
      expect(known.has(n)).toBe(true);
      expect(n).not.toContain(marker);
      for (const sec of secrets) expect(n).not.toContain(hex(sec));
    }
    expect(notices).toContain('internal_error');
    expect(notices).toContain('connection_problem');
  });

  it('stop zero-fills the secrets held in memory and ignores later timers', async () => {
    const r = await makeRig();
    await r.driver.start();
    await flush();
    const s = decodeQr(lastQr(r)).s;
    const before = spy.derived.length;
    await r.driver.stop();
    r.timer.advanceTo(NOW + 5n * QR_TTL);
    await flush();
    expect(r.log.qrs).toHaveLength(1);
    expect(r.transport.named('putInvite')).toHaveLength(1);
    expect(spy.derived.length).toBe(before);
    // The record in the store is intact.
    const rec = await stored(r.store);
    expect(rec.phase === 'invite' && equalBytes(rec.secretS, s)).toBe(true);
    expect(r.transport.streams.every((x) => x.closed)).toBe(true);
  });

  it("zeroing the driver's secrets does not change what a reference-keeping store holds", async () => {
    const store = new ReferenceStore();
    const first = await makeRig({ store });
    const join = await toLocked(first);
    // The stored lock holds `s`; the driver's own copy is what stop() zero-fills.
    await first.driver.stop();
    const locked = await stored(store);
    expect(locked.phase === 'locked' && equalBytes(locked.secretS, join.s)).toBe(true);

    // A second driver adopts the stored record, allows, and is stopped: the record still holds
    // `s` and now CK_1.
    const second = await makeRig({
      store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      self: first.self,
    });
    await second.driver.restart();
    await flush();
    await second.driver.allow();
    await flush();
    await second.driver.stop();
    const allowed = await stored(store);
    expect(allowed.phase === 'allowed' && equalBytes(allowed.secretS, join.s)).toBe(true);
    expect(allowed.phase === 'allowed' && allZero(allowed.coupleKeyCk)).toBe(false);
    expect(allowed.phase === 'allowed' && allZero(allowed.secretS)).toBe(false);
  });

  it('a final record in a reference-keeping store keeps CK_1 through finalize, stop and restart', async () => {
    const store = new ReferenceStore();
    const first = await makeRig({ store });
    const { ck } = await toPaired(first);
    const final = await stored(store);
    expect(final.phase === 'final' && equalBytes(final.coupleKeyCk, ck)).toBe(true);
    await first.driver.stop();
    const stopped = await stored(store);
    expect(stopped.phase === 'final' && equalBytes(stopped.coupleKeyCk, ck)).toBe(true);

    // A restart of a final record whose ops are queued zero-fills the driver's CK_1 in memory.
    const second = await makeRig({
      store,
      keys: first.keys,
      clock: first.clock,
      transport: first.transport,
      outbox: first.outbox,
      self: first.self,
    });
    await second.driver.restart();
    await flush();
    await second.driver.stop();
    const after = await stored(store);
    expect(after.phase === 'final' && equalBytes(after.coupleKeyCk, ck)).toBe(true);
    // The Outbox got its own copy of CK_1 too.
    expect(equalBytes(first.outbox.calls[0]!.coupleKey, ck)).toBe(true);
  });

  it('refuses an inviter DR that is not slot 0', async () => {
    const r = await makeRig();
    expect(() =>
      createInviterDriver(
        {
          transport: r.transport,
          keys: r.keys,
          clock: r.clock,
          timer: r.timer,
          random: r.random,
          store: r.store,
          outbox: r.outbox,
        },
        r.ui,
        { self: { ...r.self, dr: B.dr } },
      ),
    ).toThrow(/slot 0/);
  });
});

describe('FakeTimer', () => {
  it('FakeTimer breaks equal deadlines in insertion order', () => {
    const clock = new FakeClock(0n);
    const timer = new FakeTimer(clock);
    const fired: string[] = [];
    timer.onFire((id) => fired.push(id));
    timer.set('c', 10n);
    timer.set('a', 10n);
    timer.set('b', 10n);
    timer.set('early', 5n);
    expect(timer.pending()).toEqual(['early', 'c', 'a', 'b']);
    // Re-arming moves a timer behind the others that share its deadline.
    timer.set('c', 10n);
    expect(timer.pending()).toEqual(['early', 'a', 'b', 'c']);
    timer.advanceTo(10n);
    expect(fired).toEqual(['early', 'a', 'b', 'c']);
    expect(clock.now()).toBe(10n);
  });
});
