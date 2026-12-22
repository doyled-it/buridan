// A scripted `RelayHttp` for the relay transport tests. It records every request (and a snapshot
// of its body, so a test can see whether anything changed it after signing) and answers from a
// queue. Nothing here is a relay: no authentication, no state.

import { utf8ToBytes } from '@noble/hashes/utils.js';
import type { RelayHttp } from '../../src/sync/relay-http';

export type HttpRequest = Parameters<RelayHttp['request']>[0];

export type RecordedRequest = HttpRequest & {
  /** The body bytes at the moment `request` was called. */
  bodySnapshot: Uint8Array | undefined;
};

export type Scripted = { status: number; body?: Uint8Array | string | object } | { reject: Error };

/** A JSON answer. A string body is sent as written, so a test can spell `"__proto__"` keys. */
export function reply(status: number, body: object | string = {}): Scripted {
  return { status, body };
}

export function fail(message = 'network down'): Scripted {
  return { reject: new Error(message) };
}

function bytesOf(body: Uint8Array | string | object | undefined): Uint8Array {
  if (body === undefined) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  return utf8ToBytes(typeof body === 'string' ? body : JSON.stringify(body));
}

export class FakeRelayHttp implements RelayHttp {
  readonly requests: RecordedRequest[] = [];
  private readonly queue: Scripted[] = [];

  /** Queues the answer to the next request. */
  next(...answers: Scripted[]): this {
    this.queue.push(...answers);
    return this;
  }

  request(r: HttpRequest): Promise<{ status: number; body: Uint8Array }> {
    this.requests.push({ ...r, bodySnapshot: r.body?.slice() });
    const answer = this.queue.shift();
    if (answer === undefined) return Promise.reject(new Error('no scripted answer'));
    if ('reject' in answer) return Promise.reject(answer.reject);
    return Promise.resolve({ status: answer.status, body: bytesOf(answer.body) });
  }

  last(): RecordedRequest {
    const r = this.requests[this.requests.length - 1];
    if (r === undefined) throw new Error('no request was made');
    return r;
  }
}
