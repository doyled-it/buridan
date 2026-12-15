import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { fromB64u, toB64u } from '../../src/sync/bytes';
import { deviceIdOf, sha256 } from '../../src/sync/kdf';
import {
  encodeDR,
  makeDeviceRecord,
  originOf,
  sigCreateInput,
  sigHttpInput,
  sigLeaveInput,
} from '../../src/sync/layouts';
import type { RelayErrorCode, Keys, JoinStatus } from '../../src/sync/ports';
import {
  CONTROL_MAX_RESPONSE_BYTES,
  OPS_MAX_RESPONSE_BYTES,
  REQUEST_TIMEOUT_MS,
  RelayTransportError,
  relayConfigFor,
} from '../../src/sync/relay-http';
import type { RelayConfig } from '../../src/sync/relay-http';
import { createRelayTransport } from '../../src/sync/relay-transport';
import type { RelaySocket } from '../../src/sync/relay-socket';
import { FakeClock, FakeKeys } from './fakes';
import { FakeRelayHttp, fail, reply } from './fake-relay-http';
import type { RecordedRequest } from './fake-relay-http';

const fill = (n: number, v: number): Uint8Array => new Uint8Array(n).fill(v);
const HOST = 'relay.example';
const CONFIG: RelayConfig = { baseUrl: `https://${HOST}`, allowInsecure: false };
const SIGN_SEED = fill(32, 7);

const coupleId = fill(16, 0x11);
const joinId = fill(16, 0x22);
const jt = fill(32, 0x33);
const C = toB64u(coupleId);
const J = toB64u(joinId);

let keys: FakeKeys;
let signPk: Uint8Array;
let deviceId: Uint8Array;

beforeAll(async () => {
  keys = new FakeKeys();
  signPk = (await keys.generateDevice({ sign: SIGN_SEED, kem: fill(32, 9) })).signPk;
  deviceId = deviceIdOf(signPk);
});

const NOW = 1_800_000_000_000n;

function rig(config: RelayConfig = CONFIG, k: Keys = keys) {
  const http = new FakeRelayHttp();
  const clock = new FakeClock(NOW);
  const sockets: string[] = [];
  const t = createRelayTransport({
    config,
    http,
    openSocket: (url): RelaySocket => {
      sockets.push(url);
      throw new Error('no sockets in this test');
    },
    keys: k,
    clock,
    scheduler: { after: () => () => undefined },
  });
  return { http, clock, sockets, ...t };
}

const bodyJson = (r: RecordedRequest): Record<string, unknown> =>
  JSON.parse(bytesToUtf8(r.body ?? new Uint8Array(0))) as Record<string, unknown>;

/** Recomputes SIG_HTTP from what was sent and checks the signature byte for byte. */
function expectSignedHttp(r: RecordedRequest, host = HOST): void {
  const m = /^Buridan device=([A-Za-z0-9_-]+), ts=([0-9]+), sig=([A-Za-z0-9_-]+)$/.exec(
    r.headers.authorization ?? '',
  );
  expect(m).not.toBeNull();
  expect(fromB64u(m![1]!)).toEqual(deviceId);
  const ts = BigInt(m![2]!);
  const input = sigHttpInput({
    origin: originOf(host),
    method: r.method,
    path: r.url.slice(r.url.indexOf(host) + host.length),
    tsMs: ts,
    body: r.body ?? new Uint8Array(0),
  });
  const sig = fromB64u(m![3]!);
  expect(sig).toEqual(ed25519.sign(input, SIGN_SEED));
  expect(ed25519.verify(sig, input, signPk, { zip215: false })).toBe(true);
  // nothing touched the body after it was signed
  expect(r.body).toEqual(r.bodySnapshot);
}

const dr = (): ReturnType<typeof makeDeviceRecord> =>
  makeDeviceRecord({ slot: 0, signPk, kemPk: fill(1216, 5) });

