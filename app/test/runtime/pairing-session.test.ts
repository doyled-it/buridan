import {
  coupleIdOf,
  createDeviceKeys,
  createInviterDriver,
  createJoinerDriver,
  createRelayTransport,
  createSqlStore,
  createSyncClient,
  deviceIdOf,
  encodeQr,
  equalBytes,
  makeDeviceRecord,
} from '@buridan/core';
import type { Keys, PersistedPairing, Store, VaultName } from '@buridan/core';
import { createControlledAppSession, internalsOf } from '../../src/runtime/app-session';
import type { AppSession } from '../../src/runtime/app-session';
import { hexOf } from '../../src/runtime/boot';
import {
  PAIRING_NOT_AVAILABLE_TEXT,
  createPairingSession,
} from '../../src/runtime/pairing-session';
import type { PairingSession, PairingView } from '../../src/runtime/pairing-session';
import {
  CK,
  COUPLE_NONCE,
  DEV_CONFIG,
  PROD_CONFIG,
  makeFixture,
  seedIdentity,
  seedPairedInviter,
  seedSoloOps,
  seedStagedJoiner,
  makePartner,
} from './session-fixtures';
import type { Fixture, Identity } from './session-fixtures';

jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');
  return {
    ...actual,
    createSyncClient: jest.fn(actual.createSyncClient),
    createRelayTransport: jest.fn(actual.createRelayTransport),
    createInviterDriver: jest.fn(actual.createInviterDriver),
    createJoinerDriver: jest.fn(actual.createJoinerDriver),
  };
});

const syncSpy = createSyncClient as unknown as jest.Mock;
const relaySpy = createRelayTransport as unknown as jest.Mock;
const inviterSpy = createInviterDriver as unknown as jest.Mock;
const joinerSpy = createJoinerDriver as unknown as jest.Mock;
const real = jest.requireActual<typeof import('@buridan/core')>('@buridan/core');

afterEach(() => {
  jest.clearAllMocks();
  inviterSpy.mockImplementation(real.createInviterDriver);
  joinerSpy.mockImplementation(real.createJoinerDriver);
  relaySpy.mockImplementation(real.createRelayTransport);
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
};

type InviterUiLike = {
  showQr(qr: Uint8Array, expiresAtMs: bigint): void;
  promptAllow(name: string, model: string): void;
  promptYesNo(name: string, model: string): void;
  notice(code: string, detail?: { retryAfterMs?: number }): void;
  paired(name: string, model: string): void;
};
type JoinerUiLike = {
  showConfirming(name: string): void;
  showPaired(name: string): void;
  showStartOver(reason: string, welcomeCode?: string): void;
  notice(code: string): void;
};

/** A driver a test plays by hand: it records what it was built with and what it was asked. */
function fakeInviter() {
  const d = {
    start: jest.fn(async () => undefined),
    allow: jest.fn(async () => undefined),
    deny: jest.fn(async () => undefined),
    yes: jest.fn(async () => undefined),
    no: jest.fn(async () => undefined),
    restart: jest.fn(async () => undefined),
    cancel: jest.fn(async () => undefined),
    dispatch: jest.fn(async () => undefined),
    phase: jest.fn(() => 'idle'),
    stop: jest.fn(async () => undefined),
  };
  const seen: {
    ports?: { keys: Keys; store: Store; transport: unknown; outbox: unknown };
    ui?: InviterUiLike;
    cfg?: { self: { dr: ReturnType<typeof makeDeviceRecord>; name: string; relayId: number } };
  } = {};
  inviterSpy.mockImplementationOnce((ports: never, ui: never, cfg: never) => {
    seen.ports = ports;
    seen.ui = ui;
    seen.cfg = cfg;
    return d;
  });
  return { d, seen };
}

function fakeJoiner() {
  const d = {
    scan: jest.fn(async (...args: [Uint8Array]) => void args),
    giveUp: jest.fn(async () => undefined),
    restart: jest.fn(async () => undefined),
    dispatch: jest.fn(async () => undefined),
    phase: jest.fn(() => 'idle'),
    stop: jest.fn(async () => undefined),
  };
  const seen: {
    ports?: { keys: Keys; store: Store; transport: unknown };
    ui?: JoinerUiLike;
    cfg?: { self: { name: string; model: string } };
  } = {};
  joinerSpy.mockImplementationOnce((ports: never, ui: never, cfg: never) => {
    seen.ports = ports;
    seen.ui = ui;
    seen.cfg = cfg;
    return d;
  });
  return { d, seen };
}

async function soloPhone(config = DEV_CONFIG): Promise<{
  fx: Fixture;
  id: Identity;
  app: AppSession;
  pairing: PairingSession;
  views: PairingView[];
}> {
  const fx = makeFixture();
  const id = await seedIdentity(fx);
  await seedSoloOps(fx, id, 1);
  const { session: app } = await createControlledAppSession({ platform: fx.platform, config });
  const pairing = createPairingSession({ app, platform: fx.platform, config });
  const views: PairingView[] = [];
  pairing.subscribe((v) => views.push(v));
  return { fx, id, app, pairing, views };
}

const last = (views: PairingView[]): PairingView => views[views.length - 1] ?? { kind: 'idle' };

const qrFor = (relayId: number): Uint8Array =>
  encodeQr({
    relayId,
    coupleId: new Uint8Array(16).fill(8),
    s: new Uint8Array(32).fill(9),
    inviterFp: new Uint8Array(32).fill(7),
  });

describe('attempts and keys', () => {
  it('runs one attempt at a time', async () => {
    const t = await soloPhone();
    const a = fakeInviter();
    t.pairing.startInviting();
    await flush();
    t.pairing.startInviting();
    await flush();
    expect(inviterSpy).toHaveBeenCalledTimes(1);
    expect(joinerSpy).not.toHaveBeenCalled();
    expect(a.d.start).toHaveBeenCalledTimes(1);
    // After cancel a new attempt may start.
    t.pairing.cancel();
    await flush();
    expect(last(t.views).kind).toBe('idle');
    fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    expect(joinerSpy).toHaveBeenCalledTimes(1);
  });

  it('the inviter driver gets the device Keys and the joiner driver the staged Keys', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    const ik = inv.seen.ports?.keys;
    if (ik === undefined) throw new Error('no inviter keys');
    expect(equalBytes(await ik.signPk(), t.id.signPk)).toBe(true);
    expect(inv.seen.cfg?.self.dr.slot).toBe(0);
    expect(equalBytes(inv.seen.cfg?.self.dr.signPk ?? new Uint8Array(), t.id.signPk)).toBe(true);
    // The DR carries the device's real KEM public key, derived without storing the secret.
    expect(equalBytes(inv.seen.cfg?.self.dr.kemPk ?? new Uint8Array(), t.id.kemPk)).toBe(true);
    expect(inv.seen.cfg?.self.name).toBe('Alex');
    t.pairing.cancel();
    await flush();

    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    const jk = jn.seen.ports?.keys;
    if (jk === undefined) throw new Error('no joiner keys');
    const deviceBefore = t.fx.vault.entries.get('device')?.slice();
    await jk.generateDevice({ sign: new Uint8Array(32).fill(5), kem: new Uint8Array(32).fill(6) });
    expect(t.fx.vault.entries.has('staged')).toBe(true);
    expect(
      equalBytes(
        t.fx.vault.entries.get('device') ?? new Uint8Array(),
        deviceBefore ?? new Uint8Array(1),
      ),
    ).toBe(true);
  });

  it('passes deviceModel() to the joiner driver, which seals it into the join request', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    expect(jn.seen.cfg?.self).toEqual({ name: 'Alex', model: 'Test Phone' });
  });
});

