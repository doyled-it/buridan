// A `Store` that can die, for the simulation's "the app was killed" steps. It wraps a durable
// store (core's `FakeStore`, whose contents are the phone's disk) and adds two things a test needs:
//
//   - `hold(...)`: stops a commit that matches a predicate, either before it reaches the disk
//     (the process died before the write) or after (the write landed and the answer was lost);
//   - `kill()`: from then on nothing this object does ever settles or reaches the disk, so a
//     driver of the dead process cannot change the phone's stored state, however long its
//     pending promises hang around.
//
// A rebooted app gets a NEW `CrashStore` over the same durable store. The disk is the only thing
// that survives, as on a phone.

import type {
  PersistedPairing,
  PersistedSolo,
  PersistedSoloHead,
  PersistedSync,
  Store,
  StoreBatch,
} from '@buridan/core';

/** A promise that never settles: the dead process's pending call. */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

export type CommitHold = {
  /** Settles when a matching commit has arrived and is being held. */
  readonly reached: Promise<void>;
  /** Lets the held commit go on (it is never called for a commit the process dies in). */
  release(): void;
};

type Pending = {
  when: 'before' | 'after';
  match: (batch: StoreBatch) => boolean;
  reached: () => void;
  gate: Promise<void>;
  open: () => void;
};

export class CrashStore implements Store {
  private dead = false;
  private readonly holds: Pending[] = [];
  /** Every batch this object let through to the disk, in order. */
  readonly applied: StoreBatch[] = [];

  constructor(readonly inner: Store) {}

  /**
   * Holds the next commit for which `match` is true. `before`: it has not touched the disk and
   * will not unless released. `after`: it is on the disk and the caller waits for the answer.
   */
  hold(match: (batch: StoreBatch) => boolean, when: 'before' | 'after' = 'before'): CommitHold {
    let reachedFn!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedFn = resolve;
    });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    this.holds.push({ when, match, reached: reachedFn, gate, open });
    return { reached, release: open };
  }

  /** The process dies: nothing more reaches the disk and no call settles. */
  kill(): void {
    this.dead = true;
  }

  get isDead(): boolean {
    return this.dead;
  }

  load(): Promise<PersistedPairing | null> {
    return this.dead ? never() : this.inner.load();
  }

  loadSync(coupleId: Uint8Array): Promise<PersistedSync | null> {
    return this.dead ? never() : this.inner.loadSync(coupleId);
  }

  loadSolo(deviceId: Uint8Array): Promise<PersistedSolo | null> {
    return this.dead ? never() : this.inner.loadSolo(deviceId);
  }

  loadSoloHead(deviceId: Uint8Array): Promise<PersistedSoloHead | null> {
    return this.dead ? never() : this.inner.loadSoloHead(deviceId);
  }

  async commit(batch: StoreBatch): Promise<void> {
    if (this.dead) return never();
    const at = this.holds.findIndex((h) => h.match(batch));
    const held = at >= 0 ? this.holds.splice(at, 1)[0] : undefined;
    if (held?.when === 'before') {
      held.reached();
      await held.gate;
      if (this.dead) return never();
    }
    await this.inner.commit(batch);
    this.applied.push(batch);
    if (held?.when === 'after') {
      held.reached();
      await held.gate;
      if (this.dead) return never();
    }
  }
}
