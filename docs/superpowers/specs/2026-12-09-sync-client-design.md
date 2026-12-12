# Sync client (stage 1a): design addendum to qr-pairing

Companion to `2026-12-09-qr-pairing-design.md`. The owner folded the long-lived
sync client into the `qr-pairing` issue on 2026-12-09. The pairing part is
approved; this addendum covers the client that keeps two paired phones in sync
and plugs into the pairing driver's `Outbox` port. Contract:
`2026-12-09-sync-protocol.md` sections 3 and 4 (envelope, receiver rules,
counters, `vv`, catch-up, the 24 hour stall warning) and 5.1 (WebSocket), the
primitives in `core/src/sync/`, and the data model in
`2026-12-09-core-data-model.md` (`DraftWriter`, `applyOp`, `stateFrom`).

## Intent

After pairing, each phone must: write local changes as sealed, signed,
counted ops and get them to the relay; receive the partner's ops, check every
one with the receiver rules, and apply the good ones to the data model; survive
going offline, restarts and a misbehaving relay without losing or duplicating
anything; and tell the app what it needs to show (offline, catching up, update
required, a stopped stream, a stalled partner). Success means two clients run by
the real code converge on the same state through the real relay, including when
the relay drops, replays, reorders or swaps things.

## Goals, non-goals, anti-goals

Goals: connect and catch up; the outbox; applying received ops to the data
model with `knownOpTypes` supplied; persisting receiver state, the log and the
outbox; uploading A's pre-pairing ops and the `device_add` for B; the D9 stall
selector; rollback handling; the two-phone simulation of all of it. Everything
sits in `core/src/sync/` behind injected ports, like the pairing driver.

Non-goals: snapshots and compaction (privacy epic), 1b (rotation, removal,
recovery), the policy for when to send a hint or a push (the app's, within D6;
the client only exposes `hint()`), screens, and the app's database adapters
(the `Store` ports are implemented in the app epic).

Anti-goals: an op sent before it is persisted with its counter, an op applied
before its signature and counter pass, a state that depends on relay order,
and a cursor persisted ahead of the ops it covers.

## Approaches

1. **Pure client reducer plus driver over the pairing ports, a single atomic
   `commit` per received batch (chosen).** Same pattern as pairing; the app and
   the simulation run identical code.
2. **Apply ops straight from the socket handler with ad hoc persistence.**
   Smaller, but a crash between "applied" and "saved" duplicates or loses an op,
   and nothing is testable without a socket.
3. **Persist only the raw log and rebuild everything on start.** Simplest
   state, but rebuilding verifies every signature again and grows with the log.

## Design

**Ports.** The pairing ports (`Transport`, `Keys`, `Clock`, `Timer`, `Random`,
`Store`) are reused. `Store` gains one durable, atomic operation,
`commit(batch)`, that writes together: the serialized receiver state, newly
applied ops, outbox changes, the catch-up cursor (`since`) and the local
counter and clock. A crash leaves either the old or the new set, never a mix.

**Receiver state serializer.** `encodeReceiverState` and `decodeReceiverState`
(versioned, bigints as decimal strings, bytes as hex). Decode validates every
field and rejects, because disk is not trusted. A fast-check property test
round-trips random states, including the `hashes` buckets, `pending`, `parked`
and `stopped`.

**Receive path.** Each `ops` frame item runs `parseWire`, then `receiveOp` with
`coupleKey`, `nowMs`, `highestSentCounter` and `knownOpTypes`. The client
processes `[outcome, ...followUps]` for every item: gap-drained and
parked-retried ops arrive only in `followUps`, and `hlc_flagged` carries an op the
receiver already applied, so each of those is applied to the model too (a test
fills a gap and checks the model changes). The data model exports its op-type
set (today only a predicate) so the client cannot forget it, and a test proves a
data op is skipped without it. `applied` ops are mapped to the data model's `Op`
(device hex, counter as number, `Hlc` from the 64-bit value, payload JSON) and
passed to `applyOp`; every applied op also feeds `HlcClock.receive` so a skewed
phone does not lose last-writer-wins after reading the partner's clock. A payload
that is not valid JSON, or fails the model's validator, is a notice and a
consumed counter, never a throw (a hostile partner cannot wedge restarts). The
model's roster function is built from the receiver roster plus our own device, so
our own ops apply before our `device_add` lands.

`skipped_unknown_type` already advanced the counter, so re-feeding the wire is a
no-op. The client keeps the raw wire in `Store` and, after an app update widens
`knownOpTypes`, opens and applies it directly (`parseWire`, `openInner`, `applyOp`),
not through `receiveOp`. `update_required` and `equivocation` stop a stream
(`stopped`, with the raw item); core has no way to clear that today, so this
issue adds `resumeStopped(state, device, ctx)` to the receiver (clears the stop
and re-feeds the stored raw item) for the update case. Equivocation stays
stopped and is shown. `consumed_bad_item` and stopped streams become notices.

