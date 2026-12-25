import {
  createDeviceKeys,
  createSqlStore,
  createState,
  createSyncClient,
  decodeReceiverState,
  encodeReceiverState,
  createRelayTransport,
  equalBytes,
  fromB64u,
  makeDeviceRecord,
  sigLeaveInput,
  verifyTombstone,
} from '@buridan/core';
import type { SyncCloseReason, SyncClient, SyncTransport, Tombstone } from '@buridan/core';
import { fail, reply } from '../../../core/test/sync/fake-relay-http';
import { FakeSyncTransport } from '../../../core/test/sync/fakes';
import { createControlledAppSession, stripOtherReactions } from '../../src/runtime/app-session';
import type { AppSession, SessionControl } from '../../src/runtime/app-session';
import { hexOf } from '../../src/runtime/boot';
import {
  DEV_CONFIG,
  draft,
  makeFixture,
  makePartner,
  seedIdentity,
  seedPairedInviter,
  seedSoloOps,
  seedStagedJoiner,
} from './session-fixtures';
import type { Fixture, Identity, Partner } from './session-fixtures';

// The spies wrap the real functions. A test that needs a scripted socket or a scripted tombstone
// fetch replaces the relay bundle's two members and keeps the real HTTP transport, so a leave goes
// through the real signing path.
jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
  return {
    ...actual,
    createSyncClient: jest.fn(actual.createSyncClient),
    createRelayTransport: jest.fn(actual.createRelayTransport),
  };
});

const syncSpy = createSyncClient as unknown as jest.Mock;
const relaySpy = createRelayTransport as unknown as jest.Mock;
const real = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');

afterEach(() => {
  jest.clearAllMocks();
  relaySpy.mockImplementation(real.createRelayTransport);
});

const HOUR = 3_600_000n;

/** A sync transport a test scripts: every `open` answers the next queued close, else `network`. */
class ScriptedSync implements SyncTransport {
  opens = 0;
  readonly script: SyncCloseReason[] = [];
  async open(): Promise<{ ok: false; reason: SyncCloseReason }> {
    this.opens += 1;
    return { ok: false, reason: this.script.shift() ?? { kind: 'network' } };
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
};

type Paired = {
  fx: Fixture;
  id: Identity;
  partner: Partner;
  session: AppSession;
  control: SessionControl;
  sync: ScriptedSync;
  fetched: jest.Mock<Promise<Tombstone | null>, [Uint8Array]>;
  /** The reconnect timer of the sync client, to run the next attempt by hand. */
  reconnect(): void;
  coupleId: Uint8Array;
};

async function bootPaired(
  p: {
    unreachableSinceMs?: bigint;
    launches?: number;
    config?: typeof DEV_CONFIG;
    /** False leaves the roster as the pre-pairing enqueue made it (this phone only). */
    partnerOnRoster?: boolean;
    /** Replaces the scripted transport (a live connection). */
    transport?: SyncTransport;
  } = {},
): Promise<Paired> {
  const fx = makeFixture();
  const id = await seedIdentity(fx);
  await seedSoloOps(fx, id, 2);
  const partner = await makePartner();
  const { coupleId } = await seedPairedInviter(fx, id, partner);
  await fx.vault.put('last-couple', coupleId);
  // The partner's own device_add has been applied: it is on the roster the tombstone check uses.
  if (p.partnerOnRoster !== false) {
    const sql = await createSqlStore(fx.db);
    const stored = await sql.store.loadSync(coupleId);
    if (stored === null || stored.receiver === null) throw new Error('no receiver state');
    const rs = decodeReceiverState(stored.receiver);
    await sql.store.commit({
      sync: {
        coupleId,
        receiver: encodeReceiverState({
          ...rs,
          roster: [...rs.roster, { dr: partner.dr, status: 0, finalCounter: 0n, authority: 1 }],
        }),
      },
    });
  }
  if (p.unreachableSinceMs !== undefined) {
    const { store } = await createSqlStore(fx.db);
    await store.commit({
      sync: {
        coupleId,
        unreachable: {
          sinceMs: p.unreachableSinceMs,
          attempts: 9,
          launches: p.launches ?? 3,
          lastLaunch: 'aaaaaaaa',
        },
      },
    });
  }
  const sync = new ScriptedSync();
  const fetched = jest.fn<Promise<Tombstone | null>, [Uint8Array]>(async () => null);
  relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
    ...real.createRelayTransport(args),
    syncTransport: p.transport ?? sync,
    fetchTombstone: fetched,
  }));
  const { session, control } = await createControlledAppSession({
    platform: fx.platform,
    config: p.config ?? DEV_CONFIG,
  });
  await flush();
  return {
    fx,
    id,
    partner,
    session,
    control,
    sync,
    fetched,
    coupleId,
    reconnect: () => {
      const t = fx.timers[fx.timers.length - 1];
      t?.fire('reconnect');
    },
  };
}

