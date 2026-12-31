// A fake AppSession for the ideas tests: a real DraftWriter, the real applyOp and a two-device
// roster. Counters are assigned per device the way the sync layer does. No relay, no store.

import { DraftWriter, HlcClock, applyOp, createState, modelFromSolo } from '@buridan/core';
import type {
  ModelState,
  Op,
  OpDraft,
  Roster,
  Slot,
  SyncStatus,
  SyncUiNotice,
} from '@buridan/core';
import { archiveRecord } from '../../src/runtime/archive-ended';
import type { AppWriteResult, Banner, BootState, Mode } from '../../src/runtime/app-session';
import type { AppSessionPort } from '../../src/ideas/session';
import type { StartNewListResult, UsPort } from '../../src/pairing/us-session';

export const SELF_DEVICE = 'a1'.repeat(16);
export const PARTNER_DEVICE = 'b2'.repeat(16);

export interface FakeOptions {
  mode?: Mode;
  boot?: BootState;
  slot?: Slot;
  partnerName?: string;
  selfName?: string;
  /** A `last-couple` is recorded (the keys-present boot can leave the old list). Default false. */
  oldListRecorded?: boolean;
}

/**
 * A model holding what `build` writes as the self device (a fresh clock and counters, so the same
 * builder always yields the same idea ids). For `setSoloCopy` and `setEnded`.
 */
export function modelWith(build: (w: DraftWriter) => OpDraft[]): ModelState {
  const model = createState();
  const roster: Roster = (device) => (device === SELF_DEVICE ? 0 : undefined);
  let counter = 0;
  for (const draft of build(new DraftWriter(new HlcClock(0n)))) {
    counter += 1;
    const op: Op = {
      device: SELF_DEVICE,
      counter,
      hlc: draft.hlc,
      type: draft.type,
      payload: draft.payload,
    };
    const outcome = applyOp(model, op, roster);
    if (outcome.status !== 'applied') {
      throw new Error(`modelWith: op not applied (${JSON.stringify(outcome)})`);
    }
  }
  return model;
}

type LeaveOutcome = Awaited<ReturnType<UsPort['leave']>>;
type EndedCopy = NonNullable<ReturnType<UsPort['endedCopy']>>;

