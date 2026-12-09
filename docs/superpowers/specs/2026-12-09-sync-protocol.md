# Buridan: sync and key protocol (v1)

Date: 2026-12-09. Status: revised after independent security review; for a
second review, then owner approval. Implements design sections 7.8, 7.9, 8.3
to 8.6, 8.11 and 10 of [the design](2026-12-09-buridan-design.md). Later issues
(envelope, relay, qr-pairing, data model) implement from this file. Where this
spec and the design disagree, the design wins, except for the changes listed in
"Decisions for the owner" (D11 onwards), which wait for the owner.

## Summary (read this page first)

Each phone keeps all data locally and writes every change as an **operation**.
An operation is sealed (XChaCha20-Poly1305) under the **couple key**, carries
its author and a per-author counter inside the seal, and is signed (Ed25519)
by the author's **device key** over the ciphertext. The **relay** (a Cloudflare
Durable Object per couple) sees only an outer header, the ciphertext and the
signature. It checks that the signer is a registered device, stores the
operation under a relay sequence number and forwards it. Phones verify
signature, author, counter chain and epoch themselves and trust only their own
**roster** of devices, which only signed operations can change. The relay can
read nothing, and cannot alter, reattribute, replay or reorder-into-validity
anything unnoticed. It can still withhold or delay (availability) and sees
metadata (section 12).

Pairing in person (stage 1a) uses a QR code with a random 256-bit secret `s`.
Values derived from `s` are domain separated: a join token the relay can check
by hash, and name, seal and MAC keys it never learns. The QR also carries a
fingerprint of the inviter's device record, so the joiner knows the inviter's
keys. The joiner's phone then shows its own QR (a fingerprint of its device
record) and the inviter scans it, so both sets of keys are authenticated by
the in-person optical channel and a person who photographed the first QR plus a
hostile relay cannot slip in. The couple key travels under `s` and also under
a hybrid X25519 + ML-KEM-768 encapsulation to the joiner's key. A reinstalled or
replaced phone joins the same way from the remaining phone, which removes the
old phone and starts a new key epoch (stage 1a). Every key change is a signed
record that a phone verifies against its own roster, and opens only after the
remover-signed `epoch_start` proves the new key, before it seals anything under it.

From stage 1b: a **recovery key** (24 words) lets a new phone restore with the
partner's confirmation; **snapshots** let the relay drop old shared operations
only after both phones confirm one that is provably complete; private-list
operations are never dropped.

Notation: `||` concatenation; `b(n)` n raw bytes; integers unsigned
big-endian; `LEN16(x)`/`LEN32(x)` a u16/u32 byte length then x; `ts` is a u64
of Unix milliseconds. **`Z("x")` is the ASCII string `buridan/v1/x` followed by
one 0x00 byte; every domain string below is a `Z(...)`.** `origin` is
`LEN16(relay host name bytes)`. In JSON, bytes are unpadded base64url and every
u64 is a **decimal string** (JSON numbers lose bits above 2^53).

## 1. Primitives, libraries, encoding

| Use | Choice | Library (versions chosen 2026-12-09, each released at least 14 days ago) |
| --- | --- | --- |
| AEAD | XChaCha20-Poly1305: key 32, nonce 24 random, tag 16 | `@noble/ciphers` 2.4.0 (released 2026-08-27) |
| Signatures | Ed25519 (RFC 8032), verify with `zip215: false`. Both modes reject S >= L; `zip215: false` additionally rejects non-canonical encodings of A and R (both checked in a script, below) | `@noble/curves` 2.4.0 (2026-08-27) |
| Hybrid KEM | X-Wing (`ml_kem768_x25519`: ML-KEM-768 + X25519, SHA3-256 combiner per the draft). Sizes seen: public key 1216, ciphertext 1120, shared secret 32, seed 32 | `@noble/post-quantum` 0.7.1 (2026-08-27) |
| KDF | HKDF-SHA-256. `KDF(ikm, salt, label, ctx, n) = HKDF(ikm, salt, info = Z(label) \|\| ctx, n)`; every use has its own label (section 2) | `@noble/hashes` 2.4.0 (2026-08-27) |
| Hash, MAC | SHA-256, HMAC-SHA-256 | `@noble/hashes` |
| Phrase encoding | BIP39 English, 24 words (a wordlist, not a primitive) | `@scure/bip39` 2.4.0 (2026-08-28) |

The 2.5.0 / 0.8.0 releases from 2026-12-06 to 12-08 are too new to pin;
re-check before the envelope issue starts. The X-Wing implementation's output
must be checked against the draft's known-answer vectors before it is relied on
(weak point W9); version 0.7.1 was only size-checked.

**Randomness.** All keys, secrets and nonces come from the platform CSPRNG
(`crypto.getRandomValues` through the RN polyfill). If it is unavailable the
app refuses to seal (fail closed).

**Nonce collisions.** Random 192-bit nonces under one key collide with
probability about n^2 / 2^193; at `MAX_SEALS_PER_KEY = 2^24` that is about
2^-145. A device never seals more than 2^24 messages under one key (it
prompts rotation first; quota keeps real use near 2^17 stored operations); a
repeated (device, counter) is ignored on receipt, so replays never reuse a
nonce for new plaintext; nonces are never derived from counters or time.

**HybridSeal(recipient_kem_pk, extra, aad, pt)**: `(kct, ss) = XWing.encaps(pk)`;
`key = KDF(ss || extra, "", "hseal", SHA-256(aad), 32)`; random 24-byte nonce;
output `kct(1120) || nonce(24) || AEAD(key, nonce, aad, pt)`.

**Encoding.** Everything signed, MACed or used as AAD is a fixed binary layout
from section 2.2 (listed fields, listed order, big-endian, **no optional
fields**: where something may be absent there is a flag byte and fixed-size
zeroed fields). Reason: one byte string per message, so no canonicalisation or
parser-differential bugs, and no extra library. Relay control messages are
JSON, but signed bytes are always rebuilt from the decoded fields, never taken
from the JSON text. A list in a signed layout is hashed as
`H_list(items) = SHA-256(u16 count || LEN32(item_1) || ... )` in listed order.

## 2. Identifiers, keys and layouts

### 2.1 Identifiers and keys

| Name | Size, how made | Lives | Sent to relay? |
| --- | --- | --- | --- |
| `couple_nonce` | b(32) random, by the creating phone; both phones keep it (carried in the welcome and in every snapshot) | Keychain/Keystore | At each `create` only (proves who may use the id) |
| `couple_id` | `SHA-256(Z("couple-id") \|\| couple_nonce)[0..16]` | local DB | Yes (address) |
| Device signing key | Ed25519, made on first launch | Keychain/Keystore, device-only | Public key only |
| Device KEM key | X-Wing pair, made on first launch | same | Public key only |
| `device_id` | `SHA-256(Z("device-id") \|\| sign_pk)[0..16]`, always re-derived and checked | derived | Yes |
| Couple key `CK_e` | b(32) random per epoch `e` (from 1), by the creator and by each remover | Keychain/Keystore; earlier epochs kept | Never in the clear |
| Personal key `PK_p` | b(32) random per partner, epoch fixed at 1 in v1 | Keychain/Keystore; recovery bundle | Never in the clear |
| Recovery key `RK` | b(32) random per partner | Shown once, not stored (D2) | Never; derived public values only |
| `bk`, `rkem` seed | derived from RK (section 9) | Keychain/Keystore on that partner's phones (D14) | Never |
| Pairing secret `s` | b(32) random per invite | QR image on the inviter's screen; zeroed at expiry, decision or use | Never; derived verifier only |

Why `couple_id` is derived: the QR carries `couple_id` but not `couple_nonce`,
so after a space is deleted or expires nobody who only saw a QR can re-create
that id (the relay checks the derivation on `create`). Because the nonce is
shared with the partner's phone, either phone can re-create the space after
relay data loss, even after the creator's phone was replaced.

