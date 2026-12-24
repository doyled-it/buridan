import {
  VaultUnavailable,
  canonicalState,
  modelFromSolo,
  coupleIdOf,
  createDeviceKeys,
  createSqlStore,
  createSyncClient,
  createRelayTransport,
  deviceIdOf,
  equalBytes,
  sigLeaveInput,
} from '@buridan/core';
import type { SyncClient } from '@buridan/core';
import { FakeVault } from '../../../core/test/sync/fake-vault';
import { reply } from '../../../core/test/sync/fake-relay-http';
import { createAppSession, createControlledAppSession } from '../../src/runtime/app-session';
import { hexOf } from '../../src/runtime/boot';
import {
  COUPLE_NONCE,
  DEV_CONFIG,
  PROD_CONFIG,
  draft,
  makeFixture,
  makePartner,
  seedIdentity,
  seedPairedInviter,
  seedSoloOps,
  seedStagedJoiner,
} from './session-fixtures';
import type { Fixture } from './session-fixtures';

// The spies wrap the real functions: a lost session must never reach them, a paired one must.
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

beforeEach(() => {
  jest.clearAllMocks();
});

const COUPLE = new Uint8Array(16).fill(9);
const sessionOf = (fx: Fixture, config = PROD_CONFIG) =>
  createAppSession({ platform: fx.platform, config });

/** The tables as rows, minus the schema version row that survives a wipe. */
const dataRows = (fx: Fixture): string[] =>
  fx.db.dump().filter((r) => !r.includes('schema_version'));

async function pairedFixture(): Promise<{
  fx: Fixture;
  id: Awaited<ReturnType<typeof seedIdentity>>;
}> {
  const fx = makeFixture();
  const id = await seedIdentity(fx);
  await seedSoloOps(fx, id, 2);
  await seedPairedInviter(fx, id, await makePartner());
  return { fx, id };
}

describe('first launch and identity', () => {
  it('first launch creates no keys until createIdentity', async () => {
    const fx = makeFixture();
    const s = await sessionOf(fx);
    expect(s.boot).toBe('first_launch');
    expect(s.mode).toBe('solo');
    expect(fx.vault.entries.size).toBe(0);
    expect(fx.vault.calls.filter((c) => c.startsWith('put:'))).toEqual([]);
    expect(s.self()).toEqual({ deviceId: '', name: null });

    await s.createIdentity('  Alex  ');
    expect(s.boot).toBe('normal');
    expect(fx.vault.entries.has('device')).toBe(true);
    expect(s.self().name).toBe('Alex');
    const signPk = await createDeviceKeys(fx.vault, 'device').signPk();
    expect(s.self().deviceId).toBe(hexOf(deviceIdOf(signPk)));
  });

  it('refuses an invalid name and creates nothing', async () => {
    const fx = makeFixture();
    const s = await sessionOf(fx);
    for (const bad of ['', '   ', 'x'.repeat(41), 'a\u0000b', 'ab\ud800', '\u{1F600}'.repeat(17)]) {
      await expect(s.createIdentity(bad)).rejects.toThrow('invalid_name');
    }
    expect(fx.vault.entries.size).toBe(0);
    expect(s.boot).toBe('first_launch');
  });

  it('createIdentity writes last-couple only at pairing, not here', async () => {
    const fx = makeFixture();
    const s = await sessionOf(fx);
    await s.createIdentity('Alex');
    expect(fx.vault.calls).not.toContain('put:last-couple');
    expect(fx.vault.entries.has('last-couple')).toBe(false);
  });

  it('keeps existing keys when setup was interrupted', async () => {
    const fx = makeFixture();
    await seedIdentity(fx, { inDb: false });
    const before = fx.vault.entries.get('device')?.slice();
    const s = await sessionOf(fx);
    expect(s.boot).toBe('keys_present_db_empty');
    await s.createIdentity('Alex');
    expect(s.boot).toBe('normal');
    expect(
      equalBytes(fx.vault.entries.get('device') ?? new Uint8Array(), before ?? new Uint8Array(1)),
    ).toBe(true);
  });

  it('refuses createIdentity once an identity exists', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const s = await sessionOf(fx);
    await expect(s.createIdentity('Sam')).rejects.toThrow('not_available');
  });
});

