import { createSoloWriter, createSqlStore, createRelayTransport, listIdeas } from '@buridan/core';
import { reply } from '../../../core/test/sync/fake-relay-http';
import { createControlledAppSession, internalsOf } from '../../src/runtime/app-session';
import type { AppSession } from '../../src/runtime/app-session';
import { hexOf } from '../../src/runtime/boot';
import { planAddAll } from '../../src/pairing/add-all';
import {
  CK,
  COUPLE_NONCE,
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

jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
  return {
    ...actual,
    createSyncClient: jest.fn(actual.createSyncClient),
    createRelayTransport: jest.fn(actual.createRelayTransport),
    createSoloWriter: jest.fn(actual.createSoloWriter),
  };
});

const relaySpy = createRelayTransport as unknown as jest.Mock;
const writerSpy = createSoloWriter as unknown as jest.Mock;
const real = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');

afterEach(() => {
  jest.restoreAllMocks();
  relaySpy.mockImplementation(real.createRelayTransport);
  writerSpy.mockImplementation(real.createSoloWriter);
});

// The app package has no Node typings; the real modules come in through requireActual.
const fs = jest.requireActual<{
  mkdtempSync(prefix: string): string;
  existsSync(p: string): boolean;
  readFileSync(p: string): Uint8Array;
  rmSync(p: string, o: { recursive: true; force: true }): void;
}>('fs');
const os = jest.requireActual<{ tmpdir(): string }>('os');
const nodePath = jest.requireActual<{ join(...p: string[]): string }>('path');

function bytesHave(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}
const utf8 = (t: string): Uint8Array => new TextEncoder().encode(t);

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
};

const boot = async (fx: Fixture): Promise<AppSession> => {
  const { session } = await createControlledAppSession({
    platform: fx.platform,
    config: DEV_CONFIG,
  });
  await flush();
  return session;
};

const names = (s: AppSession): string[] =>
  listIdeas(s.model())
    .map((i) => String(i.fields['name']))
    .sort();

type Ended = {
  fx: Fixture;
  id: Identity;
  partner: Partner;
  coupleId: Uint8Array;
  session: AppSession;
};

/** An inviter with two ideas whose space this phone has left: a read-only copy with an ended record. */
async function bootEnded(): Promise<Ended> {
  const fx = makeFixture();
  const id = await seedIdentity(fx);
  await seedSoloOps(fx, id, 2);
  const partner = await makePartner();
  const { coupleId } = await seedPairedInviter(fx, id, partner);
  await fx.vault.put('last-couple', coupleId);
  await (await createSqlStore(fx.db)).setPartnerName('Sam');
  relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
    ...real.createRelayTransport(args),
    syncTransport: fx.sync,
    fetchTombstone: async () => null,
  }));
  const session = await boot(fx);
  expect(session.mode).toBe('paired');
  fx.http.next(reply(200, {}));
  expect(await session.leave()).toEqual({ ok: true });
  expect(session.mode).toBe('readonly');
  return { fx, id, partner, coupleId, session };
}

const sqlOf = async (fx: Fixture) => createSqlStore(fx.db);