All keys are stored "this device only, no backup" (iOS
`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, Android Keystore not backed up), so a restored
OS backup has no keys and cannot reuse counters (D8). A device's **slot** is 0
(creator) or 1 (joiner); one active device per slot in stage 1. Epochs are u32
from 1. Personal-class ops use epoch 1 until a later version rotates personal
keys (W4). A phone's initial roster is its own DR (creator) or the full
ROSTER in the welcome (joiner, 8.2); every later change is a signed op (4.1).

KDF labels: `hseal`, `pair-join`, `pair-seal`, `pair-name`, `pair-mac`,
`rec-prk`, `rec-rid`, `rec-bundle`, `rec-auth`, `rec-kem` (stage 2: `sas`).

### 2.2 Layouts (what is signed, MACed or AAD, exactly)

`DR` (device record, 1265 bytes) = `slot u8 || device_id b(16) || sign_pk b(32) || kem_pk b(1216)`.
`FP(DR) = SHA-256(Z("dr-fp") || DR)` (32 bytes).

| Name | Bytes | Used by |
| --- | --- | --- |
| `HDR` (47) | `v u8=1 \|\| kind u8 \|\| couple_id b16 \|\| key_class u8 \|\| epoch u32 \|\| device_id b16 \|\| counter u64` | op, snapshot |
| AAD_OP | `Z("op-aad") \|\| HDR` | op AEAD |
| SIG_OP (by author) | `Z("sig/op") \|\| HDR \|\| nonce b24 \|\| LEN32(ct)` (where `LEN32(ct)` is the length then the ciphertext bytes) | op |
| AAD_SNAP | `Z("snap-aad") \|\| HDR \|\| snap_id b16 \|\| cover_seq u64` | snapshot AEAD |
| SIG_SNAP (uploader) | `Z("sig/snap") \|\| HDR \|\| snap_id \|\| cover_seq \|\| nonce \|\| LEN32(ct)` | snapshot |
| SIG_CREATE (new device) | `Z("sig/create") \|\| couple_id \|\| couple_nonce b32 \|\| DR \|\| ts u64 \|\| origin` | `POST /spaces` |
| SIG_HTTP (device) | `Z("sig/http") \|\| origin \|\| LEN16(method) \|\| LEN16(path) \|\| ts u64 \|\| SHA-256(body)` | every authenticated HTTP call |
| SIG_WS (device) | `Z("sig/ws") \|\| couple_id \|\| origin \|\| nonce b32 \|\| device_id \|\| proto u8 \|\| epoch u32 \|\| since u64` | WebSocket hello |
| VERIFIER | `SHA-256(Z("pair-verifier") \|\| jt)` | invite |
| AAD_NAME | `Z("join-name-aad") \|\| couple_id \|\| device_id` | joiner name AEAD (key `kn`, nonce `name_nonce b24`) |
| JOIN_MAC | `HMAC-SHA-256(mk, Z("join-mac") \|\| couple_id \|\| DR_joiner \|\| name_nonce \|\| LEN32(name_ct))` | join request |
| ROSTER | `count u16 \|\| count x (DR \|\| status u8 (0 active, 1 revoked) \|\| final_counter u64 \|\| authority u8) \|\| reg_count u8 \|\| reg_count x (slot u8 \|\| rid b16 \|\| rsig_pk b32 \|\| rkem_pk b1216 \|\| pop b64)` (1275 bytes per entry, 1329 per registration) | welcome, snapshot |
| WELCOME_PT | `epoch u32 \|\| CK b32 \|\| couple_nonce b32 \|\| LEN32(ROSTER)` (2625 bytes with two entries and no registration) | welcome |
| AAD_WELCOME | `Z("welcome-aad") \|\| couple_id \|\| inviter_id \|\| joiner_id` | welcome HybridSeal |
| SIG_WELCOME (inviter) | `Z("sig/welcome") \|\| couple_id \|\| inviter_id \|\| joiner_id \|\| SHA-256(welcome blob)` | decision, rotate |
| GRANT_PT | `CK_new b32 \|\| epoch u32` | key grant |
| AAD_GRANT | `Z("grant-aad") \|\| couple_id \|\| new_epoch u32 \|\| remover_id \|\| recipient_id` | key grant |
| AAD_RGRANT | `Z("rgrant-aad") \|\| couple_id \|\| epoch u32 \|\| slot u8 \|\| rid b16` | recovery grant |
| AAD_BUNDLE | `Z("bundle-aad") \|\| couple_id \|\| slot u8 \|\| rid` | personal blob (key `bk`) |
| SIG_ROTATE (remover) | `Z("sig/rotate") \|\| couple_id \|\| expect_epoch u32 \|\| new_epoch u32 \|\| mode u8 \|\| revoke_device_id b16 \|\| final_counter u64 \|\| drop_slots u8 \|\| H_list(grants) \|\| H_list(recovery_grants) \|\| H_list(ops) \|\| has_add u8 \|\| add_hash b32` | rotate |
| SIG_LEAVE | `Z("sig/leave") \|\| couple_id \|\| deleted_at u64` | delete, tombstone |
| SIG_SNAPCONF | `Z("sig/snap-confirm") \|\| couple_id \|\| snap_id \|\| snap_sha256 b32 \|\| cover_seq u64 \|\| device_id` | snap_confirm |
| SIG_RFETCH (rsig) | `Z("sig/recovery-fetch") \|\| rid \|\| nonce b32` | recovery fetch |
| SIG_RESTORE (rsig) | `Z("sig/restore") \|\| couple_id \|\| slot u8 \|\| req_id b16 \|\| sign_pk \|\| kem_pk \|\| created_at u64` | restore request |
| SIG_RPOP (new device) | `Z("sig/restore-pop") \|\| rid \|\| req_id \|\| DR` | restore request |
| SIG_RADD (rsig, authority 3) | `Z("sig/restore-add") \|\| couple_id \|\| DR \|\| req_id` | `rec_sig` in `device_add` |
| SIG_RCOMPLETE (rsig) | `Z("sig/restore-complete") \|\| couple_id \|\| slot u8 \|\| req_id \|\| ts u64` (relay accepts `\|ts - now\| <= 300 s`, once per `req_id`) | restore complete |
| SIG_REGPOP (rsig) | `Z("sig/rec-reg") \|\| couple_id \|\| slot u8 \|\| rid \|\| rsig_pk \|\| rkem_pk \|\| device_id` (device_id of the registering phone) | `recovery_register` proof of possession |
| SIG_FREEZE (remover) | `Z("sig/freeze") \|\| couple_id \|\| target_device_id \|\| remover_id \|\| ts u64 \|\| ttl_ms u32` | freeze |

Lists in `rotate`: `grants` items are `recipient_id b16 || blob`;
`recovery_grants` items are `slot u8 || blob`; `ops` items are whole envelopes.
`add_hash = SHA-256(DR || authority u8 || req_id b16 || rec_sig b64 ||
join_id b16 || SHA-256(welcome blob))`, or 32 zero bytes when `has_add = 0`.
`mode` 1 = remove `revoke_device_id` (`ops` = `device_revoke`, `epoch_start`);
2 = key refresh (`revoke_device_id` and `final_counter` all zero; `ops` =
`epoch_start` only).

## 3. The envelope

### 3.1 Wire layout (kind 0x01 operation)

`HDR || nonce b24 || LEN32(ct) || sig b64`, where
`ct = AEAD(key, nonce, AAD_OP, inner || zero padding)` and `sig` is over SIG_OP.
`kind`: 0x01 op, 0x02 snapshot. `key_class`: 0 couple key, 1 personal key.
The relay sees version, kind, couple, key class, epoch, author, counter,
ciphertext length (padded to `PAD_BLOCK` = 256 B) and timing. It never sees the
operation type, payload, HLC or version vector.

### 3.2 Sealed inner plaintext (author binding inside the seal)

```
inner_v u8 = 1 | couple_id b16 | device_id b16 | counter u64 | epoch u32   (each must equal HDR)
hlc u64 = (unix ms << 16) | logical      (author-chosen)
op_type u16 | flags u8 (bit0 CRITICAL, others 0)
vv_count u8 (0 to MAX_ACTIVE) ; vv: vv_count x ( device_id b16 || counter u64 )
payload_len u32 | payload                (opaque; payload layouts below and in the data-model issue)
zero padding up to a multiple of PAD_BLOCK (receiver rejects non-zero padding)
```

`vv` lists the author's applied counters for each **active** device (revoked
devices are frozen at their `final_counter`). Why both AAD and an inner copy:
AAD stops header tampering; the inner copy plus the signature over the
ciphertext stop a member re-signing another device's ciphertext, and let a
phone verify an operation it cannot decrypt (the partner's personal-class ops).

### 3.3 Receiver rules (in this order; failure rejects the item)

1. `v`, `kind` known, else section 10.
2. `couple_id` equals ours.
3. `device_id` is in our roster, equals the derivation from the roster
   `sign_pk`, and is active, or revoked with `counter <= final_counter`. (A
   `device_add` with authority 3 may be signed by the device it adds; 9.4.)
4. Verify `sig` strictly. A bad signature means "not from that device" (relay
   junk): drop it and do not advance that device's counter.
5. If `key_class = 1` and the author is not one of our own slot's devices
   (a **foreign** personal op): mark it opaque, skip rules 6 to 8 and the `vv`
   check, but **keep rule 9** (counter and gap handling), where "apply" means
   store the raw op, and skip rule 10's type check. (We cannot and must not
   decrypt it; the signature and the counter chain are still enforced.)
6. Epoch key known? Else hold the item (waiting for a grant). **If the item is
   validly signed by an active device and its epoch is higher than ours, also
   stop sealing under our epoch, show "waiting for the new key", and resume only
   after a grant** (a relay withholding a rotation must not trick us into
   writing under the old key).
7. AEAD-open with AAD_OP. Failure with a valid signature means the author signed
   garbage: consume the counter, apply nothing, raise a local notice.
8. Inner fields equal the header; padding all zero; `hlc` not more than
   `HLC_MAX_FUTURE` (24 h) ahead of local time (else clamp and flag).
9. Counter. Let `applied[d]` be the highest counter applied (or consumed) for
   `d`. `<= applied[d]`: duplicate; same ciphertext hash is ignored, different
   content is an **equivocation alarm** (stop applying that device, show a
   notice). `== applied[d]+1`: apply. `> applied[d]+1`: **gap**: buffer (at most
   `MAX_PENDING` = 500), re-request from the last contiguous relay seq, apply
   nothing from that device past the gap; after `GAP_TIMEOUT` = 60 s connected
   show "sync problem". Our own entry in `vv` must be `<=` our highest sent
   counter, else reject. Items marked `kept` by the relay after a snapshot
   (section 7) skip the duplicate-content and gap tests and are applied (own
   personal ops) or stored (foreign personal ops) idempotently by (device, counter).
10. Type known? Else section 10. Otherwise apply, idempotent by (device, counter).

### 3.4 Counters, replay, withholding

- Each device has one counter across both key classes. An **outbox item** is an
  operation sealed and persisted but not yet acked by the relay; the phone
  writes it to the outbox, with its counter, before sending. On connect the
  phone catches up to the relay head before sending and sets
  `next = max(local, highest own counter seen verified in the log) + 1`. A
  higher `your_last_counter` from the relay is ignored unless those ops verify
  under our own key. Before re-sealing any outbox item (after a rotation) the
  phone first checks whether its own op with that counter already appears in the
  log; if so it drops the item. `counter_gap` with `expected > counter` means
  "already accepted" and is treated as an ack, never as an error, so a re-sealed
  copy never reaches other phones (no false equivocation).
- **Replay**: rule 9. **Cross-couple or cross-epoch substitution**: `couple_id`
  and `epoch` are in AAD and signature, and keys differ. **Reattribution or
  swapped device id**: AAD and signature bind the author. **Drop then reorder**:
  per-author counters, so a later op never applies before an earlier one;
  across authors the order is the data model's HLC rule, never relay order.
- **Withheld operations**: a hole is a gap (rule 9). A withheld suffix shows only
  through the partner's later version vectors: if the partner's newest op has
  `vv[me] < c` for an op of mine sent `ACK_STALL` = 24 h ago, the app shows "your
  partner has not received your latest changes". A relay that cuts both
  directions looks like an outage (W1).
- **Relay sequence `seq`** (u64 per couple, assigned on accept) proves only the
  relay's arrival order and is the catch-up cursor. It does not prove
  authenticity, completeness, causal order or delivery; phones never merge by
  it. If `head_seq < cursor` the relay was rolled back: re-upload any local op
  the relay lacks (idempotent) and reset the cursor. A joiner always starts
  with `since = 0`, so it reads the creator's pre-pairing operations.

## 4. The operation log

**Protocol-level operation types** (u16; payload opaque outside the system range):

| Range | Meaning, payload layout | Stage |
| --- | --- | --- |
| 0x0001 `device_add` | `DR \|\| authority u8 \|\| req_id b16 \|\| rec_sig b64` (`req_id` and `rec_sig` all zero unless authority 3). Authority: 1 an active device of the **other** slot than the added DR (the relay checks this too); 3 recovery key (9.4, 9.6). There is no authority 2 | 1a |
| 0x0002 `device_revoke` | `device_id b16 \|\| final_counter u64 \|\| new_epoch u32` | 1a (replacement) |
| 0x0003 `epoch_start` | `new_epoch u32 \|\| prev_key b32` (previous couple key, sealed under the new one: the backward chain) | 1a |
| 0x0004 `recovery_register` | `slot u8 \|\| rid b16 \|\| rsig_pk b32 \|\| rkem_pk b1216 \|\| pop b64` (`pop` = SIG_REGPOP by `rsig`). Valid only if authored by an active device **of that slot**; later valid registrations for the slot replace earlier ones | 1b |
| 0x0005 to 0x00FF | reserved system | |
| 0x0100 to 0x7FFF | data-model operations | 1a on |
| 0x8000 to 0xFFFF | reserved (stage 2 commit and reveal, CRITICAL) | 2 |

**Ordering and idempotence.** Effects are commutative across authors
(data-model issue) and applied in counter order within an author; each
(device, counter) applies once. The roster (and registrations) is state derived
only from 0x0001 to 0x0004 ops that pass 4.1; the relay's own device list is
advisory. State must be a pure function of the accepted op set so a phone can
recompute it excluding ops later disqualified (6.3).

**4.1 Roster rules.** Active devices at most `MAX_ACTIVE` = 2 in stage 1 (one
per slot); revoked entries stay in the roster (they carry `final_counter`) up to
`MAX_ROSTER` = 64 entries. To stop a hostile partner exhausting the roster, the
relay allows at most `ROTATE_PER_DAY` = 2 rotations and `FREEZE_PER_DAY` = 5
freezes per space, every add and revoke notifies the other phone, and snapshots
(7) drop revoked entries whose ops are all compacted; before 1b the bound is
32 days of daily abuse, visible to the victim, who can leave (W6).
`device_add` is valid only with the authority in section 4's table.
`device_revoke` is valid from any active device **other than the target** (there
is no self-revocation, 6.1). `recovery_register` follows its row above. A device's `device_id` must equal the derivation from its
`sign_pk`.

**Limits (named, starting values).**

| Name | Value | Meaning |
| --- | --- | --- |
| `ENV_MAX` | 20480 B | whole envelope; payload at most 16 KiB |
| `PAD_BLOCK` | 256 B | plaintext padding unit |
| `OPS_BURST` / `OPS_REFILL` | 300 / 2 per s | token bucket per device |
| `OPS_PER_DAY` | 5000 | per space |
| `SPACE_QUOTA` | 25 MiB | per paired space (design 8.5) |
| `PERSONAL_QUOTA` | 2 MiB per slot | personal-class (key class 1) ops of one slot; reserved inside `SPACE_QUOTA`, so class-0 ops are limited to 21 MiB and can never starve a private list, and a full private list fails alone (`personal_full`) |
| `FREEZE_TTL` / `FREEZE_PER_DAY` / `ROTATE_PER_DAY` | 10 min / 5 / 2 | 6.3, 4.1 |
| `UNPAIRED_QUOTA` / `UNPAIRED_TTL` | 1 MiB, 500 ops / 24 h | one-device space |
| `MAX_PENDING` | 500 | buffered out-of-order ops per device |
| `CATCHUP_BATCH` | 200 ops or 1 MiB | per `ops` message |
| `CREATE_PER_IP_HOUR` | 10 | creations per IP |
| `INVITE_TTL` | 10 min | QR and join lifetime |
| `ACTIVE_WINDOW` / `RESTORE_WAIT` / `RESTORE_TTL` | 14 d / 72 h / 7 d | 9.4 |
| `TOMBSTONE_TTL` / `INACTIVITY_TTL` | 90 d / 12 months | 5.2 |

**Catch-up.** After `ready` the relay streams every op with `seq > since` in
order, then `caught_up`. If `since` is below the compaction point the reply is
`need_snapshot` (1b), which the relay follows with every **kept** personal-class
op (items flagged `kept`, in seq order, including those below `cover_seq`),
then all ops above `cover_seq`. Stage 1a never compacts. A phone keeps its full local log
(with the relay `seq` of each op), so it can re-upload after relay loss.

## 5. Relay messages

Errors have one shape `{"error": code, "retry_after_ms"?, "min"?, "max"?, "expected"?}`.
Codes: `bad_request`, `unauthenticated`, `forbidden`, `not_found`, `exists`,
`gone`, `expired`, `used`, `rate_limited`, `quota_full`, `too_large`,
`counter_gap`, `stale_epoch`, `future_epoch`, `epoch_conflict`,
`final_counter_stale`, `frozen`, `personal_full`, `revoked`, `unsupported_version`, `not_confirmed`. A repeated accepted op
returns `ack` with its original `seq`. Every state-changing call is idempotent
by design (a replayed signed call inside the 300 s window repeats its effect or
fails with `exists`, `used` or `epoch_conflict`); there is no request nonce.

### 5.1 WebSocket `wss://<relay>/v1/spaces/{couple_id}/ws` (JSON text frames)

Handshake (device authentication; no passwords or accounts):
1. Relay: `{"t":"challenge","nonce":b32,"time":"ms","proto_min":1,"proto_max":1}`.
2. Phone: `{"t":"hello","device_id","proto":1,"epoch":n,"since":"seq","sig"}` with SIG_WS.
3. Relay verifies against the registered key, then
   `{"t":"ready","head_seq","your_last_counter","epoch","min_epoch","expires_at","devices":[{device_id,slot,status}],"partner_online":bool,"rotates":[...],"freezes":[...],"recovery":[...],"restore"?:{...}}`
   or an error and close. `rotates` are the **full signed rotate records**
   (the `POST /rotate` body as stored) for every epoch above the `epoch` the
   phone sent, in order; `freezes` are the signed freeze records of the last
   `FREEZE_TTL`; `recovery` is the relay's registry (`slot, rid, rsig_pk,
   rkem_pk, pop, device_id`). `devices`, `partner_online` and `recovery` are
   advisory: a phone uses only what it verifies against its own roster and log.

| Direction, `t` | Fields | Reply or effect |
| --- | --- | --- |
| phone `put` | `id`, `env` | `ack {id, seq}` or `nack {id, code}`. Relay checks: header parse, signer registered and active, signature, key class 0 requires `epoch == current` (`stale_epoch` below, `future_epoch` above; class 1 is exempt), sender not frozen (`frozen`), class-1 over `PERSONAL_QUOTA` is `personal_full`, `counter == last+1` else `counter_gap` (with `expected`), size, rate, quota; then stores and broadcasts |
| relay `ops` | `items:[{seq, env}]` | catch-up and live; includes own ops |
| relay `caught_up` | `head_seq` | end of catch-up |
| relay `need_snapshot` | `snap_id`, `cover_seq` | 1b |
| phone `hint` | none | Plain "partner's move" hint (design 8.6). Relay forwards `{"t":"hint","ts"}` to the other device if connected, else one generic push, fixed text "Your move in Buridan". `HINT_MIN_INTERVAL` 5 s per device; `PUSH_BUDGET` 30 pushes per 24 h per space; excess dropped silently |
| relay `epoch` | the full signed rotate record | a rotation happened; processed as in 6.3 |
| relay `freeze` | the signed freeze record | a device is frozen (6.3) |
| relay `snap_available` | `snap_id, bytes, cover_seq, uploader` | 1b |
| phone `snap_confirm` | `snap_id`, `snap_sha256`, `sig` (SIG_SNAPCONF) | 1b, relay replies `snap_ack` |
| relay `join_request` | `join_id, DR_joiner, name_nonce, name_ct, mac` | inviter only |
| relay `restore_request` | `req_id, slot, DR, created_at, rsig_sig, dev_sig` | partner and old phone (9.4) |
| relay `space_deleted` | `deleted_at` | then close |
| both: text `ping`/`pong` | | auto-response so hibernation stays free |

### 5.2 HTTP `https://<relay>/v1`

Authenticated calls carry `Authorization: Buridan device=<id>, ts=<ms>, sig=<b64>`
with SIG_HTTP (includes the relay host, method, path, time and body hash); the
relay accepts `|ts - now| <= 300 s`.

| Request | Auth | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| `POST /spaces` (creation) | SIG_CREATE | `couple_id, couple_nonce, DR (slot 0), ts, proto, sig` | 201 `{limits, unpaired_expires_at}`; relay checks the `couple_id` derivation | `exists`, `rate_limited`, `bad_request` |
| `PUT /spaces/{c}/invite` | device | `verifier b32, kind (1 pair, 2 replace), expires_at` | 200; replaces any older invite | `forbidden`, `quota_full` |
| `POST /spaces/{c}/joins` | `jt` in body | `jt, DR_joiner, name_nonce, name_ct, mac` | 202 `{join_id}` | `not_found`, `expired`, `used`, `rate_limited` (5 wrong tokens burn the invite) |
| `GET /spaces/{c}/joins/{j}` | `jt` header | none | 200 `{status: pending, approved, rejected, expired}`; approved adds `{welcome, welcome_sig, rotate_epoch}` | `not_found` |
| `DELETE /spaces/{c}/joins/{j}/welcome` | `jt` header | none | 200; relay deletes the welcome (also deleted at `INVITE_TTL`) | `not_found` |
| `POST /spaces/{c}/joins/{j}/decision` | inviter device | `{approve, welcome?, welcome_sig?, device_add_env?}` (first pairing only; replacement goes through `rotate`) | 200; on approve registers the joiner, marks the space paired, lifts the unpaired quota | `forbidden`, `expired` |
| `PUT /spaces/{c}/devices/me/push` | device | `{platform: ios or android, token, quiet: {enabled, start_utc_min, end_utc_min}}` | 200 | `bad_request` |
| `DELETE /spaces/{c}/devices/me/push` | device | none | 200 | |
| `DELETE /spaces/{c}` (leave) | device | `{deleted_at, leave_sig}` (SIG_LEAVE) | 200; deletes space, ops, snapshots, bundles, grants, tokens, invite; keeps a tombstone `{couple_id, deleted_at, device_id, leave_sig}` | `forbidden` |
| `GET /spaces/{c}/tombstone` | none | | 200 tombstone | `not_found` |
| `POST /spaces/{c}/freeze` | remover device | `{target_device_id, ts, ttl_ms, sig}` (SIG_FREEZE) | 200 `{last_counter, until}`; the relay suspends the target's `put`s (`frozen`) until `until` (at most `FREEZE_TTL`), stores the signed record and pushes it to every device | `forbidden`, `rate_limited` |
| `POST /spaces/{c}/rotate` | device | 6.3 | 200 `{epoch, seqs}`; the relay stores the whole body as the rotate record | `epoch_conflict`, `final_counter_stale` (with `expected`), `forbidden`, `bad_request`, `rate_limited` |
| `PUT /spaces/{c}/snapshots/{snap}/chunks/{i}`, `POST .../finalize` | device | chunk at most 1 MiB, `SNAPSHOT_MAX` 8 MiB; finalize `{chunks, bytes, sha256, cover_seq}` | 200 | `too_large`, `quota_full` |
| `GET /spaces/{c}/snapshots/latest` | device | | 200 stream | `not_found` |
| `PUT /spaces/{c}/recovery/{slot}` | device of that slot only | `{rid, rsig_pk, rkem_pk, pop, recovery_grant, personal_blob, epoch}`; relay verifies `pop` (SIG_REGPOP) and that the caller's slot equals `{slot}` | 200 | `forbidden`, `bad_request` |
| `POST /recovery/{rid}/challenge` | none | | 200 `{nonce}` | `rate_limited` (5 failures per hour per rid) |
| `POST /recovery/{rid}/fetch` | SIG_RFETCH | `{nonce, sig}` | 200 `{couple_id, epoch, recovery_grant, personal_blob, partner_active}` | `unauthenticated`, `not_found` |
| `POST /recovery/{rid}/restore` | SIG_RESTORE and SIG_RPOP | `{req_id, DR, created_at, rsig_sig, dev_sig}` | 202 `{req_id, earliest_complete_at}` | `rate_limited`, `exists` |
| `POST /recovery/{rid}/restores/{req}/complete` | SIG_RCOMPLETE (rsig) and SIG_HTTP (new device) | `{ts, rsig_sig, dev_sig}` | 200 `{last_counter_of_replaced, epoch, head_seq}`; only after `RESTORE_WAIT` and only when the partner is not active (9.6) | `not_confirmed`, `expired` |
| `POST /spaces/{c}/restores/{req}/deny` | device | none | 200; request dies | `not_found` |

**Expiry and deletion.** An unpaired space is deleted after `UNPAIRED_TTL`; the
phone recreates it with the same `couple_id` and `couple_nonce` and re-uploads
its log. A paired space with no device activity for `INACTIVITY_TTL` is deleted,
with `expires_at` in `ready` driving the in-app warning from month 11. A phone
that gets `not_found` for a couple it was paired in, and finds no tombstone,
treats it as relay data loss (offers to recreate from its local copy), not as a
leave. The tombstone exists so a partner who was offline learns of a leave and
can verify `leave_sig` against its roster; `TOMBSTONE_TTL` (D15) is the longest
a partner may stay offline and still learn it; it holds about 150 bytes.

### 5.3 Leave

The leaver sends `DELETE`. The partner's phone, on `space_deleted` or the
tombstone, verifies `leave_sig`, turns its copy read-only and removes the
leaver's reactions and private answers (design 7.9). An unverifiable tombstone
is shown as "the relay says the space was ended"; the copy stays read-only.

### 5.4 Push token and quiet hours

`quiet` is a time range only, in **UTC minutes of the day** (`start_utc_min`,
`end_utc_min`); the phone recomputes it from its local range when its zone or
daylight saving changes and re-sends. The relay holds a push inside the range,
keeps one pending flag per device and sends one generic push at the end of the
range. A live WebSocket always gets the hint at once. Tokens are deleted after
an Expo `DeviceNotRegistered` receipt.

## 6. Key epochs, revocation and rotation

Stage 1a includes 6.1 to 6.6 (needed by replacement-join), with no recovery
grants; 1b adds recovery grants and 6.7. This is the largest part of D11.

**6.1 Who may revoke.** Any active device may revoke any **other** device; the
remover is never the target. There is no self-revocation: it would make the
remover's own rotate ops carry counters above `final_counter` and fail rule 3,
and always having the remaining phone as the remover is simpler. A retired phone
just stops; the partner's phone removes it (in 1b the recovery path can too). A
hostile partner can lock the other out; that equals their power to leave and
delete (D4, W6).

**6.2 Key grant.** For each remaining active device `d` other than the remover
and any newly added device: `HybridSeal(kem_pk_d, "", AAD_GRANT, GRANT_PT)`.
`kem_pk_d` comes from our roster, never from the relay. A grant is
unauthenticated by itself; it is only ever used inside a verified rotate record
(6.3). A newly added device receives the new key in its welcome (QR) or in its
own `grants[]` entry (restore, 9.6).

**6.3 Freeze, then rotate.**
*Freeze (stops a device from outrunning its own removal).* The remover sends
`POST /freeze` (SIG_FREEZE). The relay suspends the target's `put`s for at most
`FREEZE_TTL` = 10 min, stores the signed record, pushes it to every device and
returns the target's last accepted counter. The remover catches up to that
counter and then sends `rotate`. If the remover crashes or goes offline, the
freeze simply expires; nothing else changed and the target resumes; the remover
retries later. A rotate ends the freeze. The record is auditable: the partner
(and the target) see who froze whom and when, so a hostile freeze is at least
visible; it is limited to `FREEZE_PER_DAY`.

*Rotate request (atomic).* Fields: `expect_epoch = e`, `new_epoch = e+1`,
`mode`, `revoke_device_id`, `final_counter`, `drop_slots` (bitmask of recovery
slots to delete, 9.5), `grants[]`, `recovery_grants[]` (one per registered
recovery key not dropped; the relay refuses if any is missing, so bundles are
re-sealed on **every** rotation), `ops[]` (sealed under `CK_{e+1}` by the
remover: mode 1 `device_revoke` then `epoch_start`; mode 2 `epoch_start` only;
`epoch_start` carries `CK_e`), `has_add` and, if 1, `add` = `{DR, authority,
req_id, rec_sig, join_id, welcome, welcome_sig}`, and `sig` = SIG_ROTATE. In
one transaction the relay: verifies the signature and that the remover is
active and not the target; checks `expect_epoch == epoch` (first writer wins);
for mode 1 checks **`final_counter` equals its last accepted counter for the
target, else `final_counter_stale` with `expected`** (with the freeze in place
the remover can always catch up, so no accepted op of the revoked device is
silently dropped); removes the target (closes sockets, deletes its push token),
registers the added device, sets `epoch = min_epoch = e+1`, stores grants,
recovery grants, the welcome and the **whole request as the rotate record**, and
appends the `ops`. Afterwards class-0 ops need `epoch == e+1`.

*Receiving a rotate (every other phone, including one that was offline).* The
relay's `epoch` message or `ready.rotates` delivers the full rotate record.
1. Require `new_epoch = our_epoch + 1` (else fetch the missing records first).
2. Verify SIG_ROTATE under the remover's key **from our own roster**; the
   remover must be an active roster device other than the target, and for
   `add` the authority must be valid under 4.1. Reject otherwise.
3. Decapsulate our `grants[]` entry to get a *candidate* `CK'`. Do not use it.
4. Verify the record's `epoch_start` envelope (remover signature, next counter
   of the remover), open it under `CK'`, and check that it names `new_epoch` and
   that `prev_key` equals our `CK_e`; for mode 1 also verify the `device_revoke`
   against the record fields. **Only now** adopt `CK'`, set the epoch, and
   re-seal and send any unsent outbox items (3.4). If anything is missing or
   fails, wait and retry; never seal under `CK'`; after `GAP_TIMEOUT` show
   "a key change could not be verified". A relay that substitutes its own
   grant cannot sign SIG_ROTATE, and a stale or foreign record fails step 1 or 2.

