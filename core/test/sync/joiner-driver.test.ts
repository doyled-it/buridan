import { ed25519 } from '@noble/curves/ed25519.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { equalBytes } from '../../src/sync/bytes';
import { xwingKeypair } from '../../src/sync/hybrid';
import { createJoinerDriver, JOIN_RETRY_TIMER } from '../../src/sync/joiner-driver';
import type { JoinerUi } from '../../src/sync/joiner-driver';
import {
  JOIN_POLL_TIMER,
  JOIN_WAIT_TIMER,
  WELCOME_WAIT_TIMER,
} from '../../src/sync/joiner-session';
import { coupleIdOf, fpOf } from '../../src/sync/kdf';
import { encodeDR, makeDeviceRecord } from '../../src/sync/layouts';
import type { DeviceRecord } from '../../src/sync/layouts';
import { JOIN_POLL_MS, JOIN_WAIT_MS, WELCOME_WAIT_MS } from '../../src/sync/limits';
import {
  confirmKey,
  confirmMac,
  encodeQr,
  joinHash,
  sealWelcome,
  sigJoinInput,
} from '../../src/sync/pairing';
import type { Pairing } from '../../src/sync/pairing';
import type { PersistedJoiner, PersistedPairing } from '../../src/sync/ports';
import { allZero, flush, hex, ramp } from './driver-helpers';
import { FakeClock, FakeKeys, FakeRandom, FakeStore, FakeTimer, ReferenceStore } from './fakes';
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

