// Error codes and bodies of the sync protocol (spec section 5).

export type ErrorCode =
  | 'bad_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'exists'
  | 'gone'
  | 'expired'
  | 'used'
  | 'rate_limited'
  | 'quota_full'
  | 'too_large'
  | 'counter_gap'
  | 'unsupported_version'
  | 'clock_skew'
  | 'pair_aborted';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthenticated: 401,
  clock_skew: 401,
  forbidden: 403,
  not_found: 404,
  exists: 409,
  used: 409,
  counter_gap: 409,
  gone: 410,
  expired: 410,
  pair_aborted: 410,
  too_large: 413,
  rate_limited: 429,
  quota_full: 507,
  unsupported_version: 426,
};

export interface ErrorExtra {
  retry_after_ms?: number;
  min?: number;
  max?: number;
  /** u64 counter, as a decimal string. */
  expected?: string;
  /** u64 ms, as a decimal string. */
  server_time?: string;
}

/** HTTP status for a code. */
export function statusOf(code: ErrorCode): number {
  return STATUS[code];
}

/** The JSON body for an error, also used for WebSocket `nack` and error frames. */
export function errorBody(
  code: ErrorCode,
  extra: ErrorExtra = {},
): { error: ErrorCode } & ErrorExtra {
  return { error: code, ...extra };
}

export function errorResponse(code: ErrorCode, extra: ErrorExtra = {}): Response {
  return new Response(JSON.stringify(errorBody(code, extra)), {
    status: STATUS[code],
    headers: { 'content-type': 'application/json' },
  });
}
