import { ed25519 } from '@noble/curves/ed25519.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { toB64u } from '../../src/sync/bytes';
import { deviceIdOf } from '../../src/sync/kdf';
import { originOf, sigWsInput } from '../../src/sync/layouts';
import type { Keys, RelayMessage, SyncCloseReason, SyncFrame } from '../../src/sync/ports';
import { OPS_MAX_RESPONSE_BYTES, RelayTransportError } from '../../src/sync/relay-http';
import type { RelayConfig } from '../../src/sync/relay-http';
import { createRelayTransport } from '../../src/sync/relay-transport';
import { FakeClock, FakeKeys } from './fakes';
import { FakeNet, FakeScheduler, flush } from './fake-socket';
import type { FakeSocket } from './fake-socket';
import { FakeRelayHttp } from './fake-relay-http';

const fill = (n: number, v: number): Uint8Array => new Uint8Array(n).fill(v);
const HOST = 'relay.example';
const CONFIG: RelayConfig = { baseUrl: `https://${HOST}`, allowInsecure: false };
const SIGN_SEED = fill(32, 7);

const coupleId = fill(16, 0x11);
const C = toB64u(coupleId);
const WS_URL = `wss://${HOST}/v1/spaces/${C}/ws`;

let keys: FakeKeys;
let signPk: Uint8Array;
let deviceId: Uint8Array;

beforeAll(async () => {
  keys = new FakeKeys();
  signPk = (await keys.generateDevice({ sign: SIGN_SEED, kem: fill(32, 9) })).signPk;
  deviceId = deviceIdOf(signPk);
});

function rig(config: RelayConfig = CONFIG, k: Keys = keys) {
  const net = new FakeNet();
  const sched = new FakeScheduler();
  const t = createRelayTransport({
    config,
    http: new FakeRelayHttp(),
    openSocket: net.open,
    keys: k,
    clock: new FakeClock(1_800_000_000_000n),
    scheduler: sched,
  });
  return { net, sched, ...t };
}
type Rig = ReturnType<typeof rig>;

/** Pulls the next value, or reports that nothing arrived after the queued work ran. */
async function pull<T>(it: AsyncIterator<T>): Promise<IteratorResult<T> | 'pending'> {
  return Promise.race([it.next(), flush(30).then(() => 'pending' as const)]);
}

async function pullValue<T>(it: AsyncIterator<T>): Promise<T> {
  const r = await pull(it);
  if (r === 'pending' || r.done === true) throw new Error('expected a value');
  return r.value;
}

/** Opens a sync connection: the challenge arrives and `open` resolves. */
async function openConn(r: Rig, since = 0n) {
  const p = r.syncTransport.open({ coupleId, deviceId, since });
  const sock = r.net.last;
  sock.challenge();
  const res = await p;
  if (!res.ok) throw new Error(`open failed: ${res.reason.kind}`);
  const it = res.connection.frames[Symbol.asyncIterator]();
  return { conn: res.connection, sock, it };
}

/** An opened connection that said hello and got `ready`. */
async function helloed(r: Rig, since = 0n) {
  const o = await openConn(r, since);
  o.conn.hello({ proto: 1, epoch: 1, sig: fill(64, 9) });
  o.sock.frame(READY);
  return o;
}

const READY = {
  t: 'ready',
  head_seq: '7',
  your_last_counter: '3',
  epoch: 1,
  expires_at: '1900000000000',
  partner_online: true,
};

