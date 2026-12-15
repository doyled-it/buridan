import { utf8ToBytes } from '@noble/hashes/utils.js';
import { toB64u } from './bytes';
import { deviceIdOf } from './kdf';
import { encodeDR, originOf, sigCreateInput, sigHttpInput, sigLeaveInput } from './layouts';
import { SYNC_PROTO } from './limits';
import type {
  Clock,
  CreateSpaceRequest,
  DeleteSpaceRequest,
  InviterCall,
  JoinStatus,
  JoinerCall,
  Keys,
  PostConfirmRequest,
  PostJoinRequest,
  PutDecisionRequest,
  PutInviteRequest,
  RelayResult,
  SyncTransport,
  Transport,
} from './ports';
import {
  CONTROL_MAX_RESPONSE_BYTES,
  REQUEST_TIMEOUT_MS,
  RelayTransportError,
  bytesField,
  checkedBase,
  failureOf,
  ownField,
  parseJoinStatus,
  parseJsonObject,
  parseLimits,
  parseTombstone,
  u64Field,
} from './relay-http';
import type { Json, RawResponse, RelayConfig, RelayHttp, Scheduler } from './relay-http';
import { PairingStream } from './relay-pairing';
import type { LinkRegistry } from './relay-link';
import type { OpenSocket } from './relay-socket';
import { createSyncOpen } from './relay-sync';
import type { Tombstone } from './tombstone';

// `Transport` and the HTTP half of `SyncTransport` over an injected `RelayHttp` (app-runtime
// design 6.5, sync protocol 5.2). The path of a call is built once and the body is serialized once;
// the same string and the same bytes are signed and sent. The signing timestamp is the phone's
// clock and nothing the relay says ever moves it.

const ID_LEN = 16;
const NONCE_LEN = 24;
const COUPLE_NONCE_LEN = 32;
const JT_LEN = 32;
const MAC_LEN = 32;
const SIG_LEN = 64;
const DR_LEN = 1265;
/** Name ciphertext bounds the relay accepts (`name_ct`). */
const NAME_CT_MIN = 16;
const NAME_CT_MAX = 256;
const WELCOME_MAX = 6144;

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

const badInput = (): RelayTransportError => new RelayTransportError('bad_input');

/** A caller field of the wrong size is a bug in the caller; nothing is sent. */
function sized(b: Uint8Array, n: number): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== n) throw badInput();
  return b;
}

function between(b: Uint8Array, min: number, max: number): Uint8Array {
  if (!(b instanceof Uint8Array) || b.length < min || b.length > max) throw badInput();
  return b;
}

const ok = (): { ok: true } => ({ ok: true });