describe('archiveEndedAndStartSolo', () => {
  it('the ended copy survives as the earlier ideas and mode becomes solo', async () => {
    const t = await bootEnded();
    const s = t.session;
    const before = names(s);
    expect(before).toEqual(['idea 1', 'idea 2']);
    const seen = jest.fn();
    s.subscribe(seen);
    await s.archiveEndedAndStartSolo();
    expect(seen).toHaveBeenCalled();
    expect(s.mode).toBe('solo');
    expect(s.boot).toBe('normal');
    expect(s.slot()).toBe(0);
    expect(names(s)).toEqual(before);
    expect(s.endedCopy()).toBeNull();
    expect(s.soloCopy()).toBeNull();
    expect(s.partner()).toBeNull();
    expect(s.banner()).toBe('none');
    // The record is this phone's own, unsealed, and it writes on.
    const sql = await sqlOf(t.fx);
    const rec = await sql.store.loadSolo(t.id.deviceId);
    expect(rec?.sealedInto).toBeUndefined();
    expect(rec?.ops.map((o) => o.counter)).toEqual([1n, 2n]);
    expect(await s.write(draft(9, 'idea 9'))).toMatchObject({ ok: true, counter: 3n });
    expect(names(s)).toEqual(['idea 1', 'idea 2', 'idea 9']);
    // A restart shows the same.
    await s.stop();
    const again = await boot(t.fx);
    expect(again.mode).toBe('solo');
    expect(names(again)).toEqual(['idea 1', 'idea 2', 'idea 9']);
    expect(again.endedCopy()).toBeNull();
  });

  it('tells the pairing screens to forget, so a later join starts clean (rerun problem C)', async () => {
    const t = await bootEnded();
    const wiped = jest.fn();
    internalsOf(t.session)?.onWiped(wiped);
    await t.session.archiveEndedAndStartSolo();
    expect(wiped).toHaveBeenCalledTimes(1);
  });

  it('keeps a copy with no ideas and still reopens writing for an inviter whose record was sealed', async () => {
    const t = await bootEnded();
    // Delete both ideas in the ended copy: a read-only copy cannot, so rebuild the fixture state instead.
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    const partner = await makePartner();
    const { coupleId } = await seedPairedInviter(fx, id, partner);
    await fx.vault.put('last-couple', coupleId);
    relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
      ...real.createRelayTransport(args),
      syncTransport: fx.sync,
      fetchTombstone: async () => null,
    }));
    const s = await boot(fx);
    fx.http.next(reply(200, {}));
    await s.leave();
    expect(names(s)).toEqual([]);
    await s.archiveEndedAndStartSolo();
    expect(s.mode).toBe('solo');
    expect(await s.write(draft(1, 'first'))).toMatchObject({ ok: true });
    expect(t.session.mode).toBe('readonly');
  });

  it('Add all offers those ideas after the next pairing', async () => {
    const t = await bootEnded();
    await t.session.archiveEndedAndStartSolo();
    await t.session.stop();
    // The next pairing makes this phone the joiner: the record is its earlier ideas.
    await seedStagedJoiner(t.fx);
    const s = await boot(t.fx);
    expect(s.mode).toBe('paired');
    expect(s.endedCopy()).toBeNull();
    const earlier = s.soloCopy();
    expect(earlier).not.toBeNull();
    const plan = planAddAll(earlier ?? s.model(), s.model(), new Set(), { skipDuplicates: false });
    expect(plan.toAdd.map((i) => i.fields['name'])).toEqual(['idea 1', 'idea 2']);
    expect(plan.duplicates).toBe(0);
  });

  it('the newest solo record is the earlier ideas when a phone holds two', async () => {
    for (const newerIsSecond of [true, false]) {
      const fx = makeFixture();
      const id = await seedIdentity(fx);
      await seedSoloOps(fx, id, 1);
      const { store } = await createSqlStore(fx.db);
      const other = Uint8Array.from({ length: 16 }, (_, i) => (newerIsSecond ? 250 : 1) + (i % 2));
      const w = createSoloWriter({ store }, { deviceId: other });
      const later = { ...draft(1, 'newer a'), hlc: (1_900_000_000_000n + 1n) << 16n };
      const later2 = { ...draft(2, 'newer b'), hlc: (1_900_000_000_000n + 2n) << 16n };
      await w.write(later);
      await w.write(later2);
      await seedStagedJoiner(fx);
      const s = await boot(fx);
      expect(s.mode).toBe('paired');
      const copy = s.soloCopy();
      expect(
        copy === null
          ? []
          : listIdeas(copy)
              .map((i) => String(i.fields['name']))
              .sort(),
      ).toEqual(['newer a', 'newer b']);
    }
  });

  it('no key or roster of the ended space survives in the new solo state', async () => {
    const t = await bootEnded();
    const before = t.fx.db.dump().join('\n').toLowerCase();
    const hex = (b: Uint8Array): string => hexOf(b).toLowerCase();
    const secrets = [
      hex(CK),
      hex(COUPLE_NONCE),
      hex(t.coupleId),
      hex(t.partner.dr.deviceId),
      hex(t.partner.dr.signPk),
    ];
    // They are there before (this is what the search is worth).
    for (const needle of secrets) expect(before).toContain(needle);
    expect(before).toContain('sam');
    await t.session.archiveEndedAndStartSolo();
    const rows = t.fx.db.dump();
    const text = rows.join('\n').toLowerCase();
    for (const needle of secrets) expect(text).not.toContain(needle);
    for (const table of ['pairing', 'sync_set', 'sync_op', 'outbox']) {
      expect(rows.filter((r) => r.startsWith(`${table} `))).toEqual([]);
    }
    expect(text).not.toContain('sam');
    const sql = await sqlOf(t.fx);
    expect(await sql.partnerName()).toBeNull();
    expect(await sql.store.load()).toBeNull();
    expect(await sql.store.loadSync(t.coupleId)).toBeNull();
    expect(await sql.ended()).toBeNull();
    // Only ideaCreate rows are in the solo ops.
    expect(rows.filter((r) => r.startsWith('solo_op ')).length).toBe(2);
  });

  it('a double tap runs once', async () => {
    const t = await bootEnded();
    const store = internalsOf(t.session)?.store();
    if (store === null || store === undefined) throw new Error('no store');
    const commit = jest.spyOn(store.store, 'commit');
    const first = t.session.archiveEndedAndStartSolo();
    const second = t.session.archiveEndedAndStartSolo();
    const settled = await Promise.allSettled([first, second]);
    expect(settled[0]?.status).toBe('fulfilled');
    expect(settled[1]?.status).toBe('rejected');
    expect((settled[1] as PromiseRejectedResult).reason).toEqual(new Error('not_available'));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(names(t.session)).toEqual(['idea 1', 'idea 2']);
    const sql = await sqlOf(t.fx);
    expect((await sql.store.loadSolo(t.id.deviceId))?.ops).toHaveLength(2);
  });

  it('refuses anything but an ended copy and changes nothing', async () => {
    // A solo phone.
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    const solo = await boot(fx);
    const rows = fx.db.dump();
    await expect(solo.archiveEndedAndStartSolo()).rejects.toThrow('not_available');
    expect(fx.db.dump()).toEqual(rows);
    // A paired phone.
    const fx2 = makeFixture();
    const id2 = await seedIdentity(fx2);
    await seedSoloOps(fx2, id2, 1);
    await seedPairedInviter(fx2, id2, await makePartner());
    const paired = await boot(fx2);
    expect(paired.mode).toBe('paired');
    const rows2 = fx2.db.dump();
    await expect(paired.archiveEndedAndStartSolo()).rejects.toThrow('not_available');
    expect(fx2.db.dump()).toEqual(rows2);
    expect(paired.mode).toBe('paired');
  });

  it('a commit that fails leaves the ended copy and says failed', async () => {
    const t = await bootEnded();
    const rows = t.fx.db.dump();
    const copy = t.session.endedCopy();
    t.fx.db.failNextStatement(1);
    await expect(t.session.archiveEndedAndStartSolo()).rejects.toThrow('failed');
    expect(t.fx.db.dump()).toEqual(rows);
    expect(t.session.mode).toBe('readonly');
    expect(t.session.endedCopy()).toEqual(copy);
    // The person can try again.
    await t.session.archiveEndedAndStartSolo();
    expect(t.session.mode).toBe('solo');
  });

  it('a commit that landed but reported an error is a success', async () => {
    const t = await bootEnded();
    const store = internalsOf(t.session)?.store();
    if (store === null || store === undefined) throw new Error('no store');
    const realCommit = store.store.commit.bind(store.store);
    jest.spyOn(store.store, 'commit').mockImplementationOnce(async (batch) => {
      await realCommit(batch);
      throw new Error('lost the answer');
    });
    await t.session.archiveEndedAndStartSolo();
    expect(t.session.mode).toBe('solo');
    expect(names(t.session)).toEqual(['idea 1', 'idea 2']);
  });

  it('a reclassify that throws after the commit landed is still a success and the phone writes on', async () => {
    const t = await bootEnded();
    // The first solo writer built on the session's own store (inside the reclassify) throws.
    const own = internalsOf(t.session)?.store()?.store;
    let threw = false;
    writerSpy.mockImplementation((...args: Parameters<typeof real.createSoloWriter>) => {
      if (!threw && args[0].store === own) {
        threw = true;
        throw new Error('boom');
      }
      return real.createSoloWriter(...args);
    });
    await expect(t.session.archiveEndedAndStartSolo()).resolves.toBeUndefined();
    // The disk is solo.
    const sql = await sqlOf(t.fx);
    expect(await sql.store.load()).toBeNull();
    expect((await sql.store.loadSolo(t.id.deviceId))?.ops).toHaveLength(2);
    // And so is the session in memory, best effort.
    expect(t.session.mode).toBe('solo');
    expect(t.session.endedCopy()).toBeNull();
    expect(names(t.session)).toEqual(['idea 1', 'idea 2']);
    expect(threw).toBe(true);
    expect(await t.session.write(draft(9, 'idea 9'))).toMatchObject({ ok: true, counter: 3n });
    await t.session.stop();
    const again = await boot(t.fx);
    expect(again.mode).toBe('solo');
    expect(names(again)).toEqual(['idea 1', 'idea 2', 'idea 9']);
  });
});