describe('SyncTransport.open', () => {
  it('connects to the wss URL of the couple and sends nothing before hello', async () => {
    const r = rig();
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    expect(r.net.urls).toEqual([WS_URL]);
    r.net.last.challenge();
    await p;
    expect(r.net.last.sent).toEqual([]);
  });

  it('uses ws for a development entry over http', async () => {
    const r = rig({ baseUrl: 'http://127.0.0.1:8787', allowInsecure: true });
    void r.syncTransport.open({ coupleId, deviceId, since: 0n });
    expect(r.net.urls).toEqual([`ws://127.0.0.1:8787/v1/spaces/${C}/ws`]);
  });

  it('resolves after a valid challenge, with the nonce, the framed origin and the time', async () => {
    const r = rig();
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    r.net.last.challenge(fill(32, 0xab), '1800000000123');
    const res = await p;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.connection.challenge).toEqual({
      nonce: fill(32, 0xab),
      origin: originOf(HOST),
      timeMs: 1_800_000_000_123n,
      protoMin: 1,
      protoMax: 1,
    });
  });

  it('frames the origin from the configured host and port, not from anything the relay sends', async () => {
    const r = rig({ baseUrl: 'http://127.0.0.1:8787', allowInsecure: true });
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    r.net.last.frame({
      t: 'challenge',
      nonce: toB64u(fill(32, 1)),
      time: '5',
      proto_min: 1,
      proto_max: 1,
      origin: 'evil.example',
      host: 'evil.example',
    });
    const res = await p;
    if (!res.ok) throw new Error('open failed');
    expect(res.connection.challenge.origin).toEqual(originOf('127.0.0.1:8787'));
  });

  it('hello sends exactly the coupleId, deviceId and since given to open', async () => {
    const r = rig();
    const { conn, sock } = await openConn(r, 42n);
    const sig = fill(64, 9);
    conn.hello({ proto: 1, epoch: 1, sig });
    expect(sock.sent).toHaveLength(1);
    expect(sock.sentJson(0)).toEqual({
      t: 'hello',
      device_id: toB64u(deviceId),
      proto: 1,
      epoch: 1,
      since: '42',
      sig: toB64u(sig),
    });
  });

  it('answers hello only once', async () => {
    const r = rig();
    const { conn, sock } = await openConn(r);
    conn.hello({ proto: 1, epoch: 1, sig: fill(64, 9) });
    conn.hello({ proto: 1, epoch: 1, sig: fill(64, 8) });
    expect(sock.sent).toHaveLength(1);
  });

  it('copies the ids it was given, so a caller that reuses its buffers changes nothing', async () => {
    const r = rig();
    const dev = deviceId.slice();
    const p = r.syncTransport.open({ coupleId, deviceId: dev, since: 3n });
    r.net.last.challenge();
    const res = await p;
    if (!res.ok) throw new Error('open failed');
    dev.fill(0);
    res.connection.hello({ proto: 1, epoch: 1, sig: fill(64, 9) });
    expect(r.net.last.sentJson(0).device_id).toBe(toB64u(deviceId));
  });

  describe('a challenge that does not check out is bad_request and the socket is closed', () => {
    const good = {
      t: 'challenge',
      nonce: toB64u(fill(32, 5)),
      time: '1800000000000',
      proto_min: 1,
      proto_max: 1,
    };
    const cases: Array<[string, unknown]> = [
      ['a 31 byte nonce', { ...good, nonce: toB64u(fill(31, 5)) }],
      ['a 33 byte nonce', { ...good, nonce: toB64u(fill(33, 5)) }],
      ['a nonce that is not base64url', { ...good, nonce: `${'!'.repeat(43)}` }],
      ['a numeric nonce', { ...good, nonce: 5 }],
      ['a missing nonce', { t: 'challenge', time: '1', proto_min: 1, proto_max: 1 }],
      ['a time that is not decimal', { ...good, time: '12ab' }],
      ['a time with a leading zero', { ...good, time: '012' }],
      ['a time over u64', { ...good, time: '18446744073709551616' }],
      ['a numeric time', { ...good, time: 1800000000000 }],
      ['a negative time', { ...good, time: '-1' }],
      ['a proto_min that is not a number', { ...good, proto_min: '1' }],
      ['a fractional proto_max', { ...good, proto_max: 1.5 }],
      ['min above max', { ...good, proto_min: 3, proto_max: 2 }],
      ['a proto beyond a byte', { ...good, proto_max: 256 }],
      ['a negative proto', { ...good, proto_min: -1 }],
      ['a first frame that is not a challenge', { t: 'ready' }],
    ];
    it.each(cases)('%s', async (_name, frame) => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.net.last.frame(frame);
      await expect(p).resolves.toEqual({ ok: false, reason: { kind: 'bad_request' } });
      expect(r.net.last.closeCalls).toBeGreaterThan(0);
      expect(r.sched.pending).toBe(0);
    });
  });

  it('drops a first frame that is not an object, and three of them close as bad_request', async () => {
    const r = rig();
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    r.net.last.fire('[]');
    r.net.last.fire('nonsense');
    expect(r.net.last.closeCalls).toBe(0);
    r.net.last.fire('"x"');
    await expect(p).resolves.toEqual({ ok: false, reason: { kind: 'bad_request' } });
    expect(r.net.last.closeCalls).toBeGreaterThan(0);
  });

  it('a frame over the size cap before the challenge is bad_request', async () => {
    const r = rig();
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    r.net.last.fire('x'.repeat(OPS_MAX_RESPONSE_BYTES + 1));
    await expect(p).resolves.toEqual({ ok: false, reason: { kind: 'bad_request' } });
  });

  it('ignores unknown challenge fields and a __proto__ key', async () => {
    const r = rig();
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    r.net.last.fire(
      `{"t":"challenge","nonce":"${toB64u(fill(32, 5))}","time":"9","proto_min":1,"proto_max":1,"__proto__":{"nonce":"x"},"extra":[1]}`,
    );
    const res = await p;
    expect(res.ok).toBe(true);
    expect(({} as Record<string, unknown>).nonce).toBeUndefined();
  });

  describe('a refusal before the challenge maps to its SyncCloseReason', () => {
    const table: Array<[string, SyncCloseReason]> = [
      ['not_found', { kind: 'not_found' }],
      ['gone', { kind: 'gone' }],
      ['unauthenticated', { kind: 'unauthenticated' }],
      ['unsupported_version', { kind: 'unsupported_version' }],
      ['bad_request', { kind: 'bad_request' }],
    ];
    it.each(table)('a close with reason %s', async (reason, expected) => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.net.last.serverClose(1008, reason);
      await expect(p).resolves.toEqual({ ok: false, reason: expected });
    });

    it.each(table)('an error frame %s', async (code, expected) => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.net.last.frame({ error: code });
      await expect(p).resolves.toEqual({ ok: false, reason: expected });
      expect(r.net.last.closeCalls).toBeGreaterThan(0);
    });

    it('a close for the relay ending the space is ended', async () => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.net.last.serverClose(1000, 'space ended');
      await expect(p).resolves.toEqual({ ok: false, reason: { kind: 'ended' } });
    });

    it('an error frame for rate_limited carries the wait', async () => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.net.last.frame({ error: 'rate_limited', retry_after_ms: 45000 });
      await expect(p).resolves.toEqual({
        ok: false,
        reason: { kind: 'rate_limited', retryAfterMs: 45000 },
      });
    });

    it('an error frame for clock_skew carries the relay time', async () => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.net.last.frame({ error: 'clock_skew', server_time: '1800000999999' });
      await expect(p).resolves.toEqual({
        ok: false,
        reason: { kind: 'clock_skew', serverTimeMs: 1_800_000_999_999n },
      });
    });

    it('a socket error, an unknown close reason and a plain drop are network', async () => {
      for (const act of [
        (s: FakeSocket) => s.serverError(),
        (s: FakeSocket) => s.serverClose(1006, ''),
        (s: FakeSocket) => s.serverClose(1011, 'something else'),
        (s: FakeSocket) => s.serverClose(1008, 'forbidden'),
      ]) {
        const r = rig();
        const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
        act(r.net.last);
        await expect(p).resolves.toEqual({ ok: false, reason: { kind: 'network' } });
      }
    });

    it('a silent relay times out as network and the socket is closed', async () => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      r.sched.advance(14_999);
      expect(r.net.last.closeCalls).toBe(0);
      r.sched.advance(1);
      await expect(p).resolves.toEqual({ ok: false, reason: { kind: 'network' } });
      expect(r.net.last.closeCalls).toBeGreaterThan(0);
    });

    it('a late challenge after a refusal does nothing', async () => {
      const r = rig();
      const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
      const s = r.net.last;
      s.serverClose(1006);
      await p;
      s.challenge();
      expect(s.sent).toEqual([]);
    });
  });

  it('refuses a coupleId, deviceId or since that is the wrong size before opening any socket', async () => {
    const r = rig();
    const bad = [
      { coupleId: fill(8, 1), deviceId, since: 0n },
      { coupleId, deviceId: fill(15, 1), since: 0n },
      { coupleId, deviceId, since: -1n },
      { coupleId, deviceId, since: 1n << 64n },
    ];
    for (const p of bad) {
      await expect(r.syncTransport.open(p)).resolves.toEqual({
        ok: false,
        reason: { kind: 'bad_request' },
      });
    }
    expect(r.net.sockets).toHaveLength(0);
  });
});

