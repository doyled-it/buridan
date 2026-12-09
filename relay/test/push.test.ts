import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setNow } from '../src/clock';
import {
  HELLO_DEADLINE,
  HINT_MIN_INTERVAL,
  INACTIVITY_TTL,
  PUSH_BUDGET,
  PUSH_BUDGET_WINDOW,
  PUSH_RECEIPT_DELAY,
} from '../src/limits';
import {
  ExpoPushSender,
  inQuietRange,
  nextRangeEnd,
  pushMessage,
  setPushSenderForTest,
  type PushMessage,
  type PushReceipt,
  type PushSender,
} from '../src/push';
import { Space, type Attachment } from '../src/space';
import {
  NOW,
  type TestDevice,
  type TestSocket,
  connect,
  createCouple,
  jsonBytes,
  makeDevice,
  openSocket,
  seedDevice,
  signedFetch,
} from './client';

const worker = exports.default;
const DAY = 86_400_000;
const MINUTE = 60_000;

// NOW is 08:00 UTC (minute 480 of the day).
const QUIET_AROUND_NOW = { enabled: true, start_utc_min: 420, end_utc_min: 540 };
const NO_QUIET = { enabled: false, start_utc_min: 0, end_utc_min: 0 };
const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

let clock = NOW;

/** A PushSender that records what it was given and answers from a script. */
class FakePushSender implements PushSender {
  sent: PushMessage[][] = [];
  receiptCalls: string[][] = [];
  /** Receipts the "provider" will report, by ticket id. */
  receiptMap = new Map<string, PushReceipt>();
  /** The result of the next send, instead of one ok ticket per message. */
  nextSend: PushReceipt[] | null = null;
  failSend = false;
  failReceipts = false;
  private ticket = 0;

  async send(messages: PushMessage[]): Promise<PushReceipt[]> {
    this.sent.push(messages);
    if (this.failSend) throw new Error('provider down');
    const scripted = this.nextSend;
    this.nextSend = null;
    return scripted ?? messages.map(() => ({ status: 'ok', id: `ticket-${++this.ticket}` }));
  }

  async receipts(ids: string[]): Promise<Map<string, PushReceipt>> {
    this.receiptCalls.push(ids);
    if (this.failReceipts) throw new Error('provider down');
    const out = new Map<string, PushReceipt>();
    for (const id of ids) {
      const receipt = this.receiptMap.get(id);
      if (receipt) out.set(id, receipt);
    }
    return out;
  }

  /** Every message sent so far, in order. */
  get messages(): PushMessage[] {
    return this.sent.flat();
  }
}

let fake: FakePushSender;

beforeEach(() => {
  clock = NOW;
  setNow(() => clock);
  fake = new FakePushSender();
  setPushSenderForTest(fake);
});
afterEach(() => {
  setNow(null);
  setPushSenderForTest(null);
  vi.restoreAllMocks();
});

// Each test uses its own couple (seed) so that objects never share state.
let nextSeed = 700;

/** A couple with both devices registered; phone A is connected, phone B is not. */
async function newScene() {
  const seed = nextSeed++;
  const a = await makeDevice(seed, 0);
  const couple = await createCouple(worker, a, seed);
  const stub = env.SPACE.getByName(couple.c);
  const b = await makeDevice(nextSeed++, 1);
  await seedDevice(stub, b);
  const { socket: sa } = await connect(worker, couple, a);
  // The socket's hello deadline left an alarm 30 s ahead. Let it pass, so that the alarm a test
  // reads is the one its own work set.
  clock = NOW + HELLO_DEADLINE;
  await runDurableObjectAlarm(stub);
  clock = NOW;
  return { a, b, couple, stub, sa };
}

type Scene = Awaited<ReturnType<typeof newScene>>;

function pushPath(scene: Pick<Scene, 'couple'>): string {
  return `/v1/spaces/${scene.couple.c}/devices/me/push`;
}

function register(
  scene: Scene,
  device: TestDevice,
  token: string,
  quiet: Record<string, unknown> = NO_QUIET,
  over: Record<string, unknown> = {},
): Promise<Response> {
  return signedFetch(
    worker,
    scene.couple,
    device,
    'PUT',
    pushPath(scene),
    jsonBytes({ platform: 'ios', token, quiet, ...over }),
    BigInt(clock),
  );
}

