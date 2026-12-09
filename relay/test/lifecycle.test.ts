// Leave, tombstone and expiries (spec 5.2, 5.3, task 6). Time comes from the clock hook and the
// alarm from `runDurableObjectAlarm`, so no test waits. The leave signature is built from the spec
// text (SIG_LEAVE = Z("sig/leave") || couple_id || deleted_at u64), not from relay/src/wire.ts.
import { ed25519 } from '@noble/curves/ed25519.js';
import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNow } from '../src/clock';
import {
  CLOCK_SKEW_MAX,
  HELLO_DEADLINE,
  INACTIVITY_TTL,
  JOIN_TTL,
  TOMBSTONE_TTL,
  UNPAIRED_TTL,
} from '../src/limits';
import { setPushSenderForTest } from '../src/push';
import type { Space } from '../src/space';
import {
  NOW,
  type TestCouple,
  type TestDevice,
  type TestSocket,
  connect,
  createCouple,
  jsonBytes,
  jtFetch,
  jtOf,
  joinFieldsFor,
  joinJson,
  makeDevice,
  makeOp,
  openSocket,
  seedDevice,
  signedFetch,
  verifierOfJt,
} from './client';
import { HOST, b64u, cat, coupleIdFor, createBody, postCreate, u64, zs } from './fixtures';

const worker = exports.default;
const DAY = 86_400_000;
const MINUTE = 60_000;

let clock = NOW;
beforeEach(() => {
  clock = NOW;
  setNow(() => clock);
});
afterEach(() => {
  setNow(null);
  setPushSenderForTest(null);
});

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/** Read the whole body so no request stays open. */
async function buffered(res: Response): Promise<Response> {
  return new Response(await res.text(), { status: res.status, headers: res.headers });
}

async function expectGone(res: Response, label: string): Promise<void> {
  expect(res.status, label).toBe(410);
  expect(await res.json(), label).toEqual({ error: 'gone' });
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error: code });
}

const WELCOME = new Uint8Array(2600).fill(0x77);
const WELCOME_SIG = new Uint8Array(64).fill(0x33);

let nextSeed = 1200;

interface Scene {
  seed: number;
  a: TestDevice;
  b: TestDevice;
  couple: TestCouple;
  stub: DurableObjectStub<Space>;
}

/** A created couple: `paired` registers the second phone and marks the space paired. */
async function newScene(paired = true): Promise<Scene> {
  const seed = nextSeed++;
  const a = await makeDevice(seed, 0);
  const b = await makeDevice(seed + 5000, 1);
  const couple = await createCouple(worker, a, seed);
  const stub = env.SPACE.getByName(couple.c);
  if (paired) {
    await seedDevice(stub, b);
  }
  return { seed, a, b, couple, stub };
}

async function sql(
  stub: DurableObjectStub<Space>,
  query: string,
  ...bindings: unknown[]
): Promise<Array<Record<string, unknown>>> {
  return runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec<Record<string, SqlStorageValue>>(query, ...bindings).toArray(),
  );
}

