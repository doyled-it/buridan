// The shipped core transport against the real relay (app-runtime design, section 10). The two-phone
// simulation's phones normally talk through the simulation's own transports (sim/transport.ts), an
// independent reading of the protocol. Here the same phones, drivers, clients and relay Durable
// Object run with `createRelayTransport` from core underneath (sim/core-adapters.ts), so a path,
// a header, a layout or a frame the shipped code gets wrong fails against the relay's own checks.
//
// Four groups: pairing (the happy path, replayed frames, restarts), a sweep that kills the
// inviter at every call it makes to its ports, sync (convergence and restarts through
// `createRelayTransport(...).syncTransport`), and tombstones (`withTombstoneCheck` over the core
// sync transport against a real leave and against a relay that serves a bad tombstone).

import { YESNO_TTL_MS, coupleIdOf, decodeReceiverState, withTombstoneCheck } from '@buridan/core';
import type {
  RelayMessage,
  RosterEntry,
  SyncConnection,
  SyncFrame,
  SyncTransport,
  TombstoneReason,
} from '@buridan/core';
import { describe, expect, it, vi } from 'vitest';
import { FakeStore } from '../../core/test/sync/fakes';
import { HOST, b64u, toHex } from './fixtures';
import { CoreSimSyncTransport, rawFetch, setTransportMode } from './sim/core-adapters';
import type { RawReply, SocketEvent } from './sim/core-adapters';
import type { CommitHold } from './sim/crash-store';
import type { Phone } from './sim/phone';
import {
  JOIN_POLL_MS,
  expectConfirmingBeforeYes,
  finishPairing,
  newCouple,
  newPhone,
  postRawConfirm,
  showQr,
  toAllowed,
  toLocked,
  toYesNo,
} from './sim/scenario';
import type { Couple } from './sim/scenario';
import { expectDisk, healBy, idea, react, relayFacts, rename, saved } from './sim/sync-facts';
import { converged, pairedCouple, startBoth, useSyncSim } from './sim/sync-phone';
import type { SyncCouple } from './sim/sync-phone';
import type { RelaySyncTransport } from './sim/transport';
import { advance, eventually, quiesce, simNowMs } from './sim/world';

setTransportMode('core');
useSyncSim();
// Scenarios step a clock through minutes of timers, each step waiting for the phones to go quiet.
vi.setConfig({ testTimeout: 60000, hookTimeout: 15000 });

const hex = (b: Uint8Array) => toHex(b);
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** A frame as the relay would deliver it again: same values, buffers of its own. */
function again<T extends RelayMessage>(m: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) out[k] = v instanceof Uint8Array ? v.slice() : v;
  return out as T;
}

// ---- pairing ----

