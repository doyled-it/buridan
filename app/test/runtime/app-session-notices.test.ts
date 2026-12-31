import { createRelayTransport, createSyncClient } from '@buridan/core';
import type { SyncCloseReason, SyncClient, SyncTransport, SyncUiNotice } from '@buridan/core';
import { createAppSession } from '../../src/runtime/app-session';
import type { AppSession } from '../../src/runtime/app-session';
import {
  DEV_CONFIG,
  makeFixture,
  makePartner,
  seedIdentity,
  seedPairedInviter,
  seedSoloOps,
} from './session-fixtures';

// The spies wrap the real functions, so the real sync client runs. A test reaches the client the
// session built through the spy's results, and the callbacks the session handed it through the
// spy's arguments.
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

/** A sync transport a test scripts: every `open` answers the next queued close, else `network`. */
class ScriptedSync implements SyncTransport {
  readonly script: SyncCloseReason[] = [];
  async open(): Promise<{ ok: false; reason: SyncCloseReason }> {
    return { ok: false, reason: this.script.shift() ?? { kind: 'network' } };
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
};

type Callbacks = {
  onNotice(n: SyncUiNotice): void;
  onNoticeCleared(n: { code: SyncUiNotice['code']; device?: string }): void;
};

type Paired = {
  session: AppSession;
  sync: ScriptedSync;
  /** The sync client the session built. */
  client: SyncClient;
  /** What the session handed the client to call. */
  callbacks: Callbacks;
  reconnect(): void;
};

async function bootPaired(): Promise<Paired> {
  const fx = makeFixture();
  const id = await seedIdentity(fx);
  await seedSoloOps(fx, id, 1);
  const partner = await makePartner();
  const { coupleId } = await seedPairedInviter(fx, id, partner);
  await fx.vault.put('last-couple', coupleId);
  const sync = new ScriptedSync();
  relaySpy.mockImplementation((args: Parameters<typeof real.createRelayTransport>[0]) => ({
    ...real.createRelayTransport(args),
    syncTransport: sync,
    fetchTombstone: async () => null,
  }));
  const session = await createAppSession({ platform: fx.platform, config: DEV_CONFIG });
  await flush();
  expect(session.mode).toBe('paired');
  expect(syncSpy).toHaveBeenCalledTimes(1);
  const client = syncSpy.mock.results[0]?.value as SyncClient;
  const callbacks = syncSpy.mock.calls[0]?.[1] as Callbacks;
  return {
    session,
    sync,
    client,
    callbacks,
    reconnect: () => fx.timers[fx.timers.length - 1]?.fire('reconnect'),
  };
}

const PARTNER_DEVICE = 'ab'.repeat(16);

describe('AppSession.notices', () => {
  it('notices is empty when solo', async () => {
    const fx = makeFixture();
    await seedIdentity(fx);
    const session = await createAppSession({ platform: fx.platform, config: DEV_CONFIG });
    expect(session.mode).toBe('solo');
    expect(session.notices()).toEqual([]);
    expect(syncSpy).not.toHaveBeenCalled();
  });

  it('notices is empty when paired and the client has none', async () => {
    const t = await bootPaired();
    expect(t.session.notices()).toEqual([]);
  });

  it('notices returns clock_skew with serverTimeMs after the relay reports skew', async () => {
    const t = await bootPaired();
    t.sync.script.push({ kind: 'clock_skew', serverTimeMs: 1_900_000_000_000n });
    t.reconnect();
    await flush();
    expect(t.session.notices()).toEqual([{ code: 'clock_skew', serverTimeMs: 1_900_000_000_000n }]);
  });

  it('notices returns equivocation with the partner device id', async () => {
    const t = await bootPaired();
    jest
      .spyOn(t.client, 'notices')
      .mockReturnValue([{ code: 'equivocation', device: PARTNER_DEVICE }]);
    expect(t.session.notices()).toEqual([{ code: 'equivocation', device: PARTNER_DEVICE }]);
  });

  it('notices clears after the client clears the condition', async () => {
    const t = await bootPaired();
    t.sync.script.push({ kind: 'clock_skew', serverTimeMs: 1_900_000_000_000n });
    t.reconnect();
    await flush();
    expect(t.session.notices()).toHaveLength(1);
    // The client's own clearing path: a connection that comes up clears clock_skew.
    const spy = jest.spyOn(t.client, 'notices').mockReturnValue([]);
    t.callbacks.onNoticeCleared({ code: 'clock_skew' });
    expect(t.session.notices()).toEqual([]);
    spy.mockRestore();
  });

  it('the subscribe callback fires when a notice appears', async () => {
    const t = await bootPaired();
    const seen: SyncUiNotice[][] = [];
    const off = t.session.subscribe(() => seen.push([...t.session.notices()]));
    t.sync.script.push({ kind: 'clock_skew', serverTimeMs: 1_900_000_000_000n });
    t.reconnect();
    await flush();
    expect(seen.some((s) => s.some((n) => n.code === 'clock_skew'))).toBe(true);
    off();
  });

  it('the returned array is not the client internal array', async () => {
    const t = await bootPaired();
    const internal: SyncUiNotice[] = [{ code: 'equivocation', device: PARTNER_DEVICE }];
    jest.spyOn(t.client, 'notices').mockReturnValue(internal);
    const got = t.session.notices() as SyncUiNotice[];
    expect(got).not.toBe(internal);
    got.push({ code: 'gap' });
    got.length = 0;
    expect(t.session.notices()).toEqual([{ code: 'equivocation', device: PARTNER_DEVICE }]);
    expect(internal).toHaveLength(1);
    // The entries are copies too, so a screen cannot rewrite the client's notice in place.
    const first = t.session.notices()[0] as { code: string };
    (first as { code: string }).code = 'changed';
    expect(internal[0]?.code).toBe('equivocation');
  });
});