async function tableNames(stub: DurableObjectStub<Space>): Promise<string[]> {
  const rows = await sql(
    stub,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return rows.map((row) => String(row.name));
}

function alarmOf(stub: DurableObjectStub<Space>): Promise<number | null> {
  return runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
}

function counters(stub: DurableObjectStub<Space>): Promise<{ written: number; read: number }> {
  return runInDurableObject(stub, (instance: Space) => ({
    written: instance.rowsWritten,
    read: instance.rowsRead,
  }));
}

function pathOf(s: Pick<Scene, 'couple'>, rest = ''): string {
  return `/v1/spaces/${s.couple.c}${rest}`;
}

// -- leave -------------------------------------------------------------------------------------

function leaveSigFor(device: TestDevice, coupleId: Uint8Array, deletedAt: bigint): Uint8Array {
  return ed25519.sign(cat(zs('sig/leave'), coupleId, u64(deletedAt)), device.seed);
}

function leaveBody(
  s: Pick<Scene, 'couple'>,
  device: TestDevice,
  deletedAt = BigInt(clock),
  over: Record<string, unknown> = {},
): Uint8Array {
  return jsonBytes({
    deleted_at: String(deletedAt),
    leave_sig: b64u(leaveSigFor(device, s.couple.coupleId, deletedAt)),
    ...over,
  });
}

async function leave(
  s: Scene,
  device: TestDevice = s.a,
  body: Uint8Array = leaveBody(s, device),
): Promise<Response> {
  return buffered(
    await signedFetch(worker, s.couple, device, 'DELETE', pathOf(s), body, BigInt(clock)),
  );
}

async function getTombstone(s: Pick<Scene, 'couple'>): Promise<Response> {
  return buffered(await worker.fetch(`https://${HOST}${pathOf(s, '/tombstone')}`));
}

// -- sockets and ops ---------------------------------------------------------------------------

/** Send a put and wait for its ack (the broadcast of the op follows it). */
async function putOp(
  socket: TestSocket,
  s: Scene,
  device: TestDevice,
  counter: bigint,
): Promise<void> {
  socket.put(`op-${counter}`, makeOp(device, s.couple, { counter }));
  for (;;) {
    const frame = await socket.next();
    if (frame.t === 'ack') return;
    if (frame.t === 'nack') throw new Error(`nack ${String(frame.code)}`);
  }
}

// -- pairing -----------------------------------------------------------------------------------

/** The inviter's signed call, at the test clock. */
async function signed(
  s: Scene,
  method: string,
  rest: string,
  body: unknown = {},
  device: TestDevice = s.a,
): Promise<Response> {
  return buffered(
    await signedFetch(
      worker,
      s.couple,
      device,
      method,
      pathOf(s, rest),
      jsonBytes(body),
      BigInt(clock),
    ),
  );
}

/** PUT invite and POST joins: a join in flight. Returns the join id and the token. */
async function startJoin(s: Scene): Promise<{ joinId: string; jt: Uint8Array }> {
  const jt = jtOf(s.seed);
  const invite = await signed(s, 'PUT', '/invite', {
    verifier: b64u(await verifierOfJt(jt)),
    kind: 1,
    expires_at: String(clock + 2 * MINUTE),
  });
  expect(invite.status).toBe(200);
  const joined = await buffered(
    await jtFetch(
      worker,
      s.couple,
      'POST',
      pathOf(s, '/joins'),
      null,
      joinJson(jt, joinFieldsFor(s.b)),
    ),
  );
  expect(joined.status).toBe(202);
  return { joinId: String((await json(joined)).join_id), jt };
}

async function approve(s: Scene, joinId: string): Promise<void> {
  const res = await signed(s, 'POST', `/joins/${joinId}/decision`, {
    approve: true,
    welcome: b64u(WELCOME),
    welcome_sig: b64u(WELCOME_SIG),
  });
  expect(res.status).toBe(200);
}

// ---------------------------------------------------------------------------------------------

describe('leave', () => {
  it('leave deletes ops and tokens but keeps the tombstone', async () => {
    const s = await newScene();
    const { socket } = await connect(worker, s.couple, s.a);
    await putOp(socket, s, s.a, 1n);
    await putOp(socket, s, s.a, 2n);
    for (const device of [s.a, s.b]) {
      const registered = await buffered(
        await signedFetch(
          worker,
          s.couple,
          device,
          'PUT',
          pathOf(s, '/devices/me/push'),
          jsonBytes({
            platform: 'ios',
            token: `ExponentPushToken[${device.slot}${'x'.repeat(21)}]`,
            quiet: { enabled: false, start_utc_min: 0, end_utc_min: 0 },
          }),
          BigInt(clock),
        ),
      );
      expect(registered.status).toBe(200);
    }
    expect(await sql(s.stub, 'SELECT COUNT(*) AS n FROM ops')).toEqual([{ n: 2 }]);
    expect(await sql(s.stub, 'SELECT COUNT(*) AS n FROM push')).toEqual([{ n: 2 }]);

    const res = await leave(s);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({});

    // Only the tombstone is left: no ops, devices, tokens, invite or counters.
    expect(await tableNames(s.stub)).toEqual(['tombstone']);
    const rows = await sql(s.stub, 'SELECT * FROM tombstone');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect([...new Uint8Array(row.couple_id as ArrayBuffer)]).toEqual([...s.couple.coupleId]);
    expect(row.deleted_at).toBe(NOW);
    expect([...new Uint8Array(row.device_id as ArrayBuffer)]).toEqual([...s.a.deviceId]);
    expect([...new Uint8Array(row.leave_sig as ArrayBuffer)]).toEqual([
      ...leaveSigFor(s.a, s.couple.coupleId, BigInt(NOW)),
    ]);
    // The alarm now waits for the tombstone's end and nothing else.
    expect(await alarmOf(s.stub)).toBe(NOW + TOMBSTONE_TTL);

    // Anyone can read the tombstone, with no credentials.
    const tomb = await getTombstone(s);
    expect(tomb.status).toBe(200);
    expect(await json(tomb)).toEqual({
      couple_id: s.couple.c,
      deleted_at: String(NOW),
      device_id: b64u(s.a.deviceId),
      leave_sig: b64u(leaveSigFor(s.a, s.couple.coupleId, BigInt(NOW))),
    });
  });

  it('leave on an unpaired space removes the invite and a join in flight', async () => {
    const s = await newScene(false);
    const { joinId, jt } = await startJoin(s);
    await approve(s, joinId);
    expect((await leave(s)).status).toBe(200);
    expect(await tableNames(s.stub)).toEqual(['tombstone']);
    // The joiner, who held a welcome, learns the space is gone, not that it never existed.
    await expectGone(
      await buffered(await jtFetch(worker, s.couple, 'GET', pathOf(s, `/joins/${joinId}`), jt)),
      'join status',
    );
  });

  it('either registered device may leave', async () => {
    const s = await newScene();
    const res = await leave(s, s.b);
    expect(res.status).toBe(200);
    const rows = await sql(s.stub, 'SELECT device_id FROM tombstone');
    expect([...new Uint8Array(rows[0]!.device_id as ArrayBuffer)]).toEqual([...s.b.deviceId]);
  });

  it('bad leave_sig is forbidden', async () => {
    const s = await newScene();
    const other = await newScene();
    const good = leaveSigFor(s.a, s.couple.coupleId, BigInt(NOW));
    const flipped = good.slice();
    flipped[10] = flipped[10]! ^ 1;
    const cases: Array<[string, Uint8Array]> = [
      // Signed by the other phone's key, over the right text: the caller's key must verify it.
      [
        'signed by the partner',
        jsonBytes({
          deleted_at: String(NOW),
          leave_sig: b64u(leaveSigFor(s.b, s.couple.coupleId, BigInt(NOW))),
        }),
      ],
      [
        'signed by a stranger',
        jsonBytes({
          deleted_at: String(NOW),
          leave_sig: b64u(leaveSigFor(other.a, s.couple.coupleId, BigInt(NOW))),
        }),
      ],
      ['another deleted_at', jsonBytes({ deleted_at: String(NOW + 1), leave_sig: b64u(good) })],
      [
        'another couple',
        jsonBytes({
          deleted_at: String(NOW),
          leave_sig: b64u(leaveSigFor(s.a, other.couple.coupleId, BigInt(NOW))),
        }),
      ],
      ['a flipped bit', jsonBytes({ deleted_at: String(NOW), leave_sig: b64u(flipped) })],
      [
        'an op signature',
        jsonBytes({
          deleted_at: String(NOW),
          leave_sig: b64u(
            ed25519.sign(cat(zs('sig/op'), s.couple.coupleId, u64(BigInt(NOW))), s.a.seed),
          ),
        }),
      ],
    ];
    for (const [label, body] of cases) {
      const res = await leave(s, s.a, body);
      expect(res.status, label).toBe(403);
      expect(await res.json(), label).toEqual({ error: 'forbidden' });
    }
    // Nothing happened: the space is as it was and there is no tombstone.
    expect(await tableNames(s.stub)).toContain('ops');
    expect(await sql(s.stub, 'SELECT * FROM tombstone')).toEqual([]);
    expect((await getTombstone(s)).status).toBe(404);
    const { ready } = await connect(worker, s.couple, s.a);
    expect(ready.t).toBe('ready');
  });

  it('a leave that is not well formed, signed or timed is refused and changes nothing', async () => {
    const s = await newScene();
    const sigOk = b64u(leaveSigFor(s.a, s.couple.coupleId, BigInt(NOW)));
    const bad: Array<[string, Uint8Array]> = [
      ['empty body', new Uint8Array()],
      ['not json', jsonBytes('not json')],
      ['no leave_sig', jsonBytes({ deleted_at: String(NOW) })],
      ['no deleted_at', jsonBytes({ leave_sig: sigOk })],
      ['deleted_at as a number', jsonBytes({ deleted_at: NOW, leave_sig: sigOk })],
      [
        'short leave_sig',
        jsonBytes({ deleted_at: String(NOW), leave_sig: b64u(new Uint8Array(63)) }),
      ],
      ['padded leave_sig', jsonBytes({ deleted_at: String(NOW), leave_sig: `${sigOk}=` })],
      ['leading zero deleted_at', jsonBytes({ deleted_at: `0${NOW}`, leave_sig: sigOk })],
      // A signed time far ahead would keep the tombstone for ever.
      ['deleted_at in the future', leaveBody(s, s.a, BigInt(NOW + CLOCK_SKEW_MAX + 1))],
    ];
    for (const [label, body] of bad) {
      const res = await leave(s, s.a, body);
      expect(res.status, label).toBe(400);
      expect(await res.json(), label).toEqual({ error: 'bad_request' });
    }
    // The edge of the window is accepted by the time check (the signature is checked after).
    expect((await leave(s, s.a, leaveBody(s, s.a, BigInt(NOW + CLOCK_SKEW_MAX)))).status).toBe(200);

    const t = await newScene();
    // Unsigned, and signed by a key that is not registered.
    const unsigned = await buffered(
      await worker.fetch(
        new Request(`https://${HOST}${pathOf(t)}`, {
          method: 'DELETE',
          body: leaveBody(t, t.a).slice().buffer as ArrayBuffer,
        }),
      ),
    );
    await expectError(unsigned, 401, 'unauthenticated');
    const stranger = await makeDevice(9999, 1);
    await expectError(await leave(t, stranger, leaveBody(t, stranger)), 401, 'unauthenticated');
    expect(await tableNames(t.stub)).toContain('ops');
  });

  it('a leave to an unknown couple is not_found and writes nothing', async () => {
    const dev = await makeDevice(1);
    const nonce = new Uint8Array(32).fill(0x61);
    const coupleId = await coupleIdFor(nonce);
    const couple: TestCouple = { nonce, coupleId, c: b64u(coupleId), host: HOST };
    const res = await buffered(
      await signedFetch(
        worker,
        couple,
        dev,
        'DELETE',
        pathOf({ couple }),
        leaveBody({ couple }, dev),
        BigInt(clock),
      ),
    );
    await expectError(res, 404, 'not_found');
    const stub = env.SPACE.getByName(couple.c);
    expect((await counters(stub)).written).toBe(0);
    expect(await tableNames(stub)).toEqual([]);
  });

  it('a long log is deleted in a handful of rows', async () => {
    const s = await newScene();
    await runInDurableObject(s.stub, (_i, state) => {
      for (let seq = 1; seq <= 300; seq++) {
        state.storage.sql.exec(
          'INSERT INTO ops (seq, device_id, counter, env, size, created_at) VALUES (?, ?, ?, ?, 1024, ?)',
          seq,
          s.a.deviceId,
          seq,
          new Uint8Array(1024),
          NOW,
        );
      }
    });
    const before = await counters(s.stub);
    expect((await leave(s)).status).toBe(200);
    const after = await counters(s.stub);
    // The tombstone row, and not one row per op.
    expect(after.written - before.written).toBeLessThanOrEqual(3);
  });

  it('partner socket gets space_deleted', async () => {
    const s = await newScene();
    const mine = (await connect(worker, s.couple, s.a)).socket;
    const partner = (await connect(worker, s.couple, s.b)).socket;
    // A phone that never said hello is not told anything, and is closed all the same.
    const silent = await openSocket(worker, s.couple);
    await silent.readChallenge();

    expect((await leave(s)).status).toBe(200);

    for (const socket of [partner, mine]) {
      const frame = await socket.next();
      expect(frame).toEqual({ t: 'space_deleted', deleted_at: String(NOW) });
      const closed = await socket.waitClosed();
      expect(closed.code).toBe(1000);
    }
    await silent.waitClosed();
    expect(silent.frames).toEqual([]);
    expect(silent.raw).toHaveLength(1);
  });

  it('a repeated leave is gone and does not change the tombstone', async () => {
    const s = await newScene();
    expect((await leave(s)).status).toBe(200);
    clock = NOW + 60_000;
    await expectGone(await leave(s, s.b), 'second leave');
    const rows = await sql(s.stub, 'SELECT deleted_at, device_id FROM tombstone');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.deleted_at).toBe(NOW);
  });

  it('a space that was left cannot be created again while its tombstone stands', async () => {
    const s = await newScene();
    expect((await leave(s)).status).toBe(200);
    const body = await createBody({ device: s.a, nonce: s.couple.nonce, ts: BigInt(clock) });
    const res = await buffered(await postCreate(worker, body, '198.51.100.40'));
    await expectError(res, 409, 'exists');
    expect(await tableNames(s.stub)).toEqual(['tombstone']);
  });
});

