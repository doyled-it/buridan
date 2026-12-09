import { env, exports } from 'cloudflare:workers';
import { evictAllDurableObjects, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNow } from '../src/clock';
import {
  CATCHUP_BATCH_BYTES,
  CATCHUP_BATCH_OPS,
  CATCHUP_MIN_INTERVAL,
  ENV_MAX,
  OPS_BURST,
  OPS_PER_DAY,
  SPACE_QUOTA,
  UNPAIRED_QUOTA_BYTES,
  UNPAIRED_QUOTA_OPS,
} from '../src/limits';
import type { Space } from '../src/space';
import {
  NOW,
  type Frame,
  type TestDevice,
  type TestSocket,
  connect,
  createCouple,
  decodeB64u,
  makeDevice,
  makeOp,
  openSocket,
  seedDevice,
} from './client';
import { b64u, cat } from './fixtures';

beforeEach(() => setNow(() => NOW));
afterEach(() => setNow(null));

const worker = exports.default;
const DAY = 86_400_000;

// Each test uses its own couple (seed) so that objects never share state.
let nextSeed = 300;

async function newCouple() {
  const seed = nextSeed++;
  const a = await makeDevice(seed, 0);
  const couple = await createCouple(worker, a, seed);
  return { a, couple, stub: env.SPACE.getByName(couple.c) };
}

/** A couple with a second registered device and both phones connected. */
async function newPair() {
  const base = await newCouple();
  const b = await makeDevice(nextSeed++, 1);
  await seedDevice(base.stub, b);
  const sa = await connect(worker, base.couple, base.a);
  const sb = await connect(worker, base.couple, b);
  return { ...base, b, sa: sa.socket, sb: sb.socket };
}

/** Mark the space as paired (task 4 does this at finalize), lifting the unpaired quota. */
async function markPaired(stub: DurableObjectStub<Space>): Promise<void> {
  await runInDurableObject(stub, (_i, state) => {
    state.storage.sql.exec('UPDATE space SET paired_at = ? WHERE id = 1', NOW);
  });
}

async function setCounters(
  stub: DurableObjectStub<Space>,
  values: Record<string, number>,
): Promise<void> {
  await runInDurableObject(stub, (_i, state) => {
    for (const [name, value] of Object.entries(values)) {
      state.storage.sql.exec(
        'INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value',
        name,
        value,
      );
    }
  });
}

/**
 * Write `count` ops straight into the log for `device`, counters 1 to `count`, as if they had
 * been accepted, and bring the device's last counter and seq up to date.
 */
async function seedOps(
  stub: DurableObjectStub<Space>,
  device: TestDevice,
  count: number,
  size = 300,
  from = 1,
): Promise<void> {
  await runInDurableObject(stub, (_i, state) => {
    const filler = new Uint8Array(size);
    for (let n = from; n <= count; n++) {
      filler.fill(n & 0xff);
      state.storage.sql.exec(
        'INSERT INTO ops (seq, device_id, counter, env, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        n,
        device.deviceId,
        n,
        filler,
        size,
        NOW,
      );
    }
    state.storage.sql.exec(
      'UPDATE devices SET last_counter = ?, last_seq = ? WHERE slot = ?',
      count,
      count,
      device.slot,
    );
  });
}

async function counts(stub: DurableObjectStub<Space>) {
  return runInDurableObject(stub, (instance: Space) => ({
    written: instance.rowsWritten,
    read: instance.rowsRead,
  }));
}

async function sqlRows(
  stub: DurableObjectStub<Space>,
  query: string,
): Promise<Array<Record<string, unknown>>> {
  return runInDurableObject(stub, (_i, state) => state.storage.sql.exec(query).toArray());
}

/**
 * Put one op and return its ack or nack. `ops` broadcasts that arrive first (the other phone's
 * ops, or this phone's own earlier ones) are skipped.
 */
