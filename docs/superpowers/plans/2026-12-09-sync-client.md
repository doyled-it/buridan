# Sync client (Part B of qr-pairing) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After pairing, two phones write sealed, signed, counted ops, get them to the relay, receive and apply each other's ops, and survive offline periods, restarts, rollback and a misbehaving relay without losing or duplicating anything.

**Architecture:** A pure `SyncClient` reducer plus an async driver over injected ports, the same pattern as the pairing sessions and drivers. One atomic `Store.commit` per received batch. The receiver rules, sealing and wire code stay in `core/src/sync/`; the data model is reached only through `applyOp` and `isKnownType`/a new op-type set. The two-phone simulation runs the real relay.

**Tech Stack:** TypeScript in `core/` (pure, no React Native, Expo, Node or DOM), Vitest, fast-check (already a dev dependency; check before use), the Workers-pool simulation in `relay/test/`. No new third-party dependency: if one seems needed, stop and report.

**Spec:** `docs/superpowers/specs/2026-12-09-sync-client-design.md` (approved, gate D passed 2026-12-09, owner decisions at its end) and `docs/superpowers/specs/2026-12-09-sync-protocol.md` sections 3 to 5.1. Pairing context: `2026-12-09-qr-pairing-design.md`. Data model: `2026-12-09-core-data-model.md`.

## Global Constraints

- `core/src` stays pure: no `Date`, `Math.random`, Node or DOM; time only through the `Clock` and `Timer` ports, randomness only through `Random`.
- `core/src/sync/` is the only crypto and wire code. `relay/src` is untouched and must not import `@buridan/core` (ESLint enforces it); simulation code lives in `relay/test/`.
- The signing secret never crosses a port: `Keys` only signs. Ops are sealed through a signer-callback variant of `sealOp` whose bytes equal `sealOp`'s for the same inputs (the 1a vectors keep passing).
- Anti-goals from the design: an op sent before it is persisted with its counter; an op applied before its signature and counter pass; a state that depends on relay order; a cursor persisted ahead of the ops it covers.
- Nothing is sealed under `CK_1` before the human's Yes (6.2 step 7). Pre-pairing ops are stored unsealed with stable counters `1..n`.
- The outbox keeps the exact wire bytes until the op's echo returns; a re-seal would change the nonce and raise an equivocation alarm on the partner.
- Store contract (from Part A): the driver hands `Store.commit` deep copies and keeps its own copy of what `load` returns (`cloneData` in `core/src/sync/bytes.ts`).
- Notices and errors are closed code sets; never put secrets or relay-supplied text in them.
- No em dashes or emoji anywhere. Conventional Commits, owner identity, no coauthor lines.
- Every new limit is a named constant in `core/src/sync/limits.ts` (backoff base, backoff cap, quota backoff, `GAP_TIMEOUT_MS`, stall window, and the like).
- Names of events, effects, batch fields and on-disk keys are the builder's, within the interfaces below.

## Review Focus

- A crash at every boundary (after `put` before the ack, after the ack before `commit`, mid catch-up, between `finalize` and the end of the upload) loses and duplicates nothing.
- A relay that drops, replays, reorders, swaps device ids, acks and drops, resets or rolls back cannot wedge a stream or make a phone apply a bad op.
- A hostile partner payload (invalid JSON, fails the model validator, unknown type) is a notice and a consumed counter, never a throw and never a stuck restart.
- Gap-drained and parked-retried ops (`followUps`) and `hlc_flagged` ops reach the data model, not just the first outcome.
- Skewed clocks: every applied op feeds `HlcClock.receive` so last-writer-wins survives a partner with a fast clock.
- `quota_full`, `rate_limited` and `too_large` leave later ops queued in order behind the refused one and surface a status.

## File Structure

