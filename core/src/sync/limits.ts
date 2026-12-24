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

// Sync client write path (sync-client design, "Writing" and "Rollback"; sync protocol 3.2, 3.4, 5.1).

/** Most `vv` entries an op carries (sync protocol 3.2: `vv_count` 0 to 2). */
export const MAX_VV = 2;
/** How long a `put` may go without an `ack` or `nack` before it is sent again on the same connection, in ms. */
export const PUT_TIMEOUT_MS = 20000;
/**
 * How long an acked op may go without its echo in an `ops` frame before the retained wire is sent
 * again, in ms. A relay that acks and drops is caught here (or at the next `ready`).
 */
export const ECHO_TIMEOUT_MS = 30000;
/**
 * How long the client waits after a relay `quota_full` before it tries the head of the outbox
 * again, in ms (30 min). The cap is daily, so there is nothing to gain by asking sooner; later ops
 * queue behind the refused one.
 */
export const QUOTA_BACKOFF_MS = 1800000;
/** How many times one op is sent again for a missing ack or echo before the app shows `delivery_stalled`. */
export const DELIVERY_STALL_RESENDS = 3;

// Sync client driver (sync-client design, "Selectors"; sync protocol 3.4 and 5.2).

/**
 * How old an op of ours must be, and still missing from the partner's newest `vv`, before the app
 * shows "your partner has not received your latest changes" (D9, `ACK_STALL`), in ms (24 h).
 */
export const STALL_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * How long every connection attempt must have failed (no `ready` in between) before the app shows
 * `cannot_reach` for a plain outage, in ms (1 h). Shorter blips stay silent.
 */
export const OUTAGE_NOTICE_MS = 60 * 60 * 1000;
/**
 * How far this phone's clock may be from the relay's, read from the relay's `challenge`, before the
 * client stops with `clock_skew` (5 min, the window the relay itself applies to signed requests).
 */
export const CLOCK_SKEW_LIMIT_MS = 5 * 60 * 1000;
/** How long refused `not_found` handshakes must go on before the space may be called ended, in ms (24 h; sync protocol 5.2). */
export const END_OF_SPACE_MS = 24 * 60 * 60 * 1000;
/** In how many distinct app launches the refused handshakes must have happened (sync protocol 5.2). */
export const END_OF_SPACE_LAUNCHES = 3;
