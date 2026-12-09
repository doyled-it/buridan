// The named limits of the sync protocol (spec section 4) and the relay design. One place.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Whole envelope, in bytes. */
export const ENV_MAX = 20480;
/** Padding unit, in bytes. */
export const PAD_BLOCK = 256;
/** Token bucket per device: burst size and refill per second. */
export const OPS_BURST = 300;
export const OPS_REFILL = 2;
/** Accepted ops per space per UTC day. */
export const OPS_PER_DAY = 5000;
/** Stored bytes per paired space. */
export const SPACE_QUOTA = 25 * 1024 * 1024;
/** One-device (unpaired) space: bytes, ops and lifetime in ms. */
export const UNPAIRED_QUOTA_BYTES = 65536;
export const UNPAIRED_QUOTA_OPS = 20;
export const UNPAIRED_TTL = DAY;
/** One `ops` message during catch-up. */
export const CATCHUP_BATCH_OPS = 200;
export const CATCHUP_BATCH_BYTES = 1024 * 1024;
/** Owner decision after the cost probe: one full catch-up per device per minute. */
export const CATCHUP_MIN_INTERVAL = MINUTE;
/** Space creations per client IP (IPv4 address or IPv6 /64) per hour. */
export const CREATE_PER_IP_HOUR = 10;
export const CREATE_WINDOW = HOUR;
/** Relay deletes pending joins and welcomes after this many ms. */
export const JOIN_TTL = 10 * MINUTE;
/** An invite's `expires_at` may be at most this far ahead of the relay's clock (QR_TTL is 2 min). */
export const INVITE_MAX_TTL = 10 * MINUTE;
/** The longest sealed welcome the relay stores, in bytes (about 2.6 KB sealed in practice). */
export const WELCOME_MAX = 6144;
/** The longest joiner name ciphertext (display name and model, at most 64 bytes each, plus a tag). */
export const NAME_CT_MAX = 256;
/** Largest request body of a `decision` call (a base64url welcome of WELCOME_MAX bytes and more). */
export const DECISION_BODY_MAX = 12288;
/** A socket that has not said hello is closed after this many ms. */
export const HELLO_DEADLINE = 30 * SECOND;
/** Hint spacing per phone, and pushes per space per window. */
export const HINT_MIN_INTERVAL = 5 * SECOND;
export const PUSH_BUDGET = 30;
export const PUSH_BUDGET_WINDOW = DAY;
/** The provider's receipts are read this long after a send, and again after this long if not ready. */
export const PUSH_RECEIPT_DELAY = 15 * MINUTE;
/** A receipt the provider still has not produced after this long is given up on. */
export const PUSH_RECEIPT_TTL = DAY;
/** Tickets asked for in one receipts call. */
export const PUSH_RECEIPT_BATCH = 100;
/** The longest push token the relay stores. */
export const PUSH_TOKEN_MAX = 256;
export const TOMBSTONE_TTL = 90 * DAY;
export const INACTIVITY_TTL = 365 * DAY;
/** Wrong invite tokens before the invite burns. */
export const WRONG_INVITE_TOKENS = 5;
/** Accepted distance between a caller's `ts` and the relay clock, in ms. */
export const CLOCK_SKEW_MAX = 300_000;
/** Largest request body the relay reads for JSON calls. */
export const JSON_BODY_MAX = 8192;
/** Wire version this relay speaks. */
export const PROTO_MIN = 1;
export const PROTO_MAX = 1;

/** The limits a phone is told in the 201 of `POST /spaces`. */
export const PUBLIC_LIMITS = {
  env_max: ENV_MAX,
  pad_block: PAD_BLOCK,
  ops_burst: OPS_BURST,
  ops_refill_per_s: OPS_REFILL,
  ops_per_day: OPS_PER_DAY,
  space_quota: SPACE_QUOTA,
  unpaired_quota_bytes: UNPAIRED_QUOTA_BYTES,
  unpaired_quota_ops: UNPAIRED_QUOTA_OPS,
  catchup_batch_ops: CATCHUP_BATCH_OPS,
  catchup_batch_bytes: CATCHUP_BATCH_BYTES,
  hint_min_interval_ms: HINT_MIN_INTERVAL,
  clock_skew_max_ms: CLOCK_SKEW_MAX,
} as const;
