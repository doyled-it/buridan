# Buridan: sync and key protocol, stage 1a (v1)

Date: 2026-12-09. Status: stage 1a contract, revised after independent
security reviews; approved by the owner on 2026-12-09. Implements design sections 7.8, 7.9, 8.3
to 8.6, 8.11 and 10 for **stage 1a only**. Rotation, device removal, snapshots,
personal lists and the recovery key are in
[sync-protocol-1b](2026-12-09-sync-protocol-1b.md), a draft that is **not yet
cleared for implementation**. Everything 1b needs is already reserved here
(envelope fields, op type registry, relay message names, error codes), so 1b
adds without any format break. Where this spec and the
[design](2026-12-09-buridan-design.md) disagree, the design wins, except for the
changes in the decisions table (D20 changes the design's pairing text).

## For the owner: what this protects, what the relay sees, what you decide

- Your ideas, reactions, decisions and history are sealed on each phone with a
  key only the two phones hold. The relay stores sealed blobs it cannot open.
- The relay cannot change who wrote something, replay an old change, or slip a
  third device in. It can delay, withhold or delete things (a stalled relay
  looks like an outage), and the app shows a warning after a day of silence.
- The relay sees that a space exists with two phones, when phones connect, how
  big and how frequent changes are (sizes rounded up to 256 bytes), push tokens,
  IP addresses, each phone's quiet-hours range, and a plain "your move" hint.
- Pairing is one scan, then one yes/no tap on the inviting phone: one phone
  shows a QR code that expires in 2 minutes, the other scans it, and the
  inviting phone asks "Does <partner>'s phone show 'Paired with <you>'?" (D20).
  Residual risk: Someone who photographed the QR (with or without the relay) can only get in if the inviter taps Yes while the partner's phone does not show 'Paired with <you>'; otherwise pairing fails visibly and they get nothing sealed under a real key.
- In 1a there is **no key change**. A reinstalled or lost phone, or a phone you
  want to lock out, means "leave and start a new space": both of you keep a
  read-only copy and can copy ideas into the new space (design 7.9). Removing a
  phone and changing keys is in 1b (D11, default: not in 1a).
- Private lists, snapshots and the recovery key are 1b. Nothing in 1a stores a
  secret you could lose that is not on your phone.
- Reactions are hidden by the screens only; each phone holds both partners'
  reactions. A modified future app could read keys; releases come from the
  public repository.
- Awaiting you: D20 (the yes/no tap). Approved on 2026-12-09: D1, D6 (as a
  relay abuse ceiling), D7, D8, D9, D11, D15, D16. D2 to D5, D10 and D13 to D19
  stay pending until 1b.

## Decisions for the owner (D-numbers are stable across both files)

| # | Applies | Status | Decision and options | Plain consequence |
| --- | --- | --- | --- | --- |
| D1 | 1a | approved by the owner 2026-12-09 | Wrap the QR welcome in a hybrid KEM too: yes | A leaked photo of an old QR plus recorded relay traffic cannot open the welcome. |
| D2 | 1b | pending | Recovery key shown once, never stored | Losing the paper means making a new key. |
| D3 | 1b | pending | Restore alone after 72 h when the partner's phone is inactive 14 days | A thief with the key and a dead partner phone could also get in, with notices. |
| D4 | 1b | pending | Any active phone may remove the other's | A hostile partner can lock the other out first. |
| D5 | 1b | pending | Private-list key never rotates | A copied phone or stolen recovery key can read private-list ciphertext if the relay leaks. |
| D6 | 1a | approved by the owner 2026-12-09, as the relay's **abuse ceiling only** | The relay allows at most 30 pushes a day per couple, one generic text, quiet hours as a UTC range | A hard ceiling against abuse, not a target. The app's own sending rules (which events notify, batching, quiet hours) are separate, are not fixed by this protocol and stay easy to change; the owner will revisit the cadence after two weeks of real use. The relay learns each phone's quiet range. |
| D7 | 1a | approved by the owner 2026-12-09 | Pad operations to 256 B | Hides exact idea length; about 128 bytes extra per op. |
| D8 | 1a | approved by the owner 2026-12-09 | Keys stay on one device, no OS backup | A phone restored from backup cannot use the old keys: it must leave and re-pair. |
| D9 | 1a | approved by the owner 2026-12-09 | "Partner has not received your changes" warning after 24 h | Reveals a stalled relay or a dead phone; may nag on holiday. |
| D10 | 1b | pending | After a denied restore: rotate, drop that key, ask the owner for a new one | The private-list key stays exposed. |
| D11 | 1a | approved by the owner 2026-12-09 | **1a has no rejoin.** A reinstalled, replaced or lost phone means a new space with ideas copied across; past decisions and reactions stay in the read-only copy. Key rotation and device removal stay in 1b | If both phones are lost at once they cannot be restored until recovery lands in 1b: the owner accepted this deferral of design 8.5. |
| D12 | 1a | superseded by D20 | (second QR scan) | Replaced; see D20. |
| D13 | 1b | pending | Private-list ops never compacted | They use reserved space for ever (small). |
| D14 | 1b | pending | Phones keep the recovery KEM seed to self-test | A broken recovery backup is noticed early. |
| D15 | 1a | approved by the owner 2026-12-09 | Leave tombstone kept 90 days | A partner offline up to three months still learns the space ended; about 150 bytes kept. |
| D16 | 1a | approved by the owner 2026-12-09 | QR opens only in the in-app scanner | The system camera will not open Buridan, but no other app can intercept the secret. |
| D17 | 1b | pending | Freeze a phone before removing it (10 min, 5 a day) | A removed phone cannot write for up to 10 minutes; open item R4 may replace it. |
| D18 | 1b | pending | Private list capped at 2 MiB per partner | "Private list is full" appears alone, never starving the shared list. |
| D19 | 1b | pending | 2 key rotations a day | Caps how fast a hostile partner can churn devices; open item R5. |
| D20 | 1a | approved by the owner 2026-12-09 (one scan plus the yes/no tap, with post-quantum) | **Design change:** in-person pairing is one scan plus one yes/no tap on the inviting phone ("Does <partner>'s phone show 'Paired with <you>'?"), replacing the design's "needs no comparison step". Options: no tap (design text), the tap (recommended), a second scan (rejected by the owner) | A few seconds more than a bare scan, no second camera step. Until Yes nothing is sealed or uploaded and a No or timeout means start over with a new space. Residual risk: Someone who photographed the QR (with or without the relay) can only get in if the inviter taps Yes while the partner's phone does not show 'Paired with <you>'; otherwise pairing fails visibly and they get nothing sealed under a real key. |

## 1. Summary, notation and primitives

Each phone keeps all data locally and writes every change as an **operation**,
sealed (XChaCha20-Poly1305) under the **couple key**, carrying its author and a
per-author counter inside the seal, and signed (Ed25519) by the author's
**device key** over the ciphertext. The **relay** (a Cloudflare Durable Object
per couple) sees only an outer header, the ciphertext and the signature,
checks that the signer is registered, stores the op under a relay sequence
number and forwards it. Phones verify signature, author, counter chain and
epoch themselves and trust only their own **roster**, which only signed
operations change. Pairing is one QR scan plus one yes/no tap on the inviting phone.

Notation: `||` concatenation; `b(n)` n raw bytes; integers unsigned big-endian;
`LEN16(x)`/`LEN32(x)` a u16/u32 length then x; `ts` a u64 of Unix ms.
**`Z("x")` is the ASCII `buridan/v1/x` plus one 0x00 byte; every domain string is
a `Z(...)`.** `origin` = `LEN16(relay host bytes)`. JSON: bytes are unpadded
base64url, every u64 is a decimal string.

| Use | Choice | Library (chosen 2026-12-09, each released at least 14 days ago) |
| --- | --- | --- |
| AEAD | XChaCha20-Poly1305: key 32, nonce 24 random, tag 16 | `@noble/ciphers` 2.4.0 |
| Signatures | Ed25519, verify with `zip215: false` (both modes reject S >= L; false also rejects non-canonical A and R; checked by script) | `@noble/curves` 2.4.0 |
| Hybrid KEM | X-Wing (`ml_kem768_x25519`): public key 1216, ciphertext 1120, secret 32, seed 32 | `@noble/post-quantum` 0.7.1 |
| KDF, hash, MAC | `KDF(ikm, salt, label, ctx, n) = HKDF-SHA-256(ikm, salt, Z(label) \|\| ctx, n)`; SHA-256; HMAC-SHA-256 | `@noble/hashes` 2.4.0 |

Releases from 2026-12-06 to 12-08 are too new to pin; re-check when the
envelope issue starts. X-Wing must pass the draft's known answers before use
(W9); 0.7.1 was only size-checked.

**Randomness:** platform CSPRNG only; if unavailable the app refuses to seal.
**Nonces:** random 192-bit nonces collide with probability about n^2 / 2^193
(2^-145 at 2^24 messages). A device never seals more than `2^24` under one key
(far above the quota-bound 2^17), repeated (device, counter) is ignored, and
nonces are never derived from counters or time.
**HybridSeal(kem_pk, extra, aad, pt):** `(kct, ss) = XWing.encaps(pk)`;
`key = KDF(ss || extra, "", "hseal", SHA-256(aad), 32)`; random 24-byte nonce;
output `kct(1120) || nonce(24) || AEAD(key, nonce, aad, pt)`.
**Encoding:** everything signed, MACed or AAD is a fixed binary layout from 2.2
(listed order, big-endian, no optional fields: absent things use a flag byte and
zero fields). One byte string per message avoids canonicalisation bugs. JSON is
only transport; signed bytes are rebuilt from decoded fields. Lists in signed
layouts are hashed `H_list(items) = SHA-256(u16 count || LEN32(item) ...)`.

## 2. Identifiers, keys and layouts

### 2.1 Identifiers and keys

| Name | Size, how made | Lives | Sent to relay? |
| --- | --- | --- | --- |
| `couple_nonce` | b(32) random by the creating phone; both phones keep it (in the welcome) | Keychain/Keystore | At each `create` only |
| `couple_id` | `SHA-256(Z("couple-id") \|\| couple_nonce)[0..16]` | local DB | Yes |
| Device signing key / KEM key | Ed25519 / X-Wing pair, made on first launch, device-only, never exported | Keychain/Keystore | Public keys only |
| `device_id` | `SHA-256(Z("device-id") \|\| sign_pk)[0..16]`, always re-derived and checked | derived | Yes |
| Couple key `CK_1` | b(32) random, by the creator; epoch 1 only in 1a | Keychain/Keystore | Never |
| Pairing secret `s` | b(32) random per invite | QR on the inviter's screen; zeroed at expiry, finalize or abort | Never; derived verifier only |

Keys are stored "this device only, no backup" (iOS
`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, Android Keystore not backed up) so a restored
backup has no keys and cannot reuse counters (D8). Slot 0 = creator, slot 1 =
joiner; one device per slot. `couple_id` is derived so that someone who only saw
a QR (which holds `couple_id`, not `couple_nonce`) cannot re-claim an id after
deletion. KDF labels in 1a: `hseal`, `pair-join`, `pair-seal`, `pair-name`,
`pair-mac`, `pair-id`, `pair-confirm`. Reserved for 1b: `rec-*`.

### 2.2 Layouts (what is signed, MACed or AAD, exactly)

`DR` (1265 bytes) = `slot u8 || device_id b16 || sign_pk b32 || kem_pk b1216`;
`FP(DR) = SHA-256(Z("dr-fp") || DR)`.
`ROSTER` = `count u16 || count x (DR || status u8 (0 active, 1 revoked) ||
final_counter u64 || authority u8) || reg_count u8 || reg_count x (slot u8 ||
rid b16 || rsig_pk b32 || rkem_pk b1216 || pop b64)` (1275 bytes per entry). `authority`: 0 creator, 1 added by an
active device of the other slot (3 is reserved for 1b). **In 1a a joiner accepts
only a welcome ROSTER that is exactly the inviter's entry**: `count = 0x0001`,
the inviter's DR, `status = 0`, `final_counter = 0`, `authority = 0`,
`reg_count = 0` (1278 bytes in total), and rejects anything else.

| Name | Bytes | Used by |
| --- | --- | --- |
| `HDR` (47) | `v u8=1 \|\| kind u8 \|\| couple_id b16 \|\| key_class u8 \|\| epoch u32 \|\| device_id b16 \|\| counter u64` | op (kind 0x01); kind 0x02 reserved |
| AAD_OP | `Z("op-aad") \|\| HDR` | op AEAD |
| SIG_OP | `Z("sig/op") \|\| HDR \|\| nonce b24 \|\| LEN32(ct)` | op |
| SIG_CREATE | `Z("sig/create") \|\| couple_id \|\| couple_nonce \|\| DR \|\| ts \|\| origin` | `POST /spaces` |
| SIG_HTTP | `Z("sig/http") \|\| origin \|\| LEN16(method) \|\| LEN16(path) \|\| ts \|\| SHA-256(body)` | authenticated HTTP |
| SIG_WS | `Z("sig/ws") \|\| couple_id \|\| origin \|\| nonce b32 \|\| device_id \|\| proto u8 \|\| epoch u32 \|\| since u64` | WS hello |
| VERIFIER | `SHA-256(Z("pair-verifier") \|\| jt)` | invite |
| AAD_NAME | `Z("join-name-aad") \|\| couple_id \|\| device_id` | joiner name (key `kn`, nonce b24) |
| NAME_PT | `LEN16(display name, at most 64 UTF-8 bytes) \|\| LEN16(device model, at most 64 bytes)` | joiner name (AEAD key `kn`, nonce `name_nonce` b24, AAD_NAME) |
| `pair_id` | `KDF(s, "", "pair-id", couple_id, 16)` | binds join, welcome, confirmation |
| JOIN_MAC | `HMAC-SHA-256(mk, Z("join-mac") \|\| couple_id \|\| pair_id \|\| DR_joiner \|\| name_nonce \|\| LEN32(name_ct))` | join request |
| SIG_JOIN (joiner's device key) | `Z("sig/join") \|\| couple_id \|\| pair_id \|\| DR_joiner \|\| name_nonce \|\| LEN32(name_ct)` | join request |
| JOIN_HASH | `SHA-256(Z("join-hash") \|\| couple_id \|\| pair_id \|\| DR_joiner \|\| name_nonce \|\| LEN32(name_ct) \|\| mac b32 \|\| sig_join b64)` | welcome, confirmation |
| WELCOME_PT | `epoch u32 \|\| CK b32 \|\| couple_nonce b32 \|\| LEN16(inviter display name, at most 64 bytes) \|\| LEN32(ROSTER)` (1352 bytes plus the name) | welcome |
| AAD_WELCOME | `Z("welcome-aad") \|\| couple_id \|\| pair_id \|\| inviter_id \|\| joiner_id \|\| FP(DR_joiner)` | welcome seal |
| SIG_WELCOME (inviter) | `Z("sig/welcome") \|\| couple_id \|\| pair_id \|\| FP(inviter DR) \|\| FP(DR_joiner) \|\| JOIN_HASH \|\| SHA-256(welcome blob)` | decision |
| `confirm_key` | `KDF(CK_1, "", "pair-confirm", couple_id, 32)` | key confirmation |
| CONFIRM | `HMAC-SHA-256(confirm_key, Z("pair-confirm-mac") \|\| couple_id \|\| pair_id \|\| JOIN_HASH \|\| SHA-256(welcome blob))` | joiner to inviter |
| SIG_LEAVE | `Z("sig/leave") \|\| couple_id \|\| deleted_at u64` | delete, tombstone |

Reserved for 1b (layouts in sync-protocol-1b): AAD_SNAP, SIG_SNAP, GRANT_PT,
AAD_GRANT, AAD_RGRANT, AAD_BUNDLE, SIG_ROTATE, SIG_SNAPCONF, SIG_RFETCH,
SIG_RESTORE, SIG_RPOP, SIG_RADD, SIG_RCOMPLETE, SIG_REGPOP, SIG_FREEZE.

## 3. The envelope

**3.1 Wire layout (kind 0x01 operation).** `HDR || nonce b24 || LEN32(ct) ||
sig b64`; `ct = AEAD(key, nonce, AAD_OP, inner || zero padding)`; `sig` over
SIG_OP. `key_class` 0 = couple key (1 = personal key, reserved for 1b); in 1a
`epoch` is always 1. The relay sees version, kind, couple, key class, epoch,
author, counter, ciphertext length (padded to `PAD_BLOCK` 256 B) and timing; it
never sees the op type, payload, HLC or version vector.

**3.2 Sealed inner plaintext.**
```
inner_v u8 = 1 | couple_id b16 | device_id b16 | counter u64 | epoch u32   (each equals HDR)
hlc u64 = (unix ms << 16) | logical      (author-chosen)
op_type u16 | flags u8 (bit0 CRITICAL, others 0)
vv_count u8 (0 to 2) ; vv: vv_count x ( device_id b16 || counter u64 )   author's applied counters per active device
payload_len u32 | payload                (opaque; the data-model issue defines it)
zero padding to a multiple of PAD_BLOCK (non-zero padding is rejected)
```
AAD stops header tampering; the inner copy and the signature over the
ciphertext stop a member re-signing another device's ciphertext.

**3.3 Receiver rules** (in order; failure rejects the item):
1. `v` and `kind` known, else section 7 (unknown versions).
2. `couple_id` equals ours.
3. `device_id` is in our roster and equals the derivation from its `sign_pk`.
4. Verify `sig` strictly. Bad signature: drop it (relay junk), do not advance
   that device's counter.
5. Reserved-for-1b guard: if `key_class != 0` or `epoch != 1` (a validly signed
   op from a roster device), keep the raw bytes, stop applying that author's
   stream at that op and show "update Buridan" (no data is lost; it is replayed
   after the update).
6. AEAD-open with AAD_OP. Failure with a valid signature: consume the counter,
   apply nothing, raise a local notice.
7. Inner fields equal the header; padding zero; `hlc` at most `HLC_MAX_FUTURE`
   24 h ahead of local time (else flag it, and do not let it move the phone's
   own hybrid clock). The limit applies only to that clock; the `hlc` kept with
   the op and used for merging is always the author's value, so both phones
   order every op the same way.
8. Counter. `applied[d]` = highest counter applied or consumed for `d`.
   `<= applied[d]`: duplicate; identical ciphertext hash is ignored, different
   content is an **equivocation alarm** (stop that device, show a notice).
   `== applied[d]+1`: apply. `> applied[d]+1`: **gap**: buffer (at most
   `MAX_PENDING` 500), re-request from the last contiguous relay seq, apply
   nothing from that device past the gap, and after `GAP_TIMEOUT` 60 s connected
   show "sync problem". Our own `vv` entry must be `<=` our highest sent counter.
9. Type known? Else section 7. Otherwise apply, idempotent by (device, counter).

**Outcome table for rules 6 to 8 (clarified 2026-12-09, ratified by the owner;
the rules above and the happy path are unchanged).** Rule 6 says to consume the
counter, yet the list opens the item (6) and checks its inner fields (7) before
the counter rule (8). A receiver therefore classifies the item by the signed
header counter first, then opens only what it will apply:

| Position of the counter | Bad signature | Open fails or inner, padding, `vv` or flag check fails | Good |
| --- | --- | --- | --- |
| `<= applied[d]` (duplicate) | dropped | not opened; compare ciphertext hash: identical is ignored, different is an equivocation alarm | n/a |
| `== applied[d]+1` | dropped, counter not advanced | counter consumed, nothing applied, local notice | applied |
| `> applied[d]+1` (gap) | dropped | buffered unopened (at most `MAX_PENDING` 500), checked when it becomes next | buffered |

- Open only the next-in-line item. A duplicate is never opened, and a gap item
  is not opened until it becomes next.
- A bad signature is dropped and never advances a counter, in every row.
- A signer not yet in the roster (rule 3) is parked: the raw bytes are kept,
  counted in `MAX_PENDING`, and retried after each roster change, while a roster
  slot is free. Nothing is applied while parked.
- "Opened but invalid at the next position" covers an open failure, an inner
  field that differs from the header, bad padding, a `vv` entry for ourselves
  ahead of our highest sent counter, a `device_add` that is invalid (so that
  author's later items are not stuck behind it; ratified by the owner
  2026-12-09), and (from the implementation) reserved flag bits set. All of them
  consume the counter, apply nothing and raise a local notice.
- Rule 5 still applies to a validly signed item at the next position and stops
  that author's stream.

**3.4 Counters, replay, withholding.**
- One counter per (device, `couple_id`); a new space starts at 1. An **outbox item** is an op sealed and persisted but
  not yet acked; the phone writes it, with its counter, before sending. On
  connect it catches up to the relay head before sending and sets
  `next = max(local, highest own counter seen verified in the log) + 1`; a
  higher `your_last_counter` from the relay is ignored unless those ops verify
  under our own key. `counter_gap` with `expected > counter` means "already
  accepted" and is treated as an ack.
- Replay: rule 8. Cross-couple substitution: `couple_id` is in AAD and
  signature. Reattribution or swapped device id: AAD and signature bind the
  author. Drop then reorder: per-author counters; across authors the order is
  the data model's HLC rule, never relay order.
- Withheld ops: a hole is a gap. A withheld suffix shows only through the
  partner's later `vv`: if their newest op has `vv[me] < c` for an op of mine
  sent `ACK_STALL` 24 h ago, show "your partner has not received your latest
  changes" (D9). A relay cutting both directions looks like an outage (W1).
- `seq` (u64 per couple, assigned on accept) proves only relay arrival order and
  is the catch-up cursor; phones never merge by it. If `head_seq < cursor` the
  relay was rolled back: re-upload any local op the relay lacks (idempotent) and
  reset the cursor. A joiner starts with `since = 0` so it reads the creator's
  pre-pairing ops.

## 4. The operation log

| Type (u16) | Meaning and payload | Stage |
| --- | --- | --- |
| 0x0001 `device_add` | `DR \|\| authority u8 \|\| req_id b16 \|\| rec_sig b64`; in 1a authority is 1 (an active device of the other slot adds the joiner), `req_id` and `rec_sig` zero | 1a |
| 0x0002 `device_revoke`, 0x0003 `epoch_start`, 0x0004 `recovery_register` | layouts in 1b | reserved for 1b, see sync-protocol-1b |
| 0x0005 to 0x00FF | reserved system | |
| 0x0100 to 0x7FFF | data-model operations (payload opaque here) | 1a on |
| 0x8000 to 0xFFFF | reserved (stage 2 commit and reveal, CRITICAL) | 2 |

Effects commute across authors (data-model issue) and apply in counter order
within an author; each (device, counter) applies once. The roster is derived
only from 0x0001 ops that are validly signed by an active roster device of the
other slot; a `device_add` into an **occupied slot is invalid** in 1a (receivers
reject it; the relay refuses a second device per slot); the relay's device list is advisory. State must be a pure function
of the accepted op set. A system op in 0x0002 to 0x00FF that this version does
not know is always treated as CRITICAL, whatever its flag. The whole log is kept
on the relay and on each phone; there is no compaction in 1a.

**Limits (named, starting values).**

| Name | Value | Meaning |
| --- | --- | --- |
| `ENV_MAX` | 20480 B | whole envelope; payload at most 16 KiB |
| `PAD_BLOCK` | 256 B | padding unit |
| `OPS_BURST` / `OPS_REFILL` | 300 / 2 per s | token bucket per device |
| `OPS_PER_DAY` | 5000 | per space |
| `SPACE_QUOTA` | 25 MiB | per paired space |
| `UNPAIRED_QUOTA` / `UNPAIRED_TTL` | 64 KiB, 20 ops / 24 h | one-device space; nothing is uploaded before pairing is final (6.2), so it can be tiny |
| `CATCHUP_BATCH` | 200 ops or 1 MiB | per `ops` message |
| `CREATE_PER_IP_HOUR` | 10 | creations per IP |
| `QR_TTL` | 2 min | QR lifetime, judged by the inviter's clock (the relay's expiry is advisory) |
| `YESNO_TTL` / `WELCOME_WAIT` / `JOIN_TTL` | 2 min / 30 s / 10 min | inviter's yes/no wait; joiner's wait for a valid welcome after approval; relay deletes pending joins and welcomes |
| `HINT_MIN_INTERVAL` / `PUSH_BUDGET` | 5 s / 30 per 24 h per space | 5.1 |
| `TOMBSTONE_TTL` / `INACTIVITY_TTL` | 90 d / 12 months | 5.2 |

## 5. Relay messages

Errors: `{"error": code, "retry_after_ms"?, "min"?, "max"?, "expected"?, "server_time"?}`. Codes:
`bad_request`, `unauthenticated`, `forbidden`, `not_found`, `exists`, `gone`,
`expired`, `used`, `rate_limited`, `quota_full`, `too_large`, `counter_gap`,
`unsupported_version`, `clock_skew`, `pair_aborted`; reserved for 1b: `stale_epoch`, `future_epoch`,
`epoch_conflict`, `final_counter_stale`, `frozen`, `personal_full`, `revoked`,
`not_confirmed`. A repeated accepted op returns `ack` with its original `seq`.
State-changing calls are idempotent by design; a replayed signed call inside the
300 s window repeats its effect or fails (`exists`, `used`).

### 5.1 WebSocket `wss://<relay>/v1/spaces/{couple_id}/ws` (JSON text frames)

1. Relay: `{"t":"challenge","nonce":b32,"time":"ms","proto_min":1,"proto_max":1}`.
2. Phone: `{"t":"hello","device_id","proto":1,"epoch":1,"since":"seq","sig"}` (SIG_WS).
3. Relay verifies the registered key, then `{"t":"ready","head_seq","your_last_counter","epoch":1,"expires_at","partner_online":bool}`
   or an error and close. `partner_online` is advisory. Clients ignore unknown
   fields (1b adds `rotates`, `freezes`, `recovery`, `devices`).

| Direction, `t` | Fields | Effect |
| --- | --- | --- |
| phone `put` | `id`, `env` | `ack {id, seq}` or `nack {id, code}`. Relay checks: header parse, signer registered, signature, key class 0 and epoch 1, `counter == last+1` else `counter_gap` (with `expected`), size, rate, quota; then stores and broadcasts |
| relay `ops` | `items:[{seq, env}]` | catch-up and live; includes own ops |
| relay `caught_up` | `head_seq` | end of catch-up |
| phone `hint` | none | Plain "partner's move" (design 8.6). Relay forwards `{"t":"hint","ts"}` to the other phone if connected, else sends one generic push, text "Your move in Buridan". `HINT_MIN_INTERVAL` per phone; `PUSH_BUDGET` per space; excess dropped silently |
| relay `join_request` | `join_id, DR_joiner, name_nonce, name_ct, mac, sig_join` | to the inviter only |
| relay `join_confirm` | `join_id, confirm` | to the inviter only (6.2 step 6) |
| relay `join_extra` | the full join fields (`join_id, DR_joiner, name_nonce, name_ct, mac, sig_join`) | a second join attempt on the same invite was refused; the inviter checks it and may raise the alarm (6.2 step 3) |
| relay `space_deleted` | `deleted_at` | then close |
| both: text `ping`/`pong` | | auto-response; keeps hibernation free |
| reserved for 1b | `need_snapshot`, `epoch`, `freeze`, `snap_available`, `snap_confirm`, `restore_request` | see sync-protocol-1b |

### 5.2 HTTP `https://<relay>/v1`

Authenticated calls carry `Authorization: Buridan device=<id>, ts=<ms>, sig=<b64>`
(SIG_HTTP); the relay accepts `|ts - now| <= 300 s`.

| Request | Auth | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| `POST /spaces` | SIG_CREATE | `couple_id, couple_nonce, DR (slot 0), ts, proto, sig` | 201 `{limits, unpaired_expires_at}`; relay checks the `couple_id` derivation; registers slot 0 only | `exists`, `rate_limited`, `bad_request` |
| `PUT /spaces/{c}/invite` | device | `verifier b32, kind (1), expires_at` | 200; replaces any older invite (a new QR kills the old one) | `forbidden`, `quota_full` if already paired |
| `POST /spaces/{c}/joins` | `jt` in body | `jt, DR_joiner, name_nonce, name_ct, mac, sig_join` | 202 `{join_id}` (one join per invite) | `not_found`, `expired`, `used`, `rate_limited` (5 wrong tokens burn the invite) |
| `GET /spaces/{c}/joins/{j}` | `jt` header | | 200 `{status: pending, approved, final, aborted, expired}`; approved adds `{inviter_id, welcome, welcome_sig}` (`inviter_id` b16, only in the approved state; clarified 2026-12-09, ratified by the owner) | `not_found`, `pair_aborted` |
| `DELETE /spaces/{c}/joins/{j}/welcome` | `jt` header | | 200; relay deletes the welcome (also at `JOIN_TTL`) | `not_found` |
| `POST /spaces/{c}/joins/{j}/decision` | inviter device | `{approve, welcome?, welcome_sig?}` (Allow) | 200; stores the welcome for the joiner; registers no one | `forbidden`, `expired` |
| `POST /spaces/{c}/joins/{j}/confirm` | `jt` header | `{confirm b32}` (joiner to inviter) | 200; relay forwards `join_confirm` to the inviter | `not_found`, `pair_aborted` |
| `POST /spaces/{c}/joins/{j}/finalize` | inviter device | `{}` (after the human tapped Yes) | 200; registers the joiner (slot 1), marks the space paired, lifts the unpaired quota, sets status `final` | `forbidden`, `pair_aborted` |
| `POST /spaces/{c}/joins/{j}/abort` | inviter device | `{}` | 200; status `aborted`; the inviter then deletes the space (leave) and starts over | `not_found` |
| `PUT /spaces/{c}/devices/me/push` | device | `{platform: ios or android, token, quiet: {enabled, start_utc_min, end_utc_min}}` | 200 | `bad_request` |
| `DELETE /spaces/{c}/devices/me/push` | device | | 200 | |
| `DELETE /spaces/{c}` (leave) | device | `{deleted_at, leave_sig}` (SIG_LEAVE) | 200; deletes space, ops, tokens, invite; keeps tombstone `{couple_id, deleted_at, device_id, leave_sig}` | `forbidden` |
| `GET /spaces/{c}/tombstone` | none | | 200 tombstone | `not_found` |

Reserved for 1b (sync-protocol-1b): `POST .../freeze`, `POST .../rotate`,
snapshot upload and download, recovery registration, fetch, restore, complete
and deny, `PUT invite` with `kind` 2.

**Expiry, deletion and loss.** An **unpaired** space is deleted after
`UNPAIRED_TTL`; a creator phone that never paired it (local flag) may recreate
it with `POST /spaces` (same `couple_id`, same `couple_nonce`), because only slot
0 is registered and nothing was uploaded; the space is first created when the
first QR is shown. A **paired** space with no device activity for `INACTIVITY_TTL`
is deleted, with `expires_at` in `ready` driving the in-app warning from month
11. In 1a a paired space is never recreated. A single `not_found` or
`unauthenticated` must **not** end it (a transient relay fault looks the same).
A `not_found` handshake with no tombstone, however often it repeats, never makes
the copy read-only (owner, 2026-12-13). The phone shows "cannot reach your space
since <date>", keeps retrying, fetches the tombstone, and after 24 hours of
attempts spread across at least 3 distinct sessions (app launches) also offers
"start a new space" with ideas copied across. The list stays editable, and
changes stay queued locally. Only a tombstone whose `leave_sig` verifies against
the stored roster (5.3), or the person's own Leave, makes the copy read-only. A
space the relay deleted for inactivity leaves no tombstone, so a phone can wait
indefinitely; the offer to start a new space is its way out. The tombstone lets
a partner who was offline learn of a leave and verify `leave_sig` against its
roster; it exists for `TOMBSTONE_TTL` (D15).
**Clock skew:** a call whose `ts` is more than 300 s from the relay's clock fails
with the distinct error `clock_skew` (not `unauthenticated`), carrying
`{"server_time": ms}`; the phone shows "your phone's clock looks wrong (off by
about N minutes); fix the date and time" and never treats it as a lost space.

**Reinstall and lost keys.** On iOS the Keychain can survive an uninstall, so a
reinstalled app may find old keys and an empty database. If the app finds
**keys present and the local database empty** (or the reverse), it treats this as
a lost phone: it wipes the keys and offers leave-and-recreate or a new pairing,
and never resumes with a possibly rolled-back counter. Because the wipe removes the
signing key, the phone first signs `leave` with the old key if the user chooses
leave-and-recreate and the keys are still present; otherwise the partner must
leave to end the space. Reason: reusing a counter
with different content raises an equivocation alarm on the partner's phone
(3.3 rule 8).

### 5.3 Leave and delete

The leaver sends `DELETE`. The partner's phone, on `space_deleted` or the
tombstone, verifies `leave_sig`, turns its copy read-only and removes the
leaver's reactions and private answers (design 7.9). Only a tombstone whose
`leave_sig` verifies against the stored roster makes the copy read-only. An
unverifiable tombstone shows "the relay says the space was ended but could not
prove it" and the copy stays read-write, so a lying relay cannot freeze a
couple (owner, 2026-12-13). This is
also the 1a path for a reinstalled, lost or untrusted phone (D11): the partner
leaves, both keep copies, and one starts a new space. Data on the old relay copy
is deleted by the leave.

### 5.4 Push token and quiet hours

`quiet` is a time range only, in **UTC minutes of the day**; the phone
recomputes it when its zone or daylight saving changes and re-sends. The relay
holds a push inside the range, keeps one pending flag per phone and sends one
generic push at the end. A live WebSocket always gets the hint at once. Tokens
are deleted after an Expo `DeviceNotRegistered` receipt.

## 6. QR pairing in person (QR mode 1: one scan, one yes/no tap)

**6.1 Payload** (binary, base64url, scanned only by the in-app scanner; no URL
scheme carries `s`, D16). `qr_v u8=1 || mode u8 (1 pair; 2 reserved for 1b) ||
slot u8 (1) || relay_id u8 (0 production) || couple_id b16 || s b32 ||
inviter_fp b32` (84 bytes), `inviter_fp = FP(inviter DR)`. It expires after
`QR_TTL` = 2 minutes **by the inviter's clock** (the relay's `expires_at` is
advisory); the inviter's phone regenerates a fresh `s` and QR after that, **only in state
`invite`** (never in `locked` or `allowed`: it does not call `PUT invite` again
or replace the invite once a join has been accepted).

