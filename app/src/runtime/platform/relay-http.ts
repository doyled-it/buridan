// The RelayHttp port over `fetch` (app-runtime design 6.5). The relay is untrusted, so:
//
// - `redirect: 'error'`: a redirect rejects, and a redirect status or a `redirected` response
//   that fetch hands back anyway is refused too.
// - One AbortController covers the whole call, connection and body read. At `timeoutMs` it aborts
//   and the call rejects.
// - The body is capped at `maxResponseBytes`. A `Content-Length` over the cap rejects before any
//   byte is read. The body is then read chunk by chunk and the read stops, and the request is
//   aborted, the moment the running total passes the cap, so a relay that lies about or omits the
//   length cannot make the phone buffer more than the cap plus one chunk. The Expo runtime's
//   `fetch` streams (`response.body`); a runtime without a stream falls back to reading it whole
//   and checking the length afterwards.
// - It resolves with the status and bytes of every other response, error statuses included. It
//   sets no `Host` header: the platform derives it from the URL.
// - Errors are fixed strings. The URL, headers and body never reach an error or the log (the log
//   gets the path template, the status and the elapsed time).

import type { RelayHttp } from '@buridan/core';
import { log } from './log';

type Request = Parameters<RelayHttp['request']>[0];

type Reader = {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
};
type FetchResponse = {
  status: number;
  redirected?: boolean;
  headers: { get(name: string): string | null };
  body?: { getReader?(): Reader } | null;
  arrayBuffer(): Promise<ArrayBuffer>;
};
type FetchLike = (url: string, init: Record<string, unknown>) => Promise<FetchResponse>;

class HttpRejected extends Error {
  constructor(why: 'redirect' | 'too_large' | 'timeout' | 'network') {
    super(`relay_http_${why}`);
    this.name = 'HttpRejected';
  }
}

/** The path of `url` for the log (the template step drops ids). No URL parser: React Native's is partial. */
function pathOf(url: string): string {
  return /^[a-z]+:\/\/[^/?#]+(\/[^?#]*)?/i.exec(url)?.[1] ?? '/';
}

/** Parses a Content-Length that is plain digits; anything else is ignored (the read is capped anyway). */
function declaredLength(res: FetchResponse): number | null {
  const raw = res.headers.get('content-length');
  if (raw === null || !/^[0-9]{1,15}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

async function readBounded(res: FetchResponse, cap: number): Promise<Uint8Array> {
  const reader = res.body?.getReader?.();
  const declared = declaredLength(res);
  if (declared !== null && declared > cap) {
    await reader?.cancel().catch(() => undefined);
    throw new HttpRejected('too_large');
  }
  if (reader === undefined) {
    const whole = new Uint8Array(await res.arrayBuffer());
    if (whole.length > cap) throw new HttpRejected('too_large');
    return whole;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!(value instanceof Uint8Array)) throw new HttpRejected('network');
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new HttpRejected('too_large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** `fetchFn` is for tests; the app uses the runtime's global `fetch`. */
export function fetchRelayHttp(fetchFn?: FetchLike): RelayHttp {
  return {
    async request(r: Request) {
      const doFetch = fetchFn ?? (globalThis.fetch as unknown as FetchLike);
      const started = Date.now();
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, r.timeoutMs);
      const where = `${r.method} ${pathOf(r.url)}`;
      try {
        const init: Record<string, unknown> = {
          method: r.method,
          headers: r.headers,
          redirect: 'error',
          signal: controller.signal,
        };
        if (r.body !== undefined) init.body = r.body;
        const res = await doFetch(r.url, init);
        if ((res.status >= 300 && res.status < 400) || res.redirected === true) {
          await res.body
            ?.getReader?.()
            .cancel()
            .catch(() => undefined);
          throw new HttpRejected('redirect');
        }
        const body = await readBounded(res, r.maxResponseBytes);
        log('http_response', where, { status: res.status, ms: Date.now() - started });
        return { status: res.status, body };
      } catch (error) {
        controller.abort();
        log('http_failed', where, { ms: Date.now() - started });
        // Whatever fetch threw may name the URL; the caller gets a fixed error.
        if (error instanceof HttpRejected) throw error;
        throw new HttpRejected(timedOut ? 'timeout' : 'network');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
