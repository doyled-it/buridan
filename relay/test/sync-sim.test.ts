// The two-client sync simulation (sync-client design, "Simulation"): two real `SyncClient`
// instances talk through the real relay (the Space Durable Object in the Workers pool), after
// being paired by the real pairing drivers and the real pre-pairing Outbox. The phones' ports are
// built in sim/sync-phone.ts; time is the relay's test clock, moved only by `advance`; a "kill"
// drops a phone's whole process and keeps only its disk (the store) and device keys.
//
// Every scenario asserts what the phones hold (the canonical text of both models, the disk) AND
// what the relay holds (head seq, op count, device list, the op log), so a bug both phones share
// cannot hide behind symmetry, and a duplicate or a lost op shows on the relay side too.

import { BACKOFF_BASE_MS, GAP_TIMEOUT_MS, STALL_WINDOW_MS, YESNO_TTL_MS } from '@buridan/core';
import type { DraftWriter, WriteResult } from '@buridan/core';
import { describe, expect, it, vi } from 'vitest';
import { toHex } from './fixtures';
import type { CommitHold } from './sim/crash-store';
import type { RelayProbe } from './sim/phone';
import { JOIN_POLL_MS, finishPairing, newCouple, toYesNo } from './sim/scenario';
import { converged, makeSyncPhone, pairedCouple, startBoth, useSyncSim } from './sim/sync-phone';
import type { SyncCouple, SyncPhone } from './sim/sync-phone';
import { advance, eventually, quiesce, simNowMs } from './sim/world';

useSyncSim();
// Scenarios step a clock through minutes of timers, each step waiting for the phones to go quiet.
vi.setConfig({ testTimeout: 30000 });

const idea = (name: string) => (w: DraftWriter, now: number) => w.ideaCreate(now, 'eat', { name });
const rename = (id: string, name: string) => (w: DraftWriter, now: number) =>
  w.ideaEdit(now, id, { name });
const react = (id: string, value: 'love' | 'fine') => (w: DraftWriter, now: number) =>
  w.reactionSet(now, id, value);

/** A write that must have been saved: its counter. */
function saved(r: WriteResult): bigint {
  if (!r.ok) throw new Error(`write refused: ${r.reason}`);
  return r.counter;
}

