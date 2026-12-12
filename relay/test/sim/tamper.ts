// A hostile network between one phone and the relay: a `SyncTransport` that wraps another and
// rewrites what the relay sent (swap an envelope's device id, repeat, reorder, drop or replay
// items). It cannot change what the phone sent: the hello is signed over the cursor, so the relay
// itself refuses one that was altered on the way. It never touches the relay, so the only defences
// in play are the client's own: the receiver rules and the cursor.

import type { SyncConnection, SyncFrame, SyncTransport } from '@buridan/core';

/** Returns the frames the phone is shown for one frame the relay sent: none (drop), one, or more. */
export type FramePlan = (frame: SyncFrame, conn: number) => SyncFrame[];

export class TamperingTransport implements SyncTransport {
  /** Applied to every frame of every connection. `null`: frames pass unchanged. */
  plan: FramePlan | null = null;
  private opened = 0;

  constructor(private readonly inner: SyncTransport) {}

  async open(p: { coupleId: Uint8Array; deviceId: Uint8Array; since: bigint }) {
    const r = await this.inner.open(p);
    if (!r.ok) return r;
    return { ok: true as const, connection: this.wrap(r.connection, this.opened++) };
  }

  private wrap(inner: SyncConnection, index: number): SyncConnection {
    const planOf = (): FramePlan | null => this.plan;
    return {
      challenge: inner.challenge,
      hello: (p) => inner.hello(p),
      put: (id, wire) => inner.put(id, wire),
      hint: () => inner.hint(),
      close: () => inner.close(),
      frames: {
        [Symbol.asyncIterator]: () => {
          const it = inner.frames[Symbol.asyncIterator]();
          const ready: SyncFrame[] = [];
          return {
            async next(): Promise<IteratorResult<SyncFrame>> {
              while (ready.length === 0) {
                const r = await it.next();
                if (r.done === true) return { done: true, value: undefined };
                const plan = planOf();
                ready.push(...(plan ? plan(r.value, index) : [r.value]));
              }
              return { done: false, value: ready.shift() as SyncFrame };
            },
            return(): Promise<IteratorResult<SyncFrame>> {
              return it.return?.() ?? Promise.resolve({ done: true, value: undefined });
            },
          };
        },
      },
    };
  }
}