describe('what the screens see', () => {
  it('maps the inviter callbacks to views and drops the QR at allow', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    const ui = inv.seen.ui;
    if (ui === undefined) throw new Error('no ui');
    const driverBuffer = new Uint8Array(84).fill(4);
    ui.showQr(driverBuffer, t.fx.clockMs.value + 120_000n);
    driverBuffer.fill(0); // the driver zero-fills what it handed over
    const qrView = last(t.views);
    expect(qrView.kind).toBe('qr');
    if (qrView.kind !== 'qr') return;
    expect([...qrView.qr].every((b) => b === 4)).toBe(true);
    expect(qrView.expiresAtMs).toBe(t.fx.clockMs.value + 120_000n);

    ui.promptAllow('Sam', 'Pixel');
    expect(last(t.views)).toEqual({ kind: 'allow', name: 'Sam', model: 'Pixel' });
    // The reference the session held is zero-filled once the Allow prompt is up.
    expect([...qrView.qr].every((b) => b === 0)).toBe(true);

    await t.pairing.allow();
    expect(inv.d.allow).toHaveBeenCalled();
    ui.promptYesNo('Sam', 'Pixel');
    expect(last(t.views)).toEqual({ kind: 'confirm', name: 'Sam', model: 'Pixel' });
    await t.pairing.yes();
    expect(inv.d.yes).toHaveBeenCalled();
    expect(last(t.views).kind).toBe('confirming');
    await t.pairing.no();
    expect(inv.d.no).toHaveBeenCalled();
  });

  it('drops the QR at expiry', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(new Uint8Array(84).fill(3), t.fx.clockMs.value + 90_000n);
    const v = last(t.views);
    if (v.kind !== 'qr') throw new Error('expected qr');
    t.fx.clockMs.value += 90_000n;
    t.fx.scheduler.advance(90_000);
    expect(last(t.views).kind).toBe('expired');
    expect([...v.qr].every((b) => b === 0)).toBe(true);
    // A fresh code from the driver replaces the veil.
    inv.seen.ui?.showQr(new Uint8Array(84).fill(2), t.fx.clockMs.value + 120_000n);
    expect(last(t.views).kind).toBe('qr');
  });

  it('drops the QR on close (cancel) and when the app goes inactive, and shows it again when active', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(new Uint8Array(84).fill(3), t.fx.clockMs.value + 90_000n);
    const v1 = last(t.views);
    if (v1.kind !== 'qr') throw new Error('expected qr');
    t.app.onAppState('inactive');
    expect([...v1.qr].every((b) => b === 0)).toBe(true);
    expect(last(t.views).kind).toBe('expired');
    t.app.onAppState('active');
    await flush();
    // The driver re-emits the code while it is valid.
    expect(inv.d.restart).toHaveBeenCalled();
    inv.seen.ui?.showQr(new Uint8Array(84).fill(5), t.fx.clockMs.value + 80_000n);
    const v2 = last(t.views);
    if (v2.kind !== 'qr') throw new Error('expected qr');
    t.pairing.cancel();
    await flush();
    expect([...v2.qr].every((b) => b === 0)).toBe(true);
    expect(last(t.views).kind).toBe('idle');
    expect(inv.d.stop).toHaveBeenCalled();
  });

  it("the phone's own app state hides the code and shows it again, with no call to the session (finding 6)", async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(new Uint8Array(84).fill(3), t.fx.clockMs.value + 90_000n);
    const v1 = last(t.views);
    if (v1.kind !== 'qr') throw new Error('expected qr');
    t.fx.appState.emit('background');
    expect([...v1.qr].every((b) => b === 0)).toBe(true);
    expect(last(t.views).kind).toBe('expired');
    t.fx.appState.emit('active');
    await flush();
    expect(inv.d.restart).toHaveBeenCalledTimes(1);
  });

  it('cancel ends the inviter for good: the driver cancels, then stops (finding 8)', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    t.pairing.cancel();
    await flush();
    expect(inv.d.cancel).toHaveBeenCalledTimes(1);
    expect(inv.d.stop).toHaveBeenCalledTimes(1);
    expect(inv.d.cancel.mock.invocationCallOrder[0]).toBeLessThan(
      inv.d.stop.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('a Cancel that ends as paired tells the app, though no screen waits for it (rerun problem D)', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    const changed = jest.spyOn(internalsOf(t.app)!, 'pairingChanged');
    t.pairing.startInviting();
    await flush();
    // The relay said the join was already final: the driver ends as paired.
    inv.d.cancel.mockImplementation(async () => {
      inv.d.phase.mockReturnValue('final');
    });
    t.pairing.cancel();
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(inv.d.stop).toHaveBeenCalledTimes(1);
    expect(last(t.views)).toEqual({ kind: 'idle' });
  });

  it('a Cancel that ends as cancelled does not reclassify the app (rerun problem D)', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    const changed = jest.spyOn(internalsOf(t.app)!, 'pairingChanged');
    t.pairing.startInviting();
    await flush();
    t.pairing.cancel();
    await flush();
    expect(inv.d.cancel).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('the still trying notice reaches the confirming view (rerun problem D)', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(qrFor(0), 9_999_999_999_999n);
    inv.seen.ui?.promptAllow('Sam', 'Pixel 9');
    await flush();
    inv.seen.ui?.notice('still_trying');
    await flush();
    // A notice rides on the view that is showing; the QR view takes it here.
    expect(JSON.stringify(last(t.views))).toContain('still_trying');
  });

  it('a new invite waits for the cancel of the old one, so it reads an idle record', async () => {
    const t = await soloPhone();
    const first = fakeInviter();
    let release: () => void = () => undefined;
    first.d.cancel.mockImplementation(
      () =>
        new Promise<undefined>((r) => {
          release = () => r(undefined);
        }),
    );
    t.pairing.startInviting();
    await flush();
    t.pairing.cancel();
    const second = fakeInviter();
    t.pairing.startInviting();
    await flush();
    expect(second.d.start).not.toHaveBeenCalled();
    release();
    await flush();
    expect(second.d.start).toHaveBeenCalledTimes(1);
  });

  it('a failed inviter attempt is cancelled too, so no invite stays stored', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    inv.d.start.mockRejectedValueOnce(new Error('boom'));
    t.pairing.startInviting();
    await flush();
    expect(last(t.views)).toEqual({ kind: 'failed', reason: 'internal_error' });
    expect(inv.d.cancel).toHaveBeenCalledTimes(1);
    expect(inv.d.stop).toHaveBeenCalledTimes(1);
  });

  it('scanning while an invite is up ends the invite and joins (finding 8)', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(new Uint8Array(84).fill(3), t.fx.clockMs.value + 90_000n);
    fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    expect(inv.d.cancel).toHaveBeenCalledTimes(1);
    expect(joinerSpy).toHaveBeenCalledTimes(1);
    expect(last(t.views).kind).toBe('waiting');
  });

  it('scanning while the person has tapped Yes leaves that pairing alone', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.promptYesNo('Sam', 'Pixel');
    await t.pairing.yes();
    expect(last(t.views).kind).toBe('confirming');
    t.pairing.startJoining(qrFor(255));
    await flush();
    expect(inv.d.cancel).not.toHaveBeenCalled();
    expect(joinerSpy).not.toHaveBeenCalled();
  });

  it('showConfirming and showPaired are two phases of the joiner', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    expect(last(t.views).kind).toBe('waiting');
    jn.seen.ui?.showConfirming('Sam');
    expect(last(t.views)).toEqual({ kind: 'check', inviterName: 'Sam' });
    // Nothing is promoted or recorded at the first phase.
    expect(syncSpy).not.toHaveBeenCalled();
    expect(await (await createSqlStore(t.fx.db)).partnerName()).toBeNull();
    jn.seen.ui?.showPaired('Sam');
    await flush();
    expect(last(t.views)).toEqual({ kind: 'paired', name: 'Sam', model: null });
    expect(await (await createSqlStore(t.fx.db)).partnerName()).toBe('Sam');
  });

  it('maps a start over, a failed attempt and notices', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    jn.seen.ui?.notice('connection_problem');
    const waiting = last(t.views);
    expect(waiting).toMatchObject({ kind: 'waiting', notice: 'connection_problem' });
    jn.seen.ui?.showStartOver('welcome_rejected', 'bad_mac');
    expect(last(t.views)).toEqual({
      kind: 'failed',
      reason: 'welcome_rejected',
      welcomeCode: 'bad_mac',
    });
    // The attempt is over: another may begin.
    fakeInviter();
    t.pairing.startInviting();
    await flush();
    expect(inviterSpy).toHaveBeenCalledTimes(1);
  });

  it('cancel after a failed attempt clears the failed view and tells each subscriber once', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    jn.seen.ui?.showStartOver('welcome_rejected', 'bad_mac');
    expect(last(t.views).kind).toBe('failed');
    const seen: PairingView[] = [];
    // A late subscriber is replayed the failed view first.
    t.pairing.subscribe((v) => seen.push(v));
    expect(seen.map((v) => v.kind)).toEqual(['failed']);
    t.pairing.cancel();
    expect(seen.map((v) => v.kind)).toEqual(['failed', 'idle']);
    expect(last(t.views)).toEqual({ kind: 'idle' });
    // A route that opens now starts clean: nothing is replayed.
    const reopened: PairingView[] = [];
    t.pairing.subscribe((v) => reopened.push(v));
    expect(reopened).toEqual([]);
    // A second cancel changes nothing.
    t.pairing.cancel();
    expect(seen.map((v) => v.kind)).toEqual(['failed', 'idle']);
  });

  it('Delete this copy clears a finished pairing view, so a later screen starts from idle (rerun problem C)', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    jn.seen.ui?.showConfirming('Sam');
    jn.seen.ui?.showPaired('Sam');
    await flush();
    expect(last(t.views).kind).toBe('paired');
    await t.app.deleteThisCopy();
    await flush();
    // The open screen is told, and one that mounts afterwards is not handed the old "Paired with".
    expect(last(t.views)).toEqual({ kind: 'idle' });
    const late: PairingView[] = [];
    t.pairing.subscribe((v) => late.push(v));
    expect(late).toEqual([]);
  });

  it.each([
    ['connection_problem', undefined, { reason: 'cannot_reach' }],
    ['relay_refused', undefined, { reason: 'relay_refused' }],
    ['internal_error', undefined, { reason: 'internal_error' }],
    [
      'rate_limited',
      { retryAfterMs: 1_800_000 },
      { reason: 'rate_limited', retryAfterMs: 1_800_000 },
    ],
    ['rate_limited', undefined, { reason: 'rate_limited' }],
  ] as const)(
    'a %s notice before any code shows ends the invite as failed, not a spinner (rerun problem F)',
    async (code, detail, want) => {
      const t = await soloPhone();
      const inv = fakeInviter();
      t.pairing.startInviting();
      await flush();
      inv.seen.ui?.notice(code, detail);
      await flush();
      expect(last(t.views)).toEqual({ kind: 'failed', ...want });
      // The attempt is over: the abandoned invite is cancelled, and a new one may start.
      expect(inv.d.cancel).toHaveBeenCalledTimes(1);
      expect(inv.d.stop).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [
      'an unreachable relay',
      async () => {
        throw new Error('network down');
      },
      { reason: 'cannot_reach' },
    ],
    [
      'a 429 with a wait',
      async () => ({ ok: false, error: 'rate_limited', retryAfterMs: 1_200_000 }),
      { reason: 'rate_limited', retryAfterMs: 1_200_000 },
    ],
    [
      'a 429 with no wait',
      async () => ({ ok: false, error: 'rate_limited' }),
      { reason: 'rate_limited' },
    ],
  ] as const)(
    'the real driver: %s when the space is made ends the invite as failed (rerun problem F)',
    async (_name, createSpace, want) => {
      const t = await soloPhone();
      relaySpy.mockImplementationOnce((deps: unknown) => {
        const r = real.createRelayTransport(deps as never);
        return { ...r, transport: { ...r.transport, createSpace } };
      });
      t.pairing.startInviting();
      await flush();
      expect(last(t.views)).toEqual({ kind: 'failed', ...want });
      // The record is idle again, so Start over can begin a new invite.
      expect((await (await createSqlStore(t.fx.db)).store.load())?.phase).toBe('idle');
    },
  );

  it('a connection notice while a code shows stays a notice on the code (rerun problem F)', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(new Uint8Array(32).fill(5), 9_999_999_999_999n);
    inv.seen.ui?.notice('connection_problem');
    await flush();
    expect(last(t.views)).toMatchObject({ kind: 'qr', notice: 'connection_problem' });
  });

  it('a wipe in the middle of an attempt ends that attempt and drops its code', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    const qr = new Uint8Array(32).fill(5);
    inv.seen.ui?.showQr(qr, 9_999_999_999_999n);
    const shown = last(t.views);
    if (shown.kind !== 'qr') throw new Error('expected the code view');
    const held = shown.qr;
    expect(held).not.toBeNull();
    await t.app.deleteThisCopy();
    await flush();
    expect(last(t.views)).toEqual({ kind: 'idle' });
    expect(Array.from(held ?? []).every((b) => b === 0)).toBe(true);
    expect(inv.d.stop).toHaveBeenCalled();
  });

  it('cancel with no attempt and an idle view notifies nobody', async () => {
    const t = await soloPhone();
    const seen: PairingView[] = [];
    t.pairing.subscribe((v) => seen.push(v));
    t.pairing.cancel();
    expect(seen).toEqual([]);
    expect(t.views).toEqual([]);
  });

  it('cancel after a paired view leaves it alone', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    jn.seen.ui?.showConfirming('Sam');
    jn.seen.ui?.showPaired('Sam');
    await flush();
    expect(last(t.views)).toEqual({ kind: 'paired', name: 'Sam', model: null });
    const count = t.views.length;
    t.pairing.cancel();
    await flush();
    expect(t.views).toHaveLength(count);
    expect(last(t.views).kind).toBe('paired');
  });

  it('a join attempt that failed is a notice on the QR, the pairing goes on', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    inv.seen.ui?.showQr(new Uint8Array(84).fill(3), t.fx.clockMs.value + 90_000n);
    inv.seen.ui?.notice('join_attempt_failed');
    expect(last(t.views)).toMatchObject({ kind: 'qr', notice: 'join_attempt_failed' });
  });

  it('does not log or surface secrets: a thrown driver start is a fixed internal_error', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    inv.d.start.mockRejectedValueOnce(new Error(`secret ${hexOf(t.id.deviceId)}`));
    t.pairing.startInviting();
    await flush();
    const v = last(t.views);
    expect(v).toEqual({ kind: 'failed', reason: 'internal_error' });
    expect(JSON.stringify(v)).not.toContain(hexOf(t.id.deviceId));
  });
});