describe('tombstone', () => {
  it('tombstone readable for 90 d then not_found', async () => {
    const s = await newScene();
    expect((await leave(s)).status).toBe(200);

    clock = NOW + 89 * DAY;
    expect((await getTombstone(s)).status).toBe(200);
    clock = NOW + TOMBSTONE_TTL - 1;
    expect((await getTombstone(s)).status).toBe(200);

    // At the end of its life it reads as not_found even before the alarm has run.
    clock = NOW + TOMBSTONE_TTL;
    await expectError(await getTombstone(s), 404, 'not_found');

    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(await tableNames(s.stub)).toEqual([]);
    expect(await alarmOf(s.stub)).toBeNull();
    await expectError(await getTombstone(s), 404, 'not_found');
    // Nothing is left of the space: not gone, not found.
    const upgrade = await worker.fetch(
      new Request(`https://${HOST}${pathOf(s, '/ws')}`, { headers: { Upgrade: 'websocket' } }),
    );
    await expectError(upgrade, 404, 'not_found');
    // And the couple can be created again from nothing.
    const body = await createBody({ device: s.a, nonce: s.couple.nonce, ts: BigInt(clock) });
    expect((await postCreate(worker, body, '198.51.100.41')).status).toBe(201);
  });

  it('a live space and an unknown couple have no tombstone, and the read writes nothing', async () => {
    const s = await newScene();
    const before = await counters(s.stub);
    await expectError(await getTombstone(s), 404, 'not_found');
    const unknown = await coupleIdFor(new Uint8Array(32).fill(0x62));
    const couple: TestCouple = {
      nonce: new Uint8Array(32),
      coupleId: unknown,
      c: b64u(unknown),
      host: HOST,
    };
    await expectError(await getTombstone({ couple }), 404, 'not_found');
    expect((await counters(s.stub)).written).toBe(before.written);
    expect((await counters(env.SPACE.getByName(couple.c))).written).toBe(0);
    expect(await tableNames(env.SPACE.getByName(couple.c))).toEqual([]);
  });

  it('authenticated call to a tombstoned space is gone', async () => {
    // An unpaired space with a join in flight, so that every pairing route has something to refuse.
    const s = await newScene(false);
    const { joinId, jt } = await startJoin(s);
    await approve(s, joinId);
    expect((await leave(s)).status).toBe(200);
    const before = await counters(s.stub);

    const j = (rest: string) => `/joins/${joinId}${rest}`;
    const calls: Array<[string, () => Promise<Response>]> = [
      [
        'websocket upgrade',
        () =>
          worker.fetch(
            new Request(`https://${HOST}${pathOf(s, '/ws')}`, {
              headers: { Upgrade: 'websocket' },
            }),
          ),
      ],
      ['PUT invite', () => signed(s, 'PUT', '/invite')],
      [
        'POST joins',
        () =>
          jtFetch(
            worker,
            s.couple,
            'POST',
            pathOf(s, '/joins'),
            null,
            joinJson(jt, joinFieldsFor(s.b)),
          ),
      ],
      ['GET join status', () => jtFetch(worker, s.couple, 'GET', pathOf(s, j('')), jt)],
      ['DELETE welcome', () => jtFetch(worker, s.couple, 'DELETE', pathOf(s, j('/welcome')), jt)],
      ['POST decision', () => signed(s, 'POST', j('/decision'), { approve: false })],
      [
        'POST confirm',
        () =>
          jtFetch(worker, s.couple, 'POST', pathOf(s, j('/confirm')), jt, {
            confirm: b64u(new Uint8Array(32)),
          }),
      ],
      ['POST finalize', () => signed(s, 'POST', j('/finalize'))],
      ['POST abort', () => signed(s, 'POST', j('/abort'))],
      [
        'PUT push',
        () =>
          signed(s, 'PUT', '/devices/me/push', {
            platform: 'ios',
            token: 'ExponentPushToken[abc]',
            quiet: { enabled: false, start_utc_min: 0, end_utc_min: 0 },
          }),
      ],
      ['DELETE push', () => signed(s, 'DELETE', '/devices/me/push')],
      ['DELETE space', () => leave(s)],
      [
        'an unknown path',
        () =>
          signedFetch(
            worker,
            s.couple,
            s.a,
            'GET',
            pathOf(s, '/nothing-here'),
            new Uint8Array(),
            BigInt(clock),
          ),
      ],
      // The inviter's signature is valid at the relay's clock, but there is no key to check it
      // against any more, and it does not matter: the answer is the same for everybody.
      [
        'a bad signature',
        () =>
          worker.fetch(
            new Request(`https://${HOST}${pathOf(s, '/devices/me/push')}`, {
              method: 'DELETE',
              headers: { authorization: 'Buridan device=AAAA, ts=1, sig=AAAA' },
            }),
          ),
      ],
    ];
    for (const [label, call] of calls) {
      await expectGone(await buffered(await call()), label);
    }
    // All of it answered from memory.
    expect(await counters(s.stub)).toEqual(before);
    // The tombstone itself is still served.
    expect((await getTombstone(s)).status).toBe(200);
  });

  it('a partner who connects after the leave learns it from the tombstone and gone', async () => {
    const s = await newScene();
    expect((await leave(s)).status).toBe(200);
    const res = await worker.fetch(
      new Request(`https://${HOST}${pathOf(s, '/ws')}`, { headers: { Upgrade: 'websocket' } }),
    );
    await expectError(res, 410, 'gone');
    const tomb = await json(await getTombstone(s));
    expect(tomb.leave_sig).toBe(b64u(leaveSigFor(s.a, s.couple.coupleId, BigInt(NOW))));
  });
});

