# app-runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Real implementations of every core port (`Store`, `Keys`, `Random`, `Clock`, `Timer`, `Transport`, `SyncTransport`), the tombstone-verifying transport, the `AppSession` and `PairingSession` the screens use, and the core fix `JoinerUi.showConfirming`, proven by the two-phone simulation and by the owner's GrapheneOS phone and the iOS simulator.

**Architecture:** Approach B of the design. Logic stays in `core/src/sync/` behind small injected platform ports (`SqlDb`, `SecretVault`, `RelayHttp`, `openSocket`, `Scheduler`); `app/src/runtime/` supplies `expo-sqlite`, `expo-secure-store`, `expo-crypto`, React Native `fetch` and `WebSocket` and holds the sessions. The simulation runs the shipped core transport against the real Space Durable Object.

**Tech Stack:** TypeScript, Vitest (core, relay Workers pool), `node:sqlite` in core tests (Node 22, no package), Jest with `jest-expo` (app), Expo SDK 58.

**Spec:** `docs/superpowers/specs/2026-12-13-app-runtime-design.md` (gate D passed 2026-12-13; section numbers below refer to it). Also `2026-12-09-sync-protocol.md` (5.1, 5.2, 5.3, 6.2), `2026-12-09-sync-client-design.md`, `2026-12-09-qr-pairing-design.md`, and for what screens need: `2026-12-12-ideas-screens-design.md` section 4 and `2026-12-12-pairing-screens-design.md` section 4.

## Global Constraints

- Owner decision 2026-12-14: gate S for this issue is the owner's GrapheneOS phone (APK from a private draft release, shipped by root) plus the iOS simulator on the Mac. Anything only a signed iPhone build proves (keychain behaviour across reinstall on a real device, keychain access groups, App Groups, APNs, the backup flag read back on a real device) is listed as "owed on a real iPhone" in the PR and is not a merge criterion.
- `core/src` stays pure: no `Date`, `Math.random`, `crypto.getRandomValues`, Node, DOM, React Native or Expo (ESLint enforces it). Time only through `Clock`, randomness only through `Random`. Timers the transport needs go through the new `Scheduler` port.
- `core/src/sync/` is the only crypto and wire code. `relay/src` never imports `@buridan/core`; relay tests may.
- Dependencies, install only these inside the repo, at these versions, in the task that first needs them: `expo-sqlite` 58.0.19, `expo-secure-store` 58.0.4, `expo-crypto` 58.0.9, `expo-device` 58.0.5. Run `pnpm --filter @buridan/app exec expo install --check` first and use the SDK 58 table's version if it differs, saying so in the PR. `react-native-svg`, `expo-font`, `expo-camera`, `qr`, `expo-haptics`, `expo-screen-capture` belong to the screens issues, not this one. Anything else, or any install outside the repo, goes to root first.
- Secrets: the seeds live only in the vault; never in a log, navigation state, `AsyncStorage`, a plain file, a string template or a test fixture that is committed with a real value. Signing secrets and `google-services.json` live in git-ignored `.scratch` folders; never print or commit them. The relay address is configuration only; no production value is committed (D6).
- Backups (D2): the SQLite directory is excluded from iOS backup; Android `allowBackup="false"` plus data extraction rules excluding the database and the secure-store preferences.
- Seed storage (D1): `keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, no `accessGroup`.
- SQLite: WAL and `PRAGMA synchronous = FULL`; every statement of a commit runs on the transaction object; bigints stored as decimal text, read with `^(0|[1-9][0-9]{0,19})$` and a u64 range check.
- Tombstone rule (owner 2026-12-13, protocol 5.3): only a verified `leave_sig` makes a copy read-only; an unverified tombstone never passes `gone` on and the copy stays read-write; `endOfSpaceSuspected` never changes the mode by itself (it raises a banner and triggers a tombstone fetch).
- `AGENTS.md` rules: run `pnpm check` before each commit; any change to a core pairing reducer or driver, or to the relay pairing or ops routes, re-runs `pnpm --filter @buridan/relay test`. Never run `wrangler deploy` or `login`; run the relay locally only as `wrangler dev --local --persist-to <scratch>` inside one `env -i HOME=<scratch>` command that prints HOME first.
- No em dashes, no emoji, Conventional Commits, owner's git identity, no coauthor lines. Names of private helpers, fixtures and test files are the builder's, within the interfaces below.

## Review Focus

Failure modes the spec implies that no single task's happy path exercises; each is pinned by a test named in the owning task.

1. A kill between any two vault calls leaves a whole identity, old or new (never new signing seed with old KEM seed). Task 4.
2. A vault read that fails is never read as "no identity", so a locked or invalidated keystore cannot cause a silent fresh start or a `leave` of the wrong space. Tasks 4, 11.
3. A relay that returns oversized, malformed, redirected, or wrong-couple data, or a tombstone that does not verify, can neither end a couple's space nor freeze their writes. Tasks 6, 7, 8, 9, 10.
4. The path, body and host that are signed are the path, body and host that are sent. Task 7.
5. A commit cut off after its third statement leaves the previous set whole, on `node:sqlite` and on a real engine (Android phone, iOS simulator). Tasks 3, 16.

6. After a join, the vault device id and `meta.device_id` always agree, so the next boot is normal and never `lost`; a kill at any point of the promotion repeats it. Tasks 4, 14, 15.
7. An unverifiable or failed tombstone fetch, a missing roster and repeated `not_found` never make a copy read-only. Tasks 9, 15.

---

## File Structure

New core files, all under `core/src/sync/` with tests mirrored in `core/test/sync/`: `vault.ts`, `device-keys.ts`, `sql-store.ts` (with `sql-schema.ts` for the migration list and `store-codec.ts` for the pairing and row encodings), `solo-model.ts`, `tombstone.ts`, `relay-http.ts` (request and response codecs, error mapping), `relay-transport.ts`, `relay-socket.ts`. Contract suite: `core/test/sync/store-contract.ts` (shared, not a test file). New app files under `app/src/runtime/`: `platform/` (adapters), `app-session.ts`, `pairing-session.ts`, `boot.ts`, `index.ts`; the local backup module `app/modules/buridan-backup/`; build scripts under `app/scripts/`. Simulation: `relay/test/core-transport-sim.test.ts` and `relay/test/sim/core-adapters.ts`.

---

### Task 1: `JoinerUi.showConfirming` (core fix, design 6.9)

**Tier:** implementer Sonnet medium; review Opus 4.8 medium.

**Files:** Modify `core/src/sync/joiner-session.ts`, `core/src/sync/joiner-driver.ts`; Test `core/test/sync/joiner-session.test.ts`, `core/test/sync/joiner-driver.test.ts`, the pairing simulation (`relay/test/pairing-sim.test.ts` and `relay/test/sim/phone.ts`, which supplies the joiner UI).

**Interfaces:**
- Produces: `JoinerUi.showConfirming(inviterName: string): void`; reducer effect `{ type: 'show_confirming'; inviterName: string }` in `JoinerEffect`.

- [ ] **Step 1: Failing reducer tests.** In `joiner-session.test.ts`: `emits show_confirming once, when the relay accepted CONFIRM, with the inviter name opened from the welcome`; `never emits show_confirming before a verified welcome`; `does not emit it again on a CONFIRM retry`; `does not emit it after start over`.
- [ ] **Step 2: Run** `pnpm --filter @buridan/core test -- joiner-session`; expect the four to fail.
- [ ] **Step 3: Implement** the effect in `joiner-session.ts` at the transition into `confirming`, and execute it in `joiner-driver.ts` through `callUi` (a throw in the callback is swallowed like the other callbacks). `showPaired` keeps its meaning.
- [ ] **Step 4: Driver test** `joiner driver calls showConfirming before the inviter's Yes and showPaired only at final` using the existing driver fakes. Update every `JoinerUi` fake in `core/test` and `relay/test/sim` with the new method.
- [ ] **Step 5: Simulation assertion.** In the pairing sim happy path and in the replay and restart scenarios, record the order of events and assert the joiner's `showConfirming` happened before the inviter's `promptYesNo` resolved.
- [ ] **Step 6: Run** `pnpm --filter @buridan/core test` and `pnpm --filter @buridan/relay test`; expect all pass. **Commit** `feat(core): joiner shows Paired with the inviter before the Yes`.

