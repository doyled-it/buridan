// Two real drivers, one in-memory relay fake (test-only, not the real relay): the inviter's phone
// and the joiner's phone run the whole pairing against each other. Time is the shared FakeClock,
// moved in small steps so each phone's own FakeTimer fires what is due.

import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import { equalBytes } from '../../src/sync/bytes';
import { createInviterDriver } from '../../src/sync/inviter-driver';
import type { InviterUi } from '../../src/sync/inviter-driver';
import { createJoinerDriver } from '../../src/sync/joiner-driver';
import type { JoinerUi } from '../../src/sync/joiner-driver';
import { coupleIdOf, deviceIdOf } from '../../src/sync/kdf';
import { makeDeviceRecord } from '../../src/sync/layouts';
import { xwingKeypair } from '../../src/sync/hybrid';
import type { PersistedInviter, PersistedPairing } from '../../src/sync/ports';
import { allZero, flush, ramp } from './driver-helpers';
import { FakeClock, FakeKeys, FakeOutbox, FakeRandom, FakeStore, FakeTimer } from './fakes';
import { FakeRelay } from './relay-fake';

const NOW = 1_800_000_000_000n;

async function makePair() {
  const clock = new FakeClock(NOW);
  const relay = new FakeRelay(clock);

  // The inviter's phone.
  const aKeys = new FakeKeys();
  const a = await aKeys.generateDevice({ sign: ramp(32, 1), kem: ramp(32, 101) });
  const aSelf = {
    dr: makeDeviceRecord({ slot: 0, signPk: a.signPk, kemPk: a.kemPk }),
    name: 'Alex',
    relayId: 0,
  };
  const aTimer = new FakeTimer(clock);
  const aStore = new FakeStore();
  const aOutbox = new FakeOutbox();
  const aLog = {
    qrs: [] as Uint8Array[],
    allow: [] as Array<[string, string]>,
    yesno: [] as Array<[string, string]>,
    notices: [] as string[],
    paired: [] as Array<[string, string]>,
  };
  const aUi: InviterUi = {
    showQr: (qr) => aLog.qrs.push(qr.slice()),
    promptAllow: (n, m) => aLog.allow.push([n, m]),
    promptYesNo: (n, m) => aLog.yesno.push([n, m]),
    notice: (c) => aLog.notices.push(c),
    paired: (n, m) => aLog.paired.push([n, m]),
  };
  const inviter = createInviterDriver(
    {
      transport: relay,
      keys: aKeys,
      clock,
      timer: aTimer,
      random: new FakeRandom(9),
      store: aStore,
      outbox: aOutbox,
    },
    aUi,
    { self: aSelf },
  );

  // The joiner's phone.
  const bKeys = new FakeKeys();
  const bTimer = new FakeTimer(clock);
  const bStore = new FakeStore();
  const bLog = {
    confirming: [] as string[],
    paired: [] as string[],
    startOver: [] as Array<[string, string | undefined]>,
    notices: [] as string[],
  };
  const bUi: JoinerUi = {
    showConfirming: (n) => bLog.confirming.push(n),
    showPaired: (n) => bLog.paired.push(n),
    showStartOver: (r, w) => bLog.startOver.push([r, w]),
    notice: (c) => bLog.notices.push(c),
  };
  const joiner = createJoinerDriver(
    {
      transport: relay,
      keys: bKeys,
      clock,
      timer: bTimer,
      random: new FakeRandom(21),
      store: bStore,
    },
    bUi,
    { self: { name: 'Sam', model: 'Pixel 9' } },
  );

  /** Moves time forward in half-second steps, firing both phones' timers as they come due. */
  async function advance(ms: number): Promise<void> {
    const end = clock.now() + BigInt(ms);
    while (clock.now() < end) {
      const next = clock.now() + 500n < end ? clock.now() + 500n : end;
      aTimer.advanceTo(next);
      bTimer.advanceTo(next);
      await flush();
    }
  }

  return {
    clock,
    relay,
    aKeys,
    aSelf,
    aTimer,
    aStore,
    aOutbox,
    aLog,
    inviter,
    bKeys,
    bTimer,
    bStore,
    bLog,
    joiner,
    advance,
  };
}
type Pair = Awaited<ReturnType<typeof makePair>>;

async function loaded(store: FakeStore): Promise<PersistedPairing> {
  const rec = await store.load();
  if (!rec) throw new Error('nothing stored');
  return rec;
}

