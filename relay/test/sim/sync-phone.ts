// A simulated phone running the real sync client against the real relay (sync-client design,
// "Simulation"). It sits on top of a `Phone` of the pairing simulation: the same device keys, the
// same durable store (the phone's disk) and the same shared test clock.
//
// One "boot" is one run of the app process. It owns everything that lives in memory: the
// `SyncClient`, the model, the app's `HlcClock` and `DraftWriter` (one clock, shared by the
// writer and the driver, as the app must wire them), a `Timer` on the test clock, a
// `RelaySyncTransport` (a real WebSocket to the relay) and a `CrashStore` over the disk. `kill()`
// ends the boot the way a dead process ends: nothing it holds can reach the disk or the relay
// again, and no `stop()` runs. `reboot()` builds a new boot over the same disk. Only the disk
// (the store) and the device keys survive, so everything a scenario proves about a restart is
// proved against what was really committed.

import {
  DraftWriter,
  HlcClock,
  canonicalState,
  coupleIdOf,
  createState,
  createSyncClient,
  initialSyncForJoiner,
} from '@buridan/core';
import type {
  ModelState,
  OpDraft,
  RosterEntry,
  SyncClient,
  SyncDriverConfig,
  SyncStatus,
  SyncTransport,
  SyncUi,
  SyncUiNotice,
  WriteResult,
} from '@buridan/core';
import { FakeRandom } from '../../../core/test/sync/fakes';
import { CrashStore } from './crash-store';
import type { Phone, RelayProbe } from './phone';
import { newCouple, finishPairing, toYesNo, useSim } from './scenario';
import type { Couple } from './scenario';
import { makeSyncTransport } from './core-adapters';
import type { RelaySyncTransport } from './transport';
import { SimClock, SimTimer, eventually, quiesce, simNowMs } from './world';
import { afterEach } from 'vitest';
import { toHex } from '../fixtures';

/** What the phone's screens were told, across the whole life of the SyncPhone. */
export type SyncUiLog = {
  statuses: SyncStatus[];
  notices: SyncUiNotice[];
  cleared: Array<{ code: string; device?: string }>;
  modelChanges: number;
};