### Task 2: Store contract suite, shared by `FakeStore`

**Tier:** implementer Haiku (mechanical extraction); review Sonnet.

**Files:** Create `core/test/sync/store-contract.ts`; Modify `core/test/sync/ports.test.ts` and `core/test/sync/fakes.ts` consumers; Test: the extracted suite run against `FakeStore`.

**Interfaces:**
- Produces: `storeContract(name: string, make: () => Promise<{ store: Store; reopen?: () => Promise<Store>; failNextCommitAt?: (statement: number) => void }>): void`, registering Vitest cases.

- [ ] **Step 1:** Move the `FakeStore` cases of `ports.test.ts` (atomic commit when it throws, copy in and copy out, `dropSync` then `sync` moves a set, solo record replace, outbox add/echoed/remove order, `unreachable: null` clears, map replace not merge) into `storeContract`, and add: `loadSync returns null before the first commit`, `a later batch naming only some fields keeps the rest`, `commit survives reopen` (runs only when `reopen` is given).
- [ ] **Step 2:** `ports.test.ts` calls `storeContract('FakeStore', ...)`. Run `pnpm --filter @buridan/core test -- ports`; expect pass. **Commit** `test(core): extract the Store contract suite`.

### Task 3: `createSqlStore` over a `SqlDb` port

