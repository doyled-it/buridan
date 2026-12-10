# QR pairing client (stage 1a): design

Issue `qr-pairing` of the sync epic. Contract: `2026-12-09-sync-protocol.md`
section 6 (the owner approved it, including the ratified clarifications of
2026-12-09), the pairing messages of section 5, and the primitives that
`core/src/sync/` already ships (`derivePairing`, `verifyJoin`, `sealWelcome`,
`openWelcome`, `confirmMac`, `encodeQr`, `inviterOnJoin`, `inviterOnRestart`).

## Intent

Today the repository can seal, sign, open and verify every pairing message, and
the relay can carry them, but nothing runs the two sides of section 6 in order.
This issue builds that: one scan and one yes/no tap turn two phones into a
couple that holds the same key, with the failure paths the spec lists (a second
joiner, a restart mid-pairing, an expired QR, a withheld welcome, a photographed
QR). Success means a two-phone simulation, running the real code on both sides
against the real relay Durable Object, pairs and then exchanges a sealed op, and
every failure path in 6.2 to 6.4 ends the way the spec says.

## Goals, non-goals, anti-goals

Goals:

- The inviter and joiner flows of 6.2 as pure state machines in
  `core/src/sync/`, plus a small driver that runs them over injected ports.
- The couple key hand-over: B ends with `CK_1`, `couple_nonce` and the roster
  from the welcome, A with the finalized space, and a test that a data op sealed
  by one phone opens on the other.
- The two-phone simulation against a local relay (design 8.11), covering the
  pairing rows of that list.
- The small helpers the envelope review asked for that pairing needs.

Non-goals (named so that they are decided, not forgotten):

- Screens: the in-app QR scanner, the QR image, the Allow and yes/no prompts and
  the wording of notices. They need new dependencies and the owner's phone
  checks (see the decision below).
- The long-lived sync client: WebSocket connect and catch-up, the outbox,
  persisting `ReceiverState`, supplying `knownOpTypes`, uploading A's
  pre-pairing ops. This issue defines the port where that code plugs in.
- Anything in 1b (key change, removal, recovery, link pairing, QR mode 2).

