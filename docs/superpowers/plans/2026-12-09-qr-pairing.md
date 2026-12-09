# QR pairing and sync client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two phones pair with one scan and one yes/no tap and then keep their lists in sync through the relay, with the same core code running in the app and in a two-phone simulation against the real relay object.

**Architecture:** Pure session reducers (`InviterSession`, `JoinerSession`, later `SyncClient`) in `core/src/sync/`, plus drivers that execute their effects over injected ports (`Transport`, `Keys`, `Clock`, `Timer`, `Random`, `Store`, `Outbox`). Simulation tests run in `relay/test/` in the Workers pool; `relay/src` stays independent of `core`.

**Tech Stack:** TypeScript, vitest and fast-check, `@noble/*` as already pinned in `core`, Cloudflare Workers vitest pool for the simulation. No new third-party dependency.

**Spec:** `docs/superpowers/specs/2026-12-09-qr-pairing-design.md` (approved, gate D passed 2026-12-09, including its five stress-test amendments), `docs/superpowers/specs/2026-12-09-sync-client-design.md` (Part B; gate D addendum pending, do not start Part B before root records it), `docs/superpowers/specs/2026-12-09-sync-protocol.md` sections 3 to 6.

## Global Constraints

- `core/src/` stays pure: no `Date`, `Math.random`, `crypto.getRandomValues`, DOM or Node types; time and randomness arrive as arguments or ports (ESLint enforces it). Async drivers are allowed.
- `core/src/sync/` is the only crypto and wire code. Secrets (`s`, `sk`, `mk`, `kn`, `CK`, KEM secret key) never leave the `Store` or a zeroed buffer; never logged.
- Spec 6.2 ordering is enforced by effect order: the lock is persisted before the Allow prompt; nothing is sealed or uploaded under `CK_1` before Yes; the QR regenerates only in `invite`; an invalid CONFIRM is ignored in `allowed`; a different valid second join alarms and aborts, an identical redelivery is ignored.
- Restart rule: with the lock present A resumes (`locked`: re-emit Allow; `allowed`: keep waiting inside the remaining `YESNO_TTL`); without it `locked` aborts and `allowed` discards the space (`inviterOnRestart`, unchanged).
- Constants: `QR_TTL` 2 min, `YESNO_TTL` 2 min, `WELCOME_WAIT` 30 s, `JOIN_TTL` 10 min (core `limits.ts`); the relay keeps its own `JOIN_TTL` and `INVITE_MAX_TTL`.
- A late Allow or Yes after the relay's join expiry (`finalize` answers `expired`) takes the No path: abort, delete the space, new `couple_nonce` and `CK`, "Pairing did not finish".
- The joiner persists `CK_1`, `couple_nonce` and roster through `Store` only after status `final` (its `Keys` durably holds the device keys from generation); known limit (no spec change): dying before that write leaves a registered device without `CK_1`; recovery is leave and start over.
- Commits: Conventional Commits, owner identity, no Co-Authored-By, no em dashes or emoji. `pnpm check` once per issue before the review gate. No `wrangler deploy` or login.

## Review Focus

- Restart in `locked` and `allowed` with and without the lock, and after the process died between persisting the lock and showing Allow.
- Redelivery after a socket drop: the relay re-sends `join_request`, `join_confirm`, `join_extra` in a fixed order; sessions must end in the same state.
- Both phones share `core`, so every scenario also asserts the relay's side, and attacker and forged-welcome cases are built from `relay/test/fixtures.ts` and the vector file, not from the driver.
- Zeroing: after final, abort or expiry every secret buffer the driver held is all zero.
- Time: no scenario waits in real time; the `Timer` port and the relay clock advance together.

---

## Part A: pairing (approved)

### Task 1: Constants and helpers

**Files:** Modify `core/src/sync/limits.ts`, `core/src/sync/layouts.ts` (or `hybrid.ts`), `core/src/sync/index.ts`; Test `core/test/sync/pairing-helpers.test.ts`.

**Interfaces:** Produces `QR_TTL_MS`, `YESNO_TTL_MS`, `WELCOME_WAIT_MS`, `JOIN_TTL_MS`, `JOIN_POLL_MS` (the status poll interval, 2000), `makeDeviceRecord(p: { slot: 0 | 1; signPk: Uint8Array; kemPk: Uint8Array }): DeviceRecord` (derives `deviceId` with `deviceIdOf`, runs `checkDR`), `xwingKeypair(seed: Uint8Array): { kemPk: Uint8Array; kemSk: Uint8Array }` (32-byte seed; `kemSk` is the 32-byte seed form `hybridOpen` takes).