describe('relayConfigFor', () => {
  const table = {
    0: 'https://relay.example',
    7: 'http://127.0.0.1:8787',
    9: '',
    4: 'https://dev.example',
  };

  it('returns the https production entry for id 0', () => {
    expect(relayConfigFor(0, table, false)).toEqual({
      baseUrl: 'https://relay.example',
      allowInsecure: false,
    });
  });

  it('returns null for an id that is not in the table', () => {
    expect(relayConfigFor(3, table, true)).toBeNull();
    expect(relayConfigFor(0, {}, false)).toBeNull();
  });

  it('returns null for an empty or undefined production entry', () => {
    expect(relayConfigFor(0, { 0: '' }, false)).toBeNull();
    expect(relayConfigFor(0, { 0: undefined }, true)).toBeNull();
    expect(relayConfigFor(9, table, true)).toBeNull();
  });

  it('refuses a scheme other than https for relay id 0', () => {
    expect(relayConfigFor(0, { 0: 'http://relay.example' }, true)).toBeNull();
    expect(relayConfigFor(0, { 0: 'ws://relay.example' }, true)).toBeNull();
    expect(relayConfigFor(0, { 0: 'ftp://relay.example' }, false)).toBeNull();
  });

  it('serves a development entry only in a development build, and accepts http there', () => {
    expect(relayConfigFor(7, table, false)).toBeNull();
    expect(relayConfigFor(7, table, true)).toEqual({
      baseUrl: 'http://127.0.0.1:8787',
      allowInsecure: true,
    });
    expect(relayConfigFor(4, table, true)?.baseUrl).toBe('https://dev.example');
  });

  it('refuses an entry that is not a bare scheme, host and port', () => {
    for (const bad of [
      'https://relay.example/v1',
      'https://relay.example/?q=1',
      'https://user@relay.example',
      'https://relay.example:0',
      'https://relay.example:99999',
      'https://relay.example:080',
      'relay.example',
      'https://',
      ' https://relay.example',
    ]) {
      expect(relayConfigFor(0, { 0: bad }, true), bad).toBeNull();
    }
  });

  it('lowercases the host and drops a default port, so the signed host is the sent host', () => {
    expect(relayConfigFor(0, { 0: 'https://Relay.Example:443/' }, false)?.baseUrl).toBe(
      'https://relay.example',
    );
    expect(relayConfigFor(7, { 7: 'http://localhost:80' }, true)?.baseUrl).toBe('http://localhost');
  });

  it('refuses an id outside one byte', () => {
    expect(relayConfigFor(256, { 256: 'https://x.example' }, true)).toBeNull();
    expect(relayConfigFor(-1, { [-1]: 'https://x.example' }, true)).toBeNull();
    expect(relayConfigFor(1.5, { 1.5: 'https://x.example' }, true)).toBeNull();
  });
});

describe('createRelayTransport configuration', () => {
  it('refuses http unless the config allows it', () => {
    expect(() => rig({ baseUrl: 'http://127.0.0.1:8787', allowInsecure: false })).toThrow(
      'relay_config_invalid',
    );
    expect(() => rig({ baseUrl: 'http://127.0.0.1:8787', allowInsecure: true })).not.toThrow();
  });

  it('refuses a base that is not scheme, host and port', () => {
    for (const baseUrl of [
      'https://relay.example/v1',
      'wss://relay.example',
      '',
      'relay.example',
    ]) {
      expect(() => rig({ baseUrl, allowInsecure: true }), baseUrl).toThrow('relay_config_invalid');
    }
  });

  it('signs and sends the same host, including a non-default port', async () => {
    const r = rig({ baseUrl: 'http://127.0.0.1:8787', allowInsecure: true });
    r.http.next(reply(200));
    await r.transport.finalize({ coupleId, joinId });
    expect(r.http.last().url).toBe(`http://127.0.0.1:8787/v1/spaces/${C}/joins/${J}/finalize`);
    expectSignedHttp(r.http.last(), '127.0.0.1:8787');
  });
});

