import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNow } from '../src/clock';
import {
  HELLO_DEADLINE,
  JOIN_TTL,
  NAME_CT_MAX,
  UNPAIRED_QUOTA_BYTES,
  UNPAIRED_TTL,
  WELCOME_MAX,
} from '../src/limits';
import type { Space } from '../src/space';
import {
  NOW,
  type JoinFields,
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
import { authHeader, b64u, cat, toHex, u8 } from './fixtures';

const worker = exports.default;

let clock = NOW;
beforeEach(() => {
  clock = NOW;
  setNow(() => clock);
});
afterEach(() => setNow(null));

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/**
 * Read the whole body, so no request stays open (an unread body can keep a request open).
 */
async function buffered(res: Response): Promise<Response> {
  return new Response(await res.text(), { status: res.status, headers: res.headers });
}

/** The error code of a response, or 'ok' for a 2xx. */
async function outcome(res: Response): Promise<string> {
  if (res.ok) return 'ok';
  return String((await json(res)).error);
}

const WELCOME = new Uint8Array(2600).fill(0x77);
const WELCOME_SIG = new Uint8Array(64).fill(0x33);
const CONFIRM = new Uint8Array(32).fill(0x44);

let nextSeed = 700;

/** One couple heading for pairing: the inviter A (slot 0), the joiner B (slot 1) and their calls. */
class Scene {
  joinId = '';

  constructor(
    readonly a: TestDevice,
    readonly b: TestDevice,
    readonly couple: TestCouple,
    readonly stub: DurableObjectStub<Space>,
    readonly jt: Uint8Array,
    readonly verifier: Uint8Array,
    readonly fields: JoinFields,
  ) {}

  static async make(): Promise<Scene> {
    const seed = nextSeed++;
    const a = await makeDevice(seed, 0);
    const b = await makeDevice(seed + 5000, 1);
    const couple = await createCouple(worker, a, seed);
    const jt = jtOf(seed);
    return new Scene(
      a,
      b,
      couple,
      env.SPACE.getByName(couple.c),
      jt,
      await verifierOfJt(jt),
      joinFieldsFor(b),
    );
  }

  /** A third phone in slot 1, for a rival join. */
  async rival(): Promise<TestDevice> {
    return makeDevice(nextSeed + 9040, 1);
  }

  p(rest: string): string {
    return `/v1/spaces/${this.couple.c}${rest}`;
  }

  /** An inviter-side call, signed per SIG_HTTP at the test clock. */
  async signed(
    method: string,
    rest: string,
    body?: unknown,
    o: { device?: TestDevice; ts?: bigint } = {},
  ): Promise<Response> {
    const bytes = body === undefined ? new Uint8Array() : jsonBytes(body);
    return buffered(
      await signedFetch(
        worker,
        this.couple,
        o.device ?? this.a,
        method,
        this.p(rest),
        bytes,
        o.ts ?? BigInt(clock),
      ),
    );
  }

  invite(
    o: {
      verifier?: Uint8Array;
      body?: unknown;
      device?: TestDevice;
      ts?: bigint;
      expiresAt?: number;
    } = {},
  ): Promise<Response> {
    const body = o.body ?? {
      verifier: b64u(o.verifier ?? this.verifier),
      kind: 1,
      expires_at: String(o.expiresAt ?? clock + 120_000),
    };
    return this.signed('PUT', '/invite', body, o);
  }

  async join(
    o: { jt?: Uint8Array; fields?: JoinFields; over?: Record<string, unknown> } = {},
  ): Promise<Response> {
    return buffered(
      await worker.fetch(
        new Request(`https://${this.couple.host}${this.p('/joins')}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: joinJson(o.jt ?? this.jt, o.fields ?? this.fields, o.over),
        }),
      ),
    );
  }

  /** Invite, then a join; remembers the join id. */
  async start(): Promise<void> {
    expect((await this.invite()).status).toBe(200);
    const res = await this.join();
    expect(res.status).toBe(202);
    this.joinId = String((await json(res)).join_id);
  }

  async status(jt: Uint8Array | null = this.jt, id = this.joinId): Promise<Response> {
    return buffered(await jtFetch(worker, this.couple, 'GET', this.p(`/joins/${id}`), jt));
  }

  /** The join's status as the joiner reads it, or 'none' when the relay has no such join. */
  async statusName(): Promise<string> {
    const res = await this.status();
    return res.status === 200 ? String((await json(res)).status) : 'none';
  }

  decision(body: unknown, o: { device?: TestDevice; id?: string } = {}): Promise<Response> {
    return this.signed('POST', `/joins/${o.id ?? this.joinId}/decision`, body, o);
  }

  approve(o: { welcome?: Uint8Array; sig?: Uint8Array; device?: TestDevice } = {}) {
    return this.decision(
      {
        approve: true,
        welcome: b64u(o.welcome ?? WELCOME),
        welcome_sig: b64u(o.sig ?? WELCOME_SIG),
      },
      o,
    );
  }

  deny(): Promise<Response> {
    return this.decision({ approve: false });
  }

  async confirm(confirm: Uint8Array = CONFIRM, jt: Uint8Array | null = this.jt): Promise<Response> {
    return buffered(
      await jtFetch(worker, this.couple, 'POST', this.p(`/joins/${this.joinId}/confirm`), jt, {
        confirm: b64u(confirm),
      }),
    );
  }

  finalize(o: { device?: TestDevice; id?: string } = {}): Promise<Response> {
    return this.signed('POST', `/joins/${o.id ?? this.joinId}/finalize`, {}, o);
  }

  abort(o: { device?: TestDevice; id?: string } = {}): Promise<Response> {
    return this.signed('POST', `/joins/${o.id ?? this.joinId}/abort`, {}, o);
  }

  async deleteWelcome(jt: Uint8Array | null = this.jt): Promise<Response> {
    return buffered(
      await jtFetch(worker, this.couple, 'DELETE', this.p(`/joins/${this.joinId}/welcome`), jt),
    );
  }

  /** Every row of the pairing tables, as one string, to prove a call changed nothing. */
  dump(): Promise<string> {
    return runInDurableObject(this.stub, (_i, state) => {
      const out: Record<string, unknown[]> = {};
      for (const table of ['space', 'devices', 'invite', 'joins', 'counters']) {
        out[table] = state.storage.sql
          .exec(`SELECT * FROM ${table}`)
          .toArray()
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([k, v]) => [
                k,
                v instanceof ArrayBuffer ? toHex(new Uint8Array(v)) : v,
              ]),
            ),
          );
      }
      return JSON.stringify(out);
    });
  }

  sql<T extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: unknown[]
  ): Promise<T[]> {
    return runInDurableObject(this.stub, (_i, state) =>
      state.storage.sql
        .exec<T>(query, ...(bindings as Array<string | number | ArrayBuffer | null>))
        .toArray(),
    );
  }

  /** Run the alarm after moving the clock past JOIN_TTL. */
  async expire(runAlarm = true): Promise<void> {
    clock += JOIN_TTL + 1000;
    if (runAlarm) expect(await runDurableObjectAlarm(this.stub)).toBe(true);
  }
}

/** The join frame the relay sends the inviter for a set of join fields. */
function joinRequestFrame(joinId: string, f: JoinFields): Record<string, unknown> {
  return {
    t: 'join_request',
    join_id: joinId,
    DR_joiner: b64u(f.DR_joiner),
    name_nonce: b64u(f.name_nonce),
    name_ct: b64u(f.name_ct),
    mac: b64u(f.mac),
    sig_join: b64u(f.sig_join),
  };
}

// ---------------------------------------------------------------------------------------------

describe('pairing happy path', () => {
  it('the whole happy path', async () => {
    const s = await Scene.make();
    const { socket: sa } = await connect(worker, s.couple, s.a);

    // Before pairing the unpaired quota applies.
    await s.sql(
      'INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value',
      'stored_bytes',
      UNPAIRED_QUOTA_BYTES,
    );
    sa.put(1, makeOp(s.a, s.couple, { counter: 1n }));
    expect((await sa.next()).code).toBe('quota_full');

    const inviteRes = await s.invite();
    expect(inviteRes.status).toBe(200);
    const joinRes = await s.join();
    expect(joinRes.status).toBe(202);
    const joinId = String((await json(joinRes)).join_id);
    expect(joinId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await sa.next()).toEqual(joinRequestFrame(joinId, s.fields));
    s.joinId = joinId;

    const pending = await s.status();
    expect(pending.status).toBe(200);
    expect(await json(pending)).toEqual({ status: 'pending' });

    expect((await s.approve()).status).toBe(200);
    expect(await json(await s.status())).toEqual({
      status: 'approved',
      welcome: b64u(WELCOME),
      welcome_sig: b64u(WELCOME_SIG),
      inviter_id: b64u(s.a.deviceId),
    });

    expect((await s.confirm()).status).toBe(200);
    expect(await sa.next()).toEqual({ t: 'join_confirm', join_id: joinId, confirm: b64u(CONFIRM) });

    expect((await s.deleteWelcome()).status).toBe(200);
    expect(await json(await s.status())).toEqual({ status: 'approved' });

    // Nothing is registered until finalize.
    expect(await s.sql('SELECT slot FROM devices ORDER BY slot')).toEqual([{ slot: 0 }]);
    expect((await s.finalize()).status).toBe(200);
    expect(await json(await s.status())).toEqual({ status: 'final' });
    expect(await s.sql('SELECT slot, device_id FROM devices ORDER BY slot')).toHaveLength(2);
    const paired = await s.sql<{ paired_at: number | null }>(
      'SELECT paired_at FROM space WHERE id = 1',
    );
    expect(paired[0]?.paired_at).toBe(NOW);

    // The joiner now connects and syncs from 0; the unpaired quota no longer applies.
    const { socket: sb, ready } = await connect(worker, s.couple, s.b);
    expect(ready.your_last_counter).toBe('0');
    expect(ready.partner_online).toBe(true);
    sa.put(2, makeOp(s.a, s.couple, { counter: 1n }));
    expect((await sa.next()).t).toBe('ack');
    expect((await sb.next()).t).toBe('ops');
  });

  it('the joiner is registered with the DR it posted, in slot 1', async () => {
    const s = await Scene.make();
    await s.start();
    await s.approve();
    await s.finalize();
    const rows = await s.sql<{ slot: number; device_id: ArrayBuffer; dr: ArrayBuffer }>(
      'SELECT slot, device_id, dr FROM devices WHERE slot = 1',
    );
    expect(rows).toHaveLength(1);
    expect(toHex(new Uint8Array(rows[0]!.device_id))).toBe(toHex(s.b.deviceId));
    expect(toHex(new Uint8Array(rows[0]!.dr))).toBe(toHex(s.b.dr));
  });
});

// ---------------------------------------------------------------------------------------------
// The join state table (design). Every state is reached by real calls, then each call is made,
// and the result and the resulting status are checked. A refused or repeated call must leave
// every row as it was.
// ---------------------------------------------------------------------------------------------

type State =
  | 'pending'
  | 'approved'
  | 'final'
  | 'aborted'
  | 'aborted-approved'
  | 'expired'
  | 'expired-approved'
  | 'lazy-expired'
  | 'lazy-expired-approved';

async function reach(s: Scene, state: State): Promise<void> {
  await s.start();
  switch (state) {
    case 'pending':
      return;
    case 'approved':
      expect((await s.approve()).status).toBe(200);
      return;
    case 'final':
      expect((await s.approve()).status).toBe(200);
      expect((await s.confirm()).status).toBe(200);
      expect((await s.finalize()).status).toBe(200);
      return;
    case 'aborted':
      expect((await s.abort()).status).toBe(200);
      return;
    case 'aborted-approved':
      expect((await s.approve()).status).toBe(200);
      expect((await s.abort()).status).toBe(200);
      return;
    case 'expired':
      return s.expire();
    case 'expired-approved':
      expect((await s.approve()).status).toBe(200);
      return s.expire();
    case 'lazy-expired':
      return s.expire(false);
    case 'lazy-expired-approved':
      expect((await s.approve()).status).toBe(200);
      return s.expire(false);
  }
}

type Call = 'approve' | 'deny' | 'confirm' | 'finalize' | 'abort' | 'joinAgain' | 'putInvite';

async function call(s: Scene, name: Call): Promise<Response> {
  switch (name) {
    case 'approve':
      return s.approve();
    case 'deny':
      return s.deny();
    case 'confirm':
      return s.confirm();
    case 'finalize':
      return s.finalize();
    case 'abort':
      return s.abort();
    case 'joinAgain':
      return s.join({ fields: joinFieldsFor(await s.rival(), 0x55) });
    case 'putInvite':
      return s.invite({ verifier: await verifierOfJt(jtOf(4242)) });
  }
}

/** [result, status afterwards, whether the call may change a row]. */
type Cell = readonly [string, string, boolean];

const used = (after: string, mutates = false): Cell => ['used', after, mutates];
const none = (code: string, after: string): Cell => [code, after, false];
const gone = (code: string): Record<Call, Cell> => ({
  approve: none(code, code === 'pair_aborted' ? 'aborted' : 'expired'),
  deny: none(code, code === 'pair_aborted' ? 'aborted' : 'expired'),
  confirm: none(code, code === 'pair_aborted' ? 'aborted' : 'expired'),
  finalize: none(code, code === 'pair_aborted' ? 'aborted' : 'expired'),
  abort: code === 'pair_aborted' ? ['ok', 'aborted', false] : none('expired', 'expired'),
  joinAgain: used(code === 'pair_aborted' ? 'aborted' : 'expired'),
  putInvite: ['ok', 'none', true],
});

const TABLE: Record<State, Record<Call, Cell>> = {
  pending: {
    approve: ['ok', 'approved', true],
    deny: ['ok', 'aborted', true],
    confirm: none('forbidden', 'pending'),
    finalize: none('forbidden', 'pending'),
    abort: ['ok', 'aborted', true],
    joinAgain: used('pending', true),
    putInvite: used('pending'),
  },
  approved: {
    approve: ['ok', 'approved', false],
    deny: used('approved'),
    confirm: ['ok', 'approved', true],
    finalize: ['ok', 'final', true],
    abort: ['ok', 'aborted', true],
    joinAgain: used('approved', true),
    putInvite: used('approved'),
  },
  final: {
    approve: used('final'),
    deny: used('final'),
    confirm: ['ok', 'final', false],
    finalize: ['ok', 'final', false],
    abort: used('final'),
    joinAgain: used('final'),
    putInvite: none('quota_full', 'final'),
  },
  aborted: gone('pair_aborted'),
  'aborted-approved': gone('pair_aborted'),
  expired: gone('expired'),
  'expired-approved': gone('expired'),
  'lazy-expired': gone('expired'),
  'lazy-expired-approved': gone('expired'),
};

describe('join state table, every call from every state', () => {
  for (const state of Object.keys(TABLE) as State[]) {
    for (const name of Object.keys(TABLE[state]) as Call[]) {
      const [result, after, mutates] = TABLE[state][name];
      it(`${state} then ${name}: ${result}, status ${after}`, async () => {
        const s = await Scene.make();
        await reach(s, state);
        const before = await s.dump();
        const res = await call(s, name);
        expect(await outcome(res)).toBe(result);
        expect(await s.statusName()).toBe(after);
        if (!mutates) expect(await s.dump()).toBe(before);
      });
    }
  }
});

describe('inviter_id in the join status', () => {
  it("inviter_id is present in the approved status only, and equals the creator's device_id", async () => {
    const states: State[] = [
      'pending',
      'approved',
      'final',
      'aborted',
      'aborted-approved',
      'expired',
      'lazy-expired-approved',
    ];
    for (const state of states) {
      clock = NOW;
      const s = await Scene.make();
      await reach(s, state);
      const body = await json(await s.status());
      if (state === 'approved') {
        expect(body.inviter_id, state).toBe(b64u(s.a.deviceId));
        expect(body.inviter_id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      } else {
        expect(body, state).not.toHaveProperty('inviter_id');
        expect(body, state).not.toHaveProperty('welcome');
      }
    }
  });

  it('inviter_id goes with the welcome and is gone once the welcome is deleted', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.deleteWelcome()).status).toBe(200);
    expect(await json(await s.status())).toEqual({ status: 'approved' });
  });
});

describe('call orders around a join', () => {
  it('PUT invite after a join is used, and a join after PUT invite is accepted', async () => {
    const s = await Scene.make();
    // PUT then join.
    expect((await s.invite()).status).toBe(200);
    expect((await s.join()).status).toBe(202);
    // Join then PUT.
    const before = await s.dump();
    expect(await outcome(await s.invite({ verifier: await verifierOfJt(jtOf(1)) }))).toBe('used');
    expect(await s.dump()).toBe(before);
  });

  it('a new invite replaces the old one and a join with the old token fails', async () => {
    const s = await Scene.make();
    expect((await s.invite()).status).toBe(200);
    const next = jtOf(7777);
    expect((await s.invite({ verifier: await verifierOfJt(next) })).status).toBe(200);
    expect(await outcome(await s.join())).toBe('not_found');
    const ok = await s.join({ jt: next });
    expect(ok.status).toBe(202);
  });

  it('a new invite after an aborted join starts clean', async () => {
    const s = await Scene.make();
    await s.start();
    const oldId = s.joinId;
    expect((await s.abort()).status).toBe(200);
    const next = jtOf(8888);
    expect((await s.invite({ verifier: await verifierOfJt(next) })).status).toBe(200);
    // The old join is gone; the new invite takes one join.
    expect((await s.status(s.jt, oldId)).status).toBe(404);
    const res = await s.join({ jt: next, fields: joinFieldsFor(s.b, 0x22) });
    expect(res.status).toBe(202);
    expect(String((await json(res)).join_id)).not.toBe(oldId);
  });

  it('a join after an expired join is used, not accepted again for the same invite', async () => {
    const s = await Scene.make();
    await reach(s, 'expired');
    expect(await outcome(await s.join({ fields: joinFieldsFor(s.b, 0x66) }))).toBe('used');
  });

  it('abort then finalize is pair_aborted, and finalize then abort is used', async () => {
    const one = await Scene.make();
    await reach(one, 'approved');
    expect((await one.abort()).status).toBe(200);
    expect(await outcome(await one.finalize())).toBe('pair_aborted');
    expect(await one.sql('SELECT slot FROM devices')).toHaveLength(1);

    const two = await Scene.make();
    await reach(two, 'approved');
    expect((await two.finalize()).status).toBe(200);
    expect(await outcome(await two.abort())).toBe('used');
    expect(await two.statusName()).toBe('final');
    expect(await two.sql('SELECT slot FROM devices')).toHaveLength(2);
  });

  it('finalize from pending, aborted and expired fails with the right code and registers no one', async () => {
    for (const [state, code] of [
      ['pending', 'forbidden'],
      ['aborted', 'pair_aborted'],
      ['expired', 'expired'],
      ['lazy-expired', 'expired'],
    ] as const) {
      clock = NOW;
      const s = await Scene.make();
      await reach(s, state);
      expect(await outcome(await s.finalize()), state).toBe(code);
      expect(await s.sql('SELECT slot FROM devices'), state).toHaveLength(1);
      const paired = await s.sql<{ paired_at: number | null }>('SELECT paired_at FROM space');
      expect(paired[0]?.paired_at, state).toBeNull();
    }
  });

  it('decision, finalize and abort each work after the other call failed first', async () => {
    const s = await Scene.make();
    await s.start();
    // Finalize and confirm before the decision are refused and change nothing.
    const before = await s.dump();
    expect(await outcome(await s.finalize())).toBe('forbidden');
    expect(await outcome(await s.confirm())).toBe('forbidden');
    expect(await s.dump()).toBe(before);
    // The decision still works afterwards, and so does everything after it.
    expect((await s.approve()).status).toBe(200);
    expect((await s.confirm()).status).toBe(200);
    expect((await s.finalize()).status).toBe(200);
  });

  it('a deny cannot be undone by a later approve, and an approve cannot be undone by a deny', async () => {
    const one = await Scene.make();
    await reach(one, 'pending');
    expect((await one.deny()).status).toBe(200);
    expect(await outcome(await one.approve())).toBe('pair_aborted');
    expect(await one.statusName()).toBe('aborted');
    expect(await one.sql('SELECT welcome FROM joins')).toEqual([{ welcome: null }]);

    const two = await Scene.make();
    await reach(two, 'approved');
    expect(await outcome(await two.deny())).toBe('used');
    expect(await two.statusName()).toBe('approved');
  });

  it('a second approve with a different welcome is used and keeps the first', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    const other = new Uint8Array(2600).fill(0x12);
    expect(await outcome(await s.approve({ welcome: other }))).toBe('used');
    expect(await json(await s.status())).toMatchObject({ welcome: b64u(WELCOME) });
  });

  it('an approve replayed after the welcome was deleted stores nothing', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.deleteWelcome()).status).toBe(200);
    const before = await s.dump();
    expect((await s.approve()).status).toBe(200);
    expect(await s.dump()).toBe(before);
    // A different welcome is refused even though none is stored.
    expect(await outcome(await s.approve({ welcome: new Uint8Array(2600).fill(1) }))).toBe('used');
  });

  it('a different confirm after the first is used and the first stays', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.confirm()).status).toBe(200);
    expect(await outcome(await s.confirm(new Uint8Array(32).fill(9)))).toBe('used');
    const rows = await s.sql<{ confirm: ArrayBuffer }>('SELECT confirm FROM joins');
    expect(toHex(new Uint8Array(rows[0]!.confirm))).toBe(toHex(CONFIRM));
  });

  it('finalize registers the joiner once, whatever the repeat', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.finalize()).status).toBe(200);
    expect((await s.finalize()).status).toBe(200);
    expect(await s.sql('SELECT slot FROM devices')).toHaveLength(2);
  });
});

describe('the join TTL', () => {
  it('welcome deleted at JOIN_TTL', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    // The alarm waits for the join's deadline.
    const alarm = await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm());
    expect(alarm).toBe(NOW + JOIN_TTL);

    // One ms early it changes nothing.
    clock = NOW + JOIN_TTL - 1;
    await runDurableObjectAlarm(s.stub);
    expect(await s.statusName()).toBe('approved');
    expect(await s.sql('SELECT welcome FROM joins')).not.toEqual([{ welcome: null }]);

    // At the deadline the join expires and the welcome and welcome_sig are gone.
    clock = NOW + JOIN_TTL;
    expect(await runDurableObjectAlarm(s.stub)).toBe(true);
    expect(await s.statusName()).toBe('expired');
    expect(await s.sql('SELECT status, welcome, welcome_sig FROM joins')).toEqual([
      { status: 'expired', welcome: null, welcome_sig: null },
    ]);
    expect(await json(await s.status())).toEqual({ status: 'expired' });
    // Only the end of the unpaired day is left to wait for.
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + UNPAIRED_TTL,
    );
  });

  it('a pending join expires at JOIN_TTL too', async () => {
    const s = await Scene.make();
    await reach(s, 'expired');
    expect(await s.sql('SELECT status FROM joins')).toEqual([{ status: 'expired' }]);
  });

  it('the alarm leaves final and aborted joins alone', async () => {
    const one = await Scene.make();
    await reach(one, 'final');
    await one.expire();
    expect(await one.statusName()).toBe('final');
    clock = NOW;
    const two = await Scene.make();
    await reach(two, 'aborted');
    await two.expire();
    expect(await two.statusName()).toBe('aborted');
  });

  it('the alarm stays at the earliest deadline', async () => {
    const s = await Scene.make();
    const silent = await openSocket(worker, s.couple);
    await silent.readChallenge();
    await s.start();
    // The hello deadline (30 s) is earlier than the join's: the alarm does not move later.
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + HELLO_DEADLINE,
    );
    clock = NOW + HELLO_DEADLINE;
    await runDurableObjectAlarm(s.stub);
    await silent.waitClosed();
    // The hello socket is gone; the alarm moves to the join's expiry.
    expect(await runInDurableObject(s.stub, (_i, state) => state.storage.getAlarm())).toBe(
      NOW + JOIN_TTL,
    );
    expect(await s.statusName()).toBe('pending');
  });

  it('a join that expired lazily (alarm not run) is never served', async () => {
    const s = await Scene.make();
    await reach(s, 'lazy-expired-approved');
    const res = await s.status();
    expect(await json(res)).toEqual({ status: 'expired' });
  });
});

describe('wrong tokens', () => {
  it('5 wrong tokens burn the invite', async () => {
    const s = await Scene.make();
    await s.invite();
    const wrong = jtOf(31337);
    for (let i = 0; i < 4; i++)
      expect(await outcome(await s.join({ jt: wrong }))).toBe('not_found');
    // The fifth burns it.
    expect(await outcome(await s.join({ jt: wrong }))).toBe('rate_limited');
    // Even the right token is refused now, and no join exists.
    expect(await outcome(await s.join())).toBe('rate_limited');
    expect(await s.sql('SELECT join_id FROM joins')).toEqual([]);
    // A new invite starts clean.
    expect((await s.invite({ verifier: await verifierOfJt(jtOf(1)) })).status).toBe(200);
    expect((await s.join({ jt: jtOf(1) })).status).toBe(202);
  });

  it('four wrong tokens do not burn the invite', async () => {
    const s = await Scene.make();
    await s.invite();
    for (let i = 0; i < 4; i++) await s.join({ jt: jtOf(500 + i) });
    expect((await s.join()).status).toBe(202);
  });

  it('wrong tokens are counted in storage, not in memory', async () => {
    const s = await Scene.make();
    await s.invite();
    for (let i = 0; i < 3; i++) await s.join({ jt: jtOf(600 + i) });
    expect(await s.sql('SELECT wrong_tokens, burned FROM invite')).toEqual([
      { wrong_tokens: 3, burned: 0 },
    ]);
    expect(await outcome(await s.join({ jt: jtOf(700) }))).toBe('not_found');
    expect(await outcome(await s.join({ jt: jtOf(701) }))).toBe('rate_limited');
  });

  it('a burned invite is not revived by a replayed signed PUT invite', async () => {
    const s = await Scene.make();
    const ts = BigInt(clock);
    expect((await s.invite({ ts })).status).toBe(200);
    for (let i = 0; i < 5; i++) await s.join({ jt: jtOf(800 + i) });
    // The very same signed request again, inside the window.
    const before = await s.dump();
    expect((await s.invite({ ts })).status).toBe(200);
    expect(await s.dump()).toBe(before);
    expect(await outcome(await s.join())).toBe('rate_limited');
  });

  it('a wrong token on a join call is not_found and never burns the invite', async () => {
    const s = await Scene.make();
    await s.start();
    const before = await s.dump();
    for (let i = 0; i < 12; i++) {
      expect(await outcome(await s.status(jtOf(900 + i)))).toBe('not_found');
      expect(await outcome(await s.confirm(CONFIRM, jtOf(900 + i)))).toBe('not_found');
      expect(await outcome(await s.deleteWelcome(jtOf(900 + i)))).toBe('not_found');
    }
    expect(await outcome(await s.status(null))).toBe('not_found');
    expect(await s.dump()).toBe(before);
    expect((await s.status()).status).toBe(200);
  });

  it('a join without an invite is not_found and writes nothing', async () => {
    const s = await Scene.make();
    const before = await s.dump();
    expect(await outcome(await s.join({ jt: jtOf(1) }))).toBe('not_found');
    expect(await s.dump()).toBe(before);
  });

  it('an expired invite with the right token is expired, and a wrong one is not_found', async () => {
    const s = await Scene.make();
    await s.invite({ expiresAt: clock + 1000 });
    clock += 2000;
    expect(await outcome(await s.join({ jt: jtOf(1) }))).toBe('not_found');
    expect(await outcome(await s.join())).toBe('expired');
    expect(await s.sql('SELECT join_id FROM joins')).toEqual([]);
  });
});

describe('the second join', () => {
  it('second valid join is used and inviter gets join_extra', async () => {
    const s = await Scene.make();
    const { socket: sa } = await connect(worker, s.couple, s.a);
    await s.start();
    expect((await sa.next()).t).toBe('join_request');

    const rival = await s.rival();
    const rivalFields = joinFieldsFor(rival, 0x55);
    const res = await s.join({ fields: rivalFields });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: 'used' });
    const extra = await sa.next();
    expect(extra.t).toBe('join_extra');
    expect(extra).toMatchObject({
      DR_joiner: b64u(rivalFields.DR_joiner),
      name_nonce: b64u(rivalFields.name_nonce),
      name_ct: b64u(rivalFields.name_ct),
      mac: b64u(rivalFields.mac),
      sig_join: b64u(rivalFields.sig_join),
    });
    // The first join is untouched and no second join row exists.
    expect(await s.statusName()).toBe('pending');
    expect(await s.sql('SELECT join_id FROM joins')).toHaveLength(1);
    expect(await s.sql('SELECT slot FROM devices')).toHaveLength(1);
  });

  it('a join_extra that arrived while the inviter was away is delivered after ready', async () => {
    const s = await Scene.make();
    await s.start();
    await s.join({ fields: joinFieldsFor(await s.rival(), 0x55) });
    const { socket: sa } = await connect(worker, s.couple, s.a);
    expect((await sa.next()).t).toBe('join_request');
    expect((await sa.next()).t).toBe('join_extra');
  });

  it('an identical resend returns the same join id and sends nothing', async () => {
    const s = await Scene.make();
    const { socket: sa } = await connect(worker, s.couple, s.a);
    await s.start();
    await sa.next();
    const again = await s.join();
    expect(again.status).toBe(202);
    expect(String((await json(again)).join_id)).toBe(s.joinId);
    await sa.settle();
    expect(sa.frames).toEqual([]);
  });

  it('an invalid-looking second join is bad_request and is not forwarded', async () => {
    const s = await Scene.make();
    const { socket: sa } = await connect(worker, s.couple, s.a);
    await s.start();
    await sa.next();
    const rival = await s.rival();
    const bad = joinFieldsFor(rival, 0x55);
    const res = await s.join({ fields: { ...bad, DR_joiner: bad.DR_joiner.slice(0, 1264) } });
    expect(await outcome(res)).toBe('bad_request');
    await sa.settle();
    expect(sa.frames).toEqual([]);
  });

  it('a second join with a wrong token is not_found and is not forwarded', async () => {
    const s = await Scene.make();
    const { socket: sa } = await connect(worker, s.couple, s.a);
    await s.start();
    await sa.next();
    expect(await outcome(await s.join({ jt: jtOf(9), fields: joinFieldsFor(s.b, 0x77) }))).toBe(
      'not_found',
    );
    await sa.settle();
    expect(sa.frames).toEqual([]);
  });
});

describe('delivery to the inviter', () => {
  it('inviter reconnect between POST joins and decision still receives join_request', async () => {
    const s = await Scene.make();
    const first = await connect(worker, s.couple, s.a);
    await s.start();
    expect(await first.socket.next()).toEqual(joinRequestFrame(s.joinId, s.fields));
    first.socket.close();
    await first.socket.waitClosed();

    const { socket: again } = await connect(worker, s.couple, s.a);
    expect(await again.next()).toEqual(joinRequestFrame(s.joinId, s.fields));
    // Still pending: the decision works after the reconnect.
    expect((await s.approve()).status).toBe(200);
  });

  it('a join posted while the inviter is away is delivered when it connects', async () => {
    const s = await Scene.make();
    await s.start();
    const { socket: sa } = await connect(worker, s.couple, s.a);
    expect(await sa.next()).toEqual(joinRequestFrame(s.joinId, s.fields));
  });

  it('join_request and join_confirm are re-sent in order, until the join ends', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.confirm()).status).toBe(200);
    const seen = await connect(worker, s.couple, s.a);
    expect(await seen.socket.next()).toEqual(joinRequestFrame(s.joinId, s.fields));
    expect(await seen.socket.next()).toEqual({
      t: 'join_confirm',
      join_id: s.joinId,
      confirm: b64u(CONFIRM),
    });
    seen.socket.close();

    // After abort or finalize nothing is replayed.
    expect((await s.abort()).status).toBe(200);
    const later = await connect(worker, s.couple, s.a);
    await later.socket.settle();
    expect(later.socket.frames).toEqual([]);
  });

  it('nothing is replayed after finalize or expiry', async () => {
    const one = await Scene.make();
    await reach(one, 'final');
    const a = await connect(worker, one.couple, one.a);
    await a.socket.settle();
    expect(a.socket.frames).toEqual([]);

    const two = await Scene.make();
    await reach(two, 'lazy-expired');
    const b = await connect(worker, two.couple, two.a);
    await b.socket.settle();
    expect(b.socket.frames).toEqual([]);
  });

  it('join messages go to the inviter only, and never to an unauthenticated socket', async () => {
    const s = await Scene.make();
    const silent: TestSocket = await openSocket(worker, s.couple);
    await silent.readChallenge();
    await s.start();
    await silent.settle();
    expect(silent.frames).toEqual([]);
  });

  it('the joiner device never receives join frames', async () => {
    const s = await Scene.make();
    await reach(s, 'final');
    const { socket: sb } = await connect(worker, s.couple, s.b);
    const rival = await s.rival();
    await s.join({ fields: joinFieldsFor(rival, 0x55) });
    await sb.settle();
    expect(sb.frames).toEqual([]);
  });
});

describe('welcome deletion', () => {
  it('DELETE welcome removes it, leaves the status and repeats safely', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.deleteWelcome()).status).toBe(200);
    expect(await s.sql('SELECT welcome, welcome_sig FROM joins')).toEqual([
      { welcome: null, welcome_sig: null },
    ]);
    expect(await s.statusName()).toBe('approved');
    expect((await s.deleteWelcome()).status).toBe(200);
  });

  it('DELETE welcome with a wrong token or an unknown join is not_found and changes nothing', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    const before = await s.dump();
    expect(await outcome(await s.deleteWelcome(jtOf(1)))).toBe('not_found');
    expect(await outcome(await s.deleteWelcome(null))).toBe('not_found');
    const other = await jtFetch(
      worker,
      s.couple,
      'DELETE',
      s.p(`/joins/${b64u(new Uint8Array(16).fill(5))}/welcome`),
      s.jt,
    );
    expect(await outcome(other)).toBe('not_found');
    expect(await s.dump()).toBe(before);
  });

  it('abort deletes the welcome', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.abort()).status).toBe(200);
    expect(await s.sql('SELECT welcome, welcome_sig FROM joins')).toEqual([
      { welcome: null, welcome_sig: null },
    ]);
  });

  it('finalize deletes the welcome', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    expect((await s.finalize()).status).toBe(200);
    expect(await s.sql('SELECT welcome, welcome_sig FROM joins')).toEqual([
      { welcome: null, welcome_sig: null },
    ]);
  });
});

describe('who may call what', () => {
  it('joiner cannot call inviter-only endpoints', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    const before = await s.dump();
    // The joiner has a key but is not registered: its signature does not open any inviter call.
    for (const res of [
      await s.invite({ device: s.b }),
      await s.approve({ device: s.b }),
      await s.finalize({ device: s.b }),
      await s.abort({ device: s.b }),
    ]) {
      expect(await outcome(res)).toBe('unauthenticated');
    }
    // The join token is not an inviter credential either.
    for (const [method, rest] of [
      ['PUT', '/invite'],
      ['POST', `/joins/${s.joinId}/decision`],
      ['POST', `/joins/${s.joinId}/finalize`],
      ['POST', `/joins/${s.joinId}/abort`],
    ] as const) {
      const res = await jtFetch(worker, s.couple, method, s.p(rest), s.jt, '{}');
      expect(await outcome(res), `${method} ${rest}`).toBe('unauthenticated');
    }
    expect(await s.dump()).toBe(before);
  });

  it('once registered, the joiner is still refused every inviter-only call', async () => {
    const s = await Scene.make();
    await reach(s, 'final');
    const before = await s.dump();
    for (const res of [
      await s.invite({ device: s.b }),
      await s.approve({ device: s.b }),
      await s.finalize({ device: s.b }),
      await s.abort({ device: s.b }),
    ]) {
      expect(await outcome(res)).toBe('forbidden');
    }
    expect(await s.dump()).toBe(before);
  });

  it('the inviter cannot use the joiner endpoints without the token', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    const before = await s.dump();
    // Signed by the inviter, with no jt: the join is not found.
    expect(await outcome(await s.signed('GET', `/joins/${s.joinId}`))).toBe('not_found');
    expect(await outcome(await s.signed('DELETE', `/joins/${s.joinId}/welcome`))).toBe('not_found');
    expect(
      await outcome(
        await s.signed('POST', `/joins/${s.joinId}/confirm`, { confirm: b64u(CONFIRM) }),
      ),
    ).toBe('not_found');
    expect(await s.dump()).toBe(before);
  });

  it('inviter calls need a fresh timestamp and the signed body', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    const before = await s.dump();
    // Clock skew carries the relay's time and changes nothing.
    const late = await s.signed(
      'POST',
      `/joins/${s.joinId}/finalize`,
      {},
      { ts: BigInt(clock) - 301_000n },
    );
    expect(late.status).toBe(401);
    expect(await json(late)).toEqual({ error: 'clock_skew', server_time: String(clock) });
    // A body that differs from the signed one is refused.
    const path = s.p(`/joins/${s.joinId}/abort`);
    const signedFor = await authHeader(
      s.a,
      'POST',
      path,
      jsonBytes({}),
      BigInt(clock),
      s.couple.host,
    );
    const forged = await worker.fetch(
      new Request(`https://${s.couple.host}${path}`, {
        method: 'POST',
        headers: { authorization: signedFor },
        body: '{"x":1}',
      }),
    );
    expect(await outcome(forged)).toBe('unauthenticated');
    expect(await s.dump()).toBe(before);
    // The same call with the signed body works.
    expect((await s.abort()).status).toBe(200);
  });

  it('unknown and malformed join ids', async () => {
    const s = await Scene.make();
    await reach(s, 'pending');
    const unknown = b64u(new Uint8Array(16).fill(7));
    const before = await s.dump();
    expect(await outcome(await s.decision({ approve: false }, { id: unknown }))).toBe('not_found');
    expect(await outcome(await s.finalize({ id: unknown }))).toBe('not_found');
    expect(await outcome(await s.abort({ id: unknown }))).toBe('not_found');
    expect(await outcome(await s.status(s.jt, unknown))).toBe('not_found');
    expect(await outcome(await s.status(s.jt, 'short'))).toBe('bad_request');
    expect(await s.dump()).toBe(before);
  });
});

