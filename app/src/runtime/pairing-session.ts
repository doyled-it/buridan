// The pairing session: the one object the pairing screens talk to (app-runtime design 6.9,
// pairing-screens design 4). It builds a driver per attempt, maps the driver's callbacks to a
// small set of screen states (`PairingView`) and hands the finished pairing to the AppSession.
//
// Rules that hold everywhere in this file:
//   - Nothing leaves the phone before the relay is known: an unknown relay id or an empty
//     production entry ends the attempt as `failed('not_available')` before any request.
//   - One attempt at a time. `cancel` ends it and frees the next.
//   - `last-couple` (vault) is written BEFORE the pairing record commits, through a wrapper on the
//     Store the drivers get. A vault failure rejects the commit, so the record never exists without it.
//   - The QR bytes are copied out of the driver's buffer, shown, and zero-filled at expiry, at
//     close, when the app is not active and at Allow. The matrix itself is the screen's to draw.
//   - A joiner is promoted by `AppSession` boot logic (`pairingChanged`), which repeats it after a
//     kill. This file never touches the device slot.
//   - No message, log or view carries a seed, key, couple id or path. Failures are fixed codes.

import {
  coupleIdOf,
  createDeviceKeys,
  createInviterDriver,
  createJoinerDriver,
  createPrePairingOutbox,
  createRelayTransport,
  decodeQr,
  makeDeviceRecord,
  relayConfigFor,
  xwingKeypair,
} from '@buridan/core';
import type {
  InviterDriver,
  JoinerDriver,
  Keys,
  PersistedPairing,
  RelayConfig,
  SqlStore,
  Store,
} from '@buridan/core';
import { internalsOf } from './app-session';
import type { AppSession } from './app-session';
import type { RuntimeConfig } from './config';
import type { Platform } from './platform/compose';

/** The screen text for `failed('not_available')`. */
export const PAIRING_NOT_AVAILABLE_TEXT = 'Pairing is not available in this build';

export type PairingFailure =
  | 'not_available'
  | 'bad_qr'
  | 'relay_refused'
  | 'aborted'
  | 'expired'
  | 'welcome_rejected'
  | 'welcome_timeout'
  | 'gave_up'
  | 'restart'
  | 'second_party_alarm'
  | 'pairing_did_not_finish'
  | 'internal_error'
  /** The inviter could not make its code: the relay did not answer. */
  | 'cannot_reach'
  /** The inviter could not make its code: the relay limits how many an address makes an hour. */
  | 'rate_limited';

/** A notice the driver raised that does not end the attempt. */
export type PairingNotice =
  | 'join_attempt_failed'
  | 'connection_problem'
  | 'relay_refused'
  | 'internal_error'
  | 'still_trying';

/** The screen states of pairing-screens design section 4. */
export type PairingView =
  | { kind: 'idle' }
  /** `qr` is a copy of the payload bytes; the screen draws the matrix. Zero-filled when dropped. */
  | { kind: 'qr'; qr: Uint8Array; expiresAtMs: bigint; notice?: PairingNotice }
  /** The code ran out or the app went to the background; a fresh one follows while it can. */
  | { kind: 'expired' }
  | { kind: 'allow'; name: string; model: string; notice?: PairingNotice }
  | { kind: 'confirm'; name: string; model: string; notice?: PairingNotice }
  | { kind: 'confirming'; notice?: PairingNotice }
  /** The joiner has scanned and waits for the inviter. */
  | { kind: 'waiting'; notice?: PairingNotice }
  | { kind: 'check'; inviterName: string; notice?: PairingNotice }
  /** `model` is the other phone's model for the inviter and null for the joiner. */
  | { kind: 'paired'; name: string; model: string | null }
  | {
      kind: 'failed';
      reason: PairingFailure;
      welcomeCode?: string;
      text?: string;
      /** With `rate_limited`: how long the relay said to wait, when it said. */
      retryAfterMs?: number;
    };

export interface PairingSession {
  startInviting(): void;
  startJoining(qr: Uint8Array): void;
  cancel(): void;
  subscribe(l: (s: PairingView) => void): () => void;
  /** Inviter: the person tapped Allow, Deny, Yes or No. */
  allow(): Promise<void>;
  deny(): Promise<void>;
  yes(): Promise<void>;
  no(): Promise<void>;
  /** Joiner: the person gave up. */
  giveUp(): Promise<void>;
}

