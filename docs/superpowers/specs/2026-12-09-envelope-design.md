# Buridan: envelope implementation design (sync epic, issue `envelope`)

Date: 2026-12-09. Status: proposed, awaiting gate D. Implements the stage 1a
contract in [sync-protocol](2026-12-09-sync-protocol.md) sections 1 to 4, 6 and
8 as pure TypeScript in `core/`. The protocol spec is the contract; this file
only records how it is built and the calls the spec leaves open.

## Scope

In: every byte layout, KDF label and rule of 1a that a phone computes, as pure
functions with no I/O, clock or randomness of their own; the committed test
vectors of section 8; the X-Wing known-answer check (W9); a second
implementation that reproduces the vectors.

Out: the pairing state machine and its I/O (issue `qr-pairing`), the relay
(issue `relay`), local persistence and key storage (app), anything in 1b. The
1b formats are only reserved: the code rejects `key_class != 0` or `epoch != 1`
exactly as rule 5 says and does not implement `rec-*` labels or 1b layouts.

## Approaches

1. **Pure functions plus one reducer in `core/src/sync/` (recommended).** Each
   layout, derivation and check is a pure function. The receiver rules 1 to 9
   are one pure reducer `receiveOp(state, item, ctx) -> { state, outcome }`
   over in-memory state, so the phone persists the state however it likes.
   Randomness and time arrive as arguments (`core/src` bans the clock and
   `getRandomValues` by lint).
2. A stateful `Envelope` class owning keys and counters. Hides the persistence
   boundary the app epic needs and makes test vectors harder to fix. Rejected.
3. Wrap libsodium instead of the noble family. The spec pins noble, and
   libsodium has no X-Wing. Rejected.

## Modules (`core/src/sync/`)

- `bytes.ts`: u8/u16/u32/u64 (bigint) codecs, `LEN16`, `LEN32`, `Z(label)`,
  base64url, constant-time equality.
- `kdf.ts`: `KDF`, `deviceId`, `coupleId`, `FP`, `H_list`, label constants
  (1a labels only).
- `layouts.ts`: `DR`, `ROSTER` build and parse, the 1a welcome roster rule,
  `HDR`, `AAD_OP`, `SIG_OP`, `SIG_CREATE`, `SIG_HTTP`, `SIG_WS`, `VERIFIER`,
  `AAD_NAME`, `NAME_PT`, `pair_id`, `JOIN_MAC`, `SIG_JOIN`, `JOIN_HASH`,
  `WELCOME_PT`, `AAD_WELCOME`, `SIG_WELCOME`, `confirm_key`, `CONFIRM`,
  `SIG_LEAVE`.
- `seal.ts`: `sealOp` (pad, AEAD, sign) and `openOp` (AEAD-open and inner
  checks). Wire form: `HDR || nonce b24 || LEN32(ct) || sig b64`.
- `receive.ts`: the reducer for rules 1 to 9, the roster derived only from
  validly signed `device_add` ops (occupied slot invalid), outcomes as a closed
  union: `applied`, `duplicate`, `equivocation`, `gap`, `parked`,
  `dropped_bad_sig`, `consumed_bad_item`, `update_required`, `rejected`. The
  state is seeded from the welcome roster (`rosterFromWelcome`), so the
  creator's own entry needs no op. See "Outcome table" below.
- `hybrid.ts`: `hybridSeal` and `hybridOpen` over `ml_kem768_x25519`.
- `pairing.ts`: the pure pairing primitives (derivations, join MAC and
  signature, welcome seal and open with every check of 6.2 step 5, CONFIRM).
- `inviter.ts`: the smallest pure transition the section 8 vectors need:
  `inviterOnJoin(state, join) -> { state, outcome }` (first valid join locks;
  a second valid join raises the alarm and aborts; an invalid one is a notice
  and the pairing continues) and `inviterOnRestart(state)` (no persisted lock
  means abort, or discard if Allow was sent). States `idle`, `invite`,
  `locked`, `allowed`, `final`. Persistence, timers, decision, confirm and the
  yes/no tap stay in `qr-pairing`, which extends this file.
- `index.ts`: re-export. `core/src/index.ts` gains `export * from './sync'`.

Dependencies (all named by the spec, exact pins, no carets): `@noble/ciphers`
2.4.0, `@noble/curves` 2.4.0, `@noble/hashes` 2.4.0, `@noble/post-quantum`
0.7.1. Re-checked 2026-12-09 against the registry: the pins are 103 days old.
The newer releases (ciphers 2.5.0 on 12-08, curves 2.5.0 on 12-07, hashes
2.5.0 on 12-06, post-quantum 0.8.0 on 12-08) are under 14 days, so no pin
changes.

## Calls the spec leaves open (my calls, flagged for review)

- `env` on the wire (relay `put`, `ops`) is the base64url of the section 3.1
  binary layout. The relay parses `HDR` from it.
- The op `payload` for types 0x0100 to 0x7FFF is the UTF-8 bytes of the data
  model's JSON payload. core's op format is unchanged; the sync layer hands
  core `device`, `counter`, `hlc`, `type` and the decoded payload.
- `origin` is `LEN16` of the lowercase `Host` value including a non-default
  port. `SIG_HTTP` `path` excludes any query string.
- `ts` and `hlc` limits take `now` as an argument.
- The relay sees a ciphertext length of padded plaintext plus 16 (the tag).
- X-Wing vectors: the IETF draft's key, ciphertext and shared-secret answers are
  the independent check of the KEM.
