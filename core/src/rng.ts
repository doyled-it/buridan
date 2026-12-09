/**
 * Randomness is always passed in, never read from the environment, so every
 * draw is repeatable in tests. The app supplies a generator backed by the
 * platform's secure random source; tests supply a seeded one.
 */
export interface Rng {
  /** A float in [0, 1). */
  next(): number;
}

/** A small, fast, seedable generator for tests and simulations. Not for security. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return {
    next(): number {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/** An integer in [0, n). */
export function randomInt(rng: Rng, n: number): number {
  if (!Number.isInteger(n) || n <= 0)
    throw new RangeError('randomInt: n must be a positive integer');
  return Math.min(n - 1, Math.floor(rng.next() * n));
}

/** A shuffled copy (Fisher-Yates). */
export function shuffled<T>(rng: Rng, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(rng, i + 1);
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return out;
}

/** An index chosen with probability proportional to its weight. Weights must be positive. */
export function weightedIndex(rng: Rng, weights: readonly number[]): number {
  if (weights.length === 0) throw new RangeError('weightedIndex: no weights');
  const total = weights.reduce((sum, w) => sum + w, 0);
  let target = rng.next() * total;
  for (let i = 0; i < weights.length; i++) {
    target -= weights[i] as number;
    if (target < 0) return i;
  }
  return weights.length - 1;
}
