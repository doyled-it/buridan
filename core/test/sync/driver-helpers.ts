// Small helpers the driver test suites share. Nothing here touches the code under test.

/** Bytes counting up from `start`, wrapping at 256: stable, distinct test values. */
export const ramp = (n: number, start = 0): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i + start) & 255);

export const allZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

export const hex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Runs the microtask queue dry: the drivers and the fakes only use promises. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 200; i++) await Promise.resolve();
}