async function putOne(socket: TestSocket, id: string | number, op: Uint8Array): Promise<Frame> {
  socket.put(id, op);
  for (;;) {
    const frame = await socket.next();
    if (frame.t === 'ack' || frame.t === 'nack') return frame;
    if (frame.t !== 'ops') throw new Error(`unexpected frame ${JSON.stringify(frame)}`);
  }
}

describe('put', () => {
  it('put acks with increasing seq', async () => {
    const { a, b, couple, sa, sb } = await newPair();
    expect(await putOne(sa, 'p1', makeOp(a, couple, { counter: 1n }))).toEqual({
      t: 'ack',
      id: 'p1',
      seq: '1',
    });
    expect(await putOne(sa, 'p2', makeOp(a, couple, { counter: 2n }))).toEqual({
      t: 'ack',
      id: 'p2',
      seq: '2',
    });
    // The other device's ops share the one sequence; counters are per device.
    expect(await putOne(sb, 'p3', makeOp(b, couple, { counter: 1n }))).toEqual({
      t: 'ack',
      id: 'p3',
      seq: '3',
    });
    // A numeric id is echoed as sent.
    expect(await putOne(sa, 7, makeOp(a, couple, { counter: 3n }))).toEqual({
      t: 'ack',
      id: 7,
      seq: '4',
    });
    sa.close();
    sb.close();
  });

  it('identical resend returns original seq', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    const one = makeOp(a, couple, { counter: 1n });
    const two = makeOp(a, couple, { counter: 2n });
    expect(await putOne(sa, 'p1', one)).toMatchObject({ t: 'ack', seq: '1' });
    expect(await putOne(sa, 'p2', two)).toMatchObject({ t: 'ack', seq: '2' });
    await sb.settle();
    sb.frames.length = 0;

    const before = await counts(stub);
    expect(await putOne(sa, 'again', two)).toEqual({ t: 'ack', id: 'again', seq: '2' });
    const after = await counts(stub);
    // A resend stores nothing and tells nobody.
    expect(after.written).toBe(before.written);
    await sa.settle();
    await sb.settle();
    expect(sa.frames).toHaveLength(0);
    expect(sb.frames).toHaveLength(0);
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 2 }]);

    // The same counter with different bytes is not the same op.
    const other = makeOp(a, couple, { counter: 2n, fill: 0x11 });
    expect(await putOne(sa, 'liar', other)).toEqual({
      t: 'nack',
      id: 'liar',
      code: 'counter_gap',
      expected: '3',
    });
    // An older accepted counter is answered with expected > counter, which a phone reads as acked.
    expect(await putOne(sa, 'old', one)).toEqual({
      t: 'nack',
      id: 'old',
      code: 'counter_gap',
      expected: '3',
    });
    sa.close();
    sb.close();
  });

  it('a pipelined duplicate and a race between two sockets store one op', async () => {
    const { a, couple, stub } = await newCouple();
    const one = (await connect(worker, couple, a)).socket;
    const two = (await connect(worker, couple, a)).socket;
    const op = makeOp(a, couple, { counter: 1n });
    const rival = makeOp(a, couple, { counter: 1n, fill: 0x22 });
    one.put('x1', op);
    one.put('x2', op);
    two.put('y1', rival);
    await one.settle(300);
    const replies = [...one.frames, ...two.frames].filter((f) => f.t === 'ack' || f.t === 'nack');
    expect(replies).toHaveLength(3);
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 1 }]);
    // Whoever lost the race got a counter_gap; whoever won, and any resend of it, got seq 1.
    for (const reply of replies) {
      if (reply.t === 'ack') expect(reply.seq).toBe('1');
      else expect(reply).toMatchObject({ code: 'counter_gap', expected: '2' });
    }
    expect(replies.some((r) => r.t === 'ack')).toBe(true);
    // The op reached each socket once.
    for (const socket of [one, two]) {
      expect(socket.frames.filter((f) => f.t === 'ops')).toHaveLength(1);
    }
    one.close();
    two.close();
  });

  it('counter gap returns expected', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    expect(await putOne(sa, 'g0', makeOp(a, couple, { counter: 5n }))).toEqual({
      t: 'nack',
      id: 'g0',
      code: 'counter_gap',
      expected: '1',
    });
    expect(await putOne(sa, 'ok', makeOp(a, couple, { counter: 1n }))).toMatchObject({
      t: 'ack',
    });
    expect(await putOne(sa, 'g1', makeOp(a, couple, { counter: 3n }))).toEqual({
      t: 'nack',
      id: 'g1',
      code: 'counter_gap',
      expected: '2',
    });
    // The largest counter a u64 holds is a gap, not an overflow.
    expect(await putOne(sa, 'max', makeOp(a, couple, { counter: 0xffffffffffffffffn }))).toEqual({
      t: 'nack',
      id: 'max',
      code: 'counter_gap',
      expected: '2',
    });
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 1 }]);
    await sb.settle();
    sa.close();
    sb.close();
  });

  it('counter 0 is bad_request', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    expect(await putOne(sa, 'z', makeOp(a, couple, { counter: 0n }))).toEqual({
      t: 'nack',
      id: 'z',
      code: 'bad_request',
    });
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 0 }]);
    sa.close();
    sb.close();
  });

  it('wrong key_class and epoch are bad_request', async () => {
    const { a, couple, sa, sb } = await newPair();
    const bad = async (id: string, options: { keyClass?: number; epoch?: number }) =>
      putOne(sa, id, makeOp(a, couple, { counter: 1n, ...options }));
    for (const [id, options] of [
      ['kc', { keyClass: 1 }],
      ['ep0', { epoch: 0 }],
      ['ep2', { epoch: 2 }],
    ] as const) {
      expect(await bad(id, options)).toEqual({ t: 'nack', id, code: 'bad_request' });
    }
    // Unknown version and kind are not stored either.
    expect(await putOne(sa, 'v2', makeOp(a, couple, { counter: 1n, v: 2 }))).toMatchObject({
      code: 'bad_request',
    });
    expect(await putOne(sa, 'k2', makeOp(a, couple, { counter: 1n, kind: 2 }))).toMatchObject({
      code: 'bad_request',
    });
    // The counter was never consumed: counter 1 is still the next one.
    expect(await putOne(sa, 'ok', makeOp(a, couple, { counter: 1n }))).toMatchObject({
      t: 'ack',
      seq: '1',
    });
    sa.close();
    sb.close();
  });

  it('oversize is too_large', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    const big = makeOp(a, couple, { counter: 1n, total: ENV_MAX + 1 });
    expect(await putOne(sa, 'big', big)).toEqual({ t: 'nack', id: 'big', code: 'too_large' });
    // A frame too long to be a put at all is refused without parsing, and still names its id.
    sa.send(`{"t":"put","id":"huge","env":"${'A'.repeat(200_000)}"}`);
    expect(await sa.next()).toEqual({ t: 'nack', id: 'huge', code: 'too_large' });
    // Exactly ENV_MAX is accepted.
    const edge = makeOp(a, couple, { counter: 1n, total: ENV_MAX });
    expect(await putOne(sa, 'edge', edge)).toMatchObject({ t: 'ack', seq: '1' });
    expect(await sqlRows(stub, 'SELECT size FROM ops')).toEqual([{ size: ENV_MAX }]);
    sa.close();
    sb.close();
  });

  it('malformed puts are bad_request and change nothing', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    const good = makeOp(a, couple, { counter: 1n });
    const lyingLen = good.slice();
    new DataView(lyingLen.buffer).setUint32(47 + 24, 99999);
    const cases: Array<[string, Frame | string]> = [
      ['not json', 'put {'],
      ['array', '[1]'],
      ['no env', { t: 'put', id: 'n1' }],
      ['numeric env', { t: 'put', id: 'n2', env: 5 }],
      ['padded base64', { t: 'put', id: 'n3', env: `${b64u(good)}=` }],
      ['not base64', { t: 'put', id: 'n4', env: '!!!!' }],
      ['short', { t: 'put', id: 'n5', env: b64u(good.slice(0, 100)) }],
      ['lying LEN32', { t: 'put', id: 'n6', env: b64u(lyingLen) }],
      ['trailing byte', { t: 'put', id: 'n7', env: b64u(cat(good, Uint8Array.of(0))) }],
    ];
    for (const [, frame] of cases) {
      sa.send(frame);
      const nack = await sa.next();
      expect(nack.t).toBe('nack');
      expect(nack.code).toBe('bad_request');
    }
    // A put without a usable id is nacked without one.
    sa.send({ t: 'put', env: b64u(good) });
    expect(await sa.next()).toEqual({ t: 'nack', code: 'bad_request' });
    sa.send({ t: 'put', id: { x: 1 }, env: b64u(good) });
    expect(await sa.next()).toEqual({ t: 'nack', code: 'bad_request' });
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 0 }]);
    await sb.settle();
    expect(sb.frames).toHaveLength(0);
    sa.close();
    sb.close();
  });

  it('signed op from an unregistered device is refused', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    const stranger = await makeDevice(nextSeed++, 1);
    const before = await counts(stub);
    // A valid signature by a key the space does not know.
    expect(await putOne(sa, 's1', makeOp(stranger, couple, { counter: 1n }))).toEqual({
      t: 'nack',
      id: 's1',
      code: 'forbidden',
    });
    // A registered device's id with the stranger's signature.
    expect(await putOne(sa, 's2', makeOp(a, couple, { counter: 1n, signer: stranger }))).toEqual({
      t: 'nack',
      id: 's2',
      code: 'unauthenticated',
    });
    // A registered device's op with one ciphertext byte changed after signing.
    const tampered = makeOp(a, couple, { counter: 1n });
    tampered[47 + 24 + 4 + 10] = tampered[47 + 24 + 4 + 10]! ^ 1;
    expect(await putOne(sa, 's3', tampered)).toEqual({
      t: 'nack',
      id: 's3',
      code: 'unauthenticated',
    });
    expect((await counts(stub)).written).toBe(before.written);
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 0 }]);
    sa.close();
    sb.close();
  });

  it('op for another couple_id is refused', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    const other = await newCouple();
    // Validly signed by our own device, for somebody else's couple.
    const op = makeOp(a, couple, { counter: 1n, coupleId: other.couple.coupleId });
    expect(await putOne(sa, 'c1', op)).toEqual({ t: 'nack', id: 'c1', code: 'bad_request' });
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 0 }]);
    sa.close();
    sb.close();
  });

  it('a put from a socket that never said hello is not read', async () => {
    const { a, couple, stub } = await newCouple();
    const silent = await openSocket(worker, couple);
    await silent.readChallenge();
    silent.put('sneak', makeOp(a, couple, { counter: 1n }));
    expect(await silent.next()).toEqual({ error: 'unauthenticated' });
    expect((await silent.waitClosed()).code).toBe(1008);
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 0 }]);
  });
});