describe('pairing with the core transport', () => {
  it('two phones pair through createRelayTransport, and B shows Paired before A taps Yes', async () => {
    const c = await newCouple('core-happy');
    const { a, b } = c;
    await toYesNo(c); // includes expectConfirmingBeforeYes
    expect(b.joinerLog.confirming).toEqual(['Alex']);
    expect(b.joinerLog.paired).toEqual([]);
    expect(a.inviterLog.yesno).toEqual([['Sam', 'Pixel 9']]);
    await finishPairing(c);

    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putDecision', 'finalize']);
    expect(b.transport.calls.filter((x) => x === 'postJoin')).toHaveLength(1);
    expect(b.transport.calls).toContain('postConfirm');
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_confirm']);
    expect(a.inviterLog.paired).toEqual([['Sam', 'Pixel 9']]);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(b.joinerLog.confirming).toEqual(['Alex']);

    const pa = await a.paired();
    const pb = await b.paired();
    expect(hex(pa.coupleKey)).toBe(hex(pb.coupleKey));
    expect(hex(pa.coupleId)).toBe(hex(pb.coupleId));
    const relay = await a.relay();
    expect((await relay.devices()).map((d) => d.slot)).toEqual([0, 1]);
    expect(hex((await relay.devices())[1]!.deviceId)).toBe(hex(await b.deviceId()));
    expect(await relay.joinStatuses()).toEqual(['final']);
    expect(await relay.pairedAt()).not.toBeNull();
    expect(a.outbox.calls).toBe(1);
  });

  it('replayed pairing frames are ignored', async () => {
    const c = await newCouple('core-replay');
    const { a, b } = c;
    await toYesNo(c);
    const aRelay = await a.relay();
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_confirm']);
    const frames = a.transport.frames.map((f) => again(f));
    const record = await a.store.load();
    const commits = a.store.commits;
    const calls = [...a.transport.calls];
    const joinsBefore = await aRelay.joins();

    // While the question stands, the request and the CONFIRM arrive again, twice, in both orders.
    for (const f of [...frames, ...frames.slice().reverse()]) a.transport.injectFrame(again(f));
    await quiesce();
    expect(a.inviterLog.yesno).toHaveLength(1);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.store.commits).toBe(commits);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(calls);
    expect(await aRelay.joins()).toEqual(joinsBefore);

    // The relay does not forward the same CONFIRM again when B's retry reaches it, and it refuses
    // a different one: the first CONFIRM stays.
    const joinId = joinsBefore[0]!.joinId;
    const qr = a.inviterLog.qrs[0]!;
    const sameConfirm = frames.find((f) => f.t === 'join_confirm');
    if (sameConfirm?.t !== 'join_confirm') throw new Error('no confirm frame');
    expect(await postRawConfirm(qr, joinId, sameConfirm.confirm)).toEqual({ status: 200 });
    expect(await postRawConfirm(qr, joinId, new Uint8Array(32).fill(3))).toEqual({
      status: 409,
      error: 'used',
    });
    await quiesce();
    expect(a.transport.frames.map((f) => f.t)).toEqual(['join_request', 'join_confirm']);

    await finishPairing(c);
    const final = await a.store.load();
    expect(final).toMatchObject({ phase: 'final', prePairingEnqueued: true });
    const finalCommits = a.store.commits;
    const finalCalls = [...a.transport.calls];
    expect(a.outbox.calls).toBe(1);
    expect(a.outbox.queued).toHaveLength(1);

    // After final, the same frames again change nothing.
    for (const f of frames) a.transport.injectFrame(again(f));
    await quiesce();
    expect(c.inviter.phase()).toBe('final');
    expect(a.inviterLog.yesno).toHaveLength(1);
    expect(a.inviterLog.allow).toHaveLength(1);
    expect(a.inviterLog.paired).toHaveLength(1);
    expect(a.inviterLog.notices).toEqual([]);
    expect(a.store.commits).toBe(finalCommits);
    expect(await a.store.load()).toEqual(final);
    expect(a.transport.calls).toEqual(finalCalls);
    expect(a.transport.calls.filter((x) => x === 'finalize')).toHaveLength(1);
    expect(a.outbox.calls).toBe(1);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(b.joinerLog.confirming).toEqual(['Alex']);
    expect(b.joinerLog.startOver).toEqual([]);
  });

  it('A restarts in locked: the same lock stays and the pairing finishes', async () => {
    const c = await newCouple('core-rlock');
    const { a, b } = c;
    await toLocked(c);
    const before = await a.store.load();
    if (before?.role !== 'inviter' || before.phase !== 'locked') throw new Error('state');
    const aRelay = await a.relay();
    await c.inviter.stop();
    c.inviter = await a.startInviter({ name: 'Alex' });
    await c.inviter.restart();
    await eventually(() => a.inviterLog.allow.length === 2, 'the Allow prompt again');
    const after = await a.store.load();
    if (after?.role !== 'inviter' || after.phase !== 'locked') throw new Error('state');
    expect(hex(after.lock.joinHash)).toBe(hex(before.lock.joinHash));
    expect(hex(after.join.joinId)).toBe(hex(before.join.joinId));
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0]);

    await c.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await expectConfirmingBeforeYes(c);
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  });

  it('A restarts in allowed with the lock and waits inside the remaining YESNO_TTL', async () => {
    const c = await newCouple('core-rallowed');
    const { a, b } = c;
    await toAllowed(c);
    const aRelay = await a.relay();
    const deadline = BigInt(simNowMs() + YESNO_TTL_MS);
    expect(a.timer.armed.get('yesno')!.atMs).toBe(deadline);
    await advance(1000);
    const record = await a.store.load();
    await c.inviter.stop();
    c.inviter = await a.startInviter({ name: 'Alex' });
    await c.inviter.restart();
    await quiesce();
    expect(c.inviter.phase()).toBe('allowed');
    expect(a.timer.armed.get('yesno')!.atMs).toBe(deadline);
    expect(await a.store.load()).toEqual(record);
    expect(a.transport.calls).toEqual(['createSpace', 'putInvite', 'putDecision']);
    expect((await aRelay.joins())[0]).toMatchObject({ status: 'approved', hasWelcome: true });

    await advance(1000);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await expectConfirmingBeforeYes(c);
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect(await aRelay.joinStatuses()).toEqual(['final']);
  });

  it('a lost network under the inviter reconnects on the core backoff and loses nothing', async () => {
    const c = await newCouple('core-drop');
    const { a, b } = c;
    await showQr(c);
    const aRelay = await a.relay();
    await eventually(async () => (await aRelay.sockets()) === 1, 'A online');
    // A is offline while B joins: the relay holds the join until A is back.
    a.transport.dropStream({ hold: true });
    await eventually(async () => (await aRelay.sockets()) === 0, 'A offline');
    c.scanAt = simNowMs();
    await c.joiner.scan(a.inviterLog.qrs[0]!.slice());
    await eventually(async () => (await aRelay.joins()).length === 1, "B's join");
    await quiesce();
    expect(a.inviterLog.allow).toEqual([]);
    a.transport.resumeStream();
    // The stream reconnects after the core backoff (1 s), and the relay re-sends the join.
    await healBy(() => a.inviterLog.allow.length === 1, 'the Allow prompt', 1000, 20);
    await c.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
    await expectConfirmingBeforeYes(c);
    await finishPairing(c);
    expect(b.joinerLog.paired).toEqual(['Alex']);
    expect((await aRelay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  });
});

