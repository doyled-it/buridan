import { ed25519 } from '@noble/curves/ed25519.js';
import { equalBytes } from './bytes';
import { sigLeaveInput } from './layouts';
import type { RosterEntry } from './layouts';
import type { Clock, SyncCloseReason, SyncConnection, SyncFrame, SyncTransport } from './ports';

// Credential-grade check of a leave tombstone (app-runtime design 6.7, sync protocol
// 5.3). Only a tombstone whose leave_sig verifies against the stored roster makes a copy
// read-only, so everything the relay sends is checked here and nothing it sends is
// trusted. Pure: the clock arrives as an argument, no I/O.

/** `{couple_id, deleted_at, device_id, leave_sig}` as the relay returns it. */
export type Tombstone = {
  coupleId: Uint8Array;
  deletedAtMs: bigint;
  deviceId: Uint8Array;
  leaveSig: Uint8Array;
};

export type TombstoneReason =
  'malformed' | 'wrong_couple' | 'unknown_device' | 'bad_signature' | 'from_the_future';

/** How far ahead of our clock a `deleted_at` may be (the HTTP window, five minutes). */
export const TOMBSTONE_SKEW_MS = 300000n;

export type TombstoneResult =
  { ok: true; deletedAtMs: bigint; byDevice: Uint8Array } | { ok: false; reason: TombstoneReason };

const ID_LEN = 16;
const SIG_LEN = 64;
const U64_MAX = 0xffffffffffffffffn;

const fail = (reason: TombstoneReason): TombstoneResult => ({ ok: false, reason });

const isBytes = (v: unknown, len: number): v is Uint8Array =>
  v instanceof Uint8Array && v.length === len;

/**
 * Verifies a tombstone against the stored roster. Never throws: the tombstone is
 * peer-controlled, so any shape or crypto failure is a typed reason.
 *
 * Checks run in this order, and the first failure is the reason returned:
 * `malformed` (lengths and ranges, so nothing below can throw on a bad shape),
 * `wrong_couple`, `from_the_future` (deleted_at after nowMs + TOMBSTONE_SKEW_MS; exactly
 * on the bound passes), `unknown_device`, `bad_signature`.
 *
 * The key is the signPk of the roster entry whose device id matches, never a key the
 * tombstone carries. A revoked entry is still on the roster, so its leave verifies.
 * The result holds the reason and nothing else; no key bytes leave this function.
 */
export function verifyTombstone(p: {
  tombstone: Tombstone;
  coupleId: Uint8Array;
  roster: RosterEntry[];
  nowMs: bigint;
}): TombstoneResult {
  try {
    const t = p.tombstone;
    if (
      !isBytes(t.coupleId, ID_LEN) ||
      !isBytes(t.deviceId, ID_LEN) ||
      !isBytes(t.leaveSig, SIG_LEN) ||
      typeof t.deletedAtMs !== 'bigint' ||
      t.deletedAtMs < 0n ||
      t.deletedAtMs > U64_MAX
    ) {
      return fail('malformed');
    }
    if (!(p.coupleId instanceof Uint8Array) || !equalBytes(t.coupleId, p.coupleId)) {
      return fail('wrong_couple');
    }
    if (t.deletedAtMs > p.nowMs + TOMBSTONE_SKEW_MS) return fail('from_the_future');

    const entry = p.roster.find((e) => equalBytes(e.dr.deviceId, t.deviceId));
    if (entry === undefined) return fail('unknown_device');

    const ok = ed25519.verify(
      t.leaveSig,
      sigLeaveInput(t.coupleId, t.deletedAtMs),
      entry.dr.signPk,
      {
        zip215: false,
      },
    );
    if (!ok) return fail('bad_signature');
    return { ok: true, deletedAtMs: t.deletedAtMs, byDevice: t.deviceId.slice() };
  } catch {
    // noble throws on a malformed key or point encoding; to the caller that is a
    // signature that does not verify.
    return fail('bad_signature');
  }
}

// ---- The tombstone-verifying transport (app-runtime design 6.7) ----

const NOT_FOUND: SyncCloseReason = { kind: 'not_found' };

type Outcome = { kind: 'verified' } | { kind: 'unverified' } | { kind: 'unknown' };

type Ended = { deletedAtMs: bigint; byDevice: Uint8Array };

type Hooks = {
  check(coupleId: Uint8Array): Promise<Outcome>;
  register(c: GuardedConnection): void;
  unregister(c: GuardedConnection): void;
};

const finished = (): IteratorResult<SyncFrame> => ({ done: true, value: undefined });

/**
 * One wrapped connection. Frames pass through in order; a `closed gone` or `space_deleted`
 * frame is held while the tombstone is checked, then passed on (verified) or replaced by
 * `closed not_found` with the stream ended (anything else).
 */
class GuardedConnection implements SyncConnection {
  private it: AsyncIterator<SyncFrame> | null = null;
  private pending: Promise<IteratorResult<SyncFrame>> | null = null;
  private done = false;
  private stopped = false;
  private forced = false;
  private wake: () => void = () => {};
  private readonly forceSignal = new Promise<'force'>((resolve) => {
    this.wake = () => resolve('force');
  });

  constructor(
    private readonly inner: SyncConnection,
    readonly coupleId: Uint8Array,
    private readonly hooks: Hooks,
  ) {
    hooks.register(this);
  }

  get challenge(): SyncConnection['challenge'] {
    return this.inner.challenge;
  }