describe('a second device for slot 1', () => {
  it('a second device for slot 1 is refused', async () => {
    const s = await Scene.make();
    await reach(s, 'final');
    const before = await s.dump();
    // No new invite once paired, and a rival join is answered used and registers nothing.
    expect(await outcome(await s.invite({ verifier: await verifierOfJt(jtOf(5)) }))).toBe(
      'quota_full',
    );
    const rival = await s.rival();
    expect(await outcome(await s.join({ fields: joinFieldsFor(rival, 0x55) }))).toBe('used');
    const rows = await s.sql<{ slot: number; device_id: ArrayBuffer }>(
      'SELECT slot, device_id FROM devices ORDER BY slot',
    );
    expect(rows).toHaveLength(2);
    expect(toHex(new Uint8Array(rows[1]!.device_id))).toBe(toHex(s.b.deviceId));
    expect(await s.statusName()).toBe('final');
    expect(await s.dump()).toBe(before);
  });

  it('finalize refuses when slot 1 is already occupied and keeps the join approved', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    await seedDevice(s.stub, await s.rival());
    const before = await s.dump();
    expect(await outcome(await s.finalize())).toBe('exists');
    expect(await s.dump()).toBe(before);
    expect(await s.statusName()).toBe('approved');
  });

  it('a join whose DR is the creator itself is bad_request', async () => {
    const s = await Scene.make();
    await s.invite();
    const asSlot1 = cat(u8(1), s.a.dr.slice(1));
    const res = await s.join({ fields: { ...s.fields, DR_joiner: asSlot1 } });
    expect(await outcome(res)).toBe('bad_request');
  });
});