export interface FakeSession extends AppSessionPort, UsPort {
  /** The next write returns this and applies nothing (a failed or unconfirmed write). */
  script(outcome: AppWriteResult): void;
  /**
   * Like `script`, but waits for the first draft `match` accepts (earlier writes go through as
   * usual). One-shot, and the matching draft is applied to nothing.
   */
  scriptWhere(match: (draft: OpDraft) => boolean, outcome: AppWriteResult): void;
  /**
   * Applies drafts as this device without a `write` call (no entry in `writes`) and notifies once:
   * what a reload shows when a write the session reported as `maybe_saved` had landed after all.
   */
  loadSaved(build: (w: DraftWriter) => OpDraft[]): void;
  /** Every draft passed to `write`, in order, scripted or not. */
  readonly writes: OpDraft[];
  /** Applies drafts as the other device (its own counters, no entry in `writes`) and notifies once. */
  partnerWrites(build: (w: DraftWriter) => OpDraft[]): void;
  /**
   * The clock without the bump `nowMs()` makes. The Us adapter reads the time on every snapshot, and a
   * read must not move the stamps of the writes a test makes (a contract test compares two runs that
   * differ in how many notifications they see).
   */
  peekNowMs(): bigint;
  setMode(mode: Mode, boot?: BootState): void;
  setBanner(banner: Banner): void;
  setStatus(status: SyncStatus): void;
  /** Stores a copy, as the real session returns a copy on every call. */
  setNotices(notices: readonly SyncUiNotice[]): void;
  setUnreachableSince(ms: bigint | null): void;
  /** What `endedCopy()` returns; the real session returns it only when the space has ended. */
  setEnded(ended: EndedCopy | null): void;
  setSoloCopy(model: ModelState | null): void;
  /** What the next `leave()` returns (and every later one, until changed). Default `{ ok: true }`. */
  leaveResult(outcome: LeaveOutcome): void;
  /** What `startOverAfterPairing()` returns (every call, until changed). Default `{ ok: true }`, which acts as the real session does. */
  startOverResult(result: Awaited<ReturnType<UsPort['startOverAfterPairing']>>): void;
  /** Runs inside `startOverAfterPairing`, after the wipe and before it answers, as the real session's `onWiped` listeners do. */
  onStartOverWiped(fn: (() => void) | null): void;
  /** The next `startOverAfterPairing` waits for this before it does anything. */
  holdStartOver(gate: Promise<void>): void;
  /**
   * What a successful `leave()` does, as the real session does: the copy turns read-only, ended by
   * this phone, and the partner's reactions are removed from it. Off by default.
   */
  endOnLeave(on: boolean): void;
  /** The next `leave()` waits until the returned function is called (a send in flight). */
  holdLeave(): () => void;
  /** What the next `startNewSpace()` does: reject with this reason (and every later one, until reset with null). */
  failStartNewSpace(reason: 'network' | 'refused' | 'not_available' | null): void;
  /**
   * What the next `deleteThisCopy()` does: reject with an error (and every later one, until reset with
   * false). A success wipes as the real session does: first launch, no ended copy, no ideas.
   */
  failDeleteThisCopy(on: boolean): void;
  /** The next `deleteThisCopy()` waits until the returned function is called (a wipe in flight). */
  holdDeleteThisCopy(): () => void;
  /**
   * What `archiveEndedAndStartSolo()` does (every call, until changed): `{ ok: true }` (the default)
   * archives as the real session does (solo, the ideas kept, no ended copy); a failure rejects with its reason.
   */
  startNewListResult(result: StartNewListResult): void;
  /** The next `archiveEndedAndStartSolo()` waits until the returned function is called. */
  holdStartNewList(): () => void;
  // ---- the recovery boots (pairing-screens Task 31) ----
  setOldListRecorded(on: boolean): void;
  setKeysRetryFailures(n: number): void;
  /**
   * What `retryKeys()` does (every call, until changed): `unreadable` (the default) counts one more
   * failure and stays on `keys_unreadable`; `readable` goes to a normal, solo boot with no failures.
   */
  retryKeysResult(result: 'unreadable' | 'readable'): void;
  /** The next `retryKeys()` waits until the returned function is called. */
  holdRetryKeys(): () => void;
  /**
   * What `leaveOldThenStartNew()` returns (every call, until changed). `{ ok: true }` wipes as the real
   * session does (first launch); `{ ok: false }` changes nothing.
   */
  leaveOldResult(result: { ok: boolean }): void;
  /** The next `leaveOldThenStartNew()` waits until the returned function is called. */
  holdLeaveOld(): () => void;
  /** Every `startNewList()` (the wipe) rejects, until reset with false. A success wipes to first launch. */
  failWipeStart(on: boolean): void;
  /** The next `startNewList()` waits until the returned function is called. */
  holdWipeStart(): () => void;
  /**
   * Names of `leave`, `deleteThisCopy`, `startNewList` (a call of `archiveEndedAndStartSolo`),
   * `startNewSpace` and `retrySync` calls, in order. The recovery calls are `retryKeys`,
   * `leaveOldThenStartNew` and `wipeStartNewList` (a call of `startNewList`, the wipe).
   */
  readonly calls: string[];
}

