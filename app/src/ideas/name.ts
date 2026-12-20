// The display name rule, mirroring the session's own check in `app-session.ts` (`cleanName`): trimmed,
// 1 to 40 code points, at most 64 UTF-8 bytes, no control characters and no lone surrogates. The
// session stays the authority (it throws `invalid_name`); this lets the first launch screen say so
// before the call. Pure: no React, no platform.

export const MAX_NAME_CODE_POINTS = 40;
export const MAX_NAME_BYTES = 64;

export type NameResult =
  { ok: true; name: string } | { ok: false; reason: 'empty' | 'too_long' | 'bad_chars' };

/** UTF-8 length counted per code point, so it needs neither TextEncoder nor Buffer. */
function utf8Length(points: readonly string[]): number {
  let bytes = 0;
  for (const ch of points) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export function validateDisplayName(raw: string): NameResult {
  const name = raw.trim();
  const points = Array.from(name);
  if (points.length === 0) return { ok: false, reason: 'empty' };
  // Bad characters win over length: a name with a control character is not fixed by shortening it.
  for (const ch of points) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x20 || cp === 0x7f || (cp >= 0xd800 && cp <= 0xdfff)) {
      return { ok: false, reason: 'bad_chars' };
    }
  }
  if (points.length > MAX_NAME_CODE_POINTS || utf8Length(points) > MAX_NAME_BYTES) {
    return { ok: false, reason: 'too_long' };
  }
  return { ok: true, name };
}