describe('scrubbing after the archive', () => {
  it('the ended row, the partner name and the old key are gone from the file and the log', async () => {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'buridan-archive-'));
    const path = nodePath.join(dir, 'db.sqlite');
    const fx = makeFixture(path);
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 2);
    const partner = await makePartner();
    const { coupleId } = await seedPairedInviter(fx, id, partner);
    await fx.vault.put('last-couple', coupleId);
    await (await createSqlStore(fx.db)).setPartnerName('Linger-Partner-Name-0123');
    relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
      ...real.createRelayTransport(args),
      syncTransport: fx.sync,
      fetchTombstone: async () => null,
    }));
    const s = await boot(fx);
    fx.http.next(reply(200, {}));
    await s.leave();
    const image = (): Uint8Array => {
      const parts = [path, `${path}-wal`]
        .filter((f) => fs.existsSync(f))
        .map((f) => fs.readFileSync(f));
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    };
    const name = utf8('Linger-Partner-Name-0123');
    // Control: the bytes are there before.
    expect(bytesHave(image(), CK)).toBe(true);
    expect(bytesHave(image(), name)).toBe(true);
    await s.archiveEndedAndStartSolo();
    expect(bytesHave(image(), CK)).toBe(false);
    expect(bytesHave(image(), name)).toBe(false);
    expect(bytesHave(image(), utf8('0:self'))).toBe(false);
    await s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(s.mode).toBe('solo');
  });

  it('a scrub that fails does not fail Start a new list', async () => {
    const t = await bootEnded();
    const sql = internalsOf(t.session)?.store();
    if (sql === null || sql === undefined) throw new Error('no store');
    jest.spyOn(sql, 'scrub').mockRejectedValue(new Error('busy'));
    await expect(t.session.archiveEndedAndStartSolo()).resolves.toBeUndefined();
    expect(t.session.mode).toBe('solo');
  });

  it('calls clearEnded, clearPartnerName, scrub in that order after the commit', async () => {
    const t = await bootEnded();
    const sql = internalsOf(t.session)?.store();
    if (sql === null || sql === undefined) throw new Error('no store');
    const order: string[] = [];
    const realCommit = sql.store.commit.bind(sql.store);
    jest.spyOn(sql.store, 'commit').mockImplementation(async (b) => {
      order.push('commit');
      await realCommit(b);
    });
    const clearEnded = sql.clearEnded.bind(sql);
    const clearName = sql.clearPartnerName.bind(sql);
    const scrub = sql.scrub.bind(sql);
    jest.spyOn(sql, 'clearEnded').mockImplementation(async () => {
      order.push('clearEnded');
      await clearEnded();
    });
    jest.spyOn(sql, 'clearPartnerName').mockImplementation(async () => {
      order.push('clearPartnerName');
      await clearName();
    });
    jest.spyOn(sql, 'scrub').mockImplementation(async () => {
      order.push('scrub');
      await scrub();
    });
    await t.session.archiveEndedAndStartSolo();
    expect(order).toEqual(['commit', 'clearEnded', 'clearPartnerName', 'scrub']);
  });

  it('a database holding a 0:self row boots as not ended and the row is removed', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    fx.db.raw.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('ended', '0:self')");
    const s = await boot(fx);
    expect(s.mode).toBe('solo');
    expect(s.endedCopy()).toBeNull();
    expect(await (await sqlOf(fx)).ended()).toBeNull();
  });
});

