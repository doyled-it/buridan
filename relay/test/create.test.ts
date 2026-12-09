import { env, exports } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNow } from '../src/clock';
import { ipKey } from '../src/ip-limiter';
import { CREATE_PER_IP_HOUR, UNPAIRED_TTL } from '../src/limits';
import type { Space } from '../src/space';
import {
  HOST,
  NOW,
  authHeader,
  b64u,
  cat,
  coupleIdFor,
  createBody,
  makeDevice,
  nonceOf,
  postCreate,
} from './fixtures';

beforeEach(() => setNow(() => NOW));
afterEach(() => setNow(null));

const worker = exports.default;

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

async function spaceStubFor(nonce: Uint8Array) {
  return env.SPACE.getByName(b64u(await coupleIdFor(nonce)));
}

describe('router', () => {
  it('unknown path is 404', async () => {
    for (const path of ['/nope', '/v1', '/v1/other', '/v2/spaces']) {
      const res = await worker.fetch(`https://${HOST}${path}`);
      expect(res.status, path).toBe(404);
    }
    // POST /v1/spaces is the only route without a couple id; other verbs are not routes.
    expect((await worker.fetch(`https://${HOST}/v1/spaces`)).status).toBe(404);
    expect((await worker.fetch(`https://${HOST}/v1/spaces`, { method: 'PUT' })).status).toBe(404);
  });

  it('couple_id of wrong shape is bad_request', async () => {
    const bad = [
      'short',
      'A'.repeat(21),
      'A'.repeat(23),
      `${'A'.repeat(21)}=`,
      `${'A'.repeat(21)}+`,
      // 22 characters whose last character has spare bits set, so not canonical
      `${'A'.repeat(21)}B`,
      '',
    ];
    for (const c of bad) {
      const res = await worker.fetch(`https://${HOST}/v1/spaces/${c}/tombstone`);
      expect(res.status, c).toBe(400);
      expect((await json(res)).error).toBe('bad_request');
    }
  });

  it('a create body without a usable couple_id is bad_request', async () => {
    for (const body of ['', 'not json', '[]', '{}', '{"couple_id":5}', '{"couple_id":"short"}']) {
      const res = await postCreate(worker, body);
      expect(res.status, body).toBe(400);
    }
  });

  it('an oversized create body is too_large', async () => {
    const res = await postCreate(worker, `{"couple_id":"${'A'.repeat(20_000)}"}`);
    expect(res.status).toBe(413);
    expect((await json(res)).error).toBe('too_large');
  });
});

describe('unknown couples cost nothing', () => {
  it('an unknown-couple GET writes zero rows (rowsWritten is 0)', async () => {
    const nonce = nonceOf(40);
    const c = b64u(await coupleIdFor(nonce));
    const res = await worker.fetch(`https://${HOST}/v1/spaces/${c}/tombstone`);
    expect(res.status).toBe(404);
    expect((await json(res)).error).toBe('not_found');
    await runInDurableObject(env.SPACE.getByName(c), (space: Space) => {
      expect(space.rowsWritten).toBe(0);
      // The only read allowed is the sqlite_master probe.
      expect(space.rowsRead).toBeLessThanOrEqual(1);
    });
  });

  it('a request to an unknown couple does not create tables', async () => {
    const nonce = nonceOf(41);
    const c = b64u(await coupleIdFor(nonce));
    const dev = await makeDevice(1);
    await worker.fetch(`https://${HOST}/v1/spaces/${c}/tombstone`);
    await worker.fetch(`https://${HOST}/v1/spaces/${c}/invite`, {
      method: 'PUT',
      headers: { authorization: await authHeader(dev, 'PUT', '/x', new Uint8Array(0), 1n, HOST) },
      body: '{}',
    });
    await worker.fetch(`https://${HOST}/v1/spaces/${c}/ws`, {
      headers: { upgrade: 'websocket' },
    });
    await runInDurableObject(env.SPACE.getByName(c), (space: Space, state) => {
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")
        .toArray();
      expect(tables).toEqual([]);
      expect(space.rowsWritten).toBe(0);
    });
  });
});