describe('solo writes', () => {
  it('writes through the solo writer and shows the idea', async () => {
    const fx = makeFixture();
    const s = await sessionOf(fx);
    await s.createIdentity('Alex');
    const seen = jest.fn();
    const off = s.subscribe(seen);
    const r = await s.write(
      s.drafts().ideaCreate(Number(fx.clockMs.value), 'eat', { name: 'Pho' }),
    );
    expect(r).toEqual({ ok: true, counter: 1n });
    expect(s.model().ideas.size).toBe(1);
    expect(seen).toHaveBeenCalled();
    off();
    seen.mockClear();
    await s.write(draft(2));
    expect(seen).not.toHaveBeenCalled();
  });

  it('a solo write costs the same few statements at 20 and at 400 ideas and does not replay the log', async () => {
    const costs: number[] = [];
    for (const n of [20, 400]) {
      const fx = makeFixture();
      const id = await seedIdentity(fx);
      await seedSoloOps(fx, id, n);
      const s = await sessionOf(fx);
      expect(s.model().ideas.size).toBe(n);
      await s.write(draft(n + 1));
      const before = fx.db.statements;
      const rowsBefore = fx.db.rowsRead;
      expect(await s.write(draft(n + 2))).toEqual({ ok: true, counter: BigInt(n + 2) });
      costs.push(fx.db.statements - before);
      // No read of the whole record: a few head rows, not one per idea.
      expect(fx.db.rowsRead - rowsBefore).toBeLessThanOrEqual(3);
      expect(s.model().ideas.size).toBe(n + 2);
    }
    expect(costs[0]).toBe(costs[1]);
    expect(costs[1]).toBeLessThanOrEqual(12);
  });

  it('the model after many solo writes is the model a fresh replay of the record builds', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    const s = await sessionOf(fx);
    const at = Number(fx.clockMs.value);
    const ids: string[] = [];
    for (let i = 1; i <= 12; i++) {
      const r = await s.write(s.drafts().ideaCreate(at + i, 'eat', { name: `idea ${i}` }));
      if (!r.ok) throw new Error('write failed');
      ids.push(`${hexOf(id.deviceId)}:${r.counter}`);
    }
    await s.write(s.drafts().ideaEdit(at + 20, ids[2] as string, { name: 'renamed' }));
    await s.write(s.drafts().ideaDelete(at + 21, ids[3] as string));
    await s.write({ ...draft(99), type: 0x0001 });
    const { store } = await createSqlStore(fx.db);
    const replay = modelFromSolo(await store.loadSolo(id.deviceId), id.deviceId);
    expect(canonicalState(s.model())).toEqual(canonicalState(replay.model));
    expect((await sessionOf(fx)).model().ideas.size).toBe(s.model().ideas.size);
  });

  it('a boot that could not read the solo record falls back to reading it after a write', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 3);
    const realTx = fx.db.transaction.bind(fx.db);
    const spy = jest
      .spyOn(fx.db, 'transaction')
      .mockImplementationOnce((() => Promise.reject(new Error('read failed'))) as never);
    const s = await sessionOf(fx);
    spy.mockRestore();
    expect(realTx).toBeDefined();
    expect(s.model().ideas.size).toBe(0);
    expect((await s.write(draft(4))).ok).toBe(true);
    expect(s.model().ideas.size).toBe(4);
  });

  it('a write while readonly or lost returns read_only', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    const { session, control } = await createControlledAppSession({
      platform: fx.platform,
      config: PROD_CONFIG,
    });
    expect(await session.write(draft(1))).toEqual({ ok: true, counter: 1n });
    await control.markReadonly();
    expect(session.mode).toBe('readonly');
    expect(await session.write(draft(2))).toEqual({ ok: false, reason: 'read_only' });
    expect(session.model().ideas.size).toBe(1);

    // Lost: the vault lost its keys.
    const lostFx = makeFixture();
    await seedIdentity(lostFx);
    await lostFx.vault.delete('device');
    const lost = await sessionOf(lostFx);
    expect(lost.mode).toBe('lost');
    expect(await lost.write(draft(1))).toEqual({ ok: false, reason: 'read_only' });
    expect(id.deviceId.length).toBe(16);

    // No identity yet: nothing to write with.
    const first = await sessionOf(makeFixture());
    expect(await first.write(draft(1))).toEqual({ ok: false, reason: 'read_only' });
  });

  it('a solo write maps ok, maybe_saved, not_started, invalid_draft, payload_too_large', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const s = await sessionOf(fx);
    expect(await s.write(draft(1))).toEqual({ ok: true, counter: 1n });
    expect(await s.write({ ...draft(2), type: 0xffff })).toEqual({
      ok: false,
      reason: 'invalid_draft',
    });
    expect(
      await s.write({ ...draft(3), payload: { kind: 'eat', fields: { name: 'x'.repeat(20000) } } }),
    ).toEqual({ ok: false, reason: 'payload_too_large' });

    // The store says no and nothing landed.
    fx.db.failNextStatement(1);
    expect(await s.write(draft(4))).toEqual({ ok: false, reason: 'not_started' });

    // The commit fails and the read back fails too.
    // Transactions of the write: load the record, then the commit and the read back both fail.
    const realTx = fx.db.transaction.bind(fx.db);
    let txCalls = 0;
    const txSpy = jest.spyOn(fx.db, 'transaction').mockImplementation(((fn: never) => {
      txCalls += 1;
      return txCalls >= 2 ? Promise.reject(new Error('disk failed')) : realTx(fn);
    }) as never);
    expect(await s.write(draft(5))).toEqual({ ok: false, reason: 'maybe_saved', counter: 2n });
    txSpy.mockRestore();
    // A counter was not used by the refused writes.
    expect(await s.write(draft(6))).toEqual({ ok: true, counter: 2n });
  });

  it('write after the solo record is sealed goes through the sync client', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    const s = await sessionOf(fx);
    expect(s.mode).toBe('solo');
    expect(syncSpy).not.toHaveBeenCalled();
    // The pairing sealed the ops behind the screen's back.
    await seedPairedInviter(fx, id, await makePartner());
    const r = await s.write(draft(1));
    expect(r.ok).toBe(true);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(s.mode).toBe('paired');
    // From now on the client takes every write.
    expect((await s.write(draft(2))).ok).toBe(true);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    await s.stop();
  });
});

