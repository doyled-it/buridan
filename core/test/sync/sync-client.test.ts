import { describe, expect, it } from 'vitest';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  COMMIT_MAX_RETRIES,
  COMMIT_RETRY_MS,
  GAP_TIMEOUT_MS,
  OUTAGE_NOTICE_MS,
  RATE_LIMIT_WAIT_MAX_MS,
} from '../../src/sync/limits';
import type { PersistedSync } from '../../src/sync/ports';
import type { ReceiveOutcome, StopReason } from '../../src/sync/receive';
import {
  COMMIT_RETRY_TIMER,
  GAP_TIMER_PREFIX,
  RECONNECT_TIMER,
  backoffMs,
  initialSyncState,
  step as syncStep,
} from '../../src/sync/sync-client';
import type {
  FrameItem,
  ProcessedItem,
  SyncClientState,
  SyncEffect,
  SyncEvent,
} from '../../src/sync/sync-client';

const COUPLE = new Uint8Array(16).fill(7);
const A = 'aa'.repeat(16);
const B = 'bb'.repeat(16);
const T0 = 1_000_000n;
const ms = (n: number) => BigInt(n);
const HOUR = BigInt(OUTAGE_NOTICE_MS);

function persisted(over: Partial<PersistedSync> = {}): PersistedSync {
  return {
    receiver: null,
    ops: [],
    outbox: [],
    since: 0n,
    localCounter: 0n,
    hlc: 0n,
    firstUnretained: {},
    lastAppliedSeq: {},
    ...over,
  };
}

// ---- outcomes and items ----

const fields = (device: string, counter: bigint) => ({
  device,
  counter,
  hlc: 0n,
  opType: 0x100,
  flags: 0,
  vv: [],
  payload: new Uint8Array(0),
});
const applied = (device: string, counter: bigint): ReceiveOutcome => ({
  type: 'applied',
  ...fields(device, counter),
});
const rejected = (reason: 'pending_full' | 'stream_stopped' | 'malformed'): ReceiveOutcome => ({
  type: 'rejected',
  reason,
});
const gapOutcome = (device: string): ReceiveOutcome => ({ type: 'gap', device, expected: 1n });
const stopOutcome = (
  device: string,
  reason: 'unknown_critical_type' | 'version',
): ReceiveOutcome => ({
  type: 'update_required',
  device,
  counter: 1n,
  reason,
  raw: new Uint8Array(4),
});
const item = (
  seq: bigint,
  outcome: ReceiveOutcome,
  device: string | null = A,
  followUps: ReceiveOutcome[] = [],
): ProcessedItem => ({ seq, device, outcome, followUps });
const frame = (...seqs: number[]): FrameItem[] =>
  seqs.map((s) => ({ seq: BigInt(s), env: new Uint8Array([s]) }));

// ---- a small driver ----

class Harness {
  state: SyncClientState = initialSyncState();
  now = T0;
  log: SyncEffect[] = [];
  lastEffects: SyncEffect[] = [];

  send(event: SyncEvent, at?: bigint): SyncEffect[] {
    if (at !== undefined) this.now = at;
    const r = syncStep(this.state, event, this.now);
    this.state = r.state;
    this.lastEffects = r.effects;
    this.log.push(...r.effects);
    return r.effects;
  }

  /** start, open, hello, ready. Leaves the client catching up on connection 1. */
  connect(
    p: PersistedSync | null = null,
    extra: Partial<Extract<SyncEvent, { type: 'start' }>> = {},
  ) {
    this.send({ type: 'start', coupleId: COUPLE, persisted: p, ...extra });
    this.send({ type: 'connection_opened', conn: this.state.conn });
    this.ready();
  }

  ready(headSeq = 100n) {
    this.send({
      type: 'ready',
      conn: this.state.conn,
      headSeq,
      yourLastCounter: 0n,
      expiresAtMs: 0n,
      partnerOnline: false,
    });
  }

  /** One frame through process and commit. Returns the commit batch. */
  batch(
    items: ProcessedItem[],
    opts: {
      stopped?: Record<string, StopReason>;
      openGaps?: string[];
      at?: bigint;
      done?: boolean;
    } = {},
  ) {
    const fx = this.send(
      {
        type: 'ops',
        conn: this.state.conn,
        items: items.map((i) => ({ seq: i.seq, env: new Uint8Array(1) })),
      },
      opts.at,
    );
    const proc = fx.find((e) => e.type === 'process_ops');
    if (proc === undefined || proc.type !== 'process_ops') throw new Error('no process_ops');
    const out = this.send({
      type: 'ops_processed',
      batchId: proc.batchId,
      items,
      parts: { receiver: 'r' },
      stopped: opts.stopped ?? {},
      openGaps: opts.openGaps ?? [],
    });
    const commit = out.find((e) => e.type === 'commit');
    if (commit === undefined || commit.type !== 'commit') throw new Error('no commit');
    if (opts.done !== false) this.send({ type: 'commit_done', batchId: proc.batchId });
    return commit.batch;
  }
}