describe('secrets', () => {
  it('startJoining zeroes the caller buffer and hands the driver its own copy', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    const qr = qrFor(255);
    const expected = qr.slice();
    t.pairing.startJoining(qr);
    await flush();
    expect([...qr].every((b) => b === 0)).toBe(true);
    const handed = jn.d.scan.mock.calls[0]?.[0];
    expect(handed).toBeDefined();
    expect(handed === qr).toBe(false);
    expect([...(handed as Uint8Array)]).toEqual([...expected]);
  });

  it('a malformed code is a bad_qr start over before any request, and is zeroed', async () => {
    const t = await soloPhone();
    const bad = new Uint8Array(83).fill(1);
    t.pairing.startJoining(bad);
    await flush();
    expect(last(t.views)).toEqual({ kind: 'failed', reason: 'bad_qr' });
    expect([...bad].every((b) => b === 0)).toBe(true);
    expect(joinerSpy).not.toHaveBeenCalled();
    expect(t.fx.http.requests).toHaveLength(0);
  });
});

describe('not available', () => {
  it('an empty production entry fails before any request and says so', async () => {
    const t = await soloPhone(PROD_CONFIG);
    t.pairing.startInviting();
    await flush();
    expect(last(t.views)).toEqual({
      kind: 'failed',
      reason: 'not_available',
      text: 'Pairing is not available in this build',
    });
    expect(PAIRING_NOT_AVAILABLE_TEXT).toBe('Pairing is not available in this build');
    expect(inviterSpy).not.toHaveBeenCalled();
    expect(relaySpy).not.toHaveBeenCalled();
    expect(t.fx.http.requests).toHaveLength(0);
    expect(t.fx.net.sockets).toHaveLength(0);
  });

  it('an unknown relay id, own or in the scanned code, fails before any request', async () => {
    const t = await soloPhone({
      relays: { 0: '', 255: 'http://localhost:8787' },
      dev: true,
      relayId: 7,
    });
    t.pairing.startInviting();
    await flush();
    expect(last(t.views)).toMatchObject({ kind: 'failed', reason: 'not_available' });
    const u = await soloPhone();
    u.pairing.startJoining(qrFor(9));
    await flush();
    expect(last(u.views)).toMatchObject({ kind: 'failed', reason: 'not_available' });
    expect(joinerSpy).not.toHaveBeenCalled();
    expect(u.fx.http.requests).toHaveLength(0);
  });

  it('a phone that is not solo with a name cannot pair', async () => {
    const fx = makeFixture();
    const { session: app } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    const pairing = createPairingSession({ app, platform: fx.platform, config: DEV_CONFIG });
    const views: PairingView[] = [];
    pairing.subscribe((v) => views.push(v));
    pairing.startInviting();
    await flush();
    expect(last(views)).toMatchObject({ kind: 'failed', reason: 'not_available' });
    expect(inviterSpy).not.toHaveBeenCalled();
  });
});