/** Makes every database call reject once `limit` write calls were made since arming ("the process died"). */
function armKill(fx: Fixture, limit: number): { writes(): number; disarm(): void } {
  const db = fx.db;
  const orig = {
    run: db.run.bind(db),
    exec: db.exec.bind(db),
    all: db.all.bind(db),
    transaction: db.transaction.bind(db),
  } as const;
  let writes = 0;
  let dead = false;
  const gate = (): void => {
    if (dead) throw new Error('killed');
  };
  const write = (): void => {
    gate();
    writes += 1;
    if (writes > limit) {
      dead = true;
      throw new Error('killed');
    }
  };
  db.run = ((sql: string, params?: never) => {
    write();
    return orig.run(sql, params);
  }) as typeof db.run;
  db.exec = ((sql: string) => {
    write();
    return orig.exec(sql);
  }) as typeof db.exec;
  db.transaction = ((fn: never) => {
    write();
    return orig.transaction(fn);
  }) as typeof db.transaction;
  db.all = ((sql: string, params?: never) => {
    gate();
    return orig.all(sql, params);
  }) as typeof db.all;
  return {
    writes: () => writes,
    disarm() {
      Object.assign(db, orig);
    },
  };
}

describe('a kill halfway leaves either the old state or the new, never neither', () => {
  async function judge(fx: Fixture, coupleId: Uint8Array): Promise<'old' | 'new'> {
    const s = await boot(fx);
    const sql = await sqlOf(fx);
    const pairing = await sql.store.load();
    const sync = await sql.store.loadSync(coupleId);
    if (s.mode === 'readonly') {
      // OLD: the same ended copy, the pairing record and the sync set whole.
      expect(s.endedCopy()?.by).toBe('self');
      expect(names(s)).toEqual(['idea 1', 'idea 2']);
      expect(pairing?.phase).toBe('final');
      expect(sync).not.toBeNull();
      expect((await sql.ended())?.atMs).not.toBe(0n);
      return 'old';
    }
    // NEW: solo, the same two ideas, nothing of the old space, and a healed ended row.
    expect(s.mode).toBe('solo');
    expect(s.boot).toBe('normal');
    expect(names(s)).toEqual(['idea 1', 'idea 2']);
    expect(s.endedCopy()).toBeNull();
    expect(pairing).toBeNull();
    expect(sync).toBeNull();
    expect(await sql.ended()).toBeNull();
    expect(await s.write(draft(9, 'idea 9'))).toMatchObject({ ok: true });
    return 'new';
  }

  it('killing the process at every database write of the operation', async () => {
    // How many writes an uninterrupted run makes.
    const probe = await bootEnded();
    const counter = armKill(probe.fx, Number.POSITIVE_INFINITY);
    await probe.session.archiveEndedAndStartSolo();
    const total = counter.writes();
    counter.disarm();
    expect(total).toBeGreaterThanOrEqual(3);

    const outcomes: string[] = [];
    for (let limit = 0; limit <= total; limit++) {
      const t = await bootEnded();
      const kill = armKill(t.fx, limit);
      await t.session.archiveEndedAndStartSolo().catch(() => undefined);
      kill.disarm();
      await t.session.stop();
      outcomes.push(await judge(t.fx, t.coupleId));
    }
    // The commit is the first write: before it the old state, from it on the new.
    expect(outcomes[0]).toBe('old');
    expect(outcomes.slice(1).every((o) => o === 'new')).toBe(true);
  });

  it('a failure inside the commit at every statement leaves the old state whole', async () => {
    let tripped = 0;
    for (let n = 1; n <= 60; n++) {
      const t = await bootEnded();
      const rows = t.fx.db.dump();
      t.fx.db.failNextStatement(n);
      const outcome = await t.session.archiveEndedAndStartSolo().then(
        () => 'ok',
        () => 'failed',
      );
      if (outcome === 'ok') break;
      tripped += 1;
      expect(t.fx.db.dump()).toEqual(rows);
      await t.session.stop();
      expect(await judge(t.fx, t.coupleId)).toBe('old');
    }
    expect(tripped).toBeGreaterThanOrEqual(5);
  });

  it('a kill after the commit and before the ended row is cleared never makes the next space read-only', async () => {
    const t = await bootEnded();
    const kill = armKill(t.fx, 1);
    await t.session.archiveEndedAndStartSolo().catch(() => undefined);
    kill.disarm();
    await t.session.stop();
    // The commit landed, the stale ended row is still the real one.
    const sql = await sqlOf(t.fx);
    expect((await sql.ended())?.atMs).not.toBe(0n);
    expect(await sql.store.load()).toBeNull();
    // The next boot heals it, and a space paired later is a normal paired space.
    expect(await judge(t.fx, t.coupleId)).toBe('new');
    await seedStagedJoiner(t.fx);
    const next = await boot(t.fx);
    expect(next.mode).toBe('paired');
    expect(next.endedCopy()).toBeNull();
  });

  it('a clear that failed in this run is retried and never makes the next space read-only', async () => {
    const t = await bootEnded();
    const sql = internalsOf(t.session)?.store();
    if (sql === null || sql === undefined) throw new Error('no store');
    const failing = jest.spyOn(sql, 'clearEnded').mockRejectedValue(new Error('disk'));
    await t.session.archiveEndedAndStartSolo();
    expect(t.session.mode).toBe('solo');
    expect((await sql.ended())?.atMs).not.toBe(0n);
    failing.mockRestore();
    // A new pairing finishes in the same run.
    await seedStagedJoiner(t.fx);
    await internalsOf(t.session)?.pairingChanged();
    await flush();
    expect(t.session.mode).toBe('paired');
    expect(t.session.endedCopy()).toBeNull();
    expect(await sql.ended()).toBeNull();
  });
});
