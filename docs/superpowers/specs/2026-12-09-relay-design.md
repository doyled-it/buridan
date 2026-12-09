# Buridan: relay implementation design (sync epic, issue `relay`)

Date: 2026-12-09. Status: proposed, awaiting gate D. Implements the relay side
of the stage 1a contract in [sync-protocol](2026-12-09-sync-protocol.md)
sections 3.4, 4, 5 and 6 in `relay/` (a Cloudflare Worker and one Durable Object
per couple). The protocol spec is the contract; this file records how it is
built and the calls the spec leaves open.

## Scope

In: the Worker router, the per-couple Durable Object (SQLite storage), device
authentication (SIG_CREATE, SIG_HTTP, SIG_WS), the operation log with counter,
size, rate and quota checks, the WebSocket (challenge, hello, ready, put, ops,
caught_up, hint, ping/pong), the pairing endpoints (invite, joins, decision,
confirm, finalize, abort), push token storage and quiet hours, leave and
tombstone, expiry and inactivity, `clock_skew`, per-IP creation limit, and a
push sender behind an interface.

Out: key material of any kind (the relay never holds a couple key), the
envelope encryption (issue `envelope`), the phone side of pairing (issue
`qr-pairing`), anything in 1b (reserved endpoints and messages return
`bad_request` or are unknown to this version), relay hardening and load tests
(launch epic), and **any deployment**. Nothing here runs `wrangler deploy`,
logs in to Cloudflare or creates a Cloudflare resource. Tests run locally in
vitest with the Workers pool and a local `wrangler dev` smoke run.

## Approaches

1. **Router Worker plus one SQLite-backed Durable Object per couple, a small
   independent verifier module in `relay/src` (recommended).** The relay
   re-implements only the byte layouts it must check (`HDR` parse, `SIG_OP`,
   `SIG_CREATE`, `SIG_HTTP`, `SIG_WS`, `SIG_LEAVE`, `device_id`, `couple_id`,
   `VERIFIER`) from the spec using `@noble/curves` and `@noble/hashes`. It does
   not import `core`, so the two issues run in parallel and the relay is an
   independent second reading of the spec. Once both are merged, a relay test
   reads `core/test/vectors/sync-1a.json` and checks the same bytes.
2. Import the layouts from `@buridan/core`. Removes duplication but makes the
   relay wait for the envelope issue and gives no independent check of the spec
   reading. Rejected for now; revisit if the vector check finds drift.
3. Several Durable Objects per couple (log, pairing, push). More isolation, more
   cost and cross-object races on `finalize`. Rejected: one object serializes
   every state change of a couple.

## Components (`relay/src/`)

- `index.ts`: router. Validates the path and `couple_id` shape, routes to the
  couple's Durable Object (`idFromName`), applies the per-IP creation limit.
- `ip-limit.ts`: a second small Durable Object keyed by a hash of the client IP
  for `CREATE_PER_IP_HOUR`. The IP is hashed before use as a name and never
  stored beyond the hour.
- `space.ts`: the couple Durable Object. WebSocket Hibernation API
  (`acceptWebSocket`, attachments for the authenticated device and the pending
  challenge), `setWebSocketAutoResponse` for `ping`/`pong`, one alarm
  scheduled at the earliest deadline (unpaired TTL, join TTL, invite expiry,
  inactivity, tombstone TTL, quiet-hour push flush).
- `schema.ts`: SQLite tables: `space`, `devices`, `ops` (seq, device, counter,
  envelope bytes, size), `invite`, `joins`, `push`, `counters` (per-day ops,
  stored bytes), `tombstone`.
- `wire.ts`: the minimal layouts and verification described above, with
  base64url, strict Ed25519 (`zip215: false`).
- `limits.ts`: the named limits of spec section 4, one place.
- `errors.ts`: the error codes and bodies (`retry_after_ms`, `expected`,
  `server_time`, `min`, `max`).
- `push.ts`: a `PushSender` interface, an Expo implementation that is only ever
  tested against a mocked `fetch`, quiet-hour and budget logic, receipt
  handling (`DeviceNotRegistered` deletes the token).
- `clock.ts`: a single `now()` the tests can set. No other file reads the clock.

`wrangler.jsonc` gains the Durable Object bindings and a `new_sqlite_classes`
migration. No `account_id`, no routes, no secrets.

## Behavior decisions

- Every state change runs inside the couple's object, so `finalize`, `put`
  counter checks and quota updates are serialized without extra locking.
- `put`: parse header, signer registered, strict signature, `key_class` 0 and
  `epoch` 1 (else `bad_request`), `counter == last + 1` (else `counter_gap`
  with `expected`; an identical resend of an accepted counter returns `ack` with
  the original `seq`), size at most `ENV_MAX`, bucket, daily and space quota,
  then store and broadcast to every connected socket including the sender's.
- Hibernation rebuilds the object on almost every message, so nothing
  enforcement-relevant lives in memory. The token bucket sits in the socket
  attachment (it survives hibernation and costs no storage write); the hint
  interval, push budget, pending quiet-hours flag, daily op counter and stored
  bytes are SQLite rows. Last-activity is written at most once a day.
- A socket that has not completed `hello` is marked unauthenticated in its
  attachment. Broadcast and "to the inviter only" delivery skip it, and it is
  closed after a 30 s hello deadline (part of the single alarm).
- `join_request` and `join_confirm` are stored on the join row and re-sent to
  the inviter right after `ready`, so a reconnect during pairing loses nothing.
- A space with a tombstone answers authenticated calls and the WebSocket with
  `gone`; `not_found` means no space and no tombstone, which is the only answer
  phones count toward "ended" (spec 5.2).
- `POST /spaces` is idempotent: the same `couple_id`, `couple_nonce` and `DR`
  returns 201 again (a lost response is safe), anything else is `exists`.