describe('rate and quota', () => {
  it('bucket exhaustion is rate_limited and survives hibernation (new instance)', async () => {
    const { a, couple, stub } = await newCouple();
    const { socket } = await connect(worker, couple, a);

    // Every put spends a token, a malformed one included (it still cost a message).
    for (let i = 0; i < OPS_BURST; i++) socket.send({ t: 'put', id: `g${i}`, env: 'AAAA' });
    for (let i = 0; i < OPS_BURST; i++) {
      expect(await socket.next()).toEqual({ t: 'nack', id: `g${i}`, code: 'bad_request' });
    }
    socket.send({ t: 'put', id: 'over', env: 'AAAA' });
    expect(await socket.next()).toEqual({
      t: 'nack',
      id: 'over',
      code: 'rate_limited',
      retry_after_ms: 500,
    });

    // The object is torn down and rebuilt; the socket and its bucket live on in the attachment.
    await runInDurableObject(stub, (instance: Space) => {
      (instance as unknown as Record<string, unknown>).marker = 'old instance';
    });
    await evictAllDurableObjects();
    const marker = await runInDurableObject(
      stub,
      (instance: Space) => (instance as unknown as Record<string, unknown>).marker,
    );
    expect(marker).toBeUndefined();

    socket.send({ t: 'put', id: 'after', env: 'AAAA' });
    expect(await socket.next()).toEqual({
      t: 'nack',
      id: 'after',
      code: 'rate_limited',
      retry_after_ms: 500,
    });

    // The bucket refills with time: two tokens a second.
    setNow(() => NOW + 1000);
    expect(await putOne(socket, 'later', makeOp(a, couple, { counter: 1n }))).toMatchObject({
      t: 'ack',
      seq: '1',
    });
    socket.close();
  });

  it('OPS_PER_DAY enforced', async () => {
    const { a, couple, stub } = await newCouple();
    await markPaired(stub);
    await seedOps(stub, a, 1);
    await setCounters(stub, {
      ops_day: Math.floor(NOW / DAY),
      ops_today: OPS_PER_DAY - 1,
      stored_bytes: 300,
    });
    const { socket } = await connect(worker, couple, a);
    expect(await putOne(socket, 'last', makeOp(a, couple, { counter: 2n }))).toMatchObject({
      t: 'ack',
      seq: '2',
    });
    expect(await putOne(socket, 'extra', makeOp(a, couple, { counter: 3n }))).toEqual({
      t: 'nack',
      id: 'extra',
      code: 'quota_full',
    });
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 2 }]);

    // The next UTC day starts a new count.
    setNow(() => NOW + DAY);
    expect(await putOne(socket, 'next', makeOp(a, couple, { counter: 3n }))).toMatchObject({
      t: 'ack',
      seq: '3',
    });
    expect(
      await sqlRows(stub, "SELECT name, value FROM counters WHERE name LIKE 'ops_%' ORDER BY name"),
    ).toEqual([
      { name: 'ops_day', value: Math.floor((NOW + DAY) / DAY) },
      { name: 'ops_today', value: 1 },
    ]);
    socket.close();
  });

  it('unpaired quota 20 ops enforced', async () => {
    const { a, couple, stub } = await newCouple();
    const { socket } = await connect(worker, couple, a);
    for (let n = 1; n <= UNPAIRED_QUOTA_OPS; n++) {
      const reply = await putOne(socket, `u${n}`, makeOp(a, couple, { counter: BigInt(n) }));
      expect(reply).toMatchObject({ t: 'ack', seq: String(n) });
    }
    expect(
      await putOne(socket, 'u21', makeOp(a, couple, { counter: BigInt(UNPAIRED_QUOTA_OPS + 1) })),
    ).toEqual({ t: 'nack', id: 'u21', code: 'quota_full' });
    expect(await sqlRows(stub, 'SELECT count(*) AS n FROM ops')).toEqual([{ n: 20 }]);

    // Pairing lifts it (task 4 sets paired_at at finalize).
    await markPaired(stub);
    expect(
      await putOne(socket, 'p21', makeOp(a, couple, { counter: BigInt(UNPAIRED_QUOTA_OPS + 1) })),
    ).toMatchObject({ t: 'ack', seq: '21' });
    socket.close();
  });

  it('unpaired quota 64 KiB enforced', async () => {
    const { a, couple } = await newCouple();
    const { socket } = await connect(worker, couple, a);
    const size = 20_000;
    const fits = Math.floor(UNPAIRED_QUOTA_BYTES / size);
    for (let n = 1; n <= fits; n++) {
      const reply = await putOne(
        socket,
        `b${n}`,
        makeOp(a, couple, { counter: BigInt(n), total: size }),
      );
      expect(reply).toMatchObject({ t: 'ack' });
    }
    expect(
      await putOne(socket, 'bx', makeOp(a, couple, { counter: BigInt(fits + 1), total: size })),
    ).toEqual({ t: 'nack', id: 'bx', code: 'quota_full' });
    // A smaller op that still fits under the byte limit goes in.
    const room = UNPAIRED_QUOTA_BYTES - fits * size;
    expect(room).toBeGreaterThan(200);
    expect(
      await putOne(socket, 'small', makeOp(a, couple, { counter: BigInt(fits + 1), total: room })),
    ).toMatchObject({ t: 'ack' });
    socket.close();
  });

  it('space quota enforced', async () => {
    const { a, couple, stub } = await newCouple();
    await markPaired(stub);
    const size = 395;
    await setCounters(stub, { stored_bytes: SPACE_QUOTA - 3 * size + 1 });
    const { socket } = await connect(worker, couple, a);
    for (let n = 1; n <= 2; n++) {
      const reply = await putOne(
        socket,
        `q${n}`,
        makeOp(a, couple, { counter: BigInt(n), total: size }),
      );
      expect(reply).toMatchObject({ t: 'ack' });
    }
    // One byte too many for the third op: refused, and the counter is not consumed.
    expect(await putOne(socket, 'q3', makeOp(a, couple, { counter: 3n, total: size }))).toEqual({
      t: 'nack',
      id: 'q3',
      code: 'quota_full',
    });
    // An op that exactly fills the space is the last that fits.
    expect(
      await putOne(socket, 'q3b', makeOp(a, couple, { counter: 3n, total: size - 1 })),
    ).toMatchObject({ t: 'ack', seq: '3' });
    expect(await putOne(socket, 'q4', makeOp(a, couple, { counter: 4n }))).toMatchObject({
      code: 'quota_full',
    });
    const [stored] = await sqlRows(stub, "SELECT value FROM counters WHERE name = 'stored_bytes'");
    expect(stored).toEqual({ value: SPACE_QUOTA });
    socket.close();
  });
});