**Tier:** implementer Sonnet medium; review Opus 4.8 **high**: the `pairing` row holds the couple key `CK` and the inviter and joiner secrets (revised after root's plan review; the backup exclusion that protects the file is Task 12).

**Files:** Create `core/src/sync/sql-store.ts`, `sql-schema.ts`, `store-codec.ts`; Test `core/test/sync/sql-store.test.ts`, `core/test/sync/sql-db-node.ts` (the `node:sqlite` adapter, test support only); Modify `core/src/sync/index.ts`.

**Interfaces:**
- Produces:
  ```ts
  export interface SqlTx { run(sql: string, params?: SqlParam[]): Promise<void>; all<T>(sql: string, params?: SqlParam[]): Promise<T[]>; }
  export interface SqlDb extends SqlTx { exec(sql: string): Promise<void>; transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>; }
  export type SqlParam = string | number | Uint8Array | null;
  export class StoreSchemaError extends Error { readonly kind: 'newer_than_build' | 'corrupt_row' }
  export function createSqlStore(db: SqlDb): Promise<{ store: Store; deviceId(): Promise<Uint8Array | null>; setDeviceId(id: Uint8Array): Promise<void> }>;
  ```
  `transaction` is `BEGIN IMMEDIATE ... COMMIT` or `ROLLBACK`, serialized; `createSqlStore` applies `PRAGMA journal_mode = WAL` and `synchronous = FULL`, then runs the forward-only migration list (`meta.schema_version`), schema as design 6.3.

- [ ] **Step 1: Test.** `storeContract('SqlStore on node:sqlite', ...)` with `reopen` (a file database in a temp dir) and `failNextCommitAt`. Plus: `atomicity: an injected failure after each of the first, second, third and last statement of a commit leaves the old set whole`; `bigints round trip at 0, 2^53, 2^64-1`; `a counter text that is not canonical decimal or exceeds u64 rejects the load with StoreSchemaError corrupt_row`; `migration from an empty database creates version 1`; `a database with a higher schema_version rejects with newer_than_build and writes nothing`; `WAL and synchronous FULL are applied` (read the pragmas back); `buffers are copied in and out` (mutate after commit and after load); `a StoreSchemaError message never contains row bytes`.
- [ ] **Step 2: Run** `pnpm --filter @buridan/core test -- sql-store`; expect fail (module missing).
- [ ] **Step 3: Implement** `createSqlStore`, the codecs (the `pairing` body is a core-owned encoding of `PersistedPairing`: reuse `encodeDR`/`encodeRoster` layouts where they exist and a versioned tagged encoding elsewhere; the `receiver` string is kept as is) and the schema of design 6.3 (`meta`, `pairing`, `sync_set`, `sync_op`, `outbox`, `solo`, `solo_op`). The batch order is the `StoreBatch` doc: `dropSync`, then `sync` (outbox add, echoed, remove), then `pairing`, then `solo`.
- [ ] **Step 4: Run** the suite; expect pass; `pnpm --filter @buridan/core typecheck lint`. **Commit** `feat(core): SQLite Store over a SqlDb port`.

### Task 4: `SecretVault`, `createDeviceKeys`, staged keys, identity probe (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high** (keys).

**Files:** Create `core/src/sync/vault.ts`, `core/src/sync/device-keys.ts`; Test `core/test/sync/device-keys.test.ts`, `core/test/sync/fake-vault.ts` (test support, with crash injection).

**Interfaces:**
- Produces:
  ```ts
  export type VaultName = 'device' | 'staged' | 'last-couple';
  export interface SecretVault { get(n: VaultName): Promise<Uint8Array | null>; put(n: VaultName, b: Uint8Array): Promise<void>; delete(n: VaultName): Promise<void>; }
  export class VaultUnavailable extends Error {}
  export type KeySlot = 'device' | 'staged';
  export function createDeviceKeys(vault: SecretVault, slot: KeySlot): Keys;
  export function promoteStaged(vault: SecretVault, beforeDelete?: (signPk: Uint8Array) => Promise<void>): Promise<'promoted' | 'nothing_staged'>;
  export type DeviceProbe = { state: 'absent' } | { state: 'present'; signPk: Uint8Array; deviceId: Uint8Array } | { state: 'unavailable' };
  export function probeDevice(vault: SecretVault, slot: KeySlot): Promise<DeviceProbe>;
  ```
  Entry layout: 1 version byte (1), 32-byte Ed25519 seed, 32-byte X-Wing seed (65 bytes; design 6.2 says 64 plus a version byte). A wrong length or version is `VaultUnavailable`.

- [ ] **Step 1: Tests.** `generateDevice writes one entry and returns the public keys`; `sign verifies under signPk and zero-fills its seed copy` (spy on the vault's returned buffer); `kemSecret returns a fresh copy each call`; `discard on the staged slot leaves device intact`; `promoteStaged is idempotent and a second call returns nothing_staged`; `promoteStaged order is put device, then beforeDelete(signPk), then delete staged, and a throw in beforeDelete leaves staged in place so a re-run repeats all three`; `crash injection: for every vault call index of generateDevice and of promoteStaged, the readable identity is whole, old or new, never mixed`; `VaultUnavailable on get is never turned into absent: probeDevice returns unavailable, and sign and kemSecret reject`; `a wrong length or version entry is VaultUnavailable`; `signPk and deviceId equal the ones a fresh derivation from the same seeds gives`.
- [ ] **Step 2: Run** `pnpm --filter @buridan/core test -- device-keys`; expect fail.
- [ ] **Step 3: Implement.** `sign` reads the entry, derives the key, signs, zero-fills; public keys cached in memory; `generateDevice` is one `put`; `promoteStaged` is one `put` of `device` from `staged`, then the optional `beforeDelete(signPk)` hook (the session passes `(signPk) => setDeviceId(deviceIdOf(signPk))` there, `deviceIdOf` from `core/src/sync/kdf.ts`, so `meta.device_id` follows the vault before the staged copy is deleted), then `delete` of `staged` (design 6.2.2). No logging anywhere in the module; error messages carry no byte values.
- [ ] **Step 4: Run** pass; typecheck and lint. **Commit** `feat(core): device keys over a secret vault with a staged slot`.

### Task 5: `modelFromSolo`

**Tier:** implementer Sonnet medium; review Opus 4.8 medium.

**Files:** Create `core/src/sync/solo-model.ts`; Test `core/test/sync/solo-model.test.ts`.

**Interfaces:**
- Consumes: `PersistedSolo` (ports.ts), `toModelOp` and `applyOp` as the receive path does.
- Produces: `modelFromSolo(rec: PersistedSolo | null, selfDeviceId: Uint8Array): { model: ModelState; hlc: HlcClock; skipped: number }`. An empty or null record gives an empty model. Ops that fail `toModelOp` or `applyOp` are skipped and counted, never thrown.

- [ ] **Step 1: Tests.** `replays solo ops into the model the same way the receive path would` (build the same ops through both and compare `reactionView` and the idea list); `null record gives an empty model`; `a bad payload is skipped and counted`; `the returned hlc is at least the record hlc`.
- [ ] **Steps 2 to 4:** run to fail, implement, run to pass. **Commit** `feat(core): rebuild a model from the solo record`.

### Task 6: `verifyTombstone` (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high**.

**Files:** Create `core/src/sync/tombstone.ts`; Test `core/test/sync/tombstone.test.ts`.

**Interfaces:**
- Produces:
  ```ts
  export type Tombstone = { coupleId: Uint8Array; deletedAtMs: bigint; deviceId: Uint8Array; leaveSig: Uint8Array };
  export type TombstoneReason = 'malformed' | 'wrong_couple' | 'unknown_device' | 'bad_signature' | 'from_the_future';
  export const TOMBSTONE_SKEW_MS = 300000n;
  export function verifyTombstone(p: { tombstone: Tombstone; coupleId: Uint8Array; roster: RosterEntry[]; nowMs: bigint }): { ok: true; deletedAtMs: bigint; byDevice: Uint8Array } | { ok: false; reason: TombstoneReason };
  ```
  Verification key is the roster entry's `dr.signPk` for `deviceId`, over `sigLeaveInput(coupleId, deletedAtMs)`; never a key from the tombstone.

- [ ] **Step 1: Tests.** One per reason (`malformed` for wrong lengths; `wrong_couple`; `unknown_device`; `bad_signature`; `from_the_future` at `nowMs + 300000n + 1n`, and ok at exactly the bound); `a genuine tombstone for another couple's space does not verify for ours`; a fast-check property: `flipping any single bit of any tombstone field never verifies`; `a revoked roster entry still verifies` (its leave is real if the entry is on the roster; match the protocol 5.3 wording).
- [ ] **Steps 2 to 4:** fail, implement with the existing Ed25519 verify used by the receiver, pass. Add one vector per reason (a valid tombstone and one mutation for each of `malformed`, `wrong_couple`, `unknown_device`, `bad_signature`, `from_the_future`) to `core/test/vectors/sync-1a.json` (`UPDATE_VECTORS=1 pnpm --filter @buridan/core test`), extend `core/vectors-check/verify.py` to recompute the `SIG_LEAVE` input and check the signature for each, and keep `python core/vectors-check/verify.py --check core/test/vectors/sync-1a.json` passing (unconditional, design section 10). **Commit** `feat(core): verify a leave tombstone against the roster`.

### Task 7: `createRelayTransport`, HTTP half (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high** (signatures, untrusted input).

**Files:** Create `core/src/sync/relay-http.ts`, `core/src/sync/relay-transport.ts`, `core/src/sync/relay-socket.ts` (types only here); Test `core/test/sync/relay-transport.test.ts`, `core/test/sync/fake-relay-http.ts`.

**Interfaces:**
- Produces:
  ```ts
  export interface RelayHttp { request(r: { method: 'GET'|'POST'|'PUT'|'DELETE'; url: string; headers: Record<string,string>; body?: Uint8Array; timeoutMs: number; maxResponseBytes: number }): Promise<{ status: number; body: Uint8Array }>; }
  // contract: rejects on timeout, a response over maxResponseBytes, any redirect, and any network fault.
  export interface Scheduler { after(ms: number, fn: () => void): () => void }
  export type RelayConfig = { baseUrl: string; allowInsecure: boolean };
  export function relayConfigFor(relayId: number, table: Readonly<Record<number, string | undefined>>, dev: boolean): RelayConfig | null;
  export function createRelayTransport(p: { config: RelayConfig; http: RelayHttp; openSocket: OpenSocket; keys: Keys; clock: Clock; scheduler: Scheduler }): { transport: Transport; syncTransport: SyncTransport; fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null> };
  ```
  Task 7 creates `core/src/sync/relay-socket.ts` with the socket types only (`RelaySocket` and `OpenSocket`, exactly as Task 8 lists them) so this task compiles; Task 8 adds the implementation to that file. In this task the factory throws `not_implemented` for the two socket members.

- [ ] **Step 1: Tests (fake `RelayHttp`).** For every `Transport` HTTP method: the request line and body match sync protocol 5.2 (field names, unpadded canonical base64url); `createSpace` signs `sigCreateInput` and device calls sign `sigHttpInput` byte for byte against the signature the test recomputes with the vectors' builders; the signed path and body hash equal the sent path and body (spy: mutate nothing after signing); `Authorization: Buridan device=<hex>, ts=<ms>, sig=<b64>`; join-token calls use `jt` and no device signature; every `RelayErrorCode` maps (`retryAfterMs`, `serverTimeMs` on `clock_skew`); an unknown error code, a non-JSON body, a 5xx, a timeout and a network fault reject; a success body with a wrong field length (ids 16, nonces 24 or 32, DR 1265) rejects and is never partly used; decimal strings failing `^(0|[1-9][0-9]{0,19})$` reject; unknown fields ignored, `__proto__` key not copied; caps passed as 64 KiB control and 2 MiB for the ops-bearing calls; `https` required for relay id 0 and refused scheme otherwise; `relayConfigFor` returns null for an id not in the table or an empty production entry; the clock skew result is returned and the signing `ts` is never adjusted; `fetchTombstone` returns null on 404 and a parsed `Tombstone` on 200, and rejects on malformed.
- [ ] **Steps 2 to 4:** fail, implement (sync protocol 5.2 is the contract; `relay/test/sim/transport.ts` is the independent reading to compare against, do not import it), pass. **Commit** `feat(core): relay Transport over an injected HTTP port`.

### Task 8: `SyncTransport`, pairing frame stream and liveness (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high**.

**Files:** Modify `core/src/sync/relay-socket.ts` (types from Task 7) and `core/src/sync/relay-transport.ts`; Test `core/test/sync/relay-socket.test.ts`, `core/test/sync/fake-socket.ts`.

**Interfaces:**
- Consumes: the `RelaySocket` and `OpenSocket` types Task 7 created; this task implements against them.
- Produces:
  ```ts
  // declared in Task 7, implemented here
  export interface RelaySocket { onopen: (() => void) | null; onmessage: ((text: string) => void) | null; onclose: ((code: number, reason: string) => void) | null; onerror: (() => void) | null; send(text: string): void; close(): void; }
  export type OpenSocket = (url: string) => RelaySocket;
  ```
  `syncTransport.open` and `transport.messages(coupleId)` implemented per design 6.6.

- [ ] **Step 1: Tests (fake socket and fake `Scheduler`).** `open resolves after a valid challenge and hello sends exactly the coupleId, deviceId and since given`; a challenge with a bad nonce length or non-decimal time is `{ ok:false, reason: bad_request }`; each handshake refusal maps to its `SyncCloseReason`; `frames ends with closed exactly as the port says, and close() ends with no closed frame`; `three unparsable frames in a row close as bad_request`, one bad frame is dropped; `put serializes before returning and never throws, and a closed socket drops it`; `ping every 25 s while active, no pong within 10 s closes as network`, `notifyActive() pings at once` (add `notifyActive(): void` to the returned object); `messages(coupleId)` reconnects with a new handshake after a drop, keeps yielding, ends on `space_deleted`, and ends when the consumer returns; frames from the relay are length and type checked like Task 7.
- [ ] **Steps 2 to 4:** fail, implement, pass. **Commit** `feat(core): relay SyncTransport and pairing frames over an injected socket`.

### Task 9: `withTombstoneCheck` (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high**.

**Files:** Modify `core/src/sync/tombstone.ts`; Test `core/test/sync/tombstone-check.test.ts`.

**Interfaces:**
- Consumes: `SyncTransport`, `verifyTombstone`, `Store.loadSync(coupleId).receiver` decoded with `decodeReceiverState` for the roster.
- Produces (design 6.7 step 3: `onUnverified` is only for a tombstone that was fetched and failed verification; a failed fetch or a missing roster only substitutes `closed not_found` and calls neither callback; `checkNow` runs the same fetch and verify on demand, for `endOfSpaceSuspected`):
  ```ts
  export function withTombstoneCheck(inner: SyncTransport, p: { loadRoster(coupleId: Uint8Array): Promise<RosterEntry[] | null>; fetchTombstone(coupleId: Uint8Array): Promise<Tombstone | null>; clock: Clock; onEnded(t: { deletedAtMs: bigint; byDevice: Uint8Array }): void; onUnverified(reason: TombstoneReason): void }): SyncTransport & { checkNow(coupleId: Uint8Array): Promise<void> };
  ```

- [ ] **Step 1: Tests.** In each of the three places (`open` returning `gone`, a connection's `closed gone`, a `space_deleted` frame): `a verified tombstone fires onEnded once and passes gone through`; `an unverified one, a failed fetch, a future date and a missing roster never pass gone and substitute closed not_found; onUnverified fires only for a fetched tombstone that failed verification, with its reason (including from_the_future), and never for a failed fetch or a missing roster`; `checkNow verifies on demand: verified fires onEnded and ends the connection, unverified fires onUnverified and changes nothing else, a failed fetch is silent`; `a space_deleted frame is replaced by closed not_found when unverified and the connection stays closed`; `onEnded fires at most once per wrapper across reconnects`.
- [ ] **Steps 2 to 4:** fail, implement, pass. **Commit** `feat(core): verify tombstones before reporting a space gone`.

### Task 10: Core transport in the real-relay simulation (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high**.

**Files:** Create `relay/test/sim/core-adapters.ts` (a `RelayHttp` over the Worker's `fetch`, an `OpenSocket` over `WebSocketPair`, a `Scheduler` over the test clock) and `relay/test/core-transport-sim.test.ts`; Modify the sim phones to take a transport factory (`relay/test/sim/phone.ts`, `sync-phone.ts`) without changing the existing independent transport tests.

- [ ] **Step 1: Tests.** The pairing happy path, the replay scenario and the restart-at-every-await scenario run with `createRelayTransport` instead of `RelayTransport`; the sync convergence and restart scenarios run with `createRelayTransport(...).syncTransport` instead of `RelaySyncTransport`; the `showConfirming` ordering assertion from Task 1 holds here too. Tombstone scenarios against the real Durable Object: a real leave, a forged tombstone (wrong signature), a tombstone of another couple, a stale one and no tombstone at all, each reaching the phone through `open`, `closed gone` and `space_deleted`; assert only the real one ends the copy and the unverified ones leave the model writable.
- [ ] **Step 2: Run** `pnpm --filter @buridan/relay test`; expect fail until the adapters exist.
- [ ] **Step 3: Implement** the adapters. If a conformance mismatch shows a bug in Task 7 or 8, fix it there with a failing core test first.
- [ ] **Step 4: Run** the full relay suite, all pass. **Commit** `test(relay): run the shipped core transport against the real relay`.

### Task 11: Dependencies and platform adapters

**Tier:** implementer Sonnet medium; review Opus 4.8 **high** (it holds the vault adapter).

**Files:** Modify `app/package.json`, `pnpm-lock.yaml`, `app/app.json` (convert to `app/app.config.ts` only if a variant flag is needed, as the smoke build did); Create `app/src/runtime/platform/{sql-db.ts, secret-vault.ts, random.ts, clock.ts, timer.ts, relay-http.ts, open-socket.ts, scheduler.ts, device-info.ts, log.ts, index.ts}`; Test `app/test/runtime/platform-*.test.ts`.

**Interfaces:**
- Produces: `expoSqlDb(name: string): Promise<SqlDb>` (uses `withExclusiveTransactionAsync`, every statement on the passed transaction); `expoSecretVault(): SecretVault` (base64url text in `expo-secure-store` with `keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, no `accessGroup`; a thrown read is `VaultUnavailable`, a missing key is `null`); `expoRandom(): Random`; `systemClock(): Clock`; `appTimer(appState): Timer` (re-arms above 2^31-1 ms, re-evaluates all ids on `active`, never calls `onFire` re-entrantly); `fetchRelayHttp(): RelayHttp` (timeout with `AbortController`, `redirect: 'error'`, cap check on `Content-Length` and on the read body); `rnOpenSocket: OpenSocket`; `deviceModel(): string`; `log(event: LogEvent)` taking a closed set of names and a path template, never a payload.

- [ ] **Step 1: Check versions** (`expo install --check`, `npm view` for each pinned package), install the four packages, commit lockfile.
- [ ] **Step 2: Tests (Jest, fakes for `expo-*`).** `vault: missing is null, a thrown read is VaultUnavailable, writes use the accessibility constant`; `timer: delays above 2^31-1 re-arm, a past deadline fires on the next tick, becoming active fires due ids, onFire is never called inside set`; `relay http: timeout, redirect and over-cap reject, a normal response passes`; `random: bytes come from expo-crypto and the pairing and sync suites do not need globalThis.crypto` (delete it in a test and run `createRelayTransport` plus a pairing call); `no console. in app/src/runtime` (a test greps the source) and `no secret-typed identifier in a template string` (a lint selector or grep over `seed`, `ck`, `coupleKey`, `secret`).
- [ ] **Steps 3 to 5:** implement, run `pnpm --filter @buridan/app test typecheck lint`, **Commit** `feat(app): platform adapters for storage, secrets, time and the relay`.

### Task 12: Backup exclusion and platform config (credential grade)

**Tier:** implementer Sonnet medium; review Opus 4.8 **high**.

**Files:** Create `app/plugins/with-dev-network.js` and `app/modules/buridan-backup/` (`expo-module.config.json`, `ios/BuridanBackupModule.swift` and podspec, `android/` empty stub, `index.ts`); Modify `app/app.json` (Android `allowBackup: false` through a small config plugin, data extraction rules excluding `*.db`, `*.db-wal`, `*.db-shm` and the secure-store preferences, in all variants); Create `app/plugins/with-no-backup.js` (Android manifest and `res/xml` rules); Test `app/test/runtime/backup.test.ts`, `app/scripts/verify-backup.mjs`.

**Interfaces:**
- Produces: `excludeFromBackup(directoryPath: string): void` and `isExcludedFromBackup(path: string): boolean` from the local module; `ensureSqliteDirectoryExcluded(): Promise<void>` in `app/src/runtime/platform/backup.ts`, called before the database is first opened and again at every boot (idempotent). It sets `NSURLIsExcludedFromBackupKey` on the SQLite directory (the exclusion applies to everything under it, including `-wal` and `-shm`).

- [ ] **Step 1: Mechanism.** The design (section 9) says to check `expo-file-system` first. This plan deliberately reverses that order: `expo-file-system` is not on the approved dependency list and the owner approved one new package set only, so the default and expected mechanism is (a) the local Expo module above (owner approved a few lines of local native code in principle, root confirmed 2026-12-14). Option (b), `expo-file-system`, is never taken without root's approval as a new dependency; if (a) turns out impossible, stop and ask root. Record the mechanism in the report.
- [ ] **Step 2: Tests.** `app/test`: `the Android plugin writes allowBackup false and the extraction rules` (run the plugin on a fixture manifest); `ensureSqliteDirectoryExcluded calls the module before the first open and is idempotent`; `the dev-network plugin: with BURIDAN_DEV_RELAY=1 the iOS Info.plist gets the local-network ATS exception and the Android manifest gets usesCleartextTraffic, and without the variable neither is present` (fixture tests on plist and manifest; section 9: only in the dev app config variant, never in release or the smoke variant).
- [ ] **Step 3: Implement** the module, the backup plugin and the dev-network plugin (`app/plugins/with-dev-network.js`). `verify-backup.mjs` is written here with its own fixture test (it fails on a manifest lacking `allowBackup="false"` or rules lacking the database paths, or on a release manifest with cleartext traffic) but is run against real prebuild output in Task 13 and the simulator readback is done in Task 16, because both need Task 13's scripts and a created database.
- [ ] **Step 4: Commit** `feat(app): exclude the database from backups on both platforms`. Owed on a real iPhone: the flag readback on a device.

### Task 13: Build pipeline for the real app (Android APK, iOS simulator)

**Tier:** implementer Sonnet medium; review Sonnet (a script), final check by root's install.

**Files:** Create `app/scripts/android-build.sh`, `app/scripts/prebuild-scratch.mjs`, `app/scripts/ios-sim-run.sh`, `app/.gitignore` additions (`.scratch/`); Modify `app/metro.config.js` if the pnpm workspace needs `watchFolders`; Test: a script that runs the pattern and prints the APK path and `aapt`-readable package id `com.doyledit.buridan` (no `.smoke`).

- [ ] **Step 1:** Follow `spikes/smoke-build/scripts/android-build.sh` as the pattern (read it in the smoke-build worktree, `/Users/mdoyle/orca/workspaces/buridan/smoke-build`; it is not on main yet, so copy the idea, not the file): `env -i` with a scratch `HOME` that is printed first, Gradle auto-download off (`-Pandroid.builder.sdkDownload=false`), `NODE_ENV=production`, arm64-v8a only, the existing SDK pieces only; prebuild into a scratch copy so `app/android` and `app/ios` are never created in the repo. A missing SDK component fails the build; installing it goes to root. Signing secrets and `GOOGLE_SERVICES_JSON` (only if the owner later supplies one) come from the environment and are never printed. Both `android-build.sh` and `ios-sim-run.sh` take an optional `--dev-relay` flag that exports `BURIDAN_DEV_RELAY=1` for the prebuild (the `with-dev-network` plugin reads it) and `EXPO_PUBLIC_BURIDAN_DEV_RELAY=1` plus `EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL` for the bundle (`RuntimeConfig.dev`, Task 14); without the flag neither is set, so release APKs never carry the dev entry or the network exceptions. `verify-backup.mjs` fails a build made without the flag if it finds either exception.
- [ ] **Step 2:** Build once with only the existing app (no runtime wired) to prove the pipeline; fix the pnpm and Metro workspace issues; **Commit** `chore(app): local Android and iOS simulator build scripts`.
- [ ] **Step 3:** Run `app/scripts/verify-backup.mjs` (Task 12) on the scratch prebuild output of both platforms and record the result.
- [ ] **Step 4:** R8 and resource shrinking stay on in the release build; add any keep rules `expo-sqlite` or `expo-secure-store` need and record them in the report.

### Task 14: `AppSession`: boot, identity, solo mode, write, lifecycle

**Tier:** implementer Sonnet medium; review Opus 4.8 **high** (identity and loss rules).

**Files:** Create `app/src/runtime/boot.ts`, `app/src/runtime/config.ts` (`RuntimeConfig`, an empty production entry, a dev entry only in dev builds), `app/src/runtime/app-session.ts`, `app/src/runtime/index.ts`; Test `app/test/runtime/boot.test.ts`, `app/test/runtime/app-session.test.ts`.

**Interfaces:**
- Consumes: Tasks 3, 4, 5, 11 interfaces and Task 12's `ensureSqliteDirectoryExcluded`; `createSoloWriter`, `createPrePairingOutbox`.
- Produces:
  ```ts
  export type Mode = 'solo' | 'paired' | 'readonly' | 'lost';
  export type BootState = 'first_launch' | 'normal' | 'keys_present_db_empty' | 'lost_keys' | 'mismatch' | 'keys_unreadable' | 'db_unreadable' | 'update_needed';
  export type RuntimeConfig = { relays: Readonly<Record<number, string | undefined>>; dev: boolean; relayId: number }; // production entry 0 is empty in the repo (D6); a dev entry exists only when dev is true. `dev` is `process.env.EXPO_PUBLIC_BURIDAN_DEV_RELAY === '1'`, inlined at bundle time and set only by the Task 13 build scripts' `--dev-relay` flag; the dev relay URL comes from `EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL` (never committed; the simulator script defaults it to the local relay on `http://localhost:8787`)
  export function classifyBoot(p: { probe: DeviceProbe; dbDeviceId: Uint8Array | null; lastCouple: Uint8Array | null }): BootState;
  export interface AppSession { readonly mode: Mode; readonly boot: BootState; model(): ModelState; self(): { deviceId: string; name: string | null }; write(draft: OpDraft): Promise<WriteResult | SoloWriteResult | { ok: false; reason: 'read_only' }>; subscribe(l: () => void): () => void; createIdentity(name: string): Promise<void>; deleteThisCopy(): Promise<void>; onAppState(s: 'active' | 'inactive' | 'background'): void; stop(): Promise<void>;
    // identity actions, design 6.10 (each is one confirmed action; screens never touch keys)
    startNewList(): Promise<void>;            // lost and mismatch: wipe database and vault, then first launch
    leaveOldThenStartNew(): Promise<{ ok: boolean }>; // keys_present_db_empty with last-couple: signs leave with the old key, then startNewList
    retryKeys(): Promise<void>;               // keys_unreadable: re-reads the vault
    keysRetryFailures(): number;              // startNewList is offered for keys_unreadable only when this is >= 3
  }
  export function createAppSession(p: { platform: Platform; config: RuntimeConfig }): Promise<AppSession>;
  ```
  `Platform` is defined here by composing the adapters Task 11 exports. `write` hides the writer switch (`closed` from the solo writer retries once through the sync client). `update_needed` is the boot state when `createSqlStore` rejects with `StoreSchemaError newer_than_build` (design 6.3): the session opens nothing for writing and the screen says "update the app".

- [ ] **Step 1: Tests.** `classifyBoot` for all rows of design 6.10 including the unreadable-vault row and the rule that unreadable is never absent; `a lost or mismatched session never starts a sync client` (spy); `first launch creates no keys until createIdentity`; `createIdentity writes last-couple only at pairing, not here`; `a write while readonly or lost returns read_only`; `a solo write maps ok, maybe_saved, not_started, invalid_draft, payload_too_large`; `write after the solo record is sealed goes through the sync client`; `onAppState active retries the client and re-evaluates timers, inactive clears nothing but starts no new work`; `deleteThisCopy wipes the database and the vault and returns to first_launch`; `a database that cannot open shows db_unreadable and writes nothing`; `boot promotes staged keys when a final joiner record exists and staged is present, before the identity is classified, and leaves staged alone otherwise`; `ensureSqliteDirectoryExcluded runs before the first database open and again at every boot` (call-order spy); `boot after a completed join is normal, not lost: after promotion the vault device id equals meta.device_id, and a kill after the vault put but before staged is deleted still boots normal after the repeated promotion`; `the device Keys are rebuilt after promotion so signPk is the new one`; `startNewList on lost and on mismatch wipes both and returns to first_launch`; `leaveOldThenStartNew signs SIG_LEAVE with the old key before wiping, and a failed leave wipes nothing`; `keys_unreadable offers retry, never startNewList until keysRetryFailures() >= 3, and never wipes by itself`; `a database written by a newer schema gives update_needed and the session writes nothing`; `onAppState active also calls the relay transport's notifyActive` (spy; design 6.8 lifecycle).
- Memory warning (design 6.8): dropping rendered QR matrices and derived lists is owned by the screens issues that create those caches (pairing-screens and ideas-screens); this issue holds no such cache, so the hook is deferred to them and noted in the PR.
- [ ] **Steps 2 to 4:** fail, implement against fakes, pass. **Commit** `feat(app): AppSession boot, identity and solo writes`.

### Task 15: `AppSession` paired mode, tombstone wiring, leave; `PairingSession`

**Tier:** implementer Sonnet medium; review Opus 4.8 **high** (leave, tombstone, joiner promotion).

**Files:** Modify `app/src/runtime/app-session.ts`; Create `app/src/runtime/pairing-session.ts`; reads `app/src/runtime/config.ts` (Task 14); Test `app/test/runtime/paired-session.test.ts`, `app/test/runtime/pairing-session.test.ts`.

**Interfaces:**
- Produces on `AppSession`: `status(): SyncStatus`, `partner(): { deviceId: string; name: string } | null`, `soloCopy(): ModelState | null`, `endedCopy(): { model: ModelState; endedAtMs: bigint; by: 'self' | 'partner' } | null`, `leave(): Promise<{ ok: true } | { ok: false; reason: 'network' | 'refused' }>`, `nowMs(): bigint`, `banner(): 'none' | 'cannot_reach' | 'not_reaching_partner' | 'relay_unproven_end' | 'relay_unproven_end_clock'` (the `_clock` form adds the clock hint for `from_the_future`), `unreachableSince(): bigint | null`, `startNewSpace(): Promise<void>` (offered after `cannot_reach`; D7: the list stays editable, retry continues, the tombstone is fetched, and the person may start a new space).
  ```ts
  export interface PairingSession { startInviting(): void; startJoining(qr: Uint8Array): void; cancel(): void; subscribe(l: (s: PairingView) => void): () => void; }
  export function createPairingSession(p: { app: AppSession; platform: Platform; config: RuntimeConfig }): PairingSession;
  ```
  `PairingView` is the union of the screen states of pairing-screens section 4 (`qr`, `allow`, `check`, `confirm`, `confirming`, `paired`, `failed(reason)`, `idle`); read that section for names and map each driver callback to one.

- [ ] **Step 1: Tests.** Paired boot builds the sync client with `withTombstoneCheck` around `createRelayTransport(...).syncTransport`; `onEnded` records the end, sets mode readonly, strips the leaver's reactions per the data model and clears `last-couple`; `onUnverified(reason)` (only a fetched tombstone that failed verification) sets banner relay_unproven_end, or relay_unproven_end_clock for from_the_future, and the mode stays paired; a failed fetch or missing roster sets no banner; `endOfSpaceSuspected` (checked on each sync notice and on `active`) raises the cannot_reach banner, calls `checkNow` for a tombstone fetch and verify, and never changes the mode by itself; repeated not_found with no tombstone never makes the copy read-only and `startNewSpace` is offered; `leave signs SIG_LEAVE through Keys, on success or gone closes the client, sets readonly and keeps the signed deleted_at; a failed leave leaves the phone paired`; `last-couple is written before the pairing record commits and cleared at the end`; `PairingSession: one attempt at a time, the joiner driver gets the staged Keys and the inviter the device Keys, showConfirming and showPaired are two phases, the QR matrix reference is dropped at expiry, close, inactive and allow, secrets the driver says to zero are zeroed`; `promotion at final is promoteStaged with `(signPk) => setDeviceId(deviceIdOf(signPk))` as beforeDelete, then the device Keys are rebuilt, and boot repeats it after a kill between the record commit and the promotion`; `pairing record resume at boot, using the drivers' restart() entry points per qr-pairing: inviter locked re-emits the Allow prompt, allowed waits inside the remaining Yes/No window, no lock aborts or discards, joiner joining shows start over, final starts the sync client` (one test each); `PairingSession refuses an unknown relay id or an empty production entry before any request and reports failed(not_available), screen text "Pairing is not available in this build"`; `deviceModel() is passed to both drivers as the model shown in the Allow prompt and the join request`.
- [ ] **Steps 2 to 4:** fail, implement, pass. **Commit** `feat(app): paired mode, tombstone checks, leave and the pairing session`.

### Task 16: Runtime check screen and on-device gates

**Tier:** implementer Sonnet medium; review Opus 4.8 medium.

**Files:** Create `app/src/app/runtime-check.tsx` (a debug route that is not registered at all without `EXPO_PUBLIC_RUNTIME_CHECK=1` at build (root's condition: the file is excluded from the route tree and the bundle, not merely rendered empty; builds without the flag must not ship it)), `app/src/runtime/self-test.ts`; Modify `app/src/app/_layout.tsx` to create the `AppSession` once before any screen; Test `app/test/runtime/self-test.test.ts`, `app/test/index.test.tsx` kept passing.

**Interfaces:**
- Produces: the screen shows, as plain text, the boot state, mode, device id (first 8 hex), a count of ideas, and buttons: "Add test idea", "Run store atomicity test", "Seed 5000 ideas and time a cold start", "Time 100 signatures (seed read cost)", "Wipe this copy" (asks for a confirm tap first). `runAtomicityTest(db: SqlDb): Promise<'whole' | 'torn'>` commits a batch whose third statement throws, then reads the old set back; `runKillTest` stages a batch, kills the process after the third statement (a button, then relaunch), and the next boot reports `whole` or `torn`.

- [ ] **Step 1: Tests (Jest).** `self-test reports whole on a fake that rolls back and torn on one that does not`; `without the flag the route file is not in the route tree and the built bundle has no runtime-check string` (a test over the app's route manifest or a bundle grep in the release build step); `Wipe this copy does nothing on the first tap and wipes on the confirm tap`.
- [ ] **Step 2: Implement; run** the Android release build with the flag (Task 13 script), install on the emulator (if one exists; otherwise on the GrapheneOS phone via root) and on the iOS simulator, and record: first launch creates keys and database, quit and reopen keeps the identity, the atomicity and kill tests report `whole`, "Wipe this copy" returns to first launch, airplane mode and back reconnects only where a relay is reachable: the iOS simulator against the local relay (`wrangler dev --local` as AGENTS.md allows, dev app config variant with the Task 12 network exception); the owner's phone cannot reach a relay on the Mac, so "reconnect after airplane mode on the phone" is recorded as owed. Also here (moved from Task 12, `verify-backup.mjs` itself runs in Task 13): read the iOS flag back on the simulator container with `xattr -p com.apple.metadata:com.apple.MobileBackup` (record the output). Record the two measurements from the screen on the GrapheneOS phone and the simulator: 5000-op cold start (budget 1.5 s) and the per-signature seed read cost.
- [ ] **Step 3: Commit** `feat(app): wire the session at launch and add a gated runtime check screen`.

### Task 17: Docs, final verification and review

**Tier:** the lead does the docs; whole-feature review Opus 4.8 **high** on the packaged diff (lockfile and binaries as stat only).

**Files:** Modify `AGENTS.md` (runtime layout and commands, the `Scheduler`, `RelayHttp` and `SqlDb` ports, the on-device check, the backup mechanism), `README.md` Develop section if a command changed.

- [ ] **Step 1:** `pnpm check` and `pnpm --filter @buridan/relay test`; `python core/vectors-check/verify.py --check core/test/vectors/sync-1a.json` per AGENTS.md (path as in AGENTS.md); paste the exit statuses into the report.
- [ ] **Step 2:** Package the diff, run the high-effort review (`claude -p --model claude-opus-4-8 --effort high`), apply findings with a failing test first.
- [ ] **Step 3:** Open the draft PR. Its body lists every check as Android-only, simulator-only or owed on a real iPhone (keychain reinstall behaviour, backup flag on a device, anything APNs or access-group related). **Commit** `docs: record the app runtime conventions`. Message root: PR ready, APK path, checks. The PR body also has a "for the screens issues" list: the `relay_unproven_end_clock` banner (not in the design's banner table; pairing-screens owns its copy, "the relay says the space was ended but could not prove it" plus a clock hint), the deferred memory-warning cache drop, and the start-a-new-space offer after `cannot_reach`.

---

## Self-review

- **Spec coverage:** 6.1 layers (Tasks 3, 4, 7, 8, 11, 14, 15); 6.2 vault, staged keys (4, 14, 15); 6.3 Store (2, 3); 6.4 Random, Clock, Timer (11); 6.5 HTTP (7); 6.6 socket (8); 6.7 tombstone (6, 9, 10, 15); 6.8 AppSession (14, 15); 6.9 showConfirming (1); 6.10 identity table (14); 6.11 PairingSession (15); 7 threat model (grep and template tests in 11, review focus items); 8 dependencies (11); 9 platform config (12); 10 test plan (all, release build in 13 and 16); 11 phone checks (16, PR body); D1 to D7 (11, 12, 9, 4, 3 and 7, config, protocol 5.2 already edited). Gap noted: relay address configuration table (`relayConfigFor`) is Task 7, the app's table lives in `RuntimeConfig` in Task 14 with an empty production entry.
- **Consistency:** `SqlDb`, `SecretVault`, `RelayHttp`, `OpenSocket`, `Scheduler`, `DeviceProbe`, `Tombstone` are defined in the task that produces them and used by name later. `Platform` and `RuntimeConfig` (Task 14) are the only two types defined by their first use; Task 14 defines them.
- **Revision 2026-12-14 (root's plan review, 17 findings):** all accepted. Items 1 to 3 reordered tasks 7, 8, 12, 13, 14, 16; item 4 added the promotion hook and tests (tasks 4, 14, 15); items 5, 6, 7, 8, 9 added tests to tasks 9, 14, 15 and a `config.ts`; item 10 added the dev-network plugin to task 12; items 11, 12 added the `notifyActive` test and the measurements (tasks 14, 16) and defer the memory-warning hook to the screens issues that own the caches; items 13 to 17 as listed in tasks 3, 6, 9, 12, 15. No finding was rejected.
- **Proportion:** the plan is shorter than the design; bodies are left to the implementers.
