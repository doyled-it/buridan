// The seam the pairing screens read (pairing-screens plan, Task 1). The real `PairingSession` is
// created once per launch (`Launch.pairing`); a screen reaches it through `usePairing()` and
// follows its view stream with `usePairingView()`. Tests provide a fake through `PairingProvider`.
//
// The view can carry the QR bytes (`kind: 'qr'`). This module keeps the latest view only while a
// component is subscribed, passes it on by reference (the session zero-fills it when it drops it)
// and never copies, logs or stores the bytes anywhere else.

import { createContext, createElement, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ReactElement, ReactNode } from 'react';
import type { PairingSession, PairingView } from '../runtime/pairing-session';
import { useLaunch } from '../runtime/session-context';

export type PairingPort = PairingSession;

const IDLE: PairingView = { kind: 'idle' };

type ViewStore = {
  subscribe(onChange: () => void): () => void;
  getSnapshot(): PairingView;
};

/**
 * One store per port. It subscribes to the port while at least one component is subscribed to it,
 * and forgets the view when the last one leaves (the port replays its current view to the next
 * subscriber, so nothing is lost).
 */
function createViewStore(port: PairingPort): ViewStore {
  let latest: PairingView = IDLE;
  const listeners = new Set<() => void>();
  let off: (() => void) | null = null;

  return {
    subscribe(onChange) {
      listeners.add(onChange);
      if (off === null) {
        off = port.subscribe((v) => {
          latest = v;
          for (const l of [...listeners]) l();
        });
      }
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0 && off !== null) {
          off();
          off = null;
          latest = IDLE;
        }
      };
    },
    getSnapshot: () => latest,
  };
}

type Ctx = { port: PairingPort; store: ViewStore };

const PairingContext = createContext<Ctx | null>(null);

export function PairingProvider(p: { port: PairingPort; children: ReactNode }): ReactElement {
  const value = useMemo<Ctx>(() => ({ port: p.port, store: createViewStore(p.port) }), [p.port]);
  return createElement(PairingContext.Provider, { value }, p.children);
}

function useCtx(): Ctx {
  const ctx = useContext(PairingContext);
  if (ctx === null) throw new Error('no pairing: the screen is outside the pairing provider');
  return ctx;
}

/** The launch's pairing session. Throws outside a provider, which would be a bug in the tree. */
export function usePairing(): PairingPort {
  return useCtx().port;
}

/** The current pairing view; `idle` before the first event. */
export function usePairingView(): PairingView {
  const { store } = useCtx();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Provides the real launch's pairing session. Must sit inside the session gate. */
export function AppPairingProvider(p: { children: ReactNode }): ReactElement {
  const { pairing } = useLaunch();
  return createElement(PairingProvider, { port: pairing, children: p.children });
}