describe('SyncConnection.frames', () => {
  it('a relay close after the hello ends the stream with closed exactly as the port says', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    expect(await pullValue(it)).toMatchObject({ t: 'ready' });
    sock.serverClose(1000, 'space ended');
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'ended' } });
    expect(await pull(it)).toEqual({ done: true, value: undefined });
  });

  it('a drop is closed network, a refused hello is its reason, and nothing follows closed', async () => {
    const r = rig();
    const a = await helloed(r);
    await pullValue(a.it);
    a.sock.serverClose(1006);
    expect(await pullValue(a.it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
    a.sock.frame({ t: 'hint', ts: '5' });
    expect(await pull(a.it)).toEqual({ done: true, value: undefined });

    const b = await openConn(r);
    b.conn.hello({ proto: 1, epoch: 1, sig: fill(64, 9) });
    b.sock.frame({ error: 'unauthenticated' });
    b.sock.serverClose(1008, 'unauthenticated');
    expect(await pullValue(b.it)).toEqual({ t: 'closed', reason: { kind: 'unauthenticated' } });
    expect(await pull(b.it)).toEqual({ done: true, value: undefined });
    expect(b.sock.closeCalls).toBeGreaterThan(0);
  });

  it('a socket error is closed network', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    sock.serverError();
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
  });

  it('close() ends the stream with no closed frame and closes the socket', async () => {
    const r = rig();
    const { conn, sock, it } = await helloed(r);
    conn.close();
    expect(sock.closeCalls).toBe(1);
    expect(await pull(it)).toEqual({ done: true, value: undefined });
    // nothing more is delivered, whatever the socket does
    sock.serverClose(1006);
    sock.frame({ t: 'hint', ts: '5' });
    expect(await pull(it)).toEqual({ done: true, value: undefined });
  });

  it('close() wakes a consumer that is waiting, and drops frames not yet read', async () => {
    const r = rig();
    const { conn, sock, it } = await helloed(r);
    sock.frame({ t: 'caught_up', head_seq: '7' });
    conn.close();
    expect(await pull(it)).toEqual({ done: true, value: undefined });

    const r2 = rig();
    const o = await openConn(r2);
    const waiting = o.it.next();
    o.conn.close();
    await expect(waiting).resolves.toEqual({ done: true, value: undefined });
  });

  it('returning from the iterator closes the socket', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await it.return?.();
    expect(sock.closeCalls).toBe(1);
  });

  it('queues frames that arrive before the consumer reads, in order, closed last', async () => {
    const r = rig();
    const { conn, sock } = await openConn(r);
    conn.hello({ proto: 1, epoch: 1, sig: fill(64, 9) });
    sock.frame(READY);
    sock.frame({ t: 'caught_up', head_seq: '7' });
    sock.serverClose(1006);
    const it = conn.frames[Symbol.asyncIterator]();
    expect((await pullValue(it)).t).toBe('ready');
    expect((await pullValue(it)).t).toBe('caught_up');
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
    expect(await pull(it)).toEqual({ done: true, value: undefined });
  });

  it('keeps frames that arrive right after the challenge, before open resolves for the caller', async () => {
    const r = rig();
    const p = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    const sock = r.net.last;
    sock.challenge();
    sock.frame({ t: 'hint', ts: '1' });
    const res = await p;
    if (!res.ok) throw new Error('open failed');
    const it = res.connection.frames[Symbol.asyncIterator]();
    expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 1n });
  });

  it('hands out the one iterator again to a second caller', async () => {
    const r = rig();
    const { conn, sock } = await openConn(r);
    const a = conn.frames[Symbol.asyncIterator]();
    const b = conn.frames[Symbol.asyncIterator]();
    sock.frame({ t: 'hint', ts: '1' });
    sock.frame({ t: 'hint', ts: '2' });
    expect(await pullValue(a)).toEqual({ t: 'hint', tsMs: 1n });
    expect(await pullValue(b)).toEqual({ t: 'hint', tsMs: 2n });
  });

  describe('decoding', () => {
    const cases: Array<[string, unknown, SyncFrame]> = [
      [
        'ready',
        READY,
        {
          t: 'ready',
          headSeq: 7n,
          yourLastCounter: 3n,
          expiresAtMs: 1_900_000_000_000n,
          partnerOnline: true,
        },
      ],
      [
        'ops',
        {
          t: 'ops',
          items: [
            { seq: '8', env: toB64u(fill(40, 1)) },
            { seq: '9', env: toB64u(fill(41, 2)) },
          ],
        },
        {
          t: 'ops',
          items: [
            { seq: 8n, env: fill(40, 1) },
            { seq: 9n, env: fill(41, 2) },
          ],
        },
      ],
      ['an empty ops', { t: 'ops', items: [] }, { t: 'ops', items: [] }],
      ['caught_up', { t: 'caught_up', head_seq: '9' }, { t: 'caught_up', headSeq: 9n }],
      ['ack', { t: 'ack', id: 'op-1', seq: '10' }, { t: 'ack', id: 'op-1', seq: 10n }],
      [
        'nack',
        { t: 'nack', id: 'op-1', code: 'too_large' },
        { t: 'nack', id: 'op-1', code: 'too_large' },
      ],
      ['a nack with no id', { t: 'nack', code: 'bad_request' }, { t: 'nack', code: 'bad_request' }],
      [
        'a rate_limited nack',
        { t: 'nack', id: 'a', code: 'rate_limited', retry_after_ms: 1500 },
        { t: 'nack', id: 'a', code: 'rate_limited', retryAfterMs: 1500 },
      ],
      [
        'a counter_gap nack',
        { t: 'nack', id: 'a', code: 'counter_gap', expected: '12' },
        { t: 'nack', id: 'a', code: 'counter_gap', expected: 12n },
      ],
      ['hint', { t: 'hint', ts: '1800000000000' }, { t: 'hint', tsMs: 1_800_000_000_000n }],
      [
        'space_deleted',
        { t: 'space_deleted', deleted_at: '1800000000001' },
        { t: 'space_deleted', deletedAtMs: 1_800_000_000_001n },
      ],
    ];
    it.each(cases)('%s', async (_name, wire, expected) => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it); // ready
      sock.frame(wire);
      expect(await pullValue(it)).toEqual(expected);
    });

    it('ignores unknown fields and unknown frame types without counting them as bad', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      for (let i = 0; i < 5; i++) sock.frame({ t: 'epoch', n: 2 });
      sock.frame({ t: 'ack', id: 'a', seq: '1', future: { x: 1 } });
      expect(await pullValue(it)).toEqual({ t: 'ack', id: 'a', seq: 1n });
      expect(sock.closeCalls).toBe(0);
    });

    it('never copies a __proto__ key into a frame', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.fire('{"t":"ack","id":"a","seq":"1","__proto__":{"polluted":true}}');
      sock.fire('{"t":"nack","id":"a","code":"bad_request","__proto__":{"polluted":true}}');
      const ack = await pullValue(it);
      const nack = await pullValue(it);
      for (const f of [ack, nack]) {
        expect(Object.keys(f)).not.toContain('__proto__');
        expect((f as Record<string, unknown>).polluted).toBeUndefined();
      }
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('does not read inherited or __proto__ fields as frame fields', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      // `seq` only exists on the prototype: the frame is malformed and dropped
      sock.fire('{"t":"ack","id":"a","__proto__":{"seq":"1"}}');
      sock.frame({ t: 'hint', ts: '3' });
      expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 3n });
    });

    it('passes pairing frames over: they belong to Transport.messages', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.frame({ t: 'join_confirm', join_id: toB64u(fill(16, 1)), confirm: toB64u(fill(32, 2)) });
      sock.frame({ t: 'hint', ts: '3' });
      expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 3n });
    });

    const ENV = toB64u(fill(40, 1));
    const malformed: Array<[string, unknown]> = [
      ['a head_seq with a leading zero', { ...READY, head_seq: '07' }],
      ['a head_seq over u64', { ...READY, head_seq: '18446744073709551616' }],
      ['a numeric head_seq', { ...READY, head_seq: 7 }],
      ['a missing your_last_counter', { ...READY, your_last_counter: undefined }],
      ['a partner_online that is not a boolean', { ...READY, partner_online: 'yes' }],
      ['an ops frame with no items', { t: 'ops' }],
      ['an ops frame whose items is not an array', { t: 'ops', items: 'x' }],
      ['an op with a bad seq', { t: 'ops', items: [{ seq: '-1', env: ENV }] }],
      ['an op with a non-base64url env', { t: 'ops', items: [{ seq: '1', env: '!!!!' }] }],
      ['an op with a numeric env', { t: 'ops', items: [{ seq: '1', env: 5 }] }],
      ['an op with an empty env', { t: 'ops', items: [{ seq: '1', env: '' }] }],
      [
        'an op with an env over the limit',
        { t: 'ops', items: [{ seq: '1', env: toB64u(fill(20481, 1)) }] },
      ],
      ['an ops item that is null', { t: 'ops', items: [null] }],
      ['an ack with no id', { t: 'ack', seq: '1' }],
      ['an ack with a numeric id', { t: 'ack', id: 5, seq: '1' }],
      ['an ack with an id over 64 characters', { t: 'ack', id: 'x'.repeat(65), seq: '1' }],
      ['an ack with a bad seq', { t: 'ack', id: 'a', seq: 'one' }],
      ['a nack with an unknown code', { t: 'nack', id: 'a', code: 'whatever' }],
      ['a nack with no code', { t: 'nack', id: 'a' }],
      ['a nack with a non-string id', { t: 'nack', id: 5, code: 'bad_request' }],
      [
        'a rate_limited nack with a negative wait',
        { t: 'nack', id: 'a', code: 'rate_limited', retry_after_ms: -1 },
      ],
      [
        'a rate_limited nack with a wait over a day',
        { t: 'nack', id: 'a', code: 'rate_limited', retry_after_ms: 86_400_001 },
      ],
      [
        'a counter_gap nack with a bad expected',
        { t: 'nack', id: 'a', code: 'counter_gap', expected: '01' },
      ],
      ['a hint with a bad ts', { t: 'hint', ts: 'now' }],
      ['a space_deleted with no deleted_at', { t: 'space_deleted' }],
      ['a caught_up with a bad head_seq', { t: 'caught_up', head_seq: '1.5' }],
    ];
    it.each(malformed)('drops %s and keeps the connection', async (_name, wire) => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.frame(wire);
      sock.frame({ t: 'hint', ts: '3' });
      expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 3n });
      expect(sock.closeCalls).toBe(0);
    });

    it('accepts an env at exactly the limit', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.frame({ t: 'ops', items: [{ seq: '1', env: toB64u(fill(20480, 1)) }] });
      const f = await pullValue(it);
      expect(f.t).toBe('ops');
    });
  });

  describe('unparsable frames', () => {
    it('three in a row close as bad_request, and the socket is closed', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.fire('not json');
      sock.fire('[1,2]');
      expect(sock.closeCalls).toBe(0);
      sock.fire('"a string"');
      expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'bad_request' } });
      expect(sock.closeCalls).toBeGreaterThan(0);
      expect(await pull(it)).toEqual({ done: true, value: undefined });
    });

    it('one is dropped and the stream goes on', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.fire('{{{');
      sock.frame({ t: 'hint', ts: '3' });
      expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 3n });
      expect(sock.closeCalls).toBe(0);
    });

    it('a good frame between them resets the count', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      for (let i = 0; i < 4; i++) {
        sock.fire('junk');
        sock.fire('junk');
        sock.frame({ t: 'hint', ts: String(i) });
        expect((await pullValue(it)).t).toBe('hint');
      }
      expect(sock.closeCalls).toBe(0);
    });

    it('malformed fields count like unparsable text', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.frame({ t: 'ack', id: 'a', seq: 'x' });
      sock.frame({ t: 'ack', id: 'a', seq: 'y' });
      sock.frame({ t: 'ack', id: 'a', seq: 'z' });
      expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'bad_request' } });
    });

    it('an unknown frame type or a pong is a good frame and resets the count', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.fire('junk');
      sock.fire('junk');
      sock.frame({ t: 'unheard_of' });
      sock.fire('junk');
      sock.fire('junk');
      sock.fire('pong');
      sock.fire('junk');
      expect(sock.closeCalls).toBe(0);
    });

    it('a frame over the size cap closes the socket as bad_request', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      sock.fire(`{"t":"hint","pad":"${'a'.repeat(OPS_MAX_RESPONSE_BYTES)}"}`);
      expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'bad_request' } });
      expect(sock.closeCalls).toBeGreaterThan(0);
    });

    it('a frame at the size cap is read', async () => {
      const r = rig();
      const { sock, it } = await helloed(r);
      await pullValue(it);
      const head = '{"t":"hint","ts":"1","pad":"';
      const tail = '"}';
      sock.fire(head + 'a'.repeat(OPS_MAX_RESPONSE_BYTES - head.length - tail.length) + tail);
      expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 1n });
    });
  });

  describe('put and hint', () => {
    it('put sends one text frame with the id and the base64url wire', async () => {
      const r = rig();
      const { conn, sock } = await helloed(r);
      conn.put('op-1', fill(50, 0xcd));
      expect(sock.sent).toHaveLength(2);
      expect(sock.sentJson(1)).toEqual({ t: 'put', id: 'op-1', env: toB64u(fill(50, 0xcd)) });
    });

    it('put serializes before it returns: changing the buffer afterwards changes nothing', async () => {
      const r = rig();
      const { conn, sock } = await helloed(r);
      const wire = fill(50, 0xcd);
      conn.put('op-1', wire);
      wire.fill(0);
      expect(sock.sentJson(1).env).toBe(toB64u(fill(50, 0xcd)));
    });

    it('put never throws: not for a socket that throws, not for bad arguments', async () => {
      const r = rig();
      const { conn, sock } = await helloed(r);
      sock.sendThrows = true;
      expect(() => conn.put('op-1', fill(10, 1))).not.toThrow();
      sock.sendThrows = false;
      expect(() => conn.put('x'.repeat(65), fill(10, 1))).not.toThrow();
      expect(() => conn.put('a', null as unknown as Uint8Array)).not.toThrow();
      expect(() => conn.put(5 as unknown as string, fill(10, 1))).not.toThrow();
      expect(() => conn.hint()).not.toThrow();
      expect(sock.sent).toHaveLength(2); // the hello, and the hint
      expect(sock.sentJson(1)).toEqual({ t: 'hint' });
    });

    it('a closed socket drops the put and the hint', async () => {
      const r = rig();
      const a = await helloed(r);
      a.sock.serverClose(1006);
      a.conn.put('op-1', fill(10, 1));
      a.conn.hint();
      expect(a.sock.sent).toHaveLength(1);

      const b = await helloed(r);
      b.conn.close();
      b.conn.put('op-1', fill(10, 1));
      b.conn.hint();
      expect(b.sock.sent).toHaveLength(1);
    });

    it('a put before the hello is dropped', async () => {
      const r = rig();
      const { conn, sock } = await openConn(r);
      conn.put('op-1', fill(10, 1));
      conn.hint();
      expect(sock.sent).toEqual([]);
    });

    it('hint sends the bare hint frame', async () => {
      const r = rig();
      const { conn, sock } = await helloed(r);
      conn.hint();
      expect(sock.sentJson(1)).toEqual({ t: 'hint' });
    });
  });

  it('a hello with a signature of the wrong size ends the connection as bad_request, sending nothing', async () => {
    const r = rig();
    const { conn, sock, it } = await openConn(r);
    expect(() => conn.hello({ proto: 1, epoch: 1, sig: fill(63, 1) })).not.toThrow();
    expect(sock.sent).toEqual([]);
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'bad_request' } });
  });
});