- [ ] Tests: `makeDeviceRecord derives the device id from the sign key`, `makeDeviceRecord rejects a wrong key length and slot 2`, `xwingKeypair is deterministic and matches the vector kem_pk for the vector seed`, `limits match spec section 4`.
- [ ] Fail, implement, pass, typecheck and lint, commit `feat(core): pairing constants and device record helpers`.

### Task 2: Ports and session types

**Files:** Create `core/src/sync/ports.ts`; Test `core/test/sync/ports.test.ts` (type-level and fake-port sanity).

**Interfaces:** Produces the port types and event and effect unions used by the sessions.
`Transport`: the 5.2 pairing calls (`createSpace`, `putInvite`, `getJoin`, `postJoin`, `putDecision`, `postConfirm`, `finalize`, `abort`, `deleteSpace`), each taking the already-built body and returning a typed result or `{ error: code }`; an inviter message stream `messages(): AsyncIterable<RelayMessage>` for `join_request`, `join_confirm`, `join_extra`, `space_deleted` that survives reconnects (the contract is "frames after a reconnect are re-sent in the relay's fixed order", documented in the type). `Keys`: `generate(seed)`, `sign(msg)`, `decapsulate(ct)` (secret keys never leave it). `Clock.now(): bigint`. `Timer`: `set(id, atMs)`, `cancel(id)`, `onFire(cb)`. `Random.bytes(n)`. `Store`: `load()`, `commit(batch)` (atomic, awaited before the next effect). `Outbox`: `enqueuePrePairing(p: { coupleKey, deviceAddFor: DeviceRecord }): Promise<void>` (resolves after one durable commit that seals and queues everything; the ordinary drain uploads).

- [ ] Step: write the types and an in-memory fake of each port in `core/test/sync/fakes.ts`; one test per fake showing atomic commit (a commit that throws leaves the store unchanged) and that `Timer` fires in deadline order.
- [ ] Commit `feat(core): pairing ports`.

### Task 3: InviterSession, invite to locked to allowed

**Files:** Create `core/src/sync/inviter-session.ts`; Test `core/test/sync/inviter-session.test.ts`.

**Interfaces:** `step(state: InviterSessionState, event: InviterEvent, now: bigint): { state; effects: InviterEffect[] }`. Wraps `inviterOnJoin` and `inviterOnRestart`. Events: `start`, `qr_expired`, `join_request`, `join_extra`, `allow_tapped`, `deny_tapped`, `restart`. Effects: `create_space`, `put_invite`, `show_qr`, `persist`, `verify_join` (the driver runs `verifyJoin` and re-enters with `valid`), `prompt_allow`, `put_decision`, `notice`, `wipe`, `abort_pairing`.

- [ ] Tests (names verbatim): `persist precedes prompt_allow in the same step`, `qr regenerates with a fresh s only in invite`, `qr_expired in locked does not regenerate`, `identical join redelivery is ignored`, `different valid second join aborts with alarm and wipes`, `invalid join is a notice and the pairing continues`, `restart in locked with the lock re-emits prompt_allow`, `restart in locked without the lock aborts`, `restart in allowed without the lock discards the space`, `deny_tapped aborts and starts over with a new couple nonce`.
- [ ] Fail, implement, pass, commit `feat(core): inviter session (invite to allow)`.

### Task 4: InviterSession, allowed to final

**Files:** Modify `core/src/sync/inviter-session.ts`; Test same file.

**Interfaces:** Adds events `join_confirm`, `yes_tapped`, `no_tapped`, `yesno_expired`, `finalize_result`; effects `verify_confirm`, `prompt_yesno`, `finalize`, `enqueue_prepairing` (the `Outbox` call), `abort_pairing`.

- [ ] Tests: `invalid confirm in allowed is ignored`, `valid confirm asks the human once`, `nothing is sealed before yes_tapped`, `yes_tapped finalizes then enqueues the pre-pairing ops then reports final`, `no_tapped and yesno_expired abort and restart with a new couple_nonce`, `finalize expired takes the no path`, `restart in allowed with the lock keeps waiting inside the remaining YESNO_TTL`, `wipe fires on final, abort and expiry`.
- [ ] Commit `feat(core): inviter session (confirm, yes/no, final)`.

### Task 5: JoinerSession

**Files:** Create `core/src/sync/joiner-session.ts`; Test `core/test/sync/joiner-session.test.ts`.