- The per-IP limiter keys on the IPv4 address or the IPv6 /64.
- `GET /spaces/{c}/tombstone` and the join status are the only unauthenticated
  reads, as in the spec. An unknown `couple_id` returns `not_found` and stores
  nothing.
- `DELETE /spaces/{c}` verifies `leave_sig` (SIG_LEAVE), broadcasts
  `space_deleted`, closes sockets, deletes everything except the tombstone, and
  schedules the tombstone's removal at `TOMBSTONE_TTL`.
- Join flow: the relay checks `jt` against the stored VERIFIER, counts wrong
  tokens (5 burn the invite), accepts exactly one join per invite (a second
  valid-looking one is answered `used` and forwarded to the inviter as
  `join_extra`), stores the welcome only on the inviter's `decision`, registers
  the joiner only on `finalize`, and deletes pending joins and welcomes at
  `JOIN_TTL` or on `DELETE .../welcome`. The relay cannot check the join MAC;
  the phones do.
- One device per slot; a second device for an occupied slot is refused.
- `expires_at` in `ready` is last device activity plus `INACTIVITY_TTL`.

## Interfaces other work consumes

- Wire formats exactly as spec section 5, with the calls recorded in the
  envelope design: `env` is the base64url of the binary envelope, `origin` is
  the lowercase `Host` value, `SIG_HTTP` `path` has no query string, the
  Authorization `sig` is base64url (unpadded) like every other JSON byte
  string. `qr-pairing` and `app` read these from the spec and the tests.
- A local test client helper (`relay/test/client.ts`) that signs requests and
  speaks the WebSocket protocol, for `qr-pairing`'s two-phone simulation.

## Tests

- Vitest with the Workers pool: authentication success and every failure
  (`unauthenticated`, `clock_skew` with `server_time`, replay inside and outside
  300 s), creation with a wrong `couple_id` derivation, per-IP limit,
  `exists`, quotas (`UNPAIRED_QUOTA`, `SPACE_QUOTA`, `OPS_PER_DAY`), buckets,
  size limits, counter gap and idempotent resend, catch-up batches and
  `caught_up`, broadcast to the other device, hint rate and push budget with a
  fake `PushSender`, quiet hours, the whole pairing flow and each refusal in the
  endpoint table, leave and tombstone, alarms for each TTL (using the clock
  hook), unsupported version, unknown message types, and that a signed op from
  an unregistered or wrong-slot device is refused; a connected socket that has
  not said `hello` receives nothing; a new object instance between two hints
  keeps the budget and the pending flag; an inviter that reconnects between
  `POST joins` and `decision` still gets its `join_request`.
- A local `wrangler dev` smoke run, started only as one `env -i HOME=<scratch>`
  command with metrics off, and checked afterwards for files outside the
  scratch directory.
- `pnpm check` once, before the review gate.

## Join state table

A join row has status `pending` (join accepted), `approved` (welcome stored),
`final`, `aborted` or `expired`. The couple object serializes every transition.

| Call | Allowed from | Result |
| --- | --- | --- |
| `PUT invite` | no join, or a join that is `aborted` or `expired` | replaces the invite; refused with `used` while a join is `pending` or `approved` (spec 6.1), and `quota_full` once paired |
| `POST joins` | no join yet, valid `jt` | `pending`; any further valid-looking join is `used` and forwarded as `join_extra` |
| `decision` approve | `pending` | `approved`, stores the welcome once |
| `decision` deny | `pending` | `aborted` |
| `confirm` | `approved` | stores and forwards `join_confirm` |
| `finalize` | `approved` only | registers the joiner, `final`; from `aborted` it is `pair_aborted`, from `expired` it is `expired` |
| `abort` | `pending` or `approved` | `aborted`, welcome deleted |
| alarm at `JOIN_TTL` | `pending` or `approved` | `expired`, welcome deleted |

Each pair of calls is tested in both orders.

## Cost probe

Task 1 measures rows written and Durable Object requests for one `put`, one idle
ping and one hint, multiplies by the per-space and per-day limits, and compares
with the current Workers free plan limits (a volatile fact, rechecked from
Cloudflare's documentation that day and recorded in the task report). If the
worst case from a handful of attacker-owned spaces reaches a tenth of the free
allowance, the relay issue stops and escalates with a recommendation (for
example a Worker-level gate or a paid plan) instead of continuing.

## Tasks

0. Cost probe (above), before the log work.
1. Router, errors, limits, clock, wire verifier, schema, and `POST /spaces` with
   the IP limiter. A router-to-object test signs from fixed spec values with a
   `Host` header that has a port, through the real router forward.
2. WebSocket: challenge, hello, ready, ping/pong, hibernation.
3. Operation log: `put`, `ops`, `caught_up`, counters, rate and quota.
4. Pairing endpoints and join relay messages.
5. Push token, hint, budget, quiet hours, receipts.
6. Leave, tombstone, expiries and inactivity alarms.
7. Test client helper, `wrangler dev` smoke run, `AGENTS.md` and README notes.

Workers: fresh Sonnet 5.5 (medium) per task, an Opus 4.8 (high) review per task
(authentication, quotas and pairing are security-sensitive), re-review after
fixes, one final Opus 4.8 review of the whole diff.

## Risks and open items

- The relay is a second reading of the spec. Drift against `core` is caught by
  the shared vector test after both merge.
- A deleted-and-empty Durable Object costs nothing, but unauthenticated
  requests can still instantiate objects for random `couple_id` values. The
  per-IP limit covers creation only; wider hardening is the launch epic (W7).
- `INACTIVITY_TTL` and `TOMBSTONE_TTL` rely on alarms; tests cover them with the
  clock hook, not real waiting.
