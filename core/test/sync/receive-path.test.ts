import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { HlcClock } from '../../src/hlc';
import { deviceIdOf } from '../../src/sync/kdf';
import { makeDeviceRecord } from '../../src/sync/layouts';
import type { RosterEntry } from '../../src/sync/layouts';
import type { ReceiveOutcome, ReceiverState } from '../../src/sync/receive';
import { createReceiverState, receiveOp } from '../../src/sync/receive';
import { decodeReceiverState } from '../../src/sync/receiver-codec';
import {
  assertNever,
  openGapsOf,
  processOps,
  reapplyUnknown,
  resumeAndApply,
  stoppedOf,
} from '../../src/sync/receive-path';
import type { ProcessOpsInput } from '../../src/sync/receive-path';
import { toModelOp, rosterOf } from '../../src/sync/model-bridge';
import { encodeDeviceAdd } from '../../src/sync/roster';
import { sealOp } from '../../src/sync/seal';
import type { SealParams } from '../../src/sync/seal';
import { initialSyncState, step as syncStep } from '../../src/sync/sync-client';
import type { SyncClientState, SyncEffect, SyncEvent } from '../../src/sync/sync-client';
import { OP, KNOWN_OP_TYPES } from '../../src/payloads';
import { canonicalState, createState } from '../../src/state';

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Who = { sk: Uint8Array; pk: Uint8Array; id: Uint8Array; hex: string };
function who(n: number): Who {
  const sk = seed(n);
  const pk = ed25519.getPublicKey(sk);
  const id = deviceIdOf(pk);
  return { sk, pk, id, hex: bytesToHex(id) };
}
// A is the partner (slot 0), B is this phone (slot 1).
const A = who(1);
const B = who(2);
const coupleKey = seed(3);
const wrongKey = seed(4);
const coupleId = ramp(16, 100);
const NOW = 1_800_000_000_000n;
const HOUR = 3_600_000n;
const hlcAt = (ms: bigint, logical = 0n): bigint => (ms << 16n) | logical;

function entry(w: Who, slot: 0 | 1): RosterEntry {
  return {
    dr: { slot, deviceId: w.id, signPk: w.pk, kemPk: new Uint8Array(1216) },
    status: 0,
    finalCounter: 0n,
    authority: slot === 0 ? 0 : 1,
  };
}

/** This phone is B; both devices are on the roster. */
const bothOnRoster = (): ReceiverState =>
  createReceiverState({ coupleId, selfDeviceId: B.id, roster: [entry(A, 0), entry(B, 1)] });

type Payload = unknown;
const json = (v: Payload): Uint8Array => utf8ToBytes(JSON.stringify(v));
const create = (name: string): Payload => ({ kind: 'eat', fields: { name } });

function seal(
  w: Who,
  counter: bigint,
  opType: number,
  payload: Payload | Uint8Array,
  over: Partial<SealParams> = {},
): Uint8Array {
  return sealOp({
    coupleKey,
    signSk: w.sk,
    coupleId,
    deviceId: w.id,
    counter,
    hlc: hlcAt(NOW),
    opType,
    flags: 0,
    vv: [],
    payload: payload instanceof Uint8Array ? payload : json(payload),
    nonce: ramp(24, Number(counter & 127n) + w.id[0]!),
    ...over,
  });
}

const idea = (w: Who, counter: bigint, name = `idea ${counter}`): Uint8Array =>
  seal(w, counter, OP.IDEA_CREATE, create(name));

const frame = (...wires: Uint8Array[]) => wires.map((env, i) => ({ seq: BigInt(i + 1), env }));

function input(items: Uint8Array[], over: Partial<ProcessOpsInput> = {}): ProcessOpsInput {
  return {
    receiver: bothOnRoster(),
    model: createState(),
    hlc: 0n,
    items: frame(...items),
    coupleKey,
    nowMs: NOW,
    highestSentCounter: 10n,
    nextOrder: 1,
    ...over,
  };
}

