/**
 * Classify what the camera reads and gate repeats (design 9, plan Task 7).
 *
 * Pure logic. The scanned text comes from untrusted camera input, and a valid read is a one-time
 * pairing secret. Nothing here throws, logs, reads a clock or sets a timer. The decoded bytes live
 * only in what `classifyScan` and the gate return; the caller hands them to `join` once and
 * zero-fills them. The relay id is not checked here: the session answers `not_available` or
 * `relay_refused`.
 */

import { QR_LEN, decodeQr, fromB64u } from '@buridan/core';

/** Characters in the unpadded base64url spelling of the 84 byte payload (4 per 3 bytes). */
const QR_TEXT_LEN = (QR_LEN / 3) * 4;

/** The default wait before a run of wrong codes earns a hint. */
const DEFAULT_WRONG_TOAST_AFTER_MS = 3000;

export type ScanResult = { kind: 'ok'; bytes: Uint8Array } | { kind: 'ignored' };

const IGNORED: ScanResult = { kind: 'ignored' };

/**
 * `ok` with the 84 payload bytes only for exact base64url text of a qr_v 1, mode 1, slot 1 payload.
 * Anything else, including a non-string, is `ignored`. No error leaves this function, so no text
 * can ride out in a message.
 */
export function classifyScan(text: string): ScanResult {
  // The length check comes first: it bounds the work done on a hostile or huge read.
  if (typeof text !== 'string' || text.length !== QR_TEXT_LEN) return IGNORED;
  let bytes: Uint8Array | null = null;
  try {
    bytes = fromB64u(text);
    decodeQr(bytes);
    return { kind: 'ok', bytes };
  } catch {
    // Bytes decoded from a rejected read are still wiped.
    if (bytes) bytes.fill(0);
    return IGNORED;
  }
}

export type ScanGateResult =
  { kind: 'none' } | { kind: 'found'; bytes: Uint8Array } | { kind: 'wrong_code' };

export type ScanGate = {
  /** Feed one camera read with the caller's clock. */
  feed(text: string, nowMs: number): ScanGateResult;
  /** Forget the found read and the wrong code clock. */
  reset(): void;
};

const NONE: ScanGateResult = { kind: 'none' };
const WRONG_CODE: ScanGateResult = { kind: 'wrong_code' };

/**
 * `found` once, then `none` for everything until `reset()`. Reads that are not ours earn one
 * `wrong_code` after `wrongToastAfterMs` (default 3000) since the first wrong read, and another no
 * sooner than that after the last. A valid read at any time still wins.
 */
export function createScanGate(opts?: { wrongToastAfterMs?: number }): ScanGate {
  const raw = opts?.wrongToastAfterMs;
  const after =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WRONG_TOAST_AFTER_MS;
  let found = false;
  // The time the current wrong streak is measured from: its first read, then the last hint.
  let since: number | null = null;

  return {
    feed(text, nowMs) {
      if (found) return NONE;
      const r = classifyScan(text);
      if (r.kind === 'ok') {
        found = true;
        since = null;
        return { kind: 'found', bytes: r.bytes };
      }
      // A clock that is not a number cannot start or advance the streak.
      if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return NONE;
      if (since === null) {
        since = nowMs;
        return NONE;
      }
      if (nowMs - since >= after) {
        since = nowMs;
        return WRONG_CODE;
      }
      return NONE;
    },
    reset() {
      found = false;
      since = null;
    },
  };
}