- `core/src/sync/receive.ts` (modify: `resumeStopped`), `seal.ts` (modify: signer-callback variant), `core/src/payloads.ts` (modify: export the op-type set).
- `core/src/sync/receiver-codec.ts` (new): `encodeReceiverState`, `decodeReceiverState`.
- `core/src/sync/ports.ts` (modify): `Store` gains the sync batch and loads; new `SyncTransport` port for the WebSocket.
- `core/src/sync/sync-client.ts` (new): pure reducer. `core/src/sync/sync-driver.ts` (new): driver, selectors, `write`, `hint`, the real `Outbox`.
- `relay/test/sim/` and `relay/test/sync-sim*.test.ts`: the two-client simulation.
- Tests mirror each file under `core/test/sync/`.

---

### Task B1: Fold in the review Minor (joiner secret buffer)

**Files:** Modify `core/src/sync/joiner-session.ts`; Test `core/test/sync/joiner-session.test.ts`.

- [ ] Test `onScanned zeroes the decoded pairing secret s or hands it to memory.s` (assert no live copy of `s` outside `memory.s` remains after `scanned`, and that `wipe` still zeroes every secret buffer).
- [ ] Zero the decoded `qr.s` in `onScanned` (or let `memory.s` own it, with a single copy). Commit `fix(core): zero the decoded pairing secret after scan`.

### Task B2: Additive envelope and data-model changes

**Files:** Modify `core/src/sync/receive.ts`, `core/src/sync/seal.ts`, `core/src/payloads.ts` (and `core/src/index.ts` if needed); Tests `core/test/sync/receive.test.ts`, `seal.test.ts` (or the nearest existing files), `core/test/payloads.test.ts`.

**Interfaces:**
- Produces `resumeStopped(state: ReceiverState, device: string, ctx: ReceiveContext): ReceiveResult`: clears the stop for `device` (only `update_required` reasons; `equivocation` stays stopped and is returned unchanged) and re-feeds the stored raw item through `receiveOp`.
- Produces `sealOpWith(p: Omit<SealParams, 'signSk'>, sign: (message: Uint8Array) => Uint8Array): Uint8Array` with `sealOp` delegating to it; bytes identical for the same inputs.
- Produces `KNOWN_OP_TYPES: ReadonlySet<number>` in the data model (every type `parseOp` knows, matching `isKnownType`).

- [ ] Tests: `resumeStopped re-feeds the stored item after the set widens`, `resumeStopped leaves an equivocation stopped`, `resumeStopped on a device that is not stopped is a no-op`, `sealOpWith with a signer equals sealOp bytes` (and the existing 1a vector tests still pass), `KNOWN_OP_TYPES matches isKnownType for every OP value and rejects the rest`.
- [ ] Implement; keep the 1a vector file unchanged (`UPDATE_VECTORS` is not used). Commit `feat(core): resumeStopped, sealOpWith and the op-type set`.

### Task B3: Receiver state serializer

**Files:** Create `core/src/sync/receiver-codec.ts`; Test `core/test/sync/receiver-codec.test.ts`; barrel export.

**Interfaces:** `encodeReceiverState(s: ReceiverState): string` and `decodeReceiverState(text: string): ReceiverState` (versioned, bigints as decimal strings, bytes as hex). Decode validates every field and throws a closed-code error on any problem (disk is not trusted).

- [ ] Tests: a fast-check round trip over random states including `hashes` buckets, `pending`, `parked` and `stopped`; `decode rejects a wrong version`, `rejects a negative or non-decimal counter`, `rejects bad hex and wrong byte lengths`, `rejects an unknown stop reason`, `rejects extra or missing fields`, `decode of encode of a real receiver state from the 1a vectors equals the original`.
- [ ] Commit `feat(core): receiver state serializer`.

### Task B4: Sync ports and the batch shape

**Files:** Modify `core/src/sync/ports.ts`, `core/test/sync/fakes.ts`; Test `core/test/sync/sync-ports.test.ts`.