async function sqlRows(
  stub: DurableObjectStub<Space>,
  query: string,
  ...bindings: Array<string | number>
): Promise<Array<Record<string, unknown>>> {
  return runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(query, ...bindings).toArray(),
  );
}

async function rowsWritten(stub: DurableObjectStub<Space>): Promise<number> {
  return runInDurableObject(stub, (instance: Space) => instance.rowsWritten);
}

/**
 * Run `fn` on a brand-new Space over the same storage and sockets, as the runtime builds one after
 * hibernation: nothing in memory carries over. (`evictAllDurableObjects` would do the same job,
 * but it waits for the test's own stubs to be garbage collected and so hangs at random.)
 */
async function onFreshInstance<T>(
  stub: DurableObjectStub<Space>,
  fn: (fresh: Space, sockets: WebSocket[]) => Promise<T>,
): Promise<T> {
  return runInDurableObject(stub, (_old, state) =>
    fn(new Space(state, env), state.getWebSockets()),
  );
}

/** The server side of a socket by what its attachment says. */
function findSocket(
  sockets: WebSocket[],
  test: (a: Extract<Attachment, { authed: true }>) => boolean,
) {
  const found = sockets.find((ws) => {
    const a = ws.deserializeAttachment() as Attachment | null;
    return a !== null && a.authed && test(a);
  });
  if (!found) throw new Error('no such socket');
  return found;
}

async function pushRow(stub: DurableObjectStub<Space>) {
  return (await sqlRows(stub, 'SELECT token, quiet_enabled, pending, flush_at FROM push'))[0];
}