export function createRelayTransport(p: {
  config: RelayConfig;
  http: RelayHttp;
  openSocket: OpenSocket;
  keys: Keys;
  clock: Clock;
  scheduler: Scheduler;
}): {
  transport: Transport;
  syncTransport: SyncTransport;
  fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null>;
  /**
   * The app became active: every open socket pings at once, so a socket the OS suspended is found
   * dead within the pong window instead of at the next 25 s tick (design 6.6).
   */
  notifyActive(): void;
} {
  const base = checkedBase(p.config);
  if (base === null) throw new Error('relay_config_invalid');
  const { http, keys, clock } = p;
  const origin = originOf(base.host);
  const wsBase = `${base.scheme === 'https' ? 'wss' : 'ws'}://${base.host}`;
  const links: LinkRegistry = new Set();

  // ---- plumbing ----

  const pathOf = (coupleId: Uint8Array, rest = ''): string =>
    `/v1/spaces/${toB64u(sized(coupleId, ID_LEN))}${rest}`;
  const joinPath = (coupleId: Uint8Array, joinId: Uint8Array, rest = ''): string =>
    pathOf(coupleId, `/joins/${toB64u(sized(joinId, ID_LEN))}${rest}`);
  const jsonBytes = (body: object): Uint8Array => utf8ToBytes(JSON.stringify(body));

  /** One request. Any port failure is a fixed `network` error: the original may name the URL. */
  async function send(r: {
    method: Method;
    path: string;
    headers: Record<string, string>;
    body?: Uint8Array;
  }): Promise<RawResponse> {
    let res: { status: number; body: Uint8Array };
    try {
      res = await http.request({
        method: r.method,
        url: base!.origin + r.path,
        headers: r.headers,
        ...(r.body === undefined ? {} : { body: r.body }),
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxResponseBytes: CONTROL_MAX_RESPONSE_BYTES,
      });
    } catch {
      throw new RelayTransportError('network');
    }
    if (
      typeof res !== 'object' ||
      res === null ||
      !Number.isInteger(res.status) ||
      !(res.body instanceof Uint8Array) ||
      res.body.length > CONTROL_MAX_RESPONSE_BYTES
    ) {
      throw new RelayTransportError('protocol');
    }
    return res;
  }

  /** A 2xx is `{ ok: true, ...parse(body) }` (a call with no `parse` ignores the body); anything else is a refusal or a rejection. */
  function settle<T extends object>(res: RawResponse, parse?: (j: Json) => T): RelayResult<T> {
    if (res.status >= 200 && res.status < 300) {
      if (parse === undefined) return ok() as RelayResult<T>;
      return { ok: true, ...parse(parseJsonObject(res.body)) } as RelayResult<T>;
    }
    return failureOf(res);
  }

  /** A device call: SIG_HTTP over the exact method, path, timestamp and body that are sent. */
  async function signed(method: Method, path: string, body: object): Promise<RawResponse> {
    const bytes = jsonBytes(body);
    const deviceId = deviceIdOf(await keys.signPk());
    const ts = clock.now();
    const sig = await keys.sign(sigHttpInput({ origin, method, path, tsMs: ts, body: bytes }));
    sized(sig, SIG_LEN);
    return send({
      method,
      path,
      headers: {
        authorization: `Buridan device=${toB64u(deviceId)}, ts=${ts.toString()}, sig=${toB64u(sig)}`,
        'content-type': 'application/json',
      },
      body: bytes,
    });
  }

  /** A joiner call: no signature, the join token in the `jt` header. */
  function withToken(
    method: Method,
    path: string,
    jt: Uint8Array,
    body?: object,
  ): Promise<RawResponse> {
    const headers: Record<string, string> = { jt: toB64u(sized(jt, JT_LEN)) };
    if (body === undefined) return send({ method, path, headers });
    headers['content-type'] = 'application/json';
    return send({ method, path, headers, body: jsonBytes(body) });
  }

  // ---- Transport ----

  const transport: Transport = {
    async createSpace(r: CreateSpaceRequest) {
      const dr = encodeDR(r.dr);
      sized(dr, DR_LEN);
      const path = '/v1/spaces';
      const coupleId = sized(r.coupleId, ID_LEN);
      const coupleNonce = sized(r.coupleNonce, COUPLE_NONCE_LEN);
      const ts = clock.now();
      const sig = sized(
        await keys.sign(sigCreateInput({ coupleId, coupleNonce, dr, tsMs: ts, origin })),
        SIG_LEN,
      );
      const res = await send({
        method: 'POST',
        path,
        headers: { 'content-type': 'application/json' },
        body: jsonBytes({
          couple_id: toB64u(coupleId),
          couple_nonce: toB64u(coupleNonce),
          DR: toB64u(dr),
          ts: ts.toString(),
          proto: SYNC_PROTO,
          sig: toB64u(sig),
        }),
      });
      return settle(res, (j) => ({
        unpairedExpiresAtMs: u64Field(j, 'unpaired_expires_at'),
        limits: parseLimits(ownField(j, 'limits')) as Readonly<Record<string, number>>,
      }));
    },

    async putInvite(r: PutInviteRequest) {
      const path = pathOf(r.coupleId, '/invite');
      const res = await signed('PUT', path, {
        verifier: toB64u(sized(r.verifier, MAC_LEN)),
        kind: 1,
        expires_at: r.expiresAtMs.toString(),
      });
      return settle(res);
    },

    async postJoin(r: PostJoinRequest) {
      const path = pathOf(r.coupleId, '/joins');
      const body = {
        jt: toB64u(sized(r.jt, JT_LEN)),
        DR_joiner: toB64u(sized(r.drJoiner, DR_LEN)),
        name_nonce: toB64u(sized(r.nameNonce, NONCE_LEN)),
        name_ct: toB64u(between(r.nameCt, NAME_CT_MIN, NAME_CT_MAX)),
        mac: toB64u(sized(r.mac, MAC_LEN)),
        sig_join: toB64u(sized(r.sigJoin, SIG_LEN)),
      };
      const res = await send({
        method: 'POST',
        path,
        headers: { 'content-type': 'application/json' },
        body: jsonBytes(body),
      });
      return settle(res, (j) => ({ joinId: bytesField(j, 'join_id', ID_LEN) }));
    },

    async getJoin(r: JoinerCall) {
      const res = await withToken('GET', joinPath(r.coupleId, r.joinId), r.jt);
      return settle(res, (j): { join: JoinStatus } => ({ join: parseJoinStatus(j) }));
    },

    async deleteWelcome(r: JoinerCall) {
      const res = await withToken('DELETE', joinPath(r.coupleId, r.joinId, '/welcome'), r.jt);
      return settle(res);
    },

    async putDecision(r: PutDecisionRequest) {
      const path = joinPath(r.coupleId, r.joinId, '/decision');
      const body = r.approve
        ? {
            approve: true,
            welcome: toB64u(between(r.welcome, 1, WELCOME_MAX)),
            welcome_sig: toB64u(sized(r.welcomeSig, SIG_LEN)),
          }
        : { approve: false };
      return settle(await signed('POST', path, body));
    },

    async postConfirm(r: PostConfirmRequest) {
      const res = await withToken('POST', joinPath(r.coupleId, r.joinId, '/confirm'), r.jt, {
        confirm: toB64u(sized(r.confirm, MAC_LEN)),
      });
      return settle(res);
    },

    async finalize(r: InviterCall) {
      return settle(await signed('POST', joinPath(r.coupleId, r.joinId, '/finalize'), {}));
    },

    async abort(r: InviterCall) {
      return settle(await signed('POST', joinPath(r.coupleId, r.joinId, '/abort'), {}));
    },

    async deleteSpace(r: DeleteSpaceRequest) {
      const path = pathOf(r.coupleId);
      const leaveSig = sized(await keys.sign(sigLeaveInput(r.coupleId, r.deletedAtMs)), SIG_LEN);
      const res = await signed('DELETE', path, {
        deleted_at: r.deletedAtMs.toString(),
        leave_sig: toB64u(leaveSig),
      });
      return settle(res);
    },

    messages(coupleId: Uint8Array) {
      const id = sized(coupleId, ID_LEN).slice();
      return new PairingStream({
        openSocket: p.openSocket,
        scheduler: p.scheduler,
        registry: links,
        keys,
        coupleId: id,
        url: `${wsBase}/v1/spaces/${toB64u(id)}/ws`,
        origin,
      });
    },
  };

  // ---- SyncTransport ----

  const syncTransport: SyncTransport = {
    open: createSyncOpen({
      openSocket: p.openSocket,
      scheduler: p.scheduler,
      registry: links,
      wsBase,
      origin,
    }),
  };

  // ---- the tombstone (public: no signature) ----

  async function fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null> {
    const res = await send({ method: 'GET', path: pathOf(coupleId, '/tombstone'), headers: {} });
    if (res.status === 404) return null;
    if (res.status >= 200 && res.status < 300) return parseTombstone(parseJsonObject(res.body));
    if (res.status >= 500) throw new RelayTransportError('server');
    throw new RelayTransportError('protocol');
  }

  function notifyActive(): void {
    for (const link of [...links]) link.pingNow();
  }

  return { transport, syncTransport, fetchTombstone, notifyActive };
}