// ---- the inviter killed at every call it makes ----

/** Where the sweep stops the app: the n-th call on a port, before it runs or after it returned. */
type KillPoint = { n: number; when: 'before' | 'after' } | null;

/**
 * The same disk as a new object: what a restarted app sees. The store object itself is process
 * memory (the solo lane the pre-pairing outbox runs in is kept per object), so a killed process
 * that died holding it must not be handed to the next one.
 */
function rebootedDisk(old: FakeStore): FakeStore {
  const disk = old as unknown as {
    record: unknown;
    syncSets: Map<string, unknown>;
    solos: Map<string, unknown>;
  };
  const next = new FakeStore();
  const into = next as unknown as typeof disk;
  into.record = disk.record;
  into.syncSets = new Map(disk.syncSets);
  into.solos = new Map(disk.solos);
  return next;
}

/**
 * The two points where the welcome was sealed and its hash stored, but the decision may never have
 * left: after the commit that stores the allowed record (call 1) and before the decision call
 * (call 2). The welcome is not stored, so the restarted A cannot send it again and B cannot answer.
 */
const isStrandedPoint = (k: { n: number; when: 'before' | 'after' }): boolean =>
  (k.n === 1 && k.when === 'after') || (k.n === 2 && k.when === 'before');

/**
 * The restart rule for a stranded `allowed`: A keeps waiting inside the remaining YESNO_TTL, then
 * ends the pairing cleanly. The old space is discarded at the relay, no couple exists, B starts
 * over, and A shows a new QR in a new space with the only secret it holds being that new `s`.
 */
async function expectStrandedPairingEnded(
  c: Couple,
  oldCouple: Uint8Array,
  oldRelay: Awaited<ReturnType<Phone['relay']>>,
): Promise<void> {
  const { a, b } = c;
  expect(a.inviterLog.notices).toEqual(['pairing_did_not_finish']);
  expect(c.inviter.phase()).toBe('invite');
  expect(a.timer.armed.has('yesno')).toBe(false);
  expect(a.timer.armed.has('qr')).toBe(true);
  expect(await oldRelay.ended()).toBe(true);
  const rec = await a.store.load();
  if (rec?.role !== 'inviter' || rec.phase !== 'invite') throw new Error('state');
  expect(hex(coupleIdOf(rec.coupleNonce))).not.toBe(hex(oldCouple));
  expect(Object.keys(rec).sort()).toEqual(
    ['coupleNonce', 'phase', 'qrExpiresAtMs', 'role', 'secretS'].sort(),
  );
  expect(a.outbox.calls).toBe(0);
  expect(a.inviterLog.paired).toEqual([]);
  expect(a.inviterLog.qrs).toHaveLength(1);
  // B never got the welcome: it gave up and started over, holding no pairing state.
  await eventually(() => b.joinerLog.startOver.length === 1, 'B starts over');
  expect(b.joinerLog.startOver).toEqual([['welcome_timeout', undefined]]);
  expect(b.joinerLog.paired).toEqual([]);
  expect(await b.store.load()).toBeNull();
}

/** B scans the new QR and the second pairing runs to the end. */
async function pairAgain(c: Couple): Promise<void> {
  const { a, b } = c;
  c.scanAt = simNowMs();
  await c.joiner.scan(a.inviterLog.qrs[0]!.slice());
  await eventually(() => a.inviterLog.allow.length === 1, 'the Allow prompt of the second try');
  await c.inviter.allow();
  await advance(JOIN_POLL_MS);
  await eventually(() => a.inviterLog.yesno.length === 1, 'the Yes or No question');
  await expectConfirmingBeforeYes(c);
  await finishPairing(c);
  expect(b.joinerLog.paired).toEqual(['Alex']);
}

