// The one seam between the Us sheet, the ended-space screens and the real AppSession (pairing-screens
// plan, Task 3). Screens read a `UsSession`: one cached `UsSnapshot` per notification, with times as
// numbers and the notices copied once per version. They never see the session's bigints, the raw
// model of a live space or any key. The ideas adapter (`adaptSession`) is the pattern: the adapter
// keeps its own `version`, bumps it on every notification and never compares model identity.

import { createContext, createElement, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { listIdeas } from '@buridan/core';
import type { ModelState, SyncStatus, SyncUiNotice } from '@buridan/core';
import type { AppSession, Banner, BootState, Mode } from '../runtime/app-session';
import { useLaunch } from '../runtime/session-context';
import { noticeKey } from './notice-map';
import { createFirstSeen } from './notice-seen';

/** What "Start a new list" on an ended copy reports. Task 29 builds the real one. */
export type StartNewListResult = { ok: true } | { ok: false; reason: 'not_available' | 'failed' };

/** The parts of `AppSession` the Us sheet and the ended screens use. The fake session implements it. */
export type UsPort = Pick<
  AppSession,
  | 'mode'
  | 'boot'
  | 'self'
  | 'partner'
  | 'status'
  | 'banner'
  | 'notices'
  | 'unreachableSince'
  | 'endedCopy'
  | 'soloCopy'
  | 'leave'
  | 'nowMs'
  | 'deleteThisCopy'
  | 'startNewSpace'
  | 'retrySync'
  | 'subscribe'
> & {
  /**
   * Task 29 adds this to `AppSession`: archive the ended copy as the solo "your ideas from before" record
   * and go solo. Optional until then, so the real session (which lacks it) still satisfies the port;
   * the adapter answers `not_available` when it is missing.
   */
  archiveEndedAndStartSolo?: () => Promise<StartNewListResult>;
};

export interface UsSnapshot {
  /** The adapter's own counter, bumped on every notification. Never compare model identity. */
  version: number;
  mode: Mode;
  boot: BootState;
  selfName: string | null;
  partner: { deviceId: string; name: string } | null;
  status: SyncStatus;
  banner: Banner;
  /** One frozen copy per version. */
  notices: readonly SyncUiNotice[];
  /** When each notice first appeared, by `noticeKey` (frozen, one copy per version). Ages a `gap`. */
  firstSeenMs: ReadonlyMap<string, number>;
  unreachableSinceMs: number | null;
  /** The copy of an ended or left space; null unless `mode` is `readonly`. */
  ended: { model: ModelState; endedAtMs: number; by: 'self' | 'partner' } | null;
  /** Live (not deleted) ideas in the joiner's old copy; 0 for anyone else. */
  earlierIdeaCount: number;
  nowMs: number;
}

export interface UsSession {
  snapshot(): UsSnapshot;
  subscribe(listener: () => void): () => void;
  leave(): ReturnType<AppSession['leave']>;
  deleteThisCopy(): Promise<void>;
  startNewSpace(): Promise<void>;
  /**
   * "Start a new list" on an ended copy (design 6.5): archives the ended copy as the solo "your ideas
   * from before" record and goes solo. Resolves `not_available` until the session has the method (Task 29).
   * Never rejects.
   */
  startNewList(): Promise<StartNewListResult>;
  /** Asks the sync client to connect now. Never rejects. */
  retrySync(): Promise<void>;
  /**
   * Hides one notice (by `noticeKey`) from the snapshots until it goes away and comes back. The session
   * keeps it; this is the screen's own "OK" and survives nothing but the run.
   */
  dismissNotice(key: string): void;
  /** The joiner's ideas from before it joined, or null for anyone else. */
  earlierModel(): ModelState | null;
}

const adapters = new WeakMap<UsPort, UsSession>();

/**
 * Wraps the session once (a second call for the same session returns the same adapter, so the one
 * subscription to the session never doubles).
 */
export function adaptUs(app: UsPort): UsSession {
  const existing = adapters.get(app);
  if (existing !== undefined) return existing;

  let version = 0;
  let cached: UsSnapshot | null = null;
  const firstSeen = createFirstSeen();
  const dismissed = new Set<string>();
  const listeners = new Set<() => void>();

  // Subscribed for the life of the session, so a read with no listener is never stale.
  app.subscribe(() => {
    version += 1;
    cached = null;
    for (const l of [...listeners]) l();
  });

  function build(): UsSnapshot {
    const mode = app.mode;
    const since = app.unreachableSince();
    const endedCopy = mode === 'readonly' ? app.endedCopy() : null;
    const earlier = app.soloCopy();
    const partner = app.partner();
    const notices = app.notices().map((n) => Object.freeze({ ...n }));
    const nowMs = Number(app.nowMs());
    // A dismissal ends when the notice does, so one that comes back shows again.
    const live = new Set(notices.map(noticeKey));
    for (const key of [...dismissed]) if (!live.has(key)) dismissed.delete(key);
    return {
      version,
      mode,
      boot: app.boot,
      selfName: app.self().name,
      partner: partner === null ? null : { deviceId: partner.deviceId, name: partner.name },
      status: app.status(),
      banner: app.banner(),
      notices: Object.freeze(notices.filter((n) => !dismissed.has(noticeKey(n)))),
      firstSeenMs: firstSeen.observe(notices, nowMs),
      unreachableSinceMs: since === null ? null : Number(since),
      ended:
        endedCopy === null
          ? null
          : { model: endedCopy.model, endedAtMs: Number(endedCopy.endedAtMs), by: endedCopy.by },
      earlierIdeaCount: earlier === null ? 0 : listIdeas(earlier).length,
      nowMs,
    };
  }

  const adapter: UsSession = {
    snapshot() {
      if (cached === null) cached = build();
      return cached;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    leave: () => app.leave(),
    deleteThisCopy: () => app.deleteThisCopy(),
    startNewSpace: () => app.startNewSpace(),
    startNewList() {
      const run = app.archiveEndedAndStartSolo;
      if (run === undefined) return Promise.resolve({ ok: false, reason: 'not_available' });
      return run.call(app).then(
        (r) => r,
        (): StartNewListResult => ({ ok: false, reason: 'failed' }),
      );
    },
    retrySync: () => app.retrySync(),
    dismissNotice(key) {
      dismissed.add(key);
      version += 1;
      cached = null;
      for (const l of [...listeners]) l();
    },
    earlierModel: () => app.soloCopy(),
  };
  adapters.set(app, adapter);
  return adapter;
}

const UsContext = createContext<UsSession | null>(null);

export function UsProvider(p: { session: UsSession; children: ReactNode }): ReactElement {
  return createElement(UsContext.Provider, { value: p.session }, p.children);
}

/** The adapter. Throws outside the provider, which would be a bug in the tree. */
export function useUs(): UsSession {
  const session = useContext(UsContext);
  if (session === null) throw new Error('no us session: the screen is outside the provider');
  return session;
}

export function useUsSnapshot(): UsSnapshot {
  const session = useUs();
  return useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
}

/** Adapts the launch's session once for the whole tree. Goes inside the session gate. */
export function AppUsProvider(p: { children: ReactNode }): ReactElement {
  const { session } = useLaunch();
  const adapted = useMemo(() => adaptUs(session), [session]);
  return createElement(UsProvider, { session: adapted, children: p.children });
}