- **Outcome table (a clarification of rules 6 to 8, flagged for ratification;
  the happy path is unchanged).** The spec lists AEAD-open (6) and the inner
  checks (7) before the counter rule (8), but 6 says to consume the counter. The
  reducer therefore classifies the position first, from the signed header
  counter, then opens only what it will apply:

  | Position of the counter | Bad signature | Open fails or inner/padding/`vv` check fails | Good |
  | --- | --- | --- | --- |
  | `<= applied` (duplicate) | dropped | not opened; compare ciphertext hash: same is ignored, different is `equivocation` | n/a |
  | `== applied + 1` | dropped, counter not advanced | counter consumed, nothing applied, local notice (`consumed_bad_item`) | applied |
  | `> applied + 1` (gap) | dropped | buffered unopened (at most `MAX_PENDING` 500), checked when it becomes next | buffered |

  A `vv` entry for ourselves above our highest sent counter counts as an inner
  failure (consumed, notice). Rule 5 (reserved `key_class` or `epoch`) applies
  to a validly signed op at the next position and stops that author's stream.
- **Unknown signer is parked, not lost.** A relay `finalize` registers the joiner
  before the inviter's `device_add` op exists, so a first op from the joiner can
  reach a phone whose roster does not list it yet. Rule 3 then yields `parked`:
  the raw bytes are kept (counted in `MAX_PENDING`) and retried after every
  roster change. Nothing is applied while parked. `qr-pairing` persists the
  `device_add` intent atomically with `finalize` so the window stays short.

## Tests and vectors

- **W9 first, before any other code uses X-Wing:** noble 0.7.1 must reproduce
  the draft's known answers (keygen from seed, decapsulation, and encapsulation
  with the injected 64-byte `msgRand`, which noble's API accepts). The task
  report names the draft revision and source URL and records the SHA-256 of the
  answer file, so the answers are fetched, not typed from memory. A mismatch
  blocks the issue and is escalated.
- Vector file `core/test/vectors/sync-1a.json`, produced by a vitest test run
  with `UPDATE_VECTORS=1` (no new tooling) and checked byte for byte in normal
  runs, using fixed test-only keys and nonces. It holds every positive vector
  of section 8 and every negative one the pure layer can decide: each header
  field flipped; wrong AAD or key; duplicate with identical and different
  content; a gap; swapped `device_id`; cross-couple; S >= L; non-canonical A
  and R; non-zero padding; inner mismatch; unknown `v`; unknown op type with and
  without CRITICAL; reserved `key_class` and `epoch`; `vv` ahead; welcome with
  any other roster; `device_add` into an occupied slot; wrong joiner
  fingerprint or JOIN_HASH; wrong `pair_id`; bad `sig_join`; wrong CONFIRM.
- "A second valid join after the lock (alarm, abort)" and "a restart without the
  persisted lock (abort)" are vectors on `inviter.ts`, so the whole section 8
  list is delivered here and none is deferred to `qr-pairing`.
- **Second implementation, written independently:** `core/vectors-check/verify.py`,
  Python 3 with the `cryptography` package, standard `hashlib`, `hmac` and a
  short hand-written HChaCha20 for XChaCha20-Poly1305. A separate worker writes
  it from the spec alone, before seeing any TypeScript vector, and first
  commits its expected values for the spec's length anchors (HDR 47, DR 1265,
  ROSTER entry 1275, welcome ROSTER 1278, WELCOME_PT 1352 plus name, QR 84) and
  for the byte-count notation (`b24`, `b32`, `b64` are raw bytes). Every
  mismatch with the TypeScript output is adjudicated against the spec text, not
  waved through. It reproduces every vector except the KEM, which the IETF
  draft answers cover. Ed25519 canonicality negatives (S >= L, non-canonical A
  and R, small-order identity) are hand-built encodings checked by a small
  strict RFC 8032 verifier in the script, because OpenSSL accepts some of them
  that noble `zip215: false` rejects; the script records where they differ.
  Owner decision 2026-12-09: it runs in CI on every pull request (a separate
  workflow, not part of `pnpm check`): pinned Python, `cryptography` at an exact
  version installed with `pip install --require-hashes -r`, third-party actions
  pinned to full commit SHAs. Development-only, not shipped.
- Property tests with `fast-check`: seal then open round trip; any single bit
  flip of a sealed op is rejected; reducer is idempotent under duplicate
  delivery and order of two authors; a reducer test delivers the joiner's
  counter 1 op before the `device_add` op and expects it applied after the
  roster change.
- `pnpm check` once, before the review gate.

## Tasks (independently testable)

1. Dependencies and the X-Wing known-answer test (W9). Gate for the rest.
2. `bytes`, `kdf`, ids and labels.
3. Layouts and roster rules.
4. `sealOp` and `openOp`, padding, strict signature.
5. Receiver reducer and roster derivation.
6. `hybridSeal` and `hybridOpen`.
7. Pairing primitives.
8. Vector generator, committed vectors, Python check, `AGENTS.md` and README note.

Workers: fresh Sonnet 5.5 (medium) per task, an Opus 4.8 (high) review per task
(this is security-critical), re-review after fixes, one final Opus 4.8 review
of the whole diff.

## Risks

- Noble 0.7.1 is only size-checked today (W9). Mitigation: task 1.
- Signature canonicality (`zip215: false`) is a library behavior. Mitigation:
  negative vectors for S >= L and non-canonical A and R, checked by the Python
  implementation as well.
- Drift between this layer and the relay's own verifier. Mitigation: the relay
  issue checks the same vector file once both have merged.