**Cursor.** The catch-up cursor (`since`) never passes a frame whose item the
receiver did not retain. `rejected stream_stopped`, `pending_full` and
`dropped_bad_sig` keep nothing, so the persisted cursor is "the lowest
unresolved seq minus 1", the client remembers the seq of the first unretained
frame of each stopped stream, and a resume re-catches-up from there (duplicates
are idempotent). A gap older than `GAP_TIMEOUT_MS` raises the gap notice and
re-requests: reconnect and catch up from the seq of that author's last applied
op, which the client records in the same `commit`. If the relay refuses `hello`
with `rate_limited` and `retry_after_ms` (more than 200 ops behind), the client
waits and retries.

One batch is one `commit`.

**Writing.** `write(draft)` allocates the next counter, computes `vv` from the
partner's highest applied counter (at most `MAX_VV`), seals with a fresh nonce
from `Random`, and persists the sealed wire in the outbox before it sends `put`.
`sealOp` needs a raw signing key and the `Keys` port only signs, so this issue
adds a signer-callback variant of `sealOp` rather than letting the secret key
cross the port. The outbox **keeps the exact wire until its echo returns** (own
ops are included in `ops` frames and the hash must match); an `ack` alone does
not delete it, because a lying relay can ack and drop. `counter_gap` with
`expected > counter` counts as an ack for sending purposes only. `rate_limited`
waits `retry_after_ms`. `too_large` and `unsupported_version` surface as app
status. `quota_full` is the daily cap: the client waits and retries with a long
backoff (the counters are contiguous, so later ops queue behind it) and shows
the status. After a reconnect the client catches up to the relay head before
sending and sets `next = max(local, highest own counter seen verified in the
log) + 1`.

**Rollback.** Detected by `your_last_counter < local highest sent counter` in
`ready` (or `head_seq < cursor`): `head_seq < cursor` alone misses a relay that was
reset and then refilled by partner traffic. The client re-uploads the retained
exact wires (a re-seal would change the nonce and make the partner's receiver
raise an equivocation alarm), resets the cursor and catches up. A higher
`your_last_counter` than we sent is ignored unless those ops verify under our own
key.

**Connection.** Challenge, `hello` with SIG_WS, `ready`, catch-up from the saved
`since`, then live. Reconnect with capped exponential backoff on the `Timer`
port; `clock_skew` from the relay is shown, not retried in a loop.

**Pre-pairing ops (the open spec point, settled here).** A phone is useful
alone (design 7.8), so the creator writes real ops before pairing. They are
numbered like any op (counters `1..n`) and stored unsealed, because nothing may
be sealed under `CK_1` before Yes (6.2 step 7). Counters are stable across an
aborted pairing: a new space has a new key but the same `device_id` and the same
unsealed ops, so every idea id (`device:counter`) is unchanged and nothing needs
rewriting; their `hlc` and (empty) `vv` are fixed at write time, which the
receiver accepts (old HLCs are never flagged and an empty `vv` never exceeds our
counter). At Yes the `Outbox` implementation, in one `commit`, seals every
unsealed op in order with fresh nonces, then the `device_add` for B (authority
1) at the next counter after all of them (ops written during the Yes wait are
sealed too, so it is `n+1` for the `n` ops that exist at that moment), puts all of
them in the normal outbox, and only then reports success to the pairing driver.
The ordinary outbox drain uploads them afterwards, so a crash after `finalize`
and before the upload finishes resumes from `Store`, subject to the daily
`quota_full` rule. B receives A's ops (A is in the welcome roster), then the
`device_add`, and starts catch-up at `since = 0`. The pairing `Outbox` port is
therefore `enqueuePrePairing`, not an awaited upload.

**Selectors.** `status` (offline, connecting, catching up, live), `needsUpdate`,
`notices`, and `partnerStalled(now)` (D9: the partner's newest op has
`vv[me] < c` for an op of ours sent 24 hours ago).

**Simulation (`relay/test/sync-sim.test.ts`, same harness as the pairing
simulation).** Two clients through the real relay: offline edits then
reconnect converge on identical canonical state; simultaneous edits converge;
kill and restart mid-catch-up and between an ack and its commit lose and
duplicate nothing; a relay that drops one frame and serves it later does not wedge
the stream; a relay reset followed by partner traffic triggers re-upload of the
exact wires and no equivocation alarm; a relay that acks and drops is caught by
the missing echo; A killed between `finalize` and the end of the upload resumes; a tampering wrapper around one `Transport` swaps device ids,
replays, reorders and drops frames and the receiver rules hold; relay rollback
re-uploads; a data op is applied only with `knownOpTypes`; a skipped unknown op
is applied after the set widens; the stall selector fires at 24 hours; pre-pairing
ops reach the partner with their original ids, also after one aborted pairing.