describe('createSpace', () => {
  it('posts the 5.2 body and signs SIG_CREATE over the sent fields', async () => {
    const r = rig();
    const coupleNonce = fill(32, 0x44);
    r.http.next(
      reply(201, {
        limits: { env_max: 20480, ops_burst: 30 },
        unpaired_expires_at: '1800000999000',
      }),
    );
    const out = await r.transport.createSpace({ coupleId, coupleNonce, dr: dr() });
    expect(out).toEqual({
      ok: true,
      unpairedExpiresAtMs: 1800000999000n,
      limits: { env_max: 20480, ops_burst: 30 },
    });
    const req = r.http.last();
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`https://${HOST}/v1/spaces`);
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.timeoutMs).toBe(REQUEST_TIMEOUT_MS);
    expect(req.maxResponseBytes).toBe(CONTROL_MAX_RESPONSE_BYTES);
    const body = bodyJson(req);
    expect(Object.keys(body).sort()).toEqual(
      ['DR', 'couple_id', 'couple_nonce', 'proto', 'sig', 'ts'].sort(),
    );
    expect(body.couple_id).toBe(C);
    expect(body.couple_nonce).toBe(toB64u(coupleNonce));
    expect(body.DR).toBe(toB64u(encodeDR(dr())));
    expect(body.ts).toBe(NOW.toString());
    expect(body.proto).toBe(1);
    const input = sigCreateInput({
      coupleId,
      coupleNonce,
      dr: encodeDR(dr()),
      tsMs: BigInt(body.ts as string),
      origin: originOf(HOST),
    });
    expect(fromB64u(body.sig as string)).toEqual(ed25519.sign(input, SIGN_SEED));
  });

  it('ignores unknown fields and never copies a __proto__ key into the result', async () => {
    const r = rig();
    r.http.next(
      reply(
        201,
        '{"__proto__":{"polluted":true},"extra":1,"unpaired_expires_at":"5","limits":{"__proto__":9,"constructor":3,"ok_limit":4,"text":"x","neg":-1}}',
      ),
    );
    const out = await r.transport.createSpace({ coupleId, coupleNonce: fill(32, 1), dr: dr() });
    expect(out).toEqual({ ok: true, unpairedExpiresAtMs: 5n, limits: { ok_limit: 4 } });
    if (!out.ok) throw new Error('unreachable');
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(out.limits, '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(out.limits)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects a success body whose decimal string is malformed or out of range', async () => {
    for (const v of [
      '01',
      '-1',
      '1e3',
      '',
      ' 5',
      '18446744073709551616',
      '123456789012345678901',
    ]) {
      const r = rig();
      r.http.next(reply(201, { limits: {}, unpaired_expires_at: v }));
      await expect(
        r.transport.createSpace({ coupleId, coupleNonce: fill(32, 1), dr: dr() }),
        v,
      ).rejects.toMatchObject({ kind: 'protocol' });
    }
    const r = rig();
    r.http.next(reply(201, { limits: {}, unpaired_expires_at: 12 }));
    await expect(
      r.transport.createSpace({ coupleId, coupleNonce: fill(32, 1), dr: dr() }),
    ).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('accepts the largest u64 and rejects limits that are not an object', async () => {
    const r = rig();
    r.http.next(reply(201, { limits: {}, unpaired_expires_at: '18446744073709551615' }));
    const out = await r.transport.createSpace({ coupleId, coupleNonce: fill(32, 1), dr: dr() });
    expect(out).toMatchObject({ ok: true, unpairedExpiresAtMs: 18446744073709551615n });
    for (const limits of [null, [], 'x', 5]) {
      const q = rig();
      q.http.next(reply(201, { limits, unpaired_expires_at: '1' }));
      await expect(
        q.transport.createSpace({ coupleId, coupleNonce: fill(32, 1), dr: dr() }),
      ).rejects.toMatchObject({ kind: 'protocol' });
    }
  });

  it('refuses a coupleId or nonce of the wrong size before sending', async () => {
    const r = rig();
    await expect(
      r.transport.createSpace({ coupleId: fill(15, 1), coupleNonce: fill(32, 1), dr: dr() }),
    ).rejects.toMatchObject({ kind: 'bad_input' });
    await expect(
      r.transport.createSpace({ coupleId, coupleNonce: fill(31, 1), dr: dr() }),
    ).rejects.toMatchObject({ kind: 'bad_input' });
    expect(r.http.requests).toHaveLength(0);
  });
});

describe('device calls (SIG_HTTP)', () => {
  const verifier = fill(32, 0x55);

  it('putInvite: PUT .../invite with verifier, kind 1 and expires_at', async () => {
    const r = rig();
    r.http.next(reply(200));
    expect(
      await r.transport.putInvite({ coupleId, verifier, expiresAtMs: 1800000120000n }),
    ).toEqual({ ok: true });
    const req = r.http.last();
    expect(req.method).toBe('PUT');
    expect(req.url).toBe(`https://${HOST}/v1/spaces/${C}/invite`);
    expect(bodyJson(req)).toEqual({
      verifier: toB64u(verifier),
      kind: 1,
      expires_at: '1800000120000',
    });
    expect(req.maxResponseBytes).toBe(CONTROL_MAX_RESPONSE_BYTES);
    expectSignedHttp(req);
  });

  it('putDecision: Allow carries welcome and welcome_sig, Deny only approve false', async () => {
    const r = rig();
    const welcome = fill(2500, 0x66);
    const welcomeSig = fill(64, 0x77);
    r.http.next(reply(200), reply(200));
    await r.transport.putDecision({ coupleId, joinId, approve: true, welcome, welcomeSig });
    let req = r.http.requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`https://${HOST}/v1/spaces/${C}/joins/${J}/decision`);
    expect(bodyJson(req)).toEqual({
      approve: true,
      welcome: toB64u(welcome),
      welcome_sig: toB64u(welcomeSig),
    });
    expectSignedHttp(req);
    await r.transport.putDecision({ coupleId, joinId, approve: false });
    req = r.http.requests[1]!;
    expect(bodyJson(req)).toEqual({ approve: false });
    expectSignedHttp(req);
  });

  it('finalize and abort: POST with an empty object body', async () => {
    const r = rig();
    r.http.next(reply(200), reply(200));
    await r.transport.finalize({ coupleId, joinId });
    await r.transport.abort({ coupleId, joinId });
    const [fin, ab] = r.http.requests as [RecordedRequest, RecordedRequest];
    expect(fin.url).toBe(`https://${HOST}/v1/spaces/${C}/joins/${J}/finalize`);
    expect(ab.url).toBe(`https://${HOST}/v1/spaces/${C}/joins/${J}/abort`);
    for (const q of [fin, ab]) {
      expect(q.method).toBe('POST');
      expect(bytesToUtf8(q.body!)).toBe('{}');
      expectSignedHttp(q);
    }
  });

  it('deleteSpace: DELETE with deleted_at and a SIG_LEAVE leave_sig, itself signed per SIG_HTTP', async () => {
    const r = rig();
    r.http.next(reply(200));
    const deletedAtMs = 1799999999000n;
    await r.transport.deleteSpace({ coupleId, deletedAtMs });
    const req = r.http.last();
    expect(req.method).toBe('DELETE');
    expect(req.url).toBe(`https://${HOST}/v1/spaces/${C}`);
    const body = bodyJson(req);
    expect(body.deleted_at).toBe('1799999999000');
    expect(fromB64u(body.leave_sig as string)).toEqual(
      ed25519.sign(sigLeaveInput(coupleId, deletedAtMs), SIGN_SEED),
    );
    expectSignedHttp(req);
  });

  it('signs the exact path, body and timestamp that are sent (the signing input is recorded)', async () => {
    const seen: Uint8Array[] = [];
    const spy: Keys = {
      generateDevice: (s) => keys.generateDevice(s),
      signPk: () => keys.signPk(),
      sign: (m) => {
        seen.push(m.slice());
        return keys.sign(m);
      },
      kemSecret: () => keys.kemSecret(),
      discard: () => keys.discard(),
    };
    const r = rig(CONFIG, spy);
    r.http.next(reply(200));
    await r.transport.putInvite({ coupleId, verifier: fill(32, 1), expiresAtMs: 5n });
    const req = r.http.last();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(
      sigHttpInput({
        origin: originOf(HOST),
        method: 'PUT',
        path: `/v1/spaces/${C}/invite`,
        tsMs: NOW,
        body: req.body!,
      }),
    );
    expect(req.headers.authorization).toContain(`ts=${NOW}`);
    expect(sha256(req.body!)).toEqual(sha256(req.bodySnapshot!));
  });

  it('a bad signature length from Keys is refused and nothing is sent', async () => {
    const bad: Keys = {
      generateDevice: (s) => keys.generateDevice(s),
      signPk: () => keys.signPk(),
      sign: () => Promise.resolve(fill(63, 1)),
      kemSecret: () => keys.kemSecret(),
      discard: () => keys.discard(),
    };
    const r = rig(CONFIG, bad);
    await expect(r.transport.finalize({ coupleId, joinId })).rejects.toMatchObject({
      kind: 'bad_input',
    });
    expect(r.http.requests).toHaveLength(0);
  });

  it('a failure of Keys rejects the call and nothing is sent', async () => {
    const r = rig(CONFIG, new FakeKeys());
    await expect(r.transport.finalize({ coupleId, joinId })).rejects.toThrow();
    expect(r.http.requests).toHaveLength(0);
  });
});

describe('join token calls (no device signature)', () => {
  it('postJoin: the token rides in the body, nothing is signed', async () => {
    const r = rig();
    const body = {
      coupleId,
      jt,
      drJoiner: fill(1265, 1),
      nameNonce: fill(24, 2),
      nameCt: fill(40, 3),
      mac: fill(32, 4),
      sigJoin: fill(64, 5),
    };
    r.http.next(reply(202, { join_id: J }));
    const out = await r.transport.postJoin(body);
    expect(out).toEqual({ ok: true, joinId });
    const req = r.http.last();
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`https://${HOST}/v1/spaces/${C}/joins`);
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers.jt).toBeUndefined();
    expect(bodyJson(req)).toEqual({
      jt: toB64u(jt),
      DR_joiner: toB64u(body.drJoiner),
      name_nonce: toB64u(body.nameNonce),
      name_ct: toB64u(body.nameCt),
      mac: toB64u(body.mac),
      sig_join: toB64u(body.sigJoin),
    });
  });

  it('getJoin and deleteWelcome: the token rides in the jt header, no body', async () => {
    const r = rig();
    r.http.next(reply(200, { status: 'pending' }), reply(200));
    await r.transport.getJoin({ coupleId, joinId, jt });
    await r.transport.deleteWelcome({ coupleId, joinId, jt });
    const [get, del] = r.http.requests as [RecordedRequest, RecordedRequest];
    expect(get.method).toBe('GET');
    expect(get.url).toBe(`https://${HOST}/v1/spaces/${C}/joins/${J}`);
    expect(del.method).toBe('DELETE');
    expect(del.url).toBe(`https://${HOST}/v1/spaces/${C}/joins/${J}/welcome`);
    for (const q of [get, del]) {
      expect(q.headers.jt).toBe(toB64u(jt));
      expect(q.headers.authorization).toBeUndefined();
      expect(q.body).toBeUndefined();
      expect(q.maxResponseBytes).toBe(CONTROL_MAX_RESPONSE_BYTES);
    }
  });

  it('postConfirm: jt header and a {confirm} body', async () => {
    const r = rig();
    const confirm = fill(32, 9);
    r.http.next(reply(200));
    await r.transport.postConfirm({ coupleId, joinId, jt, confirm });
    const req = r.http.last();
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`https://${HOST}/v1/spaces/${C}/joins/${J}/confirm`);
    expect(req.headers.jt).toBe(toB64u(jt));
    expect(req.headers.authorization).toBeUndefined();
    expect(bodyJson(req)).toEqual({ confirm: toB64u(confirm) });
  });

  it('rejects a join_id of the wrong length', async () => {
    for (const bad of [toB64u(fill(15, 1)), toB64u(fill(17, 1)), 5, null, '', 'AAAA===']) {
      const r = rig();
      r.http.next(reply(202, { join_id: bad }));
      await expect(
        r.transport.postJoin({
          coupleId,
          jt,
          drJoiner: fill(1265, 1),
          nameNonce: fill(24, 2),
          nameCt: fill(40, 3),
          mac: fill(32, 4),
          sigJoin: fill(64, 5),
        }),
      ).rejects.toMatchObject({ kind: 'protocol' });
    }
  });

  it('refuses a token or join field of the wrong size before sending', async () => {
    const r = rig();
    await expect(r.transport.getJoin({ coupleId, joinId, jt: fill(31, 1) })).rejects.toMatchObject({
      kind: 'bad_input',
    });
    await expect(r.transport.getJoin({ coupleId, joinId: fill(15, 1), jt })).rejects.toMatchObject({
      kind: 'bad_input',
    });
    await expect(
      r.transport.postJoin({
        coupleId,
        jt,
        drJoiner: fill(1264, 1),
        nameNonce: fill(24, 2),
        nameCt: fill(40, 3),
        mac: fill(32, 4),
        sigJoin: fill(64, 5),
      }),
    ).rejects.toMatchObject({ kind: 'bad_input' });
    expect(r.http.requests).toHaveLength(0);
  });
});