const ofType = <T extends SyncEffect['type']>(fx: SyncEffect[], type: T) =>
  fx.filter((e): e is Extract<SyncEffect, { type: T }> => e.type === type);
const timer = (fx: SyncEffect[], id: string) => ofType(fx, 'set_timer').find((t) => t.id === id);

describe('sync client reducer: connection', () => {
  it('connect then hello then ready then catch up from the saved since', () => {
    const h = new Harness();
    const start = h.send({ type: 'start', coupleId: COUPLE, persisted: persisted({ since: 42n }) });
    expect(start).toEqual([
      { type: 'open_connection', conn: 1, since: 42n },
      { type: 'set_status', status: 'connecting' },
    ]);

    const opened = h.send({ type: 'connection_opened', conn: 1 });
    expect(opened).toEqual([{ type: 'send_hello', conn: 1, since: 42n, proto: 1, epoch: 1 }]);

    const ready = h.send({
      type: 'ready',
      conn: 1,
      headSeq: 44n,
      yourLastCounter: 0n,
      expiresAtMs: 5n,
      partnerOnline: true,
    });
    expect(ready).toEqual([{ type: 'set_status', status: 'catching_up' }]);
    expect(h.state.ready).toEqual({
      headSeq: 44n,
      yourLastCounter: 0n,
      expiresAtMs: 5n,
      partnerOnline: true,
    });

    const batch = h.batch([item(43n, applied(A, 1n)), item(44n, applied(A, 2n))]);
    expect(batch.since).toBe(44n);
    expect(h.state.since).toBe(44n);

    const caught = h.send({ type: 'caught_up', conn: 1, headSeq: 44n });
    expect(caught).toEqual([{ type: 'set_status', status: 'live' }]);
    expect(h.state.phase).toBe('live');
  });

  it('reconnect uses capped exponential backoff', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    const delays: bigint[] = [];
    for (let i = 0; i < 12; i++) {
      const at = h.now;
      const fx = h.send({ type: 'closed', conn: h.state.conn, reason: { kind: 'network' } });
      const t = timer(fx, RECONNECT_TIMER);
      expect(t).toBeDefined();
      delays.push(t!.atMs - at);
      expect(h.state.phase).toBe('offline');
      const open = h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, t!.atMs);
      expect(ofType(open, 'open_connection')).toHaveLength(1);
    }
    const expected = Array.from({ length: 12 }, (_, i) =>
      ms(Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** i)),
    );
    expect(delays).toEqual(expected);
    expect(delays[0]).toBe(ms(BACKOFF_BASE_MS));
    expect(delays[11]).toBe(ms(BACKOFF_CAP_MS));
    expect(backoffMs(1000)).toBe(BACKOFF_CAP_MS);

    // A clean catch-up resets the streak.
    h.send({ type: 'connection_opened', conn: h.state.conn });
    h.ready();
    h.send({ type: 'caught_up', conn: h.state.conn, headSeq: 0n });
    expect(h.state.attempt).toBe(0);
    const fx = h.send({ type: 'closed', conn: h.state.conn, reason: { kind: 'network' } });
    expect(timer(fx, RECONNECT_TIMER)!.atMs - h.now).toBe(ms(BACKOFF_BASE_MS));
  });

  it('clock_skew is shown and not retried in a loop', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    const fx = h.send({
      type: 'closed',
      conn: 1,
      reason: { kind: 'clock_skew', serverTimeMs: 777n },
    });
    expect(ofType(fx, 'notice')).toEqual([
      { type: 'notice', code: 'clock_skew', serverTimeMs: 777n },
    ]);
    expect(ofType(fx, 'set_timer')).toEqual([]);
    expect(ofType(fx, 'open_connection')).toEqual([]);
    expect(h.state.phase).toBe('halted');

    // Nothing reopens it: not a stale reconnect timer, not another skew report.
    expect(h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, T0 + 10_000_000n)).toEqual([]);
    expect(h.send({ type: 'closed', conn: 1, reason: { kind: 'network' } })).toEqual([]);
    expect(h.state.phase).toBe('halted');

    // The user fixes the clock and asks again; the notice clears at `ready`.
    const again = h.send({ type: 'retry' });
    expect(ofType(again, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 0n },
    ]);
    h.send({ type: 'connection_opened', conn: 2 });
    const ready = h.send({
      type: 'ready',
      conn: 2,
      headSeq: 0n,
      yourLastCounter: 0n,
      expiresAtMs: 0n,
      partnerOnline: false,
    });
    expect(ofType(ready, 'clear_notice')).toEqual([{ type: 'clear_notice', code: 'clock_skew' }]);
  });

  it('rate_limited hello waits retry_after_ms then retries', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: persisted({ since: 5n }) });
    const fx = h.send(
      { type: 'closed', conn: 1, reason: { kind: 'rate_limited', retryAfterMs: 42_000 } },
      T0,
    );
    expect(timer(fx, RECONNECT_TIMER)!.atMs).toBe(T0 + 42_000n);
    expect(h.state.attempt).toBe(0);
    // Not before the wait is over is up to the Timer port; the retry is the same cursor.
    const open = h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, T0 + 42_000n);
    expect(ofType(open, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 5n },
    ]);

    // A hostile relay can neither spin nor stall the client.
    const tiny = h.send({
      type: 'closed',
      conn: 2,
      reason: { kind: 'rate_limited', retryAfterMs: 0 },
    });
    expect(timer(tiny, RECONNECT_TIMER)!.atMs - h.now).toBe(ms(BACKOFF_BASE_MS));
    h.send({ type: 'timer_fired', id: RECONNECT_TIMER });
    const huge = h.send({
      type: 'closed',
      conn: 3,
      reason: { kind: 'rate_limited', retryAfterMs: 2 ** 40 },
    });
    expect(timer(huge, RECONNECT_TIMER)!.atMs - h.now).toBe(ms(RATE_LIMIT_WAIT_MAX_MS));
  });

  it('nothing is applied or committed before ready', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    // Before the hello, and after it but before ready.
    expect(h.send({ type: 'ops', conn: 1, items: frame(1, 2) })).toEqual([]);
    h.send({ type: 'connection_opened', conn: 1 });
    expect(h.send({ type: 'ops', conn: 1, items: frame(1, 2) })).toEqual([]);
    expect(h.send({ type: 'caught_up', conn: 1, headSeq: 2n })).toEqual([]);
    expect(h.state.queue).toEqual([]);
    expect(h.state.work).toBeNull();
    expect(h.log.some((e) => e.type === 'process_ops' || e.type === 'commit')).toBe(false);
    // After ready the same frame is taken.
    h.ready();
    expect(
      ofType(h.send({ type: 'ops', conn: 1, items: frame(1, 2) }), 'process_ops'),
    ).toHaveLength(1);
  });

  it('a closed event during catch-up resumes from the persisted cursor, not the in-memory one', () => {
    const h = new Harness();
    h.connect(persisted({ since: 10n }));
    h.batch([item(11n, applied(A, 1n)), item(12n, applied(A, 2n))]);
    expect(h.state.since).toBe(12n);

    // Frame 13-14: processed and sent to commit, but the commit has not finished.
    h.batch([item(13n, applied(A, 3n)), item(14n, applied(A, 4n))], { done: false });
    // Frame 15: received, still waiting behind it.
    h.send({ type: 'ops', conn: 1, items: frame(15) });
    expect(h.state.maxSeen).toBe(14n);

    const fx = h.send({ type: 'closed', conn: 1, reason: { kind: 'network' } });
    const open = h.send(
      { type: 'timer_fired', id: RECONNECT_TIMER },
      timer(fx, RECONNECT_TIMER)!.atMs,
    );
    expect(ofType(open, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 12n },
    ]);
    h.send({ type: 'connection_opened', conn: 2 });
    expect(ofType(h.lastEffects, 'send_hello')[0]!.since).toBe(12n);
  });

  it('not_found or unauthenticated alone does not end the space', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    for (let i = 0; i < 6; i++) {
      const kind = i % 2 === 0 ? 'not_found' : 'unauthenticated';
      const fx = h.send(
        { type: 'closed', conn: h.state.conn, reason: { kind } },
        T0 + ms(i * 1000),
      );
      expect(ofType(fx, 'unreachable_attempt')).toEqual([
        { type: 'unreachable_attempt', kind, atMs: T0 + ms(i * 1000) },
      ]);
      expect(h.state.phase).toBe('offline');
      expect(timer(fx, RECONNECT_TIMER)).toBeDefined();
      h.send({ type: 'timer_fired', id: RECONNECT_TIMER });
    }
    // Shown once, counted every time, from the first one, and never ended.
    expect(h.log.filter((e) => e.type === 'notice' && e.code === 'cannot_reach')).toHaveLength(1);
    expect(h.state.unreachable).toEqual({ sinceMs: T0, attempts: 6 });
    expect(h.log.some((e) => e.type === 'notice' && e.code === 'space_deleted')).toBe(false);
    expect(h.state.phase).not.toBe('stopped');

    // A ready clears it and tells the app to reset its count.
    h.send({ type: 'connection_opened', conn: h.state.conn });
    const ready = h.send({
      type: 'ready',
      conn: h.state.conn,
      headSeq: 0n,
      yourLastCounter: 0n,
      expiresAtMs: 0n,
      partnerOnline: false,
    });
    expect(ofType(ready, 'reachable')).toHaveLength(1);
    expect(ofType(ready, 'clear_notice')).toEqual([{ type: 'clear_notice', code: 'cannot_reach' }]);
    expect(h.state.unreachable).toBeNull();
  });

  it('a plain outage raises cannot_reach after an hour of failed attempts and a ready clears it', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    const fail = (at: bigint) => {
      h.send({ type: 'closed', conn: h.state.conn, reason: { kind: 'network' } }, at);
      h.send({ type: 'timer_fired', id: RECONNECT_TIMER });
    };
    // Short blips stay silent: attempts for just under the hour.
    for (let at = T0; at < T0 + HOUR; at += 300_000n) fail(at);
    expect(h.log.some((e) => e.type === 'notice')).toBe(false);
    expect(h.state.unreachable).toBeNull();
    // The first failure after the hour is up shows the notice, once.
    fail(T0 + HOUR);
    fail(T0 + HOUR + 300_000n);
    expect(h.log.filter((e) => e.type === 'notice' && e.code === 'cannot_reach')).toHaveLength(1);
    // A plain outage is not a refused handshake: it never counts toward the end of the space.
    expect(h.log.some((e) => e.type === 'unreachable_attempt')).toBe(false);

    h.send({ type: 'connection_opened', conn: h.state.conn });
    const ready = h.send({
      type: 'ready',
      conn: h.state.conn,
      headSeq: 0n,
      yourLastCounter: 0n,
      expiresAtMs: 0n,
      partnerOnline: false,
    });
    expect(ofType(ready, 'clear_notice')).toEqual([{ type: 'clear_notice', code: 'cannot_reach' }]);
  });

  it('a ready in the middle of an outage starts the hour again', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    const fail = (at: bigint) => {
      h.send({ type: 'closed', conn: h.state.conn, reason: { kind: 'network' } }, at);
      h.send({ type: 'timer_fired', id: RECONNECT_TIMER });
    };
    fail(T0);
    h.send({ type: 'connection_opened', conn: h.state.conn });
    h.send({
      type: 'ready',
      conn: h.state.conn,
      headSeq: 0n,
      yourLastCounter: 0n,
      expiresAtMs: 0n,
      partnerOnline: false,
    });
    // The next failure, two hours after the first one, is the start of a new outage.
    fail(T0 + 2n * HOUR);
    expect(h.log.some((e) => e.type === 'notice')).toBe(false);
  });

  it('a space_deleted frame is a hint: the client reconnects and counts it toward end-of-space, it never stops on the frame alone', () => {
    const h = new Harness();
    h.connect();
    h.batch([item(1n, applied(A, 1n))]);
    h.send({ type: 'caught_up', conn: 1, headSeq: 1n });
    const fx = h.send({ type: 'space_deleted', conn: 1, deletedAtMs: 99n });
    expect(ofType(fx, 'close_connection')).toEqual([{ type: 'close_connection', conn: 1 }]);
    // Counted like a `not_found` handshake, shown as unreachable, never as a deleted space.
    expect(ofType(fx, 'unreachable_attempt')).toEqual([
      { type: 'unreachable_attempt', kind: 'not_found', atMs: T0 },
    ]);
    expect(ofType(fx, 'notice')).toEqual([{ type: 'notice', code: 'cannot_reach' }]);
    expect(fx.some((e) => e.type === 'notice' && e.code === 'space_deleted')).toBe(false);
    expect(ofType(fx, 'set_status')).toEqual([{ type: 'set_status', status: 'offline' }]);
    expect(h.state.phase).toBe('offline');
    expect(h.state.unreachable?.attempts).toBe(1);
    // The normal backoff reopens it.
    const timer = ofType(fx, 'set_timer').find((e) => e.id === RECONNECT_TIMER);
    expect(timer).toBeDefined();
    const again = h.send({ type: 'timer_fired', id: RECONNECT_TIMER });
    expect(ofType(again, 'open_connection')).toHaveLength(1);
    expect(h.state.phase).toBe('opening');
    // Writes are still accepted: the space is not declared gone.

    // A stale frame for a connection that is down does nothing.
    const late = new Harness();
    late.connect();
    late.send({ type: 'closed', conn: 1, reason: { kind: 'network' } });
    expect(late.send({ type: 'space_deleted', conn: 1, deletedAtMs: 1n })).toEqual([]);
  });

  it('a gone handshake (the tombstone) stops the client and surfaces a notice', () => {
    const g = new Harness();
    g.send({ type: 'start', coupleId: COUPLE, persisted: null });
    const gf = g.send({ type: 'closed', conn: 1, reason: { kind: 'gone' } });
    expect(ofType(gf, 'notice')).toEqual([{ type: 'notice', code: 'space_deleted' }]);
    expect(g.state.phase).toBe('stopped');
    expect(ofType(gf, 'set_timer')).toEqual([]);
    // Nothing starts again.
    expect(g.send({ type: 'retry' })).toEqual([]);
    expect(g.send({ type: 'timer_fired', id: RECONNECT_TIMER })).toEqual([]);
  });

  it('unsupported_version asks for an update and does not retry in a loop', () => {
    const h = new Harness();
    h.send({ type: 'start', coupleId: COUPLE, persisted: null });
    const fx = h.send({ type: 'closed', conn: 1, reason: { kind: 'unsupported_version' } });
    expect(ofType(fx, 'notice')).toEqual([{ type: 'notice', code: 'update_required' }]);
    expect(ofType(fx, 'set_timer')).toEqual([]);
    expect(h.state.phase).toBe('halted');
  });

  it('drops a stale connection event and a seq that goes backwards', () => {
    const h = new Harness();
    h.connect(persisted({ since: 10n }));
    expect(h.send({ type: 'ops', conn: 9, items: frame(11) })).toEqual([]);
    expect(h.send({ type: 'closed', conn: 9, reason: { kind: 'network' } })).toEqual([]);
    expect(h.state.phase).toBe('catching_up');
    // A frame at or below `since`, or out of order, is a lying relay: drop it and back off.
    const bad = h.send({ type: 'ops', conn: 1, items: frame(12, 11) });
    expect(ofType(bad, 'close_connection')).toHaveLength(1);
    expect(timer(bad, RECONNECT_TIMER)).toBeDefined();
    expect(ofType(bad, 'process_ops')).toEqual([]);

    // Catch-up beyond the head `ready` named is the same.
    const g = new Harness();
    g.connect(null);
    const beyond = g.send({ type: 'ops', conn: 1, items: frame(101) });
    expect(ofType(beyond, 'close_connection')).toHaveLength(1);
  });

  it('does not change the state or event it is given', () => {
    const h = new Harness();
    const events: SyncEvent[] = [
      {
        type: 'start',
        coupleId: COUPLE.slice(),
        persisted: persisted({ since: 3n, firstUnretained: { [A]: 5n } }),
      },
      { type: 'connection_opened', conn: 1 },
      {
        type: 'ready',
        conn: 1,
        headSeq: 9n,
        yourLastCounter: 0n,
        expiresAtMs: 0n,
        partnerOnline: false,
      },
      { type: 'ops', conn: 1, items: frame(4, 5, 6) },
    ];
    for (const e of events) {
      const before = structuredClone(h.state);
      const ev = structuredClone(e);
      syncStep(h.state, e, T0);
      expect(h.state).toEqual(before);
      expect(e).toEqual(ev);
      h.send(e);
    }
  });
});