describe('liveness', () => {
  it('sends the text ping every 25 s, and not before', async () => {
    const r = rig();
    const { sock } = await helloed(r);
    r.sched.advance(24_999);
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(0);
    r.sched.advance(1);
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
    sock.fire('pong');
    r.sched.advance(25_000);
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(2);
    sock.fire('pong');
    r.sched.advance(25_000);
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(3);
  });

  it('no pong within 10 s closes as network and closes the socket', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    r.sched.advance(25_000);
    r.sched.advance(9_999);
    expect(sock.closeCalls).toBe(0);
    r.sched.advance(1);
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
    expect(sock.closeCalls).toBeGreaterThan(0);
    expect(r.sched.pending).toBe(0);
  });

  it('a pong inside the window keeps the connection and cancels the deadline', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    r.sched.advance(25_000);
    r.sched.advance(5_000);
    sock.fire('pong');
    r.sched.advance(15_000);
    expect(sock.closeCalls).toBe(0);
    // only the next ping is left, the deadline is gone
    expect(r.sched.pending).toBe(1);
  });

  it('other frames do not answer a ping', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    r.sched.advance(25_000);
    r.sched.advance(5_000);
    sock.frame({ t: 'hint', ts: '1' });
    r.sched.advance(5_000);
    expect(await pullValue(it)).toEqual({ t: 'hint', tsMs: 1n });
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
  });

  it('a ping that cannot be sent still ends in the deadline, and never throws', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    sock.sendThrows = true;
    expect(() => r.sched.advance(25_000)).not.toThrow();
    r.sched.advance(10_000);
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
  });

  it('notifyActive pings at once, on every live socket, and restarts the 25 s cycle', async () => {
    const r = rig();
    const a = await helloed(r);
    const b = await helloed(r);
    r.sched.advance(20_000);
    r.notifyActive();
    expect(a.sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
    expect(b.sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
    a.sock.fire('pong');
    b.sock.fire('pong');
    r.sched.advance(24_999);
    expect(a.sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
    r.sched.advance(1);
    expect(a.sock.sent.filter((s) => s === 'ping')).toHaveLength(2);
  });

  it('notifyActive closes a socket that stays silent for 10 s', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    r.notifyActive();
    r.sched.advance(10_000);
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
    expect(sock.closeCalls).toBeGreaterThan(0);
  });

  it('notifyActive while a ping is outstanding does not send a second one or extend the deadline', async () => {
    const r = rig();
    const { sock, it } = await helloed(r);
    await pullValue(it);
    r.sched.advance(25_000);
    r.sched.advance(6_000);
    r.notifyActive();
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
    r.sched.advance(4_000);
    expect(await pullValue(it)).toEqual({ t: 'closed', reason: { kind: 'network' } });
  });

  it('does nothing for a socket that has closed, a closed connection, or before the challenge', async () => {
    const r = rig();
    const pending = r.syncTransport.open({ coupleId, deviceId, since: 0n });
    const early = r.net.last;
    r.notifyActive();
    r.sched.advance(30_000);
    expect(early.sent).toEqual([]);
    early.challenge();
    await pending;

    const closed = await helloed(r);
    closed.conn.close();
    const dropped = await helloed(r);
    dropped.sock.serverClose(1006);
    r.notifyActive();
    r.sched.advance(60_000);
    expect(closed.sock.sent.filter((s) => s === 'ping')).toHaveLength(0);
    expect(dropped.sock.sent.filter((s) => s === 'ping')).toHaveLength(0);
  });

  it('leaves no timer behind once every connection has ended', async () => {
    const r = rig();
    const a = await helloed(r);
    const b = await helloed(r);
    a.conn.close();
    b.sock.serverClose(1006);
    expect(r.sched.pending).toBe(0);
  });
});