describe('validation', () => {
  it('a join with a bad field is bad_request and changes nothing', async () => {
    const s = await Scene.make();
    await s.invite();
    const before = await s.dump();
    const f = s.fields;
    const tamperedId = f.DR_joiner.slice();
    tamperedId[1] = tamperedId[1]! ^ 1;
    const badSlot = cat(u8(0), f.DR_joiner.slice(1));
    const longName = new Uint8Array(NAME_CT_MAX + 1).fill(1);
    const cases: Array<Record<string, unknown>> = [
      { DR_joiner: b64u(f.DR_joiner.slice(0, 1264)) },
      { DR_joiner: b64u(cat(f.DR_joiner, u8(0))) },
      { DR_joiner: b64u(tamperedId) },
      { DR_joiner: b64u(badSlot) },
      { DR_joiner: b64u(cat(u8(2), f.DR_joiner.slice(1))) },
      { name_nonce: b64u(f.name_nonce.slice(0, 23)) },
      { name_ct: b64u(new Uint8Array(0)) },
      { name_ct: b64u(longName) },
      { mac: b64u(f.mac.slice(0, 31)) },
      { sig_join: b64u(f.sig_join.slice(0, 63)) },
      { mac: `${b64u(f.mac)}=` },
      { mac: 5 },
      { sig_join: undefined },
      { DR_joiner: undefined },
    ];
    for (const over of cases) {
      const res = await s.join({ over });
      expect(await outcome(res), JSON.stringify(Object.keys(over))).toBe('bad_request');
    }
    expect(await s.dump()).toBe(before);
    // A malformed token is a shape error, not a guess.
    expect(await outcome(await s.join({ over: { jt: b64u(new Uint8Array(31)) } }))).toBe(
      'bad_request',
    );
    expect(await s.dump()).toBe(before);
    // Not JSON, an array, and an oversized body.
    for (const body of ['not json', '[]', 'null']) {
      const res = await worker.fetch(
        new Request(`https://${s.couple.host}${s.p('/joins')}`, { method: 'POST', body }),
      );
      expect(await outcome(res), body).toBe('bad_request');
    }
    const huge = await worker.fetch(
      new Request(`https://${s.couple.host}${s.p('/joins')}`, {
        method: 'POST',
        body: 'x'.repeat(40_000),
      }),
    );
    expect(await outcome(huge)).toBe('too_large');
    expect(await s.dump()).toBe(before);
  });

  it('PUT invite validates its body', async () => {
    const s = await Scene.make();
    const before = await s.dump();
    const v = b64u(s.verifier);
    const exp = String(clock + 120_000);
    const bodies: unknown[] = [
      { verifier: v, kind: 2, expires_at: exp },
      { verifier: v, kind: '1', expires_at: exp },
      { verifier: v, expires_at: exp },
      { verifier: b64u(s.verifier.slice(0, 31)), kind: 1, expires_at: exp },
      { verifier: `${v}=`, kind: 1, expires_at: exp },
      { kind: 1, expires_at: exp },
      { verifier: v, kind: 1 },
      { verifier: v, kind: 1, expires_at: 12 },
      { verifier: v, kind: 1, expires_at: 'soon' },
      { verifier: v, kind: 1, expires_at: String(clock + 24 * 3_600_000) },
      '[]',
      'not json',
    ];
    for (const body of bodies) {
      const res = await s.invite({ body });
      expect(await outcome(res), JSON.stringify(body)).toBe('bad_request');
    }
    expect(await s.dump()).toBe(before);
  });

  it('a decision validates its body and changes nothing when it fails', async () => {
    const s = await Scene.make();
    await s.start();
    const before = await s.dump();
    const w = b64u(WELCOME);
    const sig = b64u(WELCOME_SIG);
    const bad: unknown[] = [
      { approve: true },
      { approve: true, welcome: w },
      { approve: true, welcome_sig: sig },
      { approve: true, welcome: w, welcome_sig: b64u(WELCOME_SIG.slice(0, 63)) },
      { approve: true, welcome: '', welcome_sig: sig },
      { approve: 'yes', welcome: w, welcome_sig: sig },
      { welcome: w, welcome_sig: sig },
      '[]',
      'not json',
    ];
    for (const body of bad) {
      expect(await outcome(await s.decision(body)), JSON.stringify(body)).toBe('bad_request');
    }
    expect(
      await outcome(
        await s.decision({
          approve: true,
          welcome: b64u(new Uint8Array(WELCOME_MAX + 1)),
          welcome_sig: sig,
        }),
      ),
    ).toBe('too_large');
    expect(await s.dump()).toBe(before);
    expect(await s.statusName()).toBe('pending');
  });

  it('a confirm validates its body', async () => {
    const s = await Scene.make();
    await reach(s, 'approved');
    const before = await s.dump();
    for (const body of [{}, { confirm: b64u(new Uint8Array(31)) }, { confirm: 5 }, '[]', 'x']) {
      const res = await jtFetch(
        worker,
        s.couple,
        'POST',
        s.p(`/joins/${s.joinId}/confirm`),
        s.jt,
        body,
      );
      expect(await outcome(res), JSON.stringify(body)).toBe('bad_request');
    }
    expect(await s.dump()).toBe(before);
  });
});

