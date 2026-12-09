// A reusable test client: signs requests (SIG_CREATE, SIG_HTTP, SIG_WS) and speaks the sync
// WebSocket protocol. Layouts are built from the spec text through fixtures.ts, not from
// relay/src/wire.ts, so a drift in the relay's own encoder shows up as a failing test.
// qr-pairing's two-phone simulation reuses this file.
import { ed25519 } from '@noble/curves/ed25519.js';
import { runInDurableObject } from 'cloudflare:test';
import type { Space } from '../src/space';
import {
  HOST,
  NOW,
  type TestDevice,
  authHeader,
  b64u,
  cat,
  coupleIdFor,
  createBody,
  makeDevice,
  nonceOf,
  origin,
  postCreate,
  sha,
  u32,
  u64,
  u8,
  zs,
} from './fixtures';

export { HOST, NOW, makeDevice, nonceOf };
export type { TestDevice };

export interface Fetcher {
  fetch: (r: Request) => Promise<Response>;
}

/** One couple as a test sees it: ids, the creator, and helpers bound to a host. */
export interface TestCouple {
  nonce: Uint8Array;
  coupleId: Uint8Array;
  /** The couple_id as it appears in paths. */
  c: string;
  host: string;
}

/**
 * Create a space through the router with `device` as slot 0, and return its handle. Each seed
 * posts from its own client IP so the per-IP creation limit never trips across tests.
 */
export async function createCouple(
  fetcher: Fetcher,
  device: TestDevice,
  nonceSeed: number,
  host = HOST,
): Promise<TestCouple> {
  const nonce = nonceOf(nonceSeed);
  const coupleId = await coupleIdFor(nonce);
  const res = await postCreate(
    fetcher,
    await createBody({ device, nonce, host }),
    `10.${(nonceSeed >> 8) & 255}.${nonceSeed & 255}.1`,
    host,
  );
  if (res.status !== 201) throw new Error(`create failed: ${res.status} ${await res.text()}`);
  return { nonce, coupleId, c: b64u(coupleId), host };
}

/** A signed HTTP call, per SIG_HTTP. `path` excludes the query. */
export async function signedFetch(
  fetcher: Fetcher,
  couple: TestCouple,
  device: TestDevice,
  method: string,
  path: string,
  body: Uint8Array = new Uint8Array(),
  ts: bigint = BigInt(NOW),
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: await authHeader(device, method, path, body, ts, couple.host),
  };
  const init: RequestInit = { method, headers };
  if (body.length > 0) init.body = body.slice().buffer as ArrayBuffer;
  return fetcher.fetch(new Request(`https://${couple.host}${path}`, init));
}

/** SIG_WS = Z("sig/ws") || couple_id || origin || nonce || device_id || proto u8 || epoch u32 || since u64 */
export function signWs(
  device: TestDevice,
  couple: Pick<TestCouple, 'coupleId' | 'host'>,
  nonce: Uint8Array,
  fields: { proto?: number; epoch?: number; since?: bigint } = {},
): Uint8Array {
  const input = cat(
    zs('sig/ws'),
    couple.coupleId,
    origin(couple.host),
    nonce,
    device.deviceId,
    u8(fields.proto ?? 1),
    u32(fields.epoch ?? 1),
    u64(fields.since ?? 0n),
  );
  return ed25519.sign(input, device.seed);
}

export interface OpOptions {
  counter: bigint;
  /** The key that signs the op (default: the author). */
  signer?: TestDevice;
  /** The couple_id written in the header (default: the couple's own). */
  coupleId?: Uint8Array;
  v?: number;
  kind?: number;
  keyClass?: number;
  epoch?: number;
  /** Length of the ciphertext bytes (default 256). Ignored when `total` is given. */
  ctLen?: number;
  /** Total envelope length wanted, in bytes. */
  total?: number;
  /** Filler byte of the ciphertext: two ops with the same counter differ when this differs. */
  fill?: number;
}

/** Bytes of an envelope that are not ciphertext: HDR 47 + nonce 24 + LEN32 4 + sig 64. */
export const ENVELOPE_FIXED = 47 + 24 + 4 + 64;

/**
 * A signed operation envelope built from the spec layout: HDR || nonce b24 || LEN32(ct) || sig,
 * the signature over SIG_OP = Z("sig/op") || HDR || nonce || LEN32(ct) || ct. The ciphertext is
 * filler, because the relay never opens it.
 */