function seedOf(name: string): number {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

let syncPhones: SyncPhone[] = [];

/** The test lifecycle of a sync scenario file: the pairing simulation's, plus stopping the clients. */
export function useSyncSim(): void {
  useSim();
  afterEach(async () => {
    const all = syncPhones;
    syncPhones = [];
    // A test may end with a commit held on purpose, so a clean `stop()` could wait forever.
    for (const p of all) p.kill();
  });
}

export class SyncPhone {
  /** How many boots there have been (1 after the first `start`). */
  boots = 0;
  readonly log: SyncUiLog = { statuses: [], notices: [], cleared: [], modelChanges: 0 };

  // The current boot.
  client!: SyncClient;
  store!: CrashStore;
  timer!: SimTimer;
  transport!: RelaySyncTransport;
  hlc!: HlcClock;
  writer!: DraftWriter;
  private alive = false;

  /** The op types this build understands, for the next boot (default: the data model's set). */
  knownOpTypes: ReadonlySet<number> | undefined;
  /** Wraps the boot's transport before the client sees it (a tampering network). */
  wrapTransport: ((inner: RelaySyncTransport) => SyncTransport) | undefined;

  constructor(readonly phone: Phone) {}

  get name(): string {
    return this.phone.name;
  }

  /** Lowercase hex device id (the key the model and the receiver use). */
  async deviceHex(): Promise<string> {
    return toHex(await this.phone.deviceId());
  }

  /**
   * Starts a boot: a new client over the phone's disk, connecting at once. `setup` runs after the
   * boot's store and transport exist and before the client starts, so a scenario can arm a hook
   * (`store.hold`, `transport.intercept`) that must be in place for the very first connection.
   */
  async start(setup?: (p: SyncPhone) => void): Promise<void> {
    if (this.alive) throw new Error('already running; kill() or stop() first');
    this.boots++;
    const boot = this.boots;
    const phone = this.phone;
    this.store = new CrashStore(phone.store);
    this.timer = new SimTimer();
    this.transport = makeSyncTransport(phone.keys);
    // The first boot continues the process that paired: its clock is the one the Outbox used.
    this.hlc = boot === 1 ? phone.hlc : new HlcClock(0n);
    this.writer = boot === 1 ? phone.writer : new DraftWriter(this.hlc);

    const rec = await phone.store.load();
    let config: Pick<SyncDriverConfig, 'coupleId' | 'coupleKey' | 'roster'>;
    if (rec?.role === 'joiner' && rec.phase === 'final') {
      const start = initialSyncForJoiner({ joiner: rec, selfDeviceId: await phone.deviceId() });
      if ((await phone.store.loadSync(start.coupleId)) === null) {
        await phone.store.commit({ sync: start.batch });
      }
      const roster: RosterEntry[] = start.roster;
      config = { coupleId: start.coupleId, coupleKey: start.coupleKey, roster };
    } else if (rec?.role === 'inviter' && rec.phase === 'final') {
      const coupleId = coupleIdOf(rec.coupleNonce);
      // The pairing Outbox created the set at Yes; the driver starts from it.
      if ((await phone.store.loadSync(coupleId)) === null) {
        throw new Error('the inviter has no sync set: the Outbox did not run');
      }
      config = { coupleId, coupleKey: rec.coupleKeyCk.slice() };
    } else {
      throw new Error('the phone is not paired yet');
    }

    const log = this.log;
    const ui: SyncUi = {
      onStatus: (s) => log.statuses.push(s),
      onNotice: (n) => log.notices.push(n),
      onNoticeCleared: (n) => log.cleared.push({ ...n }),
      onModelChanged: () => {
        log.modelChanges++;
      },
    };
    this.client = createSyncClient(
      {
        transport: this.wrapTransport ? this.wrapTransport(this.transport) : this.transport,
        keys: phone.keys,
        clock: new SimClock(),
        timer: this.timer,
        random: new FakeRandom(seedOf(`${phone.name}#sync${boot}`)),
        store: this.store,
      },
      ui,
      {
        ...config,
        selfDeviceId: await phone.deviceId(),
        signPk: await phone.keys.signPk(),
        model: createState(),
        hlc: this.hlc,
        ...(this.knownOpTypes ? { knownOpTypes: this.knownOpTypes } : {}),
      },
    );
    this.alive = true;
    // The driver copied the key; ours is the harness's to zero.
    config.coupleKey.fill(0);
    setup?.(this);
    await this.client.start();
  }

  /** The app process dies: no `stop()`, nothing it holds reaches the disk or the relay again. */
  kill(): void {
    if (!this.alive) return;
    this.timer.kill();
    this.store.kill();
    this.transport.kill();
    this.alive = false;
  }

  /** The app starts again over the same disk: a new boot with a new model, clock and client. */
  async reboot(setup?: (p: SyncPhone) => void): Promise<void> {
    if (this.alive) this.kill();
    await this.start(setup);
  }

  /** A clean shutdown (the end of a test). Harmless after `kill()`. */
  async stop(): Promise<void> {
    if (!this.alive) return;
    this.alive = false;
    await this.client.stop();
    this.timer.kill();
  }

  /** Builds a draft with the app's writer at the shared test time and writes it. */
  write(
    build: (w: DraftWriter, nowMs: number, model: ModelState) => OpDraft,
  ): Promise<WriteResult> {
    return this.client.write(build(this.writer, simNowMs(), this.client.model()));
  }

  model(): ModelState {
    return this.client.model();
  }

  /** The model's canonical text: two phones hold the same data exactly when these are equal. */
  canonical(): string {
    return canonicalState(this.client.model());
  }

  /** The ids of the ideas the model holds, sorted. */
  ideaIds(): string[] {
    return [...this.client.model().ideas.keys()].sort();
  }

  /** The value of a field of an idea, as the model reads it (undefined when unset). */
  field(idea: string, name: string): string | null | undefined {
    return this.client
      .model()
      .ideas.get(idea)
      ?.fields.get(name as never)?.value;
  }

  /** The relay's rows for this phone's couple. */
  relay(): Promise<RelayProbe> {
    return this.phone.relay();
  }

  /** What the disk holds for the couple right now (the durable store, not the crash wrapper). */
  async disk() {
    const coupleId = await this.phone.coupleId();
    return this.phone.store.loadSync(coupleId);
  }
}

/** A sync client over an already paired phone. Not started. */
export function makeSyncPhone(phone: Phone): SyncPhone {
  const p = new SyncPhone(phone);
  syncPhones.push(p);
  return p;
}

/** Two paired phones with their sync clients, both started and settled. */
export type SyncCouple = {
  couple: Couple;
  a: SyncPhone;
  b: SyncPhone;
};

/**
 * Pairs two phones through the real relay and the real pairing drivers, with the ideas A wrote
 * before pairing (`solo`, by name) sealed by the real Outbox at Yes. Does not start the sync
 * clients: a scenario starts them when it wants (`startBoth` does both).
 */
export async function pairedCouple(tag: string, solo: string[] = []): Promise<SyncCouple> {
  const couple = await newCouple(tag);
  for (const [i, name] of solo.entries()) {
    const r = await couple.a.soloWrite(couple.a.writer.ideaCreate(simNowMs(), 'eat', { name }));
    if (!r.ok || r.counter !== BigInt(i + 1)) throw new Error('solo write refused');
  }
  await toYesNo(couple);
  await finishPairing(couple);
  return { couple, a: makeSyncPhone(couple.a), b: makeSyncPhone(couple.b) };
}

/** Starts A, then B (the joiner, from `initialSyncForJoiner`), and waits until both are quiet. */
export async function startBoth(c: SyncCouple): Promise<void> {
  await c.a.start();
  await c.b.start();
  await quiesce();
}

/** Waits until both phones hold the same canonical model, then returns it. */
export async function converged(a: SyncPhone, b: SyncPhone, ms = 4000): Promise<string> {
  const view = (p: SyncPhone) =>
    `${p.name}: ${p.ideaIds().length} ideas, ${p.client.status()}, notices [${p.client
      .notices()
      .map((n) => n.code)
      .join(',')}]`;
  await eventually(
    () => a.canonical() === b.canonical(),
    (): string => `the two models to converge (${view(a)}; ${view(b)})`,
    ms,
  );
  await quiesce();
  return a.canonical();
}