export function createFakeSession(o: FakeOptions = {}): FakeSession {
  let mode: Mode = o.mode ?? 'solo';
  let boot: BootState = o.boot ?? 'normal';
  const slot: Slot = o.slot ?? 0;
  const selfName = o.selfName ?? 'Sam';
  const partnerName = o.partnerName ?? null;
  let model: ModelState = createState();
  const roster: Roster = (device) =>
    device === SELF_DEVICE ? slot : device === PARTNER_DEVICE ? ((1 - slot) as Slot) : undefined;
  const selfClock = new HlcClock(0n);
  const partnerClock = new HlcClock(0n);
  const counters = new Map<string, number>();
  const listeners = new Set<() => void>();
  const writes: OpDraft[] = [];
  let scripted: AppWriteResult | null = null;
  const scriptedWhere: { match: (draft: OpDraft) => boolean; outcome: AppWriteResult }[] = [];
  let now = 1_700_000_000_000n;
  let banner: Banner = 'none';
  let status: SyncStatus = 'offline';
  let notices: SyncUiNotice[] = [];
  let unreachableSince: bigint | null = null;
  let ended: EndedCopy | null = null;
  let soloCopy: ModelState | null = null;
  let leaving: LeaveOutcome = { ok: true };
  let endsOnLeave = false;
  let leaveGate: Promise<void> | null = null;
  let startOverOutcome: Awaited<ReturnType<UsPort['startOverAfterPairing']>> = { ok: true };
  let startOverGate: Promise<void> | null = null;
  let startOverWiped: (() => void) | null = null;
  let newSpaceFailure: 'network' | 'refused' | 'not_available' | null = null;
  let deleteFails = false;
  let deleteGate: Promise<void> | null = null;
  let newListResult: StartNewListResult = { ok: true };
  let newListGate: Promise<void> | null = null;
  let oldListRecorded = o.oldListRecorded ?? false;
  let keysFailures = 0;
  let retryOutcome: 'unreadable' | 'readable' = 'unreadable';
  let retryGate: Promise<void> | null = null;
  let leaveOldOutcome: { ok: boolean } = { ok: true };
  let leaveOldGate: Promise<void> | null = null;
  let wipeStartFails = false;
  let wipeStartGate: Promise<void> | null = null;
  const calls: string[] = [];

  const notify = (): void => {
    for (const l of [...listeners]) l();
  };

  /** What the real wipe does: nothing is left and the boot state is first launch. */
  function wipeToFirstLaunch(): void {
    model = createState();
    ended = null;
    soloCopy = null;
    oldListRecorded = false;
    keysFailures = 0;
    mode = 'solo';
    boot = 'first_launch';
    notify();
  }

  function holdOf(set: (gate: Promise<void>) => void): () => void {
    let release: () => void = () => undefined;
    set(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return release;
  }

  function apply(device: string, draft: OpDraft): number {
    const counter = (counters.get(device) ?? 0) + 1;
    counters.set(device, counter);
    const op: Op = {
      device,
      counter,
      hlc: draft.hlc,
      type: draft.type,
      payload: draft.payload,
    };
    const outcome = applyOp(model, op, roster);
    if (outcome.status !== 'applied') {
      throw new Error(`fake session: op not applied (${JSON.stringify(outcome)})`);
    }
    return counter;
  }

  return {
    get mode() {
      return mode;
    },
    get boot() {
      return boot;
    },
    model: () => model,
    self: () => ({ deviceId: SELF_DEVICE, name: selfName }),
    slot: () => slot,
    partner: () =>
      mode === 'paired' || partnerName !== null
        ? { deviceId: PARTNER_DEVICE, name: partnerName ?? '' }
        : null,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    drafts: () => new DraftWriter(selfClock),
    nowMs: () => {
      now += 1n;
      return now;
    },
    createIdentity: () => Promise.resolve(),
    status: () => status,
    banner: () => banner,
    notices: () => notices.map((n) => ({ ...n })),
    unreachableSince: () => unreachableSince,
    endedCopy: () => ended,
    soloCopy: () => soloCopy,
    async leave() {
      calls.push('leave');
      const gate = leaveGate;
      leaveGate = null;
      if (gate !== null) await gate;
      if (leaving.ok && endsOnLeave) {
        // What the real session does: keep only this phone's reactions in the copy, then turn read-only.
        const keep = `|${slot}`;
        const reactions: ModelState['reactions'] = new Map();
        // eslint-disable-next-line no-restricted-syntax
        for (const [key, value] of model.reactions)
          if (key.endsWith(keep)) reactions.set(key, value);
        model = { ...model, reactions };
        ended = { model, endedAtMs: now, by: 'self' };
        mode = 'readonly';
        notify();
      }
      return leaving;
    },
    async deleteThisCopy() {
      calls.push('deleteThisCopy');
      const gate = deleteGate;
      deleteGate = null;
      if (gate !== null) await gate;
      if (deleteFails) throw new Error('not_available');
      // What the real wipe does: nothing is left and the boot state is first launch.
      model = createState();
      ended = null;
      soloCopy = null;
      mode = 'solo';
      boot = 'first_launch';
      notify();
    },
    async startOverAfterPairing() {
      calls.push('startOverAfterPairing');
      const hold = startOverGate;
      startOverGate = null;
      if (hold !== null) await hold;
      if (mode !== 'paired') return { ok: false, reason: 'not_available' } as const;
      if (!startOverOutcome.ok) {
        startOverWiped?.();
        return startOverOutcome;
      }
      // What the real session does: a joiner (it has an old copy) goes back to its ideas from before, an
      // inviter keeps the ideas this phone wrote; nothing the other phone wrote stays.
      const self = Uint8Array.from(SELF_DEVICE.match(/../g) ?? [], (h) => parseInt(h, 16));
      const rec =
        soloCopy !== null
          ? await archiveRecord(soloCopy, self, Number(now))
          : await archiveRecord(model, self, Number(now), { onlyAddedBy: slot });
      model = modelFromSolo(rec, self).model;
      counters.set(SELF_DEVICE, Number(rec.localCounter));
      ended = null;
      soloCopy = null;
      mode = 'solo';
      notify();
      startOverWiped?.();
      return { ok: true } as const;
    },
    async archiveEndedAndStartSolo() {
      calls.push('startNewList');
      const gate = newListGate;
      newListGate = null;
      if (gate !== null) await gate;
      if (!newListResult.ok) throw new Error(newListResult.reason);
      if (mode !== 'readonly' || ended === null) throw new Error('not_available');
      // What the real session does: the ended copy's ideas become this phone's own solo list.
      const self = Uint8Array.from(SELF_DEVICE.match(/../g) ?? [], (h) => parseInt(h, 16));
      const rec = await archiveRecord(ended.model, self, Number(now));
      model = modelFromSolo(rec, self).model;
      counters.set(SELF_DEVICE, Number(rec.localCounter));
      ended = null;
      soloCopy = null;
      mode = 'solo';
      notify();
    },
    oldListRecorded: () => oldListRecorded,
    keysRetryFailures: () => keysFailures,
    async retryKeys() {
      calls.push('retryKeys');
      const gate = retryGate;
      retryGate = null;
      if (gate !== null) await gate;
      if (boot !== 'keys_unreadable') return;
      if (retryOutcome === 'readable') {
        keysFailures = 0;
        mode = 'solo';
        boot = 'normal';
      } else keysFailures += 1;
      notify();
    },
    async leaveOldThenStartNew() {
      calls.push('leaveOldThenStartNew');
      const gate = leaveOldGate;
      leaveOldGate = null;
      if (gate !== null) await gate;
      if (boot !== 'keys_present_db_empty' || !oldListRecorded) return { ok: false };
      if (leaveOldOutcome.ok) wipeToFirstLaunch();
      return leaveOldOutcome;
    },
    async startNewList() {
      calls.push('wipeStartNewList');
      const gate = wipeStartGate;
      wipeStartGate = null;
      if (gate !== null) await gate;
      if (wipeStartFails) throw new Error('not_available');
      wipeToFirstLaunch();
    },
    startNewSpace() {
      calls.push('startNewSpace');
      return newSpaceFailure === null
        ? Promise.resolve()
        : Promise.reject(new Error(newSpaceFailure));
    },
    retrySync() {
      calls.push('retrySync');
      return Promise.resolve();
    },
    write(draft) {
      writes.push(draft);
      const at = scriptedWhere.findIndex((e) => e.match(draft));
      if (at >= 0) {
        const [entry] = scriptedWhere.splice(at, 1);
        if (entry !== undefined) return Promise.resolve(entry.outcome);
      }
      if (scripted !== null) {
        const r = scripted;
        scripted = null;
        return Promise.resolve(r);
      }
      if ((mode !== 'solo' && mode !== 'paired') || boot !== 'normal') {
        return Promise.resolve({ ok: false, reason: 'read_only' });
      }
      const counter = apply(SELF_DEVICE, draft);
      notify();
      return Promise.resolve({ ok: true, counter: BigInt(counter) });
    },
    script(outcome) {
      scripted = outcome;
    },
    scriptWhere(match, outcome) {
      scriptedWhere.push({ match, outcome });
    },
    loadSaved(build) {
      for (const draft of build(new DraftWriter(selfClock))) apply(SELF_DEVICE, draft);
      notify();
    },
    writes,
    peekNowMs: () => now,
    partnerWrites(build) {
      for (const draft of build(new DraftWriter(partnerClock))) apply(PARTNER_DEVICE, draft);
      notify();
    },
    setMode(next, nextBoot) {
      mode = next;
      if (nextBoot !== undefined) boot = nextBoot;
      notify();
    },
    setBanner(next) {
      banner = next;
      notify();
    },
    setStatus(next) {
      status = next;
      notify();
    },
    setNotices(next) {
      notices = next.map((n) => ({ ...n }));
      notify();
    },
    setUnreachableSince(ms) {
      unreachableSince = ms;
      notify();
    },
    setEnded(next) {
      ended = next;
      notify();
    },
    setSoloCopy(model) {
      soloCopy = model;
      notify();
    },
    leaveResult(outcome) {
      leaving = outcome;
    },
    startOverResult(result) {
      startOverOutcome = result;
    },
    holdStartOver(gate) {
      startOverGate = gate;
    },
    onStartOverWiped(fn) {
      startOverWiped = fn;
    },
    endOnLeave(on) {
      endsOnLeave = on;
    },
    holdLeave() {
      let release: () => void = () => undefined;
      leaveGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    failStartNewSpace(reason) {
      newSpaceFailure = reason;
    },
    failDeleteThisCopy(on) {
      deleteFails = on;
    },
    holdDeleteThisCopy() {
      let release: () => void = () => undefined;
      deleteGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    startNewListResult(result) {
      newListResult = result;
    },
    holdStartNewList() {
      let release: () => void = () => undefined;
      newListGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    setOldListRecorded(on) {
      oldListRecorded = on;
      notify();
    },
    setKeysRetryFailures(n) {
      keysFailures = n;
      notify();
    },
    retryKeysResult(result) {
      retryOutcome = result;
    },
    holdRetryKeys: () =>
      holdOf((g) => {
        retryGate = g;
      }),
    leaveOldResult(result) {
      leaveOldOutcome = result;
    },
    holdLeaveOld: () =>
      holdOf((g) => {
        leaveOldGate = g;
      }),
    failWipeStart(on) {
      wipeStartFails = on;
    },
    holdWipeStart: () =>
      holdOf((g) => {
        wipeStartGate = g;
      }),
    calls,
  };
}
