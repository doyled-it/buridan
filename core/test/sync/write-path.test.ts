import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { OP } from '../../src/payloads';
import {
  COMMIT_RETRY_MS,
  ECHO_TIMEOUT_MS,
  DELIVERY_STALL_RESENDS,
  MAX_PAYLOAD,
  MAX_VV,
  PUT_TIMEOUT_MS,
  QUOTA_BACKOFF_MS,
} from '../../src/sync/limits';
import { deviceIdOf } from '../../src/sync/kdf';
import type { PersistedSync } from '../../src/sync/ports';
import type { ReceiveOutcome, StopReason } from '../../src/sync/receive';
import { sealOp } from '../../src/sync/seal';
import {
  COMMIT_RETRY_TIMER,
  OUTBOX_TIMER,
  RECONNECT_TIMER,
  highestSentCounter,
  initialSyncState,
  step as syncStep,
} from '../../src/sync/sync-client';
import type {
  ProcessedItem,
  SyncClientState,
  SyncEffect,
  SyncEvent,
} from '../../src/sync/sync-client';

// ---- identities and wires (real envelopes, so headers parse like the driver's) ----

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Who = { sk: Uint8Array; id: Uint8Array; hex: string };
function who(n: number): Who {
  const sk = seed(n);
  const id = deviceIdOf(ed25519.getPublicKey(sk));
  return { sk, id, hex: bytesToHex(id) };
}
const SELF = who(2);
const PARTNER = who(1);
const THIRD = 'cc'.repeat(16);
const FOURTH = 'dd'.repeat(16);
const COUPLE = ramp(16, 100);
const KEY = seed(3);
const T0 = 1_800_000_000_000n;
const hlcAt = (n: number): bigint => ((T0 + BigInt(n)) << 16n) | 0n;

type SealOpFx = Extract<SyncEffect, { type: 'seal_op' }>;

/** What the driver does for a `seal_op`: seal through `sealOp` with a nonce it draws. */
function driverSeal(fx: SealOpFx, nonceByte = 0): Uint8Array {
  return sealOp({
    coupleKey: KEY,
    signSk: SELF.sk,
    coupleId: COUPLE,
    deviceId: SELF.id,
    counter: fx.counter,
    hlc: fx.hlc,
    opType: fx.opType,
    flags: fx.flags,
    vv: fx.vv.map((v) => ({ deviceId: hexToBytes(v.device), counter: v.counter })),
    payload: fx.payload,
    nonce: ramp(24, (Number(fx.counter) + nonceByte) & 255),
  });
}

/** A wire of ours (or the partner's) at `counter`, as an earlier session would have sealed it. */
function wireAt(counter: bigint, w: Who = SELF, nonceByte = 0): Uint8Array {
  return sealOp({
    coupleKey: KEY,
    signSk: w.sk,
    coupleId: COUPLE,
    deviceId: w.id,
    counter,
    hlc: hlcAt(Number(counter)),
    opType: OP.IDEA_CREATE,
    flags: 0,
    vv: [],
    payload: utf8ToBytes(JSON.stringify({ kind: 'eat', fields: { name: `n${counter}` } })),
    nonce: ramp(24, (Number(counter) + nonceByte + w.id[0]!) & 255),
  });
}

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

const draft = (n: number, name = `idea ${n}`) => ({
  type: OP.IDEA_CREATE,
  payload: { kind: 'eat', fields: { name } } as Record<string, unknown>,
  hlc: hlcAt(n),
});

// ---- outcomes ----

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
const pItem = (
  seq: bigint,
  outcome: ReceiveOutcome,
  device: string | null = SELF.hex,
): ProcessedItem => ({ seq, device, outcome, followUps: [] });

const ofType = <T extends SyncEffect['type']>(fx: readonly SyncEffect[], type: T) =>
  fx.filter((e): e is Extract<SyncEffect, { type: T }> => e.type === type);
const idx = (fx: readonly SyncEffect[], type: SyncEffect['type']) =>
  fx.findIndex((e) => e.type === type);

// ---- a small driver ----

class H {
  state: SyncClientState = initialSyncState();
  now = T0;
  log: SyncEffect[] = [];
  seen: Uint8Array[] = [];
  nextWriteId = 1;

  /** Every step doubles as a mutation check: neither the state nor the event may change. */
  send(event: SyncEvent, at?: bigint): SyncEffect[] {
    if (at !== undefined) this.now = at;
    const stateBefore = structuredClone(this.state);
    const eventBefore = structuredClone(event);
    const r = syncStep(this.state, event, this.now);
    expect(this.state).toEqual(stateBefore);
    expect(event).toEqual(eventBefore);
    this.state = r.state;
    this.log.push(...r.effects);
    return r.effects;
  }

  start(
    p: PersistedSync | null = null,
    extra: Partial<Extract<SyncEvent, { type: 'start' }>> = {},
  ) {
    return this.send({
      type: 'start',
      coupleId: COUPLE,
      persisted: p,
      selfDevice: SELF.hex,
      applied: {},
      ...extra,
    });
  }

  open() {
    return this.send({ type: 'connection_opened', conn: this.state.conn });
  }

  ready(over: { headSeq?: bigint; yourLastCounter?: bigint } = {}) {
    return this.send({
      type: 'ready',
      conn: this.state.conn,
      headSeq: over.headSeq ?? 100n,
      yourLastCounter: over.yourLastCounter ?? 0n,
      expiresAtMs: 0n,
      partnerOnline: false,
    });
  }

  caughtUp(headSeq = 100n) {
    return this.send({ type: 'caught_up', conn: this.state.conn, headSeq });
  }

  /** start, open, ready and an empty catch-up: the client is live. */
  live(p: PersistedSync | null = null, extra: Partial<Extract<SyncEvent, { type: 'start' }>> = {}) {
    this.start(p, extra);
    this.open();
    this.ready({ headSeq: 0n, yourLastCounter: p?.localCounter ?? 0n });
    return this.caughtUp(0n);
  }