describe('sync client reducer: cursor', () => {
  it('cursor is the lowest unresolved seq minus 1 and never passes an unretained frame', () => {
    // Everything retained: the cursor is the highest seq.
    const clean = new Harness();
    clean.connect();
    expect(clean.batch([item(1n, applied(A, 1n)), item(2n, applied(B, 1n))]).since).toBe(2n);

    // pending_full: the dropped frame holds the cursor for the rest of the connection.
    const full = new Harness();
    full.connect();
    const b1 = full.batch([
      item(1n, applied(A, 1n)),
      item(2n, rejected('pending_full')),
      item(3n, applied(A, 2n)),
      item(4n, gapOutcome(A)),
    ]);
    expect(b1.since).toBe(1n);
    expect(full.batch([item(5n, applied(B, 1n)), item(6n, applied(B, 2n))]).since).toBe(1n);
    expect(full.state.since).toBe(1n);

    // dropped_bad_sig is the same, even when it is the first frame.
    const sig = new Harness();
    sig.connect(persisted({ since: 10n }));
    const b2 = sig.batch([item(11n, { type: 'dropped_bad_sig' }, null), item(12n, applied(A, 1n))]);
    expect(b2.since).toBe(10n);
    expect(b2.firstUnretained).toEqual({});

    // A stopped stream: its first rejected frame is recorded, the cursor stops before it, and
    // other authors' frames after it do not move the cursor past it.
    const stopped = new Harness();
    stopped.connect();
    const b3 = stopped.batch(
      [
        item(1n, applied(B, 1n)),
        item(2n, stopOutcome(A, 'unknown_critical_type')),
        item(3n, rejected('stream_stopped'), A),
        item(4n, applied(B, 2n)),
        item(5n, rejected('stream_stopped'), A),
      ],
      { stopped: { [A]: 'unknown_critical_type' } },
    );
    // The frame that stopped the stream counts too: what the stop dropped from the gap buffer
    // comes back after a resume.
    expect(b3.firstUnretained).toEqual({ [A]: 2n });
    expect(b3.since).toBe(1n);
    const b4 = stopped.batch([item(6n, applied(B, 3n)), item(7n, rejected('stream_stopped'), A)], {
      stopped: { [A]: 'unknown_critical_type' },
    });
    expect(b4.since).toBe(1n);
    expect(b4.firstUnretained).toEqual({ [A]: 2n });
    expect(stopped.state.since).toBe(1n);

    // Other rejections can never become valid: they are resolved and the cursor passes them.
    const junk = new Harness();
    junk.connect();
    expect(
      junk.batch([item(1n, rejected('malformed'), null), item(2n, applied(A, 1n))]).since,
    ).toBe(2n);

    // The receiver unchanged on a newer wire version: the frame is not retained.
    const newer = new Harness();
    newer.connect();
    const b5 = newer.batch([
      item(1n, applied(A, 1n)),
      item(2n, stopOutcome(B, 'version'), B),
      item(3n, applied(A, 2n)),
    ]);
    expect(b5.since).toBe(1n);
    expect(b5.firstUnretained).toEqual({ [B]: 2n });
    expect(ofType(newer.log, 'notice')).toContainEqual({
      type: 'notice',
      code: 'update_required',
      device: B,
    });
  });

  it('an equivocation stop is final and does not pin the cursor', () => {
    const h = new Harness();
    h.connect();
    const equivocation: ReceiveOutcome = { type: 'equivocation', device: A, counter: 2n };
    const b = h.batch(
      [item(1n, applied(A, 1n)), item(2n, equivocation), item(3n, rejected('stream_stopped'), A)],
      { stopped: { [A]: 'equivocation' } },
    );
    expect(b.since).toBe(3n);
    expect(b.firstUnretained).toEqual({});
    expect(ofType(h.log, 'notice')).toContainEqual({
      type: 'notice',
      code: 'equivocation',
      device: A,
    });
  });

  it('a resume re-catches-up from the first unretained seq of that stream', () => {
    const h = new Harness();
    // Stored: A is stopped, its first unretained frame is 8, the cursor is parked at 7.
    h.connect(persisted({ since: 7n, firstUnretained: { [A]: 8n } }), {
      stopped: { [A]: 'unknown_critical_type' },
    });
    expect(ofType(h.log, 'notice')).toContainEqual({
      type: 'notice',
      code: 'update_required',
      device: A,
    });
    expect(ofType(h.log, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 1, since: 7n },
    ]);
    h.batch([item(8n, rejected('stream_stopped'), A), item(9n, applied(B, 1n))], {
      stopped: { [A]: 'unknown_critical_type' },
    });
    expect(h.state.since).toBe(7n);
    h.send({ type: 'caught_up', conn: 1, headSeq: 9n });
    expect(h.state.phase).toBe('live');

    // The app is updated; the driver resumes the stream and tells the client.
    const fx = h.send({ type: 'stream_resumed', device: A });
    expect(ofType(fx, 'close_connection')).toEqual([{ type: 'close_connection', conn: 1 }]);
    expect(ofType(fx, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 7n },
    ]);
    expect(ofType(fx, 'clear_notice')).toContainEqual({
      type: 'clear_notice',
      code: 'update_required',
      device: A,
    });
    expect(h.state.stoppedStreams).toEqual({});
    expect(h.state.firstUnretained).toEqual({});

    // The frames come again, now retained, and the cursor moves on.
    h.send({ type: 'connection_opened', conn: 2 });
    h.ready();
    const b = h.batch([
      item(8n, applied(A, 1n)),
      item(9n, { type: 'duplicate', device: B, counter: 1n }),
    ]);
    expect(b.since).toBe(9n);
    expect(b.firstUnretained).toEqual({});

    // Resuming a stream that is not stopped does nothing.
    expect(h.send({ type: 'stream_resumed', device: B })).toEqual([]);
  });

  it('one received batch is one commit', () => {
    const h = new Harness();
    h.connect();
    const first = h.send({ type: 'ops', conn: 1, items: frame(1, 2, 3) });
    const second = h.send({ type: 'ops', conn: 1, items: frame(4, 5) });
    // The second frame waits: one batch at a time.
    expect(ofType(first, 'process_ops')).toHaveLength(1);
    expect(ofType(first, 'process_ops')[0]!.items.map((i) => i.seq)).toEqual([1n, 2n, 3n]);
    expect(second).toEqual([]);

    const done1 = h.send({
      type: 'ops_processed',
      batchId: 1,
      items: [item(1n, applied(A, 1n)), item(2n, applied(A, 2n)), item(3n, applied(A, 3n))],
      parts: { receiver: 'r1', hlc: 9n },
      stopped: {},
      openGaps: [],
    });
    const commits = ofType(done1, 'commit');
    expect(commits).toHaveLength(1);
    expect(commits[0]!.batch).toEqual({
      receiver: 'r1',
      hlc: 9n,
      coupleId: COUPLE,
      since: 3n,
      firstUnretained: {},
      lastAppliedSeq: { [A]: 3n },
    });
    // Nothing is committed twice and nothing is dispatched before the commit is done.
    expect(ofType(done1, 'process_ops')).toEqual([]);

    const afterCommit = h.send({ type: 'commit_done', batchId: 1 });
    expect(ofType(afterCommit, 'process_ops').map((p) => p.items.map((i) => i.seq))).toEqual([
      [4n, 5n],
    ]);
    const done2 = h.send({
      type: 'ops_processed',
      batchId: 2,
      items: [item(4n, applied(B, 1n)), item(5n, applied(B, 2n))],
      parts: { receiver: 'r2' },
      stopped: {},
      openGaps: [],
    });
    expect(ofType(done2, 'commit')).toHaveLength(1);
    expect(ofType(done2, 'commit')[0]!.batch.since).toBe(5n);
    expect(h.log.filter((e) => e.type === 'commit')).toHaveLength(2);
  });

  it('a commit failure keeps the old state and retries or surfaces a notice', () => {
    const h = new Harness();
    h.connect(persisted({ since: 4n }));
    const items = [item(5n, applied(A, 1n))];
    h.send({ type: 'ops', conn: 1, items: frame(5) });
    const commit = ofType(
      h.send({
        type: 'ops_processed',
        batchId: 1,
        items,
        parts: { receiver: 'r' },
        stopped: {},
        openGaps: [],
      }),
      'commit',
    )[0]!;

    // First failure: old state stands, the same commit is tried again after a delay.
    const f1 = h.send({ type: 'commit_failed', batchId: 1 }, T0);
    expect(h.state.since).toBe(4n);
    expect(h.state.lastAppliedSeq).toEqual({});
    expect(timer(f1, COMMIT_RETRY_TIMER)!.atMs).toBe(T0 + ms(COMMIT_RETRY_MS));
    const again = h.send({ type: 'timer_fired', id: COMMIT_RETRY_TIMER }, T0 + ms(COMMIT_RETRY_MS));
    expect(ofType(again, 'commit')).toEqual([commit]);

    // A success after a failure commits and moves the state.
    const ok = h.send({ type: 'commit_done', batchId: 1 });
    expect(h.state.since).toBe(5n);
    expect(ofType(ok, 'cancel_timer')).toContainEqual({
      type: 'cancel_timer',
      id: COMMIT_RETRY_TIMER,
    });

    // Failing for good: a notice, the driver reloads, the client reconnects from the saved cursor.
    h.send({ type: 'ops', conn: 1, items: frame(6) });
    h.send({
      type: 'ops_processed',
      batchId: 2,
      items: [item(6n, applied(A, 2n))],
      parts: { receiver: 'r' },
      stopped: {},
      openGaps: [],
    });
    let last: SyncEffect[] = [];
    for (let i = 0; i <= COMMIT_MAX_RETRIES; i++) {
      last = h.send({ type: 'commit_failed', batchId: 2 }, T0 + ms(i));
      if (i < COMMIT_MAX_RETRIES) h.send({ type: 'timer_fired', id: COMMIT_RETRY_TIMER });
    }
    expect(ofType(last, 'notice')).toEqual([{ type: 'notice', code: 'storage_failed' }]);
    expect(ofType(last, 'rollback_memory')).toHaveLength(1);
    expect(ofType(last, 'close_connection')).toHaveLength(1);
    expect(timer(last, RECONNECT_TIMER)).toBeDefined();
    expect(h.state.since).toBe(5n);
    expect(h.state.work).toBeNull();
    const reopen = h.send({ type: 'timer_fired', id: RECONNECT_TIMER });
    expect(ofType(reopen, 'open_connection')[0]!.since).toBe(5n);
  });

  it('ops_processed must list the dispatched items', () => {
    const h = new Harness();
    h.connect();
    h.send({ type: 'ops', conn: 1, items: frame(1, 2) });
    expect(() =>
      h.send({
        type: 'ops_processed',
        batchId: 1,
        items: [item(2n, applied(A, 1n))],
        parts: {},
        stopped: {},
        openGaps: [],
      }),
    ).toThrow(/dispatched/);
  });
});