**Interfaces:**
- `Store` gains `loadSync(coupleId): Promise<PersistedSync | null>` and `commit` accepts a `sync?` part: serialized receiver state, newly applied ops (wire kept, so a widened `knownOpTypes` can re-open them), outbox changes (add with exact wire, mark echoed, remove), the cursor (`since`), local counter and HLC, per-stream first-unretained seq, the last applied seq per author, the unsealed pre-pairing ops. One `commit` is atomic.
- `SyncTransport` port: `open(p: { coupleId; deviceId; since }): Promise<SyncConnection>`; `SyncConnection` yields typed frames (`ready`, `ops`, `caught_up`, `ack`, `nack`, `hint`, `space_deleted`, closed with a code including `clock_skew` and `rate_limited` with `retry_after_ms`), and offers `put(id, wire)`, `hint()`, `close()`. The SIG_WS signature is made by the driver through `Keys.sign` from the `challenge` it is handed.
- Fakes: `FakeStore` (copy-in, copy-out, plus the reference-keeping variant already in fakes), `FakeSyncTransport` scripted per test.

- [ ] Tests: batch atomicity in `FakeStore` (a failing commit leaves the old set), copy contract on every new field.
- [ ] Commit `feat(core): sync ports and the commit batch`.

### Task B5: SyncClient reducer, connection and catch-up

**Files:** Create `core/src/sync/sync-client.ts`; Test `core/test/sync/sync-client.test.ts`.

**Interfaces:** `step(state, event, now): { state; effects }`, exported as `syncStep`. Events cover: start, connection opened, `ready`, `ops` frame, `caught_up`, closed, timer fired. Effects cover: open connection, send hello answer, commit, set or cancel timer, notice.

- [ ] Tests: `connect then hello then ready then catch up from the saved since`, `reconnect uses capped exponential backoff`, `clock_skew is shown and not retried in a loop`, `rate_limited hello waits retry_after_ms then retries`, `cursor is the lowest unresolved seq minus 1 and never passes an unretained frame` (stopped stream, pending_full, dropped_bad_sig), `a resume re-catches-up from the first unretained seq of that stream`, `a gap older than GAP_TIMEOUT_MS raises the gap notice and reconnects from that author's last applied seq`, `one received batch is one commit`.
- [ ] Commit `feat(core): sync client reducer (connection, catch-up, cursor)`.

### Task B6: Receive path into the data model

**Files:** Modify `core/src/sync/sync-client.ts`; Create `core/src/sync/model-bridge.ts`; Test `core/test/sync/receive-path.test.ts`.

**Interfaces:** `toModelOp(outcome: OpFields): Op` (device hex, counter as number, `Hlc` from the 64-bit value, payload JSON); a roster function built from the receiver roster plus our own device; HLC observe step feeding `HlcClock.receive`.

- [ ] Tests: `each ops item runs parseWire then receiveOp with coupleKey, nowMs, highestSentCounter and KNOWN_OP_TYPES`, `gap-drained and parked-retried ops (followUps) are applied to the model`, `hlc_flagged ops are applied to the model too`, `a data op is skipped without knownOpTypes` and `applied after the set widens (parseWire, openInner, applyOp from the stored wire, not through receiveOp)`, `update_required and equivocation stop a stream and become notices`, `resumeStopped clears an update stop after widening`, `invalid JSON payload is a notice and a consumed counter, never a throw`, `a payload failing the model validator is the same`, `our own ops apply before our device_add lands`, `every applied op feeds HlcClock.receive so a fast partner clock does not lose LWW`.
- [ ] Commit `feat(core): receive path into the data model`.

### Task B7: Writing, outbox, ack, echo and rollback

**Files:** Modify `core/src/sync/sync-client.ts`; Test `core/test/sync/write-path.test.ts`.

**Interfaces:** event `write(draft)`; effects persist the sealed wire (exact bytes, through `sealOpWith` and `Keys.sign`, nonce from `Random`) in the outbox in one `commit` before `put` is sent.