describe('boot of a paired phone', () => {
  it('starts the sync client for a final inviter record whose set exists', async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx);
    expect(s.boot).toBe('normal');
    expect(s.mode).toBe('paired');
    expect(syncSpy).toHaveBeenCalledTimes(1);
    const cfg = syncSpy.mock.calls[0]?.[2] as { coupleId: Uint8Array; coupleKey: Uint8Array };
    expect(equalBytes(cfg.coupleId, coupleIdOf(COUPLE_NONCE))).toBe(true);
    await s.stop();
  });

  it('boots a completed join as normal and rebuilds the Keys so signPk is the new one', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const { stagedDeviceId, stagedSignPk } = await seedStagedJoiner(fx);
    const s = await sessionOf(fx);
    expect(s.boot).toBe('normal');
    expect(s.mode).toBe('paired');
    expect(s.self().deviceId).toBe(hexOf(stagedDeviceId));
    const sql = await createSqlStore(fx.db);
    expect(equalBytes((await sql.deviceId()) ?? new Uint8Array(), stagedDeviceId)).toBe(true);
    expect(fx.vault.entries.has('staged')).toBe(false);
    const ports = syncSpy.mock.calls[0]?.[0] as { keys: { signPk(): Promise<Uint8Array> } };
    const cfg = syncSpy.mock.calls[0]?.[2] as { signPk: Uint8Array; selfDeviceId: Uint8Array };
    expect(equalBytes(cfg.signPk, stagedSignPk)).toBe(true);
    expect(equalBytes(await ports.keys.signPk(), stagedSignPk)).toBe(true);
    await s.stop();
  });

  it('boots normal after a kill between the vault put and the staged delete', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const { stagedDeviceId } = await seedStagedJoiner(fx);
    // Vault calls of a boot: get:staged (probe), get:staged and put:device (promotion).
    fx.vault.armCrash(2, 'after');
    const first = await sessionOf(fx);
    expect(first.boot).toBe('db_unreadable');
    expect(await first.write(draft(1))).toEqual({ ok: false, reason: 'read_only' });
    fx.vault.disarm();
    const again = await sessionOf(fx);
    expect(again.boot).toBe('normal');
    expect(again.self().deviceId).toBe(hexOf(stagedDeviceId));
    await again.stop();
  });
});

