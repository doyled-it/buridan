// An in-memory `SecretVault` for tests, with crash injection and an "unavailable" mode.

import type { SecretVault, VaultName } from '../../src/sync/vault';
import { VaultUnavailable } from '../../src/sync/vault';

export class VaultCrash extends Error {
  constructor() {
    super('injected crash');
    this.name = 'VaultCrash';
  }
}

export class FakeVault implements SecretVault {
  readonly entries = new Map<VaultName, Uint8Array>();
  /** Every call, in order, e.g. `put:device`. */
  readonly calls: string[] = [];
  /** The buffers `get` handed out, so a test can check they were zero-filled. */
  readonly handedOut: Uint8Array[] = [];
  /** While true, `get` rejects with `VaultUnavailable`. */
  unavailable = false;
  private crashAt: { index: number; when: 'before' | 'after' } | null = null;

  /** Crash at the call with this 0-based index since the arm, before or after it takes effect. */
  armCrash(index: number, when: 'before' | 'after'): void {
    this.calls.length = 0;
    this.crashAt = { index, when };
  }

  disarm(): void {
    this.crashAt = null;
  }

  private async run<T>(label: string, effect: () => T): Promise<T> {
    const index = this.calls.length;
    this.calls.push(label);
    const c = this.crashAt;
    if (c && c.index === index && c.when === 'before') throw new VaultCrash();
    const out = effect();
    if (c && c.index === index && c.when === 'after') throw new VaultCrash();
    return Promise.resolve(out);
  }

  get(n: VaultName): Promise<Uint8Array | null> {
    return this.run(`get:${n}`, () => {
      if (this.unavailable) throw new VaultUnavailable();
      const e = this.entries.get(n);
      if (!e) return null;
      const copy = e.slice();
      this.handedOut.push(copy);
      return copy;
    });
  }

  put(n: VaultName, b: Uint8Array): Promise<void> {
    return this.run(`put:${n}`, () => {
      this.entries.set(n, b.slice());
    });
  }

  delete(n: VaultName): Promise<void> {
    return this.run(`delete:${n}`, () => {
      this.entries.delete(n);
    });
  }
}