**Interfaces:** Events `scanned(qr)`, `join_posted`, `status(result)`, `welcome_wait_expired`, `give_up`; effects `generate_keys`, `post_join`, `poll_status`, `open_welcome` (driver runs `openWelcome` with `inviterId` from the approved status), `post_confirm`, `persist_paired`, `show_paired`, `show_start_over`, `wipe`.

- [ ] Tests: `welcome with a wrong inviter_id starts over`, `welcome whose DR does not hash to inviter_fp starts over`, `welcome signed for another joiner starts over`, `no valid welcome within WELCOME_WAIT after approval starts over`, `ck_1 is held in memory until status final then persisted before show_paired`, `status pair_aborted starts over and wipes`, `qr older than QR_TTL by the joiner's own clock is still accepted only by the inviter's rule` (the joiner does not judge QR age; assert it does not).
- [ ] Commit `feat(core): joiner session`.

### Task 6: Drivers over fake ports

**Files:** Create `core/src/sync/pairing-driver.ts`; Test `core/test/sync/pairing-driver.test.ts`.

**Interfaces:** `runInviter(ports, init)`, `runJoiner(ports, init)` execute effects in order, awaiting `Store.commit` before the next effect, zero-filling secret buffers on `wipe`, and feed results back as events.

- [ ] Tests with the fakes and a scripted in-memory relay fake: `commit rejects: the Allow prompt is never shown`, `wipe zero-fills s, sk, mk, kn and CK`, `a throwing effect leaves the session in its previous persisted state`, full happy path between two drivers wired to the scripted fake.
- [ ] Commit `feat(core): pairing driver`.

### Task 7: Simulation harness and the happy path

**Files:** Modify `relay/package.json` (`@buridan/core` as `workspace:*` devDependency), `eslint.config.mjs` (relay/src may not import `@buridan/core`, relay/test may), `pnpm-lock.yaml` (regenerate with `pnpm install`); Create `relay/test/sim/phone.ts`, `relay/test/pairing-sim.test.ts`.

**Interfaces:** `makePhone(name, env): Phone` builds the ports against `SELF.fetch` and a WebSocket adapter over the relay test client; `Timer` and `Clock` share the relay's test clock (`setNow`). A real `Outbox` is not available until Part B, so the harness uses a stub that seals a `device_add` and one data op with `seal.ts`.

- [ ] Test `two phones pair and each opens the other's sealed data op` (with `knownOpTypes` supplied; one more test shows a data op is skipped without it), asserting the relay's status, device list and `ready` too.
- [ ] Commit `test(relay): two-phone pairing simulation harness`.

### Task 8: Failure scenarios and constant checks

**Files:** Modify `relay/test/pairing-sim.test.ts`, `relay/test/vectors.test.ts`, `AGENTS.md`.

- [ ] Scenarios from the design (each asserts the relay side): no tap and `YESNO_TTL` expiry; QR expiry and regeneration; second valid joiner (alarm), identical redelivery, garbage join and confirm; A restarts in `locked` and `allowed` with and without the lock; welcome withheld, swapped, wrong `inviter_id`, DR not matching `inviter_fp`; photographed-QR attacker built from `fixtures.ts`; replayed and reordered pairing messages; A's socket drops in `locked` and `allowed`; Yes after join expiry; B killed between `finalize` and its write, then leave and start over.
- [ ] `vectors.test.ts`: `JOIN_TTL equals core's`, `QR_TTL <= INVITE_MAX_TTL`, `YESNO_TTL + WELCOME_WAIT + QR_TTL <= JOIN_TTL`.
- [ ] `AGENTS.md`: the ports, where the simulation lives, the relay-independence lint rule.
- [ ] Commit `test(relay): pairing failure scenarios and constant checks`.

---

## Part B: sync client (gate D addendum passed 2026-12-09; separate PR)

Part B ships as its own pull request on `feat/sync-client`, started from main after Part A has merged. Its detailed task list is written then, in its own plan file.

Tasks to be written after root records the addendum: B1 `ReceiverState` serializer with property tests; B2 `Store.commit` batch shape and op log; B3 `SyncClient` reducer (connect, catch up, ack, backoff, rollback); B4 receive path with `knownOpTypes` export from the data model and the data-model `Op` mapping; B5 outbox and `write`; B6 the real `Outbox` (pre-pairing seal and upload, `device_add` at `n+1`) replacing the stub; B7 selectors (`status`, `needsUpdate`, `notices`, `partnerStalled`); B8 two-phone sync simulation.