  offline() {
    this.send({ type: 'closed', conn: this.state.conn, reason: { kind: 'network' } });
  }

  /** write, seal like the driver, and return the effects of `op_sealed`. */
  write(d = draft(this.nextWriteId), id = this.nextWriteId++) {
    const wfx = this.send({ type: 'write', id, draft: d });
    const sealFx = ofType(wfx, 'seal_op')[0];
    if (sealFx === undefined)
      return { id, wfx, sealed: [] as SyncEffect[], wire: null, seal: null };
    const wire = driverSeal(sealFx);
    this.seen.push(wire);
    const sealed = this.send({ type: 'op_sealed', opId: sealFx.opId, wire });
    return { id, wfx, sealed, wire, seal: sealFx };
  }

  /** write, seal and finish the commit. Returns the effects of `commit_done`. */
  writeCommitted(d?: ReturnType<typeof draft>) {
    const w = this.write(d);
    const commit = ofType(w.sealed, 'commit')[0];
    if (commit === undefined || w.wire === null || w.seal === null) throw new Error('no commit');
    const done = this.send({ type: 'commit_done', batchId: commit.batchId });
    return { ...w, commit, done, counter: w.seal.counter };
  }

  /** An `ops` frame through process and commit. */
  frame(
    items: { seq: bigint; env: Uint8Array; outcome: ReceiveOutcome; device?: string | null }[],
    opts: { stopped?: Record<string, StopReason>; done?: boolean } = {},
  ) {
    const fx = this.send({
      type: 'ops',
      conn: this.state.conn,
      items: items.map((i) => ({ seq: i.seq, env: i.env })),
    });
    const proc = ofType(fx, 'process_ops')[0];
    if (proc === undefined) throw new Error('no process_ops');
    const out = this.send({
      type: 'ops_processed',
      batchId: proc.batchId,
      items: items.map((i) =>
        pItem(i.seq, i.outcome, i.device === undefined ? SELF.hex : i.device),
      ),
      parts: { receiver: 'r' },
      stopped: opts.stopped ?? {},
      openGaps: [],
    });
    const commit = ofType(out, 'commit')[0];
    if (commit === undefined) throw new Error('no commit');
    const done =
      opts.done === false ? [] : this.send({ type: 'commit_done', batchId: commit.batchId });
    return { proc, out, commit, done };
  }

  ack(counter: bigint) {
    return this.send({ type: 'ack', conn: this.state.conn, id: String(counter), seq: counter });
  }

  nack(
    counter: bigint | undefined,
    rest: Omit<Extract<SyncEvent, { type: 'nack' }>, 'type' | 'conn' | 'id'>,
  ) {
    return this.send({
      type: 'nack',
      conn: this.state.conn,
      ...(counter === undefined ? {} : { id: String(counter) }),
      ...rest,
    });
  }

  outboxCounters() {
    return this.state.outbox.map((e) => e.counter);
  }
}

const puts = (fx: readonly SyncEffect[]) => ofType(fx, 'send_put');
const putIds = (fx: readonly SyncEffect[]) => puts(fx).map((p) => p.id);

