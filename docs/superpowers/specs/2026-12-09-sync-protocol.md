# Buridan: sync and key protocol (v1)

Date: 2026-12-09. Status: draft for independent review, then owner approval.
Implements design sections 7.8, 7.9, 8.3 to 8.6, 8.11 and 10 of
[the design](2026-12-09-buridan-design.md). Later issues (envelope, relay,
qr-pairing, data model) implement from this file. Where this spec and the
design disagree, the design wins and this file is wrong.

## Summary (read this page first)

Each phone keeps all data locally and writes every change as an **operation**.
An operation is sealed (XChaCha20-Poly1305) under the **couple key**, carries
its author and a per-author counter inside the seal, and is signed (Ed25519)
by the author's **device key** over the ciphertext. The **relay** (a Cloudflare
Durable Object per couple) sees only an outer header, the ciphertext and the
signature. It checks that the signer is a registered device, stores the
operation under a relay sequence number and forwards it. It cannot read,
alter, reattribute, replay or reorder-into-validity anything: phones verify
signature, author, counter chain and epoch themselves and trust only their own
**roster** of devices, which only signed operations can change. The relay can
still withhold or delay (availability) and sees metadata (section 12).

Pairing in person (stage 1a) uses a QR code with a random 256-bit secret.
Everything derived from it is domain separated: a join token the relay can
check by hash, a seal key and a MAC key it never learns. The couple key travels
to the joiner under the secret and also under a hybrid X25519 + ML-KEM-768
encapsulation to the joiner's key, so a later leak of the QR image alone does
not expose it. The inviter confirms the join on screen.

From stage 1b: removing a device starts a new **key epoch**. The remover seals
the new couple key to every remaining device (and to each partner's recovery
key) with the hybrid key agreement and posts it in one atomic `rotate` request.
Old keys stay readable by chaining backwards. A **recovery key** (24 words)
derives a bundle key, a relay-download signing key and a KEM key pair. Snapshots
let the relay drop old operations only after both phones confirm one that
includes everything each holds.

Notation: `||` is concatenation; `b(n)` is n raw bytes; integers are unsigned
big-endian; `LEN32(x)` is a u32 length then x. `L("x")` is the ASCII string
`buridan/v1/x`.

## 1. Primitives, libraries, encoding