describe('getJoin statuses', () => {
  const welcome = fill(2000, 8);
  const welcomeSig = fill(64, 9);
  const inviterId = fill(16, 0xaa);

  async function status(body: object | string): Promise<unknown> {
    const r = rig();
    r.http.next(reply(200, body));
    return r.transport.getJoin({ coupleId, joinId, jt });
  }

  it.each(['pending', 'final', 'aborted', 'expired'] as const)('maps %s', async (s) => {
    expect(await status({ status: s })).toEqual({ ok: true, join: { status: s } });
  });

  it('approved carries the inviter id and welcome', async () => {
    const out = (await status({
      status: 'approved',
      inviter_id: toB64u(inviterId),
      welcome: toB64u(welcome),
      welcome_sig: toB64u(welcomeSig),
    })) as { join: JoinStatus };
    expect(out).toEqual({
      ok: true,
      join: { status: 'approved', inviterId, welcome, welcomeSig },
    });
  });

  it('an approved status with no welcome fields is approved_gone', async () => {
    expect(await status({ status: 'approved' })).toEqual({
      ok: true,
      join: { status: 'approved_gone' },
    });
  });

  it('rejects a partial approved, a wrong length and an unknown status', async () => {
    const full = {
      status: 'approved',
      inviter_id: toB64u(inviterId),
      welcome: toB64u(welcome),
      welcome_sig: toB64u(welcomeSig),
    };
    const noSig: Record<string, unknown> = { ...full };
    delete noSig.welcome_sig;
    const noInviter: Record<string, unknown> = { ...full };
    delete noInviter.inviter_id;
    for (const body of [
      noSig,
      noInviter,
      { ...full, inviter_id: toB64u(fill(15, 1)) },
      { ...full, welcome_sig: toB64u(fill(63, 1)) },
      { ...full, welcome: toB64u(fill(6145, 1)) },
      { ...full, welcome: '' },
      { status: 'done' },
      { status: 5 },
      {},
    ]) {
      await expect(status(body)).rejects.toMatchObject({ kind: 'protocol' });
    }
  });
});

