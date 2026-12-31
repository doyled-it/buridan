# Scrub old keys from the phone database: phone check

Gate S of the `db-scrub` issue. One row, run on the owner's Android phone (GrapheneOS). It is a merge
criterion for this issue. The owner approved this form of the check on 2026-12-22.

## What it proves and what it does not

The release APK is not debuggable, so no tool outside the app can read the database, and the database
is excluded from backup on purpose. The check therefore runs inside the app, on the runtime check
route of a flagged build (`EXPO_PUBLIC_RUNTIME_CHECK=1`), on the scratch database `buridan-selftest.db`
and never the real one. It plants random markers through the real `SqlStore` over the real expo-sqlite
adapter, runs the production delete sequence of "Start a new list" and then a wipe, and inspects the
database image after each.

- Proves: with the same SQLite engine and the same store code the app ships, no planted key or partner
  name stays in the main file image and no frame stays in the log after either path.
- Does not prove: the owner's real old key is gone (it is a planted stand-in, by design), nor that old
  blocks are gone from flash (wear levelling, filesystem journals). The image comes from
  `serializeAsync()`, which equals the file on disk once the log is empty; the log frame count shows
  that it is.

## Build

| Build | Path | Size | SHA-256 |
|---|---|---|---|
| Android flagged APK (`EXPO_PUBLIC_RUNTIME_CHECK=1`, no dev relay) | `app/.scratch/scrub-flagged/buridan.apk` | 41,600,483 bytes | `e83069cc866ccb3363b5c79c43781343dff76c671e8aee04dd60e6ff9efff2ee` |

Built from `feat/db-scrub` at the commit before this one, with `app/scripts/android-build.sh` (arm64, R8 and
resource shrinking on). `verify-backup.mjs` passed in the build. The bundle holds the "Scrub check" button
and its result strings. It has no pairing relay, so it is for this check only.

## Steps and expected result

1. Install the flagged APK (the owner's usual install path).
2. Open the app, then the runtime check route.
3. Tap "Scrub check". It takes a few seconds (it seeds 5000 ideas first).
4. Three lines appear. Expected:
   - `Start a new list: control ok, key gone, name gone, log frames 0`
   - `Wipe: control ok, key gone, name gone, log frames 0`
   - `Scrub: pass (<n> ms for 5000 ideas, <n> free pages)`
5. Record the scrub time and the free page count below.

`control MISSING` means the marker was not found before the delete, so the check could not fail and the
result does not count. `key FOUND` or `name FOUND` or log frames above 0 is a fail; do not merge.

| Row | Where | Result | Date | Evidence |
|---|---|---|---|---|
| Scrub check passes on the phone (both stages, control ok) | Android phone | pending | | |
