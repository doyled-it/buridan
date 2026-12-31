/**
 * The inviter's pairing code as a vector matrix (design 9, plan Task 6).
 *
 * Pure logic. The 84 byte payload carries a one-time pairing secret, so this file never logs, never
 * puts a byte or the text in an error message, and keeps the drawn matrix only inside a `QrHolder`
 * until `clear()`. The drawing itself (react-native-svg, the quiet zone) lives in the QR tile.
 */

import { QR_LEN, toB64u } from '@buridan/core';
import { encodeQR } from 'qr';

/** The code as dark and light modules. The quiet zone is the drawing code's job, not the matrix's. */
export type QrMatrix = {
  /** Modules per side (41 for the 112 character payload at error correction low). */
  readonly size: number;
  /** True when the module at column `x`, row `y` is dark. Anything outside the symbol is light. */
  dark(x: number, y: number): boolean;
};

/** Base64url (no padding) of the payload; 112 characters for the 84 byte QR payload. */
export function qrToText(bytes: Uint8Array): string {
  return toB64u(bytes);
}

/** The text is base64url, so it is plain ASCII. Anything else is a bug, and it must not echo the text. */
function asciiBytes(text: string, into: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(text.length);
  into.push(out);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7f) throw new Error('QR text must be ASCII');
    out[i] = c;
  }
  return out;
}

/**
 * Encode the text and keep the modules in one flat byte array that the returned matrix reads. The
 * caller wipes `modules` to retire the matrix.
 */
function build(text: string): { matrix: QrMatrix; modules: Uint8Array } {
  // `qr` encodes byte-mode text with `new TextEncoder()` unless given an encoder. Hermes (React
  // Native) is not relied on to provide one, so hand the library the documented `textEncoder`
  // option. The text is ASCII, and the encoder's buffer is wiped once the encode is done.
  const scratch: Uint8Array[] = [];
  let raw: boolean[][];
  try {
    raw = encodeQR(text, 'raw', {
      ecc: 'low',
      // The library insists on a border of at least one module; the ring is sliced off below.
      border: 1,
      textEncoder: (s) => asciiBytes(s, scratch),
    });
  } finally {
    for (const b of scratch) b.fill(0);
  }
  const size = raw.length - 2;
  const modules = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = raw[y + 1] as boolean[];
    for (let x = 0; x < size; x++) modules[y * size + x] = row[x + 1] ? 1 : 0;
    row.fill(false);
  }
  (raw[0] as boolean[]).fill(false);
  (raw[raw.length - 1] as boolean[]).fill(false);
  const matrix: QrMatrix = {
    size,
    dark: (x, y) => x >= 0 && y >= 0 && x < size && y < size && modules[y * size + x] === 1,
  };
  return { matrix, modules };
}

/**
 * The symbol for `text` at the lowest error correction. The result stays readable for as long as
 * it is referenced; a screen that shows a pairing code goes through `QrHolder` instead.
 */
export function qrMatrix(text: string): QrMatrix {
  return build(text).matrix;
}

/**
 * One SVG path of unit squares in module coordinates, runs of dark modules merged per row:
 * `M<x> <y>h<n>v1h-<n>z`. Empty when nothing is dark (a cleared matrix). Scale it with a viewBox.
 */
export function qrPath(m: QrMatrix): string {
  let out = '';
  for (let y = 0; y < m.size; y++) {
    let x = 0;
    while (x < m.size) {
      if (!m.dark(x, y)) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < m.size && m.dark(end, y)) end++;
      const len = end - x;
      out += `M${x} ${y}h${len}v1h-${len}z`;
      x = end;
    }
  }
  return out;
}

/**
 * Owns the one live code. `set` copies the payload in, encodes it and zero-fills the copy, so the
 * caller wipes its own buffer and nothing else here holds the bytes. The matrix lives until
 * `clear()`, which zero-fills its modules too: a matrix handed out earlier then reads all light.
 * The only text made is a local string inside `set` (JavaScript strings cannot be wiped).
 */
export class QrHolder {
  private modules: Uint8Array | null = null;
  private current: QrMatrix | null = null;

  /** `alloc` makes the byte copy; tests pass one that records the buffer to check it is wiped. */
  constructor(private readonly alloc: (n: number) => Uint8Array = (n) => new Uint8Array(n)) {}

  set(bytes: Uint8Array): void {
    this.clear();
    if (!(bytes instanceof Uint8Array) || bytes.length !== QR_LEN) {
      throw new Error(`QR payload must be ${QR_LEN} bytes`);
    }
    const copy = this.alloc(QR_LEN);
    try {
      copy.set(bytes);
      const built = build(qrToText(copy));
      this.modules = built.modules;
      this.current = built.matrix;
    } finally {
      copy.fill(0);
    }
  }

  /** The held matrix, or null before `set` and after `clear`. */
  matrix(): QrMatrix | null {
    return this.current;
  }

  clear(): void {
    if (this.modules) this.modules.fill(0);
    this.modules = null;
    this.current = null;
  }
}