/** Wait until the fake has been given `count` messages, or fail. */
async function waitForMessages(count: number): Promise<void> {
  const deadline = Date.now() + 2000;
  while (fake.messages.length < count) {
    if (Date.now() > deadline) throw new Error(`only ${fake.messages.length} of ${count} pushes`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Send a hint and wait for the relay to act on it: for a push, until it reached the sender. */
async function hint(socket: TestSocket, expectPush = false): Promise<void> {
  const before = fake.messages.length;
  socket.send({ t: 'hint' });
  if (expectPush) await waitForMessages(before + 1);
  else await socket.settle(60);
}

describe('push registration', () => {
  it('PUT stores the token and quiet range, DELETE removes them', async () => {
    const s = await newScene();
    const res = await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(
      await sqlRows(
        s.stub,
        'SELECT platform, token, quiet_enabled, quiet_start, quiet_end, pending FROM push',
      ),
    ).toEqual([
      {
        platform: 'ios',
        token: TOKEN_B,
        quiet_enabled: 1,
        quiet_start: 420,
        quiet_end: 540,
        pending: 0,
      },
    ]);

    // A new token and range replace the old ones for the same device.
    await register(s, s.b, TOKEN_A, NO_QUIET, { platform: 'android' });
    expect(await sqlRows(s.stub, 'SELECT platform, token, quiet_enabled FROM push')).toEqual([
      { platform: 'android', token: TOKEN_A, quiet_enabled: 0 },
    ]);

    const del = await signedFetch(
      worker,
      s.couple,
      s.b,
      'DELETE',
      pushPath(s),
      new Uint8Array(),
      BigInt(clock),
    );
    expect(del.status).toBe(200);
    expect(await sqlRows(s.stub, 'SELECT * FROM push')).toEqual([]);
    // Deleting again is the same answer.
    const again = await signedFetch(
      worker,
      s.couple,
      s.b,
      'DELETE',
      pushPath(s),
      new Uint8Array(),
      BigInt(clock + 1),
    );
    expect(again.status).toBe(200);
  });

  it('each device registers only its own token', async () => {
    const s = await newScene();
    expect((await register(s, s.a, TOKEN_A)).status).toBe(200);
    expect((await register(s, s.b, TOKEN_B)).status).toBe(200);
    const rows = await sqlRows(s.stub, 'SELECT token FROM push ORDER BY token');
    expect(rows).toEqual([{ token: TOKEN_A }, { token: TOKEN_B }]);
    await signedFetch(
      worker,
      s.couple,
      s.a,
      'DELETE',
      pushPath(s),
      new Uint8Array(),
      BigInt(clock),
    );
    expect(await sqlRows(s.stub, 'SELECT token FROM push')).toEqual([{ token: TOKEN_B }]);
  });

  it('a malformed registration is bad_request', async () => {
    const s = await newScene();
    const bad: Array<[string, Record<string, unknown>, Record<string, unknown>?]> = [
      ['unknown platform', {}, { platform: 'web' }],
      ['empty token', {}, { token: '' }],
      ['token not a string', {}, { token: 42 }],
      ['token with a space', {}, { token: 'a b' }],
      ['token too long', {}, { token: 'x'.repeat(300) }],
      ['no quiet', {}, { quiet: undefined }],
      ['enabled not a boolean', { enabled: 1, start_utc_min: 0, end_utc_min: 10 }],
      ['start out of range', { enabled: true, start_utc_min: 1440, end_utc_min: 10 }],
      ['end negative', { enabled: true, start_utc_min: 0, end_utc_min: -1 }],
      ['minute not an integer', { enabled: true, start_utc_min: 1.5, end_utc_min: 10 }],
      ['minute missing', { enabled: true, start_utc_min: 5 }],
    ];
    for (const [name, quiet, over] of bad) {
      const res = await register(s, s.b, TOKEN_B, quiet, over);
      expect(res.status, name).toBe(400);
      expect(await res.json(), name).toEqual({ error: 'bad_request' });
    }
    const notObject = await signedFetch(
      worker,
      s.couple,
      s.b,
      'PUT',
      pushPath(s),
      jsonBytes('[1]'),
      BigInt(clock),
    );
    expect(notObject.status).toBe(400);
    expect(await sqlRows(s.stub, 'SELECT * FROM push')).toEqual([]);
  });

  it('an unsigned, unregistered or stale call changes nothing', async () => {
    const s = await newScene();
    const stranger = await makeDevice(9001, 1);
    const body = jsonBytes({ platform: 'ios', token: TOKEN_B, quiet: NO_QUIET });
    const unsigned = await worker.fetch(
      new Request(`https://${s.couple.host}${pushPath(s)}`, {
        method: 'PUT',
        body: body.slice().buffer as ArrayBuffer,
      }),
    );
    expect(unsigned.status).toBe(401);
    const unknown = await signedFetch(
      worker,
      s.couple,
      stranger,
      'PUT',
      pushPath(s),
      body,
      BigInt(clock),
    );
    expect(unknown.status).toBe(401);
    const stale = await signedFetch(
      worker,
      s.couple,
      s.b,
      'PUT',
      pushPath(s),
      body,
      BigInt(clock - 301_000),
    );
    expect(stale.status).toBe(401);
    expect(await stale.json()).toMatchObject({ error: 'clock_skew' });
    const deleted = await worker.fetch(
      new Request(`https://${s.couple.host}${pushPath(s)}`, { method: 'DELETE' }),
    );
    expect(deleted.status).toBe(401);
    expect(await sqlRows(s.stub, 'SELECT * FROM push')).toEqual([]);
  });

  it('an unknown couple answers not_found and writes nothing', async () => {
    const seed = nextSeed++;
    const a = await makeDevice(seed, 0);
    const known = await createCouple(worker, a, seed);
    // The same couple id, but never created: take a path of a different couple.
    const ghost = { ...known, c: 'AAAAAAAAAAAAAAAAAAAAAA' };
    const res = await signedFetch(
      worker,
      ghost,
      a,
      'PUT',
      `/v1/spaces/${ghost.c}/devices/me/push`,
      jsonBytes({ platform: 'ios', token: TOKEN_A, quiet: NO_QUIET }),
      BigInt(clock),
    );
    expect(res.status).toBe(404);
    await runInDurableObject(env.SPACE.getByName(ghost.c), (space: Space, state) => {
      expect(space.rowsWritten).toBe(0);
      expect(
        state.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")
          .toArray(),
      ).toEqual([]);
    });
  });

  it('registering the same thing again writes nothing', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    const before = await rowsWritten(s.stub);
    clock += 1000;
    expect((await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW)).status).toBe(200);
    expect(await rowsWritten(s.stub)).toBe(before);
  });
});

describe('hint', () => {
  it('hint to a connected partner is forwarded and sends no push', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    const { socket: sb } = await connect(worker, s.couple, s.b);
    const before = await rowsWritten(s.stub);

    s.sa.send({ t: 'hint' });
    expect(await sb.next()).toEqual({ t: 'hint', ts: String(NOW) });
    await s.sa.settle();
    expect(fake.sent).toEqual([]);
    // The sender hears nothing back, and the live path writes no row.
    expect(s.sa.frames).toEqual([]);
    expect(await rowsWritten(s.stub)).toBe(before);
    sb.close();
  });

  it('hint to an offline partner sends one generic push', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    await s.sa.settle();
    expect(fake.sent).toEqual([
      [{ to: TOKEN_B, title: 'Buridan', body: 'Your move in Buridan', sound: 'default' }],
    ]);
    expect(s.sa.frames).toEqual([]);
  });

  it('a hint with nobody to tell does nothing', async () => {
    const s = await newScene();
    // Partner offline and without a token.
    await hint(s.sa);
    // An unpaired space has no partner at all.
    const seed = nextSeed++;
    const solo = await makeDevice(seed, 0);
    const couple = await createCouple(worker, solo, seed);
    const { socket } = await connect(worker, couple, solo);
    const before = await rowsWritten(env.SPACE.getByName(couple.c));
    await hint(socket);
    expect(fake.sent).toEqual([]);
    expect(await rowsWritten(env.SPACE.getByName(couple.c))).toBe(before);
    expect(await sqlRows(s.stub, 'SELECT * FROM counters WHERE name LIKE ?', 'push_%')).toEqual([]);
  });

  it('second hint within 5 s is dropped silently', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    clock = NOW + HINT_MIN_INTERVAL - 1;
    await hint(s.sa);
    expect(fake.messages).toHaveLength(1);
    expect(s.sa.frames).toEqual([]);
    clock = NOW + HINT_MIN_INTERVAL;
    await hint(s.sa, true);
    expect(fake.messages).toHaveLength(2);
  });

  it('second hint within 5 s is dropped silently for a connected partner too', async () => {
    const s = await newScene();
    const { socket: sb } = await connect(worker, s.couple, s.b);
    s.sa.send({ t: 'hint' });
    expect(await sb.next()).toEqual({ t: 'hint', ts: String(NOW) });
    clock = NOW + HINT_MIN_INTERVAL - 1;
    s.sa.send({ t: 'hint' });
    await sb.settle();
    expect(sb.frames).toEqual([]);
    clock = NOW + HINT_MIN_INTERVAL;
    s.sa.send({ t: 'hint' });
    expect(await sb.next()).toEqual({ t: 'hint', ts: String(NOW + HINT_MIN_INTERVAL) });
    sb.close();
  });

  it('the hint interval of a phone survives a reconnect and a new instance', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    // A fresh socket has a fresh attachment: only the stored interval can stop this hint.
    const { socket: again } = await connect(worker, s.couple, s.a);
    clock = NOW + 1000;
    await hint(again);
    expect(fake.messages).toHaveLength(1);

    // So does a new instance, handed a third socket that never sent a hint.
    const { socket: third } = await connect(worker, s.couple, s.a);
    clock = NOW + 2000;
    await onFreshInstance(s.stub, async (fresh, sockets) => {
      const ws = findSocket(sockets, (a) => a.lastHint === undefined);
      await fresh.webSocketMessage(ws, JSON.stringify({ t: 'hint' }));
      expect(fresh.rowsWritten).toBe(0);
    });
    expect(fake.messages).toHaveLength(1);

    // The dropped hint still counted for its socket, so this one is 5 s after that.
    clock = NOW + 2000 + HINT_MIN_INTERVAL;
    await hint(third, true);
    expect(fake.messages).toHaveLength(2);
  });

  it('31st push in 24 h is dropped', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    for (let i = 0; i < PUSH_BUDGET; i++) {
      clock = NOW + i * HINT_MIN_INTERVAL;
      await hint(s.sa, true);
    }
    expect(fake.messages).toHaveLength(PUSH_BUDGET);

    clock = NOW + PUSH_BUDGET * HINT_MIN_INTERVAL;
    await hint(s.sa);
    expect(fake.messages).toHaveLength(PUSH_BUDGET);
    expect(s.sa.frames).toEqual([]);

    // The window opened at the first push and closes 24 h later.
    clock = NOW + PUSH_BUDGET_WINDOW - HINT_MIN_INTERVAL;
    await hint(s.sa);
    expect(fake.messages).toHaveLength(PUSH_BUDGET);
    clock = NOW + PUSH_BUDGET_WINDOW;
    await hint(s.sa, true);
    expect(fake.messages).toHaveLength(PUSH_BUDGET + 1);
  });

  it('quiet range holds a push and sends one at the end', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    await hint(s.sa);
    expect(fake.sent).toEqual([]);
    const end = NOW + 60 * MINUTE;
    expect(await pushRow(s.stub)).toMatchObject({ pending: 1, flush_at: end });
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(end);

    // More hints inside the range add nothing: one pending flag, and no row is written for them.
    const before = await rowsWritten(s.stub);
    clock = NOW + 10 * MINUTE;
    await hint(s.sa);
    clock = NOW + 20 * MINUTE;
    await hint(s.sa);
    expect(await rowsWritten(s.stub)).toBe(before);
    expect(fake.sent).toEqual([]);

    // One minute early the alarm sends nothing.
    clock = end - 1;
    await runDurableObjectAlarm(s.stub);
    expect(fake.sent).toEqual([]);

    clock = end;
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(fake.sent).toEqual([
      [{ to: TOKEN_B, title: 'Buridan', body: 'Your move in Buridan', sound: 'default' }],
    ]);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });
    // The flush spent one push of the budget.
    expect(await sqlRows(s.stub, "SELECT value FROM counters WHERE name = 'push_count'")).toEqual([
      { value: 1 },
    ]);

    // Outside the range a hint pushes at once.
    clock = end + HINT_MIN_INTERVAL;
    await hint(s.sa, true);
    expect(fake.messages).toHaveLength(2);
  });

  it('a range that wraps midnight holds a push until its end', async () => {
    const s = await newScene();
    // 23:00 to 01:00; the clock is 23:30.
    clock = NOW + 15 * 60 * MINUTE + 30 * MINUTE;
    await register(s, s.b, TOKEN_B, { enabled: true, start_utc_min: 1380, end_utc_min: 60 });
    await hint(s.sa);
    expect(fake.sent).toEqual([]);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 1, flush_at: NOW + 17 * 60 * MINUTE });
  });

  it('a held push is dropped when the budget is spent by the end of the range', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    await hint(s.sa);
    const end = NOW + 60 * MINUTE;
    await runInDurableObject(s.stub, (_i, state) => {
      state.storage.sql.exec("INSERT INTO counters (name, value) VALUES ('push_window', ?)", NOW);
      state.storage.sql.exec(
        "INSERT INTO counters (name, value) VALUES ('push_count', ?)",
        PUSH_BUDGET,
      );
    });
    clock = end;
    await runDurableObjectAlarm(s.stub);
    expect(fake.sent).toEqual([]);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });
  });

  it('a held push is not sent to a phone that is connected at the end of the range', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    await hint(s.sa);
    const { socket: sb } = await connect(worker, s.couple, s.b);
    clock = NOW + 60 * MINUTE;
    await runDurableObjectAlarm(s.stub);
    expect(fake.sent).toEqual([]);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });
    sb.close();
  });

  it('a new quiet range moves the pending flush', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    await hint(s.sa);

    // The range now ends an hour later.
    clock = NOW + 1000;
    await register(s, s.b, TOKEN_B, { enabled: true, start_utc_min: 420, end_utc_min: 600 });
    expect(await pushRow(s.stub)).toMatchObject({ pending: 1, flush_at: NOW + 120 * MINUTE });

    // Quiet hours switched off: the held push is due now.
    clock = NOW + 2000;
    await register(s, s.b, TOKEN_B, NO_QUIET);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 1, flush_at: clock });
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(fake.messages).toHaveLength(1);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });
  });

  it('budget and pending flag survive a new instance', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B, QUIET_AROUND_NOW);
    await hint(s.sa);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 1 });
    const hintFrame = JSON.stringify({ t: 'hint' });

    // A new instance still holds the flag: a hint adds nothing, and its alarm flushes the push.
    await onFreshInstance(s.stub, async (fresh, sockets) => {
      const ws = findSocket(sockets, () => true);
      clock = NOW + 10 * MINUTE;
      await fresh.webSocketMessage(ws, hintFrame);
      expect(fresh.rowsWritten).toBe(0);
      expect(fake.sent).toEqual([]);
      clock = NOW + 60 * MINUTE;
      await fresh.alarm();
      expect(fake.messages).toHaveLength(1);
    });
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });
    expect(await sqlRows(s.stub, "SELECT value FROM counters WHERE name = 'push_count'")).toEqual([
      { value: 1 },
    ]);

    // The spent budget is read back by the next new instance.
    await runInDurableObject(s.stub, (_i, state) => {
      state.storage.sql.exec(
        "UPDATE counters SET value = ? WHERE name = 'push_count'",
        PUSH_BUDGET,
      );
    });
    await onFreshInstance(s.stub, async (fresh, sockets) => {
      const ws = findSocket(sockets, () => true);
      clock += 10 * MINUTE;
      await fresh.webSocketMessage(ws, hintFrame);
      expect(fresh.rowsWritten).toBe(0);
    });
    expect(fake.messages).toHaveLength(1);
  });

  it('a hint rejected by the budget writes zero rows', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await runInDurableObject(s.stub, (_i, state) => {
      state.storage.sql.exec("INSERT INTO counters (name, value) VALUES ('push_window', ?)", NOW);
      state.storage.sql.exec(
        "INSERT INTO counters (name, value) VALUES ('push_count', ?)",
        PUSH_BUDGET,
      );
    });
    const before = await rowsWritten(s.stub);
    await hint(s.sa);
    clock = NOW + 10_000;
    await hint(s.sa);
    expect(fake.sent).toEqual([]);
    expect(await rowsWritten(s.stub)).toBe(before);
    // Neither an interval row nor a pending flag appeared.
    expect(
      await sqlRows(s.stub, "SELECT name FROM counters WHERE name LIKE 'last_hint:%'"),
    ).toEqual([]);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });

    // The same holds in quiet hours: the hint is not even held.
    await register(s, s.b, TOKEN_B, { enabled: true, start_utc_min: 0, end_utc_min: 1439 });
    const held = await rowsWritten(s.stub);
    clock = NOW + 20_000;
    await hint(s.sa);
    expect(await rowsWritten(s.stub)).toBe(held);
    expect(await pushRow(s.stub)).toMatchObject({ pending: 0 });
  });

  it('a hint from an unauthenticated socket is refused and sends nothing', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    const raw = await openSocket(worker, s.couple);
    await raw.readChallenge();
    raw.send({ t: 'hint' });
    const frame = await raw.next();
    expect(frame).toEqual({ error: 'unauthenticated' });
    expect(fake.sent).toEqual([]);
  });
});

