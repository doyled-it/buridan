// SQLite tables of one couple's Space object. The schema is lazy: a Space for an unknown couple
// id has no tables and every probe of it is a read of sqlite_master and nothing else. The tables
// are created by `createSchema`, called only from a valid `POST /v1/spaces`.
//
// Counters and sequence numbers stay far below 2^53 (counters rise by one per accepted op), so
// plain SQLite integers are safe. A counter near the u64 limit only ever arrives as input and is
// compared as a bigint before anything is stored.

/** Names of every table this schema creates (tests and the existence probe use it). */
export const TABLES = [
  'space',
  'devices',
  'ops',
  'invite',
  'joins',
  'push',
  'push_tickets',
  'counters',
  'tombstone',
] as const;

const STATEMENTS = [
  // One row: the couple's identity and lifecycle.
  `CREATE TABLE space (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    schema_version INTEGER NOT NULL,
    couple_id BLOB NOT NULL,
    couple_nonce BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    unpaired_expires_at INTEGER NOT NULL,
    paired_at INTEGER,
    last_activity INTEGER NOT NULL
  )`,
  // One device per slot. last_counter makes the counter check O(1); no MAX() over the log.
  // last_seq is the seq of that last accepted op, so an identical resend is answered without a
  // second index on the log. Both change in the one UPDATE of a put.
  `CREATE TABLE devices (
    slot INTEGER PRIMARY KEY CHECK (slot IN (0, 1)),
    device_id BLOB NOT NULL UNIQUE,
    sign_pk BLOB NOT NULL,
    dr BLOB NOT NULL,
    last_counter INTEGER NOT NULL DEFAULT 0,
    last_seq INTEGER NOT NULL DEFAULT 0,
    registered_at INTEGER NOT NULL
  )`,
  // The operation log. seq is the rowid (no AUTOINCREMENT, which would write a second row) and
  // there is no secondary index, so one put writes one ops row plus three counter updates: the
  // stored bytes, the day's op count and the device's last counter. Four rows in all.
  `CREATE TABLE ops (
    seq INTEGER PRIMARY KEY,
    device_id BLOB NOT NULL,
    counter INTEGER NOT NULL,
    env BLOB NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE invite (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    verifier BLOB NOT NULL,
    kind INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    wrong_tokens INTEGER NOT NULL DEFAULT 0,
    burned INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE joins (
    join_id BLOB PRIMARY KEY,
    status TEXT NOT NULL,
    dr_joiner BLOB NOT NULL,
    name_nonce BLOB NOT NULL,
    name_ct BLOB NOT NULL,
    mac BLOB NOT NULL,
    sig_join BLOB NOT NULL,
    welcome BLOB,
    welcome_sig BLOB,
    -- SHA-256 of the welcome and its signature as the inviter approved them. It outlives the
    -- welcome itself, so a repeated approve is recognised after the joiner deleted the welcome.
    decision_hash BLOB,
    confirm BLOB,
    -- The first second-join attempt (JSON of the join fields), kept so the inviter still learns
    -- of it after a reconnect.
    extra TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  // One row per device that registered a token. `pending` is the one held-push flag of a phone in
  // its quiet range and `flush_at` is when the range ends (ms); both stay 0 otherwise. The
  // interval between a phone's own hints is a counter, since a phone without a token sends hints.
  `CREATE TABLE push (
    device_id BLOB PRIMARY KEY,
    platform TEXT NOT NULL,
    token TEXT NOT NULL,
    quiet_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_start INTEGER NOT NULL DEFAULT 0,
    quiet_end INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 0,
    flush_at INTEGER NOT NULL DEFAULT 0
  )`,
  // A push the provider accepted and has not yet given a receipt for. The token is kept so that a
  // receipt only ever deletes the token that was sent to, not a newer one.
  `CREATE TABLE push_tickets (
    ticket TEXT PRIMARY KEY,
    device_id BLOB NOT NULL,
    token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    due_at INTEGER NOT NULL
  )`,
  // Named counters: ops_day (UTC day number), ops_today, stored_bytes, push_window (ms the current
  // budget window opened), push_count (pushes in it), last_catchup:<device id, base64url> (ms of
  // that device's last full catch-up) and last_hint:<device id, base64url> (ms of its last hint
  // that reached the push path).
  `CREATE TABLE counters (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  )`,
  `CREATE TABLE tombstone (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    couple_id BLOB NOT NULL,
    deleted_at INTEGER NOT NULL,
    device_id BLOB NOT NULL,
    leave_sig BLOB NOT NULL
  )`,
];

/** Create every table. Run once, inside the creating transaction. */
export function createSchema(exec: (sql: string) => void): void {
  for (const statement of STATEMENTS) exec(statement);
}

/**
 * Migration steps for an existing couple, oldest first: STEPS[0] takes version 1 to 2. Version 1
 * is the first schema, so the list is empty. Add a step here when a table changes and the
 * version above follows from the length.
 */
const STEPS: Array<(exec: (sql: string) => void) => void> = [];

/** Bring an existing couple's tables from version `from` up to SCHEMA_VERSION. */
export function migrate(exec: (sql: string) => void, from: number): void {
  for (const step of STEPS.slice(from - 1)) step(exec);
}

export const SCHEMA_VERSION = STEPS.length + 1;
