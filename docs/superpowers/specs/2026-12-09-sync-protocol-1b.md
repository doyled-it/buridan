# Buridan: sync and key protocol, stage 1b (draft)

> **Stage 1b draft. NOT yet cleared for implementation. Open items must be fixed
> and re-reviewed first.**

Date: 2026-12-09. Companion to [sync-protocol (stage 1a)](2026-12-09-sync-protocol.md),
whose notation (`Z()`, `||`, `LEN16/32`, `ts`, `origin`, `DR`, `ROSTER`),
primitives, HDR layout and envelope are assumed here without repetition. Every
format below is already reserved in the 1a file (envelope `key_class`, `epoch`
and `kind` 0x02, op types 0x0002 to 0x0004, relay messages and error codes), so
adding it needs no format break. Section numbers 6, 7 and 9 are kept from the
earlier combined draft; "1a n.m" means a section of the 1a file.

## Open items before 1b starts

Verbatim from the reviewer, with the status in this file.

- **R1** A device added by rotate never enters the log-derived roster: with an
  add, mode 1 `ops` must be `device_revoke`, `device_add`, `epoch_start`.
  *Fixed in the text (6.3, layouts).*
- **R2** The 9.6 rejection branch causes split brain: the phone counts failed
  connection attempts as activity, the relay counts real connections only. On
  rejection, show the verified request and let the user choose Accept, or
  Reject = verify the rotate record, adopt `e+1` for reading only, then
  immediately rotate in mode 1 to revoke that device. *OPEN. Proposed fix as
  stated; also make the relay and phone use one definition of "active" (a
  verified WebSocket `ready` counts for both, failed attempts count for neither).*
- **R3** `kept` is asserted by the relay: honour it only for class-1 ops with
  counter `<= snap.vv[d]`. *Fixed in the text (section 7).*
- **R4** Freeze gaps: the relay may have lost target ops the remover applied;
  the remover re-uploads first. Define whether a frozen device may still freeze
  or rotate. *OPEN. Proposed: the remover re-uploads any op of the target it
  holds that the relay lacks, then rotates; a frozen device may do neither
  (the relay refuses `freeze` and `rotate` from a frozen device).*
- **R5** `ROTATE_PER_DAY` 2 and `MAX_ROSTER` 64 with no compaction before 1b:
  62 replacements, then none. *OPEN. Proposed: raise `MAX_ROSTER` to 256 and
  count only entries whose ops are not covered by a confirmed snapshot; keep 2
  rotations a day; at 8 revoked entries require the other partner's phone to
  confirm the next add.*
- **R7** Order of "latest valid 0x0004": the authoring device's roster position,
  then counter. *Fixed in the text (9.3).*
- **Alternative to cutting freeze:** `rotate` accepts `final_counter <=` the
  relay's last accepted counter for the target and the relay discards the
  target's later ops in the same transaction (no freeze step, no D17). Phones
  already recompute state without disqualified ops (6.3). Decide before 1b.
- **Data-model W8:** snapshot confirmation needs a canonical state format from
  the data-model issue.
- **Remaining W-items:** W2, W3, W4, W8, W11, W12, W14 below stay open by design.
- Also fixed in the text: the rule 6 wording is "after a verified rotate record".

## 1. What 1b adds to the 1a formats

**Keys.** `PK_p` (personal key, b32 per partner, epoch fixed at 1), `CK_e` for
`e > 1`, recovery key `RK` (b32 per partner, shown once, D2), `bk` and the
`rkem` seed derived from it (stored, D14). KDF labels: `rec-prk`, `rec-rid`,
`rec-bundle`, `rec-auth`, `rec-kem`. Epochs are u32 from 1; personal-class ops use
epoch 1 until a later version rotates personal keys (W4).

**Layouts** (all bytes as in 1a 2.2; `Z()` strings include the 0x00).