/**
 * Pairs two phones from the Allow tap on, with A's app killed at the n-th call it makes on a
 * port (the transport, the store's commit, the outbox), either before the call runs or after it
 * returned and before its caller saw the answer. A starts again over the same keys and stored
 * record, and the pairing is driven to the end. Returns how many port calls A made in all.
 */
async function pairWithInviterKilledAt(tag: string, kill: KillPoint): Promise<number> {
  const c: Couple = await newCouple(tag);
  await toLocked(c);
  const killedPhone = c.a;
  const oldCouple = await killedPhone.coupleId();
  const oldRelay = await killedPhone.relay();
  const stranded = kill !== null && isStrandedPoint(kill);
  let events = 0;
  let killed = false;
  const hit = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
    const n = ++events;
    const mine = kill !== null && n === kill.n;
    if (mine && kill.when === 'before') {
      killed = true;
      killedPhone.kill();
      return never<T>();
    }
    const r = await run();
    if (mine) {
      killed = true;
      killedPhone.kill();
      return never<T>();
    }
    return r;
  };
  const t = killedPhone.transport;
  for (const name of ['putDecision', 'finalize', 'abort', 'deleteSpace'] as const) {
    const real = t[name].bind(t) as (r: never) => Promise<unknown>;
    (t as unknown as Record<string, unknown>)[name] = (r: never) => hit(name, () => real(r));
  }
  const realCommit = killedPhone.store.commit.bind(killedPhone.store);
  killedPhone.store.commit = (batch) =>
    hit(`commit:${batch.pairing ? (batch.pairing as { phase: string }).phase : 'x'}`, () =>
      realCommit(batch),
    );
  const realEnqueue = killedPhone.outbox.enqueuePrePairing.bind(killedPhone.outbox);
  killedPhone.outbox.enqueuePrePairing = (p) => hit('outbox', () => realEnqueue(p));

  let restarted = false;
  let allowAt = 0;
  let yesAt = 0;
  for (let i = 0; i < (stranded ? 300 : 150); i++) {
    await quiesce();
    if (stranded && c.a.inviterLog.notices.includes('pairing_did_not_finish')) break;
    if (killed && !restarted) {
      restarted = true;
      // The app starts again over the same disk and device keys. The same name, so the device
      // keys the driver derives are the ones the stored record holds.
      const a2 = newPhone(killedPhone.name, {
        keys: killedPhone.keys,
        store: rebootedDisk(killedPhone.store),
        boot: 1,
      });
      c.a = a2;
      c.inviter = await a2.startInviter({ name: 'Alex' });
      await c.inviter.restart();
      allowAt = 0;
      yesAt = 0;
      await quiesce();
    }
    const rec = await c.a.store.load();
    if (rec?.role === 'inviter' && rec.phase === 'final' && c.b.joinerLog.paired.length > 0) break;
    const phase = c.inviter.phase();
    if (phase === 'locked' && c.a.inviterLog.allow.length > allowAt) {
      allowAt = c.a.inviterLog.allow.length;
      void c.inviter.allow().catch(() => undefined);
    } else if (phase === 'allowed' && c.a.inviterLog.yesno.length > yesAt) {
      yesAt = c.a.inviterLog.yesno.length;
      void c.inviter.yes().catch(() => undefined);
    }
    await quiesce();
    await advance(500);
  }

  if (stranded) {
    await expectStrandedPairingEnded(c, oldCouple, oldRelay);
    await pairAgain(c);
  }
  // The pairing finished, once, the same on both phones and on the relay.
  const pa = await c.a.paired();
  const pb = await c.b.paired();
  expect(hex(pa.coupleKey)).toBe(hex(pb.coupleKey));
  expect(hex(pa.coupleId)).toBe(hex(pb.coupleId));
  expect(await c.a.store.load()).toMatchObject({ phase: 'final', prePairingEnqueued: true });
  expect(c.b.joinerLog.paired).toEqual(['Alex']);
  expect(c.b.joinerLog.confirming).toEqual(['Alex']);
  // B gave up once on the stranded welcome (its own WELCOME_WAIT), and not otherwise.
  expect(c.b.joinerLog.startOver).toEqual(stranded ? [['welcome_timeout', undefined]] : []);
  const relay = await c.a.relay();
  expect((await relay.devices()).map((d) => d.slot)).toEqual([0, 1]);
  expect(hex((await relay.devices())[1]!.deviceId)).toBe(hex(await c.b.deviceId()));
  expect(await relay.joinStatuses()).toEqual(['final']);
  // The pre-pairing outbox holds the one device_add, however often the driver asked.
  const disk = await c.a.store.loadSync(pa.coupleId);
  expect(disk?.outbox).toHaveLength(1);
  return events;
}