If a hostile relay later delivers a revoked device's op with
`counter > final_counter` after we applied it, we recompute state without it and
raise a notice.

**6.4 What old phones can read.** Everything they held locally and any epoch
`<= e` ciphertext they fetched. After removal the relay refuses them and they
hold no later key. If a revoked device was copied, epoch `<= e` ciphertext from
any relay leak stays readable to it (W3).

**6.5 History.** Each phone (and each snapshot's keyring) keeps all earlier
couple keys; a new or restored phone holds only `CK_current` and reads older
epochs by walking `epoch_start` backwards.

**6.6 Replacement-join (stage 1a, the reinstall and lost-phone path).** From a
remaining active phone R ("Add a new phone"): R is always the remover and sits
in the **other** slot than the phone being replaced. R makes an invite with
`kind = 2` (QR mode 2, `slot` = the replaced phone's slot); the new phone joins
exactly as in section 8 (same secret, name, MAC, mutual QR confirmation). Instead
of `decision`, R freezes the old device (if it can still reach the relay), then
sends one `rotate`: mode 1 revoking the old device, `add` with authority 1,
`welcome` = HybridSeal of `CK_{e+1}` with `epoch = e+1` and the full roster
(8.2), no recovery grants (1a). If the old phone still exists it is simply
revoked. This moves from 1b into 1a: 6.1 to 6.5, the `freeze` and `rotate`
requests, ops 0x0002 and 0x0003 and `device_add` authority 1. Personal lists,
the recovery key and snapshots stay in 1b (D11).

**6.7 Rotation without removal (mode 2).** Used after a denied restore and by a
restoring phone (9.5, 9.6): same request, `revoke_device_id` and `final_counter`
zero, no freeze, `ops` = `epoch_start` only.

## 7. Snapshots both phones confirm (stage 1b)

Snapshot = kind 0x02 envelope, `counter = 0`, `key_class = 0`, sealed under
`CK_current`. Plaintext, fixed layout:

```
fmt u16 (data-model id)
vv_count u8 ; vv: vv_count x ( device_id b16 || counter u64 )
couple_nonce b32
roster LEN32(ROSTER)          (2.2: every entry with status and final_counter, every recovery registration)
keyring_count u16 ; keyring: x ( epoch u32 || CK b32 )
state_hash b32 = SHA-256(state_blob)
state_blob LEN32(canonical state at vv, defined by the data-model issue)
```

`cover_seq` is the highest relay sequence the uploader had applied. The
`state_blob` covers **class-0 (shared) state only**; personal-class ops are never
in it.

**Which ops the relay may drop: only key-class 0 ops with `seq <= cover_seq`.**
Personal-class ops (key class 1) are never dropped, because a snapshot is sealed
under the couple key and the partner's phone cannot read the owner's private
list, so those ops are the only backup of it. Consequence (D13, D18): each slot's personal ops count against
`PERSONAL_QUOTA` = 2 MiB for ever, reserved inside the 25 MiB cap so a hostile
partner or a looping client can fill their own slot only (`personal_full`, shown
as "private list is full") and never the shared space; a later version can add an
owner-confirmed personal snapshot. **Catch-up from a snapshot:** the relay sends
the snapshot, then every kept personal op flagged `kept`, then ops above
`cover_seq`. A restored phone sets `applied[d] = snap.vv[d]`; `kept` items below
that are verified (signature) and applied or stored by (device, counter) without
the duplicate-content alarm (3.3 rule 9), because it never held an earlier copy.
The owner replays its own kept personal ops to rebuild its private list.

**Confirmation rule.** A phone sends `snap_confirm` only if all hold:
1. it has applied (or consumed) every relay op with `seq <= cover_seq`;
2. `snap.vv[d]` **equals** the maximum counter of device `d` among ops with
   `seq <= cover_seq` in the phone's own log, for every active device
   (so applying more ops after `cover_seq` never blocks confirmation);
3. `SHA-256(state_blob) == state_hash`, and the blob equals the canonical state
   the phone itself computes by replaying its log up to those counters;
4. the snapshot's roster equals the roster derived from the phone's own ops
   up to `cover_seq`, and its keyring contains exactly the keys the phone holds
   for those epochs;
5. the uploader is an active roster device.

The relay drops class-0 ops with `seq <= cover_seq` only when every active
device has an accepted `snap_confirm` for that `snap_id` (the uploader's upload
counts for itself); a rotation or newer snapshot cancels pending confirmations.
A snapshot missing the partner's ops fails that partner's rule 2 or 3, so it is
never confirmed and nothing is dropped. Phones keep their full logs until
their next confirmed snapshot, then may compact locally. A partner who never
confirms only blocks compaction (space fills to `quota_full`; the app prompts).

## 8. QR pairing in person (stage 1a)

**8.1 Payloads (binary, base64url, scanned only by the in-app scanner).**
QR1, shown by the inviter: `qr_v u8=1 || mode u8 (1 pair, 2 replace) ||
slot u8 (the slot the joiner takes) || relay_id u8 (0 production) || couple_id b16 || s b32 || inviter_fp b32`
(84 bytes), `inviter_fp = FP(inviter DR)`. QR2, shown by the joiner:
`qr2_v u8=1 || couple_id b16 || joiner_fp b32` (49 bytes). **No URL scheme is
used for `s`** (D16): a custom `buridan://` link can be claimed by another app
and would hand it `s`. A system camera app only shows the text; the QR has to be
scanned in the app. If a verified app link is ever added it must carry nothing
secret.

**8.2 Flow.** With the secret `s`:

```
jt = KDF(s,"","pair-join",couple_id,32)   sk = KDF(s,"","pair-seal",couple_id,32)
kn = KDF(s,"","pair-name",couple_id,32)   mk = KDF(s,"","pair-mac", couple_id,32)
```

1. Inviter: `PUT invite {VERIFIER, kind, expires_at = now + INVITE_TTL}`; shows QR1.
   The inviter's phone enforces the invite itself: it remembers `expires_at`,
   accepts at most one MAC-valid join request, and zeroes `s` at expiry, decision
   or decline (M8).
2. Joiner scans QR1 (learns `inviter_fp`), makes its keys, sends `POST joins`
   with `jt` (relay checks the hash against VERIFIER, single use, unexpired),
   `DR_joiner`, `name_nonce`, `name_ct = AEAD(kn, name_nonce, AAD_NAME, display
   name <= 64 bytes)` and `mac` = JOIN_MAC. The joiner's phone then **shows QR2**.
3. Inviter's phone receives `join_request`, verifies `mac`, decrypts the name,
   and **scans QR2**. The Confirm button is enabled only when `joiner_fp` in
   QR2 equals `FP(DR_joiner)` of the pending, MAC-valid request. This is the
   mandatory confirmation step (D12). If it does not match, the request is
   shown as "not the phone in front of you" and Decline burns the invite.
4. Confirm (pair): the inviter builds `welcome = HybridSeal(joiner kem_pk,
   extra = sk, AAD_WELCOME, WELCOME_PT)` and `welcome_sig` (SIG_WELCOME), plus a
   signed `device_add` (authority 1) for the joiner, and sends `decision`. `WELCOME_PT` carries the full
   ROSTER (2.2) and `couple_nonce`, so a replacement-joiner can verify the whole
   history, including ops of devices that are no longer active. The
   relay registers the joiner and deletes the welcome after the joiner's
   `DELETE`. (For mode 2 the inviter sends `rotate`, 6.6.)
5. Joiner decrypts (needs `sk` and its KEM secret key), checks that the inviter
   DR in the plaintext hashes to `inviter_fp` from QR1, verifies `welcome_sig`,
   checks that the ROSTER is well formed and contains the inviter DR, installs
   `CK`, the epoch, `couple_nonce` and the roster, zeroes `s`, and syncs from
   `since = 0`. It trusts the roster exactly as far as it trusts the inviter,
   whom QR1 authenticated, and then checks every signed roster op in the log
   against it; a contradiction aborts with a notice.

**8.3 Why this is safe without a typed code, and the assumptions.** The QR
images are shown on and scanned between two phones in person, an optical channel
the relay is not on; `s` never travels through the relay; QR1 expires in 10
minutes and is single use. QR1 authenticates the inviter's keys to the joiner
(via `inviter_fp`), QR2 authenticates the joiner's keys to the inviter (via
`joiner_fp`), so a relay that swaps either set of keys is caught, with no
comparison step to grind and no short code to guess. The couple key is
symmetric at its core (`sk`), and the KEM layer means a later leak of the QR
plus recorded relay traffic still needs the joiner's secret keys (D1).

**8.4 An attacker who sees the QR.** Cannot: learn `s` from the relay, produce
a QR2 that matches a join request it did not make for the real phone, read the
welcome without the joiner's KEM key, or join after the real join (single use).
Can, within 10 minutes: scan QR1 first and send a join request (and a hostile
relay can drop the real one). The inviter cannot confirm that request, because
the phone in front of them shows a different QR2, so the attack ends as a
denial of service. If the inviter overrides and confirms without scanning (the
app does not offer this), the attacker is a member.

## 9. Recovery key and bundle (stage 1b)

**9.1 Key and encoding.** `RK` = 32 random bytes per partner, made on the phone,
shown as 24 BIP39 words (printable) and as a UTF-8 file
`BURIDAN-RECOVERY-V1\n<24 words>\n`. It is not stored (D2); making a new one
invalidates the old. No password stretching is needed (256 random bits).

**9.2 Derivation.** `prk = HKDF-Extract(salt = Z("rec-prk"), RK)`; then
`rid` (16 bytes, label `rec-rid`, public lookup handle), `bk` (32, `rec-bundle`),
`rsig` (Ed25519 seed 32, `rec-auth`), `rkem` (X-Wing seed 32, `rec-kem`), each
`HKDF-Expand(prk, Z(label), n)`. The relay stores `rid`, `rsig_pk`, `rkem_pk`
only. `rsig` gates the download by challenge-response (SIG_RFETCH); nothing
secret crosses the wire. Confidentiality does not depend on the gate: the
bundle is encrypted to `rkem_pk` and under `bk`.

**9.3 Bundle (per partner slot) and registration.**
`recovery_grant = HybridSeal(rkem_pk, "", AAD_RGRANT, CK_current || epoch)`,
re-made by whoever rotates (6.3); `personal_blob = AEAD(bk, nonce, AAD_BUNDLE,
PK ring (epoch u32, key b32))`, changed only by that partner's phone.
**Registration** (op 0x0004, `PUT /recovery/{slot}`): valid only from an active
device of that slot, carrying `pop`, a signature by `rsig` over SIG_REGPOP, so
the registrant proves it holds the recovery key and a partner cannot register or
overwrite the other's keys. The relay checks the caller's slot and `pop`; phones
treat the **latest valid 0x0004 in the log** as the truth and alert when
`ready.recovery` disagrees. **Self-test (D14):** the owner's phones keep the
`rkem` seed (not RK) and, at creation and after every epoch change, fetch their
slot's `recovery_grant`, decapsulate it and check it equals the current `CK`; a
failure raises a notice. At creation the app also asks the user to re-enter
three random words from the phrase.

**9.4 Restore on a new phone and the partner-confirmation rule.**

1. New phone fetches the bundle (9.2), gets `CK_current` and `PK_p`, makes its
   own `DR`, and posts `restore` with SIG_RESTORE (by `rsig`, covering couple,
   slot, `req_id`, both public keys and `created_at`) and SIG_RPOP (by the new
   device key).
2. The relay sends `restore_request` to the partner's devices and the replaced
   phone (shown with the device short id and time). **The partner's phone
   verifies `rsig_sig` against the `rsig_pk` of the latest valid 0x0004 in its
   log, and `dev_sig` against the DR keys, before it offers Confirm** (a relay
   that swaps in its own keys cannot produce `rsig_sig`).
3. *Partner active* (a device of the other slot connected within
   `ACTIVE_WINDOW`): the relay registers the new device only through the
   partner's `rotate` (mode 1 revoking the old device of that slot after a
   freeze, `add` with authority 1, a `grants[]` entry for the new device sealed
   to its verified `kem_pk`). Only a device of the **other** slot can authorize,
   so a partner cannot confirm its own restore. `deny` ends the request (9.5).
