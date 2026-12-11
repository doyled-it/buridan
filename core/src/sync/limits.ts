// Protocol limits for the stage 1a envelope. Named so that tests and the
// receiver cite one definition.

// The hybrid-clock drift bound already lives in hlc.ts; one definition only.
export { HLC_MAX_FUTURE_MS } from '../hlc';

/** Inner plaintext is padded to a multiple of this many bytes. */
export const PAD_BLOCK = 256;
/** Largest accepted wire envelope, in bytes. */
export const ENV_MAX = 20480;
/** Most parked or gap-buffered items a receiver holds. */
export const MAX_PENDING = 500;
/** How long a counter gap may stay open before it is reported, in ms. */
export const GAP_TIMEOUT_MS = 60000;
/** Largest operation payload, in bytes. */
export const MAX_PAYLOAD = 16384;

// Pairing timers (section 4 of the qr-pairing design; sync protocol 6.2).
// The relay keeps its own JOIN_TTL; relay/test/vectors.test.ts asserts the two agree.

/** How long a pairing QR stays valid, judged by the inviter's clock (2 min). */
export const QR_TTL_MS = 120000;
/** How long the inviter waits for the human Yes or No after Allow (2 min). */
export const YESNO_TTL_MS = 120000;
/** How long the joiner waits for a valid welcome after approval (30 s). */
export const WELCOME_WAIT_MS = 30000;
/**
 * How long the joiner waits for a valid welcome after posting its join (2 min), whether or not the
 * inviter has approved yet. Sync protocol 6.2 step 5: "or 2 minutes of waiting".
 */
export const JOIN_WAIT_MS = 120000;
/** How long the relay keeps a pending join or welcome (10 min). */
export const JOIN_TTL_MS = 600000;
/** How often the inviter and joiner poll the join status route (2 s). */
export const JOIN_POLL_MS = 2000;

// Sync client timers and bounds (sync-client design, "Cursor" and "Connection").

/** First reconnect delay after a failed or dropped connection, in ms. Doubles per failure. */
export const BACKOFF_BASE_MS = 1000;
/** Longest reconnect delay, in ms (5 min). The app also reconnects at once when it is foregrounded. */
export const BACKOFF_CAP_MS = 300000;
/** Longest wait the client honours from a relay `rate_limited` hello, in ms (2 min), whatever the relay says. */
export const RATE_LIMIT_WAIT_MAX_MS = 120000;
/** First delay before a failed Store commit is tried again, in ms. Doubles per failure. */
export const COMMIT_RETRY_MS = 1000;
/** How many times a failed commit is retried before the client surfaces `storage_failed` and reconnects. */
export const COMMIT_MAX_RETRIES = 3;
/** Most `ops` frames held while an earlier one is still being applied and saved. */
export const MAX_QUEUED_BATCHES = 64;
/** The WebSocket protocol version this client speaks in `hello` (sync protocol 5.1). */
export const SYNC_PROTO = 1;
/** The key epoch this client speaks in `hello`; always 1 in stage 1a. */
export const SYNC_EPOCH = 1;