**6.2 Flow.**
```
jt = KDF(s,"","pair-join",couple_id,32)   sk = KDF(s,"","pair-seal",couple_id,32)
kn = KDF(s,"","pair-name",couple_id,32)   mk = KDF(s,"","pair-mac", couple_id,32)
pair_id = KDF(s,"","pair-id",couple_id,16)
```
1. **Inviter A** creates the space if needed (`POST /spaces`), then
   `PUT invite {VERIFIER, kind 1, expires_at}` and shows the QR. A's pairing
   state is persisted: `idle`, `invite`, `locked`, `allowed`, `final`.
2. **Joiner B** scans (learns `inviter_fp`), makes keys, sends `POST joins`:
   `jt`, `DR_joiner` (slot 1), `name_nonce`, `name_ct = AEAD(kn, name_nonce,
   AAD_NAME, NAME_PT)` (display name and device model), `mac` = JOIN_MAC and
   `sig_join` = SIG_JOIN. B shows "Waiting for the other phone" (B learns A's name only from the welcome).
3. **A accepts exactly one valid join per `s`.** On `join_request` A verifies,
   before showing Allow: `mac`; `sig_join` under the DR's own `sign_pk`; the
   device record (`device_id` derivation, `slot = 1`, key lengths); `couple_id`;
   the local expiry; and that this is the **first** join of this session. It then
   **persists the lock (`locked`, join hash) atomically before** the Allow
   prompt, which shows B's name and model. A second valid join after the lock
   (from the relay's `join_request` or `join_extra`, which carries the full join
   fields) is checked like the first (MAC and `sig_join`). If both verify, A
   raises a loud alarm, "someone else has your secret, start over", never drops
   it silently, and aborts the pairing (two parties know `s`). A redelivery of
   the same join (same JOIN_HASH and joiner fingerprint) is idempotent, and only
   a different valid join raises the alarm (clarified 2026-12-09, ratified by
   the owner). If either fails
   (anyone who knows `jt` can post garbage) A shows a plain "a pairing attempt
   failed" notice and the current pairing continues. If A restarts without the
   persisted lock the pairing aborts; if Allow had been sent the space is
   discarded.
4. **Allow:** A sends `decision` with `welcome = HybridSeal(B's kem_pk, extra =
   sk, AAD_WELCOME, WELCOME_PT)` (epoch 1, `CK_1`, `couple_nonce`, A's name,
   ROSTER = exactly A) and `welcome_sig` (SIG_WELCOME, over `pair_id`, both
   fingerprints, JOIN_HASH and the blob hash). State `allowed`.
5. **B** accepts only a welcome that decrypts (needs `sk` and its KEM secret
   key), has a ROSTER entry whose DR hashes to `inviter_fp` and passes the 1a
   ROSTER rule (2.2), verifies `welcome_sig` under that DR with B's own
   `pair_id`, `FP(DR_joiner)` and JOIN_HASH, and matches B's own join. Otherwise
   B shows "Start over" at once (also if no valid welcome arrives within
   `WELCOME_WAIT` = 30 s of approval, or 2 minutes of waiting). B installs `CK_1`
   and `couple_nonce` in memory only.
   (Clarified 2026-12-09, ratified by the owner.) B uses `inviter_id` from the
   approved status response (5.2) to rebuild AAD_WELCOME before decrypting.
   After opening, B checks `device_id == deviceIdOf(inviter DR sign_pk)` and
   that the DR hashes to `inviter_fp`, and aborts pairing on any mismatch.
6. **B confirms:** `POST .../confirm {CONFIRM}`; the relay forwards
   `join_confirm`. A verifies CONFIRM with its own `CK_1`, proving B holds the
   key. B now shows "Paired with <A's name>". In state `allowed` A **ignores
   invalid CONFIRMs** (anyone who knows `jt` can post garbage). With no valid
   CONFIRM within `YESNO_TTL` of Allow, A aborts and discards the space and shows
   "Pairing did not finish. Nothing was shared. Start over."; B shows "Start over".
7. **A asks the human:** "Does <B's name>'s phone show 'Paired with <A's name>'?"
   **Yes** or **No**, valid for `YESNO_TTL` = 2 minutes. **Until Yes, nothing is
   sealed or uploaded under `CK_1`**, A's pre-pairing ops stay local, and the
   pairing is not final. Yes: A sends `finalize` (the relay registers B), then
   sends the `device_add` op (authority 1) for B and uploads its pre-pairing ops.
   B, seeing status `final`, connects and syncs from `since = 0`. No or timeout:
   (mode 1) A sends `abort`, **deletes the space and starts over with a new
   `couple_nonce` and a new `CK`** (counters restart at 1 in the new space).
8. After success both phones show the other device's name and model with "Not
   this phone? Start over" (start over = leave, 5.3).

**6.3 Why this is safe, and the assumptions.** The QR is shown on and scanned
by a phone in person (an optical channel the relay is not on), `s` never goes
through the relay, and the QR lives 2 minutes. `inviter_fp` in the QR
authenticates A's keys to B. B's keys reach A through the relay, but they are
protected three ways: the MAC under `mk` and B's own signature (`sig_join`) bind
them to `s`, the signed welcome binds them to this exact join (JOIN_HASH and
both fingerprints, so a welcome cannot be replayed to another joiner), and the
human step checks that the phone in front of A really finished pairing. The
couple key rests on `s` and the hybrid KEM (D1).

**6.4 An attacker who sees the QR.** Cannot: learn `s` from the relay, open the
welcome without B's KEM key, reuse a welcome for another joiner, or join after
the lock without raising the alarm. Can, within 2 minutes: scan the QR (or a
hostile relay holding a photo can) and send a join with its own keys while
dropping B's. Then A's Allow prompt shows the attacker's chosen name, but B's
phone cannot show "Paired with <A>": B never receives a welcome sealed to its
keys, so A taps No. **Residual risk:** Someone who photographed the QR (with or without the relay) can only get in if the inviter taps Yes while the partner's phone does not show 'Paired with <you>'; otherwise pairing fails visibly and they get nothing sealed under a real key. (W5)

## 7. Stage map, versions and extension rules

| Stage | In this file |
| --- | --- |
| 1a | everything above; whole log kept; leave and recreate for reinstall or loss |
| 1b | sync-protocol-1b: key epochs, device removal and replacement-join, freeze, snapshots and compaction, personal-class ops, recovery key and restore, QR mode 2. All its formats are already reserved here |
| 2 | link pairing: invite id only; both phones send X-Wing keys and a ciphertext; a short code over the whole transcript compared by voice, designed with commit-then-reveal so keys cannot be ground offline. Sealed answers: commit (SHA-256 of answers and 32 random bytes) then reveal, as CRITICAL op types. Relay hardening |

**Versioning.** `v` implies the crypto suite; a new suite is a new `v`. `inner_v`
and `qr_v` are separate. Deploy the relay first: it forwards ops of any `v` it
knows the header of. `hello.proto` negotiates the message set;
`unsupported_version` carries `min` and `max`.
**Unknown things.** Unknown `v` or `kind`: stop at that relay seq, keep the raw
bytes, do not advance the cursor past it, show "update Buridan", reprocess after
the update. Unknown `op_type` with CRITICAL clear: consume the counter, keep the
raw op, skip its effect, re-apply after an update. With CRITICAL set, or an
unknown system op: stop that author's stream at that op and show "update
Buridan". Rule 5 (3.3) does the same for reserved 1b fields.

## 8. Test vectors and attack mapping

The envelope issue must produce (script, fixed test-only keys and nonces,
committed, reproduced by a second implementation): KDF output per label;
`device_id`, `couple_id`, `FP`; `HDR`, AAD and signature input; a sealed padded
op; HybridSeal with injected randomness (noble accepts `msgRand` for tests);
`jt`, VERIFIER, `sk`, `kn`, `mk`, `pair_id`, JOIN_MAC, SIG_JOIN, JOIN_HASH; the
welcome and its SIG_WELCOME; `confirm_key` and CONFIRM. Negative vectors: each
header field flipped; wrong AAD or key; duplicate (device, counter) with
identical and different content; a gap; swapped `device_id`; cross-couple;
S >= L and non-canonical A or R; non-zero padding; inner field not matching
header; unknown `v`; unknown op type with and without CRITICAL; reserved
`key_class` or `epoch` (rule 5); `vv` ahead of our counter; welcome with any
roster other than exactly the inviter entry; `device_add` into an occupied slot; a welcome bound to another joiner (wrong
`FP(DR_joiner)` or JOIN_HASH); a wrong `pair_id`; a bad `sig_join`; a second
valid join after the lock (alarm, abort); a restart without the persisted lock
(abort); a wrong CONFIRM.

| Attack (design 8.11 and others) | Rule that defeats it |
| --- | --- |
| Relay swaps device ids | AAD and signature bind `device_id` (3.3 rules 3, 4, 6) |
| Relay replays operations | (device, counter) idempotence, equivocation alarm (3.3 rule 8) |
| Relay drops then reorders | per-author counters, gap buffer (3.3, 3.4) |
| Relay swaps joiner or inviter keys | `inviter_fp` in the QR, `mac` and `sig_join`, signed welcome (6.2 steps 3 to 5) |
| Photographer plus hostile relay joins first | `sig_join`, the signed welcome bound to JOIN_HASH, and the yes/no tap (6.2 steps 4 to 7) |
| Welcome replayed to another joiner | AAD_WELCOME and SIG_WELCOME bind `pair_id`, both fingerprints, JOIN_HASH (2.2) |
| Second phone tries to join | the persisted lock and the loud alarm (6.2 step 3) |
| Relay claims a new device | roster only from signed ops (4) |
| Relay rollback or data loss | cursor reset and re-upload (3.4); paired space not recreated (5.2) |
| Counter reuse after a restore | device-only keys, catch-up before send (2, 3.4) |
| Re-claim of a deleted space | derived `couple_id` (2) |

## 9. Out of scope and known limits

- **The relay sees** (design 8.4): that a space exists with two paired devices;
  connection times and rough data volume (sizes padded to 256 B, counters,
  timing); device public keys and ids; push tokens and IP addresses; the plain
  hint and its timing; each phone's quiet-hours range in UTC minutes; a leave
  tombstone for `TOMBSTONE_TTL`. It never sees idea names, fields, reactions,
  decisions, history, op types or display names.
- Reactions are hidden by screens only. A malicious future build or unsigned
  over-the-air update can read keys (design 8.4, 8.10). A partner who copies
  data off their phone is out of reach.
- The hint cannot be verified; a hostile partner can spend the push budget,
  which caps the damage. Availability is not protected: the relay can stop,
  delay or drop (3.4).
- No key change in 1a: a stolen phone cannot be locked out except by leaving
  (W15).

## Known weak points (1a)

- W1: a relay cutting both directions looks like an outage; a withheld final
  suffix shows only through later version vectors.
- W5: pairing relies on the inviter's honest yes/no tap; someone who photographed the QR (with or without the relay) can only get in if the inviter taps Yes while the partner's phone does not show 'Paired with <you>'; otherwise pairing fails visibly and they get nothing sealed under a real key. There is no fallback if a camera is broken.
- W6: a hostile partner can fill the shared quota with valid ops; rate limits
  only slow it, and the victim can leave.
- W7: space-creation abuse relies on per-IP limits at the edge.
- W9: X-Wing in `@noble/post-quantum` 0.7.1 is only size-checked; it must pass
  the draft's known answers.
- W10: HLC is author-chosen, so a hostile partner can back-date within limits.
- W13: the 1a document is about 5,000 words; the owner summary is at the top.
- W15: with no rotation, a stolen or untrusted phone keeps reading new data
  until the couple leaves and recreates.

Weak points W2 to W4, W8, W11, W12 and W14 belong to 1b (see that file).

## Self-review notes

Rounds one to three of independent review moved the spec from a first draft to
this contract: inner author copy and equivocation alarm, verified counters,
device-only keys, strict signature checks, layouts for every signed value,
one-scan pairing with a signed join, a signed welcome, key confirmation and a human yes/no tap, derived `couple_id`. Round three split the spec: 1a
keeps only what the first build needs, with every 1b field reserved; the risky
rotation, freeze and restore design moved to the 1b draft with its open items.
Checks run: a noble script (versions in section 1) for sizes, strict verify,
seeded X-Wing keygen; a script comparing D and W numbers and links across both
files. No test-vector bytes are claimed.
