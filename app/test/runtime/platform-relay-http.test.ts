import { fetchRelayHttp } from '../../src/runtime/platform/relay-http';

type FetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
  redirect?: string;
  signal?: AbortSignal;
};

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** A response whose body arrives as the given chunks, through a reader the test can watch. */
function streamed(status: number, chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const state = { reads: 0, cancelled: false };
  const queue = [...chunks];
  const res = {
    status,
    redirected: false,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    body: {
      getReader: () => ({
        read: async () => {
          state.reads += 1;
          const next = queue.shift();
          return next === undefined
            ? { done: true as const, value: undefined }
            : { done: false as const, value: next };
        },
        cancel: async () => {
          state.cancelled = true;
        },
        releaseLock: () => undefined,
      }),
    },
    arrayBuffer: async () => {
      throw new Error('the adapter must read through the reader when there is one');
    },
  };
  return { res, state };
}

const base = {
  method: 'GET' as const,
  url: 'https://relay.example/v1/spaces/x',
  headers: { jt: 'abc' },
  timeoutMs: 1000,
  maxResponseBytes: 16,
};

describe('fetchRelayHttp', () => {
  it('passes a normal response through, error statuses included', async () => {
    const { res } = streamed(404, [enc('{"error"'), enc(':"not_found"}')]);
    const fetchFn = jest.fn(async () => res);
    const http = fetchRelayHttp(fetchFn as never);
    const out = await http.request({ ...base, maxResponseBytes: 64 });
    expect(out.status).toBe(404);
    expect(new TextDecoder().decode(out.body)).toBe('{"error":"not_found"}');
    expect(out.body).toBeInstanceOf(Uint8Array);
  });

  it('sends method, url, headers and the body bytes, with redirect error', async () => {
    const { res } = streamed(200, [enc('{}')]);
    const fetchFn = jest.fn<Promise<unknown>, [string, FetchInit]>(async () => res);
    const http = fetchRelayHttp(fetchFn as never);
    const body = enc('{"a":1}');
    await http.request({
      ...base,
      method: 'PUT',
      headers: { authorization: 'x', 'content-type': 'application/json' },
      body,
    });
    const [url, init] = fetchFn.mock.calls[0] as [string, FetchInit];
    expect(url).toBe(base.url);
    expect(init.method).toBe('PUT');
    expect(init.redirect).toBe('error');
    expect(init.headers).toEqual({ authorization: 'x', 'content-type': 'application/json' });
    expect(init.body).toEqual(body);
    expect(init.signal).toBeDefined();
  });

  it('sends no body for a GET and sets no Host header', async () => {
    const { res } = streamed(200, []);
    const fetchFn = jest.fn<Promise<unknown>, [string, FetchInit]>(async () => res);
    await fetchRelayHttp(fetchFn as never).request(base);
    const init = (fetchFn.mock.calls[0] as [string, FetchInit])[1];
    expect(init).not.toHaveProperty('body');
    expect(Object.keys(init.headers ?? {}).map((k) => k.toLowerCase())).not.toContain('host');
  });

  it('rejects on a redirect (fetch refuses it)', async () => {
    const fetchFn = jest.fn(async () => {
      throw new TypeError('Redirect is not allowed when redirect mode is error');
    });
    await expect(fetchRelayHttp(fetchFn as never).request(base)).rejects.toBeInstanceOf(Error);
  });

  it('rejects a redirect status even if fetch handed it back', async () => {
    for (const status of [301, 302, 307, 308]) {
      const { res } = streamed(status, []);
      const fetchFn = jest.fn(async () => res);
      await expect(fetchRelayHttp(fetchFn as never).request(base)).rejects.toBeInstanceOf(Error);
    }
    const redirected = { ...streamed(200, []).res, redirected: true };
    await expect(
      fetchRelayHttp((async () => redirected) as never).request(base),
    ).rejects.toBeInstanceOf(Error);
  });

  it('rejects on timeout and aborts the request', async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const fetchFn = jest.fn(
        (_url: string, init: FetchInit) =>
          new Promise((_resolve, reject) => {
            signal = init.signal;
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const pending = fetchRelayHttp(fetchFn as never).request({ ...base, timeoutMs: 500 });
      const settled = pending.then(
        () => 'resolved',
        () => 'rejected',
      );
      jest.advanceTimersByTime(499);
      await Promise.resolve();
      expect(signal?.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      await expect(settled).resolves.toBe('rejected');
      expect(signal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects when the body stalls past the timeout', async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const res = {
        status: 200,
        redirected: false,
        headers: { get: () => null },
        body: {
          getReader: () => ({
            read: () =>
              new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(new Error('aborted')));
              }),
            cancel: async () => undefined,
            releaseLock: () => undefined,
          }),
        },
      };
      const fetchFn = jest.fn(async (_url: string, init: FetchInit) => {
        signal = init.signal;
        return res;
      });
      const settled = fetchRelayHttp(fetchFn as never)
        .request({ ...base, timeoutMs: 500 })
        .then(
          () => 'resolved',
          () => 'rejected',
        );
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(500);
      await expect(settled).resolves.toBe('rejected');
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears its timer after a normal response', async () => {
    jest.useFakeTimers();
    try {
      const { res } = streamed(200, [enc('{}')]);
      await fetchRelayHttp((async () => res) as never).request(base);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects on a Content-Length over the cap before reading the body', async () => {
    const { res, state } = streamed(200, [enc('x')], { 'content-length': '17' });
    const fetchFn = jest.fn(async () => res);
    await expect(fetchRelayHttp(fetchFn as never).request(base)).rejects.toBeInstanceOf(Error);
    expect(state.reads).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it('accepts a body exactly at the cap', async () => {
    const { res } = streamed(200, [enc('0123456789'), enc('abcdef')], { 'content-length': '16' });
    const out = await fetchRelayHttp((async () => res) as never).request(base);
    expect(out.body).toHaveLength(16);
  });

  it('rejects when the body read goes over the cap and stops reading', async () => {
    // No Content-Length (chunked), a lying relay.
    const { res, state } = streamed(200, [
      enc('0123456789'),
      enc('abcdefgh'),
      enc('never read'),
      enc('never read'),
    ]);
    await expect(fetchRelayHttp((async () => res) as never).request(base)).rejects.toBeInstanceOf(
      Error,
    );
    expect(state.reads).toBe(2);
    expect(state.cancelled).toBe(true);
  });

  it('rejects when Content-Length lies low and the body is longer', async () => {
    const { res, state } = streamed(200, [enc('0123456789abcdefg')], { 'content-length': '3' });
    await expect(fetchRelayHttp((async () => res) as never).request(base)).rejects.toBeInstanceOf(
      Error,
    );
    expect(state.cancelled).toBe(true);
  });

  it('ignores a malformed Content-Length and caps the read anyway', async () => {
    const { res } = streamed(200, [enc('ok')], { 'content-length': 'banana' });
    const out = await fetchRelayHttp((async () => res) as never).request(base);
    expect(out.body).toEqual(enc('ok'));
  });

  it('without a stream, checks the length after reading', async () => {
    const make = (n: number) => ({
      status: 200,
      redirected: false,
      headers: { get: () => null },
      body: null,
      arrayBuffer: async () => new Uint8Array(n).buffer,
    });
    const ok = await fetchRelayHttp((async () => make(16)) as never).request(base);
    expect(ok.body).toHaveLength(16);
    await expect(
      fetchRelayHttp((async () => make(17)) as never).request(base),
    ).rejects.toBeInstanceOf(Error);
  });

  it('errors never carry the url, headers or body', async () => {
    const fetchFn = jest.fn(async () => {
      throw new Error('boom https://relay.example/v1/spaces/SECRETPATH jt=abc');
    });
    const failure = await fetchRelayHttp(fetchFn as never)
      .request(base)
      .then(
        () => null,
        (e: unknown) => e as Error,
      );
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).not.toContain('relay.example');
    expect(failure?.message).not.toContain('abc');
    expect(failure?.message).not.toContain('SECRETPATH');
  });
});
