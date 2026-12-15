// The one seam between the ideas screens and the real AppSession (ideas-screens design 4). Screens
// read an `IdeasSession`: a cached `Snapshot` per notification, a write that returns a small closed
// outcome, and the drafts builder. They never see the session's bigint counters, its closed write
// reasons or its model identity. The real model is replaced or mutated in place by sync, so the
// adapter keeps its own version number and bumps it on every notification.

import { createContext, createElement, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { opKey } from '@buridan/core';
import type { DraftWriter, ModelState, OpDraft, Slot } from '@buridan/core';
import type { AppSession, AppWriteResult, BootState, Mode } from '../runtime/app-session';
import { useLaunch } from '../runtime/session-context';

/** The parts of `AppSession` the ideas screens use. The fake session in tests implements this. */
export type AppSessionPort = Pick<
  AppSession,
  | 'mode'
  | 'boot'
  | 'model'
  | 'self'
  | 'slot'
  | 'partner'
  | 'write'
  | 'subscribe'
  | 'drafts'
  | 'nowMs'
  | 'createIdentity'
>;

export type WriteOutcome =
  | { kind: 'ok'; counter: number }
  | { kind: 'maybe_saved'; counter: number }
  | { kind: 'not_started' }
  | { kind: 'invalid_draft' }
  | { kind: 'payload_too_large' }
  | { kind: 'read_only' };

export interface Snapshot {
  /** The adapter's own counter, bumped on every notification. Never compare model identity. */
  version: number;
  model: ModelState;
  mode: Mode;
  boot: BootState;
  editable: boolean;
  slot: Slot;
  selfDeviceId: string;
  selfName: string | null;
  partnerName: string | null;
}

export interface IdeasSession {
  snapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  write(draft: OpDraft): Promise<WriteOutcome>;
  drafts(): DraftWriter;
  nowMs(): number;
  /** The id of the idea a create op made: the op key of that op. */
  ideaIdFor(counter: number): string;
  createIdentity(name: string): Promise<void>;
}

/** Folds the session's write result into the outcomes a screen handles. */
export function mapWrite(r: AppWriteResult): WriteOutcome {
  if (r.ok) return { kind: 'ok', counter: Number(r.counter) };
  switch (r.reason) {
    case 'maybe_saved':
      return { kind: 'maybe_saved', counter: Number(r.counter) };
    case 'seal_failed':
    case 'closed':
    case 'not_started':
      return { kind: 'not_started' };
    case 'space_deleted':
    case 'read_only':
      return { kind: 'read_only' };
    case 'invalid_draft':
      return { kind: 'invalid_draft' };
    case 'payload_too_large':
      return { kind: 'payload_too_large' };
  }
}

/** True while the phone has no name yet: a first launch or an interrupted setup. */
export function needsOnboarding(boot: BootState): boolean {
  return boot === 'first_launch' || boot === 'keys_present_db_empty';
}

const adapters = new WeakMap<AppSessionPort, IdeasSession>();

/**
 * Wraps the session once (a second call for the same session returns the same adapter, so the one
 * subscription to the session never doubles).
 */
export function adaptSession(app: AppSessionPort): IdeasSession {
  const existing = adapters.get(app);
  if (existing !== undefined) return existing;

  let version = 0;
  let cached: Snapshot | null = null;
  const listeners = new Set<() => void>();

  // Subscribed for the life of the session, so a read with no listener is never stale.
  app.subscribe(() => {
    version += 1;
    cached = null;
    for (const l of [...listeners]) l();
  });

  function build(): Snapshot {
    const self = app.self();
    const mode = app.mode;
    const boot = app.boot;
    return {
      version,
      model: app.model(),
      mode,
      boot,
      editable: (mode === 'solo' || mode === 'paired') && boot === 'normal',
      slot: app.slot(),
      selfDeviceId: self.deviceId,
      selfName: self.name,
      partnerName: app.partner()?.name ?? null,
    };
  }

  const adapter: IdeasSession = {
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
    async write(draft) {
      return mapWrite(await app.write(draft));
    },
    drafts: () => app.drafts(),
    nowMs: () => Number(app.nowMs()),
    ideaIdFor: (counter) => opKey(app.self().deviceId, counter),
    createIdentity: (name) => app.createIdentity(name),
  };
  adapters.set(app, adapter);
  return adapter;
}

const IdeasSessionContext = createContext<IdeasSession | null>(null);

export function IdeasSessionProvider(p: {
  session: IdeasSession;
  children: ReactNode;
}): ReactElement {
  return createElement(IdeasSessionContext.Provider, { value: p.session }, p.children);
}

/** The adapter. Throws outside the provider, which would be a bug in the tree. */
export function useIdeasSession(): IdeasSession {
  const session = useContext(IdeasSessionContext);
  if (session === null) throw new Error('no ideas session: the screen is outside the provider');
  return session;
}

export function useSnapshot(): Snapshot {
  const session = useIdeasSession();
  return useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
}

/** Adapts the launch's session once for the whole tree. Goes inside the session gate. */
export function AppIdeasSessionProvider(p: { children: ReactNode }): ReactElement {
  const { session } = useLaunch();
  const adapted = useMemo(() => adaptSession(session), [session]);
  return createElement(IdeasSessionProvider, { session: adapted, children: p.children });
}