describe('receipts and failures', () => {
  it('DeviceNotRegistered removes the token', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    // One ticket row waits, and the alarm is set for the receipt check.
    expect(await sqlRows(s.stub, 'SELECT ticket, token, due_at FROM push_tickets')).toEqual([
      { ticket: 'ticket-1', token: TOKEN_B, due_at: NOW + PUSH_RECEIPT_DELAY },
    ]);
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + PUSH_RECEIPT_DELAY,
    );

    fake.receiptMap.set('ticket-1', { status: 'error', error: 'DeviceNotRegistered' });
    // Not due yet: nothing is asked.
    clock = NOW + PUSH_RECEIPT_DELAY - 1;
    await runDurableObjectAlarm(s.stub);
    expect(fake.receiptCalls).toEqual([]);
    expect(await sqlRows(s.stub, 'SELECT token FROM push')).toEqual([{ token: TOKEN_B }]);

    clock = NOW + PUSH_RECEIPT_DELAY;
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(fake.receiptCalls).toEqual([['ticket-1']]);
    expect(await sqlRows(s.stub, 'SELECT * FROM push')).toEqual([]);
    expect(await sqlRows(s.stub, 'SELECT * FROM push_tickets')).toEqual([]);
    // Only the end of a year of inactivity is left to wait for, and a later hint has no token to
    // push to.
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + INACTIVITY_TTL,
    );
    clock += HINT_MIN_INTERVAL;
    await hint(s.sa);
    expect(fake.messages).toHaveLength(1);
  });

  it('DeviceNotRegistered in the send answer removes the token at once', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    fake.nextSend = [{ status: 'error', error: 'DeviceNotRegistered' }];
    await hint(s.sa, true);
    await s.sa.settle();
    expect(await sqlRows(s.stub, 'SELECT * FROM push')).toEqual([]);
    expect(await sqlRows(s.stub, 'SELECT * FROM push_tickets')).toEqual([]);
  });

  it('an ok receipt or another error keeps the token and drops the ticket', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    clock = NOW + HINT_MIN_INTERVAL;
    await hint(s.sa, true);
    fake.receiptMap.set('ticket-1', { status: 'ok', id: 'ticket-1' });
    fake.receiptMap.set('ticket-2', { status: 'error', error: 'MessageRateExceeded' });
    clock = NOW + PUSH_RECEIPT_DELAY + HINT_MIN_INTERVAL;
    await runDurableObjectAlarm(s.stub);
    expect(await sqlRows(s.stub, 'SELECT token FROM push')).toEqual([{ token: TOKEN_B }]);
    expect(await sqlRows(s.stub, 'SELECT * FROM push_tickets')).toEqual([]);
  });

  it('a receipt for a replaced token does not delete the new one', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    await register(s, s.b, TOKEN_A);
    fake.receiptMap.set('ticket-1', { status: 'error', error: 'DeviceNotRegistered' });
    clock = NOW + PUSH_RECEIPT_DELAY;
    await runDurableObjectAlarm(s.stub);
    expect(await sqlRows(s.stub, 'SELECT token FROM push')).toEqual([{ token: TOKEN_A }]);
  });

  it('a receipt that is not ready yet is asked for again later, then given up', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    await hint(s.sa, true);
    clock = NOW + PUSH_RECEIPT_DELAY;
    await runDurableObjectAlarm(s.stub);
    expect(fake.receiptCalls).toHaveLength(1);
    expect(await sqlRows(s.stub, 'SELECT due_at FROM push_tickets')).toEqual([
      { due_at: clock + PUSH_RECEIPT_DELAY },
    ]);
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(
      clock + PUSH_RECEIPT_DELAY,
    );

    // The provider is down: the ticket waits, the alarm does not throw.
    fake.failReceipts = true;
    clock += PUSH_RECEIPT_DELAY;
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(await sqlRows(s.stub, 'SELECT ticket FROM push_tickets')).toHaveLength(1);

    // A day after the send the provider has forgotten it.
    fake.failReceipts = false;
    clock = NOW + DAY;
    await runDurableObjectAlarm(s.stub);
    expect(await sqlRows(s.stub, 'SELECT * FROM push_tickets')).toEqual([]);
    expect(await sqlRows(s.stub, 'SELECT token FROM push')).toEqual([{ token: TOKEN_B }]);
  });

  it('a failing sender does not break the hint and no token reaches a log', async () => {
    const s = await newScene();
    await register(s, s.b, TOKEN_B);
    const logged: unknown[][] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    fake.failSend = true;
    s.sa.send({ t: 'hint' });
    await waitForMessages(1);
    await s.sa.settle();
    expect(s.sa.frames).toEqual([]);
    // The budget was spent before the send, so a broken provider cannot be hammered.
    expect(await sqlRows(s.stub, "SELECT value FROM counters WHERE name = 'push_count'")).toEqual([
      { value: 1 },
    ]);
    // And no token is logged by the receipt path either.
    fake.failSend = false;
    clock = NOW + HINT_MIN_INTERVAL;
    await hint(s.sa, true);
    fake.failReceipts = true;
    clock = NOW + PUSH_RECEIPT_DELAY + HINT_MIN_INTERVAL;
    await runDurableObjectAlarm(s.stub);
    expect(JSON.stringify(logged)).not.toContain(TOKEN_B);
    expect(JSON.stringify(logged)).not.toContain('ExponentPushToken');
  });
});