describe('states that never write or sync', () => {
  it('a lost or mismatched session never starts a sync client', async () => {
    // Lost keys, paired.
    const { fx } = await pairedFixture();
    await fx.vault.delete('device');
    const lost = await sessionOf(fx);
    expect(lost.boot).toBe('lost_keys');
    expect(lost.mode).toBe('lost');

    // Mismatch, paired: the vault holds another identity.
    const { fx: fx2 } = await pairedFixture();
    await createDeviceKeys(fx2.vault, 'device').generateDevice({
      sign: new Uint8Array(32).fill(8),
      kem: new Uint8Array(32).fill(9),
    });
    const mismatch = await sessionOf(fx2);
    expect(mismatch.boot).toBe('mismatch');
    expect(mismatch.mode).toBe('lost');

    expect(syncSpy).not.toHaveBeenCalled();
    expect(relaySpy).not.toHaveBeenCalled();
    expect(await mismatch.write(draft(1))).toEqual({ ok: false, reason: 'read_only' });
  });

  it('shows a read-only copy of the solo ideas', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 2);
    await fx.vault.delete('device');
    const s = await sessionOf(fx);
    expect(s.boot).toBe('lost_keys');
    expect(s.model().ideas.size).toBe(2);
    expect(s.self().name).toBe('Alex');
  });

  it('a database that cannot open shows db_unreadable and writes nothing', async () => {
    const fx = makeFixture();
    fx.openFails = true;
    const s = await sessionOf(fx);
    expect(s.boot).toBe('db_unreadable');
    expect(s.mode).toBe('lost');
    expect(await s.write(draft(1))).toEqual({ ok: false, reason: 'read_only' });
    await expect(s.deleteThisCopy()).rejects.toThrow('not_available');
    expect(fx.db.writeLog).toEqual([]);
    expect(fx.vault.calls.filter((c) => !c.startsWith('get:'))).toEqual([]);
  });

  it('does not open the database when the backup exclusion failed', async () => {
    const fx = makeFixture();
    fx.excludeFails = true;
    const s = await sessionOf(fx);
    expect(s.boot).toBe('db_unreadable');
    expect(fx.order).toEqual(['exclude']);
    expect(fx.db.writeLog).toEqual([]);
    expect(fx.vault.calls).toEqual([]);
  });

  it('ensureSqliteDirectoryExcluded runs before the first database open and again at every boot', async () => {
    const fx = makeFixture();
    const a = await sessionOf(fx);
    const b = await sessionOf(fx);
    expect(fx.order).toEqual(['exclude', 'open', 'exclude', 'open']);
    await a.stop();
    await b.stop();
  });

  it('a database written by a newer schema gives update_needed and the session writes nothing', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    fx.db.raw.prepare("UPDATE meta SET v = '2' WHERE k = 'schema_version'").run();
    const before = fx.db.dump();
    fx.db.writeLog.length = 0;
    const s = await sessionOf(fx);
    expect(s.boot).toBe('update_needed');
    expect(s.mode).toBe('lost');
    expect(await s.write(draft(9))).toEqual({ ok: false, reason: 'read_only' });
    await expect(s.startNewList()).rejects.toThrow('not_available');
    await expect(s.deleteThisCopy()).rejects.toThrow('not_available');
    expect(fx.db.dump()).toEqual(before);
    expect(fx.db.writeLog.filter((q) => !/^\s*(SELECT|PRAGMA)/i.test(q))).toEqual([]);
  });
});