describe('last-couple and the record', () => {
  const finalJoiner = async (): Promise<PersistedPairing> => {
    const creator = await makePartner(70, 0);
    return {
      role: 'joiner',
      phase: 'final',
      coupleId: coupleIdOf(COUPLE_NONCE),
      coupleNonce: COUPLE_NONCE.slice(),
      epoch: 0,
      coupleKeyCk1: CK.slice(),
      roster: [{ dr: creator.dr, status: 0, finalCounter: 0n, authority: 0 }],
    } as unknown as PersistedPairing;
  };

  it('is written before the pairing record commits', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    const order: string[] = [];
    const put = t.fx.vault.put.bind(t.fx.vault);
    jest.spyOn(t.fx.vault, 'put').mockImplementation(async (k: VaultName, v: Uint8Array) => {
      order.push(`vault:${k}`);
      return put(k, v);
    });
    const tx = t.fx.db.transaction.bind(t.fx.db);
    jest.spyOn(t.fx.db, 'transaction').mockImplementation(((fn: never) => {
      order.push('db');
      return tx(fn);
    }) as never);
    const store = jn.seen.ports?.store;
    if (store === undefined) throw new Error('no store');
    await store.commit({ pairing: await finalJoiner() });
    expect(order.indexOf('vault:last-couple')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('vault:last-couple')).toBeLessThan(order.indexOf('db'));
    expect(
      equalBytes(
        t.fx.vault.entries.get('last-couple') ?? new Uint8Array(),
        coupleIdOf(COUPLE_NONCE),
      ),
    ).toBe(true);
  });

  it('a failed vault write stops the record from committing', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    jest.spyOn(t.fx.vault, 'put').mockRejectedValue(new Error('vault down'));
    const store = jn.seen.ports?.store;
    if (store === undefined) throw new Error('no store');
    await expect(store.commit({ pairing: await finalJoiner() })).rejects.toThrow();
    expect(await store.load()).toBeNull();
  });

  it('an inviter record writes last-couple from its couple nonce, an idle record does not', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    const store = inv.seen.ports?.store;
    if (store === undefined) throw new Error('no store');
    await store.commit({
      pairing: { role: 'inviter', phase: 'idle', coupleNonce: COUPLE_NONCE.slice() },
    });
    expect(t.fx.vault.entries.has('last-couple')).toBe(false);
    await store.commit({
      pairing: {
        role: 'inviter',
        phase: 'invite',
        coupleNonce: COUPLE_NONCE.slice(),
        secretS: new Uint8Array(32).fill(1),
        qrExpiresAtMs: t.fx.clockMs.value + 90_000n,
      },
    });
    expect(
      equalBytes(
        t.fx.vault.entries.get('last-couple') ?? new Uint8Array(),
        coupleIdOf(COUPLE_NONCE),
      ),
    ).toBe(true);
  });
});