describe('relay refusals', () => {
  const CODES: RelayErrorCode[] = [
    'bad_request',
    'unauthenticated',
    'forbidden',
    'not_found',
    'exists',
    'gone',
    'expired',
    'used',
    'rate_limited',
    'quota_full',
    'too_large',
    'counter_gap',
    'unsupported_version',
    'clock_skew',
    'pair_aborted',
    'stale_epoch',
    'future_epoch',
    'epoch_conflict',
    'final_counter_stale',
    'frozen',
    'personal_full',
    'revoked',
    'not_confirmed',
  ];

  it.each(CODES)('maps %s', async (code) => {
    const r = rig();
    const status = code === 'quota_full' ? 507 : 400;
    r.http.next(reply(status, { error: code }));
    expect(await r.transport.finalize({ coupleId, joinId })).toEqual({ ok: false, error: code });
  });

  it('carries retryAfterMs on rate_limited', async () => {
    const r = rig();
    r.http.next(reply(429, { error: 'rate_limited', retry_after_ms: 4200 }));
    expect(
      await r.transport.putInvite({ coupleId, verifier: fill(32, 1), expiresAtMs: 1n }),
    ).toEqual({
      ok: false,
      error: 'rate_limited',
      retryAfterMs: 4200,
    });
  });

  it('carries serverTimeMs on clock_skew, and never moves the next signing timestamp', async () => {
    const r = rig();
    r.http.next(reply(401, { error: 'clock_skew', server_time: '1800000999999' }), reply(200));
    const out = await r.transport.finalize({ coupleId, joinId });
    expect(out).toEqual({ ok: false, error: 'clock_skew', serverTimeMs: 1800000999999n });
    const first = /ts=([0-9]+)/.exec(r.http.requests[0]!.headers.authorization!)![1];
    expect(first).toBe(NOW.toString());
    await r.transport.finalize({ coupleId, joinId });
    const second = /ts=([0-9]+)/.exec(r.http.requests[1]!.headers.authorization!)![1];
    expect(second).toBe(NOW.toString());
    expectSignedHttp(r.http.requests[1]!);
  });

  it('a clock_skew without server_time still maps, a malformed one rejects', async () => {
    const r = rig();
    r.http.next(reply(401, { error: 'clock_skew' }));
    expect(await r.transport.finalize({ coupleId, joinId })).toEqual({
      ok: false,
      error: 'clock_skew',
    });
    const q = rig();
    q.http.next(reply(401, { error: 'clock_skew', server_time: '12.5' }));
    await expect(q.transport.finalize({ coupleId, joinId })).rejects.toMatchObject({
      kind: 'protocol',
    });
  });

  it('rejects a retry_after_ms that is not a sane number', async () => {
    for (const v of [-1, 1.5, '5', 1e12, null]) {
      const r = rig();
      r.http.next(reply(429, { error: 'rate_limited', retry_after_ms: v }));
      await expect(r.transport.finalize({ coupleId, joinId }), String(v)).rejects.toMatchObject({
        kind: 'protocol',
      });
    }
  });

  it('ignores extra fields of a refusal', async () => {
    const r = rig();
    r.http.next(reply(409, { error: 'exists', min: 1, max: 2, expected: '3', junk: [] }));
    expect(await r.transport.finalize({ coupleId, joinId })).toEqual({
      ok: false,
      error: 'exists',
    });
  });
});