## Changes to existing envelope code

All additive and backwards compatible with the 1a vectors and the wire format:
`resumeStopped` in `receive.ts`, a `sealOp` variant that takes a signer callback,
and an exported `knownOpTypes` set in the data model. No op format change.

## What is left to the builder

Names of the events and effects, the backoff constants (in `limits.ts`), the
`commit` batch shape, and the on-disk field names of the serializer.

## Decisions by the owner (2026-12-09)

- **Gate D for this addendum: approved**, with the five stress-test amendments
  recorded above.
- **A joining phone that already has its own ideas keeps them as a read-only
  copy.** The joiner starts from the creator's list; its existing ideas stay on
  the phone as a read-only copy (the same copy that leaving keeps) and can be
  copied into the shared list afterwards. The protocol gives a joiner a fresh
  device in the creator's space and no way to merge a second list, and no
  protocol change is made. **For the `pairing-screens` issue:** the screens must
  say this before the scan.
- **Two pull requests, one issue.** Pairing ships first on `feat/qr-pairing`,
  reviewed and merged on its own. The sync client follows as `feat/sync-client`
  from main after that merge. `qr-pairing` is Done only when both have merged.

## Known limits

- **A `space_deleted` frame proves nothing.** The WebSocket frame carries only `deleted_at`,
  not the `leave_sig` that sync protocol 5.2 and 5.3 require before a space counts as ended, and
  the `SyncTransport` port has no way to fetch the tombstone. So the client treats the frame as a
  hint: it closes the connection, reconnects through the normal backoff and counts the frame
  toward the end-of-space record like a `not_found` handshake, showing `cannot_reach`, never a
  "space deleted" notice. It never stops on the frame alone. A space ends only on repeated
  `not_found` handshakes (24 hours of attempts across at least 3 launches, which
  `endOfSpaceSuspected` reports) and the app decides after it has fetched the tombstone and
  verified `leave_sig` against its roster. That fetch needs a port (or a verifying transport)
  and is deferred to the app epic. A `gone` handshake (the tombstone case) still stops the
  client in the reducer, with the same unauthenticated caveat; the app epic's transport must
  verify before it reports `gone`. The simulation (Task 9) must cover a `space_deleted` frame
  from a lying relay: the client keeps syncing after a reconnect and no data is removed.
- **A write dropped by a fault, `restart()` or `stop()`** resolves `not_started` when no commit
  holding it was issued, and `maybe_saved` with its counter when one was. After a restart a
  `maybe_saved` op may be unsaved if the commit failed, so the app checks the outbox and the log
  for that counter before writing it again: if it is there it is saved once, if not it may be
  written again.
- **A late frame leaves a hole that heals through the gap timer.** When an op arrives after
  later ones from the same author, the stream waits with a gap. The 60 second gap timer drops
  the connection and the client reconnects after a doubled backoff, which delivers the missing
  op. Nothing wedges and nothing is lost; the retained op stays persisted meanwhile.
- **A relay reset that renumbers the log.** After a reset and refill the new seqs can fall below
  a phone's cursor, so its own echo never arrives in a catch-up from that cursor. When the relay
  answers a resent put with `counter_gap` (it already holds the counter) and the echo is
  overdue, the client resets its cursor to 0 and reads the log again, once, until an echo
  lands. The retained wires are kept and nothing is sealed again.
- **A permanently bad row at the cursor can pin catch-up.** An item with no author attribution
  (`dropped_bad_sig`, `pending_full`) is tracked only in the per-connection `holeMin`, so the
  cursor stays at `holeMin - 1` and every reconnect reads again from there. `pending_full` heals
  once the real author's gap timer drains the buffer. A bad-signature row that stays at the cursor
  for good would hold catch-up in place. An honest relay checks signatures before it stores, so
  this needs a hostile or buggy relay; no data is lost and nothing wrongly applies.
- **Partner detection reads only the 8 newest partner ops.** `loadMem` in `sync-driver.ts` tries
  the 8 highest-counter partner ops to learn `partner` and `vvMe`. If all 8 fail to decrypt, the
  `partnerStalled` evidence is dropped until the next partner op arrives. Log ops open under the
  stored key, so this is effectively unreachable. The 8 is a heuristic, not a spec value.
- **`gone` and `space_deleted` are not verified against the tombstone here.** Checking the
  tombstone and `leave_sig` before a space counts as ended belongs to the app epic.