describe('POST /v1/spaces', () => {
  it('create succeeds', async () => {
    const dev = await makeDevice(1);
    const nonce = nonceOf(1);
    const res = await postCreate(worker, await createBody({ device: dev, nonce }), '198.51.100.1');
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.unpaired_expires_at).toBe(String(NOW + UNPAIRED_TTL));
    expect(body.limits).toMatchObject({ env_max: 20480, ops_per_day: 5000, pad_block: 256 });

    await runInDurableObject(await spaceStubFor(nonce), (_space: Space, state) => {
      const rows = state.storage.sql
        .exec('SELECT slot, last_counter, hex(device_id) AS id FROM devices')
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.slot).toBe(0);
      expect(rows[0]?.last_counter).toBe(0);
      expect(String(rows[0]?.id).toLowerCase()).toBe(
        [...dev.deviceId].map((b) => b.toString(16).padStart(2, '0')).join(''),
      );
    });
  });

  it('create with wrong couple_id derivation is bad_request', async () => {
    const dev = await makeDevice(1);
    const nonce = nonceOf(2);
    const wrong = (await coupleIdFor(nonceOf(99))).slice();
    const res = await postCreate(
      worker,
      await createBody({ device: dev, nonce, coupleId: wrong }),
      '198.51.100.2',
    );
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe('bad_request');
    // Nothing was stored under the claimed id.
    await runInDurableObject(env.SPACE.getByName(b64u(wrong)), (space: Space) => {
      expect(space.rowsWritten).toBe(0);
    });
  });

  it('create replay is idempotent 201', async () => {
    const dev = await makeDevice(1);
    const nonce = nonceOf(3);
    const first = await postCreate(
      worker,
      await createBody({ device: dev, nonce }),
      '198.51.100.3',
    );
    expect(first.status).toBe(201);
    const firstBody = await json(first);
    // A lost response is retried later with a fresh ts; the expiry stays the original one.
    setNow(() => NOW + 60_000);
    const again = await postCreate(
      worker,
      await createBody({ device: dev, nonce, ts: BigInt(NOW + 60_000) }),
      '198.51.100.3',
    );
    expect(again.status).toBe(201);
    expect(await json(again)).toEqual(firstBody);
  });

  it('create with a different DR is exists', async () => {
    const nonce = nonceOf(4);
    const a = await makeDevice(1);
    const b = await makeDevice(2);
    expect(
      (await postCreate(worker, await createBody({ device: a, nonce }), '198.51.100.4')).status,
    ).toBe(201);
    const res = await postCreate(worker, await createBody({ device: b, nonce }), '198.51.100.4');
    expect(res.status).toBe(409);
    expect((await json(res)).error).toBe('exists');
  });

  it('clock_skew carries server_time', async () => {
    const dev = await makeDevice(1);
    const nonce = nonceOf(5);
    const stale = await postCreate(
      worker,
      await createBody({ device: dev, nonce, ts: BigInt(NOW - 300_001) }),
      '198.51.100.5',
    );
    expect(stale.status).toBe(401);
    expect(await json(stale)).toEqual({ error: 'clock_skew', server_time: String(NOW) });
    const future = await postCreate(
      worker,
      await createBody({ device: dev, nonce, ts: BigInt(NOW + 300_001) }),
      '198.51.100.5',
    );
    expect((await json(future)).error).toBe('clock_skew');
    // Exactly 300 s is inside the window.
    const edge = await postCreate(
      worker,
      await createBody({ device: dev, nonce, ts: BigInt(NOW - 300_000) }),
      '198.51.100.5',
    );
    expect(edge.status).toBe(201);
  });

  it('rejects a bad signature, a wrong slot and a device_id that is not derived from the key', async () => {
    const dev = await makeDevice(1);
    const nonce = nonceOf(6);
    const ok = JSON.parse(await createBody({ device: dev, nonce })) as Record<string, string>;

    const badSig = { ...ok, sig: b64u(new Uint8Array(64)) };
    const r1 = await postCreate(worker, JSON.stringify(badSig), '198.51.100.6');
    expect(r1.status).toBe(401);
    expect((await json(r1)).error).toBe('unauthenticated');

    const slot1 = await makeDevice(1, 1);
    const r2 = await postCreate(worker, await createBody({ device: slot1, nonce }), '198.51.100.6');
    expect(r2.status).toBe(400);

    // DR whose device_id is not the hash of its sign_pk, correctly signed by that key.
    const forged = {
      ...dev,
      dr: cat(dev.dr.subarray(0, 1), new Uint8Array(16), dev.dr.subarray(17)),
    };
    const r3 = await postCreate(
      worker,
      await createBody({ device: forged, nonce }),
      '198.51.100.6',
    );
    expect(r3.status).toBe(400);

    // The signature binds the host: a signature for another origin does not verify here.
    const otherHost = await createBody({ device: dev, nonce, host: 'evil.test' });
    const r4 = await postCreate(worker, otherHost, '198.51.100.6');
    expect(r4.status).toBe(401);

    // Malformed fields.
    for (const patch of [
      { proto: 2 },
      { ts: 5 },
      { ts: '1.5' },
      { DR: 'AAAA' },
      { couple_nonce: 'AAAA' },
      { sig: 'AAAA' },
    ]) {
      const res = await postCreate(worker, JSON.stringify({ ...ok, ...patch }), '198.51.100.6');
      expect([400, 426], JSON.stringify(patch)).toContain(res.status);
    }
  });

  it('11th creation from one IP in an hour is rate_limited', async () => {
    const dev = await makeDevice(1);
    const ip = '192.0.2.77';
    for (let i = 0; i < CREATE_PER_IP_HOUR; i++) {
      const res = await postCreate(
        worker,
        await createBody({ device: dev, nonce: nonceOf(100 + i) }),
        ip,
      );
      expect(res.status, `creation ${i + 1}`).toBe(201);
    }
    const res = await postCreate(
      worker,
      await createBody({ device: dev, nonce: nonceOf(200) }),
      ip,
    );
    expect(res.status).toBe(429);
    const body = await json(res);
    expect(body.error).toBe('rate_limited');
    expect(body.retry_after_ms).toBeGreaterThan(0);
    // Another address is unaffected.
    const other = await postCreate(
      worker,
      await createBody({ device: dev, nonce: nonceOf(201) }),
      '192.0.2.78',
    );
    expect(other.status).toBe(201);
    // Nothing was created for the refused one.
    await runInDurableObject(await spaceStubFor(nonceOf(200)), (space: Space) => {
      expect(space.rowsWritten).toBe(0);
    });
  });

  it('the limiter window reopens after an hour and its storage is cleared by the alarm', async () => {
    const dev = await makeDevice(1);
    const ip = '192.0.2.99';
    for (let i = 0; i < CREATE_PER_IP_HOUR; i++) {
      await postCreate(worker, await createBody({ device: dev, nonce: nonceOf(300 + i) }), ip);
    }
    const blocked = await postCreate(
      worker,
      await createBody({ device: dev, nonce: nonceOf(320) }),
      ip,
    );
    expect(blocked.status).toBe(429);
    const later = NOW + 3_600_000;
    setNow(() => later);
    const reopened = await postCreate(
      worker,
      await createBody({ device: dev, nonce: nonceOf(321), ts: BigInt(later) }),
      ip,
    );
    expect(reopened.status).toBe(201);

    const stub = env.IP_LIMITER.getByName(await ipLimiterNameFor(ip));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await runInDurableObject(stub, (_i, state) => {
      expect([...state.storage.kv.list()]).toEqual([]);
    });
  });

  it('router passes Host with a port through and SIG_HTTP verifies against it', async () => {
    const host = 'relay.test:8443';
    const dev = await makeDevice(1);
    const nonce = nonceOf(7);
    const c = b64u(await coupleIdFor(nonce));

    // SIG_CREATE binds the host with its port; the router must not rewrite it.
    const wrongHost = await postCreate(
      worker,
      await createBody({ device: dev, nonce, host: HOST }),
      '198.51.100.7',
      host,
    );
    expect(wrongHost.status).toBe(401);
    const created = await postCreate(
      worker,
      await createBody({ device: dev, nonce, host }),
      '198.51.100.7',
      host,
    );
    expect(created.status).toBe(201);

    // SIG_HTTP against the same host, checked inside the object the router forwards to.
    const path = `/v1/spaces/${c}/devices/me/push`;
    const body = new TextEncoder().encode('{"x":1}');
    const ts = BigInt(NOW);
    const request = async (h: string, signedHost: string, tsv = ts) =>
      new Request(`https://${h}${path}`, {
        method: 'PUT',
        headers: { authorization: await authHeader(dev, 'PUT', path, body, tsv, signedHost) },
      });
    const stub = env.SPACE.getByName(c);
    await runInDurableObject(stub, async (space: Space) => {
      const good = await space.authenticateHttp(await request(host, host), body);
      expect(good.ok).toBe(true);
      if (good.ok) expect(good.device.slot).toBe(0);

      const wrong = await space.authenticateHttp(await request(host, HOST), body);
      expect(wrong.ok).toBe(false);
      if (!wrong.ok) expect(wrong.response.status).toBe(401);

      const skewed = await space.authenticateHttp(await request(host, host, ts - 300_001n), body);
      expect(skewed.ok).toBe(false);
      if (!skewed.ok) {
        expect(await json(skewed.response)).toEqual({
          error: 'clock_skew',
          server_time: String(NOW),
        });
      }

      const unknown = await space.authenticateHttp(
        new Request(`https://${host}${path}`, {
          method: 'PUT',
          headers: {
            authorization: await authHeader(await makeDevice(9), 'PUT', path, body, ts, host),
          },
        }),
        body,
      );
      expect(unknown.ok).toBe(false);

      const tampered = await space.authenticateHttp(
        await request(host, host),
        new TextEncoder().encode('{"x":2}'),
      );
      expect(tampered.ok).toBe(false);
    });
  });
});