/** How many port calls A makes between the Allow tap and the end (the baseline test checks it). */
const INVITER_EVENTS = 8;

describe('the inviter killed at every port call', () => {
  it('baseline: no kill, and the number of port calls is the one the sweep covers', async () => {
    expect(await pairWithInviterKilledAt('sweep-base', null)).toBe(INVITER_EVENTS);
  });

  // Two points leave the welcome stranded (see `isStrandedPoint`): the restarted A waits out the
  // YESNO_TTL, ends the pairing cleanly, and a second pairing then finishes.
  const points: Array<{ n: number; when: 'before' | 'after' }> = [];
  for (let n = 1; n <= INVITER_EVENTS; n++) {
    for (const when of ['before', 'after'] as const) {
      points.push({ n, when });
    }
  }
  it.each(points)(
    'killed $when port call $n: A restarts and the pairing ends or finishes',
    async (p) => {
      await pairWithInviterKilledAt(`sweep-${p.n}${p.when[0]}`, p);
    },
  );
});

// ---- sync ----

describe('two clients on the core sync transport', () => {
  it('offline edits then reconnect converge on identical canonical state', async () => {
    const c = await pairedCouple('core-offline', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    expect(c.a.transport).toBeInstanceOf(CoreSimSyncTransport);
    const ramen = `${await c.a.deviceHex()}:1`;
    const before = await relayFacts(c);
    expect([before.head, before.count]).toEqual([2, 2]);

    c.a.transport.setOffline(true);
    c.b.transport.setOffline(true);
    await quiesce();
    expect(c.a.client.status()).toBe('offline');
    expect(c.b.client.status()).toBe('offline');
    expect(saved(await c.a.write(idea('Pizza')))).toBe(3n);
    expect(saved(await c.a.write(rename(ramen, 'Ramen (A)')))).toBe(4n);
    expect(saved(await c.b.write(idea('Sushi')))).toBe(1n);
    expect(saved(await c.b.write(rename(ramen, 'Ramen (B)')))).toBe(2n);
    await quiesce();
    expect(c.a.canonical()).not.toBe(c.b.canonical());
    const during = await relayFacts(c);
    expect([during.head, during.count]).toEqual([2, 2]);

    c.a.transport.setOffline(false);
    c.b.transport.setOffline(false);
    await c.a.client.retry();
    await c.b.client.retry();
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(3);
    expect(c.a.ideaIds()).toEqual(c.b.ideaIds());
    expect(['Ramen (A)', 'Ramen (B)']).toContain(c.a.field(ramen, 'name'));
    expect(c.b.field(ramen, 'name')).toBe(c.a.field(ramen, 'name'));
    expect(c.a.log.notices).toEqual([]);
    expect(c.b.log.notices).toEqual([]);
    const after = await relayFacts(c);
    expect([after.head, after.count]).toEqual([6, 6]);
    expect(after.last).toEqual({ [after.aHex]: 4, [after.bHex]: 2 });
    await expectDisk(c.a, 6);
    await expectDisk(c.b, 6);
  });

  it('simultaneous edits converge', async () => {
    const c = await pairedCouple('core-simul', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const ramen = `${await c.a.deviceHex()}:1`;
    const rounds = 4;
    for (let i = 1; i <= rounds; i++) {
      const writes = await Promise.all([
        c.a.write(rename(ramen, `from A ${i}`)),
        c.b.write(rename(ramen, `from B ${i}`)),
        c.a.write(idea(`A idea ${i}`)),
        c.b.write(idea(`B idea ${i}`)),
        c.a.write(react(ramen, 'love')),
        c.b.write(react(ramen, 'fine')),
      ]);
      for (const w of writes) saved(w);
    }
    await quiesce();
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(1 + 2 * rounds);
    expect(c.a.field(ramen, 'name')).toBe(c.b.field(ramen, 'name'));
    expect(c.a.log.notices).toEqual([]);
    expect(c.b.log.notices).toEqual([]);
    const f = await relayFacts(c);
    const each = 3 * rounds;
    expect([f.head, f.count]).toEqual([2 + 2 * each, 2 + 2 * each]);
    expect(f.last).toEqual({ [f.aHex]: 2 + each, [f.bHex]: each });
    await expectDisk(c.a, 2 + 2 * each);
    await expectDisk(c.b, 2 + 2 * each);
  });

  it('a dropped connection reconnects on the client backoff and resumes from its cursor', async () => {
    const c = await pairedCouple('core-drop-sync', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const opened = c.b.transport.opened;
    c.b.transport.dropConnection();
    await quiesce();
    saved(await c.a.write(idea('While B was away')));
    await healBy(
      () => c.b.transport.opened > opened && c.a.canonical() === c.b.canonical(),
      'B back',
    );
    await converged(c.a, c.b);
    expect(c.b.transport.opens.at(-1)?.since).toBeGreaterThanOrEqual(2n);
    expect(c.b.ideaIds()).toHaveLength(2);
    expect((await relayFacts(c)).count).toBe(3);
  });

  it('kill and restart mid-catch-up loses and duplicates nothing', async () => {
    const c = await pairedCouple('core-catchup', ['Ramen']);
    await c.a.start();
    await quiesce();
    for (let i = 1; i <= 5; i++) saved(await c.a.write(idea(`Idea ${i}`)));
    await quiesce();
    const before = await relayFacts(c);
    expect([before.head, before.count]).toEqual([7, 7]);

    // B catches up in frames of two ops. Its second commit never reaches the disk: B dies there.
    let commits = 0;
    let hold!: CommitHold;
    await c.b.start((p) => {
      (p.transport as CoreSimSyncTransport).splitOps = 2;
      hold = p.store.hold((batch) => (batch.sync?.appliedOps?.length ?? 0) > 0 && ++commits === 2);
    });
    await hold.reached;
    expect((await c.b.disk())?.ops.map((o) => o.counter)).toEqual([1n, 2n]);
    expect((await c.b.disk())?.since).toBe(2n);
    c.b.kill();
    await quiesce();
    expect((await relayFacts(c)).count).toBe(7);

    await c.b.reboot();
    await converged(c.a, c.b);
    expect(c.b.transport.opens[0]?.since).toBe(2n);
    expect(c.b.ideaIds()).toHaveLength(6);
    await expectDisk(c.b, 7);

    // The commit LANDED and its answer was lost.
    const landed = c.b.store.hold((batch) => (batch.sync?.appliedOps?.length ?? 0) > 0, 'after');
    saved(await c.a.write(idea('Late 1')));
    await landed.reached;
    expect((await c.b.disk())?.ops).toHaveLength(8);
    c.b.kill();
    saved(await c.a.write(idea('Late 2')));
    saved(await c.a.write(idea('Late 3')));
    await quiesce();
    await c.b.reboot();
    await converged(c.a, c.b);
    expect(c.b.transport.opens[0]?.since).toBe(8n);
    expect(c.b.ideaIds()).toHaveLength(9);
    await expectDisk(c.b, 10);
    await expectDisk(c.a, 10);
    const end = await relayFacts(c);
    expect([end.head, end.count]).toEqual([10, 10]);
    expect(end.last).toEqual({ [end.aHex]: 10, [end.bHex]: 0 });
    expect(c.b.log.notices).toEqual([]);
  });

  it('kill between an ack and its commit loses and duplicates nothing', async () => {
    const c = await pairedCouple('core-ackcommit', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    expect((await relayFacts(c)).count).toBe(2);

    const echo = c.a.store.hold((b) => (b.sync?.outbox?.remove?.length ?? 0) > 0);
    expect(saved(await c.a.write(idea('Pizza')))).toBe(3n);
    await echo.reached;
    const sentWires = c.a.transport.puts.filter((p) => p.id === '3').map((p) => p.wire);
    expect(sentWires).toHaveLength(1);
    const mid = await relayFacts(c);
    expect([mid.head, mid.count]).toEqual([3, 3]);
    expect((await c.a.disk())?.outbox.map((e) => e.counter)).toEqual([3n]);
    c.a.kill();
    await quiesce();
    expect(c.b.ideaIds()).toHaveLength(2);

    await c.a.reboot();
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(2);
    for (const p of c.a.transport.puts) expect(p.wire).toEqual(sentWires[0]);
    const end = await relayFacts(c);
    expect([end.head, end.count]).toEqual([3, 3]);
    expect((await end.relay.envs())[2]).toEqual(sentWires[0]);
    await expectDisk(c.a, 3);
    await expectDisk(c.b, 3);
    expect(saved(await c.a.write(idea('Sushi')))).toBe(4n);
    await converged(c.a, c.b);
    expect((await relayFacts(c)).count).toBe(4);
  });
});

// ---- tombstones ----

type Variant = 'real' | 'forged' | 'other_couple' | 'stale' | 'none';
type Place = 'space_deleted' | 'open' | 'closed_gone';

/** What the sync client was shown, as the app's recorder sees it above `withTombstoneCheck`. */
type Shown = { opens: string[]; frames: string[] };

/** Wraps a transport so a test can see every open result and frame the client is given. */
function recorded(inner: SyncTransport, shown: Shown): SyncTransport {
  return {
    async open(p) {
      const r = await inner.open(p);
      if (!r.ok) {
        shown.opens.push(r.reason.kind);
        return r;
      }
      shown.opens.push('ok');
      const conn = r.connection;
      const wrapped: SyncConnection = {
        challenge: conn.challenge,
        hello: (h) => conn.hello(h),
        put: (id, wire) => conn.put(id, wire),
        hint: () => conn.hint(),
        close: () => conn.close(),
        frames: {
          [Symbol.asyncIterator]: () => {
            const it = conn.frames[Symbol.asyncIterator]();
            return {
              async next(): Promise<IteratorResult<SyncFrame>> {
                const n = await it.next();
                if (!n.done) {
                  shown.frames.push(
                    n.value.t === 'closed' ? `closed:${n.value.reason.kind}` : n.value.t,
                  );
                }
                return n;
              },
              return: () =>
                it.return?.() ?? Promise.resolve({ done: true as const, value: undefined }),
            };
          },
        },
      };
      return { ok: true, connection: wrapped };
    },
  };
}

const goneShown = (s: Shown): boolean =>
  s.opens.includes('gone') ||
  s.frames.includes('closed:gone') ||
  s.frames.includes('space_deleted');

function reply(status: number, json: unknown): RawReply {
  return { status, body: new TextEncoder().encode(JSON.stringify(json)) };
}

/** A copy of a base64url string with its first byte changed. */
function flipFirstByte(s: string): string {
  const bin = Uint8Array.from(Buffer.from(s, 'base64url'));
  bin[0] = bin[0]! ^ 0xff;
  return Buffer.from(bin).toString('base64url');
}

/** An earlier space of this phone's device, created and left on the real relay. */
async function leftSpaceOf(p: Phone, tag: string): Promise<Uint8Array> {
  const nonce = new Uint8Array(32).fill(7);
  nonce.set(new TextEncoder().encode(tag).slice(0, 16), 8);
  const coupleId = coupleIdOf(nonce);
  const made = await p.transport.createSpace({ coupleId, coupleNonce: nonce, dr: p.inviterDr() });
  if (!made.ok) throw new Error(`could not create the earlier space: ${made.error}`);
  const left = await p.transport.deleteSpace({ coupleId, deletedAtMs: BigInt(simNowMs()) });
  if (!left.ok) throw new Error(`could not leave the earlier space: ${left.error}`);
  return coupleId;
}

const tombstoneUrl = (coupleId: Uint8Array) =>
  `https://${HOST}/v1/spaces/${b64u(coupleId)}/tombstone`;

describe('tombstones against the real Durable Object', () => {
  const expected: Record<'forged' | 'other_couple' | 'stale', TombstoneReason> = {
    forged: 'bad_signature',
    other_couple: 'wrong_couple',
    stale: 'wrong_couple',
  };

  const variants: Variant[] = ['real', 'forged', 'other_couple', 'stale', 'none'];
  const places: Place[] = ['space_deleted', 'open', 'closed_gone'];
  const cases = places.flatMap((place) => variants.map((variant) => ({ place, variant })));

  it.each(cases)('a $variant tombstone, reaching B through $place', async ({ place, variant }) => {
    const tag = `ts-${place}-${variant}`.replace(/_/g, '');
    const c: SyncCouple = await pairedCouple(tag, []);
    const coupleId = await c.couple.a.coupleId();
    const aId = await c.couple.a.deviceId();

    // The tombstone of a space that is not B's: another couple's, or an earlier space of A's own
    // device. Both are real tombstones on the real relay, signed by a real leave.
    let served: RawReply | null = null;
    if (variant === 'other_couple') {
      const other = await newCouple(`${tag}-other`);
      await toYesNo(other);
      await finishPairing(other);
      const otherId = await other.a.coupleId();
      const left = await other.a.transport.deleteSpace({
        coupleId: otherId,
        deletedAtMs: BigInt(simNowMs()),
      });
      expect(left.ok).toBe(true);
      served = await rawFetch(tombstoneUrl(otherId));
      expect(served.status).toBe(200);
    } else if (variant === 'stale') {
      const oldId = await leftSpaceOf(c.couple.a, tag);
      served = await rawFetch(tombstoneUrl(oldId));
      expect(served.status).toBe(200);
    }

    const ended: Array<{ deletedAtMs: bigint; byDevice: Uint8Array }> = [];
    const unverified: TombstoneReason[] = [];
    const shown: Shown = { opens: [], frames: [] };
    let fetches = 0;
    c.b.wrapTransport = (inner: RelaySyncTransport) => {
      const core = inner as CoreSimSyncTransport;
      if (variant !== 'real') {
        core.net.httpHook = async (call, real) => {
          if (call.method !== 'GET' || !call.path.endsWith('/tombstone')) return real();
          fetches++;
          if (variant === 'none') return reply(404, { error: 'not_found' });
          if (variant === 'forged') {
            const r = await real();
            const j = JSON.parse(new TextDecoder().decode(r.body)) as { leave_sig: string };
            return reply(r.status, { ...j, leave_sig: flipFirstByte(j.leave_sig) });
          }
          return served!;
        };
      }
      if (place === 'closed_gone') {
        // The relay itself never ends a live socket with `gone` (it sends `space_deleted` and
        // closes with "space ended"), so the network makes it one here. The tombstone and the
        // fetch stay real, so the check under test is the one that matters.
        core.net.socketHook = (ev: SocketEvent): SocketEvent[] => {
          if (ev.k === 'message') {
            return (JSON.parse(ev.text) as { t?: string }).t === 'space_deleted' ? [] : [ev];
          }
          return ev.reason === 'space ended' ? [{ k: 'close', code: 1008, reason: 'gone' }] : [ev];
        };
      }
      const checked = withTombstoneCheck(core, {
        loadRoster: async (id): Promise<RosterEntry[] | null> => {
          const disk = await c.couple.b.store.loadSync(id);
          return disk?.receiver ? [...decodeReceiverState(disk.receiver).roster] : null;
        },
        fetchTombstone: (id) => core.fetchTombstone(id),
        clock: { now: () => BigInt(simNowMs()) },
        onEnded: (t) => ended.push(t),
        onUnverified: (r) => unverified.push(r),
      });
      return recorded(checked, shown);
    };

    await c.b.start();
    await eventually(() => c.b.client.status() === 'live', 'B live');
    expect(shown.opens).toEqual(['ok']);

    // A leaves (a real signed DELETE through the core transport). For `open`, B has no network
    // when it happens and finds the space gone when it connects again.
    if (place === 'open') {
      c.b.transport.setOffline(true);
      await quiesce();
    }
    const left = await c.couple.a.transport.deleteSpace({
      coupleId,
      deletedAtMs: BigInt(simNowMs()),
    });
    expect(left.ok).toBe(true);
    if (place === 'open') {
      c.b.transport.setOffline(false);
      await c.b.client.retry();
    }
    await healBy(
      () => (variant === 'real' ? ended.length === 1 : unverified.length > 0 || fetches > 1),
      `the tombstone check (${shown.opens.join(',')} / ${shown.frames.join(',')})`,
      1500,
      20,
    );
    await quiesce();

    if (variant === 'real') {
      // Only the verified tombstone ends the copy: onEnded once, by A's device, and the client
      // was told gone.
      await healBy(
        () => c.b.log.notices.some((n) => n.code === 'space_deleted'),
        'the space_deleted notice',
        1500,
        20,
      );
      expect(ended).toHaveLength(1);
      expect(hex(ended[0]!.byDevice)).toBe(hex(aId));
      expect(unverified).toEqual([]);
      expect(goneShown(shown)).toBe(true);
      // And it arrived the way this case says: the frame, the close reason, or the refused open.
      expect(
        place === 'space_deleted'
          ? shown.frames.includes('space_deleted')
          : place === 'closed_gone'
            ? shown.frames.includes('closed:gone')
            : shown.opens.includes('gone'),
      ).toBe(true);
      const w = await c.b.write(idea('too late'));
      expect(w).toMatchObject({ ok: false, reason: 'space_deleted' });
    } else {
      // Nothing unverified ends the copy: no onEnded, gone never reached the client, the wrapper
      // told it not_found instead, and the model still takes writes.
      await advance(10000);
      await quiesce();
      expect(ended).toEqual([]);
      expect(goneShown(shown)).toBe(false);
      expect(shown.opens.concat(shown.frames)).toContain(
        place === 'open' ? 'not_found' : 'closed:not_found',
      );
      if (variant === 'none') expect(unverified).toEqual([]);
      else {
        expect(unverified.length).toBeGreaterThan(0);
        for (const r of unverified) expect(r).toBe(expected[variant]);
      }
      expect(c.b.log.notices.map((n) => n.code)).not.toContain('space_deleted');
      const w = await c.b.write(idea('still mine'));
      expect(w.ok).toBe(true);
    }
  });
});
