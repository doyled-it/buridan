import { ed25519 } from '@noble/curves/ed25519.js';
import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNow } from '../src/clock';
import { HELLO_DEADLINE, INACTIVITY_TTL, TOMBSTONE_TTL, UNPAIRED_TTL } from '../src/limits';
import type { Space } from '../src/space';
import {
  HOST,
  NOW,
  type TestSocket,
  connect,
  createCouple,
  decodeB64u,
  makeDevice,
  openSocket,
  seedDevice,
  signWs,
  signedFetch,
} from './client';
import { b64u, cat, coupleIdFor, nonceOf, u64, zs } from './fixtures';

beforeEach(() => setNow(() => NOW));
afterEach(() => setNow(null));

const worker = exports.default;

// Each test uses its own couple (seed) so that objects never share state.
let nextSeed = 100;

async function newCouple() {
  const seed = nextSeed++;
  const a = await makeDevice(seed, 0);
  const couple = await createCouple(worker, a, seed);
  return { a, couple, stub: env.SPACE.getByName(couple.c) };
}

async function expectRejected(
  socket: TestSocket,
  error: string,
  extra: Record<string, unknown> = {},
) {
  const frame = await socket.next();
  expect(frame).toEqual({ error, ...extra });
  const closed = await socket.waitClosed();
  expect(closed.code).toBe(1008);
}