describe('identity actions', () => {
  it('deleteThisCopy wipes the database and the vault and returns to first_launch', async () => {
    const fx = makeFixture();
    const s = await sessionOf(fx);
    await s.createIdentity('Alex');
    await s.write(draft(1));
    await fx.vault.put('last-couple', COUPLE);
    await s.deleteThisCopy();
    expect(s.boot).toBe('first_launch');
    expect(s.mode).toBe('solo');
    expect(fx.vault.entries.size).toBe(0);
    expect(dataRows(fx)).toEqual([]);
    expect(s.model().ideas.size).toBe(0);
    expect(s.self()).toEqual({ deviceId: '', name: null });
    // A new identity works on the same handle.
    await s.createIdentity('Sam');
    expect(s.boot).toBe('normal');
    expect(s.self().name).toBe('Sam');
  });

  it('wipes the database first and last-couple last, so a kill in between is a boot state', async () => {
    const fx = makeFixture();
    const s = await sessionOf(fx);
    await s.createIdentity('Alex');
    await s.write(draft(1));
    await fx.vault.put('last-couple', COUPLE);
    const seen: Array<[string, number]> = [];
    const realDelete = fx.vault.delete.bind(fx.vault);
    fx.vault.delete = (n) => {
      seen.push([n, dataRows(fx).length]);
      return realDelete(n);
    };
    await s.deleteThisCopy();
    expect(seen.map(([n]) => n)).toEqual(['device', 'staged', 'last-couple']);
    expect(seen.every(([, rows]) => rows === 0)).toBe(true);

    // A kill right after the database was wiped: keys and last-couple remain.
    const fx2 = makeFixture();
    const s2 = await sessionOf(fx2);
    await s2.createIdentity('Alex');
    await fx2.vault.put('last-couple', COUPLE);
    fx2.vault.delete = () => Promise.reject(new Error('killed'));
    await expect(s2.deleteThisCopy()).rejects.toThrow('killed');
    fx2.vault.delete = (n) => FakeVault.prototype.delete.call(fx2.vault, n);
    const reboot = await sessionOf(fx2, DEV_CONFIG);
    expect(reboot.boot).toBe('keys_present_db_empty');
    fx2.http.next(reply(200, {}));
    expect(await reboot.leaveOldThenStartNew()).toEqual({ ok: true });
  });

  it('deleteThisCopy stops a running sync client first', async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx);
    const client = syncSpy.mock.results[0]?.value as SyncClient;
    const stop = jest.spyOn(client, 'stop');
    await s.deleteThisCopy();
    expect(stop).toHaveBeenCalled();
    expect(s.boot).toBe('first_launch');
    expect(dataRows(fx)).toEqual([]);
  });

  it('startNewList on lost and on mismatch wipes both and returns to first_launch', async () => {
    const lostFx = makeFixture();
    const id = await seedIdentity(lostFx);
    await seedSoloOps(lostFx, id, 1);
    await lostFx.vault.delete('device');
    const lost = await sessionOf(lostFx);
    expect(lost.boot).toBe('lost_keys');
    await lost.startNewList();
    expect(lost.boot).toBe('first_launch');
    expect(lostFx.vault.entries.size).toBe(0);
    expect(dataRows(lostFx)).toEqual([]);

    const misFx = makeFixture();
    await seedIdentity(misFx);
    await createDeviceKeys(misFx.vault, 'device').generateDevice({
      sign: new Uint8Array(32).fill(8),
      kem: new Uint8Array(32).fill(9),
    });
    const mis = await sessionOf(misFx);
    expect(mis.boot).toBe('mismatch');
    await mis.startNewList();
    expect(mis.boot).toBe('first_launch');
    expect(misFx.vault.entries.size).toBe(0);
    expect(dataRows(misFx)).toEqual([]);
  });

  it('refuses startNewList in a normal session and wipes nothing', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const s = await sessionOf(fx);
    const before = fx.db.dump();
    await expect(s.startNewList()).rejects.toThrow('not_available');
    expect(fx.db.dump()).toEqual(before);
    expect(fx.vault.entries.has('device')).toBe(true);
  });

  it('keys_unreadable offers retry, never startNewList until keysRetryFailures() >= 3, and never wipes by itself', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    const before = fx.db.dump();
    const realGet = fx.vault.get.bind(fx.vault);
    let broken = true;
    fx.vault.get = (n) =>
      broken && fx.vault.entries.has(n) ? Promise.reject(new VaultUnavailable()) : realGet(n);

    const s = await sessionOf(fx);
    expect(s.boot).toBe('keys_unreadable');
    expect(s.mode).toBe('lost');
    expect(s.keysRetryFailures()).toBe(0);
    expect(await s.write(draft(5))).toEqual({ ok: false, reason: 'read_only' });
    await expect(s.startNewList()).rejects.toThrow('not_available');

    await s.retryKeys();
    await s.retryKeys();
    expect(s.keysRetryFailures()).toBe(2);
    await expect(s.startNewList()).rejects.toThrow('not_available');
    // Nothing was changed by any of this.
    expect(fx.db.dump()).toEqual(before);
    expect(fx.vault.calls.filter((c) => c.startsWith('put:') || c.startsWith('delete:'))).toEqual(
      [],
    );

    await s.retryKeys();
    expect(s.keysRetryFailures()).toBe(3);
    await s.startNewList();
    expect(s.boot).toBe('first_launch');
    expect(dataRows(fx)).toEqual([]);
    expect(fx.vault.entries.size).toBe(0);
    expect(syncSpy).not.toHaveBeenCalled();
    broken = false;
  });

  it('retryKeys recovers when the vault reads again, and resets the count', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    fx.vault.unavailable = true;
    const s = await sessionOf(fx);
    expect(s.boot).toBe('keys_unreadable');
    await s.retryKeys();
    expect(s.keysRetryFailures()).toBe(1);
    fx.vault.unavailable = false;
    await s.retryKeys();
    expect(s.boot).toBe('normal');
    expect(s.keysRetryFailures()).toBe(0);
    expect(await s.write(draft(1))).toEqual({ ok: true, counter: 1n });
  });

  describe('leaveOldThenStartNew', () => {
    async function setup() {
      const fx = makeFixture();
      await seedIdentity(fx, { inDb: false });
      await fx.vault.put('last-couple', COUPLE);
      return fx;
    }

    it('signs SIG_LEAVE with the old key before wiping', async () => {
      const fx = await setup();
      const s = await sessionOf(fx, DEV_CONFIG);
      expect(s.boot).toBe('keys_present_db_empty');
      const oldKeys = createDeviceKeys(fx.vault, 'device');
      const seenDuringCall: boolean[] = [];
      const realRequest = fx.http.request.bind(fx.http);
      fx.http.request = (r) => {
        seenDuringCall.push(fx.vault.entries.has('device'));
        return realRequest(r);
      };
      // Ed25519 signatures are deterministic: the expected one is made while the key still exists.
      const want = await oldKeys.sign(sigLeaveInput(COUPLE, fx.clockMs.value));
      fx.http.next(reply(200, {}));
      const res = await s.leaveOldThenStartNew();
      expect(res).toEqual({ ok: true });
      // The key was still in the vault while the request was in flight.
      expect(seenDuringCall).toEqual([true]);
      const req = fx.http.last();
      expect(req.method).toBe('DELETE');
      const body = JSON.parse(new TextDecoder().decode(req.bodySnapshot)) as {
        deleted_at: string;
        leave_sig: string;
      };
      expect(body.deleted_at).toBe(fx.clockMs.value.toString());
      const { toB64u } = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
      expect(body.leave_sig).toBe(toB64u(want));
      expect(s.boot).toBe('first_launch');
      expect(fx.vault.entries.size).toBe(0);
    });

    it('a failed leave wipes nothing', async () => {
      for (const answer of [
        reply(429, { error: 'rate_limited', retry_after_ms: 1000 }),
        reply(403, { error: 'forbidden' }),
        reply(503, {}),
        { reject: new Error('offline') },
      ]) {
        const fx = await setup();
        const s = await sessionOf(fx, DEV_CONFIG);
        const before = fx.db.dump();
        fx.http.next(answer);
        expect(await s.leaveOldThenStartNew()).toEqual({ ok: false });
        expect(s.boot).toBe('keys_present_db_empty');
        expect(fx.vault.entries.has('device')).toBe(true);
        expect(fx.vault.entries.has('last-couple')).toBe(true);
        expect(fx.db.dump()).toEqual(before);
      }
    });

    it('counts gone and not_found as left', async () => {
      for (const answer of [reply(410, { error: 'gone' }), reply(404, { error: 'not_found' })]) {
        const fx = await setup();
        const s = await sessionOf(fx, DEV_CONFIG);
        fx.http.next(answer);
        expect(await s.leaveOldThenStartNew()).toEqual({ ok: true });
        expect(s.boot).toBe('first_launch');
      }
    });

    it('oldListRecorded says whether last-couple is in the vault, and is false after the wipe', async () => {
      const fx = await setup();
      const s = await sessionOf(fx, DEV_CONFIG);
      expect(s.boot).toBe('keys_present_db_empty');
      expect(s.oldListRecorded()).toBe(true);
      await s.startNewList();
      expect(s.boot).toBe('first_launch');
      expect(s.oldListRecorded()).toBe(false);

      const bare = makeFixture();
      await seedIdentity(bare, { inDb: false });
      const interrupted = await sessionOf(bare, DEV_CONFIG);
      expect(interrupted.boot).toBe('keys_present_db_empty');
      expect(interrupted.oldListRecorded()).toBe(false);
    });

    it('is not offered without last-couple or without a relay', async () => {
      const fx = makeFixture();
      await seedIdentity(fx, { inDb: false });
      const s = await sessionOf(fx, DEV_CONFIG);
      expect(await s.leaveOldThenStartNew()).toEqual({ ok: false });
      expect(fx.http.requests.length).toBe(0);

      const fx2 = await setup();
      const s2 = await sessionOf(fx2, PROD_CONFIG);
      expect(await s2.leaveOldThenStartNew()).toEqual({ ok: false });
      expect(fx2.vault.entries.has('device')).toBe(true);
    });
  });
});