4. *Partner not active*: after `RESTORE_WAIT` the new phone completes the
   restore alone (9.6).
5. *Phones enforce too.* A phone accepts an authority-3 `device_add` only if
   **its own previous contact with the relay, by its local clock, was more than
   `ACTIVE_WINDOW` before it first saw the op.** The author's `hlc` is never
   used. "Contact" is any connection **attempt** the phone made while the app was
   in use, successful or not, so a relay that denies service cannot manufacture
   inactivity: if the phone tried to connect within the window it counts itself
   as active, rejects the add, marks the new device untrusted (ignores its ops,
   sends it no grant) and shows "the relay may be blocking you; a recovery key
   was used". While the relay is unreachable the phone shows "cannot reach the
   relay since <date>" and never treats the partner as inactive on that basis. A
   phone that really was unused for the window shows "a recovery key was used on
   <date>" and offers to revoke and rotate.

**9.5 Deny, and a third client with a stolen recovery key.**
*On deny* the denying phone freezes nothing and sends `rotate` mode 2 with
`drop_slots` for the denied slot (the relay deletes that slot's registration,
bundle and rid) and no recovery grant for it, and prompts the slot's owner, on
the owner's own phone, to make a new recovery key (the denying phone cannot: it
lacks `PK_p` and `bk`). **The personal key does not change** (D5, D10): a thief
holding the key has already decrypted `personal_blob`, so the owner's
private-list ciphertext stays readable to the thief if the relay ever leaks it;
the app says so.
*Honest relay, thief with RK:* can download the bundle (learns `CK_current`,
`PK_p`) but has no registered device key, so the relay serves no log; the
partner's active phone sees the request and denies. *Hostile relay plus thief:*
reads everything up to the current epoch silently and can hide the request
(W2), but a live phone rejects its writes (9.4 step 5) and never sends it a later
key unless it is added; the relay can also always delete data.