type Attempt = {
  token: number;
  /** Which driver the attempt runs, known from the call that began it. */
  role: 'inviter' | 'joiner';
  inviter: InviterDriver | null;
  joiner: JoinerDriver | null;
  /** The QR bytes the session holds, null when dropped. */
  qr: Uint8Array | null;
  cancelExpiry: (() => void) | null;
  /** True while the QR is hidden because the app is not active. */
  hiddenByApp: boolean;
};

export function createPairingSession(p: {
  app: AppSession;
  platform: Platform;
  config: RuntimeConfig;
}): PairingSession {
  const { app, platform, config } = p;
  const internals = internalsOf(app);
  const listeners = new Set<(v: PairingView) => void>();
  let view: PairingView = { kind: 'idle' };
  let attempt: Attempt | null = null;
  let tokens = 0;
  /**
   * What an ended attempt still has to finish: an inviter's cancel (record back to idle, space
   * deleted) and stop. The next attempt waits for it, so its driver reads the record as the cancel
   * left it and never a stale invite.
   */
  let settling: Promise<void> = Promise.resolve();

  /** A function, so a check after an await is not narrowed by an earlier one. */
  const isCurrent = (a: Attempt): boolean => attempt === a;

  // ---- views ----

  function show(next: PairingView): void {
    view = next;
    for (const l of [...listeners]) {
      try {
        l(next);
      } catch {
        // A screen bug must not stop the pairing.
      }
    }
  }

  /** What a driver notice that arrives before any code means for the attempt, or null. */
  function startFailureOf(code: string): PairingFailure | null {
    switch (code) {
      case 'connection_problem':
        return 'cannot_reach';
      case 'rate_limited':
        return 'rate_limited';
      case 'relay_refused':
        return 'relay_refused';
      case 'internal_error':
        return 'internal_error';
      default:
        return null;
    }
  }

  function withNotice(code: PairingNotice): void {
    switch (view.kind) {
      case 'qr':
      case 'allow':
      case 'confirm':
      case 'confirming':
      case 'waiting':
      case 'check':
        show({ ...view, notice: code });
        return;
      default:
        return;
    }
  }

  function dropQr(a: Attempt): void {
    a.cancelExpiry?.();
    a.cancelExpiry = null;
    a.qr?.fill(0);
    a.qr = null;
  }

  /**
   * Ends the attempt: drivers stop, secrets go, the next attempt may begin. With `abandon` the
   * inviter first cancels, so no invite stays stored to be resumed at the next launch or to refuse
   * a later join; a pairing that finished is not abandoned.
   */
  function finish(a: Attempt, abandon = false): void {
    dropQr(a);
    if (attempt === a) attempt = null;
    const { inviter, joiner } = a;
    a.inviter = null;
    a.joiner = null;
    // Not awaited: this can run inside a driver callback, and stop waits for that queue.
    if (inviter !== null) settle(abandon ? abandonThenStop(inviter) : inviter.stop());
    if (joiner !== null) joiner.stop().catch(() => undefined);
  }

  async function abandonThenStop(driver: InviterDriver): Promise<void> {
    await driver.cancel().catch(() => undefined);
    // A Cancel that found the finalize already accepted ends as paired: the app has to know, even
    // though no screen is waiting for it any more.
    if (driver.phase() === 'final') await internals?.pairingChanged().catch(() => undefined);
    await driver.stop();
  }

  function settle(work: Promise<void>): void {
    const done = work.catch(() => undefined);
    settling = settling.then(() => done);
  }

  function fail(
    a: Attempt,
    reason: PairingFailure,
    extra: { welcomeCode?: string; retryAfterMs?: number } = {},
  ): void {
    if (attempt !== a) return;
    const v: PairingView = { kind: 'failed', reason };
    if (extra.retryAfterMs !== undefined) v.retryAfterMs = extra.retryAfterMs;
    if (reason === 'not_available') v.text = PAIRING_NOT_AVAILABLE_TEXT;
    if (extra.welcomeCode !== undefined) v.welcomeCode = extra.welcomeCode;
    finish(a, true);
    show(v);
  }

  // ---- building an attempt ----

  /** The relay table's answer for `relayId`, or null when there is none. Never throws. */
  function relayCfg(relayId: number): RelayConfig | null {
    try {
      return relayConfigFor(relayId, config.relays, config.dev);
    } catch {
      return null;
    }
  }

  function ready(): { sql: SqlStore; name: string } | null {
    if (internals === null || app.mode !== 'solo' || app.boot !== 'normal') return null;
    const sql = internals.store();
    const name = internals.name();
    if (sql === null || name === null || name === '') return null;
    return { sql, name };
  }

  /**
   * The Store the drivers get: `commit` first writes `last-couple` when the record names a space,
   * so the record never exists without the vault entry (a stray entry only costs a `not_found`).
   */
  function guardedStore(store: Store): Store {
    return {
      ...store,
      async commit(batch) {
        const rec = batch.pairing;
        if (rec !== undefined && rec !== null) {
          const id = coupleIdFor(rec);
          if (id !== null) await platform.vault.put('last-couple', id);
        }
        return store.commit(batch);
      },
    };
  }

  function coupleIdFor(rec: PersistedPairing): Uint8Array | null {
    if (rec.role === 'inviter') return rec.phase === 'idle' ? null : coupleIdOf(rec.coupleNonce);
    return rec.phase === 'final' ? rec.coupleId.slice() : null;
  }

  function transportFor(cfg: RelayConfig, keys: Keys) {
    return createRelayTransport({
      config: cfg,
      http: platform.http,
      openSocket: platform.openSocket,
      keys,
      clock: platform.clock,
      scheduler: platform.scheduler,
    }).transport;
  }

  function inviterUi(a: Attempt) {
    const live = (): boolean => attempt === a;
    return {
      showQr(qr: Uint8Array, expiresAtMs: bigint): void {
        if (!live()) return;
        // The driver zero-fills `qr` as soon as this returns: keep a copy.
        dropQr(a);
        a.hiddenByApp = false;
        const copy = qr.slice();
        a.qr = copy;
        const wait = Number(expiresAtMs - platform.clock.now());
        a.cancelExpiry = platform.scheduler.after(wait > 0 ? wait : 0, () => {
          if (!live() || a.qr !== copy) return;
          dropQr(a);
          show({ kind: 'expired' });
        });
        show({ kind: 'qr', qr: copy, expiresAtMs });
      },
      promptAllow(name: string, model: string): void {
        if (!live()) return;
        dropQr(a);
        show({ kind: 'allow', name, model });
      },
      promptYesNo(name: string, model: string): void {
        if (!live()) return;
        dropQr(a);
        show({ kind: 'confirm', name, model });
      },
      notice(code: string, detail?: { retryAfterMs?: number }): void {
        if (!live()) return;
        if (code === 'second_party_alarm' || code === 'pairing_did_not_finish') {
          fail(a, code);
          return;
        }
        // No code on screen yet (the first invite, or a fresh one after the last ran out): a
        // notice has nothing to sit on and the screen would spin for ever. The driver has already
        // abandoned the invite, so the attempt ends as a failure the screen can name.
        if (a.qr === null && (view.kind === 'idle' || view.kind === 'expired')) {
          const reason = startFailureOf(code);
          if (reason !== null) {
            fail(
              a,
              reason,
              reason === 'rate_limited' && detail?.retryAfterMs !== undefined
                ? { retryAfterMs: detail.retryAfterMs }
                : {},
            );
            return;
          }
        }
        if (isNotice(code)) withNotice(code);
      },
      paired(name: string, model: string): void {
        if (!live()) return;
        void (async () => {
          try {
            await internals?.pairingChanged();
          } catch {
            fail(a, 'internal_error');
            return;
          }
          if (attempt !== a) return;
          finish(a);
          show({ kind: 'paired', name, model });
        })();
      },
    };
  }

  function joinerUi(a: Attempt) {
    const live = (): boolean => attempt === a;
    return {
      showConfirming(inviterName: string): void {
        if (!live()) return;
        show({ kind: 'check', inviterName });
      },
      showPaired(inviterName: string): void {
        if (!live()) return;
        void (async () => {
          try {
            // The name first, so the client built by the reclassify below knows its partner.
            await internals?.setPartnerName(inviterName).catch(() => undefined);
            // Promotes the staged keys (the record is final) and starts the sync client.
            await internals?.pairingChanged();
          } catch {
            fail(a, 'internal_error');
            return;
          }
          if (attempt !== a) return;
          finish(a);
          show({ kind: 'paired', name: inviterName, model: null });
        })();
      },
      showStartOver(reason: string, welcomeCode?: string): void {
        if (!live()) return;
        fail(a, reason as PairingFailure, welcomeCode === undefined ? {} : { welcomeCode });
      },
      notice(code: string): void {
        if (!live()) return;
        if (code === 'second_party_alarm' || code === 'pairing_did_not_finish') {
          fail(a, code);
          return;
        }
        if (isNotice(code)) withNotice(code);
      },
    };
  }

  function isNotice(code: string): code is PairingNotice {
    return (
      code === 'join_attempt_failed' ||
      code === 'connection_problem' ||
      code === 'relay_refused' ||
      code === 'internal_error' ||
      code === 'still_trying'
    );
  }

  /** The inviter's own device record: slot 0, the device's keys, the public half of its KEM key. */
  async function inviterRecord(keys: Keys) {
    const signPk = await keys.signPk();
    const kemSecret = await keys.kemSecret();
    try {
      const { kemPk } = xwingKeypair(kemSecret);
      return makeDeviceRecord({ slot: 0, signPk, kemPk });
    } finally {
      kemSecret.fill(0);
    }
  }

  /**
   * Builds the inviter driver for the current attempt, from `startInviting` or from a resume.
   * Returns null (and ends the attempt with a fixed code) when it cannot be built.
   */
  async function buildInviter(
    a: Attempt,
    sql: SqlStore,
    name: string,
  ): Promise<InviterDriver | null> {
    const cfg = relayCfg(config.relayId);
    if (cfg === null) {
      fail(a, 'not_available');
      return null;
    }
    try {
      const keys = createDeviceKeys(platform.vault, 'device');
      const dr = await inviterRecord(keys);
      const store = guardedStore(sql.store);
      const clock = platform.clock;
      const random = platform.random;
      const hlc = internals?.hlc();
      if (hlc === undefined) throw new Error('no session');
      const driver = createInviterDriver(
        {
          transport: transportFor(cfg, keys),
          keys,
          clock,
          timer: platform.newTimer(),
          random,
          store,
          outbox: createPrePairingOutbox({ keys, clock, random, store }, { selfRecord: dr, hlc }),
        },
        inviterUi(a),
        { self: { dr, name, relayId: config.relayId } },
      );
      return driver;
    } catch {
      fail(a, 'internal_error');
      return null;
    }
  }

  /** An attempt that is not the current one: its callbacks and failures reach no screen. */
  function detachedAttempt(role: Attempt['role']): Attempt {
    tokens += 1;
    return {
      token: tokens,
      role,
      inviter: null,
      joiner: null,
      qr: null,
      cancelExpiry: null,
      hiddenByApp: false,
    };
  }

  function newAttempt(role: Attempt['role']): Attempt {
    const a = detachedAttempt(role);
    attempt = a;
    return a;
  }

  // ---- the API ----

  function startInviting(): void {
    if (attempt !== null) return;
    const a = newAttempt('inviter');
    void (async () => {
      await settling;
      if (!isCurrent(a)) return;
      const state = ready();
      if (state === null || relayCfg(config.relayId) === null) {
        fail(a, 'not_available');
        return;
      }
      show({ kind: 'idle' });
      const driver = await buildInviter(a, state.sql, state.name);
      if (driver === null || !isCurrent(a)) return;
      a.inviter = driver;
      try {
        await driver.start();
      } catch {
        fail(a, 'internal_error');
      }
    })();
  }

  function startJoining(qr: Uint8Array): void {
    // The caller's buffer is zero-filled at once; the driver gets its own copy.
    const copy = qr.slice();
    qr.fill(0);
    const live = attempt;
    // Scanning is a choice to join: an invite on screen (or one resumed at boot) gives way, unless
    // the person already tapped Yes and the pairing is finishing.
    if (live !== null && live.role === 'inviter' && view.kind !== 'confirming') {
      finish(live, true);
      show({ kind: 'idle' });
    }
    if (attempt !== null) {
      copy.fill(0);
      return;
    }
    const a = newAttempt('joiner');
    void (async () => {
      await settling;
      if (!isCurrent(a)) {
        copy.fill(0);
        return;
      }
      const state = ready();
      let relayId: number;
      try {
        relayId = decodeQr(copy).relayId;
      } catch {
        copy.fill(0);
        fail(a, 'bad_qr');
        return;
      }
      const cfg = state === null ? null : relayCfg(relayId);
      if (state === null || cfg === null) {
        copy.fill(0);
        fail(a, 'not_available');
        return;
      }
      try {
        const keys = createDeviceKeys(platform.vault, 'staged');
        const driver = createJoinerDriver(
          {
            transport: transportFor(cfg, keys),
            keys,
            clock: platform.clock,
            timer: platform.newTimer(),
            random: platform.random,
            store: guardedStore(state.sql.store),
          },
          joinerUi(a),
          { self: { name: state.name, model: platform.deviceModel() } },
        );
        a.joiner = driver;
        show({ kind: 'waiting' });
        await driver.scan(copy);
      } catch {
        copy.fill(0);
        fail(a, 'internal_error');
      }
    })();
  }

  function cancel(): void {
    const a = attempt;
    if (a === null) {
      // A failed attempt is already over; closing the route clears its view.
      if (view.kind === 'failed') show({ kind: 'idle' });
      return;
    }
    finish(a, true);
    show({ kind: 'idle' });
  }

  /** The person's answers go to the live inviter driver; a failure is a fixed notice. */
  async function answer(
    next: PairingView | null,
    run: (d: InviterDriver) => Promise<void>,
  ): Promise<void> {
    const a = attempt;
    const d = a?.inviter ?? null;
    if (a === null || d === null) return;
    if (next !== null) show(next);
    try {
      await run(d);
    } catch {
      if (attempt === a) withNotice('internal_error');
    }
  }

  // ---- the app's state ----

  internals?.onAppState((s) => {
    const a = attempt;
    if (a === null || a.inviter === null) return;
    if (s !== 'active') {
      if (a.qr !== null) {
        dropQr(a);
        a.hiddenByApp = true;
        show({ kind: 'expired' });
      }
      return;
    }
    if (a.hiddenByApp) {
      a.hiddenByApp = false;
      // The driver shows the code again while it is valid, or starts a new one.
      a.inviter.restart().catch(() => {
        if (attempt === a) fail(a, 'internal_error');
      });
    }
  });

  // ---- a wipe ----

  // Delete this copy, Start a new list and the archive throw the pairing state away. Whatever the
  // screens last saw ("Paired with ...", a code) must not be handed to the next screen that
  // subscribes, so the attempt ends (an inviter cancels its space) and the view goes back to idle.
  internals?.onWiped(() => {
    if (attempt !== null) finish(attempt, true);
    if (view.kind !== 'idle') show({ kind: 'idle' });
  });

  // ---- resume at boot ----

  void (async () => {
    const sql = internals?.store() ?? null;
    if (sql === null) return;
    let record: PersistedPairing | null;
    try {
      record = await sql.store.load();
    } catch {
      return;
    }
    if (record === null) return;
    try {
      if (record.role === 'inviter') {
        if (record.phase === 'idle') return;
        if (record.phase === 'final' && record.prePairingEnqueued) return;
        const name = internals?.name() ?? null;
        if (name === null || attempt !== null) return;
        if (record.phase === 'invite') {
          // A code nobody is looking at. Resuming it would refresh it at the relay with no screen
          // open and refuse every later join: end it. The person asks for a new one when they want one.
          const gone = detachedAttempt('inviter');
          const old = await buildInviter(gone, sql, name);
          if (old !== null) settle(abandonThenStop(old));
          return;
        }
        const a = newAttempt('inviter');
        const driver = await buildInviter(a, sql, name);
        if (driver === null || !isCurrent(a)) return;
        a.inviter = driver;
        await driver.restart();
        return;
      }
      if (record.phase !== 'joining' || attempt !== null) return;
      const name = internals?.name() ?? null;
      const cfg = relayCfg(config.relayId);
      if (name === null) return;
      const a = newAttempt('joiner');
      if (cfg === null) {
        fail(a, 'not_available');
        return;
      }
      const keys = createDeviceKeys(platform.vault, 'staged');
      const driver = createJoinerDriver(
        {
          transport: transportFor(cfg, keys),
          keys,
          clock: platform.clock,
          timer: platform.newTimer(),
          random: platform.random,
          store: guardedStore(sql.store),
        },
        joinerUi(a),
        { self: { name, model: platform.deviceModel() } },
      );
      a.joiner = driver;
      await driver.restart();
    } catch {
      if (attempt !== null) fail(attempt, 'internal_error');
    } finally {
      zeroRecord(record);
    }
  })();

  return {
    startInviting,
    startJoining,
    cancel,
    subscribe(l) {
      listeners.add(l);
      if (view.kind !== 'idle') {
        try {
          l(view);
        } catch {
          // See show().
        }
      }
      return () => {
        listeners.delete(l);
      };
    },
    allow: () => answer(null, (d) => d.allow()),
    deny: () => answer(null, (d) => d.deny()),
    yes: () => answer({ kind: 'confirming' }, (d) => d.yes()),
    no: () => answer(null, (d) => d.no()),
    async giveUp() {
      const d = attempt?.joiner ?? null;
      if (d !== null) await d.giveUp().catch(() => undefined);
    },
  };
}

/** The loaded record held secrets (the QR secret, the couple key): zero what this copy holds. */
function zeroRecord(r: PersistedPairing | null): void {
  if (r === null) return;
  if (r.role === 'inviter') {
    if ('secretS' in r) r.secretS.fill(0);
    if ('coupleKeyCk' in r) r.coupleKeyCk.fill(0);
  } else if (r.phase === 'final') {
    r.coupleKeyCk1.fill(0);
  }
}