| Name | Bytes | Used by |
| --- | --- | --- |
| AAD_SNAP | `Z("snap-aad") \|\| HDR \|\| snap_id b16 \|\| cover_seq u64` | snapshot AEAD |
| SIG_SNAP (uploader) | `Z("sig/snap") \|\| HDR \|\| snap_id \|\| cover_seq \|\| nonce \|\| LEN32(ct)` | snapshot |
| GRANT_PT | `CK_new b32 \|\| epoch u32` | key grant |
| AAD_GRANT | `Z("grant-aad") \|\| couple_id \|\| new_epoch u32 \|\| remover_id \|\| recipient_id` | key grant |
| AAD_RGRANT | `Z("rgrant-aad") \|\| couple_id \|\| epoch u32 \|\| slot u8 \|\| rid b16` | recovery grant |
| AAD_BUNDLE | `Z("bundle-aad") \|\| couple_id \|\| slot u8 \|\| rid` | personal blob (key `bk`) |
| SIG_ROTATE (remover) | `Z("sig/rotate") \|\| couple_id \|\| expect_epoch u32 \|\| new_epoch u32 \|\| mode u8 \|\| revoke_device_id b16 \|\| final_counter u64 \|\| drop_slots u8 \|\| H_list(grants) \|\| H_list(recovery_grants) \|\| H_list(ops) \|\| has_add u8 \|\| add_hash b32` | rotate |
| SIG_SNAPCONF | `Z("sig/snap-confirm") \|\| couple_id \|\| snap_id \|\| snap_sha256 b32 \|\| cover_seq u64 \|\| device_id` | snap_confirm |
| SIG_RFETCH (rsig) | `Z("sig/recovery-fetch") \|\| rid \|\| nonce b32` | recovery fetch |
| SIG_RESTORE (rsig) | `Z("sig/restore") \|\| couple_id \|\| slot u8 \|\| req_id b16 \|\| sign_pk \|\| kem_pk \|\| created_at u64` | restore request |
| SIG_RPOP (new device) | `Z("sig/restore-pop") \|\| rid \|\| req_id \|\| DR` | restore request |
| SIG_RADD (rsig) | `Z("sig/restore-add") \|\| couple_id \|\| DR \|\| req_id` | `rec_sig` in `device_add` |
| SIG_RCOMPLETE (rsig) | `Z("sig/restore-complete") \|\| couple_id \|\| slot u8 \|\| req_id \|\| ts u64` (relay accepts `\|ts - now\| <= 300 s`, once per `req_id`) | restore complete |
| SIG_REGPOP (rsig) | `Z("sig/rec-reg") \|\| couple_id \|\| slot u8 \|\| rid \|\| rsig_pk \|\| rkem_pk \|\| device_id` | `recovery_register` |
| SIG_FREEZE (remover) | `Z("sig/freeze") \|\| couple_id \|\| target_device_id \|\| remover_id \|\| ts u64 \|\| ttl_ms u32` | freeze |

Lists in `rotate`: `grants` items are `recipient_id b16 || blob`;
`recovery_grants` items are `slot u8 || blob`; `ops` items are whole envelopes.
`add_hash = SHA-256(DR || authority u8 || req_id b16 || rec_sig b64 || join_id
b16 || SHA-256(welcome blob))`, or 32 zero bytes when `has_add = 0`. `mode` 1 =
remove `revoke_device_id`; 2 = key refresh (`revoke_device_id` and
`final_counter` zero). `ops` is, in order: `device_revoke` (mode 1 only),
`device_add` (when `has_add = 1`), `epoch_start` (always).

**Op types** (formats for the reserved 1a types):

