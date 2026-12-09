/** Limits `value` to the closed range [min, max]. Throws if min exceeds max. */
export function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    throw new RangeError(`clamp: min (${min}) exceeds max (${max})`);
  }
  return Math.min(Math.max(value, min), max);
}