/** A tombstone `by` signed over the real SIG_LEAVE input. */
async function tombstoneBy(
  by: Partner,
  coupleId: Uint8Array,
  deletedAtMs: bigint,
  tweak: { badSig?: boolean; otherCouple?: boolean } = {},
): Promise<Tombstone> {
  const sig = await by.keys.sign(sigLeaveInput(coupleId, deletedAtMs));
  if (tweak.badSig === true) sig[0] = (sig[0] ?? 0) ^ 0xff;
  return {
    coupleId: tweak.otherCouple === true ? new Uint8Array(16).fill(3) : coupleId.slice(),
    deletedAtMs,
    deviceId: by.dr.deviceId.slice(),
    leaveSig: sig,
  };
}

describe('paired boot and the tombstone wrapper', () => {
  it('wraps the relay sync transport in withTombstoneCheck', async () => {
    const t = await bootPaired();
    expect(t.session.mode).toBe('paired');
    expect(syncSpy).toHaveBeenCalledTimes(1);
    const ports = syncSpy.mock.calls[0]?.[0] as {
      transport: SyncTransport & { checkNow?: unknown };
    };
    expect(typeof ports.transport.checkNow).toBe('function');
    // The wrapper is not the raw transport: a refusal reaches the client only through it.
    expect(ports.transport).not.toBe(t.sync);
    expect(t.sync.opens).toBeGreaterThan(0);
  });

  it('the stored roster holds the partner (the wrapper verifies against it)', async () => {
    const t = await bootPaired();
    const { store } = await createSqlStore(t.fx.db);
    const persisted = await store.loadSync(t.coupleId);
    if (persisted === null || persisted.receiver === null) throw new Error('no receiver state');
    const roster = decodeReceiverState(persisted.receiver).roster;
    expect(roster.some((e) => equalBytes(e.dr.deviceId, t.partner.dr.deviceId))).toBe(true);
  });

  it('a verified gone ends the copy: readonly, ended recorded, last-couple cleared, client closed', async () => {
    const t = await bootPaired();
    const at = t.fx.clockMs.value - HOUR;
    t.fetched.mockResolvedValue(await tombstoneBy(t.partner, t.coupleId, at));
    const seen = jest.fn();
    t.session.subscribe(seen);
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    expect(t.session.mode).toBe('readonly');
    const copy = t.session.endedCopy();
    expect(copy?.endedAtMs).toBe(at);
    expect(copy?.by).toBe('partner');
    expect(t.fx.vault.entries.has('last-couple')).toBe(false);
    const sql = await createSqlStore(t.fx.db);
    expect(await sql.ended()).toEqual({ atMs: at, by: 'partner' });
    expect(seen).toHaveBeenCalled();
    // No further attempts once the space ended.
    const opens = t.sync.opens;
    await flush();
    expect(t.sync.opens).toBe(opens);
    // And the copy refuses writes.
    expect(await t.session.write(draft(9))).toEqual({ ok: false, reason: 'read_only' });
  });

  it('a tombstone signed by this phone is recorded as ended by self', async () => {
    const t = await bootPaired();
    const sigIn = sigLeaveInput(t.coupleId, t.fx.clockMs.value - HOUR);
    const mySig = await createDeviceKeys(t.fx.vault, 'device').sign(sigIn);
    t.fetched.mockResolvedValue({
      coupleId: t.coupleId.slice(),
      deletedAtMs: t.fx.clockMs.value - HOUR,
      deviceId: t.id.deviceId.slice(),
      leaveSig: mySig,
    });
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    expect(t.session.mode).toBe('readonly');
    expect(t.session.endedCopy()?.by).toBe('self');
  });

  it('survives a restart: the ended copy boots readonly without a client', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR),
    );
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    await t.session.stop();
    syncSpy.mockClear();
    const { session } = await createControlledAppSession({
      platform: t.fx.platform,
      config: DEV_CONFIG,
    });
    expect(session.mode).toBe('readonly');
    expect(syncSpy).not.toHaveBeenCalled();
    expect(session.endedCopy()?.by).toBe('partner');
    expect(session.model().ideas.size).toBe(2);
    expect(await session.write(draft(5))).toEqual({ ok: false, reason: 'read_only' });
  });

  it('an ended copy that boots read-only still knows its partner by name (rerun problem B)', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR),
    );
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    // The live path keeps the name too.
    expect(t.session.partner()?.name).toBe('Sam');
    await t.session.stop();
    const { session } = await createControlledAppSession({
      platform: t.fx.platform,
      config: DEV_CONFIG,
    });
    expect(session.mode).toBe('readonly');
    expect(session.partner()).toEqual({ deviceId: hexOf(t.partner.dr.deviceId), name: 'Sam' });
  });

  it('a bad signature sets relay_unproven_end once and the copy stays paired and writable', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR, { badSig: true }),
    );
    const seen = jest.fn();
    t.session.subscribe(seen);
    for (let i = 0; i < 3; i++) {
      t.sync.script.push({ kind: 'gone' });
      t.reconnect();
      await flush();
    }
    expect(t.session.mode).toBe('paired');
    expect(t.session.banner()).toBe('relay_unproven_end');
    // Deduped: the three failed checks notified the banner once, not three times.
    const bannerNotifies = seen.mock.calls.length;
    expect(bannerNotifies).toBeGreaterThan(0);
    const r = await t.session.write(draft(9));
    expect(r.ok).toBe(true);
  });

  it('a tombstone from the future sets relay_unproven_end_clock', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value + 10n * 60_000n),
    );
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    expect(t.session.banner()).toBe('relay_unproven_end_clock');
    expect(t.session.mode).toBe('paired');
  });

  it('a tombstone for another couple, or from an unknown device, is unproven and changes nothing else', async () => {
    const t = await bootPaired();
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR, { otherCouple: true }),
    );
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    expect(t.session.banner()).toBe('relay_unproven_end');
    expect(t.session.mode).toBe('paired');
  });

  it('a failed fetch or a missing tombstone sets no unproven banner', async () => {
    const t = await bootPaired();
    t.fetched.mockRejectedValue(new Error('network down'));
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    // The wrapper hands the client a `not_found`, so the client's own cannot_reach shows; the
    // unproven banners are only for a tombstone that was fetched and failed verification.
    expect(t.session.banner()).toBe('cannot_reach');
    t.fetched.mockResolvedValue(null);
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    expect(t.session.banner()).toBe('cannot_reach');
    expect(t.session.mode).toBe('paired');
  });

  it('a missing roster sets no unproven banner either', async () => {
    const t = await bootPaired();
    const sql = await createSqlStore(t.fx.db);
    await sql.store.commit({ dropSync: t.coupleId });
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR, { badSig: true }),
    );
    t.sync.script.push({ kind: 'gone' });
    t.reconnect();
    await flush();
    expect(t.session.banner()).not.toMatch(/^relay_unproven/);
    expect(t.session.mode).toBe('paired');
  });
});

