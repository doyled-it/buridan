# app-runtime: the app's real ports and sessions

Status: gate D passed 2026-12-13 (owner decisions in section 12). Issue `app-runtime` (app epic,
v0.1), approved by the owner on 2026-12-13. It depends on `qr-pairing` (done) and `smoke-build`.
`ideas-screens` and `pairing-screens` depend on it. No plan or code is written until gate S of the
smoke build has passed.

Related designs: `2026-12-12-ideas-screens-design.md` (PR #26) and
`2026-12-12-pairing-screens-design.md` (PR #27) define what the screens need from this issue.
`2026-12-09-sync-protocol.md`, `2026-12-09-qr-pairing-design.md` and
`2026-12-09-sync-client-design.md` define the core this issue plugs into.

## 1. Intent

The core has a pairing library and a sync client that run against ports: `Transport`,
`SyncTransport`, `Keys`, `Store`, `Clock`, `Timer`, `Random`, `Outbox`. The two-phone simulation
proves them with fakes and a real relay. Nothing yet connects those ports to a phone. This issue
builds that layer, once, so that both screens issues sit on a tested runtime and do not each grow
their own.

It is also the place where the device's secrets meet the operating system: the signing seed, the
X-Wing seed, the couple key at rest, and the rules for what happens when a phone loses half of its
state. That is why it carries the credential-grade review.

## 2. Goals, non-goals, anti-goals

Goals:

- Real implementations of every port, with the crypto and wire code staying in `core/src/sync/` (the
  repository rule). The app adds storage, randomness, time and sockets, and nothing else.
- Two session objects the screens use and nothing else: `AppSession` (ideas-screens section 4) and
  `PairingSession` (pairing-screens section 4). Screens never hold a driver, a writer or a store.
- A relay `Transport` and `SyncTransport` that the two-phone simulation runs against the real Space
  Durable Object, so the code the phones ship is the code the tests exercise.
- Tombstone verification: no code path reports a space as ended until `leave_sig` has verified
  against the stored roster (owner decision, 2026-12-13; sync protocol 5.3).
- The core fix `JoinerUi.showConfirming` (section 6.9), with the pairing simulation re-run.
- Identity and loss handling: first launch, normal launch, reinstall, restored backup, half-lost state.
- A boot, foreground and background lifecycle that cannot lose a write or resume a rolled-back counter.

Non-goals (named so a plan does not drift into them):

- Screens, navigation and copy (the two screens issues).
- Push notifications (the smoke build proves delivery; wiring the relay's push route is its own issue).
- The share extension, widget and anything that reads the database from a second process.
- Recovery keys, snapshots, private lists (later epics). The runtime keeps room for them (section 6.2)
  and builds none of them.
- Certificate pinning, background sync, a second device per partner.
- Deploying the relay or any Cloudflare change (the owner's decision at relay hardening). The app reads
  the relay address from configuration; no production address is committed.

Anti-goals (would make this a failure even if it technically works):

- A secret in a log, a crash breadcrumb, navigation state, `AsyncStorage`, or a plain file.
- A write the screen was told succeeded that is not on disk.
- A phone that resumes a space after losing its keys or its database and sends a counter the relay
  has already seen (the relay would take it for an attack on the couple).
- A relay that can end a couple's space, or freeze their writes, by sending a message.
- Two copies of the transport code (one for tests, one for phones) that can disagree.

## 3. Constraints

- Expo SDK 58 (React Native 0.88, Hermes, New Architecture). Development builds only; Expo Go cannot
  run these native modules. `core/` imports no React Native or Expo (ESLint enforces it).
- Hermes has no `crypto.getRandomValues` guarantee and no WebAssembly. The core takes every random
  byte through the `Random` port and uses pure-JS `@noble` libraries. This issue must not add a
  hidden dependency on a global `crypto`.
- A phone may be backgrounded, suspended or killed at any moment; a commit may be cut off between
  statements. The `Store` contract already requires one atomic commit.
- The relay speaks HTTP and one WebSocket per couple (sync protocol 5.1, 5.2). All relay output is
  untrusted input (a lying or compromised relay is in the threat model).
- Android release builds use R8 with resource shrinking (research 07; Google Play requires a
  recent target API from 2027-02-15). Native modules must survive minification, so the release-build
  smoke test in section 10 is part of this issue.
- `docs/research/` facts about versions were rechecked on 2026-12-12; section 8 rechecks them again at
  build start.
- Prose rules: no em dashes, no emoji; the repository's AGENTS.md applies.

## 4. What is missing, port by port

| Port or piece | Defined in | Real implementation now | This issue builds |
| --- | --- | --- | --- |
| `Store` | `ports.ts` | `FakeStore` (tests), a crash store in the sim | SQLite store over a thin `SqlDb` port |
| `Keys` | `ports.ts` | `FakeKeys` (tests) | `Keys` over a `SecretVault` port, with a staged slot for a joiner |
| `Random` | `ports.ts` | seeded fake | `expo-crypto` `getRandomBytes` |
| `Clock` | `ports.ts` | test clock | `BigInt(Date.now())` |
| `Timer` | `ports.ts` | test timer | `setTimeout` with foreground catch-up |
| `Transport` (HTTP, pairing frames) | `ports.ts` | `relay/test/sim/transport.ts` (test only) | `createRelayTransport` in core, over an injected `fetch` and WebSocket |
| `SyncTransport` | `ports.ts` | `relay/test/sim/sync-phone.ts` (`SyncLink`, test only) | same factory, same injected sockets |
| Tombstone check | sync protocol 5.2 and 5.3 | none; the sync client treats it as a hint | `verifyTombstone` in core, `withTombstoneCheck` wrapper |
| `Outbox` | `prepairing-outbox.ts` | `createPrePairingOutbox` exists | wired to the real Store and the sync client |
| `AppSession`, `PairingSession` | the two screens designs | none | built here |
| `JoinerUi.showConfirming` | protocol 6.2 step 6 | missing (finding, 2026-12-12) | core change plus simulation |

## 5. Approaches considered

How the transport, the key handling and the store are split between `core/` and `app/`.

A. Everything in `app/`. The app writes the HTTP and WebSocket code, the key code and the SQL, and
tests them with Jest. Simple to find, but it puts wire layouts and key handling in `app/`, which the
repository rule forbids, and the tests could not use the real Durable Object (Jest here is not the
Workers runtime).

B. Logic in `core/`, platform primitives injected from `app/` (recommended). Core gets a
`createRelayTransport({ baseUrl, fetch, openSocket, keys, clock })`, a `createDeviceKeys(vault)`, a
`createSqlStore(db)`, `verifyTombstone` and `withTombstoneCheck`. Each takes the platform piece as a
small port (`fetch`, a WebSocket factory, `SecretVault`, `SqlDb`). `app/` supplies `expo-secure-store`,
`expo-sqlite`, `expo-crypto`, and React Native's `fetch` and `WebSocket`. The simulation runs the
same core transport against the real relay, and SQL runs in Node tests through `node:sqlite` (built
into Node 22, no new package). Cost: more core surface, and a few ports that exist only to be
faked.

C. Native modules per port (Swift and Kotlin). Maximum control of the keychain and the socket, at the
price of two native codebases to maintain, no Expo prebuild story, and R8 rules to own. The product
does not need it.

Recommendation: B. It keeps the "core is the only crypto and wire code" rule true, puts the code that
holds keys under the same test harness as the rest of core (vectors, the sim, fast-check), and keeps
`app/` to storage and sockets.

The independence of the relay stays: `relay/src` still never imports `@buridan/core`. The existing
test-only transport in `relay/test/sim/transport.ts` stays too, as the independent reading that
catches a layout bug on either side. The new core transport gets its own conformance suite against
the real Durable Object (section 10).

## 6. Design

### 6.1 Layers

```
screens (ideas-screens, pairing-screens)
   |  use only
AppSession, PairingSession            app/src/runtime/         React glue, lifecycle, singletons
   |  build and own
drivers and clients (core/src/sync)    inviter, joiner, sync client, solo writer, outbox
   |  call ports
Store, Keys, Transport, SyncTransport,  core/src/sync/*        logic, schema, wire, crypto
Clock, Timer, Random
   |  call platform ports
SqlDb, SecretVault, fetch, openSocket   app/src/runtime/platform/   expo-sqlite, expo-secure-store,
                                                                    RN fetch and WebSocket, expo-crypto
```

New core modules (all under `core/src/sync/`, no React Native or Expo imports):

- `device-keys.ts`: `createDeviceKeys(vault)` implementing `Keys`.
- `sql-store.ts`: `createSqlStore(db)` implementing `Store`, plus the schema and migrations.
- `relay-transport.ts`: `createRelayTransport(cfg)` returning `{ transport, syncTransport, fetchTombstone }`.
- `tombstone.ts`: `verifyTombstone(...)` (pure) and `withTombstoneCheck(...)`.
- `solo-model.ts`: `modelFromSolo(record)`, which replays solo ops into a `ModelState` through the
  same bridge the receive path uses. It does not exist yet (checked 2026-12-13); the screens designs
  assume the app can rebuild a solo model on launch, so it is part of this issue.

### 6.2 Keys and the vault

What exists: `Keys.generateDevice(seeds)` derives the Ed25519 and X-Wing keypairs from two 32-byte
seeds the driver draws from `Random`, and keeps the secrets. The signing key never reaches the
client; the client only calls `Keys.sign`.

`SecretVault` is the one platform port for secrets at rest:

```
SecretVault
  get(name)  -> Promise<Uint8Array | null>     a copy; null means the entry is absent and nothing else
  put(name, bytes) -> Promise<void>            resolves after the platform confirmed the write
  delete(name) -> Promise<void>
```

`get` rejects with `VaultUnavailable` when the platform could not read the entry (a Keystore key
invalidated by a lock-screen change, a keychain that is not yet readable, a decryption error). It
never turns a failed read into `null`: the boot table in 6.10 treats the two differently.

The app's vault stores base64url text in `expo-secure-store` (iOS Keychain, Android Keystore-wrapped
preferences), with `keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` and no `accessGroup`.
Entries:

| Name | Holds | Notes |
| --- | --- | --- |
| `device` | one 64-byte entry: Ed25519 seed (32) then X-Wing seed (32), with a version byte | the phone's identity; the X-Wing seed decapsulates a welcome |
| `staged` | the same layout, for a pairing in progress | section 6.2.2 |
| `last-couple` | 16-byte couple id, not secret | lets a phone with keys and no database still send `leave` (section 6.10) |

Both seeds live in one entry on purpose: a vault write is atomic per entry, so a kill can never leave
a new signing seed beside an old or missing X-Wing seed (stress-test finding F2). On read the entry's
length and version byte are checked; a wrong one is `VaultUnavailable`, not a fresh identity.

`createDeviceKeys` keeps derived secrets in memory only while needed: `sign` reads the seed from the
vault, signs, zero-fills the seed copy and returns. `kemSecret` returns a fresh copy for one
`openWelcome` and the caller zero-fills it (the port's existing contract). The public keys are
cached. `discard()` deletes the vault entry of the slot it manages and zero-fills what it holds.
Reading the seed on every sign costs one Keychain call; the sync client signs per hello and per
leave, not per op (ops are signed through the envelope with the same call, so a batch of writes is a
batch of calls). If a measurement on the phones shows this hurts, the keys can be cached in memory
for the foreground session, and the zeroing moves to the background transition. That is a plan-time
measurement, not a design change.

Hardware backing: neither platform's secure hardware does Ed25519 or X-Wing, so the seeds are
software keys protected by the Keychain or Keystore. This is stated plainly in the privacy policy
later; it is not a gap the design can close.

#### 6.2.1 Accessibility and sharing

`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: readable after the first unlock since boot, so a push-driven
wake or a later extension can read it; never migrated to another device by a backup or the iCloud
keychain, which is what makes "keys absent, database present" mean "restored onto another phone"
(section 6.10). The seeds are not placed in the shared keychain group in v0.1: the share extension
needs to enqueue an idea, not to sign. If a later issue needs a seed in the extension, that issue
asks the owner then.

#### 6.2.2 The joiner's staged keys

Problem found while reading the drivers: `createJoinerDriver` calls `Keys.generateDevice` for every
join attempt and `Keys.discard()` on abandon. A phone has one `Keys`. If that `Keys` is the phone's
identity, a joiner that starts over (or abandons) destroys the identity the solo ideas are keyed
by (`PersistedSolo` is keyed by device id), and an abandoned join leaves the phone with no keys.

Resolution, without a core change: the app gives each driver its own `Keys` view.

- The inviter driver and the sync client get the device slot (`device`).
- The joiner driver gets a staged slot (`staged`). `generateDevice` writes `staged`; `discard()`
  deletes `staged` only.
- At status `final` (the paired record stored; `JoinerUi.showPaired`), the session promotes: one
  `put` of `device` from `staged`, then `delete` of `staged`. Both steps are single-entry, so every
  crash point leaves either the old identity, or the new one with a leftover `staged` that boot
  deletes. The promotion is idempotent and is repeated at boot when a `final` joiner record is on
  disk and `staged` exists (a kill between the write of the record and the promotion).
- The phone's old solo record stays under the old device id. It is the read-only copy of the
  joiner's own earlier ideas (owner decision), read by `modelFromSolo`; it is never sealed.

The inviter's first-launch keys are created at the end of the first-launch name step
(ideas-screens 6.2), not at app start, so a person who only looks at the app creates no identity.

### 6.3 Store over SQLite

The `Store` contract (ports.ts) is the specification: one atomic `commit(batch)` covering the pairing
record, `dropSync`, the sync set and the solo record; copies of every buffer in and out; `load`,
`loadSync`, `loadSolo`.

`SqlDb` is the platform port (a subset of `expo-sqlite`'s async API):

```
SqlDb
  exec(sql)                          multi-statement script
  run(sql, params) / all(sql, params)
  transaction(fn)                    BEGIN ... COMMIT or ROLLBACK, serialized (as built, expo-sqlite opens a plain BEGIN; safe because every call is serialized and the app is the only writer; on-device check owed)
```

The app adapter uses `withExclusiveTransactionAsync`, and every statement of a commit runs on the
transaction object it passes in, never on the shared connection, so nothing interleaves with a
commit. Node tests use `node:sqlite` behind the same port. Because the contract suite on
`node:sqlite` cannot prove the behaviour of `expo-sqlite`'s bridge, an on-device atomicity test is a
gate of this issue (section 10): a commit that fails after its third statement leaves the old set
whole, on a real iOS and a real Android build, before any completion claim for the Store.

Schema (version 1; `meta.schema_version` and a forward-only migration list in core):

| Table | Columns | Holds |
| --- | --- | --- |
| `meta` | `k TEXT PRIMARY KEY, v BLOB` | `schema_version`, `device_id`, `created_at` |
| `pairing` | `id INTEGER PRIMARY KEY CHECK (id = 1), body BLOB` | the one pairing record, encoded by a core codec |
| `sync_set` | `couple_id BLOB PRIMARY KEY, receiver TEXT, since TEXT, local_counter TEXT, hlc TEXT, first_unretained TEXT, last_applied_seq TEXT, unreachable TEXT` | one row per couple; bigints as decimal text |
| `sync_op` | `couple_id BLOB, ord INTEGER, device BLOB, counter TEXT, wire BLOB, PRIMARY KEY (couple_id, ord)` | applied ops, exact wire |
| `outbox` | `couple_id BLOB, counter TEXT, wire BLOB, echoed INTEGER, PRIMARY KEY (couple_id, counter)` | own sealed ops until echoed |
| `solo` | `device_id BLOB PRIMARY KEY, local_counter TEXT, hlc TEXT, sealed_into BLOB` | the solo record head |
| `solo_op` | `device_id BLOB, counter TEXT, hlc TEXT, op_type INTEGER, payload TEXT, PRIMARY KEY (device_id, counter)` | unsealed pre-pairing ops |

Rules:

- Bigints are stored as decimal text and parsed with a strict regex and a range check on read. A
  corrupt row is a load error, not a silent zero. SQLite integers are 64-bit signed and the counters
  are unsigned 64-bit, so text is correct.
- `commit` is one transaction. The `dropSync` delete, the `sync` upserts and appends, the `pairing`
  replace or delete and the `solo` replace run inside it. A thrown error rolls back; `commit` rejects.
  The driver's existing handling of a rejected commit (`not_started`, `maybe_saved`, `storage_failed`)
  stays the single place that decides what the person sees.
- `loadSync` returns the set whole and `loadSolo` the record whole. Large catch-ups load all ops at
  start (the client replays them); a couple's log is bounded by the relay quota (25 MiB, 5000 ops a
  day), so memory is bounded. A plan-time measurement on the owner's phone with 5000 ops confirms
  the cold-start time; the design budget is under 1.5 s for 5000 ops.
- WAL mode (`PRAGMA journal_mode = WAL`) and `PRAGMA synchronous = FULL`. The default `NORMAL` can lose
  the last commit on power loss in WAL mode; the sync client's contract (a write is saved only when
  `commit` resolved) needs the committed write to survive. Writes are small, so the cost is small.
- Foreign keys are not used; the batch is the unit of consistency.
- A schema newer than the build (a downgrade) opens read-only to the point of showing an
  "update the app" notice and writes nothing.
- The database file lives in the default SQLite directory of the app's sandbox, not a shared App Group
  (nothing else reads it in v0.1).

At-rest protection and backups (owner decision D2, section 12): the file holds plaintext ideas, the
couple key `CK` (inside the pairing record) and sealed wires. It is protected by the operating
system's file protection and is excluded from every backup (section 9).

### 6.4 Random, Clock, Timer

- `Random.bytes(n)`: `expo-crypto` `getRandomBytes(n)`, which uses the platform CSPRNG. It is the only
  source of randomness the core can see. A Jest test removes `globalThis.crypto` and runs the pairing
  and sync suites to prove no hidden dependency on it.
- `Clock.now()`: `BigInt(Date.now())`. The clock-skew handling is the sync client's.
- `Timer`: `set(id, atMs)` computes the delay from `Date.now()` and arms one `setTimeout` (delays
  above 2^31 - 1 ms are re-armed in steps). JavaScript timers do not run while the app is suspended and
  drift under load, so on `AppState` becoming `active` the adapter re-evaluates every pending id and
  fires any whose `atMs` has passed. `onFire` is called through the same serial queue the drivers
  expect; the adapter never calls it re-entrantly from inside `set`.

### 6.5 Relay `Transport` over HTTP

`createRelayTransport({ baseUrl, fetch, openSocket, keys, clock })` returns the three things
`Transport`, `SyncTransport` and `fetchTombstone`.

`baseUrl` comes from configuration, selected by the QR's `relay_id` byte (sync protocol 6.2: 0 is
production). The app config holds a table `{ 0: production url }` plus, in development builds only,
one local development entry under another id. The
production entry is empty in the repository until the owner deploys; an empty entry makes the app
show "Pairing is not available in this build". The development entry is a `wrangler dev --local`
address and is only compiled into development builds.

Mapping, one HTTP call per `Transport` method (sync protocol 5.2): the transport builds the body with
the spec's field names and base64url (unpadded, canonical), signs `SIG_CREATE` for `POST /spaces` and
`SIG_HTTP` for device-authenticated calls through `keys.sign`, and sets
`Authorization: Buridan device=<id>, ts=<ms>, sig=<b64>` (`<id>` is the 16-byte device id as unpadded base64url, as the relay reads it). The signature covers the exact body bytes,
the method, the path as sent and the `Host` (`originOf(host)`). The path is built once and signed
and sent from the same string; the body is serialized once and the same bytes are hashed and sent.
Join-token calls (`GET` and `DELETE` of the join, `confirm`) use the `jt` header or body as the
protocol says, not a device signature.

Results: a 2xx parses to the success shape; a non-2xx with a JSON `{ error }` in the closed
`RelayErrorCode` set becomes `{ ok: false, error, retryAfterMs?, serverTimeMs? }` (from
`retry_after_ms`, and `server_time` on `clock_skew`); an error code outside the set, a
non-JSON body, a timeout or a network failure rejects the promise (the drivers retry with their own
schedule). A 5xx is a rejection, not a `RelayResult`.

Hardening of the reader (the relay is untrusted):

- The response body is read with a size cap per call (64 KiB for control calls; the welcome and
  tombstone responses are far smaller; one `ops` batch is capped by the protocol at 1 MiB plus
  framing, so the cap there is 2 MiB). Over the cap rejects.
- Every field is checked for type and exact length before use: ids 16 bytes, nonces 24 or 32, DR 1265,
  `join_id` 16. A malformed success body rejects the call; it is never partly used.
- Decimal strings match `^(0|[1-9][0-9]{0,19})$` and fit in unsigned 64 bits.
- Unknown fields are ignored; unknown error codes reject; `__proto__`-style keys are never copied
  (fields are read by name, not spread).
- Timeouts: 15 s per request (an `AbortController`), no automatic retry inside the transport.
- No redirects are followed to another host (`redirect: 'error'`); a redirect is a rejection.
- Only `https` is accepted for relay id 0. `http` and `ws` are accepted only for the development entry
  and only in a development build. A QR whose relay id is not in the table is refused before any request.
- Nothing about a request or response body is logged. Logs carry the method, the path template with
  ids replaced by `:id`, the status and the elapsed time.

Clock skew: a `clock_skew` result carries the relay's time (`serverTimeMs`), which the sync client
shows as the existing notice. The transport never adjusts the signing timestamp by the relay's clock,
because that would let a relay steer a phone's signatures.

### 6.6 `SyncTransport` and the pairing message stream over WebSocket

`openSocket(url)` is the one WebSocket port: `{ onopen, onmessage(text), onclose(code, reason),
onerror, send(text), close() }`. The app adapter wraps React Native's `WebSocket`. The sim adapter
wraps the Worker's `WebSocketPair` client.

- `SyncTransport.open` connects, waits for the relay's `challenge` frame, validates it (nonce 32 bytes,
  decimal time, proto range) and returns a `SyncConnection` whose `hello(sig)` sends the hello with
  exactly the `coupleId`, `deviceId`, `since` given to `open`. The signature input
  (`sigWsInput`) is built by the driver, as today. A handshake the relay refuses maps to a
  `SyncCloseReason` (the closed set in `ports.ts`). A frame the transport
  cannot parse is dropped; three in a row close the socket as `bad_request`.
- `frames` is a single-consumer async iterable ending with `closed` exactly as the port says. A
  `close()` by the client ends it with no `closed` frame.
- `put(id, wire)` serializes the wire before it returns and sends one text frame; it never throws.
  A socket that is not open drops the put (the outbox keeps the wire).
- `Transport.messages(coupleId)` (the inviter's pairing frames) uses a second, separate authenticated
  socket with the same handshake and reconnect-with-resume as the simulation's `FrameStream`. It ends
  when the space is deleted or the consumer returns.

Liveness. React Native cannot send a protocol ping and a suspended socket can look open. The
transport sends the text `ping` every 25 s while the app is active and the relay answers `pong`
without waking the Durable Object (relay `setWebSocketAutoResponse`); no `pong` within 10 s closes
the socket as `network`. On `AppState` becoming `active` it pings at once. This costs no relay
storage and no billed DO wake-up.

Background. The app does not try to hold the socket in the background. On `inactive` or
`background` the session leaves the socket to the OS; on `active` it calls `SyncClient.retry()`. A
catch-up is bounded by the relay's one-full-catch-up-per-minute limit (a `rate_limited` close carries
`retryAfterMs`).

### 6.7 The tombstone-verifying transport

Rule (owner, 2026-12-13, sync protocol 5.3): only a tombstone whose `leave_sig` verifies against the
stored roster makes the copy read-only. An unverifiable one shows "the relay says the space was ended
but could not prove it" and the copy stays read-write.

`verifyTombstone({ tombstone, coupleId, roster, nowMs })` is pure (as built, the 5 minute skew allowance is the constant `TOMBSTONE_SKEW_MS`, not a parameter) and lives in
`core/src/sync/tombstone.ts`. It returns `{ ok: true, deletedAtMs, byDevice }` or
`{ ok: false, reason }` with `reason` in a closed set:

| Reason | Meaning |
| --- | --- |
| `malformed` | wrong lengths, or a field that does not parse |
| `wrong_couple` | `couple_id` is not ours |
| `unknown_device` | `device_id` is not in our stored roster |
| `bad_signature` | `leave_sig` does not verify with that device's roster key over `sigLeaveInput(coupleId, deletedAt)` |
| `from_the_future` | `deleted_at` is later than `nowMs + skewMs` (skew allowance 5 minutes, the HTTP window) |

The verification key is the roster's stored signing key, never one the relay sends. The couple id is
inside the signed bytes, so a real tombstone of another couple's space cannot verify for ours.

`withTombstoneCheck(inner, { loadRoster, fetchTombstone, clock, onEnded, onUnverified })` wraps a
`SyncTransport`:

1. `open` returns `{ ok: false, reason: gone }`, or a connection's `closed gone`, or a
   `space_deleted` frame arrives: the wrapper holds the frame, fetches
   `GET /spaces/{c}/tombstone` (no authentication), loads the roster from the stored receiver state
   (`loadSync(coupleId).receiver`), and verifies.
2. Verified: `onEnded(tombstone)` fires once (the session records it, shows `p-readonly` and removes the
   leaver's reactions and private answers from the copy per product design 7.9), and the wrapper
   passes `gone` through, so the client stops.
3. Not verified, or the fetch failed: the wrapper never passes `gone` on. It substitutes
   `closed { kind: 'not_found' }` so the client's own 24-hour, 3-launch end-of-space evidence
   continues, and for a tombstone that was fetched but failed it calls `onUnverified(reason)` so the
   banner says "the relay says the space was ended but could not prove it" (a `from_the_future`
   reason adds the clock hint). The copy stays read-write.
4. A phone that itself left does not run the check; `leave()` records the end locally.

If no roster can be loaded (a joiner killed before its write), nothing verifies and the wrapper
behaves as in step 3.

Consequences that follow from the owner's rule, so a plan does not undo them: the sync client's
24-hour, 3-launch end-of-space evidence (`endOfSpaceSuspected`) never changes the mode by itself. It
raises a banner and triggers the tombstone fetch above. The mode becomes `readonly` only from a
verified tombstone or the person's own "Leave this list". A tombstone cannot be replayed into a new
space: `couple_id` is `SHA-256(Z("couple-id") || couple_nonce)[0..16]` with a fresh random nonce per
space (sync protocol 2.1), so an old tombstone does not verify for a new couple, and a paired space is
never recreated under its old id.

### 6.8 `AppSession`

One object per app process, created in the root layout before any screen renders, exposing the shape
in ideas-screens section 4 plus what the screens designs added: `mode`
(`'solo' | 'paired' | 'readonly' | 'lost'`), `self`, `partner`, `write`, `status`, `nowMs`, and the
read-only copies (`soloCopy()` for a joiner's earlier ideas, `endedCopy()` for the ended or left
space). It owns, and screens never see:

- the `SqlDb`, `Store`, `Keys` slots, `Random`, `Clock`, `Timer`;
- one `SoloWriter` (while the record is open) and one `SyncClient` (once paired), and the switch;
- the lifecycle hooks (`AppState`) and a single serial queue for session-level transitions.

Boot sequence (restart safe; every step is idempotent):

1. Open the database, run migrations. A failure shows "Buridan cannot open its data" with a retry and
   writes nothing.
2. Read the identity state (the table in section 6.10) from the vault and the database.
3. Promote staged keys if a `final` joiner record exists and `staged` is present (section 6.2.2).
4. Load the pairing record. Resume per the qr-pairing restart rules: `idle` nothing; inviter `locked`
   with a lock resumes and re-emits the Allow prompt; `allowed` with a lock keeps waiting for CONFIRM
   inside the remaining Yes/No window; no lock aborts or discards; joiner `joining` shows start over;
   a `final` record starts the sync client.
5. Build the model: `modelFromSolo(record)` when solo and unsealed; the sync client's replay
   (`onModelChanged`) when paired; both read-only when `mode` is `readonly` or `lost`.
6. Start the sync client (paired) or the solo writer (solo), then publish the first state. First paint
   waits only for steps 1 to 5.

`write(draft)` hides the writer switch: it maps `ok`, `maybe_saved`, `not_started`, `invalid_draft`,
`payload_too_large` through, and retries once through the sync client on `closed` (ops sealed while
the screen was open). A write while `mode` is `readonly` or `lost` returns `not_started` with the
reason `read_only`; the screens never offer it, so this is a guard, not a flow.

Lifecycle:

- `active`: `SyncClient.retry()`, re-evaluate timers, ping the socket.
- `inactive` or `background`: the pairing QR is cleared (pairing-screens section 9), pending commits
  are awaited by the serial queue, no new work is started.
- A memory warning drops caches (rendered QR matrices, derived lists) and nothing else.
- A crash or kill at any point is the same as a restart: the Store commit is atomic and every driver
  resumes from its record.

### 6.9 The core fix: `JoinerUi.showConfirming`

Protocol 6.2 step 6: after the joiner sends CONFIRM it shows "Paired with <inviter>" (the proof the
inviter's human is asked to look for in step 7). The joiner driver calls `showPaired` only at status
`final`, which is after the inviter's Yes, and has no earlier callback. Result: the inviter is asked
to confirm a screen that does not exist yet.

Change, in `core/src/sync/` only:

- `JoinerUi` gets `showConfirming(inviterName: string): void`.
- `joiner-session.ts` emits a `show_confirming` effect when the relay has accepted CONFIRM and the
  state moves to `confirming`, carrying the inviter's name opened from the welcome. It is emitted once
  per join, never before a welcome opened and verified, and not again on a CONFIRM retry.
- `joiner-driver.ts` executes it through `callUi`. `showPaired` keeps its meaning ("final, record
  stored").
- Tests: the reducer test table gets "never before a verified welcome", "once", and "not after
  start-over"; the pairing simulation asserts the joiner's `showConfirming` happened before the
  inviter's `promptYesNo` was answered, in the happy path and in the replay and restart scenarios.
  `pnpm --filter @buridan/relay test` re-runs the simulation (AGENTS.md rule).
- The screens text: "Paired with Sam" appears on the joiner's phone at `showConfirming`, with the
  quiet line "Waiting for Alex to confirm". The word "Paired" stays honest: the text on this screen
  is the protocol's, and the final state arrives at `showPaired`.

### 6.10 Identity, loss and leaving

The phone's identity has three durable pieces: the vault seeds, the database and the relay's roster.
At boot the runtime reads the first two:

| Vault seeds | Database | State | What the runtime does |
| --- | --- | --- | --- |
| absent | empty | first launch | show first launch; create keys at the end of the name step |
| present | present, same device id | normal | boot as in section 6.8 |
| present | empty (no meta) | setup interrupted, or an iOS reinstall (the keychain survives uninstall) | no solo data: finish setup if the database was never used; if `last-couple` is set, offer "Leave the old list, then start a new one" (signs `leave` with the old key) |
| absent (the read succeeded and the entry does not exist) | present | lost keys (keychain wiped on the phone, or a Keystore key gone for good; a restored backup does not land here because the database is excluded from backups, so it is a first launch) | `mode: 'lost'`: the model is a read-only copy, with "Start a new list" |
| unreadable (`VaultUnavailable`) | any | keys not readable right now | no sync client, no wipe, no "start a new list": the screen says "Buridan cannot read its keys on this phone" with "Try again". After three failed tries it also offers "Start a new list", with a plain warning that it abandons this phone's place in the old one. A passcode or biometric change on Android is the usual cause. |
| present | present, different device id | mismatch | same as lost keys |

Never resume a space with a possibly rolled-back counter: a `lost` or mismatched phone does not open a
sync client. The relay also protects the couple: `ready.yourLastCounter` against our counter is the
rollback check the sync client already performs, and a database restored from an older copy (keys
kept) trips it.

`last-couple` is a vault entry written before the pairing record is committed (a stale entry points at
a space that never formed; `leave` on it returns `not_found`, which is fine). It is cleared when the
space ends and the leave or tombstone is recorded.

Leave (paired): `Transport.deleteSpace({ coupleId, deletedAtMs })` signed with `SIG_LEAVE` through
`Keys`. On the relay's success (or `gone`), the session closes the sync client, strips the other
partner's reactions and private answers from the copy, sets `mode: 'readonly'` and keeps the ended
date from the signed `deleted_at`. A failed leave leaves the phone paired and says so. "Delete this
copy" wipes the database and the vault and returns to first launch, behind its own confirmation.

### 6.11 `PairingSession`

A thin object over the two drivers' `InviterUi` and `JoinerUi` callbacks, exactly the seam in
pairing-screens section 4. It builds a driver per attempt (fresh ports, the device or staged `Keys`),
forwards callbacks to its subscribers, zero-fills what the driver says to zero, and enforces the
single-attempt rule (one inviting or joining at a time). The QR matrix is built inside `showQr`, held
by reference in one place and cleared at expiry, on close, on `inactive` and when `p-allow` opens. A
joiner attempt gets the staged `Keys`; the inviter gets the device `Keys`. `showConfirming` and
`showPaired` become two distinct phases of `onJoin`.

## 7. Secrets and threat model

| Secret or asset | Where it lives | In memory | Never |
| --- | --- | --- | --- |
| Ed25519 seed, X-Wing seed | vault only | one signing call, then zero-filled | logs, state, `AsyncStorage`, the shared keychain group, crash breadcrumbs |
| Couple key `CK` | the pairing record in SQLite, and the sync client's copy | the client holds a copy, zeroed on `stop` | logs, navigation, any second store |
| Pairing secret `s` | the QR (two minutes) and the inviter record while `invite` | the driver and the QR matrix | logs, clipboard, screenshots where the OS allows blocking |
| Relay responses | memory | parsed then dropped | trusted without length and type checks |
| Plaintext ideas | SQLite and memory | the model | logs |

Threats and what stops them (the review checks each):

- Lying relay ends the space: stopped by tombstone verification (6.7). The relay cannot forge
  `leave_sig`.
- Lying relay freezes writes: an unverifiable tombstone leaves the copy read-write (owner decision).
- Lying relay returns oversized or malformed bodies: size caps and strict decoders (6.5).
- Lying relay replays or reorders ops: the receive path (core, done) and the rollback check.
- Redirect or downgrade to another host: `redirect: 'error'`, `https` only in release.
- Another app on the phone: the sandbox, plus device-only Keychain and Keystore entries. A rooted or
  jailbroken phone is out of scope.
- A stolen unlocked phone: out of scope in v0.1 (no app lock; a later privacy issue).
- Backup extraction: section 9 and decision D2.
- Log scraping: a lint rule (`no-console` plus a typed `log()` taking state names, never payloads) and
  a test that greps the runtime for `console.` and for any use of a secret-typed identifier in a
  string template.
- A malicious QR: it carries a secret and a couple id, not a URL; a random Buridan QR cannot make the
  app contact a host the relay table does not list (relay id must be 0 or the development id).

## 8. Dependencies

Approved already (owner, 2026-12-13): `expo-sqlite`, `expo-secure-store`, `expo-crypto`,
`react-native-svg`, `expo-font`, optional `expo-haptics`, and for pairing `expo-camera` and `qr` and
optional `expo-screen-capture`. Versions below were read from the npm registry on 2026-12-12; the plan
rechecks them (and the SDK 58 compatibility table) at build start.

| Package | Version | Licence | Size (unpacked) | Used for here |
| --- | --- | --- | --- | --- |
| `expo-sqlite` | 58.0.19 | MIT | about 31 MB (native sources) | the `SqlDb` adapter (section 6.3) |
| `expo-secure-store` | 58.0.4 | MIT | about 229 KB | the `SecretVault` adapter (section 6.2) |
| `expo-crypto` | 58.0.9 | MIT | about 295 KB | `Random` |

New, for the owner to approve with this design:

| Package | Version | Licence | Size | Why | Permissions |
| --- | --- | --- | --- | --- | --- |
| `expo-device` | 58.0.5 | MIT | about 157 KB (one dependency, `ua-parser-js`, used for the web build only) | `Device.modelName` for the phone model the join and the Allow prompt show ("iPhone 15", "Pixel 9"). The protocol has the human compare name and model before Yes; on iOS, React Native alone does not expose the model. | none |

If the owner declines `expo-device`, the fallback is a platform and version string ("iOS 26.1",
"Android 17"), which is weaker for the human check. Recommendation: approve it.

Not needed, and why: a network library (the platform `fetch` and `WebSocket` are enough, and
`NetInfo` adds a native module for a hint the retry logic does not need); `expo-network`;
`expo-application`; `uuid` (ids come from `Random`); a state library; any crypto package (core's
`@noble` set is enough). `node:sqlite` in tests is part of Node 22, not a package.

## 9. Platform configuration

- iOS: `ATS` stays on; the development build adds a local-network exception only in its own app config
  variant. Keychain access group: none for the seeds. File protection class stays the default.
- Android: `android:allowBackup="false"` and data extraction rules that exclude the database and the
  secure-store preferences, in the release and the smoke variants. R8 and resource shrinking on; the
  release smoke test (section 10) opens the app through boot, first launch, an idea write and a
  restart. Keep rules for `expo-sqlite` and `expo-secure-store` come from their own packages; the plan
  records any additional rule it needed.
- iOS backups (owner decision D2): the SQLite file, its `-wal` and `-shm` files and anything else that
  holds `CK` are excluded from iCloud and device backups (`NSURLIsExcludedFromBackupKey`, set on the
  files after creation and again after any re-creation). The plan first checks whether
  `expo-file-system` on SDK 58 can set the flag on the database path. If it cannot, a few lines of
  local native code (a config plugin or a small Expo module) are approved in principle (as built: the local module `app/modules/buridan-backup/`; on iOS the flag is stored as the extended attribute `com.apple.metadata:com_apple_backup_excludeItem` with the value `com.apple.MobileBackup` on the SQLite directory, not the legacy `com.apple.MobileBackup` attribute; read back on the simulator), and the plan
  names the exact mechanism and a test that reads the flag back on a device. The seeds are already
  device-only. A restored phone therefore starts without the list and pairs again.
- Both: no analytics SDK, no remote logging, no crash reporter in v0.1 (a later issue decides one,
  with the privacy policy).

## 10. Test plan

Core (Vitest, fast, no network):

- `device-keys`: sign and verify, `kemSecret` copy semantics, zero-fill of the seed copy after a sign,
  staged slot isolation (discard of staged leaves device intact), promotion idempotence, a crash at
  every vault call of generation and of promotion (the identity is always whole, old or new),
  `VaultUnavailable` is never read as an absent identity.
- `sql-store` against `node:sqlite`: every `Store` contract test the fake passes (the contract suite
  is extracted so `FakeStore` and `SqlStore` run the same cases), atomicity under an injected failure
  in each statement of a commit, buffer copy semantics, strict bigint read, corrupt row handling,
  migration from version 0 (empty) and a refused downgrade, WAL and synchronous settings applied.
- `relay-transport` with a fake `fetch` and a fake socket: signature inputs match `sigHttpInput` and
  `sigWsInput` byte for byte against the test vectors, path and body signed are the path and body sent,
  every error code maps, size caps, malformed bodies, redirect refusal, scheme refusal in release,
  skew handling, liveness ping and timeout, three-bad-frames rule.
- `verifyTombstone`: vectors for each reason (generated with the existing vector tool and checked by
  the independent Python verifier for the signature input), a property test that no mutation of any
  tombstone field verifies, and a real tombstone for another couple.
- `withTombstoneCheck`: verified passes `gone` once; unverified, failed fetch and future date never
  pass `gone` and substitute `not_found`; the roster missing case.
- `JoinerUi.showConfirming`: the reducer cases in section 6.9.

Relay simulation (`pnpm --filter @buridan/relay test`, real Durable Object):

- The existing pairing and sync simulations re-run unchanged with the core transport swapped in for the
  test transport, plus the `showConfirming` ordering assertion. A relay that returns a forged
  tombstone, a tombstone of another couple, a stale one and a real one, in each of the three places
  (`open`, `closed gone`, `space_deleted`).
- A phone restarted at every `await` of a pairing and of a write (the existing crash-store harness).

App (Jest with fakes for `expo-*`): boot state table (all five rows), lost-keys mode never starts a
client, write mapping, the writer switch, lifecycle (`active` retry, timers re-evaluated), no
`console.` in `app/src/runtime`, and a source check that no secret-typed value reaches a string
template.

On-device Store atomicity (a gate, not an option): a debug-only build hook runs a commit with a
failure injected after the third statement, kills the process mid-commit, and reopens; the old set
must be whole. It runs on the owner's phones with the other checks in section 11 and on both
simulators in CI where the platform allows.

Release build: an Android release build with R8 and resource shrinking runs the boot test on the
emulator; an iOS release build does the same on the simulator.

Security review (Opus 4.8 at high effort, per the owner): after the vault, the transport and the
tombstone tasks, and the final whole-feature review.

## 11. Phone checks for the owner

Gate S for this issue is a short set, because the screens come later: install the build on both
phones; first launch creates keys and a database without a crash; quit and reopen keeps the identity;
airplane mode and back reconnects and a queued write sends; "Delete this copy" returns to first
launch; (iPhone) delete and reinstall shows the keys-present state, not a silent fresh start; (any)
a restore from backup (iOS or Android) starts without the list, as first launch, if the owner is willing to try it.

## 12. Owner decisions, 2026-12-13

Gate D passed on 2026-12-13. The owner approved D1 to D6 as recommended, and ratified D7 (a spec change). The
reasoning is kept where it explains a constraint.

D1. Seed storage: Keychain and Keystore through `expo-secure-store`,
`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, outside the shared keychain group, software keys, no app lock
in v0.1. Accessibility can be tightened later because it can be changed on a write.

D2. Backups: EXCLUDE. `CK` is the asset that matters: it decrypts every op the relay stores for the
couple, and v0.1 has no rekey. The SQLite file (with its `-wal` and `-shm`) and anything else holding
`CK` is excluded from the iOS backup, and Android uses `allowBackup=false` (section 9). A restored
phone starts without the list and pairs again; with the keychain seeds device-only and the database
absent, it boots as first launch (section 6.10). If `expo-file-system` cannot set the iOS flag, a few
lines of local native code are approved in principle and the plan names the mechanism. SQLCipher and
splitting the secrets out of SQLite were considered and are not chosen.

D3. `expo-device` 58.0.5 (MIT, 157 KB) is approved, added when the build starts (section 8).

D4. The joiner uses a staged `Keys` slot (section 6.2.2) so an abandoned or restarted join never
destroys the phone's identity. A phone that joins gets new device keys at the moment it pairs, and its
earlier ideas stay a read-only copy under the old identity.

D5. The transport lives in `core/` with injected platform ports (section 5, approach B), so the
simulation runs the shipped code. `JoinerUi.showConfirming` (section 6.9) lives in this issue, which
also settles item 9 of the pairing design's decision list.

D6. The relay address is configuration, with no production value committed. A build without one shows
"Pairing is not available in this build".

D7. Sync protocol 5.2 edited (owner, 2026-12-13): repeated `not_found` with no tombstone never makes
the copy read-only. The phone shows "cannot reach your space since <date>", keeps retrying, fetches
the tombstone, and offers to start a new space; the list stays editable. Only a verified `leave_sig`
or the person's own Leave makes it read-only. This design follows it: `endOfSpaceSuspected` only
escalates the banner ("Your changes are not reaching Sam. Leave this list, or keep waiting.") and
triggers a tombstone fetch (section 6.7). The edit is in this pull request, in
`2026-12-09-sync-protocol.md` section 5.2.

Open questions for the plan, not for the owner:

- Cold-start time with 5000 ops on the owner's phone (budget 1.5 s) and the cost of reading the seed
  on every sign; both are measurements, not design choices.
- Exact `expo-sqlite` call for exclusive transactions on SDK 58 (the on-device atomicity test in
  section 10 is the gate, not the reading of its documentation).

## 13. Shape of the work (for the plan, not the plan)

Roughly eight tasks in dependency order: the Store contract suite and `SqlStore`; `device-keys` and the
vault adapter; `relay-transport` and its conformance suite; `verifyTombstone` and the wrapper;
`JoinerUi.showConfirming` and the simulation; the `app` adapters (`SqlDb`, vault, timer, random, sockets)
and the release-build smoke; `AppSession` boot, lifecycle and the identity table; `PairingSession`.
Security-grade tasks (keys, transport, tombstone, boot identity) get a fresh implementer and a
high-effort Opus 4.8 review; the rest follow the standing tiers.

## 14. Stress test

Independent session (a separate `claude -p` process on `claude-opus-4-8` at high effort, no tools, given
only this design and a brief on the core facts; run 2026-12-13 with the attack, failure-mode and
assumption lenses). Its output is kept in the lead's scratchpad report. Verdict: approve with the
fixes. Each finding was checked against the code and specs before acting (receiving-code-review).

Strongest form of the proposal as the reviewer restated it: all crypto, wire and SQL logic in
`core/` behind small platform ports so the simulation runs the shipped code; keys only in the
Keychain or Keystore as device-only software seeds, read per signature; one atomic WAL commit; a staged
joiner key slot; a fully untrusted relay; a restart-safe boot that refuses to resume a sync client
when keys or database are missing.

| # | Finding | Checked | Disposition |
| --- | --- | --- | --- |
| F1 | Store atomicity rests on an `expo-sqlite` API not yet confirmed, and the contract suite runs on `node:sqlite`, a different engine (reviewer: blocker). | True that Node tests cannot prove the bridge's behaviour. SQLite itself is atomic inside one transaction; the risk is a statement running outside the transaction object. | Accepted, as a gate: every statement runs on the transaction object (6.3), and an on-device failure-injection and kill test is required before any completion claim on the Store (section 10). Severity on my reading: important, kept as a gate. |
| F2 | Vault writes are per entry, so key generation and promotion could leave a new signing seed beside an old X-Wing seed (blocker). | True for the first draft, which used `device/sign` and `device/kem`. | Fixed: one 64-byte entry per identity with a version byte (6.2, 6.2.2), crash-at-every-call tests. |
| F3 | The couple key `CK` sits in the SQLite file, which iCloud backs up on iOS; D2 reasoned about ideas, not `CK` (important). | True. The device seeds are not in any backup, so `CK` alone does not read the relay, and the plaintext ideas in the same backup are already exposed; but `CK` is the right asset to weigh. | D2 rewritten around `CK`; excluding the file from the iOS backup was recommended and the owner chose it (D2). |
| F4 | A failed secure-store read looks like "absent", so a Keystore invalidation could tell a healthy couple their keys are lost (important). | True as a risk: the first draft keyed the boot table on present or absent only. | Fixed: `VaultUnavailable` is distinct from null; a new boot-table row shows a retry, never wipes, and offers "Start a new list" only after three failures (6.2, 6.10). |
| F5 | An old real tombstone could end a re-paired space if the couple id repeated (important, conditional). | `couple_id = SHA-256(Z("couple-id") \|\| couple_nonce)[0..16]` with a fresh random nonce per space; a paired space is never recreated. | Does not apply. Recorded in 6.7 so a plan does not weaken it. |
| F6 | The `not_found` substitution might let the 24-hour, 3-launch evidence freeze the copy without a verified tombstone, against the owner rule (important, conditional). | The client only counts and raises `cannot_reach`; the app decides. But sync protocol 5.2 prose still says the copy goes read-only on that evidence, which contradicts the ratified 5.3. | Design follows 5.3 (6.7 consequences). The prose conflict was a new owner question; the owner ratified the 5.2 edit (D7). |
| F7 | Default iOS file protection leaves `CK` readable after first unlock; use `NSFileProtectionComplete` (minor). | True, and v0.1 has no background work. But a push-woken launch or the later share extension would fail to open the file while the phone is locked. | Declined for v0.1; recorded for the `share-in` and push issues to revisit. |

What held up (reviewer): approach B and running the shipped transport in the simulation; tombstone
verification against the stored roster; staged joiner keys; the untrusted-reader hardening; WAL with
`synchronous=FULL`; refusing to open a sync client in `lost` or mismatched state.

Revised recommendation: keep approach B and approve with these fixes. The owner approved the design
on 2026-12-13, chose to exclude the database from backups (D2) and ratified the 5.2 edit (D7).
