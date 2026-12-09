// Test fixtures. Everything here is built from the spec text, not from relay/src/wire.ts,
// so a drift in wire.ts shows up as a failing test. Hashing uses Web Crypto, not noble.
import { ed25519 } from '@noble/curves/ed25519.js';

export const NOW = 1_800_000_000_000;
export const HOST = 'relay.test';

const enc = new TextEncoder();

export function cat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function u8(n: number): Uint8Array {
  return Uint8Array.of(n);
}
export function u16(n: number): Uint8Array {
  return Uint8Array.of(n >>> 8, n & 0xff);
}
export function u32(n: number): Uint8Array {
  return Uint8Array.of(n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}
export function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n);
  return out;
}

/** Z("x"): ASCII buridan/v1/x then one 0x00. */
export function zs(label: string): Uint8Array {
  return cat(enc.encode(`buridan/v1/${label}`), u8(0));
}

export async function sha(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', cat(...parts)));
}

export function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.replaceAll(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** LEN16 of the lowercase host, the spec's origin. */
export function origin(host: string): Uint8Array {
  const bytes = enc.encode(host.toLowerCase());
  return cat(u16(bytes.length), bytes);
}

export interface TestDevice {
  seed: Uint8Array;
  signPk: Uint8Array;
  deviceId: Uint8Array;
  kemPk: Uint8Array;
  slot: number;
  dr: Uint8Array;
}

/** A device from a fixed seed: the same byte gives the same keys in every run. */
export async function makeDevice(seedByte: number, slot = 0): Promise<TestDevice> {
  const seed = new Uint8Array(32).fill(seedByte);
  const signPk = ed25519.getPublicKey(seed);
  const deviceId = (await sha(zs('device-id'), signPk)).slice(0, 16);
  const kemPk = new Uint8Array(1216).map((_, i) => (i * 7 + seedByte) & 0xff);
  const dr = cat(u8(slot), deviceId, signPk, kemPk);
  return { seed, signPk, deviceId, kemPk, slot, dr };
}

export async function coupleIdFor(nonce: Uint8Array): Promise<Uint8Array> {
  return (await sha(zs('couple-id'), nonce)).slice(0, 16);
}

export function nonceOf(n: number): Uint8Array {
  return new Uint8Array(32).map((_, i) => (n * 31 + i) & 0xff);
}

export interface CreateOptions {
  device: TestDevice;
  nonce: Uint8Array;
  ts?: bigint;
  host?: string;
  /** Overrides the derived couple_id (to test a wrong derivation). */
  coupleId?: Uint8Array;
  proto?: number;
}

export async function createBody(o: CreateOptions): Promise<string> {
  const coupleId = o.coupleId ?? (await coupleIdFor(o.nonce));
  const ts = o.ts ?? BigInt(NOW);
  const input = cat(
    zs('sig/create'),
    coupleId,
    o.nonce,
    o.device.dr,
    u64(ts),
    origin(o.host ?? HOST),
  );
  const sig = ed25519.sign(input, o.device.seed);
  return JSON.stringify({
    couple_id: b64u(coupleId),
    couple_nonce: b64u(o.nonce),
    DR: b64u(o.device.dr),
    ts: ts.toString(),
    proto: o.proto ?? 1,
    sig: b64u(sig),
  });
}

export function postCreate(
  fetcher: { fetch: (r: Request) => Promise<Response> },
  body: string,
  ip = '203.0.113.7',
  host = HOST,
): Promise<Response> {
  return fetcher.fetch(
    new Request(`https://${host}/v1/spaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body,
    }),
  );
}

/** Signed Authorization header for an authenticated HTTP call, per SIG_HTTP. */
export async function authHeader(
  device: TestDevice,
  method: string,
  path: string,
  body: Uint8Array,
  ts: bigint,
  host: string,
): Promise<string> {
  const input = cat(
    zs('sig/http'),
    origin(host),
    u16(method.length),
    enc.encode(method),
    u16(path.length),
    enc.encode(path),
    u64(ts),
    await sha(body),
  );
  const sig = ed25519.sign(input, device.seed);
  return `Buridan device=${b64u(device.deviceId)}, ts=${ts}, sig=${b64u(sig)}`;
}
