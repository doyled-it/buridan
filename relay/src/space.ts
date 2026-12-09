import { DurableObject } from 'cloudflare:workers';
import { now } from './clock';
import { readBodyLimited } from './body';
import { errorResponse } from './errors';
import {
  CLOCK_SKEW_MAX,
  JSON_BODY_MAX,
  PROTO_MAX,
  PROTO_MIN,
  PUBLIC_LIMITS,
  UNPAIRED_TTL,
} from './limits';
import { SCHEMA_VERSION, createSchema, migrate } from './schema';
import {
  coupleIdOf,
  deviceIdOf,
  fromB64u,
  originOf,
  parseDr,
  parseU64,
  sigCreateInput,
  sigHttpInput,
  verifyStrict,
} from './wire';

/** A device registered in this space. */
export interface AuthedDevice {
  slot: number;
  deviceId: Uint8Array;
  signPk: Uint8Array;
}

export type AuthResult = { ok: true; device: AuthedDevice } | { ok: false; response: Response };

type SqlValue = ArrayBuffer | string | number | null;

/** An exact ArrayBuffer for a SQL binding, whatever view the bytes live in. */
function ab(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function bytesOf(value: unknown): Uint8Array {
  return new Uint8Array(value as ArrayBuffer);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** The Host the caller used: the header, else the request URL's host (which keeps a port). */
export function hostOf(request: Request): string {
  return request.headers.get('host') ?? new URL(request.url).host;
}

/**
 * One couple. Every state change of the couple runs here, so the object serializes them.
 *
 * The schema is lazy. A Space that was never created holds no tables, and a request to it reads
 * at most sqlite_master and writes nothing. Tables appear only in a valid `POST /v1/spaces`.
 */
export class Space extends DurableObject {
  /** Whether this couple has been created (its tables exist). */
  private created: boolean;
  /** Rows written and read by this instance's SQL, for the cost tests. */
  rowsWritten = 0;
  rowsRead = 0;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.created = this.probeCreated();
    if (this.created) this.migrateIfNeeded();
  }

  /** Run one statement to completion and count its rows. */
  private sql(query: string, ...bindings: SqlValue[]): Record<string, SqlValue>[] {
    const cursor = this.ctx.storage.sql.exec<Record<string, SqlValue>>(query, ...bindings);
    const rows = cursor.toArray();
    this.rowsWritten += cursor.rowsWritten;
    this.rowsRead += cursor.rowsRead;
    return rows;
  }

  /** The only thing an unknown couple ever costs: one look at sqlite_master. */
  private probeCreated(): boolean {
    return (
      this.sql("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'space'")
        .length > 0
    );
  }

  private migrateIfNeeded(): void {
    const row = this.sql('SELECT schema_version FROM space WHERE id = 1')[0];
    const from = Number(row?.schema_version ?? SCHEMA_VERSION);
    if (from >= SCHEMA_VERSION) return;
    this.ctx.storage.transactionSync(() => {
      migrate((statement) => void this.sql(statement), from);
      this.sql('UPDATE space SET schema_version = ? WHERE id = 1', SCHEMA_VERSION);
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/v1/spaces') {
      return this.create(request);
    }
    // The other routes arrive with the later tasks. Until then, and for a couple that was never
    // created, the answer comes from memory: no storage is touched.
    return errorResponse('not_found');
  }

  /** `|ts - now|` must be within the window, else clock_skew with the relay's time. */
  private checkSkew(ts: bigint): Response | null {
    const t = now();
    const diff = ts > BigInt(t) ? ts - BigInt(t) : BigInt(t) - ts;
    if (diff > BigInt(CLOCK_SKEW_MAX)) {
      return errorResponse('clock_skew', { server_time: String(t) });
    }
    return null;
  }

  /**
   * Check `Authorization: Buridan device=<id>, ts=<ms>, sig=<b64u>` against SIG_HTTP and the
   * registered device. Not a route yet: later tasks call it for every authenticated HTTP call.
   * The host and path come from the request as the object received it, which the router
   * forwarded unchanged.
   */
  async authenticateHttp(request: Request, body: Uint8Array): Promise<AuthResult> {
    const fail = (response: Response): AuthResult => ({ ok: false, response });
    if (!this.created) return fail(errorResponse('not_found'));
    const header = request.headers.get('authorization') ?? '';
    const match = /^Buridan device=([A-Za-z0-9_-]+), ts=([0-9]+), sig=([A-Za-z0-9_-]+)$/.exec(
      header,
    );
    if (!match) return fail(errorResponse('unauthenticated'));
    const deviceId = fromB64u(match[1]!);
    const ts = parseU64(match[2]!);
    const sig = fromB64u(match[3]!);
    if (!deviceId || deviceId.length !== 16 || ts === null || !sig) {
      return fail(errorResponse('unauthenticated'));
    }
    const skew = this.checkSkew(ts);
    if (skew) return fail(skew);
    const row = this.sql('SELECT slot, sign_pk FROM devices WHERE device_id = ?', ab(deviceId))[0];
    if (!row) return fail(errorResponse('unauthenticated'));
    const signPk = bytesOf(row.sign_pk);
    const input = sigHttpInput(
      originOf(hostOf(request)),
      request.method,
      new URL(request.url).pathname,
      ts,
      body,
    );
    if (!verifyStrict(sig, input, signPk)) return fail(errorResponse('unauthenticated'));
    return { ok: true, device: { slot: Number(row.slot), deviceId, signPk } };
  }

  /** `POST /v1/spaces`: register slot 0 and create the tables. Idempotent for the same body. */
  private async create(request: Request): Promise<Response> {
    const raw = await readBodyLimited(request, JSON_BODY_MAX);
    if (!raw) return errorResponse('too_large');
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      return errorResponse('bad_request');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return errorResponse('bad_request');
    }
    const body = parsed as Record<string, unknown>;

    const bytesField = (name: string, length: number): Uint8Array | null => {
      const value = body[name];
      if (typeof value !== 'string') return null;
      const bytes = fromB64u(value);
      return bytes && bytes.length === length ? bytes : null;
    };
    const coupleId = bytesField('couple_id', 16);
    const coupleNonce = bytesField('couple_nonce', 32);
    const drBytes = bytesField('DR', 1265);
    const sig = bytesField('sig', 64);
    const ts = typeof body.ts === 'string' ? parseU64(body.ts) : null;
    if (!coupleId || !coupleNonce || !drBytes || !sig || ts === null) {
      return errorResponse('bad_request');
    }
    if (typeof body.proto !== 'number' || !Number.isInteger(body.proto)) {
      return errorResponse('bad_request');
    }
    if (body.proto < PROTO_MIN || body.proto > PROTO_MAX) {
      return errorResponse('unsupported_version', { min: PROTO_MIN, max: PROTO_MAX });
    }

    const skew = this.checkSkew(ts);
    if (skew) return skew;

    if (!sameBytes(coupleId, coupleIdOf(coupleNonce))) return errorResponse('bad_request');
    const dr = parseDr(drBytes);
    if (!dr || dr.slot !== 0 || !sameBytes(dr.deviceId, deviceIdOf(dr.signPk))) {
      return errorResponse('bad_request');
    }
    const input = sigCreateInput(coupleId, coupleNonce, drBytes, ts, originOf(hostOf(request)));
    if (!verifyStrict(sig, input, dr.signPk)) return errorResponse('unauthenticated');

    // No await from here to the end: the check and the writes cannot interleave with another call.
    if (this.created) return this.createAgain(coupleNonce, drBytes);

    const t = now();
    const expires = t + UNPAIRED_TTL;
    this.ctx.storage.transactionSync(() => {
      createSchema((statement) => void this.sql(statement));
      this.sql(
        `INSERT INTO space (id, schema_version, couple_id, couple_nonce, created_at,
           unpaired_expires_at, last_activity) VALUES (1, ?, ?, ?, ?, ?, ?)`,
        SCHEMA_VERSION,
        ab(coupleId),
        ab(coupleNonce),
        t,
        expires,
        t,
      );
      this.sql(
        `INSERT INTO devices (slot, device_id, sign_pk, dr, last_counter, registered_at)
         VALUES (0, ?, ?, ?, 0, ?)`,
        ab(dr.deviceId),
        ab(dr.signPk),
        ab(drBytes),
        t,
      );
    });
    this.created = true;
    return this.createdResponse(expires);
  }

  /** A second create for an existing couple: 201 again for the same nonce and DR, else exists. */
  private createAgain(coupleNonce: Uint8Array, drBytes: Uint8Array): Response {
    const space = this.sql(
      'SELECT couple_nonce, unpaired_expires_at, paired_at FROM space WHERE id = 1',
    )[0];
    const device = this.sql('SELECT dr FROM devices WHERE slot = 0')[0];
    const tombstone = this.sql('SELECT 1 AS found FROM tombstone LIMIT 1');
    if (
      !space ||
      !device ||
      tombstone.length > 0 ||
      space.paired_at !== null ||
      !sameBytes(bytesOf(space.couple_nonce), coupleNonce) ||
      !sameBytes(bytesOf(device.dr), drBytes)
    ) {
      return errorResponse('exists');
    }
    return this.createdResponse(Number(space.unpaired_expires_at));
  }

  private createdResponse(unpairedExpiresAt: number): Response {
    return new Response(
      JSON.stringify({ limits: PUBLIC_LIMITS, unpaired_expires_at: String(unpairedExpiresAt) }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  }
}
