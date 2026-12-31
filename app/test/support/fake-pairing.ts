// A hand-driven PairingPort for screen tests. `calls` holds method names only: never the QR bytes
// a screen passed to `startJoining` (those are kept in `qrBytesPassed` so a test can check that the
// screen zero-fills its buffer, and are not copied).

import type { PairingPort } from '../../src/pairing/pairing-port';
import type { PairingView } from '../../src/runtime/pairing-session';

export type FakePairing = PairingPort & {
  /** Shows a view to every subscriber, as the real session does. */
  emit(view: PairingView): void;
  /** Names of the methods called, in order. */
  calls: string[];
  /** The buffers handed to `startJoining` (the same objects, not copies). */
  qrBytesPassed: Uint8Array[];
};

export function createFakePairing(): FakePairing {
  const listeners = new Set<(v: PairingView) => void>();
  let view: PairingView = { kind: 'idle' };
  const calls: string[] = [];
  const qrBytesPassed: Uint8Array[] = [];

  return {
    calls,
    qrBytesPassed,
    emit(next) {
      view = next;
      for (const l of [...listeners]) l(next);
    },
    startInviting() {
      calls.push('startInviting');
    },
    startJoining(qr) {
      calls.push('startJoining');
      qrBytesPassed.push(qr);
    },
    cancel() {
      calls.push('cancel');
    },
    subscribe(l) {
      listeners.add(l);
      // The real session replays its current view to a new subscriber unless it is idle.
      if (view.kind !== 'idle') l(view);
      return () => {
        listeners.delete(l);
      };
    },
    async allow() {
      calls.push('allow');
    },
    async deny() {
      calls.push('deny');
    },
    async yes() {
      calls.push('yes');
    },
    async no() {
      calls.push('no');
    },
    async giveUp() {
      calls.push('giveUp');
    },
  };
}
