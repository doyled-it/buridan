# Solo write performance plan

Problem: every solo-mode write commits the whole solo record (`DELETE FROM solo_op` plus one
insert per op, n+3 statements), then `AppSession.reloadSolo` reloads and replays every op. Cost
grows with the number of ideas (measured 0.94 s per add at 850 ideas on a Pixel 9 Pro).

Goal: a solo write costs a constant number of store statements, does not replay the log, and keeps
the same crash safety and the same pre-pairing outbox.

Scope note: `listState` and `deriveRows` (`app/src/ideas/derive.ts`) exist only on the unmerged
`feat/ideas-screens` branch. This issue fixes core and the app session on main. The cheap emptiness
check in `listState` is a follow-up on the ideas branch.

## Design

- `StoreBatch.soloAppend { deviceId, fromCounter, localCounter, hlc, ops }`: inserts the new op
  rows and upserts the head in one transaction. The commit checks inside the transaction that the
  record is at `fromCounter` and not sealed, and rejects (nothing applied) otherwise. The upsert
  keeps `sealed_into`. `solo` (whole replace) stays for the pre-pairing outbox.
- `Store.loadSoloHead(deviceId)`: the record without its ops (one statement), copies out.
- `SoloWriter`: checks the whole record once per writer (`checkSolo`), then each write reads the
  head, trusts the cached check while `localCounter` matches, and commits `soloAppend`. A head that
  moved, or a failed commit, drops the cache and falls back to a full read.
- `applySoloOp` in `solo-model.ts`: one-op version of the `modelFromSolo` loop, shared with it.
- `AppSession.write`: after `ok`, applies the op to the in-memory model in place (the paired
  model is already changed in place). `maybe_saved` still does a full `reloadSolo`.

## Tasks

1. Store contract: `soloAppend` and `loadSoloHead` in `ports.ts`, `FakeStore`, `SqlStore`,
   `CrashStore` (relay test helper), contract tests, statement-count and atomicity tests.
2. Solo writer on `soloAppend`: constant statements at n = 1000, restart safety, closed record,
   failed commit readback, equivalence of the stored record with the old path.
3. Pre-pairing equivalence: pairing after many solo writes seals the same outbox as before
   (golden captured from the old path).
4. `applySoloOp` and the app session: no `reloadSolo` on a normal write; model equals a replay.
5. Benchmark script `core/scripts/solo-write-bench.mjs` style test (no timing asserts): per-write
   ms at n = 100, 1000, 5000, before and after.
6. `pnpm check`, relay simulations, review, PR, flagged APK.