describe('quiet range arithmetic', () => {
  it('inQuietRange covers plain, wrapping and empty ranges', () => {
    // 07:00 to 09:00
    expect(inQuietRange(420, 420, 540)).toBe(true);
    expect(inQuietRange(539, 420, 540)).toBe(true);
    expect(inQuietRange(540, 420, 540)).toBe(false);
    expect(inQuietRange(419, 420, 540)).toBe(false);
    // 23:00 to 01:00
    expect(inQuietRange(1380, 1380, 60)).toBe(true);
    expect(inQuietRange(1439, 1380, 60)).toBe(true);
    expect(inQuietRange(0, 1380, 60)).toBe(true);
    expect(inQuietRange(59, 1380, 60)).toBe(true);
    expect(inQuietRange(60, 1380, 60)).toBe(false);
    expect(inQuietRange(700, 1380, 60)).toBe(false);
    // start equals end: no time is quiet
    expect(inQuietRange(0, 300, 300)).toBe(false);
    expect(inQuietRange(300, 300, 300)).toBe(false);
  });

  it('nextRangeEnd is the next time the clock reads the end minute', () => {
    const day = 20833 * DAY;
    expect(nextRangeEnd(day + 30 * MINUTE, 60)).toBe(day + 60 * MINUTE);
    expect(nextRangeEnd(day + 23 * 60 * MINUTE + 30 * MINUTE, 60)).toBe(day + DAY + 60 * MINUTE);
    // Exactly at the end minute, the next end is a day away.
    expect(nextRangeEnd(day + 60 * MINUTE, 60)).toBe(day + DAY + 60 * MINUTE);
  });
});