describe('cost', () => {
  it('rows written per put equals the probe figure (4 with the index)', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    await markPaired(stub);
    // Warm up: the first put of a day also creates the counter rows.
    for (let n = 1; n <= 2; n++) {
      await putOne(sa, `w${n}`, makeOp(a, couple, { counter: BigInt(n) }));
    }
    const before = await counts(stub);
    await putOne(sa, 'measured', makeOp(a, couple, { counter: 3n }));
    const after = await counts(stub);
    // The ops row, the stored byte count, the day count and the device's last counter. No index.
    expect(after.written - before.written).toBe(4);
    sa.close();
    sb.close();
  });

  it('the counter check does not read the log (rowsRead flat at 5000 ops)', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    await markPaired(stub);
    for (let n = 1; n <= 2; n++) {
      await putOne(sa, `w${n}`, makeOp(a, couple, { counter: BigInt(n) }));
    }
    const small0 = await counts(stub);
    await putOne(sa, 'small', makeOp(a, couple, { counter: 3n }));
    const small1 = await counts(stub);
    const readAtSmallLog = small1.read - small0.read;
    expect(readAtSmallLog).toBeGreaterThan(0);

    await seedOps(stub, a, 4999, 300, 4);
    const big0 = await counts(stub);
    const reply = await putOne(sa, 'big', makeOp(a, couple, { counter: 5000n }));
    expect(reply).toMatchObject({ t: 'ack', seq: '5000' });
    const big1 = await counts(stub);
    // Thirteen rows at most, and exactly as many as with three ops in the log.
    expect(big1.read - big0.read).toBe(readAtSmallLog);
    expect(readAtSmallLog).toBeLessThan(15);
    expect(big1.written - big0.written).toBe(4);
    sa.close();
    sb.close();
  });

  it('last_activity is written at most once a day', async () => {
    const { a, couple, stub, sa, sb } = await newPair();
    await markPaired(stub);
    const activity = async () =>
      Number((await sqlRows(stub, 'SELECT last_activity FROM space'))[0]!.last_activity);
    expect(await activity()).toBe(NOW);

    for (let n = 1; n <= 3; n++) {
      await putOne(sa, `d${n}`, makeOp(a, couple, { counter: BigInt(n) }));
    }
    expect(await activity()).toBe(NOW);

    // The first put of the next day writes it once, with the day counter rollover.
    setNow(() => NOW + DAY);
    const before = await counts(stub);
    await putOne(sa, 'd4', makeOp(a, couple, { counter: 4n }));
    const rolled = await counts(stub);
    expect(await activity()).toBe(NOW + DAY);
    // ops row, stored bytes, ops_day, ops_today, device, last_activity
    expect(rolled.written - before.written).toBe(6);

    await putOne(sa, 'd5', makeOp(a, couple, { counter: 5n }));
    const steady = await counts(stub);
    expect(steady.written - rolled.written).toBe(4);
    sa.close();
    sb.close();
  });
});