describe('sync client write path', () => {
  it("write allocates the next counter and computes vv from the partner's highest applied counter (at most MAX_VV)", () => {
    const h = new H();
    h.live(persisted({ localCounter: 4n, hlc: hlcAt(1) }), {
      applied: { [SELF.hex]: 4n, [PARTNER.hex]: 7n },
    });

    const d = draft(9, 'milk');
    const w = h.write(d);
    expect(w.seal).not.toBeNull();
    expect(w.seal).toEqual({
      type: 'seal_op',
      opId: w.id,
      counter: 5n,
      hlc: d.hlc,
      opType: OP.IDEA_CREATE,
      flags: 0,
      vv: [{ device: PARTNER.hex, counter: 7n }],
      payload: utf8ToBytes(JSON.stringify(d.payload)),
    });

    // The sealed op is committed with its counter and hlc, and the next write goes after it.
    const commit = ofType(w.sealed, 'commit')[0]!;
    expect(commit.batch.localCounter).toBe(5n);
    expect(commit.batch.hlc).toBe(d.hlc);
    expect(commit.batch.coupleId).toEqual(COUPLE);
    h.send({ type: 'commit_done', batchId: commit.batchId });
    const next = h.write(draft(10));
    expect(next.seal?.counter).toBe(6n);

    // No partner counter yet: an empty vv. Three known devices: the cap holds, highest first.
    const lone = new H();
    lone.live(null);
    expect(lone.write().seal?.vv).toEqual([]);
    const many = new H();
    many.live(null, { applied: { [PARTNER.hex]: 3n, [THIRD]: 9n, [FOURTH]: 5n } });
    const vv = many.write().seal?.vv ?? [];
    expect(vv).toHaveLength(MAX_VV);
    expect(vv).toEqual([
      { device: THIRD, counter: 9n },
      { device: FOURTH, counter: 5n },
    ]);
  });

  it('writes queue behind the one being sealed and committed, one at a time', () => {
    const h = new H();
    h.live(null);
    const fx1 = h.send({ type: 'write', id: 1, draft: draft(1) });
    const fx2 = h.send({ type: 'write', id: 2, draft: draft(2) });
    expect(ofType(fx1, 'seal_op')).toHaveLength(1);
    expect(fx2).toEqual([]);
    const s1 = ofType(fx1, 'seal_op')[0]!;
    const sealed = h.send({ type: 'op_sealed', opId: 1, wire: driverSeal(s1) });
    const commit = ofType(sealed, 'commit')[0]!;
    // Still one in flight: the second seal waits for the commit.
    expect(ofType(sealed, 'seal_op')).toHaveLength(0);
    const done = h.send({ type: 'commit_done', batchId: commit.batchId });
    const s2 = ofType(done, 'seal_op')[0];
    expect(s2?.opId).toBe(2);
    expect(s2?.counter).toBe(2n);
    expect(ofType(done, 'write_committed')).toEqual([
      { type: 'write_committed', opId: 1, counter: 1n },
    ]);
  });

  it('the sealed wire is committed before put is sent', () => {
    const h = new H();
    h.live(null);
    const w = h.write();
    const commit = ofType(w.sealed, 'commit')[0]!;
    // The commit carries the exact wire the driver sealed.
    expect(commit.batch.outbox?.add).toEqual([{ counter: 1n, wire: w.wire }]);
    expect(puts(w.sealed)).toEqual([]);
    expect(puts(h.log)).toEqual([]);

    // A failed commit sends nothing either; the same commit goes again.
    const failed = h.send({ type: 'commit_failed', batchId: commit.batchId });
    expect(puts(failed)).toEqual([]);
    expect(ofType(failed, 'set_timer').some((t) => t.id === COMMIT_RETRY_TIMER)).toBe(true);
    const retry = h.send(
      { type: 'timer_fired', id: COMMIT_RETRY_TIMER },
      h.now + BigInt(COMMIT_RETRY_MS),
    );
    expect(ofType(retry, 'commit')).toEqual([commit]);
    expect(puts(retry)).toEqual([]);

    // Only after the commit is done does the put go out, with the same bytes.
    const done = h.send({ type: 'commit_done', batchId: commit.batchId });
    expect(puts(done)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: w.wire }]);
    const allBefore = h.log.findIndex((e) => e.type === 'commit');
    const firstPut = h.log.findIndex((e) => e.type === 'send_put');
    expect(allBefore).toBeGreaterThanOrEqual(0);
    expect(firstPut).toBeGreaterThan(allBefore);
    expect(idx(done, 'send_put')).toBeGreaterThan(idx(done, 'write_committed'));
  });

  it('a write while offline is committed and queued', () => {
    const h = new H();
    h.start(null);
    h.offline();
    expect(h.state.phase).toBe('offline');

    const w = h.write();
    const commit = ofType(w.sealed, 'commit')[0]!;
    expect(commit.batch.outbox?.add).toHaveLength(1);
    const done = h.send({ type: 'commit_done', batchId: commit.batchId });
    expect(ofType(done, 'write_committed')).toHaveLength(1);
    expect(puts(done)).toEqual([]);
    expect(h.outboxCounters()).toEqual([1n]);

    // Back online: nothing goes out until the catch-up is done.
    h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, h.now + 1000n);
    h.open();
    const rd = h.ready({ headSeq: 0n });
    expect(puts(rd)).toEqual([]);
    const live = h.caughtUp(0n);
    expect(puts(live)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: w.wire }]);
  });

  it('ack alone does not delete the outbox entry; the echo with a matching hash does', () => {
    const h = new H();
    h.live(null);
    const w = h.writeCommitted();
    const wire = w.wire!;

    h.ack(1n);
    expect(h.outboxCounters()).toEqual([1n]);

    // A different ciphertext at the same counter that the receiver dropped is not our echo.
    const other = wireAt(1n, SELF, 50);
    const junk = h.frame([{ seq: 1n, env: other, outcome: { type: 'dropped_bad_sig' } }]);
    expect(junk.commit.batch.outbox).toBeUndefined();
    expect(h.outboxCounters()).toEqual([1n]);

    // The echo with the same bytes is: marked and removed in the same commit as the frame batch.
    const echo = h.frame([{ seq: 2n, env: wire, outcome: applied(SELF.hex, 1n) }], { done: false });
    expect(echo.commit.batch.outbox).toEqual({ echoed: [1n], remove: [1n] });
    expect(echo.commit.batch.since).toBeGreaterThanOrEqual(0n);
    // Not gone until the commit is done.
    expect(h.outboxCounters()).toEqual([1n]);
    h.send({ type: 'commit_done', batchId: echo.commit.batchId });
    expect(h.outboxCounters()).toEqual([]);
    // A resend would find nothing to send.
    expect(
      puts(
        h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, h.now + 10n * BigInt(ECHO_TIMEOUT_MS)),
      ),
    ).toEqual([]);
  });

  it('an echo that the receiver parked is retained and removes the outbox entry', () => {
    const h = new H();
    h.live(null);
    const w = h.writeCommitted();
    h.ack(1n);
    const echo = h.frame([
      { seq: 1n, env: w.wire!, outcome: { type: 'parked', device: SELF.hex } },
    ]);
    expect(echo.commit.batch.outbox).toEqual({ echoed: [1n], remove: [1n] });
    expect(h.outboxCounters()).toEqual([]);
  });

  it('counter_gap with expected > counter counts as an ack for sending only', () => {
    const h = new H();
    h.live(null);
    const a = h.writeCommitted();
    const b = h.writeCommitted();
    expect(putIds(a.done)).toEqual(['1']);
    expect(putIds(b.done)).toEqual([]); // one put in flight at a time

    // The relay already holds counter 1 (expected 5): not sent again, still awaiting its echo.
    const fx = h.nack(1n, { code: 'counter_gap', expected: 5n });
    expect(putIds(fx)).toEqual(['2']);
    expect(h.outboxCounters()).toEqual([1n, 2n]);
    expect(h.state.outbox[0]?.status).toBe('sent');
    expect(ofType(h.log, 'commit').filter((c) => c.batch.outbox?.remove !== undefined)).toEqual([]);

    // Only the echo removes it.
    h.ack(2n);
    const echo = h.frame([{ seq: 1n, env: a.wire!, outcome: applied(SELF.hex, 1n) }]);
    expect(echo.commit.batch.outbox).toEqual({ echoed: [1n], remove: [1n] });
    expect(h.outboxCounters()).toEqual([2n]);
  });

  it('counter_gap with expected <= counter means the relay is behind: resend from expected', () => {
    const h = new H();
    h.live(null);
    const a = h.writeCommitted();
    const b = h.writeCommitted();
    h.ack(1n);
    expect(puts(h.log).map((p) => p.id)).toEqual(['1', '2']);
    // The relay lost counter 1 and says it wants 1 next, in answer to the put of 2.
    const fx = h.nack(2n, { code: 'counter_gap', expected: 1n });
    expect(puts(fx)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: a.wire }]);
    h.ack(1n);
    const fx2 = h.send({ type: 'ack', conn: h.state.conn, id: '1', seq: 1n });
    expect(fx2).toEqual([]);
    expect(puts(h.log).map((p) => p.id)).toEqual(['1', '2', '1', '2']);
    expect(puts(h.log)[3]?.wire).toEqual(b.wire);
  });

  it('rate_limited waits retry_after_ms and keeps order', () => {
    const h = new H();
    h.live(null);
    const a = h.writeCommitted();
    h.writeCommitted();
    const at = h.now;

    const fx = h.nack(1n, { code: 'rate_limited', retryAfterMs: 5000 });
    expect(puts(fx)).toEqual([]);
    const timer = ofType(fx, 'set_timer').find((t) => t.id === OUTBOX_TIMER);
    expect(timer?.atMs).toBe(at + 5000n);

    // Too early: nothing. Writes during the wait are committed but not sent.
    expect(puts(h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at + 4000n))).toEqual([]);
    h.writeCommitted();
    expect(puts(h.log).map((p) => p.id)).toEqual(['1']);

    // On time: the same op goes again, first.
    const again = h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at + 5000n);
    expect(puts(again)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: a.wire }]);
    expect(putIds(h.ack(1n))).toEqual(['2']);
    expect(putIds(h.ack(2n))).toEqual(['3']);
  });

  it('too_large and unsupported_version surface as status', () => {
    const h = new H();
    h.live(null);
    h.writeCommitted();
    const fx = h.nack(1n, { code: 'too_large' });
    expect(ofType(fx, 'notice')).toEqual([{ type: 'notice', code: 'write_too_large' }]);
    // The op stays at the head; later ops queue behind it and nothing is sent or renumbered.
    const later = h.writeCommitted();
    expect(puts(later.done)).toEqual([]);
    expect(later.counter).toBe(2n);
    expect(h.outboxCounters()).toEqual([1n, 2n]);
    expect(
      puts(h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, h.now + 10n * BigInt(PUT_TIMEOUT_MS))),
    ).toEqual([]);

    // A new connection tries the head once more.
    h.offline();
    h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, h.now + 1000n);
    h.open();
    h.ready({ headSeq: 0n });
    const live = h.caughtUp(0n);
    expect(putIds(live)).toEqual(['1']);

    const v = new H();
    v.live(null);
    v.writeCommitted();
    const vfx = v.nack(1n, { code: 'unsupported_version' });
    expect(ofType(vfx, 'notice')).toEqual([{ type: 'notice', code: 'update_required' }]);
    expect(v.state.notices).toEqual([{ code: 'update_required' }]);
    expect(putIds(v.writeCommitted().done)).toEqual([]);
  });

  it('quota_full backs off long, keeps later ops queued behind it, and shows the status', () => {
    const h = new H();
    h.live(null);
    const a = h.writeCommitted();
    const at = h.now;
    const fx = h.nack(1n, { code: 'quota_full' });
    expect(ofType(fx, 'notice')).toEqual([{ type: 'notice', code: 'quota_full' }]);
    expect(ofType(fx, 'set_timer').find((t) => t.id === OUTBOX_TIMER)?.atMs).toBe(
      at + BigInt(QUOTA_BACKOFF_MS),
    );

    // Later writes are committed and queue behind it.
    const b = h.writeCommitted();
    expect(puts(b.done)).toEqual([]);
    expect(h.outboxCounters()).toEqual([1n, 2n]);

    // A timer that fires early changes nothing.
    expect(puts(h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at + 60000n))).toEqual([]);

    // After the backoff the head goes first; an ack clears the status and the next goes.
    const again = h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at + BigInt(QUOTA_BACKOFF_MS));
    expect(puts(again)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: a.wire }]);
    const acked = h.ack(1n);
    expect(ofType(acked, 'clear_notice')).toEqual([{ type: 'clear_notice', code: 'quota_full' }]);
    expect(putIds(acked)).toEqual(['2']);
  });

  it('after a reconnect the client catches up before sending and next = max(local, highest own counter seen verified in the log) + 1', () => {
    const w3 = wireAt(3n);
    const w4 = wireAt(4n);
    const w5 = wireAt(5n);
    const h = new H();
    h.start(
      persisted({
        localCounter: 3n,
        outbox: [{ counter: 3n, wire: w3, echoed: false }],
      }),
      { applied: { [SELF.hex]: 2n } },
    );
    h.open();
    const rd = h.ready({ headSeq: 5n, yourLastCounter: 5n });
    expect(puts(rd)).toEqual([]);

    // The log holds our ops 3 (the outbox entry), 4 and 5 (a store that lost them): verified.
    const fr = h.frame([
      { seq: 3n, env: w3, outcome: applied(SELF.hex, 3n) },
      { seq: 4n, env: w4, outcome: applied(SELF.hex, 4n) },
      { seq: 5n, env: w5, outcome: applied(SELF.hex, 5n) },
    ]);
    expect(puts(fr.out)).toEqual([]);
    expect(puts(fr.done)).toEqual([]);
    expect(fr.commit.batch.outbox).toEqual({ echoed: [3n], remove: [3n] });
    expect(h.state.phase).toBe('catching_up');

    const live = h.caughtUp(5n);
    expect(h.state.phase).toBe('live');
    expect(puts(live)).toEqual([]);
    // The next counter goes past everything verified in the log, not just our local counter.
    expect(highestSentCounter(h.state)).toBe(5n);
    expect(h.write().seal?.counter).toBe(6n);

    // Before the catch-up is done an unechoed entry is held back, and sent right after it.
    const g = new H();
    g.start(persisted({ localCounter: 3n, outbox: [{ counter: 3n, wire: w3, echoed: false }] }));
    g.open();
    expect(puts(g.ready({ headSeq: 3n, yourLastCounter: 2n }))).toEqual([]);
    expect(puts(g.log)).toEqual([]);
    const fr2 = g.frame([
      { seq: 1n, env: wireAt(1n, PARTNER), outcome: applied(PARTNER.hex, 1n), device: PARTNER.hex },
    ]);
    expect(puts([...fr2.out, ...fr2.done])).toEqual([]);
    expect(putIds(g.caughtUp(3n))).toEqual(['3']);
  });

  it('rollback: your_last_counter < local highest sent re-uploads the exact retained wires (no re-seal), resets the cursor and catches up', () => {
    const w1 = wireAt(1n);
    const w2 = wireAt(2n);
    const w3 = wireAt(3n);
    const w4 = wireAt(4n);
    const h = new H();
    h.start(
      persisted({
        since: 20n,
        localCounter: 4n,
        firstUnretained: { [PARTNER.hex]: 12n },
        lastAppliedSeq: { [PARTNER.hex]: 11n },
        outbox: [{ counter: 4n, wire: w4, echoed: false }],
      }),
      { applied: { [SELF.hex]: 3n } },
    );
    h.open();
    // The relay is at seq 25 (past our cursor) but holds only our counter 1: it was reset and
    // refilled. head_seq alone would not show it.
    const rd = h.ready({ headSeq: 25n, yourLastCounter: 1n });
    expect(h.state.rollbackSuspected).toBe(true);
    expect(ofType(rd, 'close_connection')).toEqual([{ type: 'close_connection', conn: 1 }]);
    const reset = ofType(rd, 'commit')[0]!;
    expect(reset.batch.since).toBe(0n);
    expect(reset.batch.firstUnretained).toEqual({});
    expect(reset.batch.lastAppliedSeq).toEqual({});
    expect(reset.batch.outbox).toBeUndefined();
    expect(reset.batch.appliedOps).toBeUndefined();
    expect(ofType(rd, 'open_connection')).toEqual([]);

    // Once the reset is saved the client reconnects from the start.
    const done = h.send({ type: 'commit_done', batchId: reset.batchId });
    expect(ofType(done, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 0n },
    ]);
    expect(h.state.since).toBe(0n);
    h.open();
    const rd2 = h.ready({ headSeq: 6n, yourLastCounter: 1n });
    // The retained wires of the ops the relay lacks (2 and 3, past its counter 1) come from the log.
    const req = ofType(rd2, 'load_own_wires')[0]!;
    expect(req).toMatchObject({ type: 'load_own_wires', after: 1n, upTo: 3n });
    expect(ofType(rd2, 'commit')).toEqual([]);

    // Catch up from seq 0 (the partner's refilled traffic), then nothing is sent until the wires are in.
    const fr = h.frame([
      { seq: 1n, env: wireAt(1n, PARTNER), outcome: applied(PARTNER.hex, 1n), device: PARTNER.hex },
    ]);
    expect(fr.commit.batch.since).toBe(1n);
    const live = h.caughtUp(6n);
    expect(h.state.phase).toBe('live');
    expect(puts(live)).toEqual([]);

    const loaded = h.send({
      type: 'own_wires_loaded',
      reqId: req.reqId,
      wires: [
        { counter: 2n, wire: w2 },
        { counter: 3n, wire: w3 },
      ],
    });
    expect(puts(loaded)).toEqual([{ type: 'send_put', conn: 2, id: '2', wire: w2 }]);
    expect(puts(loaded)[0]?.wire).toEqual(w2);
    expect(putIds(h.ack(2n))).toEqual(['3']);
    const last = puts(h.ack(3n));
    expect(last).toEqual([{ type: 'send_put', conn: 2, id: '4', wire: w4 }]);
    // Never sealed again, and counter 1 (which the relay has) is not sent.
    expect(ofType(h.log, 'seal_op')).toEqual([]);
    expect(puts(h.log).map((p) => p.id)).toEqual(['2', '3', '4']);
    void w1;
  });

  it('head_seq < cursor alone is also a rollback signal', () => {
    const h = new H();
    h.start(persisted({ since: 50n, lastAppliedSeq: { [PARTNER.hex]: 40n } }));
    h.open();
    const rd = h.ready({ headSeq: 10n, yourLastCounter: 0n });
    expect(h.state.rollbackSuspected).toBe(true);
    const reset = ofType(rd, 'commit')[0]!;
    expect(reset.batch.since).toBe(0n);
    expect(reset.batch.lastAppliedSeq).toEqual({});
    expect(ofType(rd, 'load_own_wires')).toEqual([]);
    const done = h.send({ type: 'commit_done', batchId: reset.batchId });
    expect(ofType(done, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 0n },
    ]);
    h.open();
    const rd2 = h.ready({ headSeq: 10n });
    expect(h.state.rollbackSuspected).toBe(false);
    expect(ofType(rd2, 'commit')).toEqual([]);
  });

  it('a failed reset commit is retried and then starts over from the committed cursor', () => {
    const h = new H();
    h.start(persisted({ since: 50n }));
    h.open();
    const rd = h.ready({ headSeq: 10n });
    const reset = ofType(rd, 'commit')[0]!;
    const fail = h.send({ type: 'commit_failed', batchId: reset.batchId });
    expect(ofType(fail, 'set_timer').some((t) => t.id === COMMIT_RETRY_TIMER)).toBe(true);
    expect(h.state.since).toBe(50n);
  });

  it('a higher your_last_counter than we sent is ignored unless those ops verify under our own key', () => {
    const h = new H();
    h.start(persisted({ localCounter: 2n }), { applied: { [SELF.hex]: 2n } });
    h.open();
    const rd = h.ready({ headSeq: 4n, yourLastCounter: 9n });
    // Not a rollback and no reset; the claim moves nothing.
    expect(h.state.rollbackSuspected).toBe(false);
    expect(ofType(rd, 'commit')).toEqual([]);
    expect(ofType(rd, 'load_own_wires')).toEqual([]);
    h.caughtUp(4n);
    expect(h.write().seal?.counter).toBe(3n);

    // The same claim backed by our own ops in the log (verified) moves the next counter.
    const g = new H();
    g.start(persisted({ localCounter: 2n }), { applied: { [SELF.hex]: 2n } });
    g.open();
    g.ready({ headSeq: 7n, yourLastCounter: 9n });
    const wires = [3n, 4n, 5n, 6n, 7n, 8n, 9n].map((c) => wireAt(c));
    g.frame(
      wires.map((env, i) => ({
        seq: BigInt(i + 1),
        env,
        outcome: applied(SELF.hex, BigInt(i + 3)),
      })),
    );
    g.caughtUp(7n);
    expect(g.write().seal?.counter).toBe(10n);
  });

  it('an own op at our counter with different content drops the outbox entry and raises write_conflict', () => {
    const mine = wireAt(3n, SELF, 0);
    const theirs = wireAt(3n, SELF, 77);
    const h = new H();
    h.start(persisted({ localCounter: 3n, outbox: [{ counter: 3n, wire: mine, echoed: false }] }), {
      applied: { [SELF.hex]: 2n },
    });
    h.open();
    h.ready({ headSeq: 3n, yourLastCounter: 3n });
    const fr = h.frame([{ seq: 3n, env: theirs, outcome: applied(SELF.hex, 3n) }]);
    expect(fr.commit.batch.outbox).toEqual({ remove: [3n] });
    expect(ofType(fr.done, 'notice')).toEqual([{ type: 'notice', code: 'write_conflict' }]);
    expect(h.outboxCounters()).toEqual([]);
    expect(putIds(h.caughtUp(3n))).toEqual([]);
  });

  it('an ack-and-drop relay is caught by the missing echo', () => {
    const h = new H();
    h.live(null);
    const w = h.writeCommitted();
    h.ack(1n);
    const ackedAt = h.now;
    expect(h.state.outbox[0]?.status).toBe('sent');

    // No echo: after ECHO_TIMEOUT_MS the retained wire goes again, byte for byte.
    expect(puts(h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, ackedAt + 1000n))).toEqual([]);
    const again = h.send(
      { type: 'timer_fired', id: OUTBOX_TIMER },
      ackedAt + BigInt(ECHO_TIMEOUT_MS),
    );
    expect(puts(again)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: w.wire }]);
    expect(ofType(h.log, 'seal_op')).toHaveLength(1);

    // Acked again and still no echo, until the stall is shown.
    for (let i = 1; i < DELIVERY_STALL_RESENDS; i++) {
      h.ack(1n);
      h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, h.now + BigInt(ECHO_TIMEOUT_MS));
    }
    expect(h.state.notices).toContainEqual({ code: 'delivery_stalled' });

    // A reconnect sends it again at the next ready, after the catch-up (which has no echo).
    h.ack(1n);
    h.offline();
    h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, h.now + 1000n);
    h.open();
    h.ready({ headSeq: 0n });
    const live = h.caughtUp(0n);
    expect(puts(live)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: w.wire }]);

    // The echo finally arrives: the entry goes and the stall notice clears.
    h.ack(1n);
    const echo = h.frame([{ seq: 1n, env: w.wire!, outcome: applied(SELF.hex, 1n) }]);
    expect(echo.commit.batch.outbox).toEqual({ echoed: [1n], remove: [1n] });
    expect(h.state.notices).not.toContainEqual({ code: 'delivery_stalled' });
  });

  it('a put with no ack is sent again after PUT_TIMEOUT_MS', () => {
    const h = new H();
    h.live(null);
    const w = h.writeCommitted();
    const at = h.now;
    expect(puts(h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at + 1000n))).toEqual([]);
    const again = h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at + BigInt(PUT_TIMEOUT_MS));
    expect(puts(again)).toEqual([{ type: 'send_put', conn: h.state.conn, id: '1', wire: w.wire }]);
  });

  it('a crash after commit before put resends the retained wire on restart', () => {
    const first = new H();
    first.live(null);
    const w = first.write();
    const commit = ofType(w.sealed, 'commit')[0]!;
    // The Store committed; the process died before commit_done and before any put.
    expect(puts(first.log)).toEqual([]);

    const second = new H();
    second.start(
      persisted({
        localCounter: 1n,
        hlc: commit.batch.hlc ?? 0n,
        outbox: [{ counter: 1n, wire: w.wire!, echoed: false }],
      }),
    );
    second.open();
    second.ready({ headSeq: 0n });
    const live = second.caughtUp(0n);
    expect(puts(live)).toEqual([{ type: 'send_put', conn: 1, id: '1', wire: w.wire }]);
    expect(ofType(second.log, 'seal_op')).toEqual([]);
    expect(second.write().seal?.counter).toBe(2n);
  });

  it('stream_resumed during processing is safe', () => {
    const h = new H();
    h.start(persisted({ since: 4n, firstUnretained: { [PARTNER.hex]: 5n } }), {
      stopped: { [PARTNER.hex]: 'version' },
    });
    h.open();
    h.ready({ headSeq: 9n });
    const fx = h.send({
      type: 'ops',
      conn: h.state.conn,
      items: [{ seq: 6n, env: new Uint8Array(1) }],
    });
    const proc = ofType(fx, 'process_ops')[0]!;

    // The driver resumed the stream while the batch is still being processed: held, not lost.
    const early = h.send({ type: 'stream_resumed', device: PARTNER.hex });
    expect(early).toEqual([]);

    const out = h.send({
      type: 'ops_processed',
      batchId: proc.batchId,
      items: [pItem(6n, { type: 'rejected', reason: 'stream_stopped' }, PARTNER.hex)],
      parts: { receiver: 'r' },
      stopped: { [PARTNER.hex]: 'version' },
      openGaps: [],
    });
    const commit = ofType(out, 'commit')[0]!;
    // The batch still pins the stream (it was built before the resume).
    expect(commit.batch.firstUnretained).toEqual({ [PARTNER.hex]: 5n });
    expect(commit.batch.since).toBe(4n);

    const done = h.send({ type: 'commit_done', batchId: commit.batchId });
    // The resume applies once the batch is saved: the pin and the stop are gone and the frames
    // come again from the committed cursor, which never passed them.
    expect(h.state.stoppedStreams).toEqual({});
    expect(h.state.firstUnretained).toEqual({});
    expect(ofType(done, 'clear_notice').map((n) => n.code)).toContain('update_required');
    expect(ofType(done, 'close_connection')).toHaveLength(1);
    expect(ofType(done, 'open_connection')).toEqual([
      { type: 'open_connection', conn: 2, since: 4n },
    ]);
  });

  it('write is rejected, not lost, when it cannot be encoded or the space is gone', () => {
    const h = new H();
    h.live(null);
    const big = h.send({
      type: 'write',
      id: 9,
      draft: { ...draft(1), payload: { text: 'x'.repeat(MAX_PAYLOAD + 1) } },
    });
    expect(big).toEqual([{ type: 'write_rejected', opId: 9, reason: 'payload_too_large' }]);
    const bad = h.send({
      type: 'write',
      id: 10,
      draft: { ...draft(1), payload: { n: 1n } as unknown as Record<string, unknown> },
    });
    expect(bad).toEqual([{ type: 'write_rejected', opId: 10, reason: 'invalid_draft' }]);
    expect(h.state.writeQueue).toEqual([]);

    // A wire that is not for the counter we asked for is a seal failure, never committed.
    const w = h.send({ type: 'write', id: 11, draft: draft(2) });
    const sealFx = ofType(w, 'seal_op')[0]!;
    const wrong = h.send({ type: 'op_sealed', opId: 11, wire: wireAt(sealFx.counter + 5n) });
    expect(ofType(wrong, 'commit')).toEqual([]);
    expect(ofType(wrong, 'write_rejected')).toEqual([
      { type: 'write_rejected', opId: 11, reason: 'seal_failed' },
    ]);
    // The counter was not used up: the next write gets it.
    expect(h.write().seal?.counter).toBe(sealFx.counter);

    const gone = new H();
    gone.live(null);
    gone.send({ type: 'closed', conn: gone.state.conn, reason: { kind: 'gone' } });
    expect(gone.send({ type: 'write', id: 1, draft: draft(1) })).toEqual([
      { type: 'write_rejected', opId: 1, reason: 'space_deleted' },
    ]);
  });

  it('a seal that fails in the driver rejects the write and frees the counter', () => {
    const h = new H();
    h.live(null);
    const fx = h.send({ type: 'write', id: 1, draft: draft(1) });
    const s = ofType(fx, 'seal_op')[0]!;
    const failed = h.send({ type: 'seal_failed', opId: 1 });
    expect(ofType(failed, 'write_rejected')).toEqual([
      { type: 'write_rejected', opId: 1, reason: 'seal_failed' },
    ]);
    expect(h.write().seal?.counter).toBe(s.counter);
  });

  it('inputs are not mutated', () => {
    // `H.send` compares the state and the event before and after every step of every test; this
    // one walks a full write, ack, echo and rollback and also checks the draft and the buffers.
    const h = new H();
    h.live(persisted({ localCounter: 0n }));
    const d = draft(3);
    const draftBefore = structuredClone(d);
    const w = h.writeCommitted(d);
    expect(d).toEqual(draftBefore);

    // The effects own their bytes: zero-filling what the driver was handed changes nothing.
    const sent = puts(w.done)[0]!;
    const committed = w.commit.batch.outbox?.add?.[0]?.wire;
    const sealPayload = ofType(w.wfx, 'seal_op')[0]!.payload;
    sent.wire.fill(0);
    committed?.fill(0);
    sealPayload.fill(0);
    expect(h.state.outbox[0]?.wire).toEqual(w.wire);
    expect(h.state.writeQueue).toEqual([]);

    h.ack(1n);
    h.nack(1n, { code: 'rate_limited', retryAfterMs: 1 });
    h.send({ type: 'timer_fired', id: OUTBOX_TIMER });
    h.offline();
    h.send({ type: 'timer_fired', id: RECONNECT_TIMER }, h.now + 1000n);
    h.open();
    h.ready({ headSeq: 0n, yourLastCounter: 0n });
    h.caughtUp(0n);
    h.frame([{ seq: 1n, env: w.wire!, outcome: applied(SELF.hex, 1n) }]);
    expect(h.state.outbox).toEqual([]);
  });

  it('the driver cannot write the outbox or the local counter through ops_processed', () => {
    const h = new H();
    h.live(null);
    const w = h.writeCommitted();
    const fx = h.send({
      type: 'ops',
      conn: h.state.conn,
      items: [{ seq: 1n, env: new Uint8Array(1) }],
    });
    const proc = ofType(fx, 'process_ops')[0]!;
    const out = h.send({
      type: 'ops_processed',
      batchId: proc.batchId,
      items: [pItem(1n, { type: 'rejected', reason: 'malformed' }, null)],
      // A driver that ignores the type: neither field may reach the Store.
      parts: {
        receiver: 'r',
        outbox: { remove: [1n] },
        localCounter: 99n,
      } as never,
      stopped: {},
      openGaps: [],
    });
    const batch = ofType(out, 'commit')[0]!.batch;
    expect(batch.outbox).toBeUndefined();
    expect(batch.localCounter).toBeUndefined();
    expect(w.counter).toBe(1n);
  });

  it('the clock in a batch never goes below the committed one', () => {
    const h = new H();
    h.live(persisted({ hlc: hlcAt(500) }));
    const fx = h.send({
      type: 'ops',
      conn: h.state.conn,
      items: [{ seq: 1n, env: new Uint8Array(1) }],
    });
    const proc = ofType(fx, 'process_ops')[0]!;
    const out = h.send({
      type: 'ops_processed',
      batchId: proc.batchId,
      items: [pItem(1n, { type: 'rejected', reason: 'malformed' }, null)],
      parts: { receiver: 'r', hlc: hlcAt(3) },
      stopped: {},
      openGaps: [],
    });
    expect(ofType(out, 'commit')[0]!.batch.hlc).toBe(hlcAt(500));
  });

  it('a commit that keeps failing never loses the sealed op and never sends it', () => {
    const h = new H();
    h.live(null);
    const w = h.write();
    const commit = ofType(w.sealed, 'commit')[0]!;
    let t = h.now;
    let shown = false;
    for (let i = 0; i < 8; i++) {
      const fail = h.send({ type: 'commit_failed', batchId: commit.batchId }, t);
      const timerFx = ofType(fail, 'set_timer').find((x) => x.id === COMMIT_RETRY_TIMER)!;
      t = timerFx.atMs;
      shown = shown || ofType(fail, 'notice').some((n) => n.code === 'storage_failed');
      const retry = h.send({ type: 'timer_fired', id: COMMIT_RETRY_TIMER }, t);
      expect(ofType(retry, 'commit')).toEqual([commit]);
    }
    expect(shown).toBe(true);
    expect(puts(h.log)).toEqual([]);
    expect(ofType(h.log, 'rollback_memory')).toEqual([]);
    const done = h.send({ type: 'commit_done', batchId: commit.batchId });
    expect(putIds(done)).toEqual(['1']);
    expect(h.state.notices).not.toContainEqual({ code: 'storage_failed' });
  });

  describe('a relay reset that renumbers the log', () => {
    /** A client with a saved cursor of 5, one own op of counter 1 sent and acked, live on a head of 6. */
    function acked() {
      const h = new H();
      h.start(persisted({ since: 5n }));
      h.open();
      h.ready({ headSeq: 6n, yourLastCounter: 0n });
      h.caughtUp(6n);
      const w = h.writeCommitted();
      h.ack(1n);
      return { h, w };
    }

    it('a counter_gap nack for an overdue echo resets the cursor to 0 and reconnects without re-sealing', () => {
      const { h, w } = acked();
      // The echo does not come; the timer resends the same wire after ECHO_TIMEOUT_MS.
      const at = h.now + BigInt(ECHO_TIMEOUT_MS);
      const again = h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at);
      expect(puts(again)).toEqual([
        { type: 'send_put', conn: h.state.conn, id: '1', wire: w.wire },
      ]);

      const fx = h.nack(1n, { code: 'counter_gap', expected: 3n });
      expect(ofType(fx, 'close_connection')).toEqual([
        { type: 'close_connection', conn: h.state.conn },
      ]);
      const commit = ofType(fx, 'commit')[0]!;
      expect(commit.batch.since).toBe(0n);
      expect(commit.batch.firstUnretained).toEqual({});
      expect(commit.batch.lastAppliedSeq).toEqual({});
      expect(ofType(fx, 'seal_op')).toEqual([]);
      expect(puts(fx)).toEqual([]);
      expect(h.outboxCounters()).toEqual([1n]);

      const done = h.send({ type: 'commit_done', batchId: commit.batchId });
      expect(ofType(done, 'open_connection')).toEqual([
        { type: 'open_connection', conn: 2, since: 0n },
      ]);
      expect(h.outboxCounters()).toEqual([1n]);
      expect(h.state.outbox[0]?.wire).toEqual(w.wire);
      expect(ofType(h.log, 'seal_op')).toHaveLength(1);
    });

    it('a counter_gap nack for an echo that is not overdue yet is only an ack (no reset)', () => {
      const { h } = acked();
      const fx = h.nack(1n, { code: 'counter_gap', expected: 3n });
      expect(ofType(fx, 'commit')).toEqual([]);
      expect(ofType(fx, 'close_connection')).toEqual([]);
      expect(h.state.outbox[0]?.status).toBe('sent');
    });

    it('a connection that read the log from the start has nothing to re-read', () => {
      const h = new H();
      h.live(null);
      h.writeCommitted();
      h.ack(1n);
      const at = h.now + BigInt(ECHO_TIMEOUT_MS);
      h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, at);
      const fx = h.nack(1n, { code: 'counter_gap', expected: 3n });
      expect(ofType(fx, 'commit')).toEqual([]);
      expect(ofType(fx, 'close_connection')).toEqual([]);
      expect(h.state.outbox[0]?.status).toBe('sent');
    });

    it('a relay that keeps saying so is re-read once, not in a loop, until an echo lands', () => {
      const { h, w } = acked();
      h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, h.now + BigInt(ECHO_TIMEOUT_MS));
      const first = h.nack(1n, { code: 'counter_gap', expected: 3n });
      const commit = ofType(first, 'commit')[0]!;
      h.send({ type: 'commit_done', batchId: commit.batchId });
      // The reconnect after the reset reads the whole log; still no echo, the put is nacked again.
      h.open();
      h.ready({ headSeq: 6n, yourLastCounter: 1n });
      expect(putIds(h.caughtUp(6n))).toEqual(['1']);
      const quick = h.nack(1n, { code: 'counter_gap', expected: 3n });
      expect(ofType(quick, 'commit')).toEqual([]);
      // Even after another echo timeout the reset is not repeated.
      h.send({ type: 'timer_fired', id: OUTBOX_TIMER }, h.now + BigInt(ECHO_TIMEOUT_MS));
      const late = h.nack(1n, { code: 'counter_gap', expected: 3n });
      expect(ofType(late, 'commit')).toEqual([]);
      expect(ofType(late, 'close_connection')).toEqual([]);
      // An echo is progress: the next renumbering is handled again.
      h.frame([{ seq: 1n, env: w.wire!, outcome: applied(SELF.hex, 1n) }]);
      expect(h.outboxCounters()).toEqual([]);
      expect(h.state.logRereadDone).toBe(false);
    });
  });
});
