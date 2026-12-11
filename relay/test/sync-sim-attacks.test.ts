// Adversarial relay and network scenarios for the sync client (sync-client design, "Simulation"):
// the same two real clients against the real relay as sync-sim.test.ts, with a relay that loses
// its log, acks and forgets, or a network between B and the relay that rewrites, repeats,
// reorders and drops what the relay sent. Every scenario also hands the phones hostile or
// unknown ops the way a partner (or a newer app version) could.
//
// Each scenario asserts what the phones hold AND what the relay holds (head, counters, the exact
// wire bytes), and carries one "Mutation:" comment naming the production rule that makes it fail
// if it is removed, so a green run cannot come from a defence that is not there.

import {
  BACKOFF_BASE_MS,
  ECHO_TIMEOUT_MS,
  GAP_TIMEOUT_MS,
  KNOWN_OP_TYPES,
  OP,
  sealOp,
} from '@buridan/core';
import type { SyncFrame } from '@buridan/core';
import { describe, expect, it, vi } from 'vitest';
import { toHex } from './fixtures';
import {
  expectDisk,
  healBy,
  idea,
  react,
  relayFacts,
  rollbackRelay,
  saved,
  shown,
  wiresByOp,
} from './sim/sync-facts';
import { converged, pairedCouple, startBoth, useSyncSim } from './sim/sync-phone';
import { TamperingTransport } from './sim/tamper';
import type { SyncCouple, SyncPhone } from './sim/sync-phone';
import { advance, quiesce, simNowMs } from './sim/world';
import { FakeRandom } from '../../core/test/sync/fakes';

useSyncSim();
vi.setConfig({ testTimeout: 30000 });

/** Neither phone's screens ever showed an equivocation, and nothing is showing now. */
function expectNoAlarm(...phones: SyncPhone[]): void {
  for (const p of phones) {
    expect(shown(p)).not.toContain('equivocation');
    expect(p.client.notices()).toEqual([]);
  }
}

/** Every put of a phone for one counter carried the same bytes: the retained wire, never a re-seal. */
function expectOneWirePerCounter(p: SyncPhone): Map<string, string> {
  const byId = new Map<string, string>();
  for (const put of p.transport.puts) {
    const hex = toHex(put.wire);
    expect(byId.get(put.id) ?? hex).toBe(hex);
    byId.set(put.id, hex);
  }
  return byId;
}

/** The couple after a few ops from both sides, settled, with what the relay held then. */
async function settledCouple(tag: string) {
  const c = await pairedCouple(tag, ['Ramen']);
  await startBoth(c);
  await converged(c.a, c.b);
  expect(saved(await c.a.write(idea('Pizza')))).toBe(3n);
  expect(saved(await c.a.write(idea('Sushi')))).toBe(4n);
  expect(saved(await c.b.write(idea('Taco')))).toBe(1n);
  await converged(c.a, c.b);
  const before = await wiresByOp(c);
  const facts = await relayFacts(c);
  expect([facts.head, facts.count]).toEqual([5, 5]);
  return { c, before };
}