describe('broadcast', () => {
  it('broadcast reaches the other device and the sender', async () => {
    const { a, couple, sa, sb } = await newPair();
    const silent = await openSocket(worker, couple);
    await silent.readChallenge();
    const op = makeOp(a, couple, { counter: 1n });
    sa.put('b1', op);
    expect(await sa.next()).toEqual({ t: 'ack', id: 'b1', seq: '1' });
    const items = [{ seq: '1', env: b64u(op) }];
    expect(await sa.next()).toEqual({ t: 'ops', items });
    expect(await sb.next()).toEqual({ t: 'ops', items });
    // A socket that has not said hello gets nothing.
    await silent.settle();
    expect(silent.frames).toHaveLength(0);
    // A refused put is not broadcast.
    sa.put('b2', makeOp(a, couple, { counter: 9n }));
    expect((await sa.next()).t).toBe('nack');
    await sb.settle();
    expect(sb.frames).toHaveLength(0);
    sa.close();
    sb.close();
    silent.close();
  });
});

describe('catch-up', () => {
  it('catch-up in batches then caught_up', async () => {
    const { a, couple, stub } = await newCouple();
    await seedOps(stub, a, 450);
    const b = await makeDevice(nextSeed++, 1);
    await seedDevice(stub, b);

    const first = await connect(worker, couple, a);
    expect(first.ready.head_seq).toBe('450');
    expect(first.ready.your_last_counter).toBe('450');
    expect(first.ops.map((f) => (f.items as unknown[]).length)).toEqual([200, 200, 50]);
    const all = first.ops.flatMap((f) => f.items as Array<{ seq: string; env: string }>);
    expect(all.map((i) => i.seq)).toEqual(Array.from({ length: 450 }, (_, i) => String(i + 1)));
    // The env is the stored bytes, base64url.
    expect(decodeB64u(all[6]!.env)).toEqual(new Uint8Array(300).fill(7));
    expect(first.caughtUp).toEqual({ t: 'caught_up', head_seq: '450' });
    first.socket.close();

    // `since` is the cursor: only what is after it comes.
    const mid = await connect(worker, couple, b, 300n);
    expect(mid.ops.map((f) => (f.items as unknown[]).length)).toEqual([150]);
    expect((mid.ops[0]!.items as Array<{ seq: string }>)[0]!.seq).toBe('301');
    expect(mid.caughtUp).toEqual({ t: 'caught_up', head_seq: '450' });
    mid.socket.close();

    // At the head, and past it (a relay that was rolled back), there is nothing but caught_up.
    const head = await connect(worker, couple, b, 450n);
    expect(head.ops).toEqual([]);
    expect(head.caughtUp).toEqual({ t: 'caught_up', head_seq: '450' });
    head.socket.close();
    const past = await connect(worker, couple, b, 9_000n);
    expect(past.ops).toEqual([]);
    expect(past.ready.head_seq).toBe('450');
    expect(past.caughtUp).toEqual({ t: 'caught_up', head_seq: '450' });
    past.socket.close();
  });

  it('a catch-up batch stays under the byte limit', async () => {
    const { a, couple, stub } = await newCouple();
    await seedOps(stub, a, 120, ENV_MAX);
    const { socket, ops, caughtUp } = await connect(worker, couple, a);
    // 120 maximum-size ops are well under 200 but far over 1 MiB: the bytes make the batches.
    expect(ops.length).toBeGreaterThan(1);
    const frames = socket.raw.filter((r) => r.startsWith('{"t":"ops"'));
    expect(frames).toHaveLength(ops.length);
    for (const frame of frames) expect(frame.length).toBeLessThanOrEqual(CATCHUP_BATCH_BYTES);
    for (const frame of ops) {
      expect((frame.items as unknown[]).length).toBeLessThanOrEqual(CATCHUP_BATCH_OPS);
    }
    const seqs = ops.flatMap((f) => (f.items as Array<{ seq: string }>).map((i) => i.seq));
    expect(seqs).toEqual(Array.from({ length: 120 }, (_, i) => String(i + 1)));
    expect(caughtUp).toEqual({ t: 'caught_up', head_seq: '120' });
    socket.close();
  });

  it('a second full catch-up within a minute is rate_limited', async () => {
    const { a, couple, stub } = await newCouple();
    await seedOps(stub, a, 450);
    const b = await makeDevice(nextSeed++, 1);
    await seedDevice(stub, b);

    const first = await connect(worker, couple, a);
    expect(first.caughtUp.head_seq).toBe('450');
    first.socket.close();

    const expectLimited = async (retry: number) => {
      const socket = await openSocket(worker, couple);
      await socket.readChallenge();
      await socket.hello(a, couple, { since: 0n });
      expect(await socket.next()).toEqual({ error: 'rate_limited', retry_after_ms: retry });
      expect((await socket.waitClosed()).code).toBe(1008);
    };
    await expectLimited(CATCHUP_MIN_INTERVAL);
    setNow(() => NOW + 20_000);
    await expectLimited(CATCHUP_MIN_INTERVAL - 20_000);
    // The refusals did not move the clock of the limit.
    setNow(() => NOW + CATCHUP_MIN_INTERVAL - 1);
    await expectLimited(1);

    // The other device has its own allowance; and a short catch-up is never counted.
    const other = await connect(worker, couple, b);
    expect(other.caughtUp.head_seq).toBe('450');
    other.socket.close();
    for (let i = 0; i < 3; i++) {
      const short = await connect(worker, couple, a, 300n);
      expect(short.ops.flatMap((f) => f.items as unknown[])).toHaveLength(150);
      short.socket.close();
    }

    // After the minute, the same device may replay again.
    setNow(() => NOW + CATCHUP_MIN_INTERVAL);
    const later = await connect(worker, couple, a);
    expect(later.caughtUp.head_seq).toBe('450');
    later.socket.close();
  });

  it('a device that fails hello cannot use up its own catch-up', async () => {
    const { a, couple, stub } = await newCouple();
    await seedOps(stub, a, 450);
    const forged = await openSocket(worker, couple);
    await forged.readChallenge();
    await forged.hello(a, couple, { since: 0n, sig: new Uint8Array(64) });
    expect((await forged.next()).error).toBe('unauthenticated');
    await forged.waitClosed();
    const real = await connect(worker, couple, a);
    expect(real.caughtUp.head_seq).toBe('450');
    real.socket.close();
  });

  it('live ops arrive after the catch-up of a reconnecting phone', async () => {
    const { a, couple, stub } = await newCouple();
    await seedOps(stub, a, 3);
    const writer = await connect(worker, couple, a, 3n);
    const reader = await connect(worker, couple, a, 1n);
    expect(reader.ops.flatMap((f) => f.items as Array<{ seq: string }>).map((i) => i.seq)).toEqual([
      '2',
      '3',
    ]);
    const op = makeOp(a, couple, { counter: 4n });
    writer.socket.put('live', op);
    expect(await writer.socket.next()).toMatchObject({ t: 'ack', seq: '4' });
    expect(await reader.socket.next()).toEqual({
      t: 'ops',
      items: [{ seq: '4', env: b64u(op) }],
    });
    writer.socket.close();
    reader.socket.close();
  });
});
