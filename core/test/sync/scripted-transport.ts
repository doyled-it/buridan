// A scripted `Transport` for driver tests: it records every call, answers from a table the test
// can change, and delivers inviter frames when the test pushes them. It is not a relay; nothing
// here checks authentication or state. (A minimal in-memory relay is a later task.)

import type {
  CreateSpaceRequest,
  DeleteSpaceRequest,
  InviterCall,
  JoinStatus,
  PutDecisionRequest,
  PutInviteRequest,
  RelayErrorCode,
  RelayMessage,
  RelayResult,
  Transport,
} from '../../src/sync/ports';

type Requests = {
  createSpace: CreateSpaceRequest;
  putInvite: PutInviteRequest;
  putDecision: PutDecisionRequest;
  finalize: InviterCall;
  abort: InviterCall;
  deleteSpace: DeleteSpaceRequest;
};
type Call = { [N in keyof Requests]: { name: N; request: Requests[N] } }[keyof Requests];

type Scripted = 'ok' | { error: RelayErrorCode } | 'throw';

/** One consumer's view of the frame stream. */
class Channel implements AsyncIterableIterator<RelayMessage> {
  private readonly queue: RelayMessage[] = [];
  private waiting: ((r: IteratorResult<RelayMessage>) => void) | null = null;
  closed = false;

  push(m: RelayMessage): void {
    if (this.closed) return;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: m, done: false });
    } else {
      this.queue.push(m);
    }
  }

  next(): Promise<IteratorResult<RelayMessage>> {
    if (this.queue.length > 0) {
      return Promise.resolve({ value: this.queue.shift() as RelayMessage, done: false });
    }
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }

  return(): Promise<IteratorResult<RelayMessage>> {
    this.closed = true;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: undefined, done: true });
    }
    return Promise.resolve({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<RelayMessage> {
    return this;
  }
}

export class ScriptedTransport implements Transport {
  /** Every inviter-side call, in order. */
  readonly calls: Call[] = [];
  /** How each call answers; a test overwrites an entry to script a refusal or a fault. */
  readonly script: {
    createSpace: Scripted;
    putInvite: Scripted;
    putDecision: Scripted;
    finalize: Scripted;
    abort: Scripted;
    deleteSpace: Scripted;
  } = {
    createSpace: 'ok',
    putInvite: 'ok',
    putDecision: 'ok',
    finalize: 'ok',
    abort: 'ok',
    deleteSpace: 'ok',
  };
  /** The streams opened by `messages()`, oldest first. */
  readonly streams: Channel[] = [];

  named<N extends keyof Requests>(name: N): Array<Requests[N]> {
    return this.calls.filter((c) => c.name === name).map((c) => c.request as Requests[N]);
  }

  /** Delivers a frame to the newest open stream, or to the next one that opens. */
  push(frame: RelayMessage): void {
    const open = this.streams.filter((s) => !s.closed);
    const target = open[open.length - 1];
    if (target) target.push(frame);
    else this.backlog.push(frame);
  }

  private readonly backlog: RelayMessage[] = [];

  messages(): AsyncIterable<RelayMessage> {
    const ch = new Channel();
    this.streams.push(ch);
    for (const f of this.backlog.splice(0)) ch.push(f);
    return ch;
  }

  private answer<T extends object = Record<never, never>>(
    which: keyof ScriptedTransport['script'],
    ok: T,
  ): Promise<RelayResult<T>> {
    const s = this.script[which];
    if (s === 'throw') return Promise.reject(new Error('network down'));
    if (s === 'ok') return Promise.resolve({ ok: true, ...ok });
    return Promise.resolve({ ok: false, error: s.error });
  }

  createSpace(r: CreateSpaceRequest) {
    this.calls.push({ name: 'createSpace', request: r });
    return this.answer('createSpace', { unpairedExpiresAtMs: 0n, limits: {} });
  }

  putInvite(r: PutInviteRequest) {
    this.calls.push({ name: 'putInvite', request: r });
    return this.answer('putInvite', {});
  }

  putDecision(r: PutDecisionRequest) {
    this.calls.push({ name: 'putDecision', request: r });
    return this.answer('putDecision', {});
  }

  finalize(r: InviterCall) {
    this.calls.push({ name: 'finalize', request: r });
    return this.answer('finalize', {});
  }

  abort(r: InviterCall) {
    this.calls.push({ name: 'abort', request: r });
    return this.answer('abort', {});
  }

  deleteSpace(r: DeleteSpaceRequest) {
    this.calls.push({ name: 'deleteSpace', request: r });
    return this.answer('deleteSpace', {});
  }

  // The joiner's calls are not part of the inviter driver; a test that reaches one is wrong.
  postJoin(): Promise<RelayResult<{ joinId: Uint8Array }>> {
    return Promise.reject(new Error('the inviter driver never posts a join'));
  }

  getJoin(): Promise<RelayResult<{ join: JoinStatus }>> {
    return Promise.reject(new Error('the inviter driver never reads a join status'));
  }

  deleteWelcome(): Promise<RelayResult> {
    return Promise.reject(new Error('the inviter driver never deletes a welcome'));
  }

  postConfirm(): Promise<RelayResult> {
    return Promise.reject(new Error('the inviter driver never posts a confirm'));
  }
}