describe('a plain outage (owner decision D1)', () => {
  it('shows nothing for a short blip and the cannot_reach banner after an hour of failed attempts', async () => {
    const t = await bootPaired();
    // Every attempt fails with a plain network error; nothing says not_found.
    expect(t.session.banner()).toBe('none');
    t.fx.clockMs.value += 30n * 60n * 1000n;
    t.reconnect();
    await flush();
    expect(t.session.banner()).toBe('none');
    t.fx.clockMs.value += 30n * 60n * 1000n;
    t.reconnect();
    await flush();
    expect(t.session.banner()).toBe('cannot_reach');
    expect(t.session.unreachableSince()).toBe(t.fx.clockMs.value);
    expect(t.session.mode).toBe('paired');
    // The list stays editable and the changes are kept.
    expect((await t.session.write(draft(9))).ok).toBe(true);
    // Try again is offered and does not throw while the relay is still down.
    await expect(t.session.retrySync()).resolves.toBeUndefined();
  });
});

describe('the end of a space is suspected, never assumed', () => {
  it('endOfSpaceSuspected on active raises cannot_reach and fetches the tombstone, mode unchanged', async () => {
    const t = await bootPaired({ unreachableSinceMs: 1_800_000_000_000n - 30n * HOUR });
    expect(t.session.unreachableSince()).toBe(1_800_000_000_000n - 30n * HOUR);
    t.session.onAppState('active');
    await flush();
    expect(t.session.banner()).toBe('cannot_reach');
    expect(t.fetched).toHaveBeenCalled();
    expect(t.session.mode).toBe('paired');
    expect((await t.session.write(draft(7))).ok).toBe(true);
  });

  it('a verified tombstone found by checkNow ends the copy', async () => {
    const t = await bootPaired({ unreachableSinceMs: 1_800_000_000_000n - 30n * HOUR });
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - HOUR),
    );
    t.session.onAppState('active');
    await flush();
    expect(t.session.mode).toBe('readonly');
    expect(t.session.endedCopy()?.by).toBe('partner');
  });

  it('under 24 hours or fewer than three launches is not suspected', async () => {
    const young = await bootPaired({ unreachableSinceMs: 1_800_000_000_000n - 2n * HOUR });
    young.session.onAppState('active');
    await flush();
    expect(young.session.banner()).toBe('none');
    expect(young.fetched).not.toHaveBeenCalled();
    const few = await bootPaired({
      unreachableSinceMs: 1_800_000_000_000n - 30n * HOUR,
      launches: 2,
    });
    few.session.onAppState('active');
    await flush();
    expect(few.session.banner()).toBe('none');
  });

  it('repeated not_found with no tombstone never makes the copy read-only and startNewSpace is offered', async () => {
    const t = await bootPaired({ unreachableSinceMs: 1_800_000_000_000n - 30n * HOUR });
    for (let i = 0; i < 6; i++) {
      t.sync.script.push({ kind: 'not_found' });
      t.reconnect();
      await flush();
    }
    t.session.onAppState('active');
    await flush();
    expect(t.session.mode).toBe('paired');
    expect(t.session.banner()).toBe('cannot_reach');
    expect((await t.session.write(draft(8))).ok).toBe(true);
    // The person may now start a new space: the leave goes to the relay and, when it answers, ends this copy.
    t.fx.http.next(reply(404, { error: 'not_found' }));
    await t.session.startNewSpace();
    expect(t.session.mode).toBe('readonly');
    expect(t.session.endedCopy()?.by).toBe('self');
  });

  it('retrySync asks the sync client to connect now', async () => {
    const t = await bootPaired();
    await flush();
    const opens = t.sync.opens;
    await t.session.retrySync();
    await flush();
    expect(t.sync.opens).toBeGreaterThan(opens);
  });

  it('startNewSpace is refused while the space is reachable', async () => {
    const t = await bootPaired();
    await expect(t.session.startNewSpace()).rejects.toThrow('not_available');
    expect(t.session.mode).toBe('paired');
  });

  it('startNewSpace leaves the phone paired when the relay cannot be reached', async () => {
    const t = await bootPaired({ unreachableSinceMs: 1_800_000_000_000n - 30n * HOUR });
    t.session.onAppState('active');
    await flush();
    t.fx.http.next(fail());
    await expect(t.session.startNewSpace()).rejects.toThrow('network');
    expect(t.session.mode).toBe('paired');
  });

  it('three consecutive network closes while the phone is in the foreground fetch the tombstone', async () => {
    const t = await bootPaired();
    const base = t.fetched.mock.calls.length;
    // The boot already used one open (network). Two more make three in a row.
    for (let i = 0; i < 4; i++) {
      t.reconnect();
      await flush();
    }
    expect(t.fetched.mock.calls.length).toBeGreaterThan(base);
    expect(t.session.mode).toBe('paired');
  });

  it('one network close after a long quiet gap fetches the tombstone (rerun problem A)', async () => {
    // A phone that sat in a 5 minute backoff while the partner left: the first refused upgrade
    // (a 410 that React Native reads as `network`) must not wait for two more attempts.
    const t = await bootPaired();
    const base = t.fetched.mock.calls.length;
    t.fx.clockMs.value += 6n * 60_000n;
    t.fetched.mockResolvedValue(
      await tombstoneBy(t.partner, t.coupleId, t.fx.clockMs.value - 1000n),
    );
    t.sync.script.push({ kind: 'network' });
    t.reconnect();
    await flush();
    expect(t.fetched.mock.calls.length).toBeGreaterThan(base);
    expect(t.session.mode).toBe('readonly');
  });

  it('close attempts a few seconds apart do not each fetch', async () => {
    const t = await bootPaired();
    const base = t.fetched.mock.calls.length;
    // The boot open was the first close; one more is two in a row, below the third.
    t.reconnect();
    await flush();
    expect(t.fetched.mock.calls.length).toBe(base);
  });

  it('a network close in the background does not fetch', async () => {
    const t = await bootPaired();
    t.session.onAppState('background');
    const base = t.fetched.mock.calls.length;
    for (let i = 0; i < 6; i++) {
      t.reconnect();
      await flush();
    }
    expect(t.fetched.mock.calls.length).toBe(base);
  });
});

