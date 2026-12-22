import * as Device from 'expo-device';

// The phone model the join and the Allow prompt show ("iPhone 15", "Pixel 9"). The protocol caps
// it at 64 UTF-8 bytes (core `nameBytes`), so it is cut here on a character boundary.
const MAX_BYTES = 64;

function clip(text: string): string {
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + size > MAX_BYTES) break;
    out += ch;
    bytes += size;
  }
  return out;
}

function clean(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return clip(raw.replace(/[\u0000-\u001f\u007f]/g, '').trim());
}

export function deviceModel(): string {
  return clean(Device.modelName) || clean(Device.osName) || 'Phone';
}
