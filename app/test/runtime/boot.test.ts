import { createDeviceKeys, createSqlStore, equalBytes } from '@buridan/core';
import type { DeviceProbe } from '@buridan/core';
import { classifyBoot, classifyNow, openStore } from '../../src/runtime/boot';
import { makeFixture, seedIdentity, seedStagedJoiner } from './session-fixtures';

const id = (n: number): Uint8Array => new Uint8Array(16).fill(n);
const present = (n: number): DeviceProbe => ({
  state: 'present',
  signPk: new Uint8Array(32).fill(n),
  deviceId: id(n),
});
const COUPLE = id(9);

describe('classifyBoot (design 6.10)', () => {
  it('maps every row of the table', () => {
    const rows: Array<[DeviceProbe, Uint8Array | null, string]> = [
      [{ state: 'absent' }, null, 'first_launch'],
      [present(1), id(1), 'normal'],
      [present(1), null, 'keys_present_db_empty'],
      [{ state: 'absent' }, id(1), 'lost_keys'],
      [{ state: 'unavailable' }, id(1), 'keys_unreadable'],
      [{ state: 'unavailable' }, null, 'keys_unreadable'],
      [present(1), id(2), 'mismatch'],
    ];
    for (const [probe, dbDeviceId, want] of rows) {
      expect(classifyBoot({ probe, dbDeviceId, lastCouple: null })).toBe(want);
    }
  });

  it('never reads an unreadable vault as absent, whatever else is known', () => {
    for (const dbDeviceId of [null, id(1)]) {
      for (const lastCouple of [null, COUPLE]) {
        const s = classifyBoot({ probe: { state: 'unavailable' }, dbDeviceId, lastCouple });
        expect(s).toBe('keys_unreadable');
        expect(s).not.toBe('first_launch');
        expect(s).not.toBe('lost_keys');
      }
    }
  });

  it('does not let last-couple change a state', () => {
    for (const probe of [{ state: 'absent' } as DeviceProbe, present(1)]) {
      for (const dbDeviceId of [null, id(1), id(2)]) {
        expect(classifyBoot({ probe, dbDeviceId, lastCouple: COUPLE })).toBe(
          classifyBoot({ probe, dbDeviceId, lastCouple: null }),
        );
      }
    }
  });
});

describe('openStore', () => {
  it('excludes the directory before the first open, every time it runs', async () => {
    const fx = makeFixture();
    const a = await openStore(fx.platform);
    const b = await openStore(fx.platform);
    expect(a.ok && b.ok).toBe(true);
    expect(fx.order).toEqual(['exclude', 'open', 'exclude', 'open']);
  });

  it('fails closed: a failed exclusion never opens the database and writes nothing', async () => {
    const fx = makeFixture();
    fx.excludeFails = true;
    const r = await openStore(fx.platform);
    expect(r).toEqual({ ok: false, state: 'db_unreadable' });
    expect(fx.order).toEqual(['exclude']);
    expect(fx.db.writeLog).toEqual([]);
  });

  it('reports db_unreadable when the database cannot open', async () => {
    const fx = makeFixture();
    fx.openFails = true;
    expect(await openStore(fx.platform)).toEqual({ ok: false, state: 'db_unreadable' });
  });

  it('reports update_needed for a newer schema and writes nothing', async () => {
    const fx = makeFixture();
    await createSqlStore(fx.db);
    fx.db.raw.prepare("UPDATE meta SET v = '999' WHERE k = 'schema_version'").run();
    fx.db.writeLog.length = 0;
    expect(await openStore(fx.platform)).toEqual({ ok: false, state: 'update_needed' });
    expect(fx.db.writeLog.filter((s) => !/^\s*(SELECT|PRAGMA)/i.test(s))).toEqual([]);
  });
});

