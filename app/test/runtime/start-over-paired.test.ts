// "Not this phone? Start over" on the paired screen (rerun problem G1; design 6.2 and 6.3): the signed
// leave deletes the relay space, then nothing from the other phone stays here. The joiner is back to its
// ideas from before pairing; the inviter keeps only the ideas this device wrote.

import {
  DraftWriter,
  HlcClock,
  applyOp,
  createRelayTransport,
  createSqlStore,
  createState,
  listIdeas,
} from '@buridan/core';
import type { Op, Roster } from '@buridan/core';
import { reply } from '../../../core/test/sync/fake-relay-http';
import { archiveRecord } from '../../src/runtime/archive-ended';
import { createControlledAppSession, internalsOf } from '../../src/runtime/app-session';
import type { AppSession } from '../../src/runtime/app-session';
import {
  DEV_CONFIG,
  makeFixture,
  makePartner,
  seedIdentity,
  seedPairedInviter,
  seedSoloOps,
  seedStagedJoiner,
} from './session-fixtures';
import type { Fixture } from './session-fixtures';

jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
  return { ...actual, createRelayTransport: jest.fn(actual.createRelayTransport) };
});

const relaySpy = createRelayTransport as unknown as jest.Mock;
const real = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');

afterEach(() => {
  jest.restoreAllMocks();
  relaySpy.mockImplementation(real.createRelayTransport);
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
};

async function boot(fx: Fixture): Promise<AppSession> {
  relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
    ...real.createRelayTransport(args),
    syncTransport: fx.sync,
    fetchTombstone: async () => null,
  }));
  const { session } = await createControlledAppSession({
    platform: fx.platform,
    config: DEV_CONFIG,
  });
  await flush();
  return session;
}

const names = (s: AppSession): string[] =>
  listIdeas(s.model())
    .map((i) => String(i.fields['name']))
    .sort();

describe('archiveRecord keeps only the ideas one slot wrote', () => {
  it('drops ideas the other device created', async () => {
    const a = 'aa'.repeat(16);
    const b = 'bb'.repeat(16);
    const roster: Roster = (d) => (d === a ? 0 : d === b ? 1 : undefined);
    const model = createState();
    const write = (device: string, counter: number, name: string, at: number): void => {
      const d = new DraftWriter(new HlcClock(0n)).ideaCreate(at, 'eat', { name });
      const op: Op = { device, counter, hlc: d.hlc, type: d.type, payload: d.payload };
      expect(applyOp(model, op, roster).status).toBe('applied');
    };
    write(a, 1, 'mine 1', 1_800_000_000_001);
    write(b, 1, 'theirs 1', 1_800_000_000_002);
    write(a, 2, 'mine 2', 1_800_000_000_003);
    write(b, 2, 'theirs 2', 1_800_000_000_004);
    const rec = await archiveRecord(model, new Uint8Array(16).fill(7), 1_800_000_000_100, {
      onlyAddedBy: 0,
    });
    const text = rec.ops.map((o) => o.payload).join(' ');
    expect(rec.ops).toHaveLength(2);
    expect(text).toContain('mine 1');
    expect(text).toContain('mine 2');
    expect(text).not.toContain('theirs');
    // Without the option every live idea is kept, as "Start a new list" does.
    const all = await archiveRecord(model, new Uint8Array(16).fill(7), 1_800_000_000_100);
    expect(all.ops).toHaveLength(4);
  });
});

describe('startOverAfterPairing', () => {
  it('an inviter ends the space and keeps a solo list of its own ideas', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 2);
    await seedPairedInviter(fx, id, await makePartner());
    const s = await boot(fx);
    expect(s.mode).toBe('paired');
    fx.http.next(reply(200, {}));
    expect(await s.startOverAfterPairing()).toEqual({ ok: true });
    expect(s.mode).toBe('solo');
    expect(s.partner()).toBeNull();
    expect(names(s)).toEqual(['idea 1', 'idea 2']);
    const sql = await createSqlStore(fx.db);
    expect(await sql.store.load()).toBeNull();
    const rec = await sql.store.loadSolo(id.deviceId);
    expect(rec?.sealedInto).toBeUndefined();
    expect(rec?.ops).toHaveLength(2);
    // A restart finds the same solo phone.
    await s.stop();
    const again = await boot(fx);
    expect(again.mode).toBe('solo');
    expect(names(again)).toEqual(['idea 1', 'idea 2']);
  });

  it('a joiner goes back to its ideas from before and drops the shared copy', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 2);
    const staged = await seedStagedJoiner(fx);
    const s = await boot(fx);
    expect(s.mode).toBe('paired');
    expect(s.soloCopy()).not.toBeNull();
    fx.http.next(reply(200, {}));
    expect(await s.startOverAfterPairing()).toEqual({ ok: true });
    expect(s.mode).toBe('solo');
    expect(names(s)).toEqual(['idea 1', 'idea 2']);
    expect(s.soloCopy()).toBeNull();
    const sql = await createSqlStore(fx.db);
    expect(await sql.store.load()).toBeNull();
    const rec = await sql.store.loadSolo(staged.stagedDeviceId);
    expect(rec?.sealedInto).toBeUndefined();
    expect(rec?.ops).toHaveLength(2);
    await s.stop();
    const again = await boot(fx);
    expect(again.mode).toBe('solo');
    expect(names(again)).toEqual(['idea 1', 'idea 2']);
  });

  it('a joiner with no ideas from before starts an empty solo list', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    await seedStagedJoiner(fx);
    const s = await boot(fx);
    expect(s.mode).toBe('paired');
    fx.http.next(reply(200, {}));
    expect(await s.startOverAfterPairing()).toEqual({ ok: true });
    expect(s.mode).toBe('solo');
    expect(names(s)).toEqual([]);
  });

  it('a leave the relay refuses changes nothing and says why', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    await seedPairedInviter(fx, id, await makePartner());
    const s = await boot(fx);
    fx.http.next(reply(500, {}));
    const r = await s.startOverAfterPairing();
    expect(r.ok).toBe(false);
    expect(s.mode).toBe('paired');
    const sql = await createSqlStore(fx.db);
    expect(await sql.store.load()).not.toBeNull();
  });

  it('a leave that lands but a new list that cannot be written says failed and keeps the ended copy', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    await seedPairedInviter(fx, id, await makePartner());
    const s = await boot(fx);
    const store = internalsOf(s)?.store();
    if (store === null || store === undefined) throw new Error('no store');
    const realCommit = store.store.commit.bind(store.store);
    // Only the archive commit (it drops the pairing record) fails; the leave's own writes go through.
    jest.spyOn(store.store, 'commit').mockImplementation(async (batch) => {
      if (batch.pairing === null) throw new Error('disk full');
      await realCommit(batch);
    });
    fx.http.next(reply(200, {}));
    expect(await s.startOverAfterPairing()).toEqual({ ok: false, reason: 'failed' });
    expect(s.mode).toBe('readonly');
    expect(s.endedCopy()).not.toBeNull();
    // Start a new list still works once the disk does.
    jest.restoreAllMocks();
    await s.archiveEndedAndStartSolo();
    expect(s.mode).toBe('solo');
  });

  it('is not available on a solo phone', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    const s = await boot(fx);
    expect(await s.startOverAfterPairing()).toEqual({ ok: false, reason: 'not_available' });
  });
});