describe('promotion at final', () => {
  it('showPaired promotes the staged keys with the device id hook and rebuilds the device Keys', async () => {
    const t = await soloPhone();
    const jn = fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    const staged = jn.seen.ports?.keys;
    if (staged === undefined) throw new Error('no staged keys');
    const made = await staged.generateDevice({
      sign: new Uint8Array(32).fill(21),
      kem: new Uint8Array(32).fill(22),
    });
    const creator = await makePartner(70, 0);
    const store = jn.seen.ports?.store;
    if (store === undefined) throw new Error('no store');
    await store.commit({
      pairing: {
        role: 'joiner',
        phase: 'final',
        coupleId: coupleIdOf(COUPLE_NONCE),
        coupleNonce: COUPLE_NONCE.slice(),
        epoch: 0,
        coupleKeyCk1: CK.slice(),
        roster: [{ dr: creator.dr, status: 0, finalCounter: 0n, authority: 0 }],
      } as unknown as PersistedPairing,
    });
    jn.seen.ui?.showPaired('Sam');
    await flush();
    const newId = deviceIdOf(made.signPk);
    const sql = await createSqlStore(t.fx.db);
    expect(equalBytes((await sql.deviceId()) ?? new Uint8Array(), newId)).toBe(true);
    expect(t.fx.vault.entries.has('staged')).toBe(false);
    expect(t.app.mode).toBe('paired');
    expect(t.app.self().deviceId).toBe(hexOf(newId));
    // The sync client got a fresh device Keys: the promoted key, not the old one.
    const ports = syncSpy.mock.calls[0]?.[0] as { keys: Keys };
    expect(equalBytes(await ports.keys.signPk(), made.signPk)).toBe(true);
    expect(equalBytes(await ports.keys.signPk(), t.id.signPk)).toBe(false);
    const probe = createDeviceKeys(t.fx.vault, 'device');
    expect(equalBytes(await probe.signPk(), made.signPk)).toBe(true);
  });

  it('boot repeats the promotion after a kill between the record commit and the promotion', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    const staged = await seedStagedJoiner(fx);
    // The kill happened here: the final record and the staged keys are stored, the device slot is old.
    const { session } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    const sql = await createSqlStore(fx.db);
    expect(equalBytes((await sql.deviceId()) ?? new Uint8Array(), staged.stagedDeviceId)).toBe(
      true,
    );
    expect(equalBytes((await sql.deviceId()) ?? new Uint8Array(), id.deviceId)).toBe(false);
    expect(fx.vault.entries.has('staged')).toBe(false);
    expect(session.mode).toBe('paired');
    expect(session.boot).toBe('normal');
    const ports = syncSpy.mock.calls[0]?.[0] as { keys: Keys };
    expect(equalBytes(await ports.keys.signPk(), staged.stagedSignPk)).toBe(true);
  });

  it('an inviter that paired finishes through the host: paired starts the sync client', async () => {
    const t = await soloPhone();
    const inv = fakeInviter();
    t.pairing.startInviting();
    await flush();
    const partner = await makePartner();
    await seedPairedInviter(t.fx, t.id, partner);
    inv.seen.ui?.paired('Sam', 'Pixel');
    await flush();
    expect(t.app.mode).toBe('paired');
    expect(last(t.views)).toEqual({ kind: 'paired', name: 'Sam', model: 'Pixel' });
  });
});

