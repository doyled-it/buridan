// The simulation's shared time. The relay reads its clock through `setNow`, so one number drives
// the relay, every phone's `Clock` and every phone's `Timer`. Nothing here reads the real time,
// except `delay`, which only waits for the Workers runtime to deliver I/O (fetch answers and
// WebSocket frames): the order of events in a scenario never depends on how long that takes.

import type { Clock, Timer } from '@buridan/core';
import { setNow } from '../../src/clock';
import { NOW } from '../fixtures';

let nowMs = NOW;
let activity = 0;
let inflight = 0;
let order = 0;
const timers = new Set<SimTimer>();

/** Starts a scenario at `at` (default: the relay tests' NOW) and points the relay's clock at it. */
export function startSim(at: number = NOW): void {
  nowMs = at;
  activity = 0;
  inflight = 0;
  order = 0;
  timers.clear();
  setNow(() => nowMs);
}

/** Restores the relay's real clock. Call it in afterEach. */
export function stopSim(): void {
  setNow(null);
  timers.clear();
}

/** The simulated time, as the relay sees it. */
export function simNowMs(): number {
  return nowMs;
}

/** Real time, only to let the runtime deliver I/O. */
export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Marks progress: a frame arrived, a call started or ended. `quiesce` waits for it to stop. */
export function touch(): void {
  activity++;
}

/** Counts a call as in flight until it settles. */
export async function tracked<T>(work: Promise<T>): Promise<T> {
  inflight++;
  touch();
  try {
    return await work;
  } finally {
    inflight--;
    touch();
  }
}

/**
 * Waits until no call is in flight and nothing has arrived for a few ticks: the phones have run
 * every effect their last event caused. A scenario step calls it instead of sleeping.
 */
export async function quiesce(): Promise<void> {
  let last = activity;
  let stable = 0;
  for (let i = 0; i < 2000 && stable < 4; i++) {
    await delay(5);
    if (inflight === 0 && activity === last) stable++;
    else {
      stable = 0;
      last = activity;
    }
  }
  if (stable < 4) throw new Error('the simulation did not settle');
}

/** Polls `done` until it holds. A bound of real time, so a stuck scenario fails instead of hanging. */
export async function eventually(
  done: () => boolean | Promise<boolean>,
  what: string | (() => string),
  ms = 3000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${typeof what === 'function' ? what() : what}`);
    }
    await delay(5);
  }
}

/** The shared clock, as every phone's `Clock` port. */
export class SimClock implements Clock {
  now(): bigint {
    return BigInt(nowMs);
  }
}

/** One phone's deadlines. `advance` fires them, in deadline order across every phone. */
export class SimTimer implements Timer {
  readonly armed = new Map<string, { atMs: bigint; order: number }>();
  private readonly callbacks: Array<(id: string) => void> = [];

  constructor() {
    timers.add(this);
  }

  private killed = false;

  set(id: string, atMs: bigint): void {
    if (this.killed) return;
    this.armed.set(id, { atMs, order: order++ });
  }

  /** The app was killed: nothing fires again, and nothing can be armed. */
  kill(): void {
    this.killed = true;
    this.armed.clear();
    timers.delete(this);
  }

  cancel(id: string): void {
    this.armed.delete(id);
  }

  onFire(cb: (id: string) => void): void {
    this.callbacks.push(cb);
  }

  /** The ids of the armed timers, in firing order. */
  pending(): string[] {
    return [...this.armed.entries()]
      .sort(([, a], [, b]) => (a.atMs < b.atMs ? -1 : a.atMs > b.atMs ? 1 : a.order - b.order))
      .map(([id]) => id);
  }

  fire(id: string): void {
    this.armed.delete(id);
    for (const cb of this.callbacks) cb(id);
  }
}

/**
 * Moves the shared clock forward by `ms`. Each due timer fires in deadline order (ties by the
 * order they were armed) with the clock set to its deadline, and the phones finish what it set
 * off before the next one fires. The clock ends exactly `ms` later.
 */
export async function advance(ms: number): Promise<void> {
  const end = nowMs + ms;
  for (;;) {
    let next: { timer: SimTimer; id: string; atMs: bigint; order: number } | null = null;
    for (const timer of timers) {
      for (const [id, due] of timer.armed) {
        if (due.atMs > BigInt(end)) continue;
        if (
          next === null ||
          due.atMs < next.atMs ||
          (due.atMs === next.atMs && due.order < next.order)
        ) {
          next = { timer, id, atMs: due.atMs, order: due.order };
        }
      }
    }
    if (next === null) break;
    if (Number(next.atMs) > nowMs) nowMs = Number(next.atMs);
    next.timer.fire(next.id);
    await quiesce();
  }
  nowMs = end;
  await quiesce();
}
