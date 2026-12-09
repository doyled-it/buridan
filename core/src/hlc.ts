/**
 * Hybrid logical clock, packed as the sync protocol's u64:
 * `hlc = (unix ms << 16) | logical`. Held as a bigint because a u64 does not
 * fit a JavaScript number. The core never reads the system clock: callers pass
 * `nowMs` in.
 */

export type Hlc = bigint;

const LOGICAL_BITS = 16n;
const LOGICAL_MASK = 0xffffn;
const MS_MAX = (1n << 48n) - 1n;

/** Protocol limit: a received hlc more than this far ahead of local time is flagged. */
export const HLC_MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

export function hlcPack(ms: number, logical: number): Hlc {
  if (!Number.isSafeInteger(ms) || ms < 0 || BigInt(ms) > MS_MAX) {
    throw new RangeError(`hlcPack: ms out of range (${ms})`);
  }
  if (!Number.isInteger(logical) || logical < 0 || logical > 0xffff) {
    throw new RangeError(`hlcPack: logical out of range (${logical})`);
  }
  return (BigInt(ms) << LOGICAL_BITS) | BigInt(logical);
}

export function hlcMs(hlc: Hlc): number {
  return Number(hlc >> LOGICAL_BITS);
}

export function hlcLogical(hlc: Hlc): number {
  return Number(hlc & LOGICAL_MASK);
}

/** True for a value that fits the protocol's u64. */
export function isHlc(value: unknown): value is Hlc {
  return typeof value === 'bigint' && value >= 0n && value < 1n << 64n;
}

/** The hlc for the next local operation: strictly greater than `last`. */
export function hlcSend(last: Hlc, nowMs: number): Hlc {
  checkNow(nowMs);
  checkClock(last);
  const lastMs = last >> LOGICAL_BITS;
  const now = BigInt(nowMs);
  if (now > lastMs) return now << LOGICAL_BITS;
  const logical = (last & LOGICAL_MASK) + 1n;
  if (logical <= LOGICAL_MASK) return (lastMs << LOGICAL_BITS) | logical;
  if (lastMs + 1n > MS_MAX) throw new RangeError('hlcSend: clock is exhausted');
  return (lastMs + 1n) << LOGICAL_BITS;
}

function checkClock(clock: Hlc): void {
  if (!isHlc(clock)) throw new RangeError('the clock value is not a u64');
}

function checkNow(nowMs: number): void {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || BigInt(nowMs) > MS_MAX) {
    throw new RangeError(`now must be a whole number of milliseconds (${nowMs})`);
  }
}

/**
 * True when `remote` is past the future limit for local time `nowMs`: the same
 * test hlcReceive uses to refuse a clock, so a receiver that flags an op and
 * one that declines to adopt its clock always agree.
 */
export function hlcTooFarAhead(remote: Hlc, nowMs: bigint): boolean {
  return remote > (nowMs + BigInt(HLC_MAX_FUTURE_MS)) << LOGICAL_BITS;
}

export interface HlcReceive {
  /** The local clock after seeing `remote`: at least `last`, and at least `remote` unless flagged. */
  hlc: Hlc;
  /** True when `remote` was too far ahead of local time to adopt. */
  flagged: boolean;
}

/**
 * Updates the local clock after receiving an op. A remote clock more than the
 * limit ahead is flagged and not adopted, so the local clock cannot be dragged
 * forward. The op's own hlc is never altered, because merging must use the
 * author's raw value on both phones.
 */
export function hlcReceive(last: Hlc, remote: Hlc, nowMs: number): HlcReceive {
  checkNow(nowMs);
  checkClock(last);
  checkClock(remote);
  if (hlcTooFarAhead(remote, BigInt(nowMs))) return { hlc: last, flagged: true };
  return { hlc: remote > last ? remote : last, flagged: false };
}

export function hlcToJson(hlc: Hlc): string {
  return hlc.toString(10);
}

export function hlcFromJson(text: string): Hlc {
  if (!/^(0|[1-9][0-9]{0,19})$/.test(text)) throw new RangeError('hlcFromJson: not a decimal u64');
  const value = BigInt(text);
  if (!isHlc(value)) throw new RangeError('hlcFromJson: exceeds u64');
  return value;
}

/** A device's own clock. */
export class HlcClock {
  private last: Hlc;

  constructor(initial: Hlc = 0n) {
    checkClock(initial);
    this.last = initial;
  }

  get value(): Hlc {
    return this.last;
  }

  /** The hlc to stamp on the next local operation. */
  send(nowMs: number): Hlc {
    this.last = hlcSend(this.last, nowMs);
    return this.last;
  }

  /** Observe a received op's hlc. Returns true when it was flagged as too far ahead. */
  receive(remote: Hlc, nowMs: number): boolean {
    const result = hlcReceive(this.last, remote, nowMs);
    this.last = result.hlc;
    return result.flagged;
  }
}
