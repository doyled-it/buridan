# Buridan: sync and key protocol, stage 1a (v1)

Date: 2026-12-09. Status: stage 1a contract, revised after three independent
security reviews; for owner approval. Implements design sections 7.8, 7.9, 8.3
to 8.6, 8.11 and 10 for **stage 1a only**. Rotation, device removal, snapshots,
personal lists and the recovery key are in
[sync-protocol-1b](2026-12-09-sync-protocol-1b.md), a draft that is **not yet
cleared for implementation**. Everything 1b needs is already reserved here
(envelope fields, op type registry, relay message names, error codes), so 1b
adds without any format break. Where this spec and the
[design](2026-12-09-buridan-design.md) disagree, the design wins, except for the
changes in the decisions table (D12 changes the design's pairing text).

## For the owner: what this protects, what the relay sees, what you decide

- Your ideas, reactions, decisions and history are sealed on each phone with a
  key only the two phones hold. The relay stores sealed blobs it cannot open.
- The relay cannot change who wrote something, replay an old change, or slip a
  third device in. It can delay, withhold or delete things (a stalled relay
  looks like an outage), and the app shows a warning after a day of silence.
- The relay sees that a space exists with two phones, when phones connect, how
  big and how frequent changes are (sizes rounded up to 256 bytes), push tokens,
  IP addresses, each phone's quiet-hours range, and a plain "your move" hint.
- Pairing is in person: one phone shows a QR code, the other scans it, then the
  new phone shows its own QR and the first phone scans that. The second scan is
  new (D12); it stops someone who photographed the first QR from taking your
  partner's place.
- In 1a there is **no key change**. A reinstalled or lost phone, or a phone you
  want to lock out, means "leave and start a new space": both of you keep a
  read-only copy and can copy ideas into the new space (design 7.9). Removing a
  phone and changing keys is in 1b (D11, default: not in 1a).
- Private lists, snapshots and the recovery key are 1b. Nothing in 1a stores a
  secret you could lose that is not on your phone.
- Reactions are hidden by the screens only; each phone holds both partners'
  reactions. A modified future app could read keys; releases come from the
  public repository.
- You must decide D1, D6 to D9, D11, D12, D15 and D16 below; D2 to D5, D10 and
  D13 to D19 only matter when 1b is cleared.

## Decisions for the owner (D-numbers are stable across both files)

| # | Applies | Decision and options | Recommendation | Plain consequence |
| --- | --- | --- | --- | --- |
| D1 | 1a | Wrap the QR welcome in a hybrid KEM too (secret only, or secret plus KEM) | Both | A leaked photo of an old QR plus recorded relay traffic cannot open the welcome. One extra encrypt call. |
| D2 | 1b | Recovery key shown once, never stored | as stated | Losing the paper means making a new key. |
| D3 | 1b | Restore alone after 72 h when the partner's phone is inactive 14 days | as stated | A thief with the key and a dead partner phone could also get in, with notices. |
| D4 | 1b | Any active phone may remove the other's | as stated | A hostile partner can lock the other out first. |
| D5 | 1b | Private-list key never rotates | as stated | A copied phone or stolen recovery key can read private-list ciphertext if the relay leaks. |
| D6 | 1a | Push: 30 pushes a day per couple, one generic text, quiet hours as a UTC range | as stated | The relay learns each phone's quiet range. Excess hints are dropped, so a flurry may give one buzz. |
| D7 | 1a | Pad operations to 256 B (none, 256 B, 1 KiB) | 256 B | Hides exact idea length; about 128 bytes extra per op. |
| D8 | 1a | Keys stay on one device, no OS backup (or allow backup) | Device-only | A phone restored from backup cannot use the old keys: it must leave and re-pair (1a) or recover (1b). |
| D9 | 1a | "Partner has not received your changes" warning after 24 h (never, sooner) | 24 h | Reveals a stalled relay or a dead phone; may nag on holiday. |
| D10 | 1b | After a denied restore: rotate, drop that key, ask the owner for a new one | as stated | The private-list key stays exposed. |
| D11 | 1b | Replacement-join (reinstall, lost phone) and rotation in 1a? **Default: NOT in 1a (leave and recreate); the owner may pull it forward.** | Not in 1a | If pulled forward, 1a also carries key rotation and device removal, the code where review found most defects, so 1a starts later and the attack surface is bigger. If not, a reinstall costs a new space and copying ideas from the read-only copy. |
| D12 | 1a | In-person pairing gets a mandatory second step: the inviter scans the joiner's phone (design says no comparison step). Options: none, second QR scan, short typed code | Second QR scan | A few more seconds and both cameras; stops a QR photographer plus a hostile relay. A short code was rejected: it can be ground offline. |
| D13 | 1b | Private-list ops never compacted | as stated | They use reserved space for ever (small). |
| D14 | 1b | Phones keep the recovery KEM seed to self-test | as stated | A broken recovery backup is noticed early. |
| D15 | 1a | Leave tombstone kept 90 days (30, none) | 90 days | A partner offline up to three months still learns the space ended; about 150 bytes kept. |
| D16 | 1a | QR opens only in the in-app scanner (or also a link) | In-app only | The system camera will not open Buridan, but no other app can intercept the secret. |
| D17 | 1b | Freeze a phone before removing it (10 min, 5 a day) | as stated | A removed phone cannot write for up to 10 minutes; open item R4 may replace it. |
| D18 | 1b | Private list capped at 2 MiB per partner | as stated | "Private list is full" appears alone, never starving the shared list. |
| D19 | 1b | 2 key rotations a day | as stated | Caps how fast a hostile partner can churn devices; open item R5. |

## 1. Summary, notation and primitives

Each phone keeps all data locally and writes every change as an **operation**,
sealed (XChaCha20-Poly1305) under the **couple key**, carrying its author and a
per-author counter inside the seal, and signed (Ed25519) by the author's
**device key** over the ciphertext. The **relay** (a Cloudflare Durable Object
per couple) sees only an outer header, the ciphertext and the signature,
checks that the signer is registered, stores the op under a relay sequence
number and forwards it. Phones verify signature, author, counter chain and
epoch themselves and trust only their own **roster**, which only signed
operations change. Pairing uses a QR secret, then a second QR back.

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
| Pairing secret `s` | b(32) random per invite | QR on the inviter's screen; zeroed at expiry, decision or decline | Never; derived verifier only |

Keys are stored "this device only, no backup" (iOS
`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, Android Keystore not backed up) so a restored
backup has no keys and cannot reuse counters (D8). Slot 0 = creator, slot 1 =
joiner; one device per slot. `couple_id` is derived so that someone who only saw
a QR (which holds `couple_id`, not `couple_nonce`) cannot re-claim an id after
deletion. KDF labels in 1a: `hseal`, `pair-join`, `pair-seal`, `pair-name`,
`pair-mac`. Reserved for 1b: `rec-*`.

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
| JOIN_MAC | `HMAC-SHA-256(mk, Z("join-mac") \|\| couple_id \|\| DR_joiner \|\| name_nonce \|\| LEN32(name_ct))` | join request |
| WELCOME_PT | `epoch u32 \|\| CK b32 \|\| couple_nonce b32 \|\| LEN32(ROSTER)` (1350 bytes) | welcome |
| AAD_WELCOME | `Z("welcome-aad") \|\| couple_id \|\| inviter_id \|\| joiner_id` | welcome seal |
| SIG_WELCOME | `Z("sig/welcome") \|\| couple_id \|\| inviter_id \|\| joiner_id \|\| SHA-256(welcome blob)` | decision |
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
   24 h ahead of local time (else clamp and flag).
8. Counter. `applied[d]` = highest counter applied or consumed for `d`.
   `<= applied[d]`: duplicate; identical ciphertext hash is ignored, different
   content is an **equivocation alarm** (stop that device, show a notice).
   `== applied[d]+1`: apply. `> applied[d]+1`: **gap**: buffer (at most
   `MAX_PENDING` 500), re-request from the last contiguous relay seq, apply
   nothing from that device past the gap, and after `GAP_TIMEOUT` 60 s connected
   show "sync problem". Our own `vv` entry must be `<=` our highest sent counter.
9. Type known? Else section 7. Otherwise apply, idempotent by (device, counter).

**3.4 Counters, replay, withholding.**
- One counter per device. An **outbox item** is an op sealed and persisted but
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
| `UNPAIRED_QUOTA` / `UNPAIRED_TTL` | 1 MiB, 500 ops / 24 h | one-device space |
| `CATCHUP_BATCH` | 200 ops or 1 MiB | per `ops` message |
| `CREATE_PER_IP_HOUR` | 10 | creations per IP |
| `INVITE_TTL` | 10 min | QR and join lifetime |
| `HINT_MIN_INTERVAL` / `PUSH_BUDGET` | 5 s / 30 per 24 h per space | 5.1 |
| `TOMBSTONE_TTL` / `INACTIVITY_TTL` | 90 d / 12 months | 5.2 |

## 5. Relay messages

Errors: `{"error": code, "retry_after_ms"?, "min"?, "max"?, "expected"?, "server_time"?}`. Codes:
`bad_request`, `unauthenticated`, `forbidden`, `not_found`, `exists`, `gone`,
`expired`, `used`, `rate_limited`, `quota_full`, `too_large`, `counter_gap`,
`unsupported_version`, `clock_skew`; reserved for 1b: `stale_epoch`, `future_epoch`,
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
| relay `join_request` | `join_id, DR_joiner, name_nonce, name_ct, mac` | to the inviter only |
| relay `space_deleted` | `deleted_at` | then close |
| both: text `ping`/`pong` | | auto-response; keeps hibernation free |
| reserved for 1b | `need_snapshot`, `epoch`, `freeze`, `snap_available`, `snap_confirm`, `restore_request` | see sync-protocol-1b |

### 5.2 HTTP `https://<relay>/v1`

Authenticated calls carry `Authorization: Buridan device=<id>, ts=<ms>, sig=<b64>`
(SIG_HTTP); the relay accepts `|ts - now| <= 300 s`.

| Request | Auth | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| `POST /spaces` | SIG_CREATE | `couple_id, couple_nonce, DR (slot 0), ts, proto, sig` | 201 `{limits, unpaired_expires_at}`; relay checks the `couple_id` derivation; registers slot 0 only | `exists`, `rate_limited`, `bad_request` |
| `PUT /spaces/{c}/invite` | device | `verifier b32, kind (1), expires_at` | 200; replaces any older invite | `forbidden`, `quota_full` if already paired |
| `POST /spaces/{c}/joins` | `jt` in body | `jt, DR_joiner, name_nonce, name_ct, mac` | 202 `{join_id}` | `not_found`, `expired`, `used`, `rate_limited` (5 wrong tokens burn the invite) |
| `GET /spaces/{c}/joins/{j}` | `jt` header | | 200 `{status: pending, approved, rejected, expired}`; approved adds `{welcome, welcome_sig}` | `not_found` |
| `DELETE /spaces/{c}/joins/{j}/welcome` | `jt` header | | 200; relay deletes the welcome (also at `INVITE_TTL`) | `not_found` |
| `POST /spaces/{c}/joins/{j}/decision` | inviter device | `{approve, welcome?, welcome_sig?, device_add_env?}` | 200; on approve registers the joiner, marks the space paired, lifts the unpaired quota | `forbidden`, `expired` |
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
0 is registered. A **paired** space with no device activity for `INACTIVITY_TTL`
is deleted, with `expires_at` in `ready` driving the in-app warning from month
11. In 1a a paired space is never recreated. A single `not_found` or
`unauthenticated` must **not** end it (a transient relay fault looks the same).
A phone treats a paired space as **ended** only when the WebSocket handshake
returns `not_found`, with no tombstone, repeatedly over 24 hours of attempts
spread across at least 3 distinct sessions (app launches). It then keeps its copy
read-only and offers "start a new space" with ideas copied across, the same as
leave. Until then it shows "cannot reach your space since <date>" and keeps
retrying. The tombstone lets a partner who was offline learn of a leave and
verify `leave_sig` against its roster; it exists for `TOMBSTONE_TTL` (D15).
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
leaver's reactions and private answers (design 7.9). An unverifiable tombstone
shows "the relay says the space was ended"; the copy stays read-only. This is
also the 1a path for a reinstalled, lost or untrusted phone (D11): the partner
leaves, both keep copies, and one starts a new space. Data on the old relay copy
is deleted by the leave.

### 5.4 Push token and quiet hours

`quiet` is a time range only, in **UTC minutes of the day**; the phone
recomputes it when its zone or daylight saving changes and re-sends. The relay
holds a push inside the range, keeps one pending flag per phone and sends one
generic push at the end. A live WebSocket always gets the hint at once. Tokens
are deleted after an Expo `DeviceNotRegistered` receipt.

## 6. QR pairing in person (QR mode 1, mandatory second scan)

**6.1 Payloads** (binary, base64url, scanned only by the in-app scanner; no URL
scheme carries `s`, D16). QR1, shown by the inviter: `qr_v u8=1 || mode u8 (1
pair; 2 reserved for 1b) || slot u8 (1) || relay_id u8 (0 production) ||
couple_id b16 || s b32 || inviter_fp b32` (84 bytes), `inviter_fp = FP(inviter
DR)`. QR2, shown by the joiner: `qr2_v u8=1 || couple_id b16 || joiner_fp b32`
(49 bytes).

**6.2 Flow.**
```
jt = KDF(s,"","pair-join",couple_id,32)   sk = KDF(s,"","pair-seal",couple_id,32)
kn = KDF(s,"","pair-name",couple_id,32)   mk = KDF(s,"","pair-mac", couple_id,32)
```
1. Inviter: `PUT invite {VERIFIER, kind 1, expires_at = now + INVITE_TTL}`; shows
   QR1. The inviter's phone enforces the invite itself: it remembers
   `expires_at`, accepts at most one MAC-valid join request, and zeroes `s` at
   expiry, decision or decline.
2. Joiner scans QR1 (learns `inviter_fp`), makes keys, sends `POST joins` with
   `jt`, `DR_joiner` (slot 1), `name_nonce`, `name_ct = AEAD(kn, name_nonce,
   AAD_NAME, display name <= 64 bytes)` and `mac` = JOIN_MAC, then **shows QR2**.
3. Inviter receives `join_request`, verifies `mac`, decrypts the name, and
   **scans QR2**. Confirm is enabled only when `joiner_fp` equals
   `FP(DR_joiner)` of the pending MAC-valid request (D12). Otherwise the screen
   says "not the phone in front of you" and Decline burns the invite.
4. Confirm: `welcome = HybridSeal(joiner kem_pk, extra = sk, AAD_WELCOME,
   WELCOME_PT)` (epoch 1, `CK_1`, `couple_nonce`, ROSTER with the inviter), plus
   `welcome_sig` and a signed `device_add` (authority 1) for the joiner, sent in
   `decision`. The relay registers the joiner and deletes the welcome after the
   joiner's `DELETE`.
5. Joiner decrypts (needs `sk` and its KEM secret key), checks the ROSTER holds
   a DR hashing to `inviter_fp`, verifies `welcome_sig`, installs `CK_1`,
   `couple_nonce` and the roster, zeroes `s`, syncs from `since = 0`.

**6.3 Why no typed code, and the assumptions.** The QRs are shown on and scanned
between two phones in person, a channel the relay is not on; `s` never goes
through the relay; QR1 expires in 10 minutes and is single use. QR1 authenticates
the inviter's keys to the joiner and QR2 the joiner's keys to the inviter, so a
relay that swaps keys is caught and there is no code to guess or grind. The
couple key rests on `s`; the KEM layer means a later leak of the QR plus
recorded traffic still needs the joiner's secret keys (D1).

**6.4 An attacker who sees the QR.** Cannot: learn `s` from the relay, produce a
QR2 that matches a request it did not make for the real phone, open the welcome
without the joiner's KEM key, or join after the real join. Can, within 10
minutes: scan QR1 first and send a join request (a hostile relay can drop the
real one). The inviter cannot confirm it, because the phone in front of them
shows a different QR2, so the attack ends as denial of service.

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
`jt`, VERIFIER, `sk`, `kn`, `mk`, JOIN_MAC; the welcome. Negative vectors: each
header field flipped; wrong AAD or key; duplicate (device, counter) with
identical and different content; a gap; swapped `device_id`; cross-couple;
S >= L and non-canonical A or R; non-zero padding; inner field not matching
header; unknown `v`; unknown op type with and without CRITICAL; reserved
`key_class` or `epoch` (rule 5); `vv` ahead of our counter; welcome with any
roster other than exactly the inviter entry; `device_add` into an occupied slot.

| Attack (design 8.11 and others) | Rule that defeats it |
| --- | --- |
| Relay swaps device ids | AAD and signature bind `device_id` (3.3 rules 3, 4, 6) |
| Relay replays operations | (device, counter) idempotence, equivocation alarm (3.3 rule 8) |
| Relay drops then reorders | per-author counters, gap buffer (3.3, 3.4) |
| Relay swaps joiner or inviter keys | `inviter_fp`, `joiner_fp`, `mac` (6.2) |
| Photographer plus hostile relay joins first | QR2 match required (6.2 step 3) |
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
- W5: pairing relies on the second scan; no fallback if a camera is broken.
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
mutual QR confirmation, derived `couple_id`. Round three split the spec: 1a
keeps only what the first build needs, with every 1b field reserved; the risky
rotation, freeze and restore design moved to the 1b draft with its open items.
Checks run: a noble script (versions in section 1) for sizes, strict verify,
seeded X-Wing keygen; a script comparing D and W numbers and links across both
files. No test-vector bytes are claimed.