export function makeOp(
  author: TestDevice,
  couple: Pick<TestCouple, 'coupleId'>,
  o: OpOptions,
): Uint8Array {
  const ctLen = o.total !== undefined ? o.total - ENVELOPE_FIXED : (o.ctLen ?? 256);
  const hdr = cat(
    u8(o.v ?? 1),
    u8(o.kind ?? 1),
    o.coupleId ?? couple.coupleId,
    u8(o.keyClass ?? 0),
    u32(o.epoch ?? 1),
    author.deviceId,
    u64(o.counter),
  );
  const nonce = new Uint8Array(24).map((_, i) => (Number(o.counter & 0xffn) + i) & 0xff);
  const ct = new Uint8Array(ctLen).fill(o.fill ?? 0xa5);
  const signed = cat(zs('sig/op'), hdr, nonce, u32(ctLen), ct);
  const sig = ed25519.sign(signed, (o.signer ?? author).seed);
  return cat(hdr, nonce, u32(ctLen), ct, sig);
}

export type Frame = Record<string, unknown> & { t?: string; error?: string };

export interface CloseInfo {
  code: number;
  reason: string;
}

/** The phone's side of one WebSocket. Frames queue up; `next` waits for the following one. */
export class TestSocket {
  readonly frames: Frame[] = [];
  /** Every raw text frame received, in order (the pong of a ping shows up here). */
  readonly raw: string[] = [];
  closed: CloseInfo | null = null;
  /** The first frame of a session, once read. */
  challenge: Frame | null = null;
  private waiters: Array<() => void> = [];

  constructor(readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener('message', (event) => {
      const data = event.data;
      if (typeof data !== 'string') return;
      this.raw.push(data);
      try {
        this.frames.push(JSON.parse(data) as Frame);
      } catch {
        // not JSON (the pong): kept in raw only
      }
      this.wake();
    });
    ws.addEventListener('close', (event) => {
      this.closed = { code: event.code, reason: event.reason };
      this.wake();
    });
  }

  private wake(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const w of waiting) w();
  }

  private async waitFor(predicate: () => boolean, what: string, ms = 2000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${what}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(left, 25));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** The next JSON frame not yet consumed. */
  async next(ms = 2000): Promise<Frame> {
    await this.waitFor(() => this.frames.length > 0, 'a frame', ms);
    return this.frames.shift()!;
  }

  /** Waits for the close event and returns it. */
  async waitClosed(ms = 2000): Promise<CloseInfo> {
    await this.waitFor(() => this.closed !== null, 'close', ms);
    return this.closed!;
  }

  /** Waits for a raw frame that is exactly `text` (for the pong). */
  async waitRaw(text: string, ms = 2000): Promise<void> {
    await this.waitFor(() => this.raw.includes(text), `raw frame ${text}`, ms);
  }

  /** Lets queued frames arrive; used to assert that nothing was sent. */
  async settle(ms = 100): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  send(frame: Frame | string): void {
    this.ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }

  close(): void {
    this.ws.close(1000, 'done');
  }

  /** Send a `put` frame for an envelope. */
  put(id: string | number, env: Uint8Array): void {
    this.send({ t: 'put', id, env: b64u(env) });
  }

  /** Read `ops` frames up to and including `caught_up`. */
  async readCatchUp(): Promise<{ ops: Frame[]; caughtUp: Frame }> {
    const ops: Frame[] = [];
    for (;;) {
      const frame = await this.next();
      if (frame.t === 'ops') ops.push(frame);
      else if (frame.t === 'caught_up') return { ops, caughtUp: frame };
      else throw new Error(`unexpected frame during catch-up: ${JSON.stringify(frame)}`);
    }
  }

  /** Read the relay's challenge. */
  async readChallenge(): Promise<Frame> {
    this.challenge = await this.next();
    return this.challenge;
  }

  /**
   * Answer the challenge with a hello for `device`. Overrides let a test lie about any field;
   * `sig` defaults to a correct SIG_WS over the fields actually sent.
   */
  async hello(
    device: TestDevice,
    couple: Pick<TestCouple, 'coupleId' | 'host'>,
    o: {
      proto?: number;
      epoch?: number;
      since?: bigint;
      sig?: Uint8Array;
      deviceId?: Uint8Array;
      nonce?: Uint8Array;
    } = {},
  ): Promise<void> {
    const challenge = this.challenge ?? (await this.readChallenge());
    const nonceBytes = o.nonce ?? decodeB64u(String(challenge.nonce));
    const fields = { proto: o.proto ?? 1, epoch: o.epoch ?? 1, since: o.since ?? 0n };
    const sig = o.sig ?? signWs(device, couple, nonceBytes, fields);
    this.send({
      t: 'hello',
      device_id: b64u(o.deviceId ?? device.deviceId),
      proto: fields.proto,
      epoch: fields.epoch,
      since: fields.since.toString(),
      sig: b64u(sig),
    });
  }
}