**9.6 Restore completion (partner not active).**
1. Preconditions, checked by the relay: the request exists and is not denied,
   `RESTORE_WAIT` (72 h) has passed and `RESTORE_TTL` (7 d) has not, and no device
   of the other slot connected within `ACTIVE_WINDOW`. Old phones got notices
   throughout.
2. The new phone sends `complete`: `ts`, `rsig_sig` = SIG_RCOMPLETE (so every
   attempt is bound to a fresh time and one `req_id`), `dev_sig` = SIG_HTTP.
3. The relay verifies both against the registered `rsig_pk` and the DR from the
   request, accepts it once, registers the new device, removes the old device of
   that slot (closing its sockets and deleting its token) and replies
   `{last_counter_of_replaced, epoch = e, head_seq}`.
4. The new phone connects as a normal device and catches up fully (it already
   holds `CK_e` from the recovery grant; older epochs by the chain).
5. It posts, sealed under `CK_e` at epoch `e`: `device_add` (authority 3, DR,
   `req_id`, `rec_sig` = SIG_RADD; the envelope is signed by the new device,
   allowed by rule 3's exception) and `device_revoke` (old device,
   `final_counter` = the returned value, `new_epoch` = `e+1`, the epoch of the
   rotate that follows).
6. It posts `rotate` mode 2 as the remover: `grants[]` for every other active
   device (the partner, using the partner's DR from the roster), `recovery_grants[]`
   for each registered recovery key (including its own slot's), `ops` =
   `epoch_start`.
7. The partner's phone, on its next contact, applies 9.4 step 5 to the
   authority-3 add. If accepted it processes the rotate record normally (6.3). If
   rejected it raises the alert; it stays at epoch `e`, cannot read epoch `e+1`,
   and the partner recovers with its own recovery key, whose grant for `e+1` was
   re-sealed in step 6 (W12).

## 10. Stage map, versions and extension rules

| Stage | In this spec |
| --- | --- |
| 1a | 1 to 5 (no snapshots, recovery, personal class), 6.1 to 6.6 (revoke, freeze, rotate, replacement-join), 8 (QR pairing with mutual QR confirmation), push, quotas, expiry, leave and delete. Whole log kept. |
| 1b | personal-class ops and personal list, 6.7, 7 (snapshots), 9 (recovery, restore, deny) |
| 2 | link pairing: invite link carries only an invite id; both phones send X-Wing public keys and the joiner its ciphertext; a short code `sas` over the whole transcript is shown on both phones and compared by voice before the couple key is released, designed with commit-then-reveal so a key-grinding attacker cannot match it (a code derived only from public keys can be ground offline). Sealed answers: commit (SHA-256 of answers and 32 random bytes) then reveal, as CRITICAL op types. Relay hardening and load test. |

**Versioning.** `v` (envelope) implies the crypto suite; a new suite is a new
`v`. `inner_v` and `qr_v` are separate. The relay forwards ops of any `v` it
knows the header of, so deploy the relay first. `hello.proto` negotiates the
message set; `unsupported_version` carries `min` and `max`.

**Unknown things.** Unknown `v` or `kind`: the phone stops at that relay seq,
keeps the raw bytes, does not advance its cursor past it, shows "update
Buridan", and reprocesses after the update. Unknown `op_type` with CRITICAL
clear: consume the counter, keep the raw op, skip its effect, re-apply after
an update. Unknown `op_type` with CRITICAL set: stop applying that author's
stream at that op and show "update Buridan" (stage 2 sealed answers use this so
stage 1 phones never mis-order them).

## 11. Test vectors and attack mapping

The envelope issue must produce (script from fixed test-only keys and nonces,
committed, reproduced by a second implementation or tool): KDF outputs for each
label; `device_id`, `couple_id`, `FP`; `HDR`, AAD and signature input; a sealed
padded op; HybridSeal with injected randomness (noble accepts `msgRand` for
tests); `jt`, VERIFIER, `sk`, `kn`, `mk`, JOIN_MAC; the welcome; `rid, bk,
rsig_pk, rkem_pk` from a fixed 24-word phrase; a grant, a recovery grant, a
rotate signature. Negative vectors: each header field flipped; wrong AAD or key;
duplicated (device, counter) with identical and with different content; a gap;
swapped `device_id`; cross-couple; stale epoch; S >= L and non-canonical A or R;
non-zero padding; inner field not matching header; unknown `v`; unknown op
type with and without CRITICAL; `vv` ahead of our counter; foreign class-1 op
that cannot be decrypted (must not stall); restore request with swapped keys; a rotate record with a substituted grant; a `kept` personal op after a snapshot (no alarm); a class-0 op with a future epoch.

| Attack (design 8.11 and others) | Rule that defeats it |
| --- | --- |
| Relay swaps device ids | AAD and signature bind `device_id` (3.3 rules 3, 4, 7) |
| Relay replays operations | (device, counter) idempotence, equivocation alarm (3.3 rule 9) |
| Relay drops then reorders | per-author counters, gap buffer (3.3, 3.4) |
| Relay swaps joiner or inviter keys | `inviter_fp`, `joiner_fp`, `mac` (8.2) |
| Photographer plus hostile relay joins first | QR2 match required (8.2 step 3) |
| Relay claims a new device | roster only from signed ops (4, 4.1) |
| Relay swaps keys in a restore | `rsig_sig` checked against registered `rsig_pk` (9.4 step 2) |
| Snapshot missing partner ops | confirmation rules 2 to 4 (7) |
| Third client, stolen recovery key | partner confirmation, relay and phone side (9.4, 9.5) |
| Removed phone keeps reading | rotate, `final_counter` check (6.3, 6.4) |
| Relay hides a rotation | 3.3 rule 6 |
| Relay forges a key grant, or swaps the whole rotate record | SIG_ROTATE under the roster key, then `epoch_start` chain check before use (6.3) |
| Stolen phone stalls its own removal | freeze, then `final_counter` check (6.3) |
| Partner overwrites the other's recovery registration | 0x0004 authority and `pop` (4, 9.3) |
| Relay rollback or data loss | cursor reset, re-upload (3.4) |
| Counter reuse after a restore | device-only keys, catch-up before send (2.1, 3.4) |
| Re-claim of a deleted space | derived `couple_id` (2.1) |

## 12. Out of scope and known limits

- **The relay sees** (design 8.4): that a space exists and has two paired
  devices; connection times and rough data volume (op sizes padded to 256 B,
  counters, timing, key class, epoch); device public keys and ids; push tokens
  and IP addresses; the plain hint and its timing; each device's quiet-hours
  range in UTC minutes; the recovery `rid` and public keys; a leave tombstone
  for `TOMBSTONE_TTL`. It never sees idea names, fields, reactions, decisions,
  history, op types or display names.
- Reactions are hidden by screens only; the partner's phone holds them.
- A malicious future build or an unsigned over-the-air update can read keys
  (design 8.4, 8.10); this spec does not defend against it.
- The hint cannot be verified by the relay; a hostile partner can spend the push
  budget, so the budget caps the damage.
- A partner who copies data off their phone is out of reach.
- Availability is not protected: the relay can stop, delay or drop (3.4).

## Decisions for the owner

D1 to D10 are from the first draft (text updated where a fix changed them);
D11 onwards are new in this revision. Numbers stay stable.

| # | Decision | Options | Recommendation | Plain consequence |
| --- | --- | --- | --- | --- |
| D1 | Also wrap the QR welcome in a hybrid KEM | secret only (design text), secret plus KEM | Both | A leaked photo of an old QR plus recorded relay traffic cannot open the welcome. One extra encrypt call. |
| D2 | Recovery key storage | never stored, or kept for re-display | Never stored; a new key replaces the old | Nobody can pull it from an unlocked phone; losing the paper means making a new one. |
| D3 | Restore when the partner's phone is inactive | 72 h wait and notices, or never without the partner | 72 h wait after 14 days of partner inactivity | A couple who lost both phones can recover alone after three days; a thief with a stolen key and a dead partner phone could too, with notices. |
| D4 | May either partner remove the other's phone | any active device, or only the owner or via recovery | Any active device | A hostile partner can lock the other out first (they can also leave and delete). |
| D5 | Private-list key never rotates in v1 | rotate on replacement, or not | Not rotating | A copied lost phone, or a thief with the recovery key, can read the private-list ciphertext if the relay ever leaks it; rotating needs re-sealing history. The app must say so after a denied restore. |
| D6 | Push budget and quiet hours | as in 5.1, 5.4 | 30 pushes a day, one generic text | The relay learns each phone's quiet range (UTC minutes). Excess hints are dropped. |
| D7 | Pad operations | none, 256 B, 1 KiB | 256 B | Hides exact idea length; about 128 bytes average extra per op. |
| D8 | Keys stay on one device | allow OS backup, or device-only | Device-only | A phone restored from backup must re-pair or use the recovery key. |
| D9 | "Partner has not received your changes" warning | 24 h, never, sooner | 24 h | Exposes a stalled relay or dead phone; may nag on holiday. |
| D10 | After a denied restore | rotate the couple key, drop that recovery key and ask its owner to make a new one (changed from "replace automatically") | As stated | The denying phone cannot make the other partner's new key, so that partner is prompted on their own phone; the private-list key stays exposed (D5). |
| D11 | **Scope change:** replacement-join in stage 1a (reinstall or lost phone, started from the remaining phone by QR, revokes the old phone and starts a new epoch) | build it in 1a, or accept leave-and-recreate in 1a | Build it in 1a | The two real phones can survive a reinstall (dev builds get reinstalled often) without losing the shared list. Moves sections 6.1 to 6.5, `freeze`, `rotate`, ops 0x0002 and 0x0003 from 1b into 1a. **Added 1a attack surface:** key rotation and device removal exist in the first build, so a bug there (a forged grant, a stalled removal, a roster that diverges) can lock the couple out or leak new writes; this is the code reviewers found most defects in. Alternative: leave and recreate in 1a (the couple starts a new space and copies ideas from the read-only copy), with rotation staying in 1b. |
| D12 | **Design change:** the in-person QR pairing gets a mandatory second step, the inviter scanning the joiner's phone (replaces "needs no comparison step") | none (design text), second QR scan, short typed code | Second QR scan | Takes a few more seconds and both cameras; stops a person who photographed the QR plus a hostile relay from becoming the partner. A short code was rejected as weaker because it can be ground offline. |
| D13 | Private-list operations are never compacted | never drop, or owner-confirmed personal snapshot later | Never drop in v1 | They keep using their reserved space for ever (small); the backup of the private list survives snapshots. |
| D14 | The phone keeps the recovery KEM seed (not the key) | keep and self-test, or keep nothing | Keep and self-test | A broken recovery backup is noticed within one key change instead of years later; the seed cannot reveal the phrase. |
| D15 | Retention beyond the design: leave tombstone | 90 days, 30 days, none | 90 days | A partner offline for up to three months still learns the space was ended. The relay keeps about 150 bytes for that time. |
| D16 | QR opens only in the app | in-app scanner only, or also a link that opens the app | In-app scanner only | Scanning with the system camera will not open Buridan, but no other app can intercept the secret. |
| D17 | Removing a phone first freezes it at the relay | freeze up to 10 min (at most 5 a day), or no freeze | Freeze | The removed phone cannot write for up to 10 minutes while the removal is prepared; the other partner sees who froze whom. Without it a still-online stolen phone can stall its own removal. |
| D18 | Private-list size cap | 2 MiB per partner, other values, or share the space cap | 2 MiB per partner, reserved | A full private list shows "private list is full" and cannot be compacted in v1; it can never use up the shared space or be starved by it. |
| D19 | Phone changes per day | 2 key rotations a day, other values | 2 a day | Replacing a phone twice in a day is the most a couple can do; it caps how fast a hostile partner can churn the device list. |

## Self-review notes

First draft, my own pass: inner author copy and equivocation alarm; ignore a
relay's `your_last_counter` unless verified; device-only keys; bundle re-sealing
via the recovery KEM key; snapshot `state_hash`; bad signature versus bad AEAD;
trust only the signed roster. First review round: the C1, C2, I1 to I9 and M1 to
M11 changes listed in the commit history of this file.

Second review round (this pass; none of it has been reviewed yet):
- N1 forged grant: rotate is delivered and verified as a signed record, and
  nothing is sealed under the new key until `epoch_start` opens and chains (6.3).
- N2: welcome carries the full ROSTER and `couple_nonce` (2.2, 8.2).
- N3: no self-revocation; the remaining phone is always the remover (6.1).
- N4: kept personal ops are flagged and handled in rule 9; `PERSONAL_QUOTA` (4, 7).
- N5: freeze with timeout and signed record (6.3). N6: registration authority and
  proof of possession (4, 9.3). I1 rule 9 kept; I5 attempts count as contact (9.4);
  I8 rate limits and roster compaction (4.1).
- Minor: `future_epoch` check, mode 2 ops, SIG_RCOMPLETE with `ts`, one name
  `req_id`, `couple_id` from `couple_nonce`, section 9.6.
- I checked the new layouts by reading them against each other (sizes: DR 1265,
  ROSTER entry 1275, welcome plaintext 2625 with two entries); I ran no new
  script and claim no test-vector bytes.

## Known weak points (for the reviewer)

- W1: a relay that cuts both directions looks like an outage; a withheld final
  suffix shows only through later version vectors.
- W2: stolen recovery key plus hostile relay gives silent read of epochs up to
  the current one, and the request can be hidden.
- W3: revoking a phone does not erase ciphertext it already downloaded.
- W4: personal keys never rotate (D5); a denied restore leaves the private-list
  key exposed.
- W5: pairing relies on the second scan; there is no fallback if a camera is
  broken.
- W6: a hostile partner can revoke the other, churn the roster (2 a day, 32 days
  to the cap before 1b compaction) or fill the shared class-0 quota; only rate
  limits slow it, and the victim can leave.
- W7: space-creation abuse relies on per-IP limits at the edge.
- W8: snapshot rules 3 and 4 depend on a canonical state format from the
  data-model issue; without it confirmation falls back to rules 1, 2 and 5.
- W9: X-Wing in `@noble/post-quantum` 0.7.1 is only size-checked; it must pass
  the draft's known answers before use.
- W10: HLC is author-chosen, so a hostile partner can back-date within limits.
- W11: personal ops are bounded by `PERSONAL_QUOTA` but never compacted.
- W12: the 14-day window and 72 h wait are guesses; a restore completed while
  the partner was away can leave the partner at an older epoch until it
  recovers with its own key (9.6 step 7).
- W13: this document is long; the summary page is self-contained.
- W14: the freeze lets a hostile partner mute the other's phone for 10 minutes,
  5 times a day (visible, signed).