| Type | Payload | Rule |
| --- | --- | --- |
| 0x0001 `device_add` | as 1a, plus authority 3 (recovery key): `req_id` and `rec_sig` (SIG_RADD) filled | authority 1: an active device of the **other** slot than the added DR (relay checks too); 3: 9.4 and 9.6. No authority 2 |
| 0x0002 `device_revoke` | `device_id b16 \|\| final_counter u64 \|\| new_epoch u32` (`new_epoch` = the epoch of the rotate that accompanies or immediately follows) | valid from any active device **other than the target** (no self-revocation, 6.1) |
| 0x0003 `epoch_start` | `new_epoch u32 \|\| prev_key b32` (the previous couple key, sealed under the new: the backward chain) | author = the remover of that rotate |
| 0x0004 `recovery_register` | `slot u8 \|\| rid b16 \|\| rsig_pk b32 \|\| rkem_pk b1216 \|\| pop b64` (`pop` = SIG_REGPOP) | valid only from an active device **of that slot** |

## 3b. Receiver rules in 1b (replace 1a 3.3; numbering is this file's)

1. `v`, `kind` known (0x01 op, 0x02 snapshot), else 1a section 7.
2. `couple_id` equals ours.
3. `device_id` is in our roster, equals the derivation from its `sign_pk`, and is
   active, or revoked with `counter <= final_counter`. (A `device_add` with
   authority 3 may be signed by the device it adds; 9.4.)
4. Verify `sig` strictly; a bad signature is dropped and does not advance the counter.
5. If `key_class = 1` and the author is not one of our own slot's devices (a
   **foreign** personal op): mark it opaque, skip rules 6 to 8 and the `vv`
   check, **keep rule 9** (counter and gap handling; "apply" = store the raw op),
   skip rule 10's type check. We cannot and must not decrypt it.
6. Epoch key known? Else hold the item (waiting for a grant). **If the item is
   validly signed by an active device and its epoch is higher than ours, also
   stop sealing under our epoch, show "waiting for the new key", and resume only
   after a verified rotate record (6.3 steps 1 to 4).**
7. AEAD-open with AAD_OP. Failure with a valid signature: consume the counter,
   apply nothing, raise a notice.
8. Inner fields equal the header; padding zero; `hlc` bound as in 1a.
9. Counter, duplicate, equivocation and gap handling as 1a rule 8, plus: items
   flagged `kept` follow section 7 (R3).
10. Type known? Else 1a section 7. Otherwise apply, idempotent by (device, counter).

## 4b. Roster rules

At most `MAX_ACTIVE` 2 active devices (one per slot); revoked entries stay in the
roster (they carry `final_counter`) up to `MAX_ROSTER` 64 (**open item R5**).
The relay allows `ROTATE_PER_DAY` 2 rotations and `FREEZE_PER_DAY` 5 freezes per
space; every add and revoke notifies the other phone; snapshots drop revoked
entries whose ops are all compacted. The roster and registrations derive only
from 0x0001 to 0x0004 ops that pass these rules; the relay's device list is
advisory. State must be a pure function of the accepted op set so a phone can
recompute it excluding ops later disqualified (6.3).

## 5b. Relay additions

Limits: `PERSONAL_QUOTA` 2 MiB per slot (class-1 ops of one slot, reserved
inside the 25 MiB `SPACE_QUOTA`, so class-0 ops get 21 MiB and a full private
list fails alone with `personal_full`); `FREEZE_TTL` 10 min; `FREEZE_PER_DAY` 5;
`ROTATE_PER_DAY` 2; `ACTIVE_WINDOW` 14 d; `RESTORE_WAIT` 72 h; `RESTORE_TTL` 7 d;
`SNAPSHOT_MAX` 8 MiB in chunks of at most 1 MiB. Catch-up after `need_snapshot`:
the relay sends the snapshot, then every kept class-1 op flagged `kept`, then ops
above `cover_seq`.

`ready` gains: `epoch` (current), `min_epoch`, `devices:[{device_id,slot,status}]`,
`rotates:[full signed rotate records above the phone's epoch]`, `freezes:[...]`,
`recovery:[{slot,rid,rsig_pk,rkem_pk,pop,device_id}]`, `restore?`. `devices`,
`partner_online` and `recovery` are advisory; a phone uses only what it verifies
against its own roster and log. `hello.epoch` is the phone's epoch.
`put` additionally checks: class 0 requires `epoch == current` (`stale_epoch`
below, `future_epoch` above; class 1 exempt), sender not frozen (`frozen`),
class-1 over `PERSONAL_QUOTA` (`personal_full`).

