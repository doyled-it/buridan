// Push notifications: what the relay sends, how it sends it, and the quiet-range arithmetic.
//
// The relay sends one generic push, "Your move in Buridan", and nothing from the space. Sending
// goes through `PushSender`, so the Space never touches the network itself and tests use a fake.
// The Expo implementation takes its `fetch` as an argument. Neither this file nor the Space logs a
// token, a message or a provider answer.

import { PUSH_TOKEN_MAX } from './limits';

const MINUTE = 60_000;
const DAY = 86_400_000;
const MINUTES_PER_DAY = 1440;

/** The title and text of the one push the relay sends. */
export const PUSH_TITLE = 'Buridan';
export const PUSH_BODY = 'Your move in Buridan';

export const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
export const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

/** The standard Expo push message, with nothing in it that comes from the space. */
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  sound: 'default';
}

/**
 * What the provider says about one message. From `send` it is the immediate answer (an `ok` has
 * the ticket id to read the receipt with later); from `receipts` it is the delivery receipt. An
 * `error` carries the provider's error code, for example `DeviceNotRegistered`.
 */
export type PushReceipt = { status: 'ok'; id: string } | { status: 'error'; error: string };

export interface PushSender {
  /** One answer per message, in order. Rejects when the provider cannot be reached or misanswers. */
  send(messages: PushMessage[]): Promise<PushReceipt[]>;
  /** Receipts for earlier tickets. A ticket the provider has no receipt for yet is absent. */
  receipts(ids: string[]): Promise<Map<string, PushReceipt>>;
}

/** The generic push for one token. */
export function pushMessage(token: string): PushMessage {
  return { to: token, title: PUSH_TITLE, body: PUSH_BODY, sound: 'default' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One ticket or receipt of the provider, reduced to what the relay uses. Throws on a bad shape. */
function readReceipt(value: unknown, id: string | undefined): PushReceipt {
  if (!isRecord(value)) throw new Error('push provider answered with an unexpected shape');
  if (value.status === 'ok') {
    const ticket = id ?? value.id;
    if (typeof ticket !== 'string' || ticket === '') {
      throw new Error('push provider answered with an unexpected shape');
    }
    return { status: 'ok', id: ticket };
  }
  if (value.status === 'error') {
    const code = isRecord(value.details) ? value.details.error : undefined;
    return { status: 'error', error: typeof code === 'string' && code !== '' ? code : 'unknown' };
  }
  throw new Error('push provider answered with an unexpected shape');
}

/**
 * Expo's push service over an injected `fetch`. A message carries only a token and fixed text.
 * Errors name the HTTP status and nothing else: the provider's text can quote a token.
 */
export class ExpoPushSender implements PushSender {
  constructor(private readonly fetchFn: typeof fetch) {}

  private async post(url: string, body: unknown): Promise<unknown> {
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`push provider answered ${response.status}`);
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new Error('push provider answered with an unexpected shape');
    }
    if (!isRecord(json) || !('data' in json)) {
      throw new Error('push provider answered with an unexpected shape');
    }
    return json.data;
  }

  async send(messages: PushMessage[]): Promise<PushReceipt[]> {
    if (messages.length === 0) return [];
    const data = await this.post(EXPO_SEND_URL, messages);
    if (!Array.isArray(data) || data.length !== messages.length) {
      throw new Error('push provider answered with an unexpected shape');
    }
    return data.map((ticket) => readReceipt(ticket, undefined));
  }

  async receipts(ids: string[]): Promise<Map<string, PushReceipt>> {
    const out = new Map<string, PushReceipt>();
    if (ids.length === 0) return out;
    const data = await this.post(EXPO_RECEIPTS_URL, { ids });
    if (!isRecord(data)) throw new Error('push provider answered with an unexpected shape');
    // Only the ids that were asked for are read, so the provider cannot add entries of its own.
    for (const id of ids) {
      if (Object.hasOwn(data, id)) out.set(id, readReceipt(data[id], id));
    }
    return out;
  }
}

let testSender: PushSender | null = null;

/**
 * The seam tests use to replace the provider: pass a fake, or null to go back to Expo. The
 * Worker never calls this.
 */
export function setPushSenderForTest(sender: PushSender | null): void {
  testSender = sender;
}

/** The sender the Space uses: the test fake if one is set, else Expo over the runtime's fetch. */
export function pushSender(): PushSender {
  return testSender ?? new ExpoPushSender((input, init) => fetch(input, init));
}

/** A phone's quiet hours as stored: a range of UTC minutes of the day. */
export interface QuietRange {
  enabled: boolean;
  start: number;
  end: number;
}

/** The body of `PUT .../devices/me/push`, checked. */
export interface PushRegistration {
  platform: 'ios' | 'android';
  token: string;
  quiet: QuietRange;
}

function minuteField(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < MINUTES_PER_DAY
    ? value
    : null;
}

/** The registration in a parsed body, or null for anything malformed. */
export function parseRegistration(body: Record<string, unknown> | null): PushRegistration | null {
  if (!body) return null;
  const { platform, token, quiet } = body;
  if (platform !== 'ios' && platform !== 'android') return null;
  // A token is opaque to the relay. It must be one printable run, short enough to store.
  if (typeof token !== 'string' || token.length === 0 || token.length > PUSH_TOKEN_MAX) return null;
  if (!/^[\x21-\x7e]+$/.test(token)) return null;
  if (!isRecord(quiet) || typeof quiet.enabled !== 'boolean') return null;
  const start = minuteField(quiet.start_utc_min);
  const end = minuteField(quiet.end_utc_min);
  if (start === null || end === null) return null;
  return { platform, token, quiet: { enabled: quiet.enabled, start, end } };
}

/** The UTC minute of the day (0 to 1439) at `t` ms. */
export function minuteOfDay(t: number): number {
  return Math.floor((((t % DAY) + DAY) % DAY) / MINUTE);
}

/**
 * Whether `minute` falls in the range from `start` up to but not including `end`. A range with
 * `start` after `end` wraps past midnight. `start` equal to `end` is an empty range.
 */
export function inQuietRange(minute: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** The next moment after `t` at which the UTC clock reads minute `end`, in ms. */
export function nextRangeEnd(t: number, end: number): number {
  const dayStart = t - (((t % DAY) + DAY) % DAY);
  const at = dayStart + end * MINUTE;
  return at > t ? at : at + DAY;
}
