// A scripted `OpenSocket` and a manual `Scheduler` for the relay socket tests. Nothing here is a
// relay: the test plays the relay by calling `fire`, `serverClose` and `serverError`, and reads what
// the transport sent from `sent`.

import { toB64u } from '../../src/sync/bytes';
import type { Scheduler } from '../../src/sync/relay-http';
import type { RelaySocket } from '../../src/sync/relay-socket';

export class FakeSocket implements RelaySocket {
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((code: number, reason: string) => void) | null = null;
  onerror: (() => void) | null = null;

  readonly sent: string[] = [];
  closeCalls = 0;
  /** Makes `send` throw, as React Native's does while the socket is not open. */
  sendThrows = false;

  constructor(readonly url: string) {}

  send(text: string): void {
    if (this.sendThrows) throw new Error('socket not open');
    this.sent.push(text);
  }

  close(): void {
    this.closeCalls += 1;
  }

  // ---- the relay's side ----

  fire(text: string): void {
    this.onmessage?.(text);
  }

  /** Sends a JSON frame. */
  frame(obj: unknown): void {
    this.fire(JSON.stringify(obj));
  }

  serverClose(code = 1000, reason = ''): void {
    this.onclose?.(code, reason);
  }

  serverError(): void {
    this.onerror?.();
  }

  /** The relay's challenge. */
  challenge(nonce: Uint8Array = new Uint8Array(32).fill(5), time = '1800000000000'): void {
    this.frame({ t: 'challenge', nonce: toB64u(nonce), time, proto_min: 1, proto_max: 1 });
  }

  /** What the transport sent, parsed. */
  sentJson(i: number): Record<string, unknown> {
    const text = this.sent[i];
    if (text === undefined) throw new Error(`nothing sent at ${i}`);
    return JSON.parse(text) as Record<string, unknown>;
  }

  /** True when the transport has no handlers left on this socket (it let go of it). */
  get detached(): boolean {
    return (
      this.onopen === null &&
      this.onmessage === null &&
      this.onclose === null &&
      this.onerror === null
    );
  }
}

export class FakeNet {
  readonly urls: string[] = [];
  readonly sockets: FakeSocket[] = [];

  readonly open = (url: string): FakeSocket => {
    const s = new FakeSocket(url);
    this.urls.push(url);
    this.sockets.push(s);
    return s;
  };

  get last(): FakeSocket {
    const s = this.sockets[this.sockets.length - 1];
    if (s === undefined) throw new Error('no socket was opened');
    return s;
  }
}

type Timer = { at: number; fn: () => void; seq: number };

/** Time that moves only when a test says so. Timers fire in order of due time. */
export class FakeScheduler implements Scheduler {
  private now = 0;
  private seq = 0;
  private timers: Timer[] = [];
  /** Every delay `after` was asked for, in order. */
  readonly delays: number[] = [];

  after(ms: number, fn: () => void): () => void {
    this.delays.push(ms);
    const t: Timer = { at: this.now + ms, fn, seq: this.seq++ };
    this.timers.push(t);
    return () => {
      this.timers = this.timers.filter((x) => x !== t);
    };
  }

  get pending(): number {
    return this.timers.length;
  }

  /** Moves time forward, running every timer that falls due (and any it schedules). */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.timers
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.now = due.at;
      due.fn();
    }
    this.now = end;
  }
}

/** Lets queued promise callbacks run. */
export async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}