| Message or request | Fields | Effect |
| --- | --- | --- |
| relay `epoch` | the full signed rotate record | a rotation happened; processed as 6.3 |
| relay `freeze` | the signed freeze record | a device is frozen |
| relay `need_snapshot` | `snap_id`, `cover_seq` | catch-up from a snapshot |
| relay `snap_available` | `snap_id, bytes, cover_seq, uploader` | |
| phone `snap_confirm` | `snap_id`, `snap_sha256`, `sig` (SIG_SNAPCONF) | relay replies `snap_ack` |
| relay `restore_request` | `req_id, slot, DR, created_at, rsig_sig, dev_sig` | to the partner and the old phone |
| `PUT /spaces/{c}/invite` | `kind` 2 (replace) allowed | |
| `POST /spaces/{c}/freeze` | `{target_device_id, ts, ttl_ms, sig}` | 200 `{last_counter, until}`; suspends the target's `put`s until `until`; stores and pushes the signed record |
| `POST /spaces/{c}/rotate` | 6.3 | 200 `{epoch, seqs}`; stores the whole body as the rotate record |
| `PUT /spaces/{c}/snapshots/{snap}/chunks/{i}`, `POST .../finalize`, `GET .../snapshots/latest` | chunk at most 1 MiB; finalize `{chunks, bytes, sha256, cover_seq}` | snapshot upload and download |
| `PUT /spaces/{c}/recovery/{slot}` | `{rid, rsig_pk, rkem_pk, pop, recovery_grant, personal_blob, epoch}`; device of that slot only; relay verifies `pop` | |
| `POST /recovery/{rid}/challenge`, `/fetch` | SIG_RFETCH; 5 failures per hour per rid | bundle download |
| `POST /recovery/{rid}/restore` | `{req_id, DR, created_at, rsig_sig, dev_sig}` | 202 `{req_id, earliest_complete_at}` |
| `POST /recovery/{rid}/restores/{req}/complete` | `{ts, rsig_sig, dev_sig}` | 9.6 |
| `POST /spaces/{c}/restores/{req}/deny` | device | request dies |


## 6. Key epochs, revocation and rotation

All of section 6 is stage 1b (D11 default). If the owner pulls D11 forward into
1a, 6.1 to 6.6 move with no recovery grants and the open items below must still
be fixed first.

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
retries later. A rotate ends the freeze. **Open item R4 applies here.** The record is auditable: the partner
(and the target) see who froze whom and when, so a hostile freeze is at least
visible; it is limited to `FREEZE_PER_DAY`.

*Rotate request (atomic).* Fields: `expect_epoch = e`, `new_epoch = e+1`,
`mode`, `revoke_device_id`, `final_counter`, `drop_slots` (bitmask of recovery
slots to delete, 9.5), `grants[]`, `recovery_grants[]` (one per registered
recovery key not dropped; the relay refuses if any is missing, so bundles are
re-sealed on **every** rotation), `ops[]` (sealed under `CK_{e+1}` by the
remover, in this order: `device_revoke` (mode 1 only), `device_add` (when
`has_add = 1`; **this is the op that puts the new device into every phone's
log-derived roster**), `epoch_start` (always; it carries `CK_e`)), `has_add` and, if 1, `add` = `{DR, authority,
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
   `add` the authority must be valid under 4b. Reject otherwise.
3. Decapsulate our `grants[]` entry to get a *candidate* `CK'`. Do not use it.
4. Verify the record's `epoch_start` envelope (remover signature, next counter
   of the remover), open it under `CK'`, and check that it names `new_epoch` and
   that `prev_key` equals our `CK_e`; for mode 1 also verify the `device_revoke`
   against the record fields. **Only now** adopt `CK'`, set the epoch, and
   re-seal and send any unsent outbox items (1a 3.4; before re-sealing an outbox item the phone first checks whether its own op with that counter is already in the log and drops the item if so). If anything is missing or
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