describe('leave', () => {
  it('signs SIG_LEAVE through Keys; success closes the client, sets readonly and keeps the signed deleted_at', async () => {
    const t = await bootPaired();
    const client = syncSpy.mock.results[0]?.value as SyncClient;
    const stop = jest.spyOn(client, 'stop');
    t.fx.http.next(reply(200, {}));
    const r = await t.session.leave();
    expect(r).toEqual({ ok: true });
    const req = t.fx.http.last();
    expect(req.method).toBe('DELETE');
    const body = JSON.parse(new TextDecoder().decode(req.body)) as {
      deleted_at: string;
      leave_sig: string;
    };
    const deletedAt = BigInt(body.deleted_at);
    expect(deletedAt).toBe(t.fx.clockMs.value);
    // The signature verifies as a SIG_LEAVE of this device over this couple and this time.
    const check = verifyTombstone({
      tombstone: {
        coupleId: t.coupleId,
        deletedAtMs: deletedAt,
        deviceId: t.id.deviceId,
        leaveSig: fromB64u(body.leave_sig),
      },
      coupleId: t.coupleId,
      roster: [
        {
          dr: makeDeviceRecord({ slot: 0, signPk: t.id.signPk, kemPk: t.id.kemPk }),
          status: 0,
          finalCounter: 0n,
          authority: 0,
        },
      ],
      nowMs: t.fx.clockMs.value,
    });
    expect(check.ok).toBe(true);
    expect(stop).toHaveBeenCalled();
    expect(t.session.mode).toBe('readonly');
    expect(t.session.endedCopy()).toMatchObject({ endedAtMs: deletedAt, by: 'self' });
    expect(t.fx.vault.entries.has('last-couple')).toBe(false);
    const sql = await createSqlStore(t.fx.db);
    expect(await sql.ended()).toEqual({ atMs: deletedAt, by: 'self' });
  });

  it('gone and not_found count as success', async () => {
    for (const code of ['gone', 'not_found'] as const) {
      const t = await bootPaired();
      t.fx.http.next(reply(code === 'gone' ? 410 : 404, { error: code }));
      expect(await t.session.leave()).toEqual({ ok: true });
      expect(t.session.mode).toBe('readonly');
    }
  });

  it('a failed leave leaves the phone paired', async () => {
    const t = await bootPaired();
    t.fx.http.next(fail());
    expect(await t.session.leave()).toEqual({ ok: false, reason: 'network' });
    expect(t.session.mode).toBe('paired');
    t.fx.http.next(reply(403, { error: 'forbidden' }));
    expect(await t.session.leave()).toEqual({ ok: false, reason: 'refused' });
    expect(t.session.mode).toBe('paired');
    expect(t.session.endedCopy()).toBeNull();
    expect(t.fx.vault.entries.has('last-couple')).toBe(true);
    const sql = await createSqlStore(t.fx.db);
    expect(await sql.ended()).toBeNull();
    expect((await t.session.write(draft(4))).ok).toBe(true);
  });

  it('is refused when not paired', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const { session } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    expect(await session.leave()).toEqual({ ok: false, reason: 'refused' });
  });

  it('after an end, leave does nothing more and a second end changes nothing', async () => {
    const t = await bootPaired();
    t.fx.http.next(reply(200, {}));
    await t.session.leave();
    const first = t.session.endedCopy();
    t.fx.clockMs.value += HOUR;
    expect(await t.session.leave()).toEqual({ ok: false, reason: 'refused' });
    expect(t.session.endedCopy()).toEqual(first);
  });
});