describe('sync client reducer: gaps', () => {
  it("a gap older than GAP_TIMEOUT_MS raises the gap notice and reconnects from that author's last applied seq", () => {
    const h = new Harness();
    h.connect(persisted({ since: 20n, lastAppliedSeq: { [A]: 15n } }));
    // A's op 1 applies at seq 21: that is its last applied seq.
    const b1 = h.batch([item(21n, applied(A, 1n))], { at: T0 });
    expect(b1.lastAppliedSeq).toEqual({ [A]: 21n });
    // Counter 3 arrives next: a gap, first seen at T0 + 1000.
    const seen = T0 + 1000n;
    h.send({ type: 'ops', conn: 1, items: frame(22) }, seen);
    const out = h.send({
      type: 'ops_processed',
      batchId: 2,
      items: [item(22n, gapOutcome(A))],
      parts: { receiver: 'r' },
      stopped: {},
      openGaps: [A],
    });
    expect(ofType(out, 'commit')[0]!.batch.since).toBe(22n);
    const done = h.send({ type: 'commit_done', batchId: 2 });
    const deadline = seen + ms(GAP_TIMEOUT_MS);
    expect(timer(done, GAP_TIMER_PREFIX + A)!.atMs).toBe(deadline);

    // Early (a stale timer) does nothing.
    expect(h.send({ type: 'timer_fired', id: GAP_TIMER_PREFIX + A }, deadline - 1n)).toEqual([]);

    // At the deadline: notice, drop the connection, ask again from A's last applied seq.
    const fired = h.send({ type: 'timer_fired', id: GAP_TIMER_PREFIX + A }, deadline);
    expect(ofType(fired, 'notice')).toEqual([{ type: 'notice', code: 'gap', device: A }]);
    expect(ofType(fired, 'close_connection')).toHaveLength(1);
    const reopen = h.send(
      { type: 'timer_fired', id: RECONNECT_TIMER },
      timer(fired, RECONNECT_TIMER)!.atMs,
    );
    expect(ofType(reopen, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 21n },
    ]);
    h.send({ type: 'connection_opened', conn: 2 });
    expect(ofType(h.lastEffects, 'send_hello')[0]!.since).toBe(21n);
    // The committed cursor itself did not go back.
    expect(h.state.since).toBe(22n);

    // The watch restarts when connected again, and the fill clears notice and timer.
    const readyAt = T0 + 500_000n;
    const ready = h.send(
      {
        type: 'ready',
        conn: 2,
        headSeq: 30n,
        yourLastCounter: 0n,
        expiresAtMs: 0n,
        partnerOnline: false,
      },
      readyAt,
    );
    expect(timer(ready, GAP_TIMER_PREFIX + A)!.atMs).toBe(readyAt + ms(GAP_TIMEOUT_MS));
    h.batch(
      [
        item(22n, { type: 'duplicate', device: A, counter: 3n }),
        item(23n, applied(A, 2n), A, [applied(A, 3n)]),
      ],
      {
        at: readyAt + 1000n,
      },
    );
    expect(ofType(h.lastEffects, 'clear_notice')).toEqual([
      { type: 'clear_notice', code: 'gap', device: A },
    ]);
    expect(ofType(h.lastEffects, 'cancel_timer')).toContainEqual({
      type: 'cancel_timer',
      id: GAP_TIMER_PREFIX + A,
    });
    expect(h.state.gapSince).toEqual({});
    // A drain that applied buffered items leaves the last applied seq where it was (lower is safe).
    expect(h.state.lastAppliedSeq[A]).toBe(21n);
  });

  it('a gap repeats through the backoff, so a withholding relay cannot make a tight loop', () => {
    const h = new Harness();
    h.connect();
    h.send({ type: 'ops', conn: 1, items: frame(1) });
    h.send({
      type: 'ops_processed',
      batchId: 1,
      items: [item(1n, gapOutcome(A))],
      parts: {},
      stopped: {},
      openGaps: [A],
    });
    h.send({ type: 'commit_done', batchId: 1 });
    const delays: bigint[] = [];
    for (let i = 0; i < 3; i++) {
      const at = h.now + ms(GAP_TIMEOUT_MS);
      const fired = h.send({ type: 'timer_fired', id: GAP_TIMER_PREFIX + A }, at);
      delays.push(timer(fired, RECONNECT_TIMER)!.atMs - at);
      h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, timer(fired, RECONNECT_TIMER)!.atMs);
      h.send({ type: 'connection_opened', conn: h.state.conn });
      h.ready();
    }
    expect(delays).toEqual([1000n, 2000n, 4000n]);
  });
});
