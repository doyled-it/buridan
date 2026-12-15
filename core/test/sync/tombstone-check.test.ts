import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it, vi } from 'vitest';
import { deviceIdOf } from '../../src/sync/kdf';
import { sigLeaveInput } from '../../src/sync/layouts';
import type { RosterEntry } from '../../src/sync/layouts';
import type { SyncCloseReason, SyncConnection, SyncFrame } from '../../src/sync/ports';
import { TOMBSTONE_SKEW_MS, withTombstoneCheck } from '../../src/sync/tombstone';
import type { Tombstone, TombstoneReason } from '../../src/sync/tombstone';
import { FakeSyncConnection, FakeSyncTransport } from './fakes';

const seed = (n: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + n) & 255);
const ramp = (n: number, start: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

type Who = { sk: Uint8Array; pk: Uint8Array; id: Uint8Array };
function who(n: number): Who {
  const sk = seed(n);
  const pk = ed25519.getPublicKey(sk);
  return { sk, pk, id: deviceIdOf(pk) };
}

const A = who(1);
const B = who(2);
const COUPLE = ramp(16, 10);
const OTHER_COUPLE = ramp(16, 200);
const NOW = 1_800_000_000_000n;
const DELETED_AT = NOW - 1_000n;
const DEVICE = ramp(16, 77);

const entry = (w: Who, slot: 0 | 1): RosterEntry => ({
  dr: { slot, deviceId: w.id, signPk: w.pk, kemPk: new Uint8Array(1216) },
  status: 0,
  finalCounter: 0n,
  authority: slot === 0 ? 0 : 1,
});
const ROSTER = [entry(A, 0), entry(B, 1)];

function sign(w: Who, coupleId: Uint8Array, deletedAtMs: bigint): Tombstone {
  return {
    coupleId,
    deletedAtMs,
    deviceId: w.id,
    leaveSig: ed25519.sign(sigLeaveInput(coupleId, deletedAtMs), w.sk),
  };
}

const genuine = (): Tombstone => sign(A, COUPLE, DELETED_AT);

type Ended = { deletedAtMs: bigint; byDevice: Uint8Array };

type Setup = {
  roster?: () => Promise<RosterEntry[] | null>;
  fetch?: () => Promise<Tombstone | null>;
};

function setup(s: Setup = {}) {
  const inner = new FakeSyncTransport();
  const ended: Ended[] = [];
  const unverified: TombstoneReason[] = [];
  const log = { loads: 0, fetches: 0 };
  const wrapped = withTombstoneCheck(inner, {
    loadRoster: (): Promise<RosterEntry[] | null> => {
      log.loads += 1;
      return s.roster ? s.roster() : Promise.resolve(ROSTER);
    },
    fetchTombstone: (): Promise<Tombstone | null> => {
      log.fetches += 1;
      return s.fetch ? s.fetch() : Promise.resolve(genuine());
    },
    clock: { now: () => NOW },
    onEnded: (t) => ended.push(t),
    onUnverified: (r) => unverified.push(r),
  });
  return { inner, wrapped, ended, unverified, log };
}

const OPEN = { coupleId: COUPLE, deviceId: DEVICE, since: 0n };

async function collect(conn: SyncConnection): Promise<SyncFrame[]> {
  const out: SyncFrame[] = [];
  for await (const f of conn.frames) out.push(f);
  return out;
}

async function openOk(w: ReturnType<typeof setup>['wrapped']): Promise<SyncConnection> {
  const r = await w.open(OPEN);
  if (!r.ok) throw new Error('open refused');
  return r.connection;
}

const GONE: SyncCloseReason = { kind: 'gone' };
const NOT_FOUND: SyncCloseReason = { kind: 'not_found' };

/** The three places a gone can surface. Each returns what the client would see. */
const PLACES: Array<{
  name: string;
  run(s: ReturnType<typeof setup>): Promise<unknown>;
  verified: unknown;
  substitute: unknown;
}> = [
  {
    name: 'open returning gone',
    async run(s) {
      s.inner.refuseNext(GONE);
      return await s.wrapped.open(OPEN);
    },
    verified: { ok: false, reason: GONE },
    substitute: { ok: false, reason: NOT_FOUND },
  },
  {
    name: 'a closed gone frame',
    async run(s) {
      const conn = await openOk(s.wrapped);
      s.inner.connections[0]!.fail(GONE);
      return await collect(conn);
    },
    verified: [{ t: 'closed', reason: GONE }],
    substitute: [{ t: 'closed', reason: NOT_FOUND }],
  },
  {
    name: 'a space_deleted frame',
    async run(s) {
      const conn = await openOk(s.wrapped);
      const raw = s.inner.connections[0]!;
      raw.push({ t: 'space_deleted', deletedAtMs: DELETED_AT });
      raw.fail({ kind: 'ended' });
      return await collect(conn);
    },
    verified: [
      { t: 'space_deleted', deletedAtMs: DELETED_AT },
      { t: 'closed', reason: { kind: 'ended' } },
    ],
    substitute: [{ t: 'closed', reason: NOT_FOUND }],
  },
];

describe.each(PLACES)('withTombstoneCheck, $name', (place) => {
  it('a verified tombstone fires onEnded once and passes gone through', async () => {
    const s = setup();
    expect(await place.run(s)).toEqual(place.verified);
    expect(s.ended).toHaveLength(1);
    expect(s.ended[0]!.deletedAtMs).toBe(DELETED_AT);
    expect(s.ended[0]!.byDevice).toEqual(A.id);
    expect(s.unverified).toEqual([]);
  });

  const failures: Array<{ name: string; setup: Setup; reasons: TombstoneReason[] }> = [
    {
      name: 'a bad signature',
      setup: {
        fetch: () => Promise.resolve({ ...genuine(), leaveSig: new Uint8Array(64).fill(7) }),
      },
      reasons: ['bad_signature'],
    },
    {
      name: 'a signature by an unknown device',
      setup: { fetch: () => Promise.resolve(sign(who(9), COUPLE, DELETED_AT)) },
      reasons: ['unknown_device'],
    },
    {
      name: 'another couple',
      setup: { fetch: () => Promise.resolve(sign(A, OTHER_COUPLE, DELETED_AT)) },
      reasons: ['wrong_couple'],
    },
    {
      name: 'a malformed tombstone',
      setup: { fetch: () => Promise.resolve({ ...genuine(), leaveSig: new Uint8Array(3) }) },
      reasons: ['malformed'],
    },
    {
      name: 'a future date',
      setup: {
        fetch: () => Promise.resolve(sign(A, COUPLE, NOW + TOMBSTONE_SKEW_MS + 1n)),
      },
      reasons: ['from_the_future'],
    },
    { name: 'a failed fetch', setup: { fetch: () => Promise.resolve(null) }, reasons: [] },
    {
      name: 'a fetch that throws',
      setup: { fetch: () => Promise.reject(new Error('secret-looking text')) },
      reasons: [],
    },
    { name: 'a missing roster', setup: { roster: () => Promise.resolve(null) }, reasons: [] },
    {
      name: 'a roster load that throws',
      setup: { roster: () => Promise.reject(new Error('disk')) },
      reasons: [],
    },
  ];

  it.each(failures)('never passes gone and substitutes closed not_found for $name', async (f) => {
    const s = setup(f.setup);
    expect(await place.run(s)).toEqual(place.substitute);
    expect(s.ended).toEqual([]);
    // onUnverified only for a fetched tombstone that failed verification.
    expect(s.unverified).toEqual(f.reasons);
  });
});

describe('withTombstoneCheck, details', () => {
  it('a space_deleted frame is replaced by closed not_found when unverified and the connection stays closed', async () => {
    const s = setup({ fetch: () => Promise.resolve(null) });
    const conn = await openOk(s.wrapped);
    const raw = s.inner.connections[0]!;
    raw.push({ t: 'space_deleted', deletedAtMs: DELETED_AT });
    // Frames behind the held one are never delivered once the stream ended.
    raw.push({ t: 'hint', tsMs: 1n });
    expect(await collect(conn)).toEqual([{ t: 'closed', reason: NOT_FOUND }]);
    expect(raw.closedByClient).toBe(true);
    conn.put('late', new Uint8Array([1]));
    expect(raw.puts).toEqual([]);
  });

  it('holds the frame while the tombstone is fetched and keeps the order of later frames', async () => {
    let release: (t: Tombstone) => void = () => {};
    const s = setup({ fetch: () => new Promise<Tombstone>((r) => (release = r)) });
    const conn = await openOk(s.wrapped);
    const raw = s.inner.connections[0]!;
    raw.push({ t: 'space_deleted', deletedAtMs: DELETED_AT }, { t: 'caught_up', headSeq: 3n });
    raw.fail({ kind: 'ended' });
    const seen = collect(conn);
    await vi.waitFor(() => expect(s.log.fetches).toBe(1));
    release(genuine());
    expect((await seen).map((f) => f.t)).toEqual(['space_deleted', 'caught_up', 'closed']);
  });

  it('onEnded fires at most once per wrapper across reconnects', async () => {
    const s = setup();
    s.inner.refuseNext(GONE);
    s.inner.refuseNext(GONE);
    expect(await s.wrapped.open(OPEN)).toEqual({ ok: false, reason: GONE });
    expect(await s.wrapped.open(OPEN)).toEqual({ ok: false, reason: GONE });
    const conn = await openOk(s.wrapped);
    s.inner.connections[0]!.fail(GONE);
    expect(await collect(conn)).toEqual([{ t: 'closed', reason: GONE }]);
    expect(s.ended).toHaveLength(1);
  });

  it('concurrent checks still fire onEnded once', async () => {
    const s = setup();
    s.inner.refuseNext(GONE);
    await Promise.all([
      s.wrapped.open(OPEN),
      s.wrapped.checkNow(COUPLE),
      s.wrapped.checkNow(COUPLE),
    ]);
    expect(s.ended).toHaveLength(1);
  });

  it('a callback that throws never reaches the caller', async () => {
    const inner = new FakeSyncTransport();
    const w = withTombstoneCheck(inner, {
      loadRoster: () => Promise.resolve(ROSTER),
      fetchTombstone: () => Promise.resolve(genuine()),
      clock: { now: () => NOW },
      onEnded: () => {
        throw new Error('boom');
      },
      onUnverified: () => {
        throw new Error('boom');
      },
    });
    inner.refuseNext(GONE);
    expect(await w.open(OPEN)).toEqual({ ok: false, reason: GONE });
    const bad = withTombstoneCheck(inner, {
      loadRoster: () => Promise.resolve(ROSTER),
      fetchTombstone: () => Promise.resolve(null),
      clock: {
        now: () => {
          throw new Error('clock');
        },
      },
      onEnded: () => {},
      onUnverified: () => {
        throw new Error('boom');
      },
    });
    inner.refuseNext(GONE);
    expect(await bad.open(OPEN)).toEqual({ ok: false, reason: NOT_FOUND });
    await expect(bad.checkNow(COUPLE)).resolves.toBeUndefined();
  });

  it('errors carry no tombstone bytes, keys or signatures', async () => {
    const s = setup({ fetch: () => Promise.reject(new Error('x')) });
    s.inner.refuseNext(GONE);
    const r = await s.wrapped.open(OPEN);
    expect(JSON.stringify(r)).toBe('{"ok":false,"reason":{"kind":"not_found"}}');
  });

  it('passes everything else to the inner transport untouched', async () => {
    const s = setup();
    const conn = await openOk(s.wrapped);
    const raw: FakeSyncConnection = s.inner.connections[0]!;
    expect(s.inner.opens).toEqual([OPEN]);
    expect(conn.challenge).toBe(raw.challenge);
    conn.hello({ proto: 1, epoch: 2, sig: new Uint8Array([9]) });
    conn.put('p1', new Uint8Array([1, 2]));
    conn.hint();
    expect(raw.hellos).toEqual([{ proto: 1, epoch: 2, sig: new Uint8Array([9]) }]);
    expect(raw.puts).toEqual([{ id: 'p1', wire: new Uint8Array([1, 2]) }]);
    expect(raw.hints).toBe(1);
    const frames: SyncFrame[] = [
      { t: 'ready', headSeq: 1n, yourLastCounter: 0n, expiresAtMs: 5n, partnerOnline: true },
      { t: 'ops', items: [{ seq: 1n, env: new Uint8Array([4]) }] },
      { t: 'ack', id: 'p1', seq: 1n },
      { t: 'hint', tsMs: 2n },
    ];
    raw.push(...frames);
    raw.fail({ kind: 'rate_limited', retryAfterMs: 5 });
    expect(await collect(conn)).toEqual([
      ...frames,
      { t: 'closed', reason: { kind: 'rate_limited', retryAfterMs: 5 } },
    ]);
    expect(s.log).toEqual({ loads: 0, fetches: 0 });
    // Other refusals pass through without a fetch.
    s.inner.refuseNext({ kind: 'network' });
    expect(await s.wrapped.open(OPEN)).toEqual({ ok: false, reason: { kind: 'network' } });
    s.inner.refuseNext(NOT_FOUND);
    expect(await s.wrapped.open(OPEN)).toEqual({ ok: false, reason: NOT_FOUND });
    expect(s.log).toEqual({ loads: 0, fetches: 0 });
  });

  it('close() by the client ends the stream with no closed frame', async () => {
    const s = setup();
    const conn = await openOk(s.wrapped);
    conn.close();
    expect(s.inner.connections[0]!.closedByClient).toBe(true);
    expect(await collect(conn)).toEqual([]);
  });
});

describe('withTombstoneCheck, checkNow', () => {
  it('a verified tombstone fires onEnded and ends the connection with closed gone', async () => {
    const s = setup();
    const conn = await openOk(s.wrapped);
    const raw = s.inner.connections[0]!;
    const seen = collect(conn);
    await s.wrapped.checkNow(COUPLE);
    expect(await seen).toEqual([{ t: 'closed', reason: GONE }]);
    expect(raw.closedByClient).toBe(true);
    expect(s.ended).toHaveLength(1);
    expect(s.unverified).toEqual([]);
  });

  it('a verified tombstone fires onEnded once even with a gone seen later', async () => {
    const s = setup();
    await s.wrapped.checkNow(COUPLE);
    s.inner.refuseNext(GONE);
    expect(await s.wrapped.open(OPEN)).toEqual({ ok: false, reason: GONE });
    await s.wrapped.checkNow(COUPLE);
    expect(s.ended).toHaveLength(1);
  });

  it('an unverified tombstone fires onUnverified and changes nothing else', async () => {
    const s = setup({
      fetch: () => Promise.resolve(sign(A, COUPLE, NOW + TOMBSTONE_SKEW_MS + 1n)),
    });
    const conn = await openOk(s.wrapped);
    const raw = s.inner.connections[0]!;
    await s.wrapped.checkNow(COUPLE);
    expect(s.unverified).toEqual(['from_the_future']);
    expect(s.ended).toEqual([]);
    expect(raw.closedByClient).toBe(false);
    conn.put('p', new Uint8Array([1]));
    expect(raw.puts).toHaveLength(1);
    raw.push({ t: 'ack', id: 'p', seq: 1n });
    raw.fail({ kind: 'network' });
    expect(await collect(conn)).toEqual([
      { t: 'ack', id: 'p', seq: 1n },
      { t: 'closed', reason: { kind: 'network' } },
    ]);
  });

  it.each([
    ['a failed fetch', { fetch: () => Promise.resolve(null) }],
    ['a fetch that throws', { fetch: () => Promise.reject(new Error('net')) }],
    ['a missing roster', { roster: () => Promise.resolve(null) }],
  ] as Array<[string, Setup]>)('is silent for %s', async (_name, cfg) => {
    const s = setup(cfg);
    const conn = await openOk(s.wrapped);
    const raw = s.inner.connections[0]!;
    await expect(s.wrapped.checkNow(COUPLE)).resolves.toBeUndefined();
    expect(s.ended).toEqual([]);
    expect(s.unverified).toEqual([]);
    expect(raw.closedByClient).toBe(false);
    raw.fail({ kind: 'network' });
    expect(await collect(conn)).toEqual([{ t: 'closed', reason: { kind: 'network' } }]);
  });
});
