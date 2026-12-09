import { DurableObject } from 'cloudflare:workers';
import { now } from './clock';
import { CREATE_PER_IP_HOUR, CREATE_WINDOW } from './limits';
import { b64u, sha256, z } from './wire';

const encoder = new TextEncoder();

/**
 * The limiter key for a client address: an IPv4 address whole, an IPv6 address reduced to its
 * /64, everything unparseable (or missing) in one shared bucket. An IPv4-mapped IPv6 address is
 * treated as the IPv4 address.
 */
export function ipKey(ip: string | null): string {
  if (!ip) return 'unknown';
  const text = ip.trim().toLowerCase();
  if (/^(\d{1,3})(\.\d{1,3}){3}$/.test(text)) {
    return text.split('.').every((p) => Number(p) <= 255) ? `v4:${text}` : 'unknown';
  }
  if (!text.includes(':')) return 'unknown';
  let v6 = text;
  const mapped = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v6);
  if (mapped) {
    const v4 = ipKey(mapped[2]!);
    if (v4 === 'unknown') return 'unknown';
    if (/^(::ffff:|0:0:0:0:0:ffff:)$/.test(mapped[1]!)) return v4;
    return 'unknown';
  }
  const halves = v6.split('::');
  if (halves.length > 2) return 'unknown';
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return 'unknown';
    groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return 'unknown';
  v6 = groups
    .slice(0, 4)
    .map((g) => g.padStart(4, '0'))
    .join(':');
  return `v6:${v6}`;
}

/** The Durable Object name for a client address: a hash, so no address is stored as a name. */
export function ipLimiterName(ip: string | null): string {
  return b64u(sha256(z('ip-limit'), encoder.encode(ipKey(ip))).slice(0, 16));
}

interface Window {
  start: number;
  count: number;
}

/**
 * Counts creations for one client address in a fixed window. The object is named by a hash of
 * the address and deletes all its data when the window ends.
 */
export class IpLimiter extends DurableObject {
  /** Asks whether one more creation fits; counts it when it does. */
  async take(): Promise<{ ok: boolean; retryAfterMs: number }> {
    const t = now();
    let window = this.ctx.storage.kv.get<Window>('w');
    if (!window || t - window.start >= CREATE_WINDOW || t < window.start) {
      window = { start: t, count: 0 };
      await this.ctx.storage.setAlarm(window.start + CREATE_WINDOW);
    }
    if (window.count >= CREATE_PER_IP_HOUR) {
      return { ok: false, retryAfterMs: Math.max(1, window.start + CREATE_WINDOW - t) };
    }
    window.count += 1;
    this.ctx.storage.kv.put('w', window);
    return { ok: true, retryAfterMs: 0 };
  }

  /** The window is over: forget the address entirely. */
  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