| Use | Choice | Library (versions checked 2026-12-09) |
| --- | --- | --- |
| AEAD | XChaCha20-Poly1305: key 32, nonce 24 random, tag 16 | `@noble/ciphers` 2.5.0 |
| Signatures | Ed25519 (RFC 8032), verify with `zip215: false` (strict, rejects non-canonical S) | `@noble/curves` 2.5.0 |
| Hybrid KEM | X-Wing (`ml_kem768_x25519`; ML-KEM-768 + X25519 with the draft's SHA3-256 combiner). Sizes seen in a test run: public key 1216, ciphertext 1120, shared secret 32, seed 32 | `@noble/post-quantum` 0.8.0 |
| KDF | HKDF-SHA-256. `KDF(ikm, salt, label, ctx, n) = HKDF(ikm, salt, info = L(label) \|\| 0x00 \|\| ctx, n)`. Every use has its own label (table in 2) | `@noble/hashes` 2.5.0 |
| Hash, MAC | SHA-256, HMAC-SHA-256 | `@noble/hashes` |
| Phrase encoding | BIP39 English, 24 words (a wordlist, not a primitive) | `@scure/bip39` 2.4.0 |

**Randomness.** All keys, secrets and nonces come from the platform CSPRNG
(`crypto.getRandomValues` through the RN polyfill). If it is unavailable the
app must refuse to seal (fail closed).

**Nonce collisions.** Random 192-bit nonces under one key collide with
probability about n^2 / 2^193. At the cap below (2^24 messages per key) that is
about 2^-145. Rules: a device never seals more than `MAX_SEALS_PER_KEY = 2^24`
under one key (it prompts rotation first; the 25 MB quota keeps real use far
below, about 2^17 stored operations); a receiver ignores a repeated
(device, counter) so a replayed envelope never reuses a nonce for a new
plaintext; nonces are never derived from counters or time.

**HybridSeal(recipient_kem_pk, extra, aad, pt)**: `(kct, ss) = XWing.encaps(pk)`;
`key = KDF(ss || extra, "", "hseal", SHA-256(aad), 32)`; random 24-byte nonce;
output `kct(1120) || nonce(24) || AEAD(key, nonce, aad, pt)`. `extra` is empty
for key grants and the pairing secret key `sk` for the QR welcome (4.2).

**Encoding.** Everything signed or authenticated is a fixed binary layout
(fields in the order listed, big-endian, variable parts length-prefixed, no
optional fields, new fields only by a version bump). Reason: there is exactly
one byte string per message, so no canonicalisation or parser-differential bugs,
and no extra library. Relay control messages are JSON for convenience (bytes as
unpadded base64url) but **signed bytes are always rebuilt from the decoded
fields, never taken from the JSON text.** Signature input is always
`L("sig/<purpose>") || 0x00 || body`, so a signature for one purpose cannot be
reused for another.

## 2. Identifiers and keys

| Name | Size, how made | Lives | Sent to relay? |
| --- | --- | --- | --- |
| `couple_id` | b(16) random, by the creating phone | Keychain/Keystore, local DB | Yes (address of the space) |
| Device signing key `sign` | Ed25519, generated on first launch | Keychain/Keystore, device-only, never exported | Public key only |
| Device KEM key `kem` | X-Wing key pair, generated on first launch | same | Public key only |
| `device_id` | `SHA-256(L("device-id") \|\| sign_pk)[0..16]` (always re-derived and checked) | derived | Yes |
| Couple key `CK_e` | b(32) random per epoch `e` (from 1), by the creator at space creation and by the remover on rotation | Keychain/Keystore; earlier epochs kept | Never in the clear |
| Personal key `PK_p` | b(32) random per partner, epoch fixed at 1 in v1 | Keychain/Keystore on that partner's phone; recovery bundle | Never in the clear |
| Recovery key `RK` | b(32) random per partner, generated on the phone | Shown once, not stored on the phone (D2) | Never; only derived public values |
| Bundle key `bk` | derived from RK (section 9) | Keychain/Keystore on that partner's phones | Never |
| Pairing secret `s` | b(32) random per invite | QR image only; zeroed after use | Never; only a derived verifier |

All keys are stored with "this device only, no backup" accessibility
(iOS `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, Android Keystore not backed up), so an
OS backup restored to a new phone has no keys and cannot reuse counters (D8).
A device's **slot** is 0 (creator) or 1 (joiner); stage 1 allows one active
device per slot. `epoch` is a u32 starting at 1. Personal-class operations use
epoch 1 until a later version rotates personal keys (weak point W4).

KDF labels (all HKDF-SHA-256, `L(x)` prefix implied): `hseal`, `pair-join`,
`pair-seal`, `pair-mac`, `rec-prk`, `rec-rid`, `rec-bundle`, `rec-auth`,
`rec-kem`, `sas` (stage 2). Signature purposes: `op`, `snap`, `ws-auth`,
`http-auth`, `create`, `invite`, `welcome`, `grant`, `rotate`, `leave`,
`snap-confirm`, `push`, `recovery-reg`, `recovery-fetch`, `restore`.

## 3. The envelope

### 3.1 Wire layout (kind 0x01 operation)

```
header (47 bytes, relay-visible, authenticated as AAD):
  v         u8    envelope version, 1
  kind      u8    0x01 op, 0x02 snapshot, (0x03 reserved)
  couple_id b(16)
  key_class u8    0 couple key, 1 personal key
  epoch     u32   epoch of the key that sealed it
  device_id b(16) author
  counter   u64   author's counter, first op is 1
body:
  nonce     b(24) random
  ct        LEN32(AEAD(key, nonce, AAD, inner || zero padding))
  sig       b(64) Ed25519 over L("sig/op") || 0x00 || header || nonce || ct
AAD = L("op-aad") || 0x00 || header
```

The relay sees: version, kind, couple, key class, epoch, author, counter,
ciphertext length (padded to `PAD_BLOCK` = 256 bytes) and timing. It never sees
the operation type, payload, HLC or version vector.

### 3.2 Sealed inner plaintext (author binding inside the seal)

```
inner_v     u8    1
couple_id   b(16)  must equal header
device_id   b(16)  must equal header (author)
counter     u64    must equal header
epoch       u32    must equal header
hlc         u64    (unix ms << 16) | logical; set by the author
op_type     u16
flags       u8     bit0 CRITICAL (section 10); others 0
vv_count    u8     0 to MAX_DEVICES
vv          vv_count x ( device_id b(16) || counter u64 )   author's applied version vector
payload_len u32 ; payload bytes (opaque; data-model issue defines contents)
zero padding to a multiple of PAD_BLOCK (receiver rejects non-zero padding)
```

Why both AAD and an inner copy: AAD stops relay tampering with the header; the
inner copy and the signature over the ciphertext stop a member (or a buggy
client) from re-signing another device's ciphertext as its own, and let a
phone verify an operation it cannot decrypt (personal-class ops from the
partner) without trusting the relay.

### 3.3 Receiver rules (every phone, in this order; any failure rejects the item)

1. `v`, `kind` known, else section 10 (unknown version: stop and keep raw).
2. `couple_id` equals ours.
3. `device_id` is in our roster, `device_id == derive(roster sign_pk)`, and the
   device is active, or revoked with `counter <= final_counter` (6.4).
4. Verify `sig` strictly. A bad signature means the item is not from that
   device (relay junk): drop it and do **not** advance that device's counter.
5. Epoch key known? If not, hold the item (waiting for a grant).
6. AEAD-open with the AAD above. Failure with a valid signature means the
   author signed garbage (buggy or hostile client): consume the counter, apply
   nothing, raise a local integrity notice.
7. Inner fields equal header fields; padding all zero; `hlc` not more than
   `HLC_MAX_FUTURE` (24 h) ahead of local time (else clamp for clock purposes
   and flag the op).
8. Counter: let `applied[d]` be the highest counter applied for device `d`.
   `counter <= applied[d]`: duplicate. Same ciphertext hash, ignore; different
   content, **equivocation alarm** (stop applying that device, show an
   integrity notice). `counter == applied[d]+1`: apply. `counter > applied[d]+1`:
   **gap**: buffer (up to `MAX_PENDING` = 500), re-request from the last
   contiguous relay sequence, and apply nothing from that device beyond the gap.
   If the gap remains after `GAP_TIMEOUT` = 60 s connected, show "sync problem".
9. Our own entry in `vv` must be `<=` our highest sent counter (else reject).
10. Type known? Else section 10. Otherwise apply, idempotent by (device, counter).

### 3.4 Counters, replay, withholding

- Each device keeps one counter across both key classes. It persists the next
  counter **before** sending (outbox written first). On connect it catches up
  to the relay head before sending, and sets
  `next = max(local, highest own counter it has seen verified in the log) + 1`.
  A relay that reports a higher `your_last_counter` is ignored unless those
  operations verify under our own key (so a lying relay cannot create a gap).
- **Replay** (same op again, any seq): rejected by rule 8. **Cross-couple or
  cross-epoch substitution:** `couple_id`/`epoch` are in AAD and signature, and
  the keys differ. **Reattribution or swapped device id:** AAD plus signature
  bind the author; changing it fails AEAD and signature. **Drop then reorder:**
  per-author counters mean a later op never applies before an earlier one;
  across authors the order is the data model's HLC rule, never relay order.
- **Withheld operations:** a hole is a gap (rule 8). A withheld *suffix* is
  visible only through the version vectors in the partner's later operations:
  if the partner's newest op shows `vv[me] < c` for an op of mine sent
  `ACK_STALL` = 24 h ago, the app shows "your partner has not received your
  latest changes". A relay that cuts both directions looks like an outage and
  cannot be told apart (W1).
- **Relay sequence number `seq`** (u64, per couple, assigned on accept) proves
  only the relay's arrival order and is the catch-up cursor. It does not prove
  authenticity, completeness, causal order or that anyone received anything.
  Phones never use it for merge order. If `head_seq < cursor` the relay was
  rolled back: re-upload any local operation the relay lacks (idempotent by
  (device, counter)) and reset the cursor.

### 3.5 Other envelope kinds

Snapshot (kind 0x02): header as above with `counter = 0`; body
`snap_id b(16) || cover_seq u64 || nonce || LEN32(ct) || sig`, signature
purpose `snap`, AAD `L("snap-aad") || header || snap_id || cover_seq`.
Key grant (HybridSeal, 6.2) and welcome (4.2) have their own layouts below.

## 4. The operation log

**Protocol-level operation types** (u16; payload opaque except the system range):

| Range | Meaning | Stage |
| --- | --- | --- |
| 0x0001 `device_add` | `slot u8, device_id, sign_pk, kem_pk, authority u8 (1 other-slot device, 2 self-handover, 3 recovery key), [rec_sig b(64) when 3], request_id` | 1a |
| 0x0002 `device_revoke` | `device_id, final_counter u64, new_epoch u32` | 1b |
| 0x0003 `epoch_start` | `new_epoch u32, prev_key b(32)` (the previous couple key, sealed under the new one: the backward chain) | 1b |
| 0x0004 `recovery_register` | `slot u8, rid b(16), rsig_pk b(32), rkem_pk b(1216)` | 1b |
| 0x0005 `leave` | empty (also sent as the signed tombstone, 5.3) | 1a |
| 0x0100 to 0x7FFF | data-model operations | 1a on |
| 0x8000 to 0xFFFF | reserved (stage 2 commit and reveal use CRITICAL) | 2 |

**Ordering and idempotence.** Effects must be commutative across authors
(data-model issue) and applied in counter order within an author. The same
(device, counter) applies once. The roster and recovery registrations are state
derived only from 0x0001 to 0x0004 operations that pass the authority rules
(4.1, 6.1, 9.4); a phone ignores any other claim, including the relay's own
device list, which is advisory only.

**4.1 Roster rules.** Max `MAX_DEVICES` = 4 entries; stage 1 allows one active
device per slot. `device_add` is valid only if authorised by: (1) an active
device of the other slot, (2) the replaced device itself with a simultaneous
`device_revoke`, or (3) the slot's recovery key under the conditions in 9.4.
`device_revoke` is valid from any active device other than the target, or from
the target itself. `device_id` must equal the derivation from `sign_pk`.

**Limits (named, starting values).**

| Name | Value | Meaning |
| --- | --- | --- |
| `ENV_MAX` | 20480 B | whole envelope; payload at most 16 KiB |
| `PAD_BLOCK` | 256 B | plaintext padding unit |
| `OPS_BURST` / `OPS_REFILL` | 300 / 2 per s | token bucket per device |
| `OPS_PER_DAY` | 5000 | per space (protects the free daily write limit) |
| `SPACE_QUOTA` | 25 MiB | per paired space (design 8.5) |
| `UNPAIRED_QUOTA` / `UNPAIRED_TTL` | 1 MiB, 500 ops / 24 h | space with one device, no join yet |
| `MAX_PENDING` | 500 | buffered out-of-order ops per device |
| `CATCHUP_BATCH` | 200 ops or 1 MiB | per `ops` message |
| `CREATE_PER_IP_HOUR` | 10 | space creations per IP |

**Catch-up.** After `ready`, the relay streams every op with `seq > since` in
order, then `caught_up`. If `since` is older than the compaction point the
reply is `need_snapshot` (1b); the phone downloads the snapshot, restores it,
then resumes from its `cover_seq`. Stage 1a never compacts (design 8.5). A
phone keeps its full local operation log, so it can re-upload after relay loss.

## 5. Relay messages

All authenticated calls are bound to a registered device key. Errors use one
shape: `{"error": code, "retry_after_ms"?: n, "min"?: n, "max"?: n}`.
Codes: `bad_request`, `unauthenticated`, `forbidden`, `not_found`, `exists`,
`gone`, `expired`, `used`, `rate_limited`, `quota_full`, `too_large`,
`counter_gap` (with `expected`), `stale_epoch`, `epoch_conflict`, `revoked`,
`unsupported_version`, `not_confirmed`. A repeated accepted op returns
`ack` with its original `seq` (idempotent).

### 5.1 WebSocket `wss://<relay>/v1/spaces/{couple_id}/ws` (JSON text frames)

Handshake (device authentication, no passwords or accounts):

1. Relay to phone: `{"t":"challenge","nonce":b(32),"time":ms,"proto_min":1,"proto_max":1}`.
2. Phone to relay: `{"t":"hello","device_id","proto":1,"since":seq,"sig"}` where
   `sig` is over `L("sig/ws-auth") || 0x00 || couple_id || origin(LEN16 bytes of the relay host) || nonce || device_id || proto u8 || since u64`.
3. Relay verifies against the registered key and answers
   `{"t":"ready","head_seq","your_last_counter","epoch","min_epoch","expires_at","devices":[{device_id,slot,status}],"partner_online":bool,"grant"?:b64,"restore"?:{...}}`
   or an error and close. `devices` and `partner_online` are advisory.

| Direction, `t` | Fields | Reply or effect |
| --- | --- | --- |
| phone: `put` | `id`, `env` (b64 envelope) | `ack {id, seq}` or `nack {id, code}`. Relay checks: header parse, signer registered and active, signature, `epoch >= min_epoch` for key class 0 else `stale_epoch`, `counter == last+1` else `counter_gap`, size, rate, quota. It stores and then broadcasts. |
| relay: `ops` | `items:[{seq, env}]` | catch-up and live; includes own ops |
| relay: `caught_up` | `head_seq` | end of catch-up |
| relay: `need_snapshot` | `snap_id`, `cover_seq` | 1b |
| phone: `hint` | none | Plain "partner's move" hint (design 8.6). Relay forwards `{"t":"hint","ts"}` to the other device if connected, else sends one generic push. Fixed text "Your move in Buridan", no payload. Limits: `HINT_MIN_INTERVAL` 5 s per device, `PUSH_BUDGET` 30 pushes per 24 h per space; excess is dropped silently. |
| relay: `hint` | `ts` | |
| relay: `epoch` | `epoch`, `grant`? | a rotation happened (1b) |
| relay: `snap_available` | `snap_id, bytes, cover_seq, uploader` | 1b |
| phone: `snap_confirm` | `snap_id`, `sig` | 1b, `snap_ack` |
| relay: `join_request` | `join_id, device_id, sign_pk, kem_pk, name_ct, mac` | inviter only (4.2) |
| relay: `restore_request` | `req_id, slot, new device keys, created_at` | partner and old phone (9.4) |
| relay: `space_deleted` | `deleted_at` | then close |
| both: text `ping`/`pong` | | auto-response so a hibernated socket stays free |

A phone that is offline simply reconnects with its `since`; there is no
server-side per-device state besides the registered key.

### 5.2 HTTP `https://<relay>/v1`

Authenticated calls carry `Authorization: Buridan device=<id>, ts=<ms>, sig=<b64>`;
`sig` is over `L("sig/http-auth") || 0x00 || LEN16(method) || LEN16(path) || ts u64 || SHA-256(body)`.
The relay accepts `|ts - now| <= 300 s`. Calls marked "idempotent" need no nonce.

| Request | Auth | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| `POST /spaces` | self-signed by new key (`sig/create` over `couple_id, device_id, sign_pk, kem_pk, ts`) | `couple_id, device{...}, proto` | 201 `{limits, unpaired_expires_at}` | `exists`, `rate_limited`, `bad_request` |
| `PUT /spaces/{c}/invite` | device | `verifier b(32)`, `expires_at` | 200 `{expires_at}` (replaces any older invite) | `forbidden`, `quota_full` if already paired (2 slots filled) |
| `POST /spaces/{c}/joins` | join token `jt` in body | `jt, device_id, sign_pk, kem_pk, name_ct, mac` | 202 `{join_id}` | `not_found`, `expired`, `used`, `rate_limited` (5 wrong tokens burn the invite) |
| `GET /spaces/{c}/joins/{j}` | `jt` in header | none | 200 `{status: pending, approved, rejected, expired}`; if approved `{welcome, roster_add}`; relay deletes the welcome after the joiner's `DELETE` of it | `not_found` |
| `POST /spaces/{c}/joins/{j}/decision` | inviter device | `{approve:bool, welcome?, roster_add?}` (`roster_add` = the signed 0x0001 envelope) | 200; on approve the relay registers the joiner, marks the space paired, lifts the unpaired quota | `forbidden`, `expired` |
| `PUT /spaces/{c}/devices/me/push` | device | `{platform: ios or android, token, quiet: {start_min, end_min, utc_offset_min}} \| null` (see 5.4) | 200; idempotent | `bad_request` |
| `DELETE /spaces/{c}` (leave) | device, plus `leave_sig` over `L("sig/leave") \|\| couple_id \|\| deleted_at` in body | `{deleted_at, leave_sig}` | 200 `{}`; deletes space, ops, snapshots, bundles, grants, push tokens, invite; keeps a tombstone `TOMBSTONE_TTL` = 90 days | `forbidden` |
| `GET /spaces/{c}/tombstone` | none (couple_id is unguessable) | | 200 `{deleted_at, device_id, leave_sig}` | `not_found` |
| `PUT /spaces/{c}/snapshots/{snap}/chunks/{i}`, `POST .../finalize` | device | chunk at most 1 MiB, `SNAPSHOT_MAX` 8 MiB total; finalize `{chunks, bytes, sha256, cover_seq}` | 200 | `too_large`, `quota_full` |
| `GET /spaces/{c}/snapshots/latest` | device | | 200 stream | `not_found` |
| `POST /spaces/{c}/rotate` | device | 6.3 | 200 `{epoch, seqs}` | `epoch_conflict`, `forbidden`, `bad_request` |
| `PUT /spaces/{c}/recovery/{slot}` | device | `{rid, rsig_pk, rkem_pk, recovery_grant, personal_blob, epoch}` | 200 | `forbidden` |
| `POST /recovery/{rid}/challenge` | none | | 200 `{nonce}` | `rate_limited` (5 failures per hour per rid) |
| `POST /recovery/{rid}/fetch` | `rsig` signature over `L("sig/recovery-fetch") \|\| rid \|\| nonce` | `{nonce, sig}` | 200 `{couple_id, epoch, recovery_grant, personal_blob, partner_active:bool}` | `unauthenticated`, `not_found` |
| `POST /recovery/{rid}/restore` | `rsig` signature (`sig/restore`) plus the new device's own signature | `{req_id, sign_pk, kem_pk, name_ct}` | 202 `{req_id, earliest_unconfirmed_at}` | `rate_limited`, `exists` |
| `POST /spaces/{c}/restores/{req}/deny` | device | | 200; request is dead | `not_found` |

Also: **space creation** is the first row (the creator is slot 0, the space is
unpaired); **expiry**: an unpaired space is deleted after `UNPAIRED_TTL`
(the phone recreates it with the same `couple_id` and re-uploads its local log);
a paired space with no device activity for `INACTIVITY_TTL` = 12 months is
deleted, with `expires_at` in `ready` driving the in-app warning from month 11;
**couple deletion on leave** is the `DELETE` row. A phone that gets
`unknown space` for a couple it was paired in, and finds no tombstone, treats it
as relay data loss (offers to recreate from its local copy), not as a leave.

### 5.3 Leave

Leaver sends `DELETE`; partner's phone, on `space_deleted` or on finding the
tombstone, verifies `leave_sig` against its own roster, then turns its copy
read-only and removes the leaver's reactions and private answers per design 7.9.
An unverifiable tombstone is shown as "the relay says the space was ended" and
the copy is kept read-only.

### 5.4 Push token and quiet hours

`quiet` is only `start_min` and `end_min` (minute of day, local) and
`utc_offset_min`; the phone re-sends it when its zone offset changes. The relay
holds a push inside the range, keeps one pending flag per device and sends a
single generic push at the end of the range. A live WebSocket always receives
the hint immediately. The relay deletes a token after the Expo receipt reports
`DeviceNotRegistered`.

## 6. Key epochs, revocation and rotation (stage 1b)

**6.1 Who may revoke.** Any active device may revoke any other device (a
partner's lost phone, or your own replaced one), or itself. This also lets an
adversarial partner lock the other out; that is equivalent to their power to
leave and delete (D4, W6).

**6.2 Key grant.** For each remaining active device `d`:
`grant_d = HybridSeal(kem_pk_d, "", aad, CK_new || new_epoch u32)` with
`aad = L("grant") || couple_id || new_epoch u32 || remover_id || d` and a
signature by the remover (`sig/grant` over the blob and aad). `kem_pk_d` comes
from our roster (a signed `device_add`), never from the relay. Recovery grants
are the same toward each registered `rkem_pk`.

**6.3 `POST /rotate` (atomic).** Fields: `expect_epoch = e`, `new_epoch = e+1`,
`revoke_device_id`, `final_counter` (highest contiguous counter of the revoked
device the remover has applied), `grants[]` (every remaining device, plus the
new device when this is a restore), `recovery_grants[]` (one per registered
recovery key; the relay refuses the request if any is missing, so bundles are
re-sealed on **every** rotation), `ops[]` (two envelopes sealed under `CK_{e+1}`
by the remover: `device_revoke` then `epoch_start` carrying `CK_e`),
`add_device?` (a signed `device_add` for a replacement), and the remover's
signature over all of it (`sig/rotate`). The relay, in one transaction: checks
`expect_epoch == epoch` (else `epoch_conflict`; first writer wins, a concurrent
rival is simply locked out), removes the device (closes its sockets, deletes its
push token), sets `epoch = min_epoch = e+1`, stores the grants and recovery
grants, appends the two ops. Afterwards class-0 ops with `epoch < min_epoch`
are `stale_epoch`. A remaining phone that was offline fetches its grant in
`ready`, verifies the remover's signature against its roster, decapsulates,
checks the epoch, re-seals any unsent outbox items under the new key (same
counters) and checks the `epoch_start` chain value equals its `CK_e`. Mismatch
raises an alert and keeps the old state.

**6.4 What old phones can read.** Everything they held locally and anything
sealed at epochs `<= e` they could already fetch. After removal the relay
refuses them, and they hold no later key. Operations from a revoked device with
`counter > final_counter` are rejected by phones even if a hostile relay
supplies them. If a revoked device was copied, ciphertext of epochs `<= e` from
any relay leak stays readable to it (weak point W3).

**6.5 History.** A phone (and every snapshot's `keyring`) keeps all earlier
couple keys; a new or recovered phone holds only `CK_current` and reads older
epochs by walking the `epoch_start` chain backwards.

## 7. Snapshots both phones confirm (stage 1b)

Snapshot = kind 0x02 envelope sealed under `CK_current`. Plaintext:
`fmt u16 (data-model id) || vv (list of device_id, counter) || roster (all
0x0001 to 0x0004 state incl. final_counters and recovery registrations) ||
keyring (list of epoch, CK) || state_hash b(32) || state_blob`. `state_hash`
is SHA-256 of the data model's canonical state at `vv` (data-model issue must
define it). `cover_seq` is the highest relay sequence the uploader had applied.

**Confirmation rule.** A phone sends `snap_confirm` only if all hold: it has
applied every relay op with `seq <= cover_seq`; for every device `d`,
`snap.vv[d] >= applied[d]` (the snapshot includes everything this phone holds,
including its own ops); it **replays its own log up to `vv` and gets the same
`state_hash`** (so a lying `vv` in a hostile or buggy snapshot is caught); and
the uploader is an active roster device. The relay drops ops with
`seq <= cover_seq` only when every active device has an accepted
`snap_confirm` for that `snap_id` (the uploader's upload counts for itself);
a rotation or a newer snapshot cancels pending confirmations. A snapshot
missing the partner's ops fails that partner's check, so it is never confirmed
and nothing is dropped. Phones keep their own full logs until their next
confirmed snapshot, then may compact locally. Failure case: a partner who never
confirms blocks compaction only (space growth is bounded by `SPACE_QUOTA`, then
`quota_full`; the app prompts to confirm).

## 8. QR pairing in person (stage 1a)

**8.1 Payload.** Binary, then base64url in `buridan://pair?p=...` (the OS may
open it, the app also scans raw): `qr_v u8 = 1 || relay_id u8 (0 = production,
others dev) || couple_id b(16) || s b(32)` (50 bytes). Stage 2 uses a different
`qr_v`/link form; v1 apps reject unknown `qr_v` with "update the app".

**8.2 Flow.** The inviter already has an unpaired space. With the secret `s`
(random 256 bits, per invite, never sent to the relay):

```
jt   = KDF(s, "", "pair-join", couple_id, 32)     join token
sk   = KDF(s, "", "pair-seal", couple_id, 32)     seal key (relay never learns)
mk   = KDF(s, "", "pair-mac",  couple_id, 32)     MAC key  (relay never learns)
verifier = SHA-256(L("pair-verifier") || jt)      the only value the relay stores
```

1. Inviter: `PUT invite {verifier, expires_at = now + INVITE_TTL}` (INVITE_TTL = 10 min,
   one active invite) and shows the QR.
2. Joiner scans, makes its own sign and KEM keys, sends `POST joins` with `jt`
   (relay checks the hash against `verifier`, single use, not expired), its
   public keys, `name_ct = AEAD(sk, nonce, aad, display name)` and
   `mac = HMAC(mk, L("join-mac") || couple_id || device_id || sign_pk || kem_pk || name_ct)`.
   So the relay never sees the joiner's name, cannot forge or alter the keys
   (it lacks `mk`), and learns nothing useful from `jt` (HKDF is one way).
3. Inviter's phone gets `join_request`, verifies `mac`, decrypts the name and
   shows "Pair with <name>?" with the new device short id. Nothing is released
   before the inviter taps Confirm (inviter-side confirmation).
4. On confirm the inviter builds `welcome = HybridSeal(joiner kem_pk, extra = sk,
   aad = L("welcome") || couple_id || inviter id || joiner id,
   CK_1 || epoch(1) || inviter {device_id, sign_pk, kem_pk, slot} || relay cursor)`
   signed by the inviter, and a signed `device_add` (authority 1) for the
   joiner. It sends both in `decision`. The relay registers the joiner and
   deletes the welcome after the joiner collects it.
5. Joiner decrypts (needs `sk` and its KEM secret key), verifies the inviter's
   signature, installs `CK_1` and the roster, zeroes `s`, then syncs. The
   inviter zeroes `s` when the decision is sent.

**8.3 Why no comparison code in person.** Assumptions: the QR is shown on the
inviter's screen and scanned by the partner in person (an optical channel the
relay is not on), `s` never travels through the relay, and the QR expires in 10
minutes and is single use. Authenticity of the keys then comes from `s`: only
a holder of `s` can produce a valid `mac` or a welcome the joiner accepts, and
only the intended joiner can open it. It is symmetric at its core, so it
survives a future quantum computer; the added KEM layer means a later leak of
the QR image plus recorded relay traffic still needs the joiner's secret keys
(D1).

**8.4 An attacker who sees the QR.** Cannot: read it from relay traffic (the
relay never gets `s`), forge a welcome to the partner, or join after the real
join (single use). Can, within 10 minutes: scan it first and send a join
request. Defence: the inviter sees a join request they did not expect (their
partner's phone shows "invite already used") and taps Decline, which burns the
invite. If the inviter confirms the wrong device the attacker is a full member
(human error, W5). An attacker who also controls the relay still cannot
decrypt the welcome without the joiner's KEM key, but can win a race for the
join, so the confirmation is the actual control.

## 9. Recovery key and bundle (stage 1b)

**9.1 Key and encoding.** `RK` = 32 random bytes per partner, generated on the
phone. Shown as 24 BIP39 words (printable) and as a UTF-8 file
`BURIDAN-RECOVERY-V1\n<24 words>\n`. It is not stored on the phone (D2); making
a new one invalidates the old. No password stretching is needed because the key
is 256 random bits.

**9.2 Derivation.** `prk = HKDF-Extract(salt = L("rec-prk"), RK)`, then
`rid` (16, label `rec-rid`, public lookup handle), `bk` (32, `rec-bundle`),
`rsig` (Ed25519 seed 32, `rec-auth`) and `rkem` (X-Wing seed 32, `rec-kem`).
The relay stores `rid`, `rsig_pk`, `rkem_pk` only. `rsig` gates the download by
challenge-response (5.2); nothing secret crosses the wire. Confidentiality does
not rest on the gate: the bundle is encrypted to `rkem_pk` and under `bk`.

**9.3 Bundle (per partner slot) at the relay and the log.**
`recovery_grant = HybridSeal(rkem_pk, "", aad, CK_current || epoch)`, re-made by
whoever rotates (6.3); `personal_blob = AEAD(bk, nonce,
aad = L("bundle") || couple_id || slot || rid, PK ring (epoch, key))`, changed
only by that partner's phone. The recovering phone gets `CK_current`, reads
older epochs by the chain (6.5), and gets `PK_p`. A 0x0004 `recovery_register`
operation in the log lets the other partner's phone know `rsig_pk` for 9.4.

**9.4 Restore on a new phone and the partner-confirmation rule.**
The new phone fetches the bundle (9.2), makes new device keys, and posts
`restore`. The relay notifies the partner's active devices and the replaced
phone (`restore_request`, shown on screen). Rule, as enforced:

- *Partner active* (a device of the other slot connected within
  `ACTIVE_WINDOW` = 14 days): the relay refuses to register the new device until
  the partner's device sends a `rotate` that contains `add_device` (authority 1)
  and revokes the old device. `deny` ends the request, and the denying phone
  also rotates keys and replaces that recovery key.
- *Partner not active*: the new phone may complete after `RESTORE_WAIT` = 72 h
  using authority 3 (`rec_sig` by `rsig` over the `device_add`). The old phones
  get notices during the wait; when the partner's phone next connects it shows
  "A recovery key was used on <date>" and offers to revoke and rotate.
- *Phones enforce too:* a phone treats an authority-3 `device_add` as valid only
  if it was not online and active at the time (it cannot have missed a live
  request); otherwise it marks the new device untrusted, ignores its ops and
  sends no grant to it. So a hostile relay cannot talk a live phone into
  accepting a device the user never confirmed.

**9.5 Third client with a stolen recovery key.** Honest relay: can download the
bundle (it has `RK`) and so learns `CK_current` and `PK_p`, but cannot fetch
the log (no registered device key), so it reads nothing; the partner's active
phone sees the request and denies; after a deny the phones rotate and replace
the recovery key, making the stolen key's keys useless for new data. Hostile
relay plus stolen key: reads everything up to the current epoch silently and
can hide the request, but cannot have its writes accepted by a live phone
(9.4) and does not get later epochs unless it is added (W2). The relay can
also always delete the data.

## 10. Stage map, versions and extension rules

| Stage | In this spec |
| --- | --- |
| 1a | sections 1 to 5 (without snapshots, rotate, recovery), 8 (QR pairing), 4 `device_add`, `leave`, push, quotas, expiry, leave and delete. Key epoch field present, always 1. Whole log kept. |
| 1b | personal-class ops, 6 (revocation and rotation, phone replacement), 7 (snapshots), 9 (recovery) |
| 2 | link pairing: invite link carries only an invite id; both phones send X-Wing public keys, the joining side also sends its ciphertext, and a 6-digit short code `sas = KDF(transcript_hash, "", "sas", ...)` is shown on both and compared by voice before the couple key is released (design 8.4). Sealed answers: commit (SHA-256 of answers plus 32 random bytes) then reveal, as CRITICAL op types. Relay hardening and load test. |

**Versioning.** `v` (envelope) implies the full crypto suite; a new suite is a
new `v`. `inner_v` and the QR `qr_v` are separate. The relay forwards any `v`
it is told it may (it checks only the header of versions it knows, so deploy the
relay first). `hello.proto` negotiates the message set; `unsupported_version`
carries `min` and `max`.

**Unknown things.** Unknown `v` or `kind`: the phone stops at that relay seq,
keeps the raw bytes, does not advance its cursor past it, and shows "update
Buridan"; nothing is lost and it re-processes after the update. Unknown `op_type`
with CRITICAL clear: consume the counter, keep the raw op in the local log,
skip its effect, re-apply after an update. Unknown `op_type` with CRITICAL set:
stop applying that author's stream at that op and show "update Buridan"
(used by stage 2 sealed answers, so stage 1 phones never mis-order them).

## 11. Test vectors and attack mapping

The envelope issue must produce (generated by a script from fixed test-only
keys and nonces, committed, and reproduced by a second implementation or tool):
KDF outputs for each label; `device_id` from a public key; header bytes, AAD
and signature input; a sealed and padded op; HybridSeal with injected
randomness (noble accepts `msgRand` for tests); `jt`, `verifier`, `sk`, `mk`,
`mac`; the welcome; the `rid, bk, rsig_pk, rkem_pk` from a fixed 24-word phrase;
a grant and a recovery grant. Negative vectors: each header field flipped,
wrong AAD, wrong key, duplicated (device, counter) with identical and different
content, a counter gap, swapped `device_id`, cross-couple, stale epoch,
non-canonical signature, non-zero padding, `inner` field not matching header,
unknown `v`, unknown op type with and without CRITICAL, `vv` ahead of our own
counter.

| Design 8.11 attack | Rule that defeats it |
| --- | --- |
| Relay swaps device ids | AAD and signature bind `device_id` (3.1, 3.3 rules 3 to 6) |
| Relay replays operations | (device, counter) idempotence, equivocation alarm (3.3 rule 8) |
| Relay drops then reorders | per-author counters, gap buffer (3.3, 3.4) |
| Relay swaps joiner keys | `mac` under `mk` (8.2) |
| Relay claims a new device | roster only from signed ops (4, 4.1) |
| Snapshot missing partner ops | confirmation rule with `vv` and `state_hash` (7) |
| Third client, stolen recovery key | partner confirmation, relay and phone side (9.4, 9.5) |
| Removed phone keeps reading | rotate, grants only to remaining devices, `final_counter` (6) |
| Replay after rollback, relay data loss | cursor reset, re-upload (3.4) |
| Counter reuse after a restore | device-only keys, catch-up before send (2, 3.4) |

## 12. Out of scope and known limits

- **The relay sees** (matches design 8.4): that a space exists and has two
  paired devices; connection times and rough data volume (op sizes padded to
  256 B, counters, timing, key class, epoch); device public keys and ids; push
  tokens and IP addresses; the plain hint and its timing; each device's quiet
  hours (start, end, UTC offset); the recovery `rid` and public keys. It never
  sees idea names, fields, reactions, decisions, history, op types or display
  names.
- Reactions are hidden by screens only; the partner's phone holds them.
- A malicious future build of the app or an unsigned over-the-air update can
  read keys (design 8.4, 8.10). This spec does not defend against it.
- The hint cannot be verified by the relay; a hostile partner can spend the
  push budget, so the budget caps the damage.
- No forward secrecy for stored data per epoch beyond rotation, no protection
  against a partner who copies the data.
- Availability is not protected: the relay can stop, delay or drop (3.4).

## Decisions for the owner

| # | Decision | Options | Recommendation | Plain consequence |
| --- | --- | --- | --- | --- |
| D1 | Also wrap the QR welcome in a hybrid KEM (8.2 step 4) | secret only (design text), secret plus KEM | Both | A leaked photo of an old QR plus recorded relay traffic cannot open the welcome. Costs one extra encrypt call in stage 1a. |
| D2 | Store the recovery key on the phone? | never (show once), or keep it for re-display | Show once; a new key replaces the old | Nobody, including a thief of an unlocked phone, can pull the key out later; losing the paper means making a new key. |
| D3 | Restore when the partner's phone is dead | wait 72 h and notify, or never without the partner | 72 h wait after 14 days of partner inactivity | A couple who lost both phones can recover alone after three days; someone with a stolen key and a dead partner phone could also, with notices. |
| D4 | May either partner remove the other's phone | any partner, or only the owner of it or via recovery | Any active device | A partner who turns hostile can lock the other out first (they can also leave and delete). |
| D5 | Private-list key never rotates in v1 | rotate on replacement (re-seal old private ops), or not | Not rotating | A lost phone that someone copied can read the private list ciphertext if the relay ever leaks it; rotating needs re-sealing history. |
| D6 | Push, quiet hours, budget | as in 5.1 and 5.4 | 30 pushes a day per couple, one generic text | The relay learns when each phone sleeps (start, end, offset). Excess hints are dropped, so a flurry may produce one buzz. |
| D7 | Pad operations to 256 B | none, 256 B, 1 KiB | 256 B | Hides exact idea length; costs about 128 bytes average per op. |
| D8 | Keys stay on one device (no OS backup) | allow backups, or device-only | Device-only | A phone restored from a backup must re-pair or use the recovery key; no silent clones. |
| D9 | "Partner has not received your changes" warning | after 24 h, never, or sooner | 24 h | Exposes a stalled relay or a dead phone; may nag on a holiday. |
| D10 | After a denied restore, rotate and replace recovery key automatically | automatic or ask | Automatic | The partner gets a new phrase to save right after saying no. |

## Self-review notes

Attacks tried (hostile relay, thief with the recovery key, third client,
network replayer, buggy client, hostile partner) and what changed:
- Cross-device ciphertext reuse: added the inner author copy plus signature over ciphertext, and the equivocation alarm.
- Relay lying about my last counter to create a gap: now ignored unless the ops verify under my key (3.4).
- Backup restore reusing counters: keys made device-only (D8).
- Bundle could not be re-sealed by the other partner (no `bk`): rotation now seals a grant to `rkem_pk`; only the personal blob uses `bk`.
- Snapshot trusting its own `vv`: added the `state_hash` replay (7).
- Bad ciphertext stalling a stream: bad signature is dropped, bad AEAD with valid signature consumes the counter.
- Relay-supplied device list could swap KEM keys: phones use only signed roster ops.
- Stolen key plus hostile relay cannot be closed (W2); phones enforce confirmation themselves (9.4).
- Ran a noble script in the scratchpad: XChaCha overhead 16 B, Ed25519 strict verify, ML-KEM-768 and X-Wing sizes and seeded keygen, 24-word BIP39. No test vector bytes are claimed.

## Known weak points (for the reviewer)

- W1: a relay that cuts both directions is indistinguishable from an outage,
  and a withheld final suffix is seen only through later vectors.
- W2: stolen recovery key plus hostile relay gives silent read of all epochs
  up to the current one, and the request can be hidden. Mitigation is the
  user rotating the recovery key if it may have leaked.
- W3: revoking a phone does not erase ciphertext it already downloaded.
- W4: personal keys never rotate (D5); personal ops all share epoch 1.
- W5: the QR join relies on a human confirming the right device; there is no
  fingerprint comparison in stage 1a.
- W6: a hostile partner can revoke and lock out the other, or fill the shared
  quota with allowed operations (per-device rate limits only slow this).
- W7: space creation abuse relies on per-IP limits at the edge; a bot with many
  IPs can still make many unpaired spaces (stage 2 load test).
- W8: `state_hash` depends on a canonical state format the data-model issue
  must define; if it cannot, snapshot confirmation must drop to `vv` only.
- W9: X-Wing in `@noble/post-quantum` 0.8.0 must be checked against the draft's
  known answers; the draft may still change.
- W10: HLC is author-chosen, so a hostile partner can back-date within limits.
