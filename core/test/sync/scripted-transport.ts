// A scripted `Transport` for driver tests: it records every call, answers from a table the test
// can change, and delivers inviter frames when the test pushes them. It is not a relay; nothing
// here checks authentication or state. It serves both drivers: the inviter's calls and frames, and
// the joiner's calls (a `joinStatus` the test sets answers every poll).

import type {
  CreateSpaceRequest,
  DeleteSpaceRequest,
  InviterCall,
  JoinStatus,
  JoinerCall,
  PostConfirmRequest,
  PostJoinRequest,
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
  postJoin: PostJoinRequest;
  getJoin: JoinerCall;
  deleteWelcome: JoinerCall;
  postConfirm: PostConfirmRequest;
};
type Call = { [N in keyof Requests]: { name: N; request: Requests[N] } }[keyof Requests];

type Scripted = 'ok' | { error: RelayErrorCode; retryAfterMs?: number } | 'throw';

/** One consumer's view of the frame stream. */
export class Channel implements AsyncIterableIterator<RelayMessage> {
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
    postJoin: Scripted;
    deleteWelcome: Scripted;
    postConfirm: Scripted;
  } = {
    createSpace: 'ok',
    putInvite: 'ok',
    putDecision: 'ok',
    finalize: 'ok',
    abort: 'ok',
    deleteSpace: 'ok',
    postJoin: 'ok',
    deleteWelcome: 'ok',
    postConfirm: 'ok',
  };
  /** The join id `postJoin` answers with. */
  joinId: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 200 + i);
  /** What every `getJoin` answers: a status, a relay refusal, or `'throw'` for a transport fault. */
  joinStatus: JoinStatus | { error: RelayErrorCode } | 'throw' = { status: 'pending' };
  /** The streams opened by `messages()`, oldest first. */
  readonly streams: Channel[] = [];
  /** The couple id each `messages()` call named, oldest first. */
  readonly messageCouples: Uint8Array[] = [];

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

  messages(coupleId: Uint8Array): AsyncIterable<RelayMessage> {
    this.messageCouples.push(coupleId.slice());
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
    return Promise.resolve(
      s.retryAfterMs === undefined
        ? { ok: false, error: s.error }
        : { ok: false, error: s.error, retryAfterMs: s.retryAfterMs },
    );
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

  postJoin(r: PostJoinRequest): Promise<RelayResult<{ joinId: Uint8Array }>> {
    this.calls.push({ name: 'postJoin', request: r });
    return this.answer('postJoin', { joinId: this.joinId.slice() });
  }

  getJoin(r: JoinerCall): Promise<RelayResult<{ join: JoinStatus }>> {
    this.calls.push({ name: 'getJoin', request: r });
    const s = this.joinStatus;
    if (s === 'throw') return Promise.reject(new Error('network down'));
    if ('error' in s) return Promise.resolve({ ok: false, error: s.error });
    return Promise.resolve({ ok: true, join: s });
  }

  deleteWelcome(r: JoinerCall): Promise<RelayResult> {
    this.calls.push({ name: 'deleteWelcome', request: r });
    return this.answer('deleteWelcome', {});
  }

  postConfirm(r: PostConfirmRequest): Promise<RelayResult> {
    this.calls.push({ name: 'postConfirm', request: r });
    return this.answer('postConfirm', {});
  }
}