describe('Expo push sender', () => {
  function mockFetch(answers: Array<{ status?: number; body: unknown }>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      const answer = answers.shift();
      if (!answer) throw new Error('no answer scripted');
      return new Response(JSON.stringify(answer.body), {
        status: answer.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    return { calls, fetchFn: fetchFn as unknown as typeof fetch };
  }

  it('Expo implementation sends the right body to a mocked fetch', async () => {
    const { calls, fetchFn } = mockFetch([
      {
        body: {
          data: [
            { status: 'ok', id: 'abc' },
            { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
            { status: 'error', message: 'y' },
          ],
        },
      },
    ]);
    const sender = new ExpoPushSender(fetchFn);
    const messages = [pushMessage(TOKEN_A), pushMessage(TOKEN_B), pushMessage('t3')];
    const out = await sender.send(messages);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://exp.host/--/api/v2/push/send');
    expect(calls[0]!.init.method).toBe('POST');
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.get('authorization')).toBeNull();
    // Exactly the generic message: a token, fixed text, nothing from the space.
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual([
      { to: TOKEN_A, title: 'Buridan', body: 'Your move in Buridan', sound: 'default' },
      { to: TOKEN_B, title: 'Buridan', body: 'Your move in Buridan', sound: 'default' },
      { to: 't3', title: 'Buridan', body: 'Your move in Buridan', sound: 'default' },
    ]);
    expect(out).toEqual([
      { status: 'ok', id: 'abc' },
      { status: 'error', error: 'DeviceNotRegistered' },
      { status: 'error', error: 'unknown' },
    ]);
  });

  it('Expo implementation reads receipts from the receipts endpoint', async () => {
    const { calls, fetchFn } = mockFetch([
      {
        body: {
          data: {
            one: { status: 'ok' },
            two: { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } },
          },
        },
      },
    ]);
    const sender = new ExpoPushSender(fetchFn);
    const out = await sender.receipts(['one', 'two', 'three']);
    expect(calls[0]!.url).toBe('https://exp.host/--/api/v2/push/getReceipts');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ ids: ['one', 'two', 'three'] });
    expect([...out.entries()]).toEqual([
      ['one', { status: 'ok', id: 'one' }],
      ['two', { status: 'error', error: 'DeviceNotRegistered' }],
    ]);
  });

  it('Expo implementation rejects a failed or malformed answer without echoing it', async () => {
    const down = new ExpoPushSender(mockFetch([{ status: 503, body: { x: 1 } }]).fetchFn);
    await expect(down.send([pushMessage(TOKEN_A)])).rejects.toThrow(/503/);

    const short = new ExpoPushSender(mockFetch([{ body: { data: [] } }]).fetchFn);
    await expect(short.send([pushMessage(TOKEN_A)])).rejects.toThrow();

    const junk = new ExpoPushSender(mockFetch([{ body: 'nope' }]).fetchFn);
    await expect(junk.send([pushMessage(TOKEN_A)])).rejects.toThrow();

    const badReceipts = new ExpoPushSender(mockFetch([{ body: { data: [1] } }]).fetchFn);
    await expect(badReceipts.receipts(['a'])).rejects.toThrow();

    // An empty batch is not sent at all.
    const none = mockFetch([]);
    expect(await new ExpoPushSender(none.fetchFn).send([])).toEqual([]);
    expect((await new ExpoPushSender(none.fetchFn).receipts([])).size).toBe(0);
    expect(none.calls).toEqual([]);
  });
});
