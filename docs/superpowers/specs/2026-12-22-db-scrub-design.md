# Scrub old keys from the phone database: design

Issue `db-scrub` (app epic, v0.1). Owner decision 2026-12-21: a v0.1 issue before the two weeks of
real use, not part of PR #37. Base: `feat/pairing-screens`. Gate S is one Android phone check; there
is no new screen.

## What is wrong today

`SqlStore.wipe()` already runs `PRAGMA secure_delete = ON`, `VACUUM` and a truncating checkpoint, and
`core/test/sync/sql-store.test.ts` searches the raw files after it. Two other paths that delete the
old couple's data do not:

1. "Start a new list" on an ended copy (`AppSession.archiveEndedAndStartSolo`) commits
   `{ pairing: null, dropSync, solo }`. The `pairing` row holds the couple key `CK` and the roster.
   The delete leaves both in free pages of the main file and in WAL frames until the file is next
   compacted, which may be never.
2. After that commit the app overwrites `meta['ended']` with the sentinel `0:self` (`SqlStore` cannot
   delete the row) and overwrites `meta['partner_name']` with the empty string. The old partner name
   stays in a free page or a WAL frame.

Leave itself keeps the pairing row on purpose (the read-only copy needs `CK` to read the sync set), so
the key is removed at "Start a new list" or at a wipe. Wipe is already covered. Out of scope: the
`pairing` record's earlier phases (in-progress pairing secrets replaced by the final record), which
this issue does not name; see Open question 2.

## Design

### Core (`core/src/sync/sql-store.ts`)

- `scrub()`: `VACUUM`, then `PRAGMA wal_checkpoint(TRUNCATE)`. The pragma returns `busy`; a non-zero
  `busy` means a reader blocked the truncate, so `scrub()` rejects with `ScrubIncomplete` (a fixed
  message, never a stored value). On success it deletes `meta['scrub_pending']`.
- `commit(batch)`: when the batch deletes sensitive rows (`dropSync` is set, or `pairing === null`),
  the transaction first sets `PRAGMA secure_delete = ON`, and its last statement writes
  `meta['scrub_pending'] = '1'`. After the transaction commits, `commit` calls `scrub()`. A scrub
  failure does not reject the commit (the data change landed, and callers already treat a rejection
  as "may or may not have landed"); it leaves the flag set.
- `clearEnded()` and `clearPartnerName()`: delete the `meta` row (secure delete on) and set the flag.
  They do not scrub; the caller scrubs once at the end.
- `createSqlStore` runs `scrub()` at open when the flag is set, ignoring a failure (the next open
  retries). This covers a kill between the commit and the scrub.
- `wipe()` is unchanged (it clears the flag with the rest of `meta`).
- Flag format: one fixed row, value `'1'`, no secret. It is not read by anything else.

### App (`app/src/runtime/app-session.ts`)

- `clearEndedRow` calls `sql.clearEnded()` instead of writing `ENDED_CLEARED`. The reader keeps
  treating `0:self` as "no end" for rows written by earlier builds. `ENDED_CLEARED` is no longer
  written.
- `archiveEndedAndStartSolo`: after the commit, `clearEndedRow()`, `clearPartnerName()`, then
  `sql.scrub()` (best effort, same try/catch style as the other post-commit steps, because a failure
  is retried at the next open).
- `AppSession` and the ports do not change. `Store` (the core port) does not change, so the fakes and
  the store contract tests stay as they are.

### Phone check (Gate S), Android only

The owner's GrapheneOS phone runs a release APK, which is not debuggable, so `adb run-as` and
`adb backup` cannot read the database (and the database is excluded from backup on purpose). The
check therefore runs inside the app, on the runtime check route (flagged build only, as today):

- A new button, "Scrub check", on the scratch database `buridan-selftest.db` (never the real one).
  It builds a real `SqlStore` over the real `expoSqlDb` adapter, plants a random 32 byte marker as
  `coupleKeyCk` in a `final` pairing record, rewrites it a few times and plants a marker partner
  name, then asserts as a control that `serializeAsync()` of the database contains the marker.
- It then runs the production sequence (`commit({ pairing: null, dropSync, solo })`, `clearEnded`,
  `clearPartnerName`, `scrub`) and repeats with `wipe()` for a second marker. After each it checks that
  the serialized main file image holds neither marker nor the name, that
  `PRAGMA wal_checkpoint(PASSIVE)` reports zero log frames, and prints `freelist_count`.
- The result is plain text, pass or fail per row. The marker is random per run and is never logged
  or shown.

Limits, stated plainly: the check runs the same `SqlStore` code and the same SQLite engine the app
uses, on a scratch file, not the owner's real old key. `serializeAsync()` returns the logical
database image, which equals the main file once the WAL is empty; the zero frame count proves the
WAL is empty. Reading the real files from outside the app needs a debuggable build, which this issue
does not add.

### Tests

- Core: plant the key, rewrite it, commit `{ pairing: null, dropSync }`, search the raw main file and
  WAL for the key (a control proves the planted bytes are findable first). A failing `VACUUM` leaves
  the flag, and a reopen scrubs. A blocked checkpoint rejects `ScrubIncomplete`. `clearEnded` and
  `clearPartnerName` remove the rows. `0:self` still reads as "no end".
- App: `archive-ended-session.test.ts` expects `clearEnded`, `clearPartnerName` and `scrub` in order
  after the commit, and the session still succeeds when scrub fails.
  `platform-sql-db.test.ts` pins the statement order on the mocked engine.
- Relay simulation (`pnpm --filter @buridan/relay test`) and `pnpm check` before the review gate. The
  simulation uses core fakes, not `SqlStore`, so it cannot catch a regression here; it is run because
  the issue and `AGENTS.md` ask for it after a change to the sync core.

## Open questions for the owner

1. Is a runtime check button on a scratch database an acceptable Gate S, or must the check read the
   real files of a real old key (which needs a debuggable build)?
2. Should an overwritten in-progress pairing record (inviter or joiner phases before `final`) also be
   scrubbed? It costs a VACUUM on every pairing step. Recommendation: no, not in this issue.

## Stress-test result

Review: Self-review by the proposer. The worker brief forbids helper agents, so no fresh agent ran.

Challenges and what changed:

1. The whole design leans on SQLite behaving on the phone as it does under `node:sqlite`. The
   `secure_delete` pragma inside expo-sqlite's exclusive transaction and the checkpoint on a second
   connection are unproven on a device. The Gate S control (marker found before the scrub, gone after)
   is the check that can change the decision. Kept.
2. A checkpoint that is blocked looks like success if only the return code is read. `scrub()` reads
   the `busy` column and retries once before rejecting. Added.
3. Cold-start cost: a pending scrub runs at open, and VACUUM on a large list could slow that boot.
   It only runs after an interrupted "Start a new list". The phone check prints the scrub time on a
   5000 idea scratch database. Added.
4. The check proves the scratch file, not the real old key. Accepted as a stated limit; Open
   question 1 asks the owner.
5. Free pages are cleared, not flash. Wear levelling and filesystem journalling can keep old blocks
   that no SQLite call reaches. The database is excluded from backup and the app sandbox is encrypted
   at rest on the phone; this issue does not claim more than "no bytes in the SQLite files".

Revised recommendation: keep the design with items 2 and 3 added.