/** Runs one frame through processOps and the real reducer; returns the effects after commit_done. */
function viaReducer(wires: Uint8Array[], over: Partial<ProcessOpsInput> = {}) {
  let state: SyncClientState = initialSyncState();
  const send = (event: SyncEvent): SyncEffect[] => {
    const r = syncStep(state, event, 1_000_000n);
    state = r.state;
    return r.effects;
  };
  send({ type: 'start', coupleId, persisted: null });
  send({ type: 'connection_opened', conn: state.conn });
  send({
    type: 'ready',
    conn: state.conn,
    headSeq: 10n,
    yourLastCounter: 0n,
    expiresAtMs: 9_999_999n,
    partnerOnline: true,
  });
  const fx = send({ type: 'ops', conn: state.conn, items: frame(...wires) });
  const dispatched = fx.find((e) => e.type === 'process_ops');
  if (dispatched?.type !== 'process_ops') throw new Error('no process_ops');
  const out = processOps(input([], { ...over, items: [...dispatched.items] }));
  send({
    type: 'ops_processed',
    batchId: dispatched.batchId,
    items: out.items,
    parts: out.parts,
    stopped: out.stopped,
    openGaps: out.openGaps,
  });
  return { out, effects: send({ type: 'commit_done', batchId: dispatched.batchId }) };
}

const ideaKeys = (m: ReturnType<typeof createState>): string[] => [...m.ideas.keys()].sort();
const types = (os: readonly ReceiveOutcome[]): string[] => os.map((o) => o.type);

describe('toModelOp', () => {
  const fields = (over: Partial<Parameters<typeof toModelOp>[0]> = {}) => ({
    device: A.hex,
    counter: 5n,
    hlc: hlcAt(NOW, 3n),
    opType: OP.IDEA_CREATE,
    flags: 0,
    vv: [],
    payload: json(create('x')),
    ...over,
  });

  it('maps device, counter, hlc, type and the decoded JSON payload', () => {
    const r = toModelOp(fields());
    expect(r).toEqual({
      ok: true,
      op: {
        device: A.hex,
        counter: 5,
        hlc: hlcAt(NOW, 3n),
        type: OP.IDEA_CREATE,
        payload: create('x'),
      },
    });
  });

  it('returns a typed failure for a counter beyond a safe integer, bad UTF-8 and bad JSON', () => {
    expect(toModelOp(fields({ counter: 2n ** 53n }))).toEqual({
      ok: false,
      reason: 'counter_range',
    });
    expect(toModelOp(fields({ counter: 2n ** 53n - 1n })).ok).toBe(true);
    expect(toModelOp(fields({ payload: Uint8Array.of(0x7b, 0xff, 0x7d) }))).toEqual({
      ok: false,
      reason: 'payload_utf8',
    });
    // A BOM is not valid JSON text and the decoder would hide it: refuse it as UTF-8 noise.
    expect(toModelOp(fields({ payload: Uint8Array.of(0xef, 0xbb, 0xbf, 0x7b, 0x7d) })).ok).toBe(
      false,
    );
    expect(toModelOp(fields({ payload: utf8ToBytes('{"kind":') }))).toEqual({
      ok: false,
      reason: 'payload_json',
    });
    expect(toModelOp(fields({ payload: new Uint8Array(0) }))).toEqual({
      ok: false,
      reason: 'payload_json',
    });
  });
});

describe('rosterOf', () => {
  it('maps every roster device to its slot and an unknown device to undefined', () => {
    const roster = rosterOf(bothOnRoster());
    expect(roster(A.hex)).toBe(0);
    expect(roster(B.hex)).toBe(1);
    expect(roster('cc'.repeat(16))).toBeUndefined();
  });

  it('includes a revoked device so its old ops keep their slot', () => {
    const revoked: RosterEntry = { ...entry(A, 0), status: 1, finalCounter: 4n };
    const s = createReceiverState({
      coupleId,
      selfDeviceId: B.id,
      roster: [revoked, entry(B, 1)],
    });
    expect(rosterOf(s)(A.hex)).toBe(0);
  });
});