describe('unknown couples', () => {
  it('pairing calls to an unknown couple are not_found and write nothing', async () => {
    const s = await Scene.make();
    // A well-formed couple id for which no space was created.
    const ghost: TestCouple = { ...s.couple, c: b64u(new Uint8Array(16).fill(0xee)) };
    const path = (rest: string) => `/v1/spaces/${ghost.c}${rest}`;
    const j = b64u(new Uint8Array(16).fill(1));
    const calls = [
      jtFetch(worker, ghost, 'POST', path('/joins'), null, joinJson(s.jt, s.fields)),
      jtFetch(worker, ghost, 'GET', path(`/joins/${j}`), s.jt),
      jtFetch(worker, ghost, 'DELETE', path(`/joins/${j}/welcome`), s.jt),
      jtFetch(worker, ghost, 'POST', path(`/joins/${j}/confirm`), s.jt, { confirm: b64u(CONFIRM) }),
      signedFetch(worker, ghost, s.a, 'PUT', path('/invite'), jsonBytes({}), BigInt(clock)),
      signedFetch(
        worker,
        ghost,
        s.a,
        'POST',
        path(`/joins/${j}/decision`),
        jsonBytes({}),
        BigInt(clock),
      ),
      signedFetch(
        worker,
        ghost,
        s.a,
        'POST',
        path(`/joins/${j}/finalize`),
        jsonBytes({}),
        BigInt(clock),
      ),
      signedFetch(
        worker,
        ghost,
        s.a,
        'POST',
        path(`/joins/${j}/abort`),
        jsonBytes({}),
        BigInt(clock),
      ),
    ];
    for (const res of await Promise.all(calls)) expect(await outcome(res)).toBe('not_found');
    await runInDurableObject(env.SPACE.getByName(ghost.c), (space: Space, state) => {
      expect(space.rowsWritten).toBe(0);
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")
        .toArray();
      expect(tables).toEqual([]);
    });
  });
});