- [ ] Tests: `write allocates the next counter and computes vv from the partner's highest applied counter (at most MAX_VV)`, `the sealed wire is committed before put is sent`, `ack alone does not delete the outbox entry; the echo with a matching hash does`, `counter_gap with expected > counter counts as an ack for sending only`, `rate_limited waits retry_after_ms and keeps order`, `too_large and unsupported_version surface as status`, `quota_full backs off long, keeps later ops queued behind it, and shows the status`, `after a reconnect the client catches up before sending and next = max(local, highest own counter seen verified in the log) + 1`, `rollback: your_last_counter < local highest sent re-uploads the exact retained wires (no re-seal), resets the cursor and catches up`, `head_seq < cursor alone is also a rollback signal`, `a higher your_last_counter than we sent is ignored unless those ops verify under our own key`, `an ack-and-drop relay is caught by the missing echo`.
- [ ] Commit `feat(core): sync client write path, outbox and rollback`.

### Task B8: Driver, selectors and the real Outbox

**Files:** Create `core/src/sync/sync-driver.ts`; Test `core/test/sync/sync-driver.test.ts`.

**Interfaces:** `createSyncClient(ports, ui, config): SyncClient` with `start()`, `stop()`, `write(draft)`, `hint()`, `restart()`; selectors `status` (offline, connecting, catching up, live), `needsUpdate`, `notices`, `partnerStalled(now)` (the partner's newest op has `vv[me] < c` for an op of ours sent 24 hours ago, D9); the real `Outbox` implementing `enqueuePrePairing` idempotently: in one `commit`, seals every unsealed op in order with fresh nonces, then `device_add` for B (authority 1) at the next counter, puts all in the outbox, then resolves. Pre-pairing `write` stores ops unsealed with counters `1..n`. Same serial queue, answer-event refusal, zero-fill and copy-at-commit discipline as the pairing drivers.

- [ ] Tests: `commit rejects: no put is sent`, `a throwing effect leaves the persisted state unchanged`, `dispatch refuses answer events`, `enqueuePrePairing seals unsealed ops in order and device_add lands at n+1, in one commit`, `enqueuePrePairing twice does not duplicate`, `ops written during the Yes wait are sealed too`, `counters and ids of pre-pairing ops are stable across an aborted pairing and a second pairing`, `partnerStalled fires at 24 hours`, `needsUpdate follows update_required`, `restart resumes from Store at every boundary named in Review Focus`.
- [ ] Commit `feat(core): sync driver, selectors and the pre-pairing outbox`.

### Task B9: Two-client simulation, convergence and restarts

**Files:** Create `relay/test/sim/sync-phone.ts`, `relay/test/sync-sim.test.ts`; Modify `relay/test/sim/transport.ts` (a `SyncTransport` over a real WebSocket).

- [ ] Tests, each asserting phone state and relay side: `offline edits then reconnect converge on identical canonical state`, `simultaneous edits converge`, `kill and restart mid-catch-up loses and duplicates nothing`, `kill between an ack and its commit loses and duplicates nothing`, `a relay that drops one frame and serves it later does not wedge the stream`, `pre-pairing ops reach the partner with their original ids, also after one aborted pairing`, `A killed between finalize and the end of the upload resumes`, `the stall selector fires at 24 hours`.
- [ ] Commit `test(relay): two-client sync simulation`.

### Task B10: Adversarial relay scenarios and notes

**Files:** Modify `relay/test/sync-sim.test.ts` (or a sibling `sync-sim-attacks.test.ts`), `AGENTS.md`.

- [ ] Tests: `a relay reset followed by partner traffic re-uploads the exact wires and raises no equivocation alarm`, `relay rollback re-uploads`, `a relay that acks and drops is caught by the missing echo`, `a tampering Transport wrapper that swaps device ids, replays, reorders and drops frames leaves the receiver rules intact`, `a data op is applied only with knownOpTypes and a skipped unknown op is applied after the set widens`, `a hostile payload from the partner is a notice and the stream continues`.
- [ ] `AGENTS.md`: the sync client files and ports, the simulation location, and the rule that a change to the receive path, the write path or the relay's ops routes re-runs `sync-sim*.test.ts`.
- [ ] Commit `test(relay): sync client adversarial scenarios` and `docs: sync client notes in AGENTS.md`.