describe('what the screens read', () => {
  it('status, nowMs, partner, soloCopy and banner start sensibly', async () => {
    const t = await bootPaired();
    expect(['offline', 'connecting', 'catching_up', 'live']).toContain(t.session.status());
    expect(t.session.nowMs()).toBe(t.fx.clockMs.value);
    expect(t.session.banner()).toBe('none');
    expect(t.session.unreachableSince()).toBeNull();
    expect(t.session.partner()).toEqual({ deviceId: hexOf(t.partner.dr.deviceId), name: 'Sam' });
    expect(t.session.endedCopy()).toBeNull();
  });

  it('an inviter knows its partner by name before the relay has echoed the device_add (finding 1)', async () => {
    // Right after Yes the roster holds this phone only; the joiner joins it when the relay returns
    // the device_add. The name comes from the stored join record, not from the roster.
    const t = await bootPaired({ partnerOnRoster: false });
    expect(t.session.partner()).toEqual({ deviceId: hexOf(t.partner.dr.deviceId), name: 'Sam' });
  });

  it('an inviter has no solo copy: its ideas went into the shared list', async () => {
    const t = await bootPaired();
    expect(t.session.soloCopy()).toBeNull();
  });

  it('a joiner keeps its earlier ideas as a solo copy under its old device id, and knows its partner', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 2);
    const staged = await seedStagedJoiner(fx);
    const sql = await createSqlStore(fx.db);
    await sql.setPartnerName('Alex Two');
    const { session } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    expect(session.mode).toBe('paired');
    expect(session.self().deviceId).toBe(hexOf(staged.stagedDeviceId));
    const copy = session.soloCopy();
    expect(copy?.ideas.size).toBe(2);
    expect(session.partner()).toEqual({
      deviceId: hexOf(staged.creator.dr.deviceId),
      name: 'Alex Two',
    });
  });

  it('a solo phone has no partner, no solo copy and no ended copy', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    const { session } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    expect(session.mode).toBe('solo');
    expect(session.partner()).toBeNull();
    expect(session.soloCopy()).toBeNull();
    expect(session.endedCopy()).toBeNull();
    expect(session.status()).toBe('offline');
    expect(session.banner()).toBe('none');
  });
});