Anti-goals: a driver that only works against a mocked relay, a state machine
that decides something the spec leaves to the human, and any secret (`s`, `sk`,
`mk`, `CK`, a KEM secret key) leaving the `Store` (the app's secure storage) or
being logged. Secrets live in the `Store` only while a pairing is live and are
wiped with it.

## Approaches

1. **Pure session machines plus a thin driver with injected ports, in
   `core/src/sync/`; simulation in `relay/test/` (chosen).** The app and the
   test run the same code. Cost: the driver is async code in `core`, which stays
   legal because it takes the clock, randomness and I/O as arguments.
2. **Driver written in the app, tested with React Native mocks.** Simple to
   start, but the crypto flow would be tested against mocks and never against
   the real relay object, and the second consumer (tests) would reimplement it.
3. **Machines only, with the simulation hand-wiring the HTTP calls.** Smallest
   core, but the app would re-implement the call order and drift from the tests.

## Design

**Sessions (pure).** `InviterSession` and `JoinerSession` are reducers:
`step(state, event, now) -> { state, effects }`. `now` and every random value
arrive as arguments. Events are things that happened (QR requested, join
received, human tapped Allow, status polled, timer fired, process restarted).
Effects are things to do (persist state, call the relay, show the QR, ask the
human, raise a notice, wipe secrets). The inviter wraps the existing
`inviterOnJoin` and `inviterOnRestart`; it does not duplicate them. The state
persisted at each step is the 6.2 step 1 set (`idle`, `invite`, `locked`,
`allowed`, `final`) plus what a restart needs.

**Restart rule (a stress-test finding, settled here).** Spec 6.2 step 3 aborts
only a restart *without* the persisted lock. With the lock present A resumes: the
`Store` holds `s`, the locked join's fields, B's name, and the deadlines, the
driver reloads them, and the session re-emits the Allow prompt (state `locked`)
or keeps waiting for CONFIRM inside the remaining `YESNO_TTL` (state `allowed`).
The relay re-sends the stored `join_request` after a reconnect; the identical
redelivery is ignored by `inviterOnJoin`, so resume never depends on it. Without
the lock: `locked` aborts, `allowed` discards the space. Those are the existing
`inviterOnRestart` outcomes and stay unchanged.

**Ordering the spec cares about, enforced by effect order and tested:** the
lock is persisted before the Allow prompt is emitted; nothing is sealed or
uploaded under `CK_1` before Yes; the QR regenerates only in `invite`; an
invalid CONFIRM is ignored in `allowed`; a different valid second join raises
the alarm and aborts, and an identical redelivery is ignored.

**Driver and ports.** `runInviter` and `runJoiner` execute the effects and feed
events back. Ports: `Transport` (the 5.2 HTTP calls and the inviter's message
stream, signing SIG_CREATE and SIG_HTTP through `Keys`), `Keys` (generate the
Ed25519 and X-Wing keys from seeds the `Random` port supplies, sign, decapsulate),
`Clock`, `Timer` (set and cancel a deadline; the simulation advances it together
with the relay's test clock), `Random`, `Store` (persist inviter state and the lock
atomically, awaited before the next effect runs; the joiner persists `CK_1`,
`couple_nonce` and the roster through it, while its `Keys` durably holds the device keys) and `Outbox` (the hook the future sync
client implements: seal and queue A's pre-pairing ops and the `device_add` for
B after Yes; the ordinary outbox uploads them, see the sync-client addendum). Secrets are plain `Uint8Array` that the driver zero-fills on the
`wipe` effect (expiry, finalize, abort); a test asserts the buffers are zero
afterwards. `core` cannot zero memory itself, so this is the driver's job. The app picks the `Transport` from the QR's relay id; the driver does not check it. A `Store` copies buffers in and out, because the drivers zero-fill the secrets they hold.

**Joiner hand-off.** B holds `CK_1` in memory until status `final` (spec 6.2 step
5), then persists `CK_1`, `couple_nonce` and the roster through `Store` (its `Keys`
already holds the device keys durably since it generated them);
the driver reports success only after that write completes. Known limit,
recorded rather than closed: if B dies after A's `finalize` registers it and
before the write, B is a registered device without `CK_1`. The spec's
memory-only rule makes this unavoidable without a spec change, and D11 (no
rejoin in 1a) makes "leave and start over" the recovery. A scenario proves that
recovery works.

**Constants.** `QR_TTL`, `YESNO_TTL`, `WELCOME_WAIT` and `JOIN_TTL` move into
`core/src/sync/limits.ts`. The relay keeps its own copy of the two it uses
(`JOIN_TTL`, `INVITE_MAX_TTL`; it must stay independent of `core`).
`relay/test/vectors.test.ts` asserts `JOIN_TTL` equal and the inequalities that
tie the rest together: `QR_TTL <= INVITE_MAX_TTL`, and A's and B's total waits
(`QR_TTL`, `YESNO_TTL`, `WELCOME_WAIT`) fit inside `JOIN_TTL`. A late Allow or a
late Yes after the relay's join expiry makes `finalize` answer `expired`; the
driver then runs the same path as No (abort, delete the space, start over, tell
the human "Pairing did not finish").

**Small helpers.** `makeDeviceRecord(slot, signPk, kemPk)` builds and checks a
`DeviceRecord` (derives `device_id` so a caller cannot get it wrong), and an
`xwingKeypair(seed)` wrapper so tests and the app do not import
`@noble/post-quantum` directly. Not added here, deliberately: strict-verify
wrappers for SIG_WS, SIG_HTTP, SIG_CREATE and SIG_LEAVE (only the relay verifies
them), and a `ReceiverState` serializer (belongs with the sync client).

**Simulation (`relay/test/pairing-sim.test.ts`).** Two phones are two driver
instances. Their `Transport` calls the relay through the Workers test pool's
`SELF.fetch` and a WebSocket adapter; the relay test client already signs
SIG_HTTP and SIG_WS and is the base. `relay` gets `@buridan/core` as a
`workspace:*` dev dependency (internal, no new third-party package); a spike
confirmed core loads in the Workers pool. An ESLint rule keeps `relay/src` from
importing `@buridan/core`, so the relay stays an independent reading of the spec.
Scenarios:

- Happy path, then A and B each seal a data op and the other opens it (with
  `knownOpTypes` supplied, and a test that it is silently skipped without it).
- No tap, and YESNO_TTL expiry: A aborts, deletes the space, restarts with a new
  `couple_nonce`; B shows "start over".
- QR expiry by the inviter's clock; regeneration only in `invite`.
- Second valid joiner: alarm and abort. Identical redelivery: ignored. Garbage
  join and garbage CONFIRM: ignored, pairing continues.
- A restarts in `locked` (abort) and in `allowed` (space discarded).
- Welcome withheld (WELCOME_WAIT), welcome swapped for another joiner's, wrong
  `inviter_id`, welcome whose DR does not hash to `inviter_fp`: B starts over.
- Photographed-QR attacker: joins with its own keys while B is dropped, A taps No.
- Relay replays and reorders pairing messages: no state change beyond the table.
- A's socket drops in `locked` and in `allowed`: on reconnect the relay re-sends
  the pending frames in its fixed order and the session ends in the same state.
  A restarts with the lock present (resume, per the restart rule) and without it.
- Yes after the relay's join expiry; B killed between `finalize` and its write
  (then leave and start over works).
- A is the only party that talks to the relay with a signed socket; the joiner
  polls the status route on a `Timer`, so no scenario depends on real time.

Every scenario also asserts the relay's side (`pair_aborted`, `gone`, status) so
a bug that both phones share cannot hide behind symmetry. The attacker and
forged-welcome cases are built from `relay/test/fixtures.ts` and the vector file,
not from the driver, so a binding bug present on both phones still fails. The
data-op check uses a real `device_add` through `seal.ts` and `receive.ts` and
asserts B's roster ends with both devices.

## Known limits

Recorded as passing tests in `relay/test/pairing-sim-failures.test.ts`, each named "(known
limit)".