export function decodeB64u(s: string): Uint8Array {
  const std = s.replaceAll('-', '+').replaceAll('_', '/');
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

/** Open the WebSocket of a couple. Throws if the relay answers the upgrade with a plain response. */
export async function openSocket(
  fetcher: Fetcher,
  couple: Pick<TestCouple, 'c' | 'host'>,
): Promise<TestSocket> {
  const res = await fetcher.fetch(
    new Request(`https://${couple.host}/v1/spaces/${couple.c}/ws`, {
      headers: { Upgrade: 'websocket' },
    }),
  );
  if (res.status !== 101 || !res.webSocket) {
    throw new Error(`upgrade refused: ${res.status} ${await res.text()}`);
  }
  return new TestSocket(res.webSocket);
}

/**
 * Open, read the challenge, say hello as `device` (with `since`), read `ready` and the catch-up
 * that follows it, and return the socket with what arrived.
 */
export async function connect(
  fetcher: Fetcher,
  couple: TestCouple,
  device: TestDevice,
  since = 0n,
): Promise<{ socket: TestSocket; ready: Frame; ops: Frame[]; caughtUp: Frame }> {
  const socket = await openSocket(fetcher, couple);
  await socket.readChallenge();
  await socket.hello(device, couple, { since });
  const ready = await socket.next();
  const { ops, caughtUp } = await socket.readCatchUp();
  return { socket, ready, ops, caughtUp };
}

/**
 * Register a second device in slot 1 by writing the row directly in the Space object, and mark the
 * space paired, as `finalize` does. Tests that need two phones without going through pairing seed
 * it. (A space that stays unpaired ends after UNPAIRED_TTL; a paired one after a year idle.)
 */
export async function seedDevice(
  stub: DurableObjectStub<Space>,
  device: TestDevice,
): Promise<void> {
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec(
      `INSERT INTO devices (slot, device_id, sign_pk, dr, last_counter, registered_at)
       VALUES (?, ?, ?, ?, 0, ?)`,
      device.slot,
      device.deviceId,
      device.signPk,
      device.dr,
      NOW,
    );
    state.storage.sql.exec('UPDATE space SET paired_at = ? WHERE id = 1', NOW);
  });
}

// ---------------------------------------------------------------------------------------------
// Pairing helpers (spec 5.2 and 6.2). The phones derive `jt` from the QR secret; the relay only
// ever sees `jt` and checks it against VERIFIER = SHA-256(Z("pair-verifier") || jt).
// ---------------------------------------------------------------------------------------------

/** A fixed 32-byte join token, different for each `n`. */
export function jtOf(n: number): Uint8Array {
  return new Uint8Array(32).map((_, i) => (n * 13 + i * 3 + 1) & 0xff);
}

/** VERIFIER, built from the spec text. */
export async function verifierOfJt(jt: Uint8Array): Promise<Uint8Array> {
  return sha(zs('pair-verifier'), jt);
}

/** The join fields a joiner sends. The relay never opens or checks the name, mac or sig_join. */
export interface JoinFields {
  DR_joiner: Uint8Array;
  name_nonce: Uint8Array;
  name_ct: Uint8Array;
  mac: Uint8Array;
  sig_join: Uint8Array;
}

/** Valid-looking join fields for `joiner` (slot 1). `fill` makes two joins differ. */
export function joinFieldsFor(joiner: TestDevice, fill = 0x11): JoinFields {
  return {
    DR_joiner: joiner.dr,
    name_nonce: new Uint8Array(24).fill(fill),
    name_ct: new Uint8Array(100).fill(fill + 1),
    mac: new Uint8Array(32).fill(fill + 2),
    sig_join: new Uint8Array(64).fill(fill + 3),
  };
}

/** The JSON of `POST joins`. `over` replaces or (with undefined) removes a field. */
export function joinJson(
  jt: Uint8Array,
  fields: JoinFields,
  over: Record<string, unknown> = {},
): string {
  const body: Record<string, unknown> = {
    jt: b64u(jt),
    DR_joiner: b64u(fields.DR_joiner),
    name_nonce: b64u(fields.name_nonce),
    name_ct: b64u(fields.name_ct),
    mac: b64u(fields.mac),
    sig_join: b64u(fields.sig_join),
    ...over,
  };
  return JSON.stringify(body);
}

export function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
}

/** An unauthenticated call that carries the join token in the `jt` header, as the joiner does. */
export function jtFetch(
  fetcher: Fetcher,
  couple: Pick<TestCouple, 'host'>,
  method: string,
  path: string,
  jt: Uint8Array | null,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (jt) headers.jt = b64u(jt);
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return fetcher.fetch(new Request(`https://${couple.host}${path}`, init));
}