describe('expiries', () => {
  it('unpaired space deleted after 24 h and recreatable with the same nonce', async () => {
    const s = await newScene(false);
    const { socket } = await connect(worker, s.couple, s.a);
    expect(await alarmOf(s.stub)).toBe(NOW + HELLO_DEADLINE);

    clock = NOW + UNPAIRED_TTL - 1;
    await runDurableObjectAlarm(s.stub);
    expect(await tableNames(s.stub)).toContain('space');
    expect(await alarmOf(s.stub)).toBe(NOW + UNPAIRED_TTL);

    clock = NOW + UNPAIRED_TTL;
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    // Everything is gone, the tombstone table too: it is not a leave.
    expect(await tableNames(s.stub)).toEqual([]);
    expect(await alarmOf(s.stub)).toBeNull();
    await socket.waitClosed();
    await expectError(await getTombstone(s), 404, 'not_found');
    const upgrade = await worker.fetch(
      new Request(`https://${HOST}${pathOf(s, '/ws')}`, { headers: { Upgrade: 'websocket' } }),
    );
    await expectError(upgrade, 404, 'not_found');

    // The same nonce and key create the same couple again, with a fresh day.
    const body = await createBody({ device: s.a, nonce: s.couple.nonce, ts: BigInt(clock) });
    const again = await postCreate(worker, body, '198.51.100.42');
    expect(again.status).toBe(201);
    expect((await json(again)).unpaired_expires_at).toBe(String(clock + UNPAIRED_TTL));
    expect(await alarmOf(s.stub)).toBe(clock + UNPAIRED_TTL);
    const { ready } = await connect(worker, s.couple, s.a);
    expect(ready.head_seq).toBe('0');
  });

  it('an unpaired space past its day is recreated even if the alarm has not run yet', async () => {
    const s = await newScene(false);
    clock = NOW + UNPAIRED_TTL + 5_000;
    const body = await createBody({ device: s.a, nonce: s.couple.nonce, ts: BigInt(clock) });
    const res = await postCreate(worker, body, '198.51.100.43');
    expect(res.status).toBe(201);
    expect((await json(res)).unpaired_expires_at).toBe(String(clock + UNPAIRED_TTL));
    // A different key still cannot take the couple over.
    const thief = await makeDevice(77, 0);
    const stolen = await createBody({ device: thief, nonce: s.couple.nonce, ts: BigInt(clock) });
    await expectError(
      await buffered(await postCreate(worker, stolen, '198.51.100.44')),
      409,
      'exists',
    );
  });

  it('paired space deleted after 12 months of no activity and expires_at in ready counts down', async () => {
    const s = await newScene();
    // The unpaired deadline passes on a paired space: it is not deleted, and the alarm moves on
    // to the inactivity deadline (the space was last active when it was created).
    clock = NOW + UNPAIRED_TTL;
    await runDurableObjectAlarm(s.stub);
    expect(await tableNames(s.stub)).toContain('ops');
    expect(await alarmOf(s.stub)).toBe(NOW + INACTIVITY_TTL);

    // Activity moves the deadline. A put does not touch the alarm: it is left where it was and
    // corrects itself when it fires.
    clock = NOW + 10 * DAY;
    const first = await connect(worker, s.couple, s.a);
    expect(first.ready.expires_at).toBe(String(NOW + INACTIVITY_TTL));
    await putOp(first.socket, s, s.a, 1n);
    const rows = await sql(s.stub, 'SELECT last_activity FROM space');
    expect(rows[0]!.last_activity).toBe(clock);
    const expiresAt = clock + INACTIVITY_TTL;
    first.socket.close();
    clock = NOW + 10 * DAY + HELLO_DEADLINE;
    await runDurableObjectAlarm(s.stub);
    expect(await alarmOf(s.stub)).toBe(expiresAt);

    // ready counts down as time passes with no new activity.
    clock = NOW + 100 * DAY;
    const early = (await connect(worker, s.couple, s.b)).ready;
    clock = NOW + 200 * DAY;
    const late = (await connect(worker, s.couple, s.b)).ready;
    expect(early.expires_at).toBe(String(expiresAt));
    expect(late.expires_at).toBe(String(expiresAt));
    expect(Number(early.expires_at) - (NOW + 100 * DAY)).toBe(INACTIVITY_TTL - 90 * DAY);
    expect(Number(late.expires_at) - (NOW + 200 * DAY)).toBe(INACTIVITY_TTL - 190 * DAY);

    // An alarm set for the old deadline (it was armed before the activity) fires and sees the
    // later activity: it waits again and deletes nothing.
    await runInDurableObject(s.stub, (_i, state) => state.storage.setAlarm(NOW + INACTIVITY_TTL));
    clock = NOW + INACTIVITY_TTL;
    await runDurableObjectAlarm(s.stub);
    expect(await tableNames(s.stub)).toContain('ops');
    expect(await alarmOf(s.stub)).toBe(expiresAt);

    // The new one passes: everything is deleted, sockets close, and there is no tombstone.
    const open = (await connect(worker, s.couple, s.a, 0n)).socket;
    clock = expiresAt;
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    await open.waitClosed();
    expect(await tableNames(s.stub)).toEqual([]);
    expect(await alarmOf(s.stub)).toBeNull();
    await expectError(await getTombstone(s), 404, 'not_found');
    const upgrade = await worker.fetch(
      new Request(`https://${HOST}${pathOf(s, '/ws')}`, { headers: { Upgrade: 'websocket' } }),
    );
    await expectError(upgrade, 404, 'not_found');
  });

  it('an unused invite is deleted when it expires, and one with a join is kept', async () => {
    const s = await newScene(false);
    const jt = jtOf(s.seed);
    expect(
      (
        await signed(s, 'PUT', '/invite', {
          verifier: b64u(await verifierOfJt(jt)),
          kind: 1,
          expires_at: String(clock + 2 * MINUTE),
        })
      ).status,
    ).toBe(200);
    expect(await alarmOf(s.stub)).toBe(NOW + 2 * MINUTE);
    clock = NOW + 2 * MINUTE - 1;
    await runDurableObjectAlarm(s.stub);
    expect(await sql(s.stub, 'SELECT COUNT(*) AS n FROM invite')).toEqual([{ n: 1 }]);
    clock = NOW + 2 * MINUTE;
    await runDurableObjectAlarm(s.stub);
    expect(await sql(s.stub, 'SELECT COUNT(*) AS n FROM invite')).toEqual([{ n: 0 }]);
    expect(await alarmOf(s.stub)).toBe(NOW + UNPAIRED_TTL);

    // With a join, the invite is what the joiner's token is checked against, so it stays.
    const t = await newScene(false);
    await startJoin(t);
    clock = NOW + 2 * MINUTE;
    await runDurableObjectAlarm(t.stub);
    expect(await sql(t.stub, 'SELECT COUNT(*) AS n FROM invite')).toEqual([{ n: 1 }]);
  });

  it('finalize before the unpaired alarm keeps the space; the alarm first ends it', async () => {
    // A join that is open as the day ends: invite, join and approval just before the deadline.
    const setup = async (): Promise<{ s: Scene; joinId: string }> => {
      const s = await newScene(false);
      clock = NOW + UNPAIRED_TTL - MINUTE;
      const { joinId } = await startJoin(s);
      await approve(s, joinId);
      clock = NOW + UNPAIRED_TTL;
      return { s, joinId };
    };

    // Order 1: finalize, then the alarm. The space is paired, so the day's end means nothing.
    const first = await setup();
    expect((await signed(first.s, 'POST', `/joins/${first.joinId}/finalize`)).status).toBe(200);
    await runDurableObjectAlarm(first.s.stub);
    expect(await tableNames(first.s.stub)).toContain('devices');
    expect(await sql(first.s.stub, 'SELECT COUNT(*) AS n FROM devices')).toEqual([{ n: 2 }]);
    expect(await alarmOf(first.s.stub)).toBe(NOW + INACTIVITY_TTL);

    // Order 2: the alarm, then finalize. The space is gone, and the finalize finds nothing.
    clock = NOW;
    const second = await setup();
    await runDurableObjectAlarm(second.s.stub);
    expect(await tableNames(second.s.stub)).toEqual([]);
    const late = await signed(second.s, 'POST', `/joins/${second.joinId}/finalize`);
    await expectError(late, 404, 'not_found');
    expect(await tableNames(second.s.stub)).toEqual([]);
  });

  it('work that resumes after a leave writes nothing and does not throw', async () => {
    const s = await newScene();
    const deviceId = s.b.deviceId;
    expect((await leave(s)).status).toBe(200);
    // A push that was out with the provider when the leave happened comes back, and so does a
    // receipt check: the tables they would write to are gone.
    setPushSenderForTest({
      send: async (messages) => messages.map(() => ({ status: 'ok' as const, id: 'ticket-1' })),
      receipts: async () => new Map(),
    });
    await runInDurableObject(s.stub, async (instance) => {
      const space = instance as unknown as {
        sendPushes(targets: Array<{ deviceId: Uint8Array; token: string }>): Promise<void>;
        readReceipts(t: number): Promise<void>;
      };
      await space.sendPushes([{ deviceId, token: 'ExponentPushToken[abc]' }]);
      await space.readReceipts(clock);
    });
    expect(await tableNames(s.stub)).toEqual(['tombstone']);
    expect(await alarmOf(s.stub)).toBe(NOW + TOMBSTONE_TTL);
  });
});