describe('classifyNow', () => {
  it('classifies first launch, normal, and keys with an empty database', async () => {
    const fx = makeFixture();
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('first_launch');

    const me = await seedIdentity(fx, { inDb: false });
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('keys_present_db_empty');

    await opened.sql.setDeviceId(me.deviceId);
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('normal');
  });

  it('classifies a mismatch and lost keys', async () => {
    const fx = makeFixture();
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    await opened.sql.setDeviceId(id(5));
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('lost_keys');
    await seedIdentity(fx, { inDb: false });
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('mismatch');
  });

  it('classifies an unreadable vault as keys_unreadable and touches nothing', async () => {
    const fx = makeFixture();
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    await seedIdentity(fx);
    fx.vault.unavailable = true;
    fx.vault.calls.length = 0;
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('keys_unreadable');
    expect(fx.vault.calls.every((c) => c.startsWith('get:'))).toBe(true);
  });

  it('reads last-couple of 16 bytes and ignores one of any other size or one that cannot be read', async () => {
    const fx = makeFixture();
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    await fx.vault.put('last-couple', COUPLE);
    expect(
      equalBytes((await classifyNow(fx.platform, opened.sql)).lastCouple ?? id(0), COUPLE),
    ).toBe(true);
    await fx.vault.put('last-couple', new Uint8Array(5));
    expect((await classifyNow(fx.platform, opened.sql)).lastCouple).toBeNull();
  });
});

describe('staged promotion', () => {
  it('promotes when a final joiner record exists and staged is present, before classifying', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const { stagedDeviceId } = await seedStagedJoiner(fx);
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    const c = await classifyNow(fx.platform, opened.sql);
    expect(c.promoted).toBe(true);
    // Normal, not a mismatch: the database's id moved to the new identity first.
    expect(c.state).toBe('normal');
    expect(equalBytes((await opened.sql.deviceId()) ?? id(0), stagedDeviceId)).toBe(true);
    expect(fx.vault.entries.has('staged')).toBe(false);
    const probe = c.probe;
    expect(probe.state === 'present' && equalBytes(probe.deviceId, stagedDeviceId)).toBe(true);
  });

  it('leaves staged alone without a final joiner record', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const staged = createDeviceKeys(fx.vault, 'staged');
    await staged.generateDevice({
      sign: new Uint8Array(32).fill(3),
      kem: new Uint8Array(32).fill(4),
    });
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    const c = await classifyNow(fx.platform, opened.sql);
    expect(c.promoted).toBe(false);
    expect(c.state).toBe('normal');
    expect(fx.vault.entries.has('staged')).toBe(true);
  });

  it('boots normal after a kill between the vault put and the staged delete', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const { stagedDeviceId } = await seedStagedJoiner(fx);
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    // Vault calls: get:staged (probe), get:staged and put:device (promoteStaged). Crash after the put.
    fx.vault.armCrash(2, 'after');
    const first = await classifyNow(fx.platform, opened.sql);
    expect(first.state).toBe('db_unreadable');
    fx.vault.disarm();
    // The vault holds the new identity and staged still exists; the database may still name the old one.
    const again = await classifyNow(fx.platform, opened.sql);
    expect(again.state).toBe('normal');
    expect(equalBytes((await opened.sql.deviceId()) ?? id(0), stagedDeviceId)).toBe(true);
    expect(fx.vault.entries.has('staged')).toBe(false);
    const probe = again.probe;
    expect(probe.state === 'present' && equalBytes(probe.deviceId, stagedDeviceId)).toBe(true);
  });

  it('reports keys_unreadable when staged cannot be read, and changes nothing', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    await seedStagedJoiner(fx);
    const opened = await openStore(fx.platform);
    if (!opened.ok) throw new Error('open');
    fx.vault.unavailable = true;
    fx.vault.calls.length = 0;
    expect((await classifyNow(fx.platform, opened.sql)).state).toBe('keys_unreadable');
    expect(fx.vault.calls.some((c) => c.startsWith('put:') || c.startsWith('delete:'))).toBe(false);
  });
});