describe('a relay that loses or forgets what it stored', () => {
  it('a relay reset followed by partner traffic re-uploads the exact wires and raises no equivocation alarm', async () => {
    const { c, before } = await settledCouple('reset');
    expect(before.size).toBe(5);
    const text = c.a.canonical();

    // The relay loses its whole log and every counter. Neither phone is told.
    await rollbackRelay(c, 0);
    const wiped = await (await c.a.relay()).opCount();
    expect(wiped).toBe(0);
    expect(await (await c.a.relay()).lastCounters()).toEqual({
      [await c.a.deviceHex()]: 0,
      [await c.b.deviceHex()]: 0,
    });

    // Partner traffic after the reset: A writes its fifth op into an empty relay. The relay
    // answers counter_gap (it expects counter 1), A re-sends the four it sealed before, and B,
    // still live on its old cursor, is shown seqs 1 to 5 of a new log.
    expect(saved(await c.a.write(idea('Udon')))).toBe(5n);
    await healBy(
      async () => (await (await c.a.relay()).opCount()) === 6,
      'the relay to hold 6 ops',
    );
    await converged(c.a, c.b);
    await quiesce();

    // The relay holds every old wire byte for byte (Mutation: a client that sealed the op again
    // instead of re-sending the retained wire, sync-driver `load_own_wires` / outbox `wire`, would
    // store different bytes here, and B would call the pair an equivocation).
    const after = await wiresByOp(c);
    for (const [key, hex] of before) expect(after.get(key), key).toBe(hex);
    expect(after.size).toBe(6);
    expect([...after.keys()].filter((k) => !before.has(k))).toEqual([`${await c.a.deviceHex()}:5`]);
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([6, 6]);
    expect(f.last).toEqual({ [f.aHex]: 5, [f.bHex]: 1 });

    // Both phones re-sent what the relay lost, and only ever the one wire per counter.
    const aPuts = expectOneWirePerCounter(c.a);
    const bPuts = expectOneWirePerCounter(c.b);
    expect([...aPuts.keys()].sort()).toEqual(['1', '2', '3', '4', '5']);
    expect([...bPuts.keys()].sort()).toEqual(['1']);
    expect(aPuts.get('3')).toBe(before.get(`${f.aHex}:3`));
    expect(aPuts.get('4')).toBe(before.get(`${f.aHex}:4`));
    expect(bPuts.get('1')).toBe(before.get(`${f.bHex}:1`));

    // B met A's re-uploads as duplicates of ops it applied: no alarm (Mutation: receive.ts treats an
    // equal-hash duplicate as an equivocation), nothing applied twice, same data everywhere.
    expectNoAlarm(c.a, c.b);
    expect(c.a.canonical()).toBe(c.b.canonical());
    expect(c.b.ideaIds()).toHaveLength(5);
    expect(c.a.ideaIds()).toHaveLength(5);
    expect(text).not.toBe(c.a.canonical());
    await expectDisk(c.a, 6);
    await expectDisk(c.b, 6);
  });

  it('relay rollback re-uploads', async () => {
    const { c, before } = await settledCouple('rollback');
    // The relay is restored from a backup taken after seq 2: it forgets seqs 3 to 5.
    await rollbackRelay(c, 2);
    const low = await relayFacts(c);
    expect([low.head, low.count]).toEqual([2, 2]);
    expect(low.last).toEqual({ [low.aHex]: 2, [low.bHex]: 0 });

    // Both phones reconnect (a Worker restart drops every socket) and are served a LOWER head
    // than their cursors. They notice, start over from seq 0 and send what the relay lacks.
    const bSince = (await c.b.disk())?.since ?? 0n;
    expect(bSince).toBe(5n);
    c.a.transport.dropConnection();
    c.b.transport.dropConnection();
    await quiesce();
    await healBy(
      async () => (await (await c.a.relay()).opCount()) === 5,
      'the relay to hold 5 ops',
    );
    await converged(c.a, c.b);
    await quiesce();

    // Each phone was shown a ready that named a head below its cursor (the rollback), and the
    // relay is whole again with the very same wires (Mutation: sync-client `onReady` rollback test
    // `headSeq < since || yourLastCounter < sentHigh`; without it nobody re-uploads).
    for (const p of [c.a, c.b]) {
      const readies = p.transport.seen.flatMap((s) => (s.frame.t === 'ready' ? [s.frame] : []));
      expect(readies.some((r) => r.headSeq < bSince)).toBe(true);
    }
    const after = await wiresByOp(c);
    expect(after).toEqual(before);
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([5, 5]);
    expect(f.last).toEqual({ [f.aHex]: 4, [f.bHex]: 1 });
    expectOneWirePerCounter(c.a);
    expectOneWirePerCounter(c.b);
    expectNoAlarm(c.a, c.b);

    // Counters stay contiguous for new writes from both sides after the restore.
    expect(saved(await c.a.write(idea('After A')))).toBe(5n);
    expect(saved(await c.b.write(idea('After B')))).toBe(2n);
    await converged(c.a, c.b);
    const end = await relayFacts(c);
    expect([end.head, end.count]).toEqual([7, 7]);
    expect(end.last).toEqual({ [end.aHex]: 5, [end.bHex]: 2 });
    await expectDisk(c.a, 7);
    await expectDisk(c.b, 7);
    expectNoAlarm(c.a, c.b);
  });

  it("a relay reset where the partner's new op renumbers the log does not leave our op stuck in the outbox", async () => {
    const { c, before } = await settledCouple('renumber');
    expect(before.size).toBe(5);

    // The relay loses its whole log and every counter. Neither phone is told. Then B (not A)
    // writes: the relay expects B's counter 1, so B re-sends 1 and 2, and A's re-upload of its
    // four ops lands after them, so the log is renumbered below both cursors (5).
    await rollbackRelay(c, 0);
    expect(saved(await c.b.write(idea('Burrito')))).toBe(2n);
    await healBy(
      async () => (await (await c.a.relay()).opCount()) === 6,
      'the relay to hold 6 ops',
    );

    // Give the echo timer time to resend and the client time to re-read the log. Whatever order
    // the echoes took, B's counter 2 must leave its outbox without anyone writing again.
    // Mutation: sync-client `onNack` calling `rereadLog` for a counter_gap with `expected` above
    // the counter once the echo is overdue; without it B's outbox keeps counter 2 forever.
    for (let i = 0; i < 5 && (await c.b.disk())?.outbox.length !== 0; i++) {
      await advance(ECHO_TIMEOUT_MS);
      await converged(c.a, c.b);
    }
    await converged(c.a, c.b);
    await quiesce();

    expect((await c.b.disk())?.outbox).toEqual([]);
    expect((await c.a.disk())?.outbox).toEqual([]);
    expect(shown(c.b)).not.toContain('delivery_stalled');
    expectNoAlarm(c.a, c.b);

    // The relay still holds every old wire byte for byte plus B's new one, and nobody re-sealed.
    const after = await wiresByOp(c);
    for (const [key, hex] of before) expect(after.get(key), key).toBe(hex);
    expect(after.size).toBe(6);
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([6, 6]);
    expect(f.last).toEqual({ [f.aHex]: 4, [f.bHex]: 2 });
    expect(expectOneWirePerCounter(c.b).get('2')).toBe(after.get(`${f.bHex}:2`));
    expectOneWirePerCounter(c.a);

    // Both models hold the same six ideas.
    expect(c.a.canonical()).toBe(c.b.canonical());
    expect(c.a.ideaIds()).toHaveLength(5);
    expect(c.b.ideaIds()).toHaveLength(5);
  });

  it('a relay that acks and drops is caught by the missing echo', async () => {
    const c = await pairedCouple('ackdrop', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    expect((await relayFacts(c)).count).toBe(2);

    // The relay acks A's next put and keeps nothing: no row, no echo, no broadcast.
    let acked = 0;
    c.a.transport.putHook = () => (acked++ === 0 ? 'ack_and_drop' : 'forward');
    expect(saved(await c.a.write(idea('Pizza')))).toBe(3n);
    await quiesce();
    expect(acked).toBe(1);
    const first = c.a.transport.puts.filter((p) => p.id === '3');
    expect(first).toHaveLength(1);
    const sealed = toHex(first[0]?.wire ?? new Uint8Array());

    // The phone holds the op as acked, but the relay does not have it, and B never heard of it.
    expect((await relayFacts(c)).count).toBe(2);
    expect(c.b.ideaIds()).toHaveLength(1);
    expect(c.a.ideaIds()).toHaveLength(2);
    // The ack deleted nothing: the exact sealed wire waits in the outbox (Mutation: sync-client
    // `onAck` dropping the entry on `ack` instead of on its echo, or `outboxDeadline` not arming
    // the ECHO_TIMEOUT_MS resend for a `sent` entry, loses the op: it never reaches the relay).
    const waiting = (await c.a.disk())?.outbox ?? [];
    expect(waiting.map((e) => e.counter)).toEqual([3n]);
    expect(toHex(waiting[0]?.wire ?? new Uint8Array())).toBe(sealed);

    // One tick before the echo timeout nothing is sent again; at the timeout the retained wire is.
    await advance(ECHO_TIMEOUT_MS - 1);
    expect(c.a.transport.puts.filter((p) => p.id === '3')).toHaveLength(1);
    expect((await relayFacts(c)).count).toBe(2);
    await advance(1);
    await converged(c.a, c.b);
    const resent = c.a.transport.puts.filter((p) => p.id === '3');
    expect(resent).toHaveLength(2);
    expect(toHex(resent[1]?.wire ?? new Uint8Array())).toBe(sealed);

    // It landed: the relay holds the original bytes at seq 3, B has the idea once, and the entry
    // left the outbox only when the echo came back. A's counter was never re-used or re-sealed.
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([3, 3]);
    expect(f.last).toEqual({ [f.aHex]: 3, [f.bHex]: 0 });
    expect(toHex((await f.relay.envs())[2] ?? new Uint8Array())).toBe(sealed);
    expect(c.b.ideaIds()).toHaveLength(2);
    expect(c.a.canonical()).toBe(c.b.canonical());
    await expectDisk(c.a, 3);
    await expectDisk(c.b, 3);
    expect(expectOneWirePerCounter(c.a).get('3')).toBe(sealed);
    expect(saved(await c.a.write(idea('Sushi')))).toBe(4n);
    await converged(c.a, c.b);
    expect((await relayFacts(c)).count).toBe(4);
    expectNoAlarm(c.a, c.b);
  });
});

// ---- a tampering network between B and the relay ----

type Items = Array<{ seq: bigint; env: Uint8Array }>;

/** The envelope with the device id of its header replaced (header offset 23, 16 bytes). */
function withHeaderDevice(env: Uint8Array, device: Uint8Array): Uint8Array {
  const out = env.slice();
  out.set(device, 23);
  return out;
}

type Manipulation = {
  name: string;
  /** What B is shown instead of A's catch-up frame (seqs 3 to 6, A's counters 3 to 6). */
  items: (items: Items, bId: Uint8Array) => Items;
  /** Ideas B holds right after the tampered frame (Ramen, then A's counters 3 to 6 that applied). */
  during: number;
  /** A's counter 4 is on B's disk right after the tampered frame. */
  has4: boolean;
  /** How the stream heals: nothing to do, a reconnect after the backoff, or the gap timer first. */
  heal: 'none' | 'reconnect' | 'gap';
  /** The cursor B may have saved right after the tampered frame (the lowest unresolved seq - 1). */
  since: bigint;
};

const MANIPULATIONS: Manipulation[] = [
  {
    name: 'a header device id swapped for the receiver own id',
    items: (items, bId) =>
      items.map((it, i) => (i === 1 ? { ...it, env: withHeaderDevice(it.env, bId) } : it)),
    during: 2,
    has4: false,
    heal: 'gap',
    since: 3n,
  },
  {
    name: 'a header device id swapped for an unknown device',
    items: (items) =>
      items.map((it, i) =>
        i === 1 ? { ...it, env: withHeaderDevice(it.env, new Uint8Array(16).fill(0xee)) } : it,
      ),
    during: 2,
    has4: false,
    heal: 'gap',
    // An item from no known device is resolved (it can never be valid), and the parked counters 5
    // and 6 are held by the receiver, so the cursor passes: the hole is the gap rule's to heal.
    since: 6n,
  },
  {
    name: 'an item repeated inside one frame',
    items: (items) => [...items.slice(0, 2), items[1]!, ...items.slice(2)],
    during: 1,
    has4: false,
    heal: 'reconnect',
    since: 2n,
  },
  {
    name: 'two seq numbers swapped in the frame metadata',
    items: (items) => [
      items[0]!,
      { ...items[1]!, seq: items[2]!.seq },
      { ...items[2]!, seq: items[1]!.seq },
      items[3]!,
    ],
    during: 1,
    has4: false,
    heal: 'reconnect',
    since: 2n,
  },
  {
    name: 'two envelopes swapped under rising seq numbers',
    items: (items) => [
      items[0]!,
      { ...items[1]!, env: items[2]!.env },
      { ...items[2]!, env: items[1]!.env },
      items[3]!,
    ],
    during: 5,
    has4: true,
    heal: 'none',
    since: 6n,
  },
  {
    name: 'one item dropped from the frame',
    items: (items) => items.filter((_, i) => i !== 1),
    during: 2,
    has4: false,
    heal: 'gap',
    // The receiver holds the parked counters 5 and 6, so the cursor passes the hole.
    since: 6n,
  },
];

describe('a tampering Transport wrapper that swaps device ids, replays, reorders and drops frames leaves the receiver rules intact', () => {
  async function tamperedCouple(tag: string, setup?: (t: TamperingTransport) => void) {
    const c = await pairedCouple(tag, ['Ramen']);
    let tamper!: TamperingTransport;
    c.b.wrapTransport = (inner) => {
      tamper = new TamperingTransport(inner);
      setup?.(tamper);
      return tamper;
    };
    await startBoth(c);
    await converged(c.a, c.b);
    return { c, tamper };
  }

  it.each(MANIPULATIONS.map((m, i) => ({ ...m, tag: `tamper${i}` })))('$name', async (m) => {
    const { c, tamper } = await tamperedCouple(m.tag);
    const aHex = await c.a.deviceHex();
    const bId = await c.b.phone.deviceId();
    const base = await relayFacts(c);
    expect(base.count).toBe(2);

    // B loses the network while A writes four ideas (A's counters 3 to 6, relay seqs 3 to 6).
    c.b.transport.setOffline(true);
    await quiesce();
    for (const n of [1, 2, 3, 4]) saved(await c.a.write(idea(`Idea ${n}`)));
    await quiesce();
    const honest = c.a.canonical();
    const sent = await wiresByOp(c);
    expect(sent.size).toBe(6);

    // B comes back, and the network rewrites the one catch-up frame.
    let tampered = 0;
    tamper.plan = (frame): SyncFrame[] => {
      if (frame.t !== 'ops' || tampered++ > 0) return [frame];
      expect(frame.items.map((i) => i.seq)).toEqual([3n, 4n, 5n, 6n]);
      return [{ t: 'ops', items: m.items(frame.items, bId) }];
    };
    c.b.transport.setOffline(false);
    await c.b.client.retry();
    await quiesce();
    expect(tampered).toBe(1);

    // What B holds right after: nothing from a rewritten item was applied (Mutation: receive.ts
    // verifying the signature and the roster entry of the header's device, or the reducer's
    // ordered-seq check in `onOps`; without them the swapped item would apply or be consumed).
    const disk = await c.b.disk();
    expect(c.b.ideaIds()).toHaveLength(m.during);
    expect(disk?.ops.some((o) => o.device === aHex && o.counter === 4n)).toBe(m.has4);
    expect(disk?.ops.filter((o) => o.device !== aHex)).toEqual([]);
    expect(disk?.since).toBe(m.since);
    expect(shown(c.b)).not.toContain('equivocation');
    // The relay never moved: B's side of the wire is all that was changed.
    expect(await wiresByOp(c)).toEqual(sent);

    // The one-shot tamper is over, so the stream heals through the receiver's own rules.
    if (m.heal === 'gap') {
      await advance(GAP_TIMEOUT_MS);
      expect(c.b.log.notices).toContainEqual({ code: 'gap', device: aHex });
    }
    if (m.heal !== 'none')
      await healBy(() => c.a.canonical() === c.b.canonical(), m.name, BACKOFF_BASE_MS);
    await converged(c.a, c.b);

    // The end state is the untampered run's: A's own text, every op once, no alarm.
    expect(c.b.canonical()).toBe(honest);
    expect(c.b.ideaIds()).toHaveLength(5);
    expect(c.b.client.notices()).toEqual([]);
    expect(shown(c.b)).not.toContain('equivocation');
    expect(shown(c.b)).not.toContain('update_required');
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([6, 6]);
    expect(f.last).toEqual({ [f.aHex]: 6, [f.bHex]: 0 });
    expect(await wiresByOp(c)).toEqual(sent);
    await expectDisk(c.b, 6);
    await expectDisk(c.a, 6);
  });

  it('frames captured earlier and replayed after the next ready are refused and apply nothing', async () => {
    // The network keeps every ops frame it carried to B, from the first.
    const captured: SyncFrame[] = [];
    let replaying = false;
    const { c } = await tamperedCouple('replay', (t) => {
      t.plan = (frame): SyncFrame[] => {
        if (frame.t === 'ops' && !replaying) captured.push(frame);
        // On a later connection the captured frames are served again, right before caught_up.
        if (frame.t === 'caught_up' && replaying) return [...captured, frame];
        return [frame];
      };
    });
    for (const n of [1, 2, 3]) saved(await c.a.write(idea(`Idea ${n}`)));
    await converged(c.a, c.b);
    const text = c.b.canonical();
    const sent = await wiresByOp(c);
    expect(sent.size).toBe(5);
    const seqs = captured.flatMap((f) => (f.t === 'ops' ? f.items.map((i) => i.seq) : []));
    expect(seqs).toEqual([1n, 2n, 3n, 4n, 5n]);
    const changes = c.b.log.modelChanges;
    const diskBefore = await c.b.disk();
    expect(diskBefore?.since).toBe(5n);

    // B reconnects honestly from seq 5; the network serves all five captured items again. Frames
    // at or below the cursor are not what an honest relay sends: B drops the connection each time
    // and applies none of it (Mutation: sync-client `onOps` ordered-seq check; without it the
    // frames would reach the receiver and the churn below would not happen).
    replaying = true;
    c.b.transport.dropConnection();
    await quiesce();
    await advance(BACKOFF_BASE_MS);
    await quiesce();
    expect(c.b.client.status()).toBe('offline');
    expect(c.b.transport.opened).toBeGreaterThanOrEqual(2);
    expect(c.b.transport.opens.at(-1)?.since).toBe(5n);
    expect(c.b.canonical()).toBe(text);
    expect(c.b.log.modelChanges).toBe(changes);
    expect(await c.b.disk()).toEqual(diskBefore);
    expect(shown(c.b)).not.toContain('equivocation');

    // The network stops replaying and B is live again, with nothing changed anywhere.
    replaying = false;
    await healBy(() => c.b.client.status() === 'live', 'B live again', 2 * BACKOFF_BASE_MS);
    await converged(c.a, c.b);
    expect(c.b.canonical()).toBe(text);
    expect(c.b.log.modelChanges).toBe(changes);
    expect(await wiresByOp(c)).toEqual(sent);
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([5, 5]);
    await expectDisk(c.b, 5);
    expect(c.b.client.notices()).toEqual([]);
  });

  it('an old envelope served again under a new seq is a duplicate and heals through the rollback check', async () => {
    let replayEnv: Uint8Array | null = null;
    let injected = 0;
    const { c } = await tamperedCouple('dup', (t) => {
      // After the next genuine live op, the network adds an op B already applied, under seq + 1.
      t.plan = (frame): SyncFrame[] => {
        const last = frame.t === 'ops' ? frame.items[frame.items.length - 1] : undefined;
        if (frame.t !== 'ops' || replayEnv === null || last === undefined || injected > 0)
          return [frame];
        injected++;
        return [
          { t: 'ops', items: [...frame.items, { seq: last.seq + 1n, env: replayEnv.slice() }] },
        ];
      };
    });
    for (const n of [1, 2, 3]) saved(await c.a.write(idea(`Idea ${n}`)));
    await converged(c.a, c.b);
    const relay = await c.a.relay();
    replayEnv = (await relay.envs())[2] ?? null; // A's counter 3, which B applied long ago
    expect(replayEnv).not.toBeNull();
    const changes = c.b.log.modelChanges;

    expect(saved(await c.a.write(idea('Idea 4')))).toBe(6n);
    await converged(c.a, c.b);
    expect(injected).toBe(1);
    // The new op applied once; the replayed one was a duplicate: one model change, one log entry,
    // no alarm (Mutation: receive.ts rule 8; a replay that applied again would add a log entry
    // or, with a changed byte, show as an equivocation).
    expect(c.b.log.modelChanges).toBe(changes + 1);
    expect(c.b.ideaIds()).toHaveLength(5);
    const disk = await c.b.disk();
    const keys = disk?.ops.map((o) => `${o.device}:${o.counter}`) ?? [];
    expect(new Set(keys).size).toBe(keys.length);
    expect(disk?.ops).toHaveLength(6);
    expect(shown(c.b)).not.toContain('equivocation');
    // The cursor now stands one past the relay's head (the extra item), which the next ready shows
    // as a head below the cursor: B starts over from 0 and reads the same six ops as duplicates.
    expect(disk?.since).toBe(7n);
    c.b.transport.dropConnection();
    await quiesce();
    await healBy(() => c.b.client.status() === 'live', 'B live again');
    await converged(c.a, c.b);
    expect(c.b.transport.opens.at(-1)?.since).toBe(0n);
    expect(c.b.client.notices()).toEqual([]);
    expect(shown(c.b)).not.toContain('equivocation');
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([6, 6]);
    expect(f.last).toEqual({ [f.aHex]: 6, [f.bHex]: 0 });
    await expectDisk(c.b, 6);
    await expectDisk(c.a, 6);
    expect(c.b.canonical()).toBe(c.a.canonical());
  });
});

// ---- ops the receiver must not take at face value ----

/**
 * An op sealed with A's real keys and the couple key, at the counter and flags the test chooses,
 * for what the sync client's own `write` cannot produce (it never sets the critical flag).
 */
async function sealAsA(
  c: SyncCouple,
  p: { counter: bigint; opType: number; flags: number; payload: unknown },
): Promise<Uint8Array> {
  const paired = await c.a.phone.paired();
  const signSk = c.couple.a.keys.signingSeedForTests();
  try {
    return sealOp({
      coupleKey: paired.coupleKey,
      signSk,
      coupleId: paired.coupleId,
      deviceId: paired.deviceId,
      counter: p.counter,
      hlc: c.a.hlc.send(simNowMs()),
      opType: p.opType,
      flags: p.flags,
      vv: [],
      payload: new TextEncoder().encode(JSON.stringify(p.payload)),
      nonce: new FakeRandom(0xa5a5 + Number(p.counter)).bytes(24),
    });
  } finally {
    signSk.fill(0);
    paired.coupleKey.fill(0);
  }
}

describe('ops the receiver must not take at face value', () => {
  it('a data op is applied only with knownOpTypes and a skipped unknown op is applied after the set widens', async () => {
    const c = await pairedCouple('known', ['Ramen']);
    // B's build does not know reactions or label creation yet.
    const older = new Set(
      [...KNOWN_OP_TYPES].filter((t) => t !== OP.REACTION_SET && t !== OP.LABEL_CREATE),
    );
    c.b.knownOpTypes = older;
    await startBoth(c);
    await converged(c.a, c.b);
    const aHex = await c.a.deviceHex();
    const ramen = `${aHex}:1`;
    // The model keys a reaction by idea and the author's slot (A is slot 0).
    const reactionKey = `${ramen}|0`;

    // Phase 1: an ordinary op of a type B does not know. The counter is used up and the wire is
    // kept in B's log; nothing reaches the model, nothing is shown, and the cursor moves on.
    expect(saved(await c.a.write(react(ramen, 'love')))).toBe(3n);
    expect(saved(await c.a.write(idea('Pizza')))).toBe(4n);
    await quiesce();
    expect(c.a.model().reactions.get(reactionKey)?.value).toBe('love');
    // Mutation: receive.ts `isKnownType` ignoring the set (or the driver passing the full
    // KNOWN_OP_TYPES): B would apply the reaction here.
    expect(c.b.model().reactions.get(reactionKey)).toBeUndefined();
    expect(c.b.model().labels.size).toBe(0);
    expect(c.b.ideaIds()).toHaveLength(2);
    expect(c.b.client.needsUpdate()).toBe(false);
    const skipped = (await c.b.disk())?.ops.find((o) => o.device === aHex && o.counter === 3n);
    expect(skipped).toBeDefined();
    expect((await c.b.disk())?.since).toBe(4n);

    // Phase 2: a CRITICAL op of an unknown type (the sync client never writes one, so it is sealed
    // by hand with A's keys at A's next counter). B stops A's stream, shows "update required" and
    // does not move its cursor past the op; A's later op is held back with it.
    const link = await c.couple.a.openSync();
    const critical = await sealAsA(c, {
      counter: 5n,
      opType: OP.LABEL_CREATE,
      flags: 1,
      payload: { name: 'Dates' },
    });
    expect(await link.put(critical)).toBe(5n);
    link.close();
    await quiesce();
    expect(c.b.client.needsUpdate()).toBe(true);
    expect(c.b.client.notices()).toContainEqual({ code: 'update_required', device: aHex });
    expect((await c.b.disk())?.since).toBe(4n);
    // A learns of its own op from the relay and carries on from the next counter.
    expect(saved(await c.a.write(idea('Sushi')))).toBe(6n);
    await quiesce();
    expect(c.b.ideaIds()).toHaveLength(2);
    expect((await c.b.disk())?.since).toBe(4n);
    expect((await c.b.disk())?.ops.some((o) => o.counter >= 5n && o.device === aHex)).toBe(false);
    expect(c.a.canonical()).not.toBe(c.b.canonical());
    const mid = await relayFacts(c);
    expect([mid.head, mid.count]).toEqual([6, 6]);
    expect(mid.last).toEqual({ [aHex]: 6, [mid.bHex]: 0 });

    // The app updates: the same ops are read again with the wider set, each applied exactly once,
    // and the notice goes away (Mutation: sync-driver `doResume` / receive-path `reapplyUnknown`
    // and `resumeAndApply` not opening the kept wires; the ops would stay unapplied).
    await c.b.client.resumeAfterUpdate(KNOWN_OP_TYPES);
    await converged(c.a, c.b);
    expect(c.b.client.needsUpdate()).toBe(false);
    expect(c.b.client.notices()).toEqual([]);
    expect(c.b.log.cleared).toContainEqual({ code: 'update_required', device: aHex });
    expect(c.b.model().reactions.get(reactionKey)?.value).toBe('love');
    expect(c.b.model().labels.has(`${aHex}:5`)).toBe(true);
    expect(c.b.ideaIds()).toHaveLength(3);
    expect(c.b.canonical()).toBe(c.a.canonical());
    const disk = await c.b.disk();
    const keys = disk?.ops.map((o) => `${o.device}:${o.counter}`) ?? [];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(6);
    expect(disk?.since).toBe(6n);
    // The kept wires are the relay's, byte for byte.
    const envs = await mid.relay.envs();
    for (const o of disk?.ops ?? [])
      expect(toHex(o.wire)).toBe(toHex(envs[o.order - 1] ?? new Uint8Array()));
    const end = await relayFacts(c);
    expect([end.head, end.count]).toEqual([6, 6]);
    expect(shown(c.b)).not.toContain('equivocation');
    await expectDisk(c.b, 6);
  });

  it('a hostile payload from the partner is a notice and the stream continues', async () => {
    const c = await pairedCouple('hostile', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const aHex = await c.a.deviceHex();
    const ramen = `${aHex}:1`;

    // Payloads A's client seals legitimately (it checks only that they are JSON of a bounded size)
    // and that B's model must refuse: each is a data op of a known type.
    const deep = (n: number): unknown => (n === 0 ? 'x' : [deep(n - 1)]);
    const polluted: unknown = JSON.parse(
      '{"kind":"eat","fields":{"name":"Evil"},"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
    );
    const rawJson = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;
    const hostile: Array<{ name: string; type: number; payload: unknown }> = [
      {
        name: 'oversize string',
        type: OP.IDEA_CREATE,
        payload: { kind: 'eat', fields: { name: 'x'.repeat(12000) } },
      },
      { name: 'wrong types', type: OP.IDEA_CREATE, payload: { kind: 7, fields: 'nope' } },
      { name: 'prototype keys', type: OP.IDEA_CREATE, payload: polluted },
      {
        name: 'deeply nested',
        type: OP.IDEA_CREATE,
        payload: { kind: 'eat', fields: { name: deep(1000) } },
      },
      {
        name: 'a number where an id is required',
        type: OP.IDEA_EDIT,
        payload: { idea: 1e21, fields: { name: 'x' } },
      },
      { name: 'an array for an object', type: OP.IDEA_DELETE, payload: [ramen] },
      {
        name: 'a 30 digit integer where an id is required',
        type: OP.IDEA_EDIT,
        payload: {
          idea: rawJson?.('123456789012345678901234567890') ?? 1e30,
          fields: { name: 'x' },
        },
      },
    ];
    // A bigint cannot even be written: A's own client refuses it before anything is sealed.
    const refused = await c.a.write((_w, now) => ({
      type: OP.IDEA_EDIT,
      payload: { idea: 5n, fields: {} },
      hlc: c.a.hlc.send(now),
    }));
    expect(refused).toEqual({ ok: false, reason: 'invalid_draft' });

    // Nothing has been shown yet; the first hostile op raises the notice (it is shown once per
    // author and code, so the later ops are told apart by what the model holds).
    expect(shown(c.b)).toEqual([]);
    let counter = 2n;
    for (const h of hostile) {
      expect(
        saved(
          await c.a.write((_w, now) => ({
            type: h.type,
            payload: h.payload as Record<string, unknown>,
            hlc: c.a.hlc.send(now),
          })),
        ),
        h.name,
      ).toBe(++counter);
      // The next honest op must still arrive and apply: the stream goes on.
      expect(saved(await c.a.write(idea(`Honest after ${h.name}`)))).toBe(++counter);
      await converged(c.a, c.b);
      if (h === hostile[0]) expect(shown(c.b)).toEqual(['bad_item']);
    }
    await quiesce();

    // B refused every hostile op with a notice from the closed set, and nothing from them is in
    // its data; every honest op after each of them applied (Mutation: receive-path `applyFields`
    // or `toModelOp` letting a refused payload through or throwing, which would apply it, stall
    // the stream or show no notice).
    expect(shown(c.b).length).toBeGreaterThan(0);
    for (const code of shown(c.b)) expect(code).toBe('bad_item');
    expect(c.b.log.notices.every((n) => n.device === aHex)).toBe(true);
    expect(c.b.client.status()).toBe('live');
    expect(c.b.ideaIds()).toHaveLength(1 + hostile.length);
    expect(
      [...c.b.model().ideas.values()].map((i) => i.fields.get('name' as never)?.value),
    ).not.toContain('Evil');
    // Exactly the honest ideas, and the one idea a hostile edit or delete aimed at is untouched.
    const names = [...c.b.model().ideas.keys()].map((id) => c.b.field(id, 'name'));
    expect(names.sort()).toEqual(['Ramen', ...hostile.map((h) => `Honest after ${h.name}`)].sort());
    expect(c.b.field(ramen, 'name')).toBe('Ramen');
    expect(c.b.model().ideas.get(ramen)?.deleted?.value ?? false).toBe(false);
    expect(c.b.canonical()).toBe(c.a.canonical());
    // No prototype was polluted, in this realm or in the objects B built.
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    expect(Object.keys(Object.getPrototypeOf(c.b.model().ideas) as object)).toEqual([]);

    // The hostile ops used up their counters: they are on both disks and on the relay, in order,
    // and the cursor is at the head. No throw escaped (the run would have failed on it).
    const total = 2 + 2 * hostile.length;
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([total, total]);
    expect(f.last).toEqual({ [f.aHex]: total, [f.bHex]: 0 });
    await expectDisk(c.b, total);
    await expectDisk(c.a, total);
    expect((await c.b.disk())?.outbox).toEqual([]);
    expect(shown(c.b)).not.toContain('storage_failed');

    // And the stream still works in both directions afterwards.
    expect(saved(await c.b.write(idea('From B')))).toBe(1n);
    await converged(c.a, c.b);
    expect(c.a.ideaIds()).toHaveLength(2 + hostile.length);
  });

  it('a phone killed and rebooted while a counter gap is open heals the gap after restart', async () => {
    const c = await pairedCouple('gapkill', ['Ramen']);
    await startBoth(c);
    await converged(c.a, c.b);
    const aHex = await c.a.deviceHex();
    const base = await relayFacts(c);
    expect(base.head).toBe(2);

    // The frame with A's second new op (seq 4) never reaches B on this boot. B applies seq 3 and
    // keeps seq 5 parked behind the hole, and its saved cursor stands past the hole.
    const hole = BigInt(base.head + 2);
    c.b.transport.intercept = (frame) =>
      frame.t === 'ops' && frame.items.some((i) => i.seq === hole) ? 'hold' : 'pass';
    for (const n of [1, 2, 3]) saved(await c.a.write(idea(`Idea ${n}`)));
    await quiesce();
    expect(c.b.transport.heldCount()).toBe(1);
    expect(c.b.ideaIds()).toHaveLength(2);
    expect((await c.b.disk())?.ops.filter((o) => o.device === aHex).map((o) => o.counter)).toEqual([
      1n,
      2n,
      3n,
    ]);
    expect((await c.b.disk())?.since).toBe(5n);
    expect(await (await c.a.relay()).opCount()).toBe(5);

    // Part of the minute passes with the gap open; it is not yet shown. Then the app is killed.
    await advance(GAP_TIMEOUT_MS / 2);
    expect(c.b.log.notices).toEqual([]);
    c.b.kill();
    await quiesce();

    // It starts again from its disk: the cursor is past the hole, so the relay does not send the
    // missing op, and the model shows what the disk held.
    await c.b.reboot();
    await quiesce();
    expect(c.b.transport.opens[0]?.since).toBe(5n);
    expect(c.b.client.status()).toBe('live');
    expect(c.b.ideaIds()).toHaveLength(2);
    expect(c.b.log.notices).toEqual([]);

    // The gap is open again from the reboot (Mutation: sync-client `onStart` seeding `gapSince`
    // from the receiver's parked items; without it nothing would ever re-request the op), and its
    // minute counts from the new connection, not from before the kill.
    await advance(GAP_TIMEOUT_MS - 1);
    expect(c.b.log.notices).toEqual([]);
    expect(c.b.ideaIds()).toHaveLength(2);
    await advance(1);
    expect(c.b.log.notices).toEqual([{ code: 'gap', device: aHex }]);
    await healBy(() => c.b.canonical() === c.a.canonical(), 'the hole to heal', BACKOFF_BASE_MS);
    await converged(c.a, c.b);

    // The missing op was asked for from the last op B applied (seq 3) and arrived once.
    expect(c.b.transport.opens.at(-1)?.since).toBe(3n);
    expect(c.b.ideaIds()).toHaveLength(4);
    expect(c.b.log.cleared).toContainEqual({ code: 'gap', device: aHex });
    expect(c.b.client.notices()).toEqual([]);
    const disk = await c.b.disk();
    const keys = disk?.ops.map((o) => `${o.device}:${o.counter}`) ?? [];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((k) => k === `${aHex}:4`)).toHaveLength(1);
    const envs = await base.relay.envs();
    for (const o of disk?.ops ?? [])
      expect(toHex(o.wire)).toBe(toHex(envs[o.order - 1] ?? new Uint8Array()));

    // The relay never changed: five ops, A's counters 1 to 5 in order, no op stored twice.
    const f = await relayFacts(c);
    expect([f.head, f.count]).toEqual([5, 5]);
    expect(f.last).toEqual({ [f.aHex]: 5, [f.bHex]: 0 });
    await expectDisk(c.b, 5);
    await expectDisk(c.a, 5);
    expect(c.a.canonical()).toBe(c.b.canonical());
    expect(shown(c.b)).not.toContain('equivocation');
  });
});