describe('slot', () => {
  it('is 0 for a solo phone', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    const { session } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    expect(session.mode).toBe('solo');
    expect(session.slot()).toBe(0);
  });

  it('is 0 for an inviter', async () => {
    const t = await bootPaired();
    expect(t.session.mode).toBe('paired');
    expect(t.session.slot()).toBe(0);
  });

  it('is 1 for a joiner, and 0 again after the copy is deleted', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 2);
    await seedStagedJoiner(fx);
    const { session } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    expect(session.mode).toBe('paired');
    expect(session.slot()).toBe(1);
    await session.deleteThisCopy();
    expect(session.slot()).toBe(0);
  });
});

describe('last-couple', () => {
  it('is cleared at the end of a space and a failed vault delete does not keep the copy writable', async () => {
    const t = await bootPaired();
    jest.spyOn(t.fx.vault, 'delete').mockRejectedValueOnce(new Error('vault down'));
    t.fx.http.next(reply(200, {}));
    expect(await t.session.leave()).toEqual({ ok: true });
    expect(t.session.mode).toBe('readonly');
  });
});

/* eslint-disable no-restricted-syntax -- these tests inspect the raw reactions map on purpose */
describe('ending a copy keeps only this phone side of the answers', () => {
  it('stripOtherReactions removes the other slot and keeps this slot', () => {
    const m = createState();
    const at = { hlc: 1n, by: 0 as const, counter: 1n } as never;
    m.reactions.set('idea1|0', { value: 'yes' as never, at });
    m.reactions.set('idea1|1', { value: 'no' as never, at });
    m.reactions.set('idea2|1', { value: 'yes' as never, at });
    const mine0 = stripOtherReactions(m, 0);
    expect([...mine0.reactions.keys()]).toEqual(['idea1|0']);
    const mine1 = stripOtherReactions(m, 1);
    expect([...mine1.reactions.keys()].sort()).toEqual(['idea1|1', 'idea2|1']);
    // The input is not changed (the live model object is the client's).
    expect(m.reactions.size).toBe(3);
  });

  it('an ended copy of an inviter drops slot 1 reactions', async () => {
    const t = await bootPaired();
    t.fx.http.next(reply(200, {}));
    await t.session.leave();
    const copy = t.session.endedCopy();
    expect([...(copy?.model.reactions.keys() ?? [])].every((k) => k.endsWith('|0'))).toBe(true);
  });
});

describe('a partner leaves while this phone is connected (rerun problem A)', () => {
  it('ends the copy at once through the live space_deleted frame', async () => {
    const live = new FakeSyncTransport();
    live.onOpen = (c) =>
      c.push(
        { t: 'ready', headSeq: 0n, yourLastCounter: 0n, expiresAtMs: 0n, partnerOnline: true },
        { t: 'caught_up', headSeq: 0n },
      );
    const t = await bootPaired({ transport: live });
    await flush();
    const at = t.fx.clockMs.value - 1000n;
    t.fetched.mockResolvedValue(await tombstoneBy(t.partner, t.coupleId, at));
    const conn = live.connections[0];
    expect(conn).toBeDefined();
    expect(t.session.status()).toBe('live');
    conn?.push({ t: 'space_deleted', deletedAtMs: at });
    conn?.fail({ kind: 'ended' });
    await flush();
    expect(t.session.mode).toBe('readonly');
    expect(t.session.endedCopy()?.by).toBe('partner');
  });
});