**6.6 Replacement-join (the reinstall and lost-phone path; 1a uses leave and recreate instead, D11).** From a
remaining active phone R ("Add a new phone"): R is always the remover and sits
in the **other** slot than the phone being replaced. R makes an invite with
`kind = 2` (QR mode 2, `slot` = the replaced phone's slot); the new phone joins
exactly as in section 8 (one scan, signed join, signed welcome, key confirmation and the yes/no tap). After Yes, instead
of `finalize`, R freezes the old device (if it can still reach the relay), then
sends one `rotate`: mode 1 revoking the old device, `add` with authority 1,
`welcome` = HybridSeal of `CK_{e+1}` with `epoch = e+1` and the full roster
(section 8), no recovery grants (1a). If the old phone still exists it is simply
revoked. Pulling D11 into 1a would move 6.1 to 6.5, the `freeze` and `rotate` requests,
ops 0x0002 and 0x0003 and `device_add` with `has_add` into 1a; personal lists,
the recovery key and snapshots stay in 1b.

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
roster LEN32(ROSTER)          (1a 2.2: every entry with status and final_counter, every recovery registration)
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
`cover_seq`. A restored phone sets `applied[d] = snap.vv[d]`; `kept` is **asserted by the relay and honoured only for class-1 ops whose
counter is `<= snap.vv[d]`** (R3): such items are verified (signature) and
applied or stored by (device, counter) without the duplicate-content alarm (3b
rule 9), because the phone never held an earlier copy; any other `kept` item is
treated as an ordinary op.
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
treat the **latest valid 0x0004 in the log** as the truth, where "latest" is
ordered by the authoring device's roster position, then by its counter (R7) and alert when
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
7. **Open item R2 applies here.** The partner's phone, on its next contact, applies 9.4 step 5 to the
   authority-3 add. If accepted it processes the rotate record normally (6.3). If
   rejected it raises the alert; it stays at epoch `e`, cannot read epoch `e+1`,
   and the partner recovers with its own recovery key, whose grant for `e+1` was
   re-sealed in step 6 (W12).


## 8. QR pairing mode 2 (replacement-join)

Same flow as 1a section 6 (one scan, signed join, signed welcome, confirmation, yes/no tap) with these differences: the QR `mode = 2` and `slot` = the
replaced phone's slot; the invite has `kind = 2`; the remaining phone R (always
the remover, always in the **other** slot than the replaced phone) after the human taps Yes (nothing is sealed or revoked before) freezes the
old device if it can reach the relay, then in place of `finalize` sends one
`rotate` (6.6). The 1a abort ("delete the space") does **not** apply here, because
the space is the couple's live one: on No or timeout only the candidate
`CK_{e+1}` is discarded and nothing else changes. The `CK_{e+1}` in the welcome
must be exactly the key the later `rotate` commits (same key in its `grants`,
`epoch_start` and `ops`). The `welcome` carries `epoch = e+1`, `CK_{e+1}`, `couple_nonce`
and the **full ROSTER** (including revoked entries and registrations) so the
joiner can verify history, including ops of devices no longer active. The joiner
trusts the roster exactly as far as it trusts the inviter (authenticated by
the QR's `inviter_fp`), then checks every signed roster op in the log against it; a contradiction
aborts with a notice.

## Decisions for the owner (1b rows; see the table in the 1a file for all D1 to D20)

| # | Decision | Options | Recommendation | Plain consequence |
| --- | --- | --- | --- | --- |
| D2 | Recovery key storage | never stored, or kept for re-display | Never stored; a new key replaces the old | Nobody can pull it from an unlocked phone; losing the paper means making a new one. |
| D3 | Restore when the partner's phone is inactive | 72 h wait and notices, or never without the partner | 72 h after 14 days of partner inactivity | A couple who lost both phones can recover alone after three days; a thief with a stolen key and a dead partner phone could too, with notices. |
| D4 | May either partner remove the other's phone | any active device, or only the owner or via recovery | Any active device | A hostile partner can lock the other out first (they can also leave and delete). |
| D5 | Private-list key never rotates | rotate on replacement, or not | Not rotating | A copied lost phone, or a thief with the recovery key, can read private-list ciphertext if the relay ever leaks it. The app must say so after a denied restore. |
| D10 | After a denied restore | rotate the couple key, drop that recovery key, ask its owner for a new one | As stated | The private-list key stays exposed (D5). |
| D11 | **Scope: approved by the owner 2026-12-09.** 1a has no rejoin; a reinstalled, replaced or lost phone means a new space with ideas copied across and the old decisions and reactions kept read-only. Replacement-join and rotation are 1b. | in 1a, or in 1b | In 1b (approved) | Both phones lost at once cannot be restored until recovery lands in 1b (an accepted deferral of design 8.5). Pulling it forward would put rotation, removal and freeze in the first build, where review found most defects; the open items must be fixed first. |
| D13 | Private-list operations never compacted | never drop, or owner-confirmed personal snapshot later | Never drop in v1 | They keep using their reserved space for ever (small). |
| D14 | The phone keeps the recovery KEM seed (not the key) | keep and self-test, or keep nothing | Keep and self-test | A broken recovery backup is noticed within one key change; the seed cannot reveal the phrase. |
| D17 | Removing a phone first freezes it | freeze up to 10 min (5 a day), or the alternative in the open items | Decide with R4 | A removed phone cannot write for up to 10 minutes. |
| D18 | Private-list size cap | 2 MiB per partner, other values | 2 MiB, reserved | "Private list is full" appears alone; it cannot be compacted in v1. |
| D19 | Phone changes per day | 2 key rotations a day | 2 a day | Caps churn by a hostile partner (R5). |

## 10. Attack mapping and tests (1b rows)

Negative vectors to add to the 1a list: a rotate record with a substituted grant;
a rotate with `has_add = 1` whose `ops` lack `device_add`; a `kept` personal op
above `snap.vv`; a class-0 op with a future epoch; a restore request with
swapped keys; a registration with a bad `pop` or from the wrong slot.

| Attack | Rule that defeats it |
| --- | --- |
| Relay swaps keys in a restore | `rsig_sig` checked against the registered `rsig_pk` (9.4 step 2) |
| Snapshot missing partner ops | confirmation rules 2 to 4 (7) |
| Third client, stolen recovery key | partner confirmation, relay and phone side (9.4, 9.5) |
| Removed phone keeps reading | rotate, `final_counter` check (6.3, 6.4) |
| Relay hides a rotation | 3b rule 6 |
| Relay forges a key grant or swaps the rotate record | SIG_ROTATE under the roster key, then `epoch_start` chain check before use (6.3) |
| Stolen phone stalls its own removal | freeze, then `final_counter` check (6.3; R4) |
| Partner overwrites the other's recovery registration | 0x0004 authority and `pop` (4b, 9.3) |

## Known weak points (1b)

- W2: stolen recovery key plus hostile relay gives silent read of epochs up to
  the current one, and the request can be hidden.
- W3: revoking a phone does not erase ciphertext it already downloaded.
- W4: personal keys never rotate (D5); a denied restore leaves the private-list
  key exposed.
- W8: snapshot rules 3 and 4 depend on a canonical state format from the
  data-model issue; without it confirmation falls back to rules 1, 2 and 5.
- W11: personal ops are bounded by `PERSONAL_QUOTA` but never compacted.
- W12: the 14-day window and 72 h wait are guesses; a restore completed while
  the partner was away can leave the partner at an older epoch until it
  recovers with its own key (9.6 step 7).
- W14: the freeze lets a hostile partner mute the other's phone for 10 minutes,
  5 times a day (visible, signed).
- Roster churn by a hostile partner is bounded by R5, still open.