describe('ipKey', () => {
  it('keeps an IPv4 address whole and an IPv6 address to its /64', () => {
    expect(ipKey('203.0.113.7')).toBe('v4:203.0.113.7');
    expect(ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('v6:2001:0db8:0001:0002');
    expect(ipKey('2001:db8:1:2::1')).toBe('v6:2001:0db8:0001:0002');
    expect(ipKey('2001:DB8:1:2:ffff::')).toBe('v6:2001:0db8:0001:0002');
    expect(ipKey('2001:db8:1:3::1')).not.toBe(ipKey('2001:db8:1:2::1'));
    expect(ipKey('::1')).toBe('v6:0000:0000:0000:0000');
    expect(ipKey('::ffff:203.0.113.7')).toBe('v4:203.0.113.7');
  });

  it('puts unparseable or missing addresses in one shared bucket', () => {
    expect(ipKey(null)).toBe('unknown');
    expect(ipKey('')).toBe('unknown');
    expect(ipKey('not an ip')).toBe('unknown');
    expect(ipKey('1.2.3')).toBe('unknown');
  });
});

// Mirrors the router's choice of limiter name, so the test can reach the same object.
async function ipLimiterNameFor(ip: string): Promise<string> {
  const { ipLimiterName } = await import('../src/ip-limiter');
  return ipLimiterName(ip);
}