describe('lifecycle', () => {
  it('onAppState active retries the client and re-evaluates timers, inactive clears nothing but starts no new work', async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx, DEV_CONFIG);
    const client = syncSpy.mock.results[0]?.value as SyncClient;
    const retry = jest.spyOn(client, 'retry');
    const model = s.model();
    const sockets = fx.net.sockets.length;
    const armed = fx.timers.map((t) => [...t.armed.keys()]);

    s.onAppState('inactive');
    s.onAppState('background');
    expect(retry).not.toHaveBeenCalled();
    expect(s.model()).toBe(model);
    expect(s.mode).toBe('paired');
    expect(fx.net.sockets.length).toBe(sockets);
    expect(fx.timers.map((t) => [...t.armed.keys()])).toEqual(armed);

    s.onAppState('active');
    expect(retry).toHaveBeenCalledTimes(1);
    await s.stop();
  });

  it("onAppState active also calls the relay transport's notifyActive", async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx, DEV_CONFIG);
    const relay = relaySpy.mock.results[0]?.value as { notifyActive(): void };
    const ping = jest.spyOn(relay, 'notifyActive');
    s.onAppState('inactive');
    expect(ping).not.toHaveBeenCalled();
    s.onAppState('active');
    expect(ping).toHaveBeenCalledTimes(1);
    await s.stop();
  });

  it("the platform's app state reaches the session, so a return to the foreground retries the client (finding 6)", async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx, DEV_CONFIG);
    const client = syncSpy.mock.results[0]?.value as SyncClient;
    const retry = jest.spyOn(client, 'retry');
    fx.appState.emit('background');
    expect(retry).not.toHaveBeenCalled();
    fx.appState.emit('active');
    expect(retry).toHaveBeenCalledTimes(1);
    await s.stop();
  });

  it('a return to the foreground tells the screens to read again: the banner follows the wall clock (finding 4)', async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx, DEV_CONFIG);
    const seen = jest.fn();
    s.subscribe(seen);
    fx.appState.emit('background');
    seen.mockClear();
    fx.appState.emit('active');
    expect(seen).toHaveBeenCalled();
    await s.stop();
  });

  it('stop removes the session from the platform app state', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const s = await sessionOf(fx);
    expect(fx.appState.listeners.size).toBe(1);
    await s.stop();
    expect(fx.appState.listeners.size).toBe(0);
  });

  it('a solo session ignores app state changes without error', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const s = await sessionOf(fx);
    expect(() => {
      s.onAppState('active');
      s.onAppState('inactive');
    }).not.toThrow();
  });

  it('stop stops the client and ends every later call', async () => {
    const { fx } = await pairedFixture();
    const s = await sessionOf(fx);
    const client = syncSpy.mock.results[0]?.value as SyncClient;
    const stop = jest.spyOn(client, 'stop');
    const retry = jest.spyOn(client, 'retry');
    await s.stop();
    expect(stop).toHaveBeenCalled();
    s.onAppState('active');
    expect(retry).not.toHaveBeenCalled();
    expect(await s.write(draft(1))).toEqual({ ok: false, reason: 'read_only' });
  });
});
