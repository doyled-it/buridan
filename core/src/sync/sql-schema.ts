// The schema of the SQLite Store and its forward-only migration list (app-runtime design 6.3).
// `meta.schema_version` holds the number of migrations applied. Statements are plain `run` calls
// because a migration runs on a transaction object, which has no `exec`.

/**
 * The stored data cannot be used. `newer_than_build` means the database was written by a newer
 * app (a downgrade); `corrupt_row` means a stored value failed its strict decode. The message
 * names a table and never carries a stored value: the pairing row holds the couple key.
 */
export class StoreSchemaError extends Error {
  readonly kind: 'newer_than_build' | 'corrupt_row';

  /** `where` is a fixed label of this code (a table name), never data read from the database. */
  constructor(kind: 'newer_than_build' | 'corrupt_row', where = 'store') {
    super(
      kind === 'newer_than_build'
        ? 'The database was written by a newer version of the app.'
        : `A stored row is corrupt (${where}).`,
    );
    this.name = 'StoreSchemaError';
    this.kind = kind;
  }
}

/** Migration `i` takes the database from version `i` to `i + 1`. Never edit one that shipped. */
export const MIGRATIONS: readonly (readonly string[])[] = [
  [
    'CREATE TABLE meta (k TEXT PRIMARY KEY, v BLOB)',
    'CREATE TABLE pairing (id INTEGER PRIMARY KEY CHECK (id = 1), body BLOB)',
    `CREATE TABLE sync_set (
       couple_id BLOB PRIMARY KEY,
       receiver TEXT,
       since TEXT,
       local_counter TEXT,
       hlc TEXT,
       first_unretained TEXT,
       last_applied_seq TEXT,
       unreachable TEXT
     )`,
    `CREATE TABLE sync_op (
       couple_id BLOB,
       ord INTEGER,
       device BLOB,
       counter TEXT,
       wire BLOB,
       PRIMARY KEY (couple_id, ord)
     )`,
    `CREATE TABLE outbox (
       couple_id BLOB,
       counter TEXT,
       wire BLOB,
       echoed INTEGER,
       PRIMARY KEY (couple_id, counter)
     )`,
    `CREATE TABLE solo (
       device_id BLOB PRIMARY KEY,
       local_counter TEXT,
       hlc TEXT,
       sealed_into BLOB
     )`,
    `CREATE TABLE solo_op (
       device_id BLOB,
       counter TEXT,
       hlc TEXT,
       op_type INTEGER,
       payload TEXT,
       PRIMARY KEY (device_id, counter)
     )`,
  ],
];

/** The version this build writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;