describe('rejections', () => {
  const call = (r: ReturnType<typeof rig>) => r.transport.finalize({ coupleId, joinId });

  it('an unknown error code rejects', async () => {
    for (const error of ['teapot', '', 'Bad_Request', 7, null, '__proto__']) {
      const r = rig();
      r.http.next(reply(400, { error }));
      await expect(call(r), String(error)).rejects.toMatchObject({ kind: 'protocol' });
    }
  });

  it('a non-JSON body, an array and a body without error reject', async () => {
    for (const body of ['<html>nope</html>', '', '[]', '"x"', 'null', '{}', '{"error":']) {
      const r = rig();
      r.http.next(reply(400, body));
      await expect(call(r), body).rejects.toMatchObject({ kind: 'protocol' });
    }
  });

  it('a 5xx is a rejection, even with a known error code', async () => {
    for (const status of [500, 502, 503, 504]) {
      const r = rig();
      r.http.next(reply(status, { error: 'bad_request' }));
      await expect(call(r), String(status)).rejects.toMatchObject({ kind: 'server' });
    }
    const r = rig();
    r.http.next(reply(502, '<html>bad gateway</html>'));
    await expect(call(r)).rejects.toMatchObject({ kind: 'server' });
  });

  it('507 is a refusal only for quota_full', async () => {
    const r = rig();
    r.http.next(reply(507, { error: 'bad_request' }));
    await expect(call(r)).rejects.toMatchObject({ kind: 'server' });
  });

  it('a status outside 2xx, 4xx and 5xx rejects', async () => {
    for (const status of [100, 301, 302, 304, 0, 999, 200.5]) {
      const r = rig();
      r.http.next(reply(status, { error: 'forbidden' }));
      await expect(call(r), String(status)).rejects.toThrow();
    }
  });

  it('a timeout, a redirect, an oversized body and a network fault reject with a fixed error', async () => {
    for (const message of [
      'timeout',
      'redirect to https://evil.example/',
      'too big',
      'ECONNRESET',
    ]) {
      const r = rig();
      r.http.next(fail(message));
      const e = await call(r).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(RelayTransportError);
      expect((e as RelayTransportError).kind).toBe('network');
      expect((e as Error).message).toBe('relay_network');
    }
  });

  it('a response over the cap that the port let through still rejects', async () => {
    const r = rig();
    r.http.next({ status: 200, body: new Uint8Array(CONTROL_MAX_RESPONSE_BYTES + 1) });
    await expect(call(r)).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('error messages never carry a body, key or signature', async () => {
    const secret = 'TOPSECRETBODY';
    const r = rig();
    r.http.next(reply(400, { error: secret }));
    const e = (await call(r).catch((x: unknown) => x)) as Error;
    expect(e.message).not.toContain(secret);
    expect(JSON.stringify(e)).not.toContain(secret);
    expect(e.message).toBe('relay_protocol');
    const q = rig();
    q.http.next(fail(`GET https://${HOST}/v1/spaces/${C} failed`));
    const e2 = (await call(q).catch((x: unknown) => x)) as Error;
    expect(e2.message).not.toContain(C);
  });

  it('a success body with a wrong shape is never partly used', async () => {
    const r = rig();
    r.http.next(reply(201, { limits: { a: 1 }, unpaired_expires_at: 'x' }));
    await expect(
      r.transport.createSpace({ coupleId, coupleNonce: fill(32, 1), dr: dr() }),
    ).rejects.toThrow();
  });
});

describe('caps and timeouts', () => {
  it('every call passes the 15 s timeout and the 64 KiB control cap', async () => {
    const r = rig();
    r.http.next(...Array.from({ length: 6 }, () => reply(200, { status: 'pending' })), reply(404));
    await r.transport.getJoin({ coupleId, joinId, jt });
    await r.transport.deleteWelcome({ coupleId, joinId, jt });
    await r.transport.postConfirm({ coupleId, joinId, jt, confirm: fill(32, 1) });
    await r.transport.finalize({ coupleId, joinId });
    await r.transport.abort({ coupleId, joinId });
    await r.transport.deleteSpace({ coupleId, deletedAtMs: 1n });
    await r.fetchTombstone(coupleId);
    expect(r.http.requests).toHaveLength(7);
    for (const q of r.http.requests) {
      expect(q.timeoutMs).toBe(15000);
      expect(q.maxResponseBytes).toBe(65536);
    }
  });

  it('exports the 2 MiB cap for the ops-bearing calls of the socket half', () => {
    expect(CONTROL_MAX_RESPONSE_BYTES).toBe(64 * 1024);
    expect(OPS_MAX_RESPONSE_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('fetchTombstone', () => {
  const leaveSig = fill(64, 0x5a);
  const wire = (over: Record<string, unknown> = {}) => ({
    couple_id: C,
    deleted_at: '1799999999000',
    device_id: toB64u(deviceId),
    leave_sig: toB64u(leaveSig),
    ...over,
  });

  it('GETs the tombstone without a signature and parses a 200', async () => {
    const r = rig();
    r.http.next(reply(200, wire()));
    const t = await r.fetchTombstone(coupleId);
    expect(t).toEqual({ coupleId, deletedAtMs: 1799999999000n, deviceId, leaveSig });
    const req = r.http.last();
    expect(req.method).toBe('GET');
    expect(req.url).toBe(`https://${HOST}/v1/spaces/${C}/tombstone`);
    expect(req.headers).toEqual({});
    expect(req.body).toBeUndefined();
  });

  it('is null on 404, whatever the body', async () => {
    const r = rig();
    r.http.next(reply(404, { error: 'not_found' }), reply(404, '<html>'), reply(404));
    expect(await r.fetchTombstone(coupleId)).toBeNull();
    expect(await r.fetchTombstone(coupleId)).toBeNull();
    expect(await r.fetchTombstone(coupleId)).toBeNull();
  });

  it('rejects a malformed tombstone', async () => {
    const bad: Array<Record<string, unknown> | string> = [
      wire({ couple_id: toB64u(fill(15, 1)) }),
      wire({ device_id: toB64u(fill(17, 1)) }),
      wire({ leave_sig: toB64u(fill(63, 1)) }),
      wire({ deleted_at: '007' }),
      wire({ deleted_at: '18446744073709551616' }),
      wire({ deleted_at: 5 }),
      wire({ leave_sig: undefined }),
      '<html>',
      '[]',
    ];
    for (const body of bad) {
      const r = rig();
      r.http.next(reply(200, body));
      await expect(r.fetchTombstone(coupleId), JSON.stringify(body)).rejects.toMatchObject({
        kind: 'protocol',
      });
    }
  });

  it('rejects a 5xx, a refusal other than 404 and a network fault', async () => {
    const r = rig();
    r.http.next(reply(503), reply(410, { error: 'gone' }), reply(302), fail());
    await expect(r.fetchTombstone(coupleId)).rejects.toMatchObject({ kind: 'server' });
    await expect(r.fetchTombstone(coupleId)).rejects.toMatchObject({ kind: 'protocol' });
    await expect(r.fetchTombstone(coupleId)).rejects.toMatchObject({ kind: 'protocol' });
    await expect(r.fetchTombstone(coupleId)).rejects.toMatchObject({ kind: 'network' });
  });

  it('ignores unknown fields and a __proto__ key', async () => {
    const r = rig();
    r.http.next(
      reply(
        200,
        `{"__proto__":{"x":1},"extra":true,"couple_id":"${C}","deleted_at":"9","device_id":"${toB64u(deviceId)}","leave_sig":"${toB64u(leaveSig)}"}`,
      ),
    );
    const t = await r.fetchTombstone(coupleId);
    expect(t?.deletedAtMs).toBe(9n);
    expect(Object.prototype.hasOwnProperty.call(t, '__proto__')).toBe(false);
  });

  it('refuses a coupleId of the wrong size before sending', async () => {
    const r = rig();
    await expect(r.fetchTombstone(fill(8, 1))).rejects.toMatchObject({ kind: 'bad_input' });
    expect(r.http.requests).toHaveLength(0);
  });
});

describe('the socket half is not built yet', () => {
  it('open rejects and messages throws not_implemented, and no socket is opened', async () => {
    const r = rig();
    await expect(r.syncTransport.open({ coupleId, deviceId, since: 0n })).rejects.toThrow(
      'not_implemented',
    );
    expect(() => r.transport.messages(coupleId)).toThrow('not_implemented');
    expect(r.sockets).toHaveLength(0);
  });
});