describe('processOps', () => {
  it('each ops item runs parseWire then receiveOp with coupleKey, nowMs, highestSentCounter and KNOWN_OP_TYPES', () => {
    // coupleKey: the wrong key cannot open the item, so the counter is consumed as a bad item.
    const wrong = processOps(input([idea(A, 1n)], { coupleKey: wrongKey }));
    expect(wrong.items[0]?.outcome).toMatchObject({ type: 'consumed_bad_item', reason: 'aead' });
    expect(processOps(input([idea(A, 1n)])).items[0]?.outcome.type).toBe('applied');

    // nowMs: an hlc more than a day ahead of "now" is flagged.
    const late = idea(A, 1n, 'late');
    expect(processOps(input([late], { nowMs: NOW - 2n * 24n * HOUR })).items[0]?.outcome.type).toBe(
      'hlc_flagged',
    );

    // highestSentCounter: a vv entry for us above what we have sent is a bad item.
    const vv = seal(A, 1n, OP.IDEA_CREATE, create('v'), {
      vv: [{ deviceId: B.id, counter: 4n }],
    });
    expect(processOps(input([vv], { highestSentCounter: 3n })).items[0]?.outcome).toMatchObject({
      type: 'consumed_bad_item',
      reason: 'vv_ahead',
    });
    expect(processOps(input([vv], { highestSentCounter: 4n })).items[0]?.outcome.type).toBe(
      'applied',
    );

    // knownOpTypes defaults to the data model's set: a data op applies, a type outside it is skipped.
    const unknown = seal(A, 1n, 0x0999, create('u'));
    expect(processOps(input([idea(A, 1n)])).items[0]?.outcome.type).toBe('applied');
    expect(processOps(input([unknown])).items[0]?.outcome.type).toBe('skipped_unknown_type');
    expect(KNOWN_OP_TYPES.has(0x0999)).toBe(false);

    // parseWire: the author is read from the header; a wire with no readable header has none.
    const r = processOps(input([idea(A, 1n), Uint8Array.of(1, 2, 3)]));
    expect(r.items.map((i) => i.device)).toEqual([A.hex, null]);
    expect(r.items[1]?.outcome).toEqual({ type: 'rejected', reason: 'malformed' });
  });

  it('applies an applied op to the model and records it with its exact wire', () => {
    const w = idea(A, 1n, 'Pho');
    const model = createState();
    const r = processOps(input([w], { model, nextOrder: 7 }));
    expect(r.items[0]?.outcome.type).toBe('applied');
    expect(ideaKeys(model)).toEqual([`${A.hex}:1`]);
    expect(model.ideas.get(`${A.hex}:1`)?.fields.get('name')?.value).toBe('Pho');
    expect(r.parts.appliedOps).toEqual([{ order: 7, device: A.hex, counter: 1n, wire: w }]);
    expect(r.parts.appliedOps[0]?.wire).not.toBe(w);
    expect(r.notices).toEqual([]);
    expect(r.receiver.applied[A.hex]).toBe(1n);
    // The serialized receiver round-trips to the returned state.
    expect(decodeReceiverState(r.parts.receiver).applied).toEqual(r.receiver.applied);
  });

  it('gap-drained and parked-retried ops (followUps) are applied to the model', () => {
    // Gap: A#2 arrives first, then A#1 drains it.
    const model = createState();
    const gap = processOps(input([idea(A, 2n, 'two'), idea(A, 1n, 'one')], { model }));
    expect(types(gap.items[0]!.followUps)).toEqual([]);
    expect(gap.items[0]?.outcome.type).toBe('gap');
    expect(gap.items[1]?.outcome.type).toBe('applied');
    expect(types(gap.items[1]!.followUps)).toEqual(['applied']);
    expect(ideaKeys(model)).toEqual([`${A.hex}:1`, `${A.hex}:2`]);
    expect(gap.openGaps).toEqual([]);
    // The log carries both, in the order the receiver applied them, with the buffered exact wire.
    expect(gap.parts.appliedOps.map((o) => [o.order, o.counter])).toEqual([
      [1, 1n],
      [2, 2n],
    ]);
    expect(gap.parts.appliedOps[1]?.wire).toEqual(idea(A, 2n, 'two'));

    // Parked: B's ops arrive before our device_add of B lands (we are the inviter, A).
    const dev = makeDeviceRecord({ slot: 1, signPk: B.pk, kemPk: new Uint8Array(1216) });
    const add = seal(A, 1n, 0x0001, encodeDeviceAdd(dev));
    const b1 = idea(B, 1n, 'b one');
    const b2 = idea(B, 2n, 'b two');
    const inviter = createReceiverState({
      coupleId,
      selfDeviceId: A.id,
      roster: [entry(A, 0)],
    });
    const model2 = createState();
    const parked = processOps(input([b1, b2, add], { receiver: inviter, model: model2 }));
    expect(types(parked.items.map((i) => i.outcome))).toEqual(['parked', 'parked', 'applied']);
    expect(types(parked.items[2]!.followUps)).toEqual(['applied', 'applied']);
    expect(ideaKeys(model2)).toEqual([`${B.hex}:1`, `${B.hex}:2`]);
    // device_add is logged but never JSON-decoded or sent to the model; no notice.
    expect(parked.notices).toEqual([]);
    expect(parked.parts.appliedOps.map((o) => o.wire)).toEqual([add, b1, b2]);
    expect(rosterOf(parked.receiver)(B.hex)).toBe(1);
  });

  it('hlc_flagged ops are applied to the model too', () => {
    const model = createState();
    const far = seal(A, 1n, OP.IDEA_CREATE, create('far'), { hlc: hlcAt(NOW + 48n * HOUR) });
    const r = processOps(input([far], { model, hlc: hlcAt(NOW - HOUR) }));
    expect(r.items[0]?.outcome.type).toBe('hlc_flagged');
    expect(ideaKeys(model)).toEqual([`${A.hex}:1`]);
    // The op keeps the author's hlc; our own clock does not adopt it.
    expect(model.ideas.get(`${A.hex}:1`)?.born?.at.hlc).toBe(hlcAt(NOW + 48n * HOUR));
    expect(r.hlc).toBe(hlcAt(NOW - HOUR));
    expect(r.parts.appliedOps).toHaveLength(1);
  });

  it('a data op is skipped without knownOpTypes and applied after the set widens (reapplyUnknown, not receiveOp)', () => {
    const w = idea(A, 1n, 'Later');
    const model = createState();
    const narrow = new Set<number>();
    const first = processOps(input([w], { model, knownOpTypes: narrow }));
    expect(first.items[0]?.outcome.type).toBe('skipped_unknown_type');
    expect(ideaKeys(model)).toEqual([]);
    // The counter is consumed and the wire is kept in the log for later.
    expect(first.receiver.applied[A.hex]).toBe(1n);
    expect(first.parts.appliedOps.map((o) => o.wire)).toEqual([w]);

    // Re-feeding through the receiver is a duplicate and applies nothing.
    const again = processOps(
      input([w], { receiver: first.receiver, model, knownOpTypes: KNOWN_OP_TYPES }),
    );
    expect(again.items[0]?.outcome.type).toBe('duplicate');
    expect(ideaKeys(model)).toEqual([]);

    // After the update widens the set, the stored wire is opened and applied directly.
    const r = reapplyUnknown({
      hlc: 0n,
      nowMs: NOW,
      receiver: first.receiver,
      model,
      coupleKey,
      knownOpTypes: KNOWN_OP_TYPES,
      ops: first.parts.appliedOps,
    });
    expect(r.results).toEqual([{ device: A.hex, counter: 1n, status: 'applied' }]);
    expect(ideaKeys(model)).toEqual([`${A.hex}:1`]);
    // Still narrow: nothing applies and the item is reported as still unknown.
    const model2 = createState();
    const still = reapplyUnknown({
      hlc: 0n,
      nowMs: NOW,
      receiver: first.receiver,
      model: model2,
      coupleKey,
      knownOpTypes: narrow,
      ops: first.parts.appliedOps,
    });
    expect(still.results[0]?.status).toBe('still_unknown');
    expect(ideaKeys(model2)).toEqual([]);
  });

  it('update_required and equivocation stop a stream and become notices', () => {
    // update_required: an unknown CRITICAL op stops A's stream and keeps the raw item.
    const crit = seal(A, 1n, OP.IDEA_CREATE, create('c'), { flags: 1 });
    const r = processOps(input([crit], { knownOpTypes: new Set() }));
    expect(r.items[0]?.outcome).toMatchObject({
      type: 'update_required',
      reason: 'unknown_critical_type',
    });
    // This layer adds no notice for a stop: the reducer raises it once the stop is committed.
    expect(r.notices).toEqual([]);
    const stopFx = viaReducer([crit], { knownOpTypes: new Set() }).effects;
    expect(stopFx).toContainEqual(
      expect.objectContaining({ type: 'notice', code: 'update_required', device: A.hex }),
    );
    expect(r.stopped).toEqual({ [A.hex]: 'unknown_critical_type' });
    expect(r.receiver.stopped[A.hex]?.raw).toEqual(crit);
    expect(r.parts.appliedOps).toEqual([]);

    // equivocation: the same counter with different ciphertext.
    const one = idea(A, 1n, 'one');
    const other = seal(A, 1n, OP.IDEA_CREATE, create('other'), { nonce: ramp(24, 99) });
    const e = processOps(input([one, other]));
    expect(e.items[1]?.outcome.type).toBe('equivocation');
    expect(e.notices).toEqual([]);
    expect(viaReducer([one, other]).effects).toContainEqual(
      expect.objectContaining({ type: 'notice', code: 'equivocation', device: A.hex }),
    );
    expect(e.stopped).toEqual({ [A.hex]: 'equivocation' });
    expect(stoppedOf(e.receiver)).toEqual(e.stopped);
  });

  it('resumeStopped clears an update stop after widening and applies the re-fed item', () => {
    const crit = seal(A, 1n, OP.IDEA_CREATE, create('c'), { flags: 1 });
    const model = createState();
    const stopped = processOps(input([crit], { model, knownOpTypes: new Set() }));
    expect(ideaKeys(model)).toEqual([]);

    const r = resumeAndApply({
      receiver: stopped.receiver,
      model,
      hlc: stopped.hlc,
      device: A.hex,
      coupleKey,
      nowMs: NOW,
      highestSentCounter: 10n,
      knownOpTypes: KNOWN_OP_TYPES,
      nextOrder: 5,
    });
    expect(r.outcome.type).toBe('applied');
    expect(r.stopped).toEqual({});
    expect(r.notices).toEqual([]);
    expect(ideaKeys(model)).toEqual([`${A.hex}:1`]);
    expect(r.parts.appliedOps).toEqual([{ order: 5, device: A.hex, counter: 1n, wire: crit }]);
    expect(r.receiver.applied[A.hex]).toBe(1n);
    expect(decodeReceiverState(r.parts.receiver).stopped).toEqual({});

    // Still not understood: the stop returns with a notice, nothing is applied.
    const model2 = createState();
    const again = resumeAndApply({
      receiver: stopped.receiver,
      model: model2,
      hlc: 0n,
      device: A.hex,
      coupleKey,
      nowMs: NOW,
      highestSentCounter: 10n,
      knownOpTypes: new Set(),
      nextOrder: 1,
    });
    expect(again.outcome.type).toBe('update_required');
    expect(again.stopped).toEqual({ [A.hex]: 'unknown_critical_type' });
    expect(again.notices).toEqual([]);
    expect(ideaKeys(model2)).toEqual([]);
  });

  it('invalid JSON payload is a notice and a consumed counter, never a throw', () => {
    const badJson = seal(A, 1n, OP.IDEA_CREATE, utf8ToBytes('{"kind": "eat", SECRET-TEXT'));
    const badUtf8 = seal(A, 2n, OP.IDEA_CREATE, Uint8Array.of(0x7b, 0xc3, 0x28, 0x7d));
    const good = idea(A, 3n, 'fine');
    const model = createState();
    const r = processOps(input([badJson, badUtf8, good], { model }));
    expect(r.items.map((i) => i.outcome.type)).toEqual(['applied', 'applied', 'applied']);
    expect(r.notices).toEqual([
      { code: 'bad_item', device: A.hex, counter: 1n, reason: 'payload_json' },
      { code: 'bad_item', device: A.hex, counter: 2n, reason: 'payload_utf8' },
    ]);
    // The notice never carries payload text.
    expect(
      JSON.stringify(r.notices, (_k, v: unknown) => (typeof v === 'bigint' ? 'n' : v)),
    ).not.toContain('SECRET');
    // The counters stay consumed and the next op applied.
    expect(r.receiver.applied[A.hex]).toBe(3n);
    expect(ideaKeys(model)).toEqual([`${A.hex}:3`]);
    // Replaying the same wires is a duplicate, so a hostile partner cannot make restarts loop.
    const replay = processOps(input([badJson], { receiver: r.receiver }));
    expect(replay.items[0]?.outcome.type).toBe('duplicate');
  });

  it('a payload failing the model validator is the same', () => {
    const bad = seal(A, 1n, OP.IDEA_CREATE, { kind: 'not a kind', fields: {} });
    const notObject = seal(A, 2n, OP.IDEA_EDIT, [1, 2, 3]);
    const model = createState();
    const before = canonicalState(model);
    const r = processOps(input([bad, notObject], { model }));
    expect(r.notices).toEqual([
      { code: 'bad_item', device: A.hex, counter: 1n, reason: 'payload_invalid' },
      { code: 'bad_item', device: A.hex, counter: 2n, reason: 'payload_invalid' },
    ]);
    expect(canonicalState(model)).toBe(before);
    expect(r.receiver.applied[A.hex]).toBe(2n);
    // The log keeps them: they were applied by the receiver and replay rejects them again.
    expect(r.parts.appliedOps).toHaveLength(2);
  });

  it('our own ops apply before our device_add lands', () => {
    // Joiner side: the roster holds only the inviter A; we are B and our device_add is not here yet.
    const joiner = createReceiverState({
      coupleId,
      selfDeviceId: B.id,
      roster: [entry(A, 0)],
    });
    const roster = rosterOf(joiner);
    expect(roster(B.hex)).toBe(1);
    expect(roster(A.hex)).toBe(0);

    // A local write of ours is applied through that roster; stored wires reapply the same way.
    const mine = idea(B, 1n, 'mine');
    const model = createState();
    const r = reapplyUnknown({
      hlc: 0n,
      nowMs: NOW,
      receiver: joiner,
      model,
      coupleKey,
      knownOpTypes: KNOWN_OP_TYPES,
      ops: [{ device: B.hex, counter: 1n, wire: mine }],
    });
    expect(r.results[0]?.status).toBe('applied');
    expect(model.ideas.get(`${B.hex}:1`)?.born?.by).toBe(1);

    // The inviter side: only our own entry is on the roster; the partner's slot is the other one.
    const inviter = createReceiverState({ coupleId, selfDeviceId: A.id, roster: [entry(A, 0)] });
    expect(rosterOf(inviter)(A.hex)).toBe(0);
    // With nothing on the roster we cannot know our slot.
    const empty = createReceiverState({ coupleId, selfDeviceId: A.id, roster: [] });
    expect(rosterOf(empty)(A.hex)).toBeUndefined();
  });

  it('every applied op feeds HlcClock.receive so a fast partner clock does not lose LWW', () => {
    // The partner's clock runs an hour fast (inside the 24 hour limit, so not flagged).
    const fast = hlcAt(NOW + HOUR, 5n);
    const w = seal(A, 1n, OP.IDEA_CREATE, create('fast'), { hlc: fast });
    const r = processOps(input([w], { hlc: hlcAt(NOW - 10n) }));
    expect(r.items[0]?.outcome.type).toBe('applied');
    expect(r.hlc).toBe(fast);
    // Our next stamp sorts after the partner's op, so an edit made now wins.
    const clock = new HlcClock(r.hlc);
    expect(clock.send(Number(NOW))).toBeGreaterThan(fast);
    // Without the observe step our stamp would have lost.
    expect(new HlcClock(hlcAt(NOW - 10n)).send(Number(NOW))).toBeLessThan(fast);
    expect(r.parts.hlc).toBe(fast);

    // A follow-up (drained) op feeds the clock too.
    const w2 = seal(A, 3n, OP.IDEA_CREATE, create('three'), { hlc: hlcAt(NOW + 2n * HOUR) });
    const w3 = seal(A, 2n, OP.IDEA_CREATE, create('two'));
    const drained = processOps(input([idea(A, 1n), w2, w3], { hlc: 0n }));
    expect(types(drained.items[2]!.followUps)).toEqual(['applied']);
    expect(drained.hlc).toBe(hlcAt(NOW + 2n * HOUR));
  });

  it('the result items list the dispatched seqs in order', () => {
    const items = [
      { seq: 10n, env: idea(A, 2n) },
      { seq: 11n, env: Uint8Array.of(9) },
      { seq: 14n, env: idea(A, 1n) },
    ];
    const r = processOps({ ...input([]), items });
    expect(r.items.map((i) => i.seq)).toEqual([10n, 11n, 14n]);
  });

  it('fits the sync client: ops_processed built from the result commits the batch', () => {
    let state: SyncClientState = initialSyncState();
    const send = (event: SyncEvent, at = 1_000_000n): SyncEffect[] => {
      const r = syncStep(state, event, at);
      state = r.state;
      return r.effects;
    };
    send({ type: 'start', coupleId, persisted: null });
    send({ type: 'connection_opened', conn: state.conn });
    send({
      type: 'ready',
      conn: state.conn,
      headSeq: 10n,
      yourLastCounter: 0n,
      expiresAtMs: 9_999_999n,
      partnerOnline: true,
    });
    const items = frame(idea(A, 1n), idea(A, 3n), idea(A, 2n));
    const fx = send({ type: 'ops', conn: state.conn, items });
    const dispatched = fx.find((e) => e.type === 'process_ops');
    expect(dispatched).toBeDefined();
    if (dispatched?.type !== 'process_ops') throw new Error('unreachable');

    const out = processOps(input([], { items: [...dispatched.items], nextOrder: 1 }));
    const fx2 = send({
      type: 'ops_processed',
      batchId: dispatched.batchId,
      items: out.items,
      parts: out.parts,
      stopped: out.stopped,
      openGaps: out.openGaps,
    });
    const commit = fx2.find((e) => e.type === 'commit');
    if (commit?.type !== 'commit') throw new Error('no commit');
    expect(commit.batch.appliedOps?.map((o) => o.counter)).toEqual([1n, 2n, 3n]);
    expect(commit.batch.receiver).toBe(out.parts.receiver);
    expect(commit.batch.since).toBe(3n);
  });

  it('inputs are not mutated', () => {
    const receiver = bothOnRoster();
    const first = processOps(input([idea(A, 2n), idea(A, 1n)], { receiver }));
    const wires = [idea(A, 1n), idea(A, 3n), idea(A, 2n)];
    const before = structuredClone(first.receiver);
    const copies = wires.map((w) => w.slice());
    const items = frame(...wires);
    const known = new Set(KNOWN_OP_TYPES);
    const key = coupleKey.slice();
    processOps(input([], { receiver: first.receiver, items, knownOpTypes: known }));
    expect(first.receiver).toEqual(before);
    expect(wires).toEqual(copies);
    expect(known).toEqual(KNOWN_OP_TYPES);
    expect(coupleKey).toEqual(key);

    // The new state is a different object; the input state still resolves the same way.
    const direct = receiveOp(first.receiver, idea(A, 3n), {
      coupleKey,
      nowMs: NOW,
      highestSentCounter: 10n,
      knownOpTypes: KNOWN_OP_TYPES,
    });
    const via = processOps(input([idea(A, 3n)], { receiver: first.receiver }));
    expect(via.receiver).toEqual(direct.state);
    expect(via.receiver).not.toBe(first.receiver);
    expect(openGapsOf(via.receiver)).toEqual([]);
  });

  it('reports open gaps from the new receiver state', () => {
    const r = processOps(input([idea(A, 3n)]));
    expect(r.openGaps).toEqual([A.hex]);
    expect(openGapsOf(r.receiver)).toEqual([A.hex]);
  });

  it('consumed_bad_item adds no notice here: the reducer raises bad_item from the outcome', () => {
    const r = processOps(input([idea(A, 1n)], { coupleKey: wrongKey }));
    expect(r.notices).toEqual([]);
    const fx = viaReducer([idea(A, 1n)], { coupleKey: wrongKey }).effects;
    expect(fx).toContainEqual(
      expect.objectContaining({ type: 'notice', code: 'bad_item', device: A.hex }),
    );
  });
});