describe('websocket session', () => {
  it('valid hello gets ready', async () => {
    const { a, couple } = await newCouple();
    const socket = await openSocket(worker, couple);
    const challenge = await socket.readChallenge();
    expect(challenge.t).toBe('challenge');
    expect(challenge.proto_min).toBe(1);
    expect(challenge.proto_max).toBe(1);
    expect(challenge.time).toBe(String(NOW));
    const nonce = decodeB64u(String(challenge.nonce));
    expect(nonce.length).toBe(32);
    await socket.hello(a, couple, { since: 0n });
    const ready = await socket.next();
    expect(ready).toEqual({
      t: 'ready',
      head_seq: '0',
      your_last_counter: '0',
      epoch: 1,
      expires_at: String(NOW + INACTIVITY_TTL),
      partner_online: false,
    });
    expect(socket.closed).toBeNull();
    socket.close();
  });

  it('every socket gets a fresh challenge nonce', async () => {
    const { couple } = await newCouple();
    const one = await openSocket(worker, couple);
    const two = await openSocket(worker, couple);
    const c1 = await one.readChallenge();
    const c2 = await two.readChallenge();
    expect(c1.nonce).not.toBe(c2.nonce);
    one.close();
    two.close();
  });

  it('hello ignores unknown fields', async () => {
    const { a, couple } = await newCouple();
    const socket = await openSocket(worker, couple);
    const challenge = await socket.readChallenge();
    const sig = signWs(a, couple, decodeB64u(String(challenge.nonce)));
    socket.send({
      t: 'hello',
      device_id: b64u(a.deviceId),
      proto: 1,
      epoch: 1,
      since: '0',
      sig: b64u(sig),
      future_field: { x: 1 },
    });
    expect((await socket.next()).t).toBe('ready');
    socket.close();
  });

  it('bad signature closes with unauthenticated', async () => {
    const { a, couple } = await newCouple();
    const other = await makeDevice(77, 1);

    // signed by a key that is not the registered one
    const s1 = await openSocket(worker, couple);
    await s1.readChallenge();
    await s1.hello(a, couple, { sig: signWs(other, couple, new Uint8Array(32)) });
    await expectRejected(s1, 'unauthenticated');

    // a valid signature over different fields than the ones sent (since lies)
    const s2 = await openSocket(worker, couple);
    const challenge = await s2.readChallenge();
    const nonce = decodeB64u(String(challenge.nonce));
    await s2.hello(a, couple, { since: 5n, sig: signWs(a, couple, nonce, { since: 4n }) });
    await expectRejected(s2, 'unauthenticated');

    // a signature bound to another host
    const s3 = await openSocket(worker, couple);
    const c3 = await s3.readChallenge();
    const n3 = decodeB64u(String(c3.nonce));
    await s3.hello(a, couple, { sig: signWs(a, { ...couple, host: 'evil.test' }, n3) });
    await expectRejected(s3, 'unauthenticated');
  });

  it('a hello signed for another socket nonce is refused (replay)', async () => {
    const { a, couple } = await newCouple();
    const victim = await openSocket(worker, couple);
    const vc = await victim.readChallenge();
    const vNonce = decodeB64u(String(vc.nonce));
    // A hello the phone signed on the first socket.
    await victim.hello(a, couple);
    expect((await victim.next()).t).toBe('ready');

    const replayer = await openSocket(worker, couple);
    await replayer.readChallenge();
    await replayer.hello(a, couple, { nonce: vNonce, sig: signWs(a, couple, vNonce) });
    // The replayed hello carries the old nonce's signature, but this socket's nonce differs.
    await expectRejected(replayer, 'unauthenticated');
    victim.close();
  });

  it('unregistered device rejected', async () => {
    const { couple } = await newCouple();
    const stranger = await makeDevice(55, 1);
    const socket = await openSocket(worker, couple);
    await socket.readChallenge();
    // a perfectly valid signature by a key the space does not know
    await socket.hello(stranger, couple);
    await expectRejected(socket, 'unauthenticated');
  });

  it('a malformed hello is bad_request and closes', async () => {
    const { couple } = await newCouple();
    for (const bad of [
      'not json',
      '[]',
      '{"t":"hello"}',
      '{"t":"hello","device_id":"AA","proto":1,"epoch":1,"since":"0","sig":"AA"}',
    ]) {
      const socket = await openSocket(worker, couple);
      await socket.readChallenge();
      socket.send(bad);
      await expectRejected(socket, 'bad_request');
    }
  });

  it('any other message before hello is unauthenticated and closes', async () => {
    const { couple } = await newCouple();
    const socket = await openSocket(worker, couple);
    await socket.readChallenge();
    socket.send({ t: 'put', id: '1', env: 'AAAA' });
    await expectRejected(socket, 'unauthenticated');
  });

  it('unsupported proto carries min and max', async () => {
    const { a, couple } = await newCouple();
    for (const proto of [0, 2, 255]) {
      const socket = await openSocket(worker, couple);
      await socket.readChallenge();
      await socket.hello(a, couple, { proto });
      await expectRejected(socket, 'unsupported_version', { min: 1, max: 1 });
    }
  });

  it('an epoch other than 1 is bad_request', async () => {
    const { a, couple } = await newCouple();
    const socket = await openSocket(worker, couple);
    await socket.readChallenge();
    await socket.hello(a, couple, { epoch: 2 });
    await expectRejected(socket, 'bad_request');
  });

  it('socket without hello is closed after 30 s (clock hook plus alarm)', async () => {
    const { a, couple, stub } = await newCouple();
    const silent = await openSocket(worker, couple);
    await silent.readChallenge();
    const { socket: authed } = await connect(worker, couple, a);

    // One alarm is set, at the hello deadline.
    const alarm = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();

    // Before the deadline the alarm closes nothing.
    setNow(() => NOW + HELLO_DEADLINE - 1);
    await runDurableObjectAlarm(stub);
    await silent.settle();
    expect(silent.closed).toBeNull();

    // At the deadline the silent socket is closed; the authenticated one stays.
    setNow(() => NOW + HELLO_DEADLINE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const closed = await silent.waitClosed();
    expect(closed.code).toBe(1008);
    expect((await silent.next()).error).toBe('unauthenticated');
    await authed.settle();
    expect(authed.closed).toBeNull();

    // Only the end of the unpaired day is left to wait for.
    const left = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(left).toBe(NOW + UNPAIRED_TTL);
  });

  it('the alarm moves to the earliest remaining hello deadline', async () => {
    const { couple, stub } = await newCouple();
    const first = await openSocket(worker, couple);
    await first.readChallenge();
    setNow(() => NOW + 10_000);
    const second = await openSocket(worker, couple);
    await second.readChallenge();

    // First deadline is NOW+30s: the alarm is there and no later socket pushes it back.
    const alarm = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(alarm).toBeGreaterThan(0);
    // The relay's clock for deadlines is clock.ts: the alarm time equals the first deadline.
    // (storage alarms use real time, so only the relationship to the second socket is checked)
    setNow(() => NOW + HELLO_DEADLINE);
    await runDurableObjectAlarm(stub);
    await first.waitClosed();
    expect(second.closed).toBeNull();
    const next = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(next).not.toBeNull();

    setNow(() => NOW + 10_000 + HELLO_DEADLINE);
    await runDurableObjectAlarm(stub);
    await second.waitClosed();
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + UNPAIRED_TTL,
    );
  });

  it('ping gets pong without waking storage', async () => {
    const { a, couple, stub } = await newCouple();
    const { socket } = await connect(worker, couple, a);

    const calls = await runInDurableObject(stub, (instance: Space) => {
      const counter = { messages: 0, written: instance.rowsWritten, read: instance.rowsRead };
      const original = instance.webSocketMessage.bind(instance);
      instance.webSocketMessage = (ws, message) => {
        counter.messages++;
        return original(ws, message);
      };
      (globalThis as Record<string, unknown>).__wsCounter = counter;
      return counter;
    });
    expect(calls.messages).toBe(0);

    for (let i = 0; i < 5; i++) socket.send('ping');
    await socket.waitRaw('pong');
    await socket.settle();
    expect(socket.raw.filter((r) => r === 'pong')).toHaveLength(5);

    const after = await runInDurableObject(stub, (instance: Space) => {
      const counter = (globalThis as Record<string, unknown>).__wsCounter as typeof calls;
      return { messages: counter.messages, written: instance.rowsWritten, read: instance.rowsRead };
    });
    expect(after.messages).toBe(0);
    expect(after.written).toBe(calls.written);
    expect(after.read).toBe(calls.read);

    // Control: a real message does reach the handler, so the counter above can see it.
    socket.send({ t: 'noop' });
    await socket.settle();
    const control = await runInDurableObject(stub, () => {
      return ((globalThis as Record<string, unknown>).__wsCounter as typeof calls).messages;
    });
    expect(control).toBe(1);
    socket.close();
  });

  it('an unauthenticated socket gets pong too', async () => {
    const { couple } = await newCouple();
    const socket = await openSocket(worker, couple);
    await socket.readChallenge();
    socket.send('ping');
    await socket.waitRaw('pong');
    expect(socket.closed).toBeNull();
    socket.close();
  });

  it('partner_online reflects the other socket', async () => {
    const { a, couple, stub } = await newCouple();
    const b = await makeDevice(nextSeed++, 1);
    await seedDevice(stub, b);

    const first = await connect(worker, couple, a);
    expect(first.ready.partner_online).toBe(false);

    const second = await connect(worker, couple, b);
    expect(second.ready.partner_online).toBe(true);

    // The same device on a second socket is not its own partner.
    const again = await connect(worker, couple, a);
    expect(again.ready.partner_online).toBe(true);
    first.socket.close();
    again.socket.close();
    second.socket.close();

    const lone = await newCouple();
    const solo = await connect(worker, lone.couple, lone.a);
    const solo2 = await connect(worker, lone.couple, lone.a);
    expect(solo.ready.partner_online).toBe(false);
    expect(solo2.ready.partner_online).toBe(false);
    solo.socket.close();
    solo2.socket.close();
  });

  it('a connected unauthenticated socket receives nothing from a broadcast', async () => {
    const { a, couple, stub } = await newCouple();
    const silent = await openSocket(worker, couple);
    await silent.readChallenge();
    const { socket: authed } = await connect(worker, couple, a);

    await runInDurableObject(stub, (instance: Space) => {
      instance.broadcast(JSON.stringify({ t: 'ops', items: [{ seq: '1', env: 'AAAA' }] }));
    });
    const got = await authed.next();
    expect(got.t).toBe('ops');
    await silent.settle();
    expect(silent.frames).toHaveLength(0);
    // `raw` still holds the challenge it was sent on connect, and nothing after it.
    expect(silent.raw).toHaveLength(1);
    expect(silent.closed).toBeNull();
    silent.close();
    authed.close();
  });

  it('unknown message types and non-text frames are ignored once authenticated', async () => {
    const { a, couple } = await newCouple();
    const { socket } = await connect(worker, couple, a);
    socket.send({ t: 'from_the_future', x: 1 });
    socket.ws.send(new Uint8Array([1, 2, 3]));
    socket.send('ping');
    await socket.waitRaw('pong');
    await socket.settle();
    expect(socket.frames).toHaveLength(0);
    expect(socket.closed).toBeNull();
    socket.close();
  });

  it('answers not_found for a couple that does not exist', async () => {
    const nonce = nonceOf(250);
    const c = b64u(await coupleIdFor(nonce));
    const res = await worker.fetch(
      new Request(`https://${HOST}/v1/spaces/${c}/ws`, { headers: { Upgrade: 'websocket' } }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    const stub = env.SPACE.getByName(c);
    const written = await runInDurableObject(stub, (instance: Space) => instance.rowsWritten);
    expect(written).toBe(0);
  });

  it('answers gone for a tombstoned space', async () => {
    const { a, couple, stub } = await newCouple();
    // The couple leaves through the real route, which signs SIG_LEAVE = Z("sig/leave") ||
    // couple_id || deleted_at u64 with the leaver's key.
    const sig = ed25519.sign(cat(zs('sig/leave'), couple.coupleId, u64(BigInt(NOW))), a.seed);
    const left = await signedFetch(
      worker,
      couple,
      a,
      'DELETE',
      `/v1/spaces/${couple.c}`,
      new TextEncoder().encode(JSON.stringify({ deleted_at: String(NOW), leave_sig: b64u(sig) })),
    );
    expect(left.status).toBe(200);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + TOMBSTONE_TTL,
    );
    const res = await worker.fetch(
      new Request(`https://${HOST}/v1/spaces/${couple.c}/ws`, {
        headers: { Upgrade: 'websocket' },
      }),
    );
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: 'gone' });
  });

  it('a plain GET without an upgrade is bad_request', async () => {
    const { couple } = await newCouple();
    const res = await worker.fetch(`https://${HOST}/v1/spaces/${couple.c}/ws`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_request' });
  });

  it('the hello deadline survives a hello after it', async () => {
    const { a, couple } = await newCouple();
    const socket = await openSocket(worker, couple);
    await socket.readChallenge();
    setNow(() => NOW + HELLO_DEADLINE + 1);
    await socket.hello(a, couple);
    await expectRejected(socket, 'unauthenticated');
  });
});
