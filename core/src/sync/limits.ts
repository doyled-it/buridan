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