describe('reapplyUnknown', () => {
  it('a reapplied unknown op feeds the HLC clock', () => {
    // A future-version op from a partner whose clock runs an hour fast is skipped, then applied.
    const fast = hlcAt(NOW + HOUR, 7n);
    const w = seal(A, 1n, OP.IDEA_CREATE, create('fast'), { hlc: fast });
    const first = processOps(input([w], { knownOpTypes: new Set() }));
    expect(first.items[0]?.outcome.type).toBe('skipped_unknown_type');
    const own = hlcAt(NOW - 10n);
    const r = reapplyUnknown({
      receiver: first.receiver,
      model: createState(),
      hlc: own,
      nowMs: NOW,
      coupleKey,
      knownOpTypes: KNOWN_OP_TYPES,
      ops: first.parts.appliedOps,
    });
    expect(r.results[0]?.status).toBe('applied');
    expect(r.hlc).toBe(fast);
    expect(new HlcClock(r.hlc).send(Number(NOW))).toBeGreaterThan(fast);

    // Not yet known: the clock is left alone. A too-far-ahead hlc is not adopted.
    const still = reapplyUnknown({
      receiver: first.receiver,
      model: createState(),
      hlc: own,
      nowMs: NOW,
      coupleKey,
      knownOpTypes: new Set(),
      ops: first.parts.appliedOps,
    });
    expect(still.hlc).toBe(own);
    const far = seal(A, 1n, OP.IDEA_CREATE, create('far'), { hlc: hlcAt(NOW + 48n * HOUR) });
    const flagged = reapplyUnknown({
      receiver: first.receiver,
      model: createState(),
      hlc: own,
      nowMs: NOW,
      coupleKey,
      ops: [{ device: A.hex, counter: 1n, wire: far }],
    });
    expect(flagged.results[0]?.status).toBe('applied');
    expect(flagged.hlc).toBe(own);
  });

  it('reports unreadable stored wires instead of throwing', () => {
    const r = reapplyUnknown({
      hlc: 0n,
      nowMs: NOW,
      receiver: bothOnRoster(),
      model: createState(),
      coupleKey,
      knownOpTypes: KNOWN_OP_TYPES,
      ops: [
        { device: A.hex, counter: 1n, wire: Uint8Array.of(1, 2) },
        { device: A.hex, counter: 2n, wire: idea(A, 2n) },
        { device: B.hex, counter: 9n, wire: idea(A, 1n) },
      ],
    });
    expect(r.results.map((x) => x.status)).toEqual(['unreadable', 'applied', 'unreadable']);
  });

  it('never applies device_add and reports a payload the model refuses as a notice', () => {
    const dev = makeDeviceRecord({ slot: 1, signPk: B.pk, kemPk: new Uint8Array(1216) });
    const add = seal(A, 1n, 0x0001, encodeDeviceAdd(dev));
    const bad = seal(A, 2n, OP.IDEA_CREATE, { kind: 'zzz', fields: {} });
    const model = createState();
    const r = reapplyUnknown({
      hlc: 0n,
      nowMs: NOW,
      receiver: bothOnRoster(),
      model,
      coupleKey,
      knownOpTypes: KNOWN_OP_TYPES,
      ops: [
        { device: A.hex, counter: 1n, wire: add },
        { device: A.hex, counter: 2n, wire: bad },
      ],
    });
    expect(r.results.map((x) => x.status)).toEqual(['skipped_system', 'rejected']);
    expect(r.notices).toEqual([
      { code: 'bad_item', device: A.hex, counter: 2n, reason: 'payload_invalid' },
    ]);
    expect(model.ideas.size).toBe(0);
  });
});

describe('assertNever', () => {
  it('only accepts a value the compiler has narrowed to never, and throws if one arrives', () => {
    // The outcome switch in receive-path.ts ends in assertNever(o): a new ReceiveOutcome kind
    // makes that call a type error. This line pins the guard's own signature.
    const outcome = { type: 'duplicate', device: A.hex, counter: 1n } as ReceiveOutcome;
    // @ts-expect-error a ReceiveOutcome is not never
    expect(() => assertNever(outcome)).toThrow('unhandled');
  });
});