vi.mock('../../src/sync/joiner-session', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sync/joiner-session')>();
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

beforeEach(() => {
  spy.derived.length = 0;
  spy.wipes.length = 0;
});

declare const console: Record<
  'log' | 'info' | 'warn' | 'error' | 'debug',
  (...a: unknown[]) => void
>;

// `vi.mock` replaced `derivePairing` for the driver; the simulated inviter uses the real one.
const realPairing =
  await vi.importActual<typeof import('../../src/sync/pairing')>('../../src/sync/pairing');

/** Derives without the spy seeing it: the inviter's own work is not the driver's. */
function unrecorded<T>(fn: () => T): T {
  spy.recording = false;
  try {
    return fn();
  } finally {
    spy.recording = true;
  }
}

const NOW = 1_800_000_000_000n;
const POLL = BigInt(JOIN_POLL_MS);
const JOIN_WAIT = BigInt(JOIN_WAIT_MS);

// ---- the inviter, as the test plays it ----

const inviterSeed = ramp(32, 1);
const inviterKem = xwingKeypair(ramp(32, 101));
const inviterDr: DeviceRecord = makeDeviceRecord({
  slot: 0,
  signPk: ed25519.getPublicKey(inviterSeed),
  kemPk: inviterKem.kemPk,
});
const inviterFp = fpOf(encodeDR(inviterDr));
const s0 = ramp(32, 11);
const coupleNonce = ramp(32, 60);
const coupleId = coupleIdOf(coupleNonce);
const CK = ramp(32, 120);

/** A fresh QR each time: the driver zero-fills the one it is given. */
const qr = (): Uint8Array => encodeQr({ relayId: 0, coupleId, s: s0.slice(), inviterFp });

// ---- ports and the UI recorder ----

class JoinerKeys extends FakeKeys {
  failSign: Error | null = null;
  failKem: Error | null = null;
  failGenerate: Error | null = null;
  /** When set, `kemSecret` waits for it before it answers. */
  holdKem: Promise<void> | null = null;
  discards = 0;
  /** The seed buffers `generateDevice` was handed. */
  seeds: Uint8Array[] = [];
  /** Every KEM secret handed out, with what it held. */
  kemSecrets: Array<{ ref: Uint8Array; snapshot: Uint8Array }> = [];

  override generateDevice(seeds: { sign: Uint8Array; kem: Uint8Array }) {
    this.seeds.push(seeds.sign, seeds.kem);
    if (this.failGenerate) {
      const e = this.failGenerate;
      this.failGenerate = null;
      return Promise.reject(e);
    }
    return super.generateDevice(seeds);
  }

  override sign(message: Uint8Array): Promise<Uint8Array> {
    if (this.failSign) {
      const e = this.failSign;
      this.failSign = null;
      return Promise.reject(e);
    }
    return super.sign(message);
  }

  override async kemSecret(): Promise<Uint8Array> {
    if (this.failKem) {
      const e = this.failKem;
      this.failKem = null;
      throw e;
    }
    if (this.holdKem) await this.holdKem;
    const k = await super.kemSecret();
    this.kemSecrets.push({ ref: k, snapshot: k.slice() });
    return k;
  }

  override discard(): Promise<void> {
    this.discards += 1;
    return super.discard();
  }
}

/** A store whose next commit of a final record waits until the test lets it through. */
class GatedStore extends FakeStore {
  gate: Promise<void> | null = null;

  override async commit(batch: Parameters<FakeStore['commit']>[0]): Promise<void> {
    if (this.gate && batch.pairing && batch.pairing.role === 'joiner') {
      if (batch.pairing.phase === 'final') await this.gate;
    }
    return super.commit(batch);
  }
}

function makeUi() {
  const log = {
    confirming: [] as string[],
    paired: [] as string[],
    startOver: [] as Array<[string, string | undefined]>,
    notices: [] as string[],
  };
  const ui: JoinerUi = {
    showConfirming: (n) => log.confirming.push(n),
    showPaired: (n) => log.paired.push(n),
    showStartOver: (r, w) => log.startOver.push([r, w]),
    notice: (c) => log.notices.push(c),
  };
  return { ui, log };
}

type Shared = {
  store?: FakeStore;
  keys?: JoinerKeys;
  clock?: FakeClock;
  transport?: ScriptedTransport;
  random?: FakeRandom;
};

function makeRig(shared: Shared = {}) {
  const clock = shared.clock ?? new FakeClock(NOW);
  const timer = new FakeTimer(clock);
  const store = shared.store ?? new FakeStore();
  const transport = shared.transport ?? new ScriptedTransport();
  const keys = shared.keys ?? new JoinerKeys();
  const random = shared.random ?? new FakeRandom(5);
  const { ui, log } = makeUi();
  const driver = createJoinerDriver({ transport, keys, clock, timer, random, store }, ui, {
    self: { name: 'Sam', model: 'Pixel 9' },
  });
  return { driver, clock, timer, store, transport, keys, random, ui, log };
}
type Rig = ReturnType<typeof makeRig>;

async function stored(store: FakeStore): Promise<PersistedJoiner> {
  const rec: PersistedPairing | null = await store.load();
  if (!rec || rec.role !== 'joiner') throw new Error('no joiner record stored');
  return rec;
}

/** Moves time forward and lets everything that fires settle. */
async function tick(r: Rig, ms = POLL): Promise<void> {
  r.timer.advanceTo(r.clock.now() + ms);
  await flush();
}

/** scan, and the join is posted: waiting for the inviter. */
async function toWaiting(r: Rig): Promise<void> {
  await r.driver.scan(qr());
  await flush();
}

/** The inviter allows: the welcome the relay will hand out, sealed for the join that was posted. */
function approve(r: Rig, ck: Uint8Array = CK) {
  const post = r.transport.named('postJoin')[0];
  if (!post) throw new Error('no join was posted');
  const P = unrecorded(() => realPairing.derivePairing(s0, coupleId));
  const fields = {
    coupleId,
    pairId: P.pairId,
    drJoiner: post.drJoiner,
    nameNonce: post.nameNonce,
    nameCt: post.nameCt,
    mac: post.mac,
    sigJoin: post.sigJoin,
  };
  const hash = joinHash(fields);
  const { welcome, welcomeSig } = sealWelcome({
    drJoiner: post.drJoiner,
    inviterDr: encodeDR(inviterDr),
    inviterSignSk: inviterSeed,
    sk: P.sk,
    coupleId,
    pairId: P.pairId,
    joinHash: hash,
    epoch: 1,
    ck,
    coupleNonce,
    inviterName: 'Alex',
    msgRand: ramp(64, 3),
    nonce: ramp(24, 5),
  });
  r.transport.joinStatus = {
    status: 'approved',
    inviterId: inviterDr.deviceId,
    welcome,
    welcomeSig,
  };
  return { welcome, welcomeSig, hash, pairId: P.pairId, fields };
}

/** Everything up to the inviter's finalize: the welcome is open and CONFIRM is posted. */
async function toConfirming(r: Rig) {
  await toWaiting(r);
  const a = approve(r);
  await tick(r);
  return a;
}

async function toPaired(r: Rig) {
  const a = await toConfirming(r);
  r.transport.joinStatus = { status: 'final' };
  await tick(r);
  return a;
}

describe('the joiner driver', () => {
  it('runs a full joiner pairing against the scripted transport', async () => {
    const r = makeRig();
    await r.driver.scan(qr());
    await flush();

    // The join: signed by the device key over SIG_JOIN, sealed under the pairing secret.
    const post = r.transport.named('postJoin');
    expect(post).toHaveLength(1);
    expect(r.driver.phase()).toBe('joining');
    const joining = await stored(r.store);
    expect(joining.phase === 'joining' && equalBytes(joining.coupleId, coupleId)).toBe(true);
    expect(joining.phase === 'joining' && joining.joinId).toEqual(r.transport.joinId);
    expect(r.timer.pending().sort()).toEqual([JOIN_POLL_TIMER, JOIN_WAIT_TIMER].sort());
    const signPk = await r.keys.signPk();
    const { sigJoin, jt, ...body } = post[0]!;
    expect(jt.length).toBe(32);
    const pairId = unrecorded(() => realPairing.derivePairing(s0, coupleId)).pairId;
    expect(
      ed25519.verify(sigJoin, sigJoinInput({ ...body, pairId }), signPk, {
        zip215: false,
      }),
    ).toBe(true);
    expect(r.transport.named('getJoin')).toEqual([]);

    // Pending: polled again, nothing else happens.
    await tick(r);
    expect(r.transport.named('getJoin')).toHaveLength(1);
    expect(r.log.notices).toEqual([]);

    // Approved: the welcome opens, CONFIRM goes out, the welcome is asked to be deleted.
    const a = approve(r);
    await tick(r);
    expect(r.transport.calls.map((c) => c.name)).toEqual([
      'postJoin',
      'getJoin',
      'getJoin',
      'deleteWelcome',
      'postConfirm',
    ]);
    const key = confirmKey(CK, coupleId);
    const expected = confirmMac({
      confirmKey: key,
      coupleId,
      pairId: a.pairId,
      joinHash: a.hash,
      welcomeBlob: a.welcome,
    });
    expect(equalBytes(r.transport.named('postConfirm')[0]!.confirm, expected)).toBe(true);
    expect(r.log.paired).toEqual([]);
    expect(r.timer.pending()).toEqual([JOIN_POLL_TIMER]);
    // CK_1 is memory only until `final`: the stored record is still the non-secret one.
    expect((await stored(r.store)).phase).toBe('joining');

    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(r.log.paired).toEqual(['Alex']);
    expect(r.log.startOver).toEqual([]);
    expect(r.log.notices).toEqual([]);
    expect(r.driver.phase()).toBe('final');
    expect(r.timer.pending()).toEqual([]);
    const final = await stored(r.store);
    expect(final.phase).toBe('final');
  });

  it("joiner driver calls showConfirming before the inviter's Yes and showPaired only at final", async () => {
    const order: string[] = [];
    const r = makeRig();
    const ui: JoinerUi = {
      showConfirming: (n) => order.push(`confirming:${n}`),
      showPaired: (n) => order.push(`paired:${n}`),
      showStartOver: () => order.push('start_over'),
      notice: () => order.push('notice'),
    };
    const driver = createJoinerDriver(
      {
        transport: r.transport,
        keys: r.keys,
        clock: r.clock,
        timer: r.timer,
        random: r.random,
        store: r.store,
      },
      ui,
      { self: { name: 'Sam', model: 'Pixel 9' } },
    );
    await driver.scan(qr());
    await flush();
    expect(order).toEqual([]);
    approve(r);
    await tick(r);
    // CONFIRM went out and the relay accepted it; the inviter has not said Yes.
    expect(r.transport.named('postConfirm')).toHaveLength(1);
    expect(order).toEqual(['confirming:Alex']);
    expect(driver.phase()).toBe('joining');
    // Nothing secret was stored for it: the record is still the joining one.
    expect((await stored(r.store)).phase).toBe('joining');
    // Polling while the inviter decides shows nothing more.
    await tick(r);
    await tick(r);
    expect(order).toEqual(['confirming:Alex']);

    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(order).toEqual(['confirming:Alex', 'paired:Alex']);
    expect(driver.phase()).toBe('final');
  });

  it('showConfirming waits for the relay to accept CONFIRM, and is not repeated by a retry', async () => {
    const r = makeRig();
    await toWaiting(r);
    approve(r);
    r.transport.script.postConfirm = 'throw';
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(1);
    expect(r.log.confirming).toEqual([]);

    r.transport.script.postConfirm = 'throw';
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(2);
    expect(r.log.confirming).toEqual([]);

    r.transport.script.postConfirm = 'ok';
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(3);
    expect(r.log.confirming).toEqual(['Alex']);
    await tick(r);
    expect(r.log.confirming).toEqual(['Alex']);
    expect(r.log.paired).toEqual([]);
  });

  it('showConfirming is not called when the relay refuses CONFIRM', async () => {
    const r = makeRig();
    await toWaiting(r);
    approve(r);
    r.transport.script.postConfirm = { error: 'used' };
    await tick(r);
    expect(r.log.confirming).toEqual([]);
    expect(r.log.startOver).toEqual([['relay_refused', undefined]]);
  });

  it('a showConfirming that throws does not break the pairing', async () => {
    const r = makeRig();
    const paired: string[] = [];
    const ui: JoinerUi = {
      showConfirming: () => {
        throw new Error('render bug');
      },
      showPaired: (n) => paired.push(n),
      showStartOver: () => undefined,
      notice: (c) => r.log.notices.push(c),
    };
    const driver = createJoinerDriver(
      {
        transport: r.transport,
        keys: r.keys,
        clock: r.clock,
        timer: r.timer,
        random: r.random,
        store: r.store,
      },
      ui,
      { self: { name: 'Sam', model: 'Pixel 9' } },
    );
    await driver.scan(qr());
    await flush();
    approve(r);
    await tick(r);
    expect(driver.phase()).toBe('joining');
    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(paired).toEqual(['Alex']);
    expect(r.log.notices).toEqual([]);
  });

  it('persist_paired is awaited before show_paired and carries ck_1', async () => {
    const store = new GatedStore();
    const r = makeRig({ store });
    await toConfirming(r);
    let open!: () => void;
    store.gate = new Promise<void>((resolve) => {
      open = resolve;
    });

    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    // The write has started but not finished: the human is not told yet, nothing is wiped.
    expect(r.log.paired).toEqual([]);
    expect((await stored(store)).phase).toBe('joining');
    expect(r.transport.named('getJoin').length).toBeGreaterThan(0);

    open();
    await flush();
    expect(r.log.paired).toEqual(['Alex']);
    const final = await stored(store);
    expect(final.phase).toBe('final');
    if (final.phase !== 'final') return;
    expect(equalBytes(final.coupleKeyCk1, CK)).toBe(true);
    expect(equalBytes(final.coupleNonce, coupleNonce)).toBe(true);
    expect(final.epoch).toBe(1);
    expect(final.roster).toHaveLength(1);
    expect(final.roster[0]!.dr).toEqual(inviterDr);
    // The device keys are Keys' business, not the record's.
    expect(Object.keys(final).sort()).toEqual(
      ['coupleId', 'coupleKeyCk1', 'coupleNonce', 'epoch', 'phase', 'role', 'roster'].sort(),
    );
    await expect(r.keys.signPk()).resolves.toBeInstanceOf(Uint8Array);
  });

  it('commit rejects: show_paired never happens', async () => {
    const r = makeRig();
    await toConfirming(r);
    const before = await stored(r.store);
    expect(before.phase).toBe('joining');

    r.store.failNextCommit(new Error('disk full'));
    r.transport.joinStatus = { status: 'final' };
    await tick(r);

    expect(r.log.paired).toEqual([]);
    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.log.startOver).toEqual([]);
    expect(r.driver.phase()).toBe('joining');
    expect(await stored(r.store)).toEqual(before);
    // CK_1 is still held: the poll comes back, the relay says final again, and this time it lands.
    expect(r.timer.pending()).toContain(JOIN_POLL_TIMER);
    await tick(r);
    expect(r.log.paired).toEqual(['Alex']);
    const final = await stored(r.store);
    expect(final.phase === 'final' && equalBytes(final.coupleKeyCk1, CK)).toBe(true);
  });

  it('commit that keeps rejecting ends the pairing instead of retrying forever', async () => {
    const r = makeRig();
    await toConfirming(r);
    // failNextCommit holds one failure: re-arm it before every poll.
    r.transport.joinStatus = { status: 'final' };
    for (let i = 0; i < 8 && r.log.startOver.length === 0; i++) {
      r.store.failNextCommit(new Error('disk full'));
      await tick(r);
    }
    expect(r.log.paired).toEqual([]);
    // Six failed writes in a row, then the pairing is given up.
    expect(r.log.notices).toEqual(Array(6).fill('internal_error'));
    // Leave and start over is the recovery for a registered device without CK_1.
    expect(r.log.startOver).toEqual([['gave_up', undefined]]);
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.timer.pending()).toEqual([]);
    for (const w of spy.wipes) for (const b of w.buffers) expect(allZero(b)).toBe(true);
  });

  it('wipe zero-fills s, jt, sk, kn, mk and CK_1 in memory', async () => {
    const r = makeRig();
    const a = await toPaired(r);
    expect(r.log.paired).toEqual(['Alex']);

    // Every buffer a `wipe` effect named is zero now, and held a real value when it was named.
    expect(spy.wipes.length).toBeGreaterThan(0);
    for (const w of spy.wipes) {
      w.buffers.forEach((b, i) => {
        expect(allZero(b)).toBe(true);
        expect(allZero(w.snapshots[i]!)).toBe(false);
      });
    }
    const wiped = spy.wipes.flatMap((w) => w.snapshots);
    expect(wiped.some((b) => equalBytes(b, s0))).toBe(true);
    expect(wiped.some((b) => equalBytes(b, CK))).toBe(true);

    // Every key the reducer derived from s is zero: jt, sk, kn and mk.
    expect(spy.derived).toHaveLength(1);
    for (const d of spy.derived) {
      for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
        expect(allZero(d.snapshot[k])).toBe(false);
        expect(allZero(d.keys[k])).toBe(true);
      }
      expect(equalBytes(d.snapshot.pairId, a.pairId)).toBe(true);
    }
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(wiped.some((b) => equalBytes(b, spy.derived[0]!.snapshot[k]))).toBe(true);
    }
    // The paired record in the store is intact: zeroing the driver's copies did not touch it.
    const final = await stored(r.store);
    expect(final.phase === 'final' && equalBytes(final.coupleKeyCk1, CK)).toBe(true);
  });

  it('zero-fills the scanned QR and the key seeds once they are used', async () => {
    const r = makeRig();
    const scanned = qr();
    await r.driver.scan(scanned);
    await flush();
    expect(allZero(scanned)).toBe(true);
    expect(r.keys.seeds).toHaveLength(2);
    for (const seed of r.keys.seeds) expect(allZero(seed)).toBe(true);
    // The device keys were still made from them.
    await expect(r.keys.signPk()).resolves.toHaveLength(32);
  });

  it('the KEM secret from Keys is zeroed after openWelcome', async () => {
    const r = makeRig();
    await toConfirming(r);
    expect(r.keys.kemSecrets).toHaveLength(1);
    const k = r.keys.kemSecrets[0]!;
    expect(allZero(k.snapshot)).toBe(false);
    expect(allZero(k.ref)).toBe(true);
  });

  it('the KEM secret is zeroed when the welcome is rejected too', async () => {
    const r = makeRig();
    await toWaiting(r);
    r.transport.joinStatus = {
      status: 'approved',
      inviterId: inviterDr.deviceId,
      welcome: ramp(2000, 9),
      welcomeSig: ramp(64, 3),
    };
    await tick(r);
    expect(r.keys.kemSecrets).toHaveLength(1);
    expect(allZero(r.keys.kemSecrets[0]!.snapshot)).toBe(false);
    expect(allZero(r.keys.kemSecrets[0]!.ref)).toBe(true);
  });

  it('welcome failure starts over and wipes', async () => {
    const r = makeRig();
    await toWaiting(r);
    r.transport.joinStatus = {
      status: 'approved',
      inviterId: inviterDr.deviceId,
      welcome: ramp(2000, 9),
      welcomeSig: ramp(64, 3),
    };
    await tick(r);

    expect(r.log.startOver).toEqual([['welcome_rejected', 'decrypt']]);
    expect(r.log.paired).toEqual([]);
    expect(r.driver.phase()).toBe('idle');
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    await expect(r.keys.signPk()).rejects.toThrow();
    expect(r.timer.pending()).toEqual([]);
    expect(r.transport.named('postConfirm')).toEqual([]);
    expect(r.transport.named('deleteWelcome')).toEqual([]);
    for (const d of spy.derived) {
      for (const k of ['jt', 'sk', 'kn', 'mk'] as const) expect(allZero(d.keys[k])).toBe(true);
    }
    // And the human can scan again.
    r.transport.joinStatus = { status: 'pending' };
    await r.driver.scan(qr());
    await flush();
    expect(r.driver.phase()).toBe('joining');
  });

  it('a welcome signed by someone else is rejected with its own code', async () => {
    const r = makeRig();
    await toWaiting(r);
    const a = approve(r);
    const bad = a.welcomeSig.slice();
    bad[0] = bad[0]! ^ 1;
    r.transport.joinStatus = {
      status: 'approved',
      inviterId: inviterDr.deviceId,
      welcome: a.welcome,
      welcomeSig: bad,
    };
    await tick(r);
    expect(r.log.startOver).toEqual([['welcome_rejected', 'welcome_sig']]);
    expect(r.log.paired).toEqual([]);
    expect(await r.store.load()).toBeNull();
  });

  it('a throwing effect leaves the session in its previous persisted state', async () => {
    const r = makeRig();
    await toWaiting(r);
    const before = await stored(r.store);
    approve(r);

    r.keys.failKem = new Error('keystore locked');
    await tick(r);

    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.log.startOver).toEqual([]);
    expect(r.driver.phase()).toBe('joining');
    expect(await stored(r.store)).toEqual(before);
    expect(r.transport.named('postConfirm')).toEqual([]);
    // Back to waiting: the welcome timer is gone, the overall wait and the poll are armed again.
    expect(r.timer.pending()).toContain(JOIN_POLL_TIMER);
    expect(r.timer.pending()).toContain(JOIN_WAIT_TIMER);
    expect(r.timer.pending()).not.toContain(WELCOME_WAIT_TIMER);

    // The next poll hands the same welcome again and this time it opens.
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(1);
    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(r.log.paired).toEqual(['Alex']);
  });

  it('a commit that rejects at scan leaves nothing behind and the human can scan again', async () => {
    const r = makeRig();
    r.store.failNextCommit(new Error('disk full'));
    await r.driver.scan(qr());
    await flush();

    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.driver.phase()).toBe('idle');
    expect(await r.store.load()).toBeNull();
    expect(r.transport.calls).toEqual([]);
    expect(r.keys.seeds).toEqual([]);
    expect(r.timer.pending()).toEqual([]);
    // The secrets derived for the abandoned scan are zero.
    expect(spy.derived).toHaveLength(1);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }

    await r.driver.scan(qr());
    await flush();
    expect(r.driver.phase()).toBe('joining');
    expect(r.transport.named('postJoin')).toHaveLength(1);
  });

  it('a key failure that cannot be put back ends the pairing cleanly', async () => {
    const r = makeRig();
    r.keys.failGenerate = new Error('keystore locked');
    await r.driver.scan(qr());
    await flush();

    expect(r.log.notices).toEqual(['internal_error']);
    // The joining record was stored before keys were asked for: it is removed again.
    expect(r.log.startOver).toEqual([['gave_up', undefined]]);
    expect(r.driver.phase()).toBe('idle');
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.transport.calls).toEqual([]);
    expect(r.timer.pending()).toEqual([]);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
  });

  it('a signing failure after the keys exist ends the pairing and wipes', async () => {
    const r = makeRig();
    r.keys.failSign = new Error('keystore locked');
    await r.driver.scan(qr());
    await flush();

    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.log.startOver).toEqual([['gave_up', undefined]]);
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.transport.named('postJoin')).toEqual([]);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
  });

  it('dispatch refuses answer events', async () => {
    // `scanned` is refused too: only `scan` builds it, so the QR zero-fill cannot be bypassed.
    const idle = makeRig();
    const scannedQr = qr();
    await idle.driver.dispatch({
      type: 'scanned',
      qr: scannedQr,
      self: { name: 'Sam', model: 'Pixel 9' },
      entropy: { signSeed: ramp(32), kemSeed: ramp(32, 1), nameNonce: ramp(24, 2) },
    } as never);
    await flush();
    expect(idle.driver.phase()).toBe('idle');
    expect(idle.transport.calls).toEqual([]);
    expect(idle.store.commits).toBe(0);
    expect(idle.keys.seeds).toEqual([]);
    expect(idle.log.notices).toEqual([]);

    const r = makeRig();
    await toConfirming(r);
    const before = await stored(r.store);
    const commits = r.store.commits;
    const calls = r.transport.calls.length;
    const id = r.transport.joinId;

    // Each of these would end or advance the pairing if the driver took it.
    const answers = [
      { type: 'status', result: { ok: true, join: { status: 'final' } } },
      { type: 'status', result: { ok: true, join: { status: 'aborted' } } },
      { type: 'confirm_failed', error: 'used' },
      { type: 'welcome_failed', code: 'decrypt' },
      { type: 'join_failed', error: 'used' },
      { type: 'join_posted', joinId: id, sigJoin: ramp(64) },
      { type: 'keys_ready', signPk: ramp(32), kemPk: ramp(1216) },
      { type: 'welcome_opened', opened: {} },
      { type: 'confirm_posted' },
    ];
    for (const a of answers) await r.driver.dispatch(a as never);
    await flush();

    expect(r.log.confirming).toEqual(['Alex']);
    expect(r.log.paired).toEqual([]);
    expect(r.log.startOver).toEqual([]);
    expect(r.log.notices).toEqual([]);
    expect(r.driver.phase()).toBe('joining');
    expect(r.store.commits).toBe(commits);
    expect(await stored(r.store)).toEqual(before);
    expect(r.transport.calls.length).toBe(calls);

    // The human events are not refused.
    await r.driver.dispatch({ type: 'give_up' });
    await flush();
    expect(r.log.startOver).toEqual([['gave_up', undefined]]);
  });

  it('join_wait timer fires and starts over', async () => {
    const r = makeRig();
    await toWaiting(r);
    expect(r.timer.pending()).toContain(JOIN_WAIT_TIMER);

    r.timer.advanceTo(NOW + JOIN_WAIT);
    await flush();

    expect(r.log.startOver).toEqual([['welcome_timeout', undefined]]);
    expect(r.driver.phase()).toBe('idle');
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.timer.pending()).toEqual([]);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
    // No further poll goes out.
    const polls = r.transport.named('getJoin').length;
    r.timer.advanceTo(NOW + 5n * JOIN_WAIT);
    await flush();
    expect(r.transport.named('getJoin')).toHaveLength(polls);
  });

  it('poll fault retries', async () => {
    const r = makeRig();
    await toWaiting(r);
    r.transport.joinStatus = 'throw';

    await tick(r);
    expect(r.log.notices).toEqual(['connection_problem']);
    expect(r.log.startOver).toEqual([]);
    expect(r.driver.phase()).toBe('joining');
    expect(r.timer.pending()).toContain(JOIN_POLL_TIMER);
    // Faults in a row are quiet: the human was told once.
    await tick(r);
    await tick(r);
    expect(r.transport.named('getJoin')).toHaveLength(3);
    expect(r.log.notices).toEqual(['connection_problem']);

    // The network is back: the poll carries on and the pairing completes.
    approve(r);
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(1);
    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(r.log.paired).toEqual(['Alex']);
  });

  it('a poll fault while waiting for final also retries', async () => {
    const r = makeRig();
    await toConfirming(r);
    r.transport.joinStatus = 'throw';
    await tick(r);
    await tick(r);
    expect(r.log.startOver).toEqual([]);
    expect(r.log.paired).toEqual([]);
    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(r.log.paired).toEqual(['Alex']);
  });

  it('a transport fault on the join is retried, then the join goes through', async () => {
    const r = makeRig();
    r.transport.script.postJoin = 'throw';
    await r.driver.scan(qr());
    await flush();
    expect(r.transport.named('postJoin')).toHaveLength(1);
    expect(r.timer.pending()).toEqual([JOIN_RETRY_TIMER]);
    expect(r.log.startOver).toEqual([]);
    await tick(r);
    expect(r.transport.named('postJoin')).toHaveLength(2);

    r.transport.script.postJoin = 'ok';
    await tick(r);
    expect(r.transport.named('postJoin')).toHaveLength(3);
    const rec = await stored(r.store);
    expect(rec.phase === 'joining' && rec.joinId).toEqual(r.transport.joinId);
    expect(r.timer.pending().sort()).toEqual([JOIN_POLL_TIMER, JOIN_WAIT_TIMER].sort());
    expect(r.log.notices).toEqual([]);
  });

  it('a join that never gets through ends the pairing with one notice', async () => {
    const r = makeRig();
    r.transport.script.postJoin = 'throw';
    await r.driver.scan(qr());
    await flush();
    for (let i = 0; i < 10; i++) await tick(r);

    // The first try and five retries.
    expect(r.transport.named('postJoin')).toHaveLength(6);
    expect(r.log.notices).toEqual(['connection_problem']);
    expect(r.log.startOver).toEqual([['gave_up', undefined]]);
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.timer.pending()).toEqual([]);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
  });

  it('a relay refusal of the join starts over', async () => {
    const r = makeRig();
    r.transport.script.postJoin = { error: 'used' };
    await r.driver.scan(qr());
    await flush();
    expect(r.log.startOver).toEqual([['relay_refused', undefined]]);
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
  });

  it('a transport fault on CONFIRM is retried until it lands', async () => {
    const r = makeRig();
    await toWaiting(r);
    approve(r);
    r.transport.script.postConfirm = 'throw';
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(1);
    expect(r.log.startOver).toEqual([]);
    expect(r.timer.pending()).toContain(JOIN_RETRY_TIMER);

    r.transport.script.postConfirm = 'ok';
    await tick(r);
    expect(r.transport.named('postConfirm')).toHaveLength(2);
    const [first, second] = r.transport.named('postConfirm');
    expect(equalBytes(first!.confirm, second!.confirm)).toBe(true);
    expect(r.timer.pending()).not.toContain(JOIN_RETRY_TIMER);
    r.transport.joinStatus = { status: 'final' };
    await tick(r);
    expect(r.log.paired).toEqual(['Alex']);
  });

  it('a relay refusal of CONFIRM starts over and wipes', async () => {
    const r = makeRig();
    await toWaiting(r);
    approve(r);
    r.transport.script.postConfirm = { error: 'used' };
    await tick(r);
    expect(r.log.startOver).toEqual([['relay_refused', undefined]]);
    expect(r.log.paired).toEqual([]);
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(spy.wipes.flatMap((w) => w.snapshots).some((b) => equalBytes(b, CK))).toBe(true);
    for (const w of spy.wipes) for (const b of w.buffers) expect(allZero(b)).toBe(true);
  });

  it('status aborted starts over and wipes', async () => {
    const r = makeRig();
    await toWaiting(r);
    r.transport.joinStatus = { status: 'aborted' };
    await tick(r);
    expect(r.log.startOver).toEqual([['aborted', undefined]]);
    expect(await r.store.load()).toBeNull();
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
  });

  it('restart with a joining record shows start over', async () => {
    const first = makeRig();
    await toWaiting(first);
    await first.driver.stop();
    const stale = await stored(first.store);
    expect(stale.phase).toBe('joining');

    const second = makeRig({ store: first.store, keys: first.keys, clock: first.clock });
    await second.driver.restart();
    await flush();

    expect(second.log.startOver).toEqual([['restart', undefined]]);
    expect(second.driver.phase()).toBe('idle');
    expect(await first.store.load()).toBeNull();
    expect(first.keys.discards).toBe(1);
    // Nothing goes to the relay and nothing is polled.
    expect(second.transport.calls).toEqual([]);
    expect(second.timer.pending()).toEqual([]);
    // The human can start again.
    await second.driver.scan(qr());
    await flush();
    expect(second.driver.phase()).toBe('joining');
  });

  it('restart with a final record leaves it alone and keeps CK_1 out of memory', async () => {
    const first = makeRig();
    await toPaired(first);
    await first.driver.stop();
    const before = await stored(first.store);
    const commits = first.store.commits;

    const second = makeRig({ store: first.store, keys: first.keys, clock: first.clock });
    await second.driver.restart();
    await flush();
    expect(second.log.startOver).toEqual([]);
    expect(second.log.paired).toEqual([]);
    expect(second.driver.phase()).toBe('final');
    expect(first.store.commits).toBe(commits);
    expect(await stored(first.store)).toEqual(before);
    // A scan is not taken while paired.
    await second.driver.scan(qr());
    await flush();
    expect(second.transport.calls).toEqual([]);
    expect(second.driver.phase()).toBe('final');
  });

  it('restart with a live inviter record is an error and changes nothing', async () => {
    const store = new FakeStore();
    await store.commit({
      pairing: {
        role: 'inviter',
        phase: 'invite',
        coupleNonce: new Uint8Array(32).fill(1),
        secretS: new Uint8Array(32).fill(2),
        qrExpiresAtMs: 1n,
      },
    });
    const r = makeRig({ store });
    await r.driver.restart();
    await flush();
    expect(r.log.notices).toEqual(['internal_error']);
    expect(r.log.startOver).toEqual([]);
    expect((await store.load())?.role).toBe('inviter');
    expect(store.commits).toBe(1);

    // The same record stops a scan too.
    await r.driver.scan(qr());
    await flush();
    expect(r.log.notices).toEqual(['internal_error', 'internal_error']);
    expect(r.transport.calls).toEqual([]);
    expect(r.keys.seeds).toEqual([]);
  });

  it('an idle inviter record is no pairing: a scan goes through (finding 8)', async () => {
    const store = new FakeStore();
    await store.commit({
      pairing: { role: 'inviter', phase: 'idle', coupleNonce: new Uint8Array(32) },
    });
    const r = makeRig({ store });
    await r.driver.scan(qr());
    await flush();
    expect(r.log.notices).toEqual([]);
    expect(r.transport.calls.length).toBeGreaterThan(0);
    expect((await store.load())?.role).toBe('joiner');
  });

  it('restart drops a live pairing the driver held and zero-fills it', async () => {
    const r = makeRig();
    await toWaiting(r);
    await r.driver.restart();
    await flush();
    expect(r.log.startOver).toEqual([['restart', undefined]]);
    expect(r.timer.pending()).toEqual([]);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
  });

  it('giveUp cancels a live pairing', async () => {
    const r = makeRig();
    await toWaiting(r);
    await r.driver.giveUp();
    await flush();
    expect(r.log.startOver).toEqual([['gave_up', undefined]]);
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.timer.pending()).toEqual([]);
  });

  it('a second scan does not replace a live pairing', async () => {
    const r = makeRig();
    await toWaiting(r);
    const before = await stored(r.store);
    const second = qr();
    await r.driver.scan(second);
    await flush();
    expect(await stored(r.store)).toEqual(before);
    expect(r.transport.named('postJoin')).toHaveLength(1);
    expect(allZero(second)).toBe(true);
  });

  it('a QR that does not decode starts over without touching the relay or the store', async () => {
    const r = makeRig();
    await r.driver.scan(new Uint8Array(84));
    await flush();
    expect(r.log.startOver).toEqual([['bad_qr', undefined]]);
    expect(r.store.commits).toBe(0);
    expect(r.transport.calls).toEqual([]);
    expect(r.keys.seeds).toEqual([]);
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
    try {
      const a = makeRig();
      a.keys.failGenerate = new Error(marker);
      await a.driver.scan(qr());
      await flush();
      notices.push(...a.log.notices);

      const b = makeRig();
      await toWaiting(b);
      approve(b);
      b.keys.failKem = new Error(marker);
      await tick(b);
      b.transport.joinStatus = 'throw';
      await tick(b);
      b.store.failNextCommit(new Error(marker));
      b.transport.joinStatus = { status: 'aborted' };
      await tick(b);
      notices.push(...b.log.notices);
    } finally {
      for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) console[k] = saved[k];
    }
    expect(logged).toEqual([]);
    const known = new Set(['connection_problem', 'relay_refused', 'internal_error']);
    expect(notices).toContain('internal_error');
    expect(notices).toContain('connection_problem');
    const secrets = unrecorded(() => realPairing.derivePairing(s0, coupleId));
    for (const n of notices) {
      expect(known.has(n)).toBe(true);
      expect(n).not.toContain(marker);
      for (const sec of [s0, CK, secrets.sk, secrets.jt]) expect(n).not.toContain(hex(sec));
    }
  });

  it('stop zero-fills the secrets held in memory and ignores later timers', async () => {
    const r = makeRig();
    await toWaiting(r);
    await r.driver.stop();
    for (const k of ['jt', 'sk'] as const) expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    const polls = r.transport.named('getJoin').length;
    r.timer.advanceTo(NOW + 5n * JOIN_WAIT);
    await flush();
    expect(r.transport.named('getJoin')).toHaveLength(polls);
    expect(r.log.startOver).toEqual([]);
    // The stored record is intact: the next launch's restart shows start over.
    expect((await stored(r.store)).phase).toBe('joining');
    // And a stopped driver takes no new scan.
    await r.driver.scan(qr());
    await flush();
    expect(r.transport.named('postJoin')).toHaveLength(1);
  });

  it('a screen that throws does not break the pairing', async () => {
    const r = makeRig();
    const boom: JoinerUi = {
      showConfirming: () => {
        throw new Error('render bug');
      },
      showPaired: () => {
        throw new Error('render bug');
      },
      showStartOver: () => {
        throw new Error('render bug');
      },
      notice: () => {
        throw new Error('render bug');
      },
    };
    const driver = createJoinerDriver(
      {
        transport: r.transport,
        keys: r.keys,
        clock: r.clock,
        timer: r.timer,
        random: r.random,
        store: r.store,
      },
      boom,
      { self: { name: 'Sam', model: 'Pixel 9' } },
    );
    await driver.scan(qr());
    await flush();
    expect(driver.phase()).toBe('joining');
    await driver.giveUp();
    await flush();
    expect(driver.phase()).toBe('idle');
  });

  it('welcome_wait firing starts over', async () => {
    const r = makeRig();
    await toWaiting(r);
    approve(r);
    // The key store is slow: the welcome is approved but does not open for longer than WELCOME_WAIT.
    let release!: () => void;
    r.keys.holdKem = new Promise<void>((resolve) => {
      release = resolve;
    });
    await tick(r);
    expect(r.timer.pending()).toContain(WELCOME_WAIT_TIMER);
    r.timer.advanceTo(r.clock.now() + BigInt(WELCOME_WAIT_MS));
    await flush();
    expect(r.log.startOver).toEqual([]);

    release();
    await flush();
    expect(r.log.startOver).toEqual([['welcome_timeout', undefined]]);
    expect(r.log.paired).toEqual([]);
    expect(r.driver.phase()).toBe('idle');
    expect(await r.store.load()).toBeNull();
    expect(r.keys.discards).toBe(1);
    expect(r.transport.named('postConfirm')).toEqual([]);
    expect(r.timer.pending()).toEqual([]);
    // Wiped: every named buffer is zero, CK_1 never reached memory, and the KEM secret is zero.
    for (const w of spy.wipes) for (const b of w.buffers) expect(allZero(b)).toBe(true);
    for (const k of ['jt', 'sk', 'kn', 'mk'] as const) {
      expect(allZero(spy.derived[0]!.keys[k])).toBe(true);
    }
    expect(r.keys.kemSecrets).toHaveLength(1);
    expect(allZero(r.keys.kemSecrets[0]!.ref)).toBe(true);
  });

  it("zeroing the driver's CK_1 after persist_paired does not change the stored record", async () => {
    const store = new ReferenceStore();
    const r = makeRig({ store });
    await toPaired(r);
    expect(r.log.paired).toEqual(['Alex']);
    const final = await stored(store);
    expect(final.phase === 'final' && equalBytes(final.coupleKeyCk1, CK)).toBe(true);
    // And it stays right once the driver lets go of everything.
    await r.driver.stop();
    const after = await stored(store);
    expect(after.phase === 'final' && equalBytes(after.coupleKeyCk1, CK)).toBe(true);
  });

  it("zeroing the driver's CK_1 after loading a final record does not change the stored record", async () => {
    const store = new ReferenceStore();
    const first = makeRig({ store });
    await toPaired(first);
    await first.driver.stop();

    const second = makeRig({ store, keys: first.keys, clock: first.clock });
    await second.driver.restart();
    await flush();
    expect(second.driver.phase()).toBe('final');
    const rec = await stored(store);
    expect(rec.phase === 'final' && equalBytes(rec.coupleKeyCk1, CK)).toBe(true);
    await second.driver.stop();
    const after = await stored(store);
    expect(after.phase === 'final' && equalBytes(after.coupleKeyCk1, CK)).toBe(true);
  });
});
