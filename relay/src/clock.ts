// The only place the relay reads the clock. Tests replace the source with setNow.

let source: (() => number) | null = null;

/** Unix time in ms. */
export function now(): number {
  return source ? source() : Date.now();
}

/** Replace the clock (tests only). Pass null to restore the real clock. */
export function setNow(fn: (() => number) | null): void {
  source = fn;
}