/** A shows its QR, B scans it, A sees the join and the Allow prompt is up. */
async function toAllowPrompt(p: Pair): Promise<void> {
  await p.inviter.start();
  await flush();
  const qr = p.aLog.qrs[p.aLog.qrs.length - 1];
  if (!qr) throw new Error('no QR shown');
  await p.joiner.scan(qr.slice());
  await flush();
}

/** A taps Allow, B opens the welcome and sends CONFIRM, A's Yes or No question is up. */
async function toYesNo(p: Pair): Promise<void> {
  await p.inviter.allow();
  await flush();
  await p.advance(2500);
}

describe('two drivers against one relay', () => {
  it('pairs end to end: both phones reach paired and agree on CK_1', async () => {
    const p = await makePair();
    await toAllowPrompt(p);

    // The inviter learned the joiner's name from the join, opened under the pairing secret.
    expect(p.aLog.allow).toEqual([['Sam', 'Pixel 9']]);
    expect(p.bLog.paired).toEqual([]);
    expect(p.relay.join?.status).toBe('pending');

    await toYesNo(p);
    expect(p.aLog.yesno).toEqual([['Sam', 'Pixel 9']]);
    expect(p.relay.join?.status).toBe('approved');
    // The joiner deleted the welcome, so the relay's `approved` carries no welcome any more and
    // the port says so.
    await p.advance(2500);
    expect(p.relay.joinStatuses).toContain('approved');
    expect(p.relay.joinStatuses[p.relay.joinStatuses.length - 1]).toBe('approved_gone');
    // The joiner already shows "Paired with Alex" (6.2 step 6), before the Yes it is waiting for.
    expect(p.bLog.confirming).toEqual(['Alex']);
    // Nothing is paired and nothing is queued before the human says Yes.
    expect(p.bLog.paired).toEqual([]);
    expect(p.aLog.paired).toEqual([]);
    expect(p.aOutbox.calls).toEqual([]);
    expect((await loaded(p.bStore)).role === 'joiner' && (await loaded(p.bStore)).phase).toBe(
      'joining',
    );

    await p.inviter.yes();
    await flush();
    expect(p.relay.join?.status).toBe('final');
    expect(p.aLog.paired).toEqual([['Sam', 'Pixel 9']]);
    await p.advance(2500);
    expect(p.bLog.paired).toEqual(['Alex']);
    expect(p.bLog.confirming).toEqual(['Alex']);

    // The joiner persisted CK_1, and it is the inviter's CK_1.
    const bRec = await loaded(p.bStore);
    if (bRec.role !== 'joiner' || bRec.phase !== 'final') throw new Error('joiner not final');
    const aRec = await loaded(p.aStore);
    if (aRec.role !== 'inviter' || aRec.phase !== 'final') throw new Error('inviter not final');
    expect(allZero(bRec.coupleKeyCk1)).toBe(false);
    expect(equalBytes(bRec.coupleKeyCk1, aRec.coupleKeyCk)).toBe(true);
    expect(equalBytes(bRec.coupleKeyCk1, p.aOutbox.calls[0]!.coupleKey)).toBe(true);
    expect(bRec.epoch).toBe(1);
    expect(equalBytes(bRec.coupleNonce, aRec.coupleNonce)).toBe(true);
    expect(equalBytes(bRec.coupleId, coupleIdOf(aRec.coupleNonce))).toBe(true);
    expect(bRec.roster).toHaveLength(1);
    expect(bRec.roster[0]!.dr).toEqual(p.aSelf.dr);

    // The inviter queued its pre-pairing ops with the joiner's DeviceRecord.
    expect(p.aOutbox.calls).toHaveLength(1);
    const added = p.aOutbox.calls[0]!.deviceAddFor;
    const bSignPk = await p.bKeys.signPk();
    expect(added.slot).toBe(1);
    expect(equalBytes(added.signPk, bSignPk)).toBe(true);
    expect(equalBytes(added.deviceId, deviceIdOf(bSignPk))).toBe(true);
    expect(aRec.prePairingEnqueued).toBe(true);
    expect(aRec.join.joinerName).toBe('Sam');
    expect(aRec.join.joinerModel).toBe('Pixel 9');

    // The relay registered the joiner's device, and the welcome is gone from it.
    expect(p.relay.space?.paired).toBe(true);
    expect(p.relay.space?.devices.map((d) => equalBytes(d.deviceId, added.deviceId))).toEqual([
      true,
    ]);
    expect(p.relay.join?.welcome).toBeNull();
    expect(p.relay.join?.welcomeSig).toBeNull();

    // Both phones are done: records final, nothing armed, nothing said that was not expected.
    expect(p.inviter.phase()).toBe('final');
    expect(p.joiner.phase()).toBe('final');
    expect(p.aTimer.pending()).toEqual([]);
    expect(p.bTimer.pending()).toEqual([]);
    expect(p.aLog.notices).toEqual([]);
    expect(p.bLog.notices).toEqual([]);
    expect(p.bLog.startOver).toEqual([]);
    // The joiner's device key is the one the relay holds and the welcome was signed for.
    expect(ed25519.getPublicKey(ramp(32, 1))).toEqual(p.aSelf.dr.signPk);
    expect(xwingKeypair(ramp(32, 101)).kemPk).toEqual(p.aSelf.dr.kemPk);
    // The relay saw exactly the calls the protocol says, in order.
    expect(p.relay.calls).toEqual([
      'createSpace',
      'putInvite',
      'postJoin',
      'putDecision',
      'getJoin',
      'deleteWelcome',
      'postConfirm',
      'getJoin',
      'finalize',
      'getJoin',
    ]);
  });

  it('A taps No: the joiner shows start over and holds nothing', async () => {
    const p = await makePair();
    await toAllowPrompt(p);
    await toYesNo(p);
    expect(p.aLog.yesno).toEqual([['Sam', 'Pixel 9']]);

    await p.inviter.no();
    await flush();
    // A abandoned the join and the space, and shows a fresh QR in a new space.
    expect(p.aLog.notices).toEqual(['pairing_did_not_finish']);
    expect(p.aLog.qrs).toHaveLength(2);
    expect(p.aOutbox.calls).toEqual([]);
    expect(p.aLog.paired).toEqual([]);

    await p.advance(2500);
    expect(p.bLog.paired).toEqual([]);
    expect(p.bLog.startOver).toHaveLength(1);
    expect(['aborted', 'expired']).toContain(p.bLog.startOver[0]![0]);
    expect(p.joiner.phase()).toBe('idle');
    expect(await p.bStore.load()).toBeNull();
    await expect(p.bKeys.signPk()).rejects.toThrow();
    expect(p.bTimer.pending()).toEqual([]);
    // B can scan the new QR and the second pairing starts clean.
    const aRec = (await loaded(p.aStore)) as PersistedInviter;
    expect(aRec.phase).toBe('invite');
    await p.joiner.scan(p.aLog.qrs[1]!.slice());
    await flush();
    expect(p.joiner.phase()).toBe('joining');
    expect(p.aLog.allow).toHaveLength(2);
  });

  it('A taps Deny at the Allow prompt: the joiner starts over without a welcome', async () => {
    const p = await makePair();
    await toAllowPrompt(p);
    await p.inviter.deny();
    await flush();
    await p.advance(2500);

    expect(p.bLog.paired).toEqual([]);
    expect(p.bLog.startOver).toHaveLength(1);
    expect(await p.bStore.load()).toBeNull();
    expect(p.aOutbox.calls).toEqual([]);
    expect(p.relay.calls).not.toContain('postConfirm');
  });

  it('the joiner restarts mid-pairing: it starts over and the inviter never pairs', async () => {
    const p = await makePair();
    await toAllowPrompt(p);
    await p.joiner.stop();

    const again = createJoinerDriver(
      {
        transport: p.relay,
        keys: p.bKeys,
        clock: p.clock,
        timer: new FakeTimer(p.clock),
        random: new FakeRandom(22),
        store: p.bStore,
      },
      {
        showConfirming: (n) => p.bLog.confirming.push(n),
        showPaired: (n) => p.bLog.paired.push(n),
        showStartOver: (r, w) => p.bLog.startOver.push([r, w]),
        notice: (c) => p.bLog.notices.push(c),
      },
      { self: { name: 'Sam', model: 'Pixel 9' } },
    );
    await again.restart();
    await flush();
    expect(p.bLog.startOver).toEqual([['restart', undefined]]);
    expect(await p.bStore.load()).toBeNull();

    // A still has the lock and nothing was ever sent in the joiner's name afterwards.
    await p.inviter.allow();
    await flush();
    await p.advance(60_000);
    expect(p.aLog.paired).toEqual([]);
    expect(p.aOutbox.calls).toEqual([]);
  });
});