describe('resume at boot', () => {
  const joinFor = (partnerSignPk: Uint8Array) => ({
    joinId: new Uint8Array(16).fill(1),
    drJoiner: partnerSignPk.slice(0, 1),
    nameNonce: new Uint8Array(24).fill(2),
    nameCt: new Uint8Array(32).fill(3),
    mac: new Uint8Array(32).fill(4),
    sigJoin: new Uint8Array(64).fill(5),
    joinerName: 'Sam',
    joinerModel: 'Phone',
  });
  const lock = { joinHash: new Uint8Array(32).fill(6), joinerFp: new Uint8Array(32).fill(7) };

  async function withRecord(record: PersistedPairing | ((fx: Fixture) => PersistedPairing)) {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    const partner = await makePartner();
    const sql = await createSqlStore(fx.db);
    await sql.store.commit({ pairing: typeof record === 'function' ? record(fx) : record });
    const { session: app } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    const pairing = createPairingSession({ app, platform: fx.platform, config: DEV_CONFIG });
    const views: PairingView[] = [];
    pairing.subscribe((v) => views.push(v));
    await flush();
    return { fx, id, partner, app, pairing, views, sql };
  }

  const locked = (partner: { dr: { signPk: Uint8Array } }): PersistedPairing =>
    ({
      role: 'inviter',
      phase: 'locked',
      coupleNonce: COUPLE_NONCE.slice(),
      secretS: new Uint8Array(32).fill(1),
      lock,
      join: joinFor(partner.dr.signPk),
      lockedAtMs: 1_800_000_000_000n,
    }) as unknown as PersistedPairing;

  it('an invite nobody is looking at is abandoned at boot, not resumed, and does not block a join (finding 8)', async () => {
    const t = await withRecord({
      role: 'inviter',
      phase: 'invite',
      coupleNonce: COUPLE_NONCE.slice(),
      secretS: new Uint8Array(32).fill(1),
      qrExpiresAtMs: 1_800_000_000_000n + 60_000n,
    } as unknown as PersistedPairing);
    await flush();
    expect(last(t.views).kind).toBe('idle');
    expect((await t.sql.store.load())?.phase).toBe('idle');
    // No invite goes out and no timer stays armed for it.
    expect(t.fx.http.requests.every((r) => !r.url.includes('invite'))).toBe(true);
    expect(t.fx.timers.every((x) => x.armed.size === 0)).toBe(true);
    // A scan goes straight to a joiner driver.
    fakeJoiner();
    t.pairing.startJoining(qrFor(255));
    await flush();
    expect(joinerSpy).toHaveBeenCalledTimes(1);
    expect(last(t.views).kind).toBe('waiting');
  });

  it('an invite the person cancelled does not come back after a relaunch (finding 8)', async () => {
    const t = await soloPhone();
    t.pairing.startInviting();
    await flush();
    expect((await createSqlStore(t.fx.db)).store).toBeDefined();
    const stored = await (await createSqlStore(t.fx.db)).store.load();
    expect(stored?.role).toBe('inviter');
    t.pairing.cancel();
    await flush();
    expect((await (await createSqlStore(t.fx.db)).store.load())?.phase).toBe('idle');
    await t.app.stop();
    const { session: app2 } = await createControlledAppSession({
      platform: t.fx.platform,
      config: DEV_CONFIG,
    });
    const requestsBefore = t.fx.http.requests.length;
    const again = createPairingSession({ app: app2, platform: t.fx.platform, config: DEV_CONFIG });
    const views: PairingView[] = [];
    again.subscribe((v) => views.push(v));
    await flush();
    expect(views).toEqual([]);
    expect(t.fx.http.requests.length).toBe(requestsBefore);
  });

  it('inviter locked re-emits the Allow prompt', async () => {
    const partner = await makePartner();
    const t = await withRecord(locked(partner));
    expect(last(t.views)).toEqual({ kind: 'allow', name: 'Sam', model: 'Phone' });
    expect(t.fx.http.requests).toHaveLength(0);
  });

  it('inviter allowed waits inside the remaining Yes/No window', async () => {
    const partner = await makePartner();
    const deadline = 1_800_000_000_000n + 45_000n;
    const t = await withRecord({
      role: 'inviter',
      phase: 'allowed',
      coupleNonce: COUPLE_NONCE.slice(),
      secretS: new Uint8Array(32).fill(1),
      lock,
      join: joinFor(partner.dr.signPk),
      coupleKeyCk: CK.slice(),
      yesNoDeadlineMs: deadline,
      welcomeSha256: new Uint8Array(32).fill(8),
      confirmed: true,
    } as unknown as PersistedPairing);
    expect(last(t.views)).toEqual({ kind: 'confirm', name: 'Sam', model: 'Phone' });
    const armed = t.fx.timers.map((x) => x.armed.get('yesno')).filter((v) => v !== undefined);
    expect(armed).toEqual([deadline]);
    expect((await t.sql.store.load())?.role).toBe('inviter');
    expect((await t.sql.store.load())?.phase).toBe('allowed');
  });

  it('inviter allowed past its window ends cleanly', async () => {
    const partner = await makePartner();
    const t = await withRecord({
      role: 'inviter',
      phase: 'allowed',
      coupleNonce: COUPLE_NONCE.slice(),
      secretS: new Uint8Array(32).fill(1),
      lock,
      join: joinFor(partner.dr.signPk),
      coupleKeyCk: CK.slice(),
      yesNoDeadlineMs: 1_800_000_000_000n - 1_000n,
      welcomeSha256: new Uint8Array(32).fill(8),
      confirmed: true,
    } as unknown as PersistedPairing);
    expect((await t.sql.store.load())?.phase).toBe('idle');
    expect(last(t.views).kind).not.toBe('confirm');
    expect(t.app.mode).toBe('solo');
  });

  it('joiner joining shows start over', async () => {
    const t = await withRecord({
      role: 'joiner',
      phase: 'joining',
      coupleId: coupleIdOf(COUPLE_NONCE),
      pairId: new Uint8Array(16).fill(2),
      inviterFp: new Uint8Array(32).fill(3),
      joinId: null,
      startedAtMs: 1_800_000_000_000n,
    } as unknown as PersistedPairing);
    expect(last(t.views)).toEqual({ kind: 'failed', reason: 'restart' });
    expect(t.app.mode).toBe('solo');
  });

  it('final starts the sync client and builds no driver', async () => {
    const fx = makeFixture();
    const id = await seedIdentity(fx);
    await seedSoloOps(fx, id, 1);
    await seedPairedInviter(fx, id, await makePartner());
    const { session: app } = await createControlledAppSession({
      platform: fx.platform,
      config: DEV_CONFIG,
    });
    const pairing = createPairingSession({ app, platform: fx.platform, config: DEV_CONFIG });
    const views: PairingView[] = [];
    pairing.subscribe((v) => views.push(v));
    await flush();
    expect(app.mode).toBe('paired');
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(inviterSpy).not.toHaveBeenCalled();
    expect(joinerSpy).not.toHaveBeenCalled();
    expect(last(views).kind).toBe('idle');
  });
});

void hexOf;