- A garbage CONFIRM sent first makes the genuine one refused. The relay keeps the first CONFIRM
  and answers a different one with `used` (the specified behavior). Only someone who knows the
  join id (B, the relay, A) can post a CONFIRM, and it costs one start over.
- A garbage join from someone holding the photographed QR takes the relay's single join slot for
  the QR window, so the genuine joiner starts over. A ignores the forwarded `join_extra` while in
  `invite`, so it never asks the human to Allow a join the relay refused. Hardening (A aborting an
  invalid join so the slot frees) is deferred to relay hardening.
- The Allow prompt has no timeout in this issue. B gives up at `JOIN_WAIT` while A's prompt stays
  until the human acts; a later Allow gets `relay_refused` and the pairing ends within
  `YESNO_TTL`. The pairing-screens issue should dismiss a stale prompt.

- A joining phone that restarts while its record is still `joining` discards its device key and
  starts over. If the inviter had already finalized, the joiner's slot stays registered with no key
  on any phone, and that phone cannot sign a leave until the inviter leaves. Leaving before the
  restart works. The recovery is for the inviter to leave and for both phones to pair again in a
  new space (D11). The sync-client or pairing-screens issue may add a better path.

## What is left to the builder

File layout inside `core/src/sync/`, exact event and effect names, the polling
interval for the joiner's status check (a constant in `limits.ts`), and the
shape of the WebSocket adapter in the test.

## Decision for the owner

The roadmap has no issue for the long-lived sync client (connect, catch up,
outbox, apply to the data model, `knownOpTypes`, persist `ReceiverState`) or for
the pairing screens. `decide-screens` depends on `qr-pairing`, so both would
land inside or before it. Recommendation: keep `qr-pairing` to the pairing logic
and its simulation, and add two issues: `sync-client` (sync epic; depends on
`qr-pairing` and `data-model`; before `decide-screens`) and `pairing-screens`
(app epic; depends on `qr-pairing`, `smoke-build`, `visual-design`; needs an
in-app camera scanner and a QR renderer, which are new dependencies for the
owner to approve, plus phone checks). Folding either into `qr-pairing` makes it
three issues in one and mixes logic review with look-and-feel approval.