/** What the relay holds, checked for the shape every honest run must have. */
async function relayFacts(c: SyncCouple) {
  const relay = await c.a.relay();
  const aHex = await c.a.deviceHex();
  const bHex = await c.b.deviceHex();
  // Two registered devices, A in slot 0 and B in slot 1, and nobody else.
  expect((await relay.devices()).map((d) => [d.slot, toHex(d.deviceId)])).toEqual([
    [0, aHex],
    [1, bHex],
  ]);
  const log = await relay.opLog();
  const head = await relay.headSeq();
  const count = await relay.opCount();
  // The log is gapless (seq 1..n) and each author's counters are 1, 2, 3 ... in seq order: no op
  // was lost, none was stored twice.
  expect(head).toBe(count);
  expect(log.map((o) => o.seq)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  const next: Record<string, number> = {};
  for (const o of log) {
    next[o.device] = (next[o.device] ?? 0) + 1;
    expect(o.counter).toBe(next[o.device]);
  }
  expect(await relay.lastCounters()).toEqual({ [aHex]: next[aHex] ?? 0, [bHex]: next[bHex] ?? 0 });
  return {
    relay,
    head,
    count,
    log,
    aHex,
    bHex,
    last: { [aHex]: next[aHex] ?? 0, [bHex]: next[bHex] ?? 0 },
  };
}

/**
 * The disk of a phone after a settled run: nothing waits in the outbox, the log is one entry per
 * (author, counter) in apply order, and the cursor is at the relay's head.
 */
async function expectDisk(p: SyncPhone, count: number) {
  const disk = await p.disk();
  expect(disk?.outbox).toEqual([]);
  expect(disk?.ops.map((o) => o.order)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  const keys = disk?.ops.map((o) => `${o.device}:${o.counter}`) ?? [];
  expect(new Set(keys).size).toBe(keys.length);
  expect(disk?.since).toBe(BigInt(count));
  return disk;
}

describe('two clients against the real relay', () => {
  it('offline edits then reconnect converge on identical canonical state', async () => {
    const c = await pairedCouple('offline', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const aHex = await c.a.deviceHex();
    const ramen = `${aHex}:1`;
    expect(c.b.ideaIds()).toEqual([ramen]);
    // The relay holds A's pre-pairing idea and the device_add for B, nothing else.
    const before = await relayFacts(c);
    expect([before.head, before.count]).toEqual([2, 2]);

    // Both phones lose the network. Writes still succeed: they are saved to each outbox.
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

    // Each phone shows its own edits; the models differ; the relay saw none of it.
    expect(c.a.ideaIds()).toHaveLength(2);
    expect(c.b.ideaIds()).toHaveLength(2);
    expect(c.a.canonical()).not.toBe(c.b.canonical());
    expect((await c.a.disk())?.outbox.map((e) => e.counter)).toEqual([3n, 4n]);
    expect((await c.b.disk())?.outbox.map((e) => e.counter)).toEqual([1n, 2n]);
    const during = await relayFacts(c);
    expect([during.head, during.count]).toEqual([2, 2]);

    // The network returns.
    c.a.transport.setOffline(false);
    c.b.transport.setOffline(false);
    await c.a.client.retry();
    await c.b.client.retry();
    const text = await converged(c.a, c.b);
    expect(text).toBe(c.b.canonical());

    // Both ideas and the conflicting rename are on both phones, with ONE winner.
    expect(c.a.ideaIds()).toHaveLength(3);
    expect(c.a.ideaIds()).toEqual(c.b.ideaIds());
    expect(['Ramen (A)', 'Ramen (B)']).toContain(c.a.field(ramen, 'name'));
    expect(c.b.field(ramen, 'name')).toBe(c.a.field(ramen, 'name'));
    expect(c.a.log.notices).toEqual([]);
    expect(c.b.log.notices).toEqual([]);

    // The relay holds exactly the four new ops, each once: A counters 3 and 4, B counters 1 and 2.
    const after = await relayFacts(c);
    expect([after.head, after.count]).toEqual([6, 6]);
    expect(after.last).toEqual({ [after.aHex]: 4, [after.bHex]: 2 });
    await expectDisk(c.a, 6);
    await expectDisk(c.b, 6);
  });

  it('simultaneous edits converge', async () => {
    const c = await pairedCouple('simul', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const ramen = `${await c.a.deviceHex()}:1`;

    // Both phones write in the same tick, several rounds, including edits of the same field and a
    // reaction each on the same idea, while the relay is delivering the other phone's ops.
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
    const text = await converged(c.a, c.b);
    expect(text).toBe(c.b.canonical());
    expect(c.a.ideaIds()).toHaveLength(1 + 2 * rounds);
    // One winner for the contested field, and it is one somebody wrote.
    expect(c.a.field(ramen, 'name')).toBe(c.b.field(ramen, 'name'));
    expect(c.a.field(ramen, 'name')).toMatch(/^from [AB] \d$/);
    expect(c.a.log.notices).toEqual([]);
    expect(c.b.log.notices).toEqual([]);

    // The relay: the two earlier ops, then 3 writes per round from each phone, each exactly once.
    const f = await relayFacts(c);
    const each = 3 * rounds;
    expect([f.head, f.count]).toEqual([2 + 2 * each, 2 + 2 * each]);
    expect(f.last).toEqual({ [f.aHex]: 2 + each, [f.bHex]: each });
    await expectDisk(c.a, 2 + 2 * each);
    await expectDisk(c.b, 2 + 2 * each);
  });

  it('kill and restart mid-catch-up loses and duplicates nothing', async () => {
    const c = await pairedCouple('catchup', ['Ramen']);
    // A comes up alone and writes five more ideas: the relay holds seven ops before B starts.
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
      p.transport.splitOps = 2;
      hold = p.store.hold((batch) => (batch.sync?.appliedOps?.length ?? 0) > 0 && ++commits === 2);
    });
    await hold.reached;
    // The first frame (seqs 1 and 2) is on the disk; the second is not.
    expect((await c.b.disk())?.ops.map((o) => o.counter)).toEqual([1n, 2n]);
    expect((await c.b.disk())?.since).toBe(2n);
    c.b.kill();
    await quiesce();
    // The relay did not move: a dead phone changes nothing there.
    expect((await relayFacts(c)).count).toBe(7);

    // B starts again and asks from its saved cursor, not from the beginning.
    await c.b.reboot();
    await converged(c.a, c.b);
    expect(c.b.transport.opens[0]?.since).toBe(2n);
    expect(c.b.ideaIds()).toHaveLength(6);
    await expectDisk(c.b, 7);
    const mid = await relayFacts(c);
    expect([mid.head, mid.count]).toEqual([7, 7]);

    // Second kind of death: the commit LANDED and its answer was lost. A writes live; B's commit
    // of the first live frame is on the disk when B dies.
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
    // It resumed after the op that did land (seq 8), so that op was not delivered twice.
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
    const c = await pairedCouple('ackcommit', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const base = await relayFacts(c);
    expect(base.count).toBe(2);

    // A's commit of its own echo (which removes the op from its outbox) is held: the relay has
    // acked and stored the op, and A dies before it knows.
    const echo = c.a.store.hold((b) => (b.sync?.outbox?.remove?.length ?? 0) > 0);
    expect(saved(await c.a.write(idea('Pizza')))).toBe(3n);
    await echo.reached;
    // The put of counter 3 went out exactly once (counters 1 and 2 went out at the start).
    const sentWires = c.a.transport.puts.filter((p) => p.id === '3').map((p) => p.wire);
    expect(sentWires).toHaveLength(1);
    // The relay holds the op; A's disk still has it in the outbox and not in its log.
    const mid = await relayFacts(c);
    expect([mid.head, mid.count]).toEqual([3, 3]);
    expect((await c.a.disk())?.outbox.map((e) => e.counter)).toEqual([3n]);
    expect((await c.a.disk())?.ops).toHaveLength(2);
    c.a.kill();
    await quiesce();
    // B got the op live from the relay.
    expect(c.b.ideaIds()).toHaveLength(2);

    // A starts again. Its model shows the idea at once (from the outbox wire); after the catch-up
    // the echo removes the outbox entry; nothing is stored a second time.
    await c.a.reboot();
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(2);
    // Any put the new boot sent was the same wire the old boot sent (never a re-seal).
    for (const p of c.a.transport.puts) expect(p.wire).toEqual(sentWires[0]);
    const end = await relayFacts(c);
    expect([end.head, end.count]).toEqual([3, 3]);
    expect(end.last).toEqual({ [end.aHex]: 3, [end.bHex]: 0 });
    expect((await end.relay.envs())[2]).toEqual(sentWires[0]);
    await expectDisk(c.a, 3);
    await expectDisk(c.b, 3);

    // A's counter continues without a gap or a reuse.
    expect(saved(await c.a.write(idea('Sushi')))).toBe(4n);
    await converged(c.a, c.b);
    const last = await relayFacts(c);
    expect([last.head, last.count]).toEqual([4, 4]);
    expect(c.a.ideaIds()).toHaveLength(3);
  });

  it('a relay that drops one frame and serves it later does not wedge the stream', async () => {
    const c = await pairedCouple('hole', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const base = await relayFacts(c);
    expect(base.head).toBe(2);

    // Phase 1: the frame with the second new op is held back, so B sees ops 1 and 3 first.
    const held = BigInt(base.head + 2);
    c.b.transport.intercept = (frame) =>
      frame.t === 'ops' && frame.items.some((i) => i.seq === held) ? 'hold' : 'pass';
    for (const n of [1, 2, 3]) saved(await c.a.write(idea(`Hold ${n}`)));
    await quiesce();
    expect(c.b.transport.heldCount()).toBe(1);
    // B applied op 1 and parked op 3 behind the hole: it shows Hold 1 only.
    expect(c.b.ideaIds()).toHaveLength(2);
    expect((await relayFacts(c)).count).toBe(5);
    // The hole is served late. It now arrives after a later seq, which an honest relay never does
    // (frames come in rising seq order), so B stops trusting this connection and drops it. The
    // late frame is not applied. B reconnects with the cursor the receiver may keep: past op 3,
    // which it holds parked, so the relay does not send the hole again.
    c.b.transport.intercept = null;
    expect(c.b.transport.releaseHeld()).toBe(1);
    await quiesce();
    expect(c.b.client.status()).toBe('offline');
    expect(c.b.ideaIds()).toHaveLength(2);
    await advance(BACKOFF_BASE_MS);
    await eventually(() => c.b.client.status() === 'live', 'B live again');
    expect(c.b.transport.opens[1]?.since).toBe(BigInt(base.head + 3));
    expect(c.b.ideaIds()).toHaveLength(2);
    expect(c.b.log.notices).toEqual([]);
    // The hole is not forgotten: after GAP_TIMEOUT_MS of connected time B shows the gap and asks
    // again from the last op it applied (seq 3), and the relay serves the whole of it.
    await advance(GAP_TIMEOUT_MS);
    const aHex = await c.a.deviceHex();
    expect(c.b.log.notices).toEqual([{ code: 'gap', device: aHex }]);
    // The session had an open gap, so it did not reset the failure streak: this wait is the second.
    await advance(2 * BACKOFF_BASE_MS);
    await converged(c.a, c.b);
    expect(c.b.ideaIds()).toHaveLength(4);
    expect(c.b.transport.opened).toBe(3);
    expect(c.b.transport.opens[2]?.since).toBe(BigInt(base.head + 1));
    expect(c.b.client.notices()).toEqual([]);

    // Phase 2: a frame is dropped and never served on this connection. B notices the gap after
    // GAP_TIMEOUT_MS of connected time, shows it, and asks again from the last op it applied.
    const dropAt = BigInt((await relayFacts(c)).head + 2);
    let dropped = false;
    c.b.transport.intercept = (frame) => {
      if (!dropped && frame.t === 'ops' && frame.items.some((i) => i.seq === dropAt)) {
        dropped = true;
        return 'drop';
      }
      return 'pass';
    };
    for (const n of [4, 5, 6]) saved(await c.a.write(idea(`Drop ${n}`)));
    await quiesce();
    expect(dropped).toBe(true);
    expect(c.b.ideaIds()).toHaveLength(5);
    expect(c.a.canonical()).not.toBe(c.b.canonical());
    await advance(GAP_TIMEOUT_MS);
    expect(c.b.log.notices).toHaveLength(2);
    expect(c.b.log.notices[1]).toEqual({ code: 'gap', device: aHex });
    await advance(BACKOFF_BASE_MS);
    await converged(c.a, c.b);
    expect(c.b.ideaIds()).toHaveLength(7);
    // The notice went away when the hole closed, after one more connection.
    expect(c.b.log.cleared).toContainEqual({ code: 'gap', device: aHex });
    expect(c.b.client.notices()).toEqual([]);
    expect(c.b.transport.opened).toBe(4);
    expect(c.b.transport.opens[3]?.since).toBe(dropAt - 1n);

    // Not wedged: both directions still carry ops.
    saved(await c.a.write(idea('After A')));
    saved(await c.b.write(idea('After B')));
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(9);
    const end = await relayFacts(c);
    expect([end.head, end.count]).toEqual([10, 10]);
    expect(end.last).toEqual({ [end.aHex]: 9, [end.bHex]: 1 });
    await expectDisk(c.a, 10);
    await expectDisk(c.b, 10);
  });

  it('pre-pairing ops reach the partner with their original ids, also after one aborted pairing', async () => {
    const couple = await newCouple('aborted');
    const { a, b } = couple;
    // A writes three ideas before any pairing, through the real solo writer.
    const names = ['One', 'Two', 'Three'];
    for (const [i, name] of names.entries()) {
      const r = await a.soloWrite(a.writer.ideaCreate(simNowMs() + i, 'eat', { name }));
      expect(r).toEqual({ ok: true, counter: BigInt(i + 1) });
    }
    const aId = await a.deviceId();
    const aHex = toHex(aId);
    const solo = await a.store.loadSolo(aId);
    const soloHlcs = solo?.ops.map((o) => o.hlc) ?? [];
    expect(soloHlcs).toHaveLength(3);

    // First pairing: B scans, A allows, B confirms, and nobody taps Yes. The window ends it.
    await toYesNo(couple);
    const firstRelay = await a.relay();
    expect((await firstRelay.joinStatuses())[0]).toBe('approved');
    await advance(YESNO_TTL_MS);
    await eventually(() => a.inviterLog.qrs.length === 2, 'the second QR');
    await advance(JOIN_POLL_MS);
    expect(b.joinerLog.startOver).toHaveLength(1);
    // Nothing was sealed and nothing reached any relay: the ops are still unsealed on A's disk.
    expect(a.outbox.calls).toBe(0);
    expect(await firstRelay.ended()).toBe(true);
    const unsealed = await a.store.loadSolo(aId);
    expect(unsealed?.sealedInto).toBeUndefined();
    expect(unsealed?.ops).toHaveLength(3);

    // Second pairing, in a new space, with B starting over from nothing.
    await couple.joiner.scan(a.inviterLog.qrs[1]!.slice());
    await eventually(() => a.inviterLog.allow.length === 2, 'the second Allow prompt');
    await couple.inviter.allow();
    await advance(JOIN_POLL_MS);
    await eventually(() => a.inviterLog.yesno.length === 2, 'the second Yes or No question');
    await finishPairing(couple);
    expect(a.outbox.calls).toBe(1);
    expect(a.outbox.queued).toHaveLength(4);

    const c: SyncCouple = { couple, a: makeSyncPhone(a), b: makeSyncPhone(b) };
    await startBoth(c);
    await converged(c.a, c.b);

    // B holds A's ideas under the ids they got when A wrote them: device id and the solo counter.
    const ids = [1, 2, 3].map((n) => `${aHex}:${n}`);
    expect(c.b.ideaIds()).toEqual(ids);
    expect(c.b.ideaIds()).toEqual(c.a.ideaIds());
    expect(ids.map((id) => c.b.field(id, 'name'))).toEqual(names);
    // And with the hybrid clock value A gave them at write time, not a later one.
    expect(ids.map((id) => c.b.model().ideas.get(id)?.born?.at.hlc)).toEqual(soloHlcs);

    // The relay of the NEW space: three ideas and the device_add, counters 1..4, exactly once,
    // and the sealed wires are the ones A's outbox queued (no re-seal).
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([4, 4]);
    expect(f.last).toEqual({ [f.aHex]: 4, [f.bHex]: 0 });
    expect(await f.relay.envs()).toEqual(a.outbox.queued);
    expect(await (await a.relay()).joinStatuses()).toEqual(['final']);
    await expectDisk(c.a, 4);
    await expectDisk(c.b, 4);
    expect(await b.joinerLog.paired).toEqual(['Alex']);
  });

  it('A killed between finalize and the end of the upload resumes', async () => {
    const c = await pairedCouple('upload', ['One', 'Two', 'Three']);
    const queued = c.couple.a.outbox.queued.map((w) => w.slice());
    expect(queued).toHaveLength(4);
    // Finalize is done, the pairing is final, and the relay holds no op yet.
    expect(await c.couple.a.store.load()).toMatchObject({
      phase: 'final',
      prePairingEnqueued: true,
    });
    const empty = await (await c.a.relay()).opCount();
    expect(empty).toBe(0);

    // A's upload starts. The commit of the second echo is held and A dies there, with the upload
    // unfinished (the relay has some of the four ops, not all).
    let hold!: CommitHold;
    await c.a.start((p) => {
      hold = p.store.hold((b) => b.sync?.outbox?.remove?.includes(2n) === true);
    });
    await hold.reached;
    const relay = await c.a.relay();
    const partial = await relay.opCount();
    expect(partial).toBeGreaterThanOrEqual(2);
    expect(partial).toBeLessThan(4);
    expect((await c.a.disk())?.outbox.map((e) => e.counter)).toContain(2n);
    c.a.kill();
    await quiesce();
    expect(await relay.opCount()).toBe(partial);

    // The app starts again: the pairing driver restarts in `final` without sealing a second time
    // (the Outbox ran once), and the sync client uploads what is left.
    await c.couple.inviter.stop();
    const again = await c.couple.a.startInviter({ name: 'Alex' });
    await again.restart();
    expect(again.phase()).toBe('final');
    expect(c.couple.a.outbox.calls).toBe(1);
    expect(c.couple.a.outbox.queued).toEqual(queued);

    await c.a.reboot();
    await eventually(async () => (await relay.opCount()) === 4, 'the whole upload');
    await quiesce();
    // Exactly four ops, each once, and the wires are the ones sealed at Yes.
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([4, 4]);
    expect(f.last).toEqual({ [f.aHex]: 4, [f.bHex]: 0 });
    expect(await relay.envs()).toEqual(queued);
    expect((await c.a.disk())?.outbox).toEqual([]);

    // B joins afterwards and reads all of it, with the original ids.
    await c.b.start();
    await converged(c.a, c.b);
    expect(c.b.ideaIds()).toEqual([1, 2, 3].map((n) => `${f.aHex}:${n}`));
    await expectDisk(c.a, 4);
    await expectDisk(c.b, 4);
    expect(c.a.log.notices).toEqual([]);
  });

  it('the stall selector fires at 24 hours', async () => {
    const c = await pairedCouple('stall', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const now = () => BigInt(simNowMs());

    // B goes away for good before it has written anything. A writes; with no op from B there is
    // no evidence of what B has seen, so A is never told B is behind (the documented D9 reading).
    c.b.kill();
    saved(await c.a.write(idea('Early')));
    await quiesce();
    await advance(STALL_WINDOW_MS + 60_000);
    expect(c.a.client.partnerStalled(now())).toBe(false);

    // B comes back, catches up and writes: its op says what it has seen of A's.
    await c.b.reboot();
    await converged(c.a, c.b);
    saved(await c.b.write(idea('From B')));
    await converged(c.a, c.b);
    expect(c.a.client.partnerStalled(now())).toBe(false);

    // A writes again and B reads it live, but B never writes after this: its newest op still
    // names the older A counter.
    const sentAt = simNowMs();
    expect(saved(await c.a.write(idea('Later')))).toBe(4n);
    await converged(c.a, c.b);
    c.b.kill();
    // Just under 24 hours after the send: not yet. At 24 hours: stalled.
    await advance(STALL_WINDOW_MS - 1);
    expect(simNowMs()).toBe(sentAt + STALL_WINDOW_MS - 1);
    expect(c.a.client.partnerStalled(now())).toBe(false);
    await advance(1);
    expect(simNowMs()).toBe(sentAt + STALL_WINDOW_MS);
    expect(c.a.client.partnerStalled(now())).toBe(true);

    // B returns and writes: its new op names A's newest counter and the stall clears.
    await c.b.reboot();
    saved(await c.b.write(idea('Back')));
    await converged(c.a, c.b);
    expect(c.a.client.partnerStalled(now())).toBe(false);

    // The relay saw every op once: A wrote the idea, the device_add and two more, B two.
    const f = await relayFacts(c);
    expect(f.last).toEqual({ [f.aHex]: 4, [f.bHex]: 2 });
    expect(f.count).toBe(6);
    await expectDisk(c.a, 6);
    await expectDisk(c.b, 6);
  });

  it("a lying relay's space_deleted frame does not end the space", async () => {
    const c = await pairedCouple('liar', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const base = await relayFacts(c);
    const text = c.b.canonical();
    const relay: RelayProbe = base.relay;
    expect(await relay.sockets()).toBe(2);

    // The "relay" tells B the space was deleted. The real relay still holds it, intact.
    c.b.transport.inject({ t: 'space_deleted', deletedAtMs: BigInt(simNowMs()) });
    await quiesce();
    // B did not stop: it dropped the connection, counted the hint like a failed handshake and
    // shows "cannot reach", never "space deleted". Its data is untouched.
    expect(c.b.client.status()).toBe('offline');
    expect(c.b.client.notices().map((n) => n.code)).toEqual(['cannot_reach']);
    expect(c.b.log.notices.map((n) => n.code)).toEqual(['cannot_reach']);
    expect(c.b.canonical()).toBe(text);
    expect((await c.b.disk())?.unreachable).toMatchObject({ attempts: 1, launches: 1 });
    expect(c.b.client.endOfSpaceSuspected(BigInt(simNowMs()))).toBe(false);
    // The relay never heard of any deletion.
    expect(await relay.ended()).toBe(false);
    await eventually(async () => (await relay.sockets()) === 1, 'the relay to see B go');

    // After the normal backoff B reconnects, and the first `ready` clears the record.
    await advance(1000);
    await eventually(() => c.b.client.status() === 'live', 'B live again');
    expect(c.b.transport.opened).toBe(2);
    expect((await c.b.disk())?.unreachable).toBeUndefined();
    expect(c.b.client.notices()).toEqual([]);
    expect(c.b.log.notices.map((n) => n.code)).not.toContain('space_deleted');
    await eventually(async () => (await relay.sockets()) === 2, 'the relay to see B again');

    // The lie, repeated across a day, never accumulates into an end-of-space verdict, because a
    // handshake that gets through resets the streak; and the space keeps working both ways.
    for (let i = 0; i < 3; i++) {
      c.b.transport.inject({ t: 'space_deleted', deletedAtMs: BigInt(simNowMs()) });
      await quiesce();
      await advance(8 * 60 * 60 * 1000);
      await eventually(() => c.b.client.status() === 'live', 'B live again');
    }
    expect(c.b.client.endOfSpaceSuspected(BigInt(simNowMs()))).toBe(false);
    saved(await c.a.write(idea('Still here')));
    saved(await c.b.write(idea('Me too')));
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(3);

    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([4, 4]);
    expect(f.last).toEqual({ [f.aHex]: 3, [f.bHex]: 1 });
    expect(await relay.ended()).toBe(false);
    await expectDisk(c.a, 4);
    await expectDisk(c.b, 4);
  });
});