// ---- Transport.messages ----

const joinWire = (id = 1) => ({
  join_id: toB64u(fill(16, id)),
  DR_joiner: toB64u(fill(1265, 2)),
  name_nonce: toB64u(fill(24, 3)),
  name_ct: toB64u(fill(48, 4)),
  mac: toB64u(fill(32, 5)),
  sig_join: toB64u(fill(64, 6)),
});
const joinMsg = (t: 'join_request' | 'join_extra', id = 1): RelayMessage => ({
  t,
  joinId: fill(16, id),
  drJoiner: fill(1265, 2),
  nameNonce: fill(24, 3),
  nameCt: fill(48, 4),
  mac: fill(32, 5),
  sigJoin: fill(64, 6),
});

/** Starts a pairing stream and answers its challenge, hello and ready. */
async function startStream(r: Rig, nonceByte = 5) {
  const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
  const first = stream.next();
  await handshake(r, nonceByte);
  return { stream, first, sock: r.net.last };
}

async function handshake(r: Rig, nonceByte: number): Promise<void> {
  const sock = r.net.last;
  sock.challenge(fill(32, nonceByte));
  await flush();
  sock.frame({ ...READY, head_seq: '0' });
}

function expectHelloVerifies(sock: FakeSocket, nonceByte: number): void {
  const hello = sock.sentJson(0);
  expect(hello).toMatchObject({
    t: 'hello',
    device_id: toB64u(deviceId),
    proto: 1,
    epoch: 1,
    since: '0',
  });
  const input = sigWsInput({
    coupleId,
    origin: originOf(HOST),
    nonce: fill(32, nonceByte),
    deviceId,
    proto: 1,
    epoch: 1,
    since: 0n,
  });
  const sig = Uint8Array.from(Buffer.from(String(hello.sig), 'base64url'));
  expect(ed25519.verify(sig, input, signPk, { zip215: false })).toBe(true);
}