  get frames(): AsyncIterable<SyncFrame> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => this.pull(),
        return: () => {
          this.finish();
          this.stopped = true;
          return Promise.resolve(finished());
        },
      }),
    };
  }

  hello(p: Parameters<SyncConnection['hello']>[0]): void {
    this.inner.hello(p);
  }

  put(id: string, wire: Uint8Array): void {
    this.inner.put(id, wire);
  }

  hint(): void {
    this.inner.hint();
  }

  close(): void {
    this.stopped = true;
    this.finish();
  }

  /** A verified tombstone arrived out of band: the client sees `closed gone`, then the end. */
  forceGone(): void {
    if (this.done || this.forced) return;
    this.forced = true;
    this.wake();
  }

  private finish(): void {
    this.done = true;
    this.hooks.unregister(this);
    this.inner.close();
  }

  private async pull(): Promise<IteratorResult<SyncFrame>> {
    if (this.stopped) return finished();
    if (this.forced) return this.forcedClose();
    if (this.done) return finished();
    this.it ??= this.inner.frames[Symbol.asyncIterator]();
    this.pending ??= this.it.next();
    const next = this.pending;
    // An abandoned read must not leave an unhandled rejection behind.
    next.catch(() => {});
    const won = await Promise.race([next, this.forceSignal]);
    if (won === 'force') return this.forcedClose();
    this.pending = null;
    if (won.done) {
      this.done = true;
      this.hooks.unregister(this);
      return won;
    }
    const f = won.value;
    const isGone = (f.t === 'closed' && f.reason.kind === 'gone') || f.t === 'space_deleted';
    if (!isGone) return won;

    const outcome = await this.hooks.check(this.coupleId);
    if (this.stopped) return finished();
    if (this.forced) return this.forcedClose();
    if (outcome.kind === 'verified') return won;
    this.finish();
    return { done: false, value: { t: 'closed', reason: NOT_FOUND } };
  }

  private forcedClose(): IteratorResult<SyncFrame> {
    this.forced = false;
    this.finish();
    return { done: false, value: { t: 'closed', reason: { kind: 'gone' } } };
  }
}

/**
 * Wraps a `SyncTransport` so the client only ever hears `gone` for a space whose leave
 * tombstone verifies against the stored roster (design 6.7, sync protocol 5.3). A gone
 * shows up as `open` resolving `gone`, a connection's `closed gone`, or a `space_deleted`
 * frame; each is held while the tombstone is fetched and checked.
 *
 * Verified: `onEnded` fires (once per wrapper) and the gone passes through. Anything else
 * (a bad or future tombstone, a failed fetch, a missing roster, a throw from `loadRoster`
 * or `fetchTombstone`) never passes gone on: the client sees `closed not_found`, so its own
 * end-of-space evidence continues and the copy stays read-write. `onUnverified(reason)`
 * fires only for a tombstone that was fetched and failed verification.
 *
 * `checkNow` runs the same fetch and verify on demand (for `endOfSpaceSuspected`). Verified,
 * it fires `onEnded` and ends the couple's live connections with `closed gone`. Unverified,
 * it fires `onUnverified` and nothing else changes. A failed fetch is silent.
 *
 * Never throws for any of this, and no tombstone bytes, keys or signatures appear in what it
 * returns. Everything else passes to `inner` untouched.
 */
export function withTombstoneCheck(
  inner: SyncTransport,
  p: {
    loadRoster(coupleId: Uint8Array): Promise<RosterEntry[] | null>;
    fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null>;
    clock: Clock;
    onEnded(t: Ended): void;
    onUnverified(reason: TombstoneReason): void;
  },
): SyncTransport & { checkNow(coupleId: Uint8Array): Promise<void> } {
  let endedFor: Uint8Array | null = null;
  const live = new Set<GuardedConnection>();

  const quietly = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // A callback is the app's; its failure must not change what the client sees.
    }
  };

  async function check(coupleId: Uint8Array): Promise<Outcome> {
    try {
      if (endedFor !== null && equalBytes(endedFor, coupleId)) return { kind: 'verified' };
      const roster = await p.loadRoster(coupleId);
      if (roster === null || roster === undefined) return { kind: 'unknown' };
      const tombstone = await p.fetchTombstone(coupleId);
      if (tombstone === null || tombstone === undefined) return { kind: 'unknown' };
      const r = verifyTombstone({ tombstone, coupleId, roster, nowMs: p.clock.now() });
      if (r.ok) {
        // Set before the callback so a concurrent check cannot fire it twice.
        if (endedFor !== null) return { kind: 'verified' };
        endedFor = coupleId.slice();
        quietly(() => p.onEnded({ deletedAtMs: r.deletedAtMs, byDevice: r.byDevice }));
        return { kind: 'verified' };
      }
      quietly(() => p.onUnverified(r.reason));
      return { kind: 'unverified' };
    } catch {
      return { kind: 'unknown' };
    }
  }

  const hooks: Hooks = {
    check,
    register: (c) => void live.add(c),
    unregister: (c) => void live.delete(c),
  };

  return {
    async open(args) {
      const r = await inner.open(args);
      if (r.ok)
        return {
          ok: true,
          connection: new GuardedConnection(r.connection, args.coupleId.slice(), hooks),
        };
      if (r.reason.kind !== 'gone') return r;
      const outcome = await check(args.coupleId);
      return outcome.kind === 'verified' ? r : { ok: false, reason: NOT_FOUND };
    },

    async checkNow(coupleId) {
      const outcome = await check(coupleId);
      if (outcome.kind !== 'verified') return;
      for (const c of [...live]) if (equalBytes(c.coupleId, coupleId)) c.forceGone();
    },
  };
}