describe('the alarm', () => {
  it('alarm always targets the earliest deadline', async () => {
    const s = await newScene(false);
    // Created: the day's end is the only deadline.
    expect(await alarmOf(s.stub)).toBe(NOW + UNPAIRED_TTL);

    // A new invite brings an earlier one.
    const jt = jtOf(s.seed);
    const invite = await signed(s, 'PUT', '/invite', {
      verifier: b64u(await verifierOfJt(jt)),
      kind: 1,
      expires_at: String(clock + 2 * MINUTE),
    });
    expect(invite.status).toBe(200);
    expect(await alarmOf(s.stub)).toBe(NOW + 2 * MINUTE);

    // A join ends the invite's deadline and brings its own, later one: the join's call points
    // the alarm at the earliest of what is left.
    const joined = await jtFetch(
      worker,
      s.couple,
      'POST',
      pathOf(s, '/joins'),
      null,
      joinJson(jt, joinFieldsFor(s.b)),
    );
    expect(joined.status).toBe(202);
    await joined.text();
    expect(await alarmOf(s.stub)).toBe(NOW + JOIN_TTL);

    // A socket that has not said hello brings an earlier one again.
    clock = NOW + MINUTE;
    const silent = await openSocket(worker, s.couple);
    await silent.readChallenge();
    expect(await alarmOf(s.stub)).toBe(NOW + MINUTE + HELLO_DEADLINE);

    // The hello deadline passes: the alarm moves on to the earliest of what is left. The invite
    // has a join now, so its expiry no longer counts and the join's does.
    clock = NOW + MINUTE + HELLO_DEADLINE;
    await runDurableObjectAlarm(s.stub);
    await silent.waitClosed();
    expect(await alarmOf(s.stub)).toBe(NOW + JOIN_TTL);

    // The join expires, and the day's end is next.
    clock = NOW + JOIN_TTL;
    await runDurableObjectAlarm(s.stub);
    expect(await sql(s.stub, 'SELECT status FROM joins')).toEqual([{ status: 'expired' }]);
    expect(await alarmOf(s.stub)).toBe(NOW + UNPAIRED_TTL);

    // The day ends: nothing is left to wait for.
    clock = NOW + UNPAIRED_TTL;
    await runDurableObjectAlarm(s.stub);
    expect(await alarmOf(s.stub)).toBeNull();
  });

  it('picks the earliest of expiries, quiet-hour flushes and receipt checks', async () => {
    const s = await newScene(false);
    const cases: Array<{ invite: number; flush: number; ticket: number; expected: number }> = [
      { invite: 5 * MINUTE, flush: 3 * 60 * MINUTE, ticket: 40 * MINUTE, expected: 5 * MINUTE },
      { invite: 9 * MINUTE, flush: 3 * 60 * MINUTE, ticket: 4 * MINUTE, expected: 4 * MINUTE },
      { invite: 9 * MINUTE, flush: 2 * MINUTE, ticket: 4 * MINUTE, expected: 2 * MINUTE },
      // Later than the day's end: the day's end is earliest.
      {
        invite: 30 * 60 * MINUTE,
        flush: 40 * 60 * MINUTE,
        ticket: 50 * 60 * MINUTE,
        expected: UNPAIRED_TTL,
      },
      {
        invite: 30 * 60 * MINUTE,
        flush: 40 * 60 * MINUTE,
        ticket: 3 * 60 * MINUTE,
        expected: 3 * 60 * MINUTE,
      },
    ];
    await sql(
      s.stub,
      `INSERT INTO invite (id, verifier, kind, expires_at) VALUES (1, ?, 1, 0)`,
      new Uint8Array(32),
    );
    await sql(
      s.stub,
      `INSERT INTO push (device_id, platform, token, pending, flush_at) VALUES (?, 'ios', 'ExponentPushToken[abc]', 1, 0)`,
      s.a.deviceId,
    );
    await sql(
      s.stub,
      `INSERT INTO push_tickets (ticket, device_id, token, created_at, due_at) VALUES ('t1', ?, 'ExponentPushToken[abc]', ?, 0)`,
      s.a.deviceId,
      NOW,
    );
    for (const c of cases) {
      await sql(s.stub, 'UPDATE invite SET expires_at = ? WHERE id = 1', NOW + c.invite);
      await sql(s.stub, 'UPDATE push SET flush_at = ?', NOW + c.flush);
      await sql(s.stub, 'UPDATE push_tickets SET due_at = ?', NOW + c.ticket);
      // Nothing is due at NOW, so the alarm only recomputes.
      expect(await runDurableObjectAlarm(s.stub)).toBe(true);
      expect(await alarmOf(s.stub), JSON.stringify(c)).toBe(NOW + c.expected);
    }
  });

  it('a tombstoned space has the end of its tombstone as its only deadline', async () => {
    const s = await newScene();
    clock = NOW + 5 * DAY;
    expect((await leave(s)).status).toBe(200);
    expect(await alarmOf(s.stub)).toBe(clock + TOMBSTONE_TTL);
    // An early alarm (here forced) changes nothing and waits again for the same moment.
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(await tableNames(s.stub)).toEqual(['tombstone']);
    expect(await alarmOf(s.stub)).toBe(clock + TOMBSTONE_TTL);
  });
});