describe('Transport.messages', () => {
  it('opens its own socket and signs the hello over this socket challenge', async () => {
    const r = rig();
    const { sock } = await startStream(r, 5);
    expect(r.net.urls).toEqual([WS_URL]);
    expectHelloVerifies(sock, 5);
  });

  it('is its own socket, separate from a sync connection of the same couple', async () => {
    const r = rig();
    const conn = await helloed(r);
    const { sock } = await startStream(r, 6);
    expect(r.net.sockets).toHaveLength(2);
    expect(sock).not.toBe(conn.sock);
    expect(conn.sock.sent).toHaveLength(1);
  });

  it('opens no socket until the first read', async () => {
    const r = rig();
    const iterable = r.transport.messages(coupleId);
    expect(r.net.sockets).toHaveLength(0);
    void iterable[Symbol.asyncIterator]().next();
    expect(r.net.sockets).toHaveLength(1);
  });

  it('refuses a coupleId of the wrong size', () => {
    const r = rig();
    expect(() => r.transport.messages(fill(8, 1))).toThrow(RelayTransportError);
    expect(r.net.sockets).toHaveLength(0);
  });

  it('yields join_request, join_confirm and join_extra, decoded, and skips sync frames', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r);
    sock.frame({ t: 'ops', items: [] });
    sock.frame({ t: 'caught_up', head_seq: '0' });
    sock.frame({ t: 'join_request', ...joinWire(1) });
    expect((await first) as IteratorResult<RelayMessage>).toEqual({
      done: false,
      value: joinMsg('join_request', 1),
    });
    sock.frame({ t: 'join_confirm', join_id: toB64u(fill(16, 1)), confirm: toB64u(fill(32, 8)) });
    expect(await pullValue(stream)).toEqual({
      t: 'join_confirm',
      joinId: fill(16, 1),
      confirm: fill(32, 8),
    });
    sock.frame({ t: 'join_extra', ...joinWire(2) });
    expect(await pullValue(stream)).toEqual(joinMsg('join_extra', 2));
  });

  it('checks the length and type of every field of a pairing frame, dropping a bad one', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r);
    const w = joinWire(1);
    const bads: Array<Record<string, unknown>> = [
      { ...w, join_id: toB64u(fill(15, 1)) },
      { ...w, DR_joiner: toB64u(fill(1264, 2)) },
      { ...w, name_nonce: toB64u(fill(23, 3)) },
      { ...w, name_ct: toB64u(fill(15, 4)) },
      { ...w, name_ct: toB64u(fill(257, 4)) },
      { ...w, mac: toB64u(fill(31, 5)) },
      { ...w, sig_join: toB64u(fill(65, 6)) },
      { ...w, mac: 7 },
      { ...w, sig_join: undefined },
    ];
    for (const bad of bads) {
      sock.frame({ t: 'join_request', ...bad });
      sock.frame({ t: 'join_confirm', join_id: toB64u(fill(16, 1)), confirm: toB64u(fill(31, 8)) });
      // a good frame after two bad ones breaks the run
      sock.frame({ t: 'join_request', ...joinWire(9) });
    }
    const got = (await first) as IteratorResult<RelayMessage>;
    expect(got).toEqual({ done: false, value: joinMsg('join_request', 9) });
    for (let i = 1; i < bads.length; i++) {
      expect(await pullValue(stream)).toEqual(joinMsg('join_request', 9));
    }
    expect(await pull(stream)).toBe('pending');
    expect(sock.closeCalls).toBe(0);
  });

  it('drops a space_deleted with a bad time and does not end the stream', async () => {
    const r = rig();
    const { first, sock } = await startStream(r);
    sock.frame({ t: 'space_deleted', deleted_at: '01' });
    sock.frame({ t: 'join_request', ...joinWire(1) });
    expect(((await first) as IteratorResult<RelayMessage>).value).toEqual(joinMsg('join_request'));
  });

  it('never copies a __proto__ key out of a pairing frame', async () => {
    const r = rig();
    const { first, sock } = await startStream(r);
    const w = joinWire(1);
    sock.fire(
      JSON.stringify({ t: 'join_request', ...w }).replace(/^\{/, '{"__proto__":{"joinId":"x"},'),
    );
    const got = (await first) as IteratorResult<RelayMessage>;
    expect(got.value).toEqual(joinMsg('join_request', 1));
    expect(Object.keys(got.value as object)).not.toContain('__proto__');
  });

  it('reconnects with a new handshake after a drop and keeps yielding', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r, 5);
    sock.frame({ t: 'join_request', ...joinWire(1) });
    await first;
    sock.serverClose(1006);
    await flush();
    expect(r.net.sockets).toHaveLength(1);
    r.sched.advance(1_000);
    await flush();
    expect(r.net.sockets).toHaveLength(2);
    const again = stream.next();
    await handshake(r, 6);
    const second = r.net.last;
    expect(second).not.toBe(sock);
    expectHelloVerifies(second, 6);
    // the relay re-sends the pending frames; the consumer sees them again
    second.frame({ t: 'join_request', ...joinWire(1) });
    expect(await again).toEqual({ done: false, value: joinMsg('join_request', 1) });
  });

  it('reconnects again after a second drop', async () => {
    const r = rig();
    const { first, sock } = await startStream(r, 5);
    sock.frame({ t: 'join_request', ...joinWire(1) });
    await first;
    sock.serverClose(1006);
    await flush();
    r.sched.advance(1_000);
    await flush();
    await handshake(r, 6);
    r.net.last.serverClose(1006);
    await flush();
    r.sched.advance(1_000);
    await flush();
    expect(r.net.sockets).toHaveLength(3);
  });

  it('backs off between failed attempts, from 1 s up to 30 s, and resets after a ready', async () => {
    const r = rig();
    const { stream, first } = await startStream(r, 5);
    void first;
    r.net.last.serverClose(1006);
    await flush();
    const expected = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
    for (const [i, ms] of expected.entries()) {
      expect(r.sched.delays.at(-1)).toBe(ms);
      r.sched.advance(ms - 1);
      await flush();
      expect(r.net.sockets).toHaveLength(i + 1);
      r.sched.advance(1);
      await flush();
      expect(r.net.sockets).toHaveLength(i + 2);
      r.net.last.serverError();
      await flush();
    }
    // a successful ready starts the schedule again
    r.sched.advance(30_000);
    await flush();
    await handshake(r, 7);
    r.net.last.serverClose(1006);
    await flush();
    expect(r.sched.delays.at(-1)).toBe(1000);
    void stream;
  });

  it('ends after yielding space_deleted, and closes the socket', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r);
    sock.frame({ t: 'space_deleted', deleted_at: '1800000000009' });
    expect(await first).toEqual({
      done: false,
      value: { t: 'space_deleted', deletedAtMs: 1_800_000_000_009n },
    });
    expect(await pull(stream)).toEqual({ done: true, value: undefined });
    expect(sock.closeCalls).toBeGreaterThan(0);
    r.sched.advance(120_000);
    await flush();
    expect(r.net.sockets).toHaveLength(1);
    expect(r.sched.pending).toBe(0);
  });

  it('yields every queued frame before it ends on space_deleted', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r);
    sock.frame({ t: 'join_request', ...joinWire(1) });
    sock.frame({ t: 'space_deleted', deleted_at: '5' });
    sock.frame({ t: 'join_request', ...joinWire(2) }); // after the end: ignored
    expect(((await first) as IteratorResult<RelayMessage>).value).toEqual(joinMsg('join_request'));
    expect((await pullValue(stream)).t).toBe('space_deleted');
    expect(await pull(stream)).toEqual({ done: true, value: undefined });
  });

  it('ends when the consumer returns: the socket is closed and nothing reconnects', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r);
    sock.frame({ t: 'join_request', ...joinWire(1) });
    await first;
    await stream.return?.();
    expect(sock.closeCalls).toBeGreaterThan(0);
    sock.serverClose(1006);
    r.sched.advance(120_000);
    await flush();
    expect(r.net.sockets).toHaveLength(1);
    expect(r.sched.pending).toBe(0);
    expect(await pull(stream)).toEqual({ done: true, value: undefined });
  });

  it('returning while a reconnect is waiting cancels it', async () => {
    const r = rig();
    const { stream, first, sock } = await startStream(r);
    sock.frame({ t: 'join_request', ...joinWire(1) });
    await first;
    sock.serverClose(1006);
    await flush();
    expect(r.sched.pending).toBe(1);
    await stream.return?.();
    expect(r.sched.pending).toBe(0);
    r.sched.advance(60_000);
    await flush();
    expect(r.net.sockets).toHaveLength(1);
  });

  it('returning while the socket is still connecting closes it and signs nothing', async () => {
    const r = rig();
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    const pending = stream.next();
    const sock = r.net.last;
    await stream.return?.();
    await expect(pending).resolves.toEqual({ done: true, value: undefined });
    expect(sock.closeCalls).toBeGreaterThan(0);
    sock.challenge();
    await flush();
    expect(sock.sent).toEqual([]);
    expect(r.sched.pending).toBe(0);
  });

  it('returning while the hello is being signed sends no hello', async () => {
    const slow: Keys = {
      generateDevice: (s) => keys.generateDevice(s),
      signPk: () => keys.signPk(),
      sign: async (m) => {
        await flush(40);
        return keys.sign(m);
      },
      kemSecret: () => keys.kemSecret(),
      discard: () => keys.discard(),
    };
    const r = rig(CONFIG, slow);
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    void stream.next();
    r.net.last.challenge();
    await flush(5);
    await stream.return?.();
    await flush(100);
    expect(r.net.last.sent).toEqual([]);
  });

  it('a space the relay does not have or that is gone ends the stream', async () => {
    for (const code of ['gone', 'not_found']) {
      const r = rig();
      const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
      const p = stream.next();
      r.net.last.serverClose(1008, code);
      await expect(p).resolves.toEqual({ done: true, value: undefined });
      r.sched.advance(120_000);
      await flush();
      expect(r.net.sockets).toHaveLength(1);
    }
  });

  it('a hello refused with gone ends the stream too', async () => {
    const r = rig();
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    const p = stream.next();
    r.net.last.challenge();
    await flush();
    r.net.last.frame({ error: 'gone' });
    r.net.last.serverClose(1008, 'gone');
    await expect(p).resolves.toEqual({ done: true, value: undefined });
  });

  it('waits out a rate_limited refusal before it reconnects', async () => {
    const r = rig();
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    void stream.next();
    r.net.last.challenge();
    await flush();
    r.net.last.frame({ error: 'rate_limited', retry_after_ms: 5000 });
    r.net.last.serverClose(1008, 'rate_limited');
    await flush();
    expect(r.sched.delays.at(-1)).toBe(5000);
    r.sched.advance(4_999);
    await flush();
    expect(r.net.sockets).toHaveLength(1);
    r.sched.advance(1);
    await flush();
    expect(r.net.sockets).toHaveLength(2);
  });

  it('a refusal that keeps coming rejects the stream with a fixed error, after three retries', async () => {
    const r = rig();
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    const p = stream.next();
    const outcome = p.then(
      () => 'resolved',
      (e: unknown) => e,
    );
    for (let i = 0; i < 4; i++) {
      r.net.last.challenge();
      await flush();
      r.net.last.frame({ error: 'unauthenticated' });
      r.net.last.serverClose(1008, 'unauthenticated');
      await flush();
      if (i < 3) {
        r.sched.advance(4_000);
        await flush();
      }
    }
    const e = await outcome;
    expect(e).toBeInstanceOf(RelayTransportError);
    expect((e as RelayTransportError).kind).toBe('protocol');
    expect((e as Error).message).toBe('relay_protocol');
    expect(r.net.sockets).toHaveLength(4);
    r.sched.advance(120_000);
    await flush();
    expect(r.net.sockets).toHaveLength(4);
  });

  it('a ready between refusals resets the count', async () => {
    const r = rig();
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    stream.next().catch(() => undefined);
    for (let i = 0; i < 6; i++) {
      r.net.last.challenge();
      await flush();
      if (i % 2 === 0) r.net.last.frame(READY);
      r.net.last.frame({ error: 'unauthenticated' });
      r.net.last.serverClose(1008, 'unauthenticated');
      await flush();
      r.sched.advance(2_000);
      await flush();
    }
    expect(r.net.sockets).toHaveLength(7);
  });

  it('three unparsable frames close the socket and it reconnects', async () => {
    const r = rig();
    const { first, sock } = await startStream(r);
    void first;
    sock.fire('junk');
    sock.fire('junk');
    sock.fire('junk');
    expect(sock.closeCalls).toBeGreaterThan(0);
    await flush();
    r.sched.advance(1_000);
    await flush();
    expect(r.net.sockets).toHaveLength(2);
  });

  it('a frame over the size cap closes the socket', async () => {
    const r = rig();
    const { sock } = await startStream(r);
    sock.fire(`{"t":"ops","pad":"${'a'.repeat(OPS_MAX_RESPONSE_BYTES)}"}`);
    expect(sock.closeCalls).toBeGreaterThan(0);
  });

  it('a silent socket is closed after the ping window and replaced', async () => {
    const r = rig();
    const { first, sock } = await startStream(r);
    void first;
    r.sched.advance(25_000);
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
    r.sched.advance(10_000);
    expect(sock.closeCalls).toBeGreaterThan(0);
    await flush();
    r.sched.advance(1_000);
    await flush();
    expect(r.net.sockets).toHaveLength(2);
  });

  it('notifyActive pings the pairing socket at once', async () => {
    const r = rig();
    const { first, sock } = await startStream(r);
    void first;
    r.notifyActive();
    expect(sock.sent.filter((s) => s === 'ping')).toHaveLength(1);
  });

  it('a hello that cannot be signed is a failed attempt, not a thrown error', async () => {
    let calls = 0;
    const flaky: Keys = {
      generateDevice: (s) => keys.generateDevice(s),
      signPk: () => keys.signPk(),
      sign: (m) => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('vault locked')) : keys.sign(m);
      },
      kemSecret: () => keys.kemSecret(),
      discard: () => keys.discard(),
    };
    const r = rig(CONFIG, flaky);
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    const p = stream.next();
    r.net.last.challenge();
    await flush(20);
    expect(r.net.last.sent).toEqual([]);
    expect(r.net.last.closeCalls).toBeGreaterThan(0);
    r.sched.advance(1_000);
    await flush();
    expect(r.net.sockets).toHaveLength(2);
    r.net.last.challenge();
    await flush();
    expect(r.net.last.sent).toHaveLength(1);
    void p;
  });

  it('a relay that sends an error body mid-stream cannot end the stream, only a reconnect follows', async () => {
    const r = rig();
    const { first, sock } = await startStream(r);
    void first;
    sock.frame({ error: 'forbidden' });
    await flush();
    r.sched.advance(1_000);
    await flush();
    expect(r.net.sockets).toHaveLength(2);
  });
});

describe('what a failure says', () => {
  it('names no frame content, signature or id in a rejection', async () => {
    const r = rig();
    const stream = r.transport.messages(coupleId)[Symbol.asyncIterator]();
    const outcome = stream.next().then(
      () => null,
      (e: unknown) => e as Error,
    );
    for (let i = 0; i < 4; i++) {
      r.net.last.challenge();
      await flush();
      r.net.last.frame({ error: 'bad_request', note: 'SECRET-FRAME-TEXT' });
      r.net.last.serverClose(1008, 'bad_request');
      await flush();
      r.sched.advance(4_000);
      await flush();
    }
    const e = await outcome;
    expect(e).not.toBeNull();
    expect(JSON.stringify([e?.message, e?.name])).not.toMatch(
      /SECRET|relay\.example|[A-Za-z0-9_-]{20}/,
    );
  });
});
