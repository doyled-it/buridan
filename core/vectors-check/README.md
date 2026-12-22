# Vector check (independent second implementation)

`verify.py` recomputes the stage 1a sync test vectors in Python, from the
protocol spec (`docs/superpowers/specs/2026-12-09-sync-protocol.md`, sections 1
to 4, 6 and 8) and the IETF X-Wing known answers
(`core/test/vectors/xwing-draft.json`) only. It shares no code with the
TypeScript implementation and was written before the TypeScript vector file
existed. It is a development tool, not shipped, and not part of `pnpm check`.
CI runs it on every pull request (`.github/workflows/vectors-check.yml`).

`anchors.md` holds the length anchors (HDR 47, DR 1265, ROSTER entry 1275,
welcome ROSTER 1278, WELCOME_PT 1352 plus name, QR 84) and the `b24`, `b32`,
`b64` reading, committed before any code.

## Run

```
pip install --require-hashes -r core/vectors-check/requirements.txt
python core/vectors-check/verify.py --emit out.json        # compute every vector
python core/vectors-check/verify.py --check core/test/vectors/sync-1a.json
python -m unittest discover -s core/vectors-check          # self-tests
```

`--check FILE` recomputes everything from `core/test/vectors/inputs.json`, prints
every difference by vector id and field, and exits 0 (all reproduced byte for
byte) or 1. Options `--inputs` and `--draft` override the two input paths.

Pins (checked 2026-12-09): `cryptography==50.0.2` (released 2026-09-30, the
newest release at least 14 days old; 51.0.0 and 51.0.1 are 5 to 7 days old),
its dependencies `cffi==2.1.1` (2026-08-03) and `pycparser==3.12` (2026-10-22).
Every wheel and sdist digest in `requirements.txt` comes from
`https://pypi.org/pypi/<name>/<version>/json`. The workflow pins Python 3.12.16
(published 2026-10-26 by actions/python-versions), `actions/checkout` v7.0.1 and
`actions/setup-python` v7.1.0 (the tag resolves to the pinned commit SHA).
Regenerate the hashes from the same URLs when bumping a pin.

## What it covers, and what it does not

Covered: KDF per label, `couple_id`, `device_id`, DR, `FP`, rosters, `H_list`,
HDR, AAD_OP, SIG_OP, sealed padded ops (hand-written HChaCha20 plus the
library's ChaCha20-Poly1305), HybridSeal, SIG_CREATE, SIG_HTTP, SIG_WS,
SIG_LEAVE, `jt`, VERIFIER, `sk`, `kn`, `mk`, `pair_id`, the QR payload, the
joiner name seal, JOIN_MAC, SIG_JOIN, JOIN_HASH, the welcome, SIG_WELCOME,
`confirm_key`, CONFIRM, and five Ed25519 acceptance cases.

Not covered: the KEM itself (Python has no ML-KEM; `kct` and `ss` come from the
draft file, and the draft answers are the KEM check), and every receiver-side
negative vector (header flips, duplicates, gaps, rule 5, inviter lock and so
on). Those belong to the TypeScript file under its own section (below).
`test_verify.py` also checks the X25519 halves of the draft vectors with
`cryptography` (pk_X from `SHAKE256(seed, 96)[64:96]`, ct_X from `eseed[32:64]`).

## inputs.json

`core/test/vectors/inputs.json` is shared by both implementations. Bytes are
lowercase hex, u64 values are decimal strings, small integers are JSON numbers.
Everything is test-only. Seeds and nonces that do not come from the draft file
are the leading bytes of SHA-256 of `buridan envelope test input: <label>`.

| Field                                                   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schema`                                                | `buridan-sync-1a-inputs/1`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `relay_host`                                            | the Host value as the relay sees it, mixed case on purpose and with a non-default port. `origin` is `LEN16` of its lowercase bytes, one rule for SIG_CREATE, SIG_HTTP and SIG_WS                                                                                                                                                                                                                                                                                               |
| `creator`, `joiner`, `third`                            | a device each: `slot`, `display_name` (and `device_model` for joiner and third), `sign_seed` (Ed25519 seed, 32 bytes), `xwing_draft_index` and `xwing_seed` (a draft vector, whose `pk` is the device's `kem_pk`). Creator is the inviter (slot 0, draft vector 1), joiner is slot 1 (draft vector 0), third is a second slot 1 device (draft vector 2) for negatives                                                                                                          |
| `couple_nonce`, `couple_nonce_other`                    | 32 bytes; the second is for the cross-couple negative                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ck_1`, `ck_1_other`                                    | the couple key and a wrong key for the wrong-key negative                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `s`, `s_other`                                          | the pairing secret and another for the wrong-`pair_id` negative                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pairing.name_nonce`                                    | 24 byte AEAD nonce of the joiner's `name_ct`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `pairing.welcome_nonce`                                 | 24 byte AEAD nonce inside the welcome                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pairing.welcome_msg_rand`, `welcome_xwing_draft_index` | the draft `eseed` that makes the welcome's KEM ciphertext; the index is the joiner's draft vector (0), so `kct` and `ss` are that vector's `ct` and `ss`                                                                                                                                                                                                                                                                                                                       |
| `hybrid_standalone`                                     | a HybridSeal to the creator's KEM key: `xwing_draft_index` 1, `msg_rand` (draft `eseed`), `extra`, `aad`, `pt`, `nonce`                                                                                                                                                                                                                                                                                                                                                        |
| `create.ts`                                             | ms timestamp for SIG_CREATE                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `http`                                                  | `method`, `path` (no query string), `ts`, `body` (hex) for SIG_HTTP                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ws`                                                    | `nonce` (32 bytes), `proto`, `epoch`, `since` for SIG_WS                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `leave.deleted_at`                                      | ms timestamp for SIG_LEAVE                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `leave.now_ms`                                          | the receiver clock for the tombstone vectors (ms, not before `leave.deleted_at`)                                                                                                                                                                                                                                                                                                                                                                                               |
| `h_list_items`                                          | two items for `H_list`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ed25519.message`                                       | the message signed or checked in every Ed25519 case                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ed25519.r_scalar`                                      | 32 bytes, big-endian, reduced mod L by the reader: the nonce scalar of the non-canonical A case (the cases are fixed bytes in the vector file, so the TypeScript side never uses it)                                                                                                                                                                                                                                                                                           |
| `ops[]`                                                 | the sealed ops, in order. `id`, `author` (`creator`, `joiner`), `counter`, `hlc` (decimal, `unix_ms << 16 \| logical`), `op_type`, `flags`, `vv` (list of `{device, counter}` in the order written to the wire), `nonce` (24 bytes) and `payload`, one of `{hex}`, `{utf8}`, `{utf8_repeat: {unit, bytes}}` (the unit repeated and cut to `bytes` bytes) or `{device_add_for: "joiner"}` (the 0x0001 payload `DR \|\| authority 1 \|\| req_id zero b16 \|\| rec_sig zero b64`) |

The ops are chosen to hit the padding edges: `empty` (inner 61 bytes, padded
256), `idea-add` (non-ASCII payload, two `vv` entries), `exact-block` (inner
exactly 512, no padding), `block-plus-one` (inner 513, padded 768) and
`device-add` (inner 1407, padded 1536).

## Vector file schema (`core/test/vectors/sync-1a.json`)

```
{
  "schema": "buridan-sync-1a-vectors/1",
  "vectors":  { "<id>": { "<field>": "<value>", ... }, ... },
  "ed25519":  { "<id>": { "<field>": "<value>", ... }, ... },
  "<anything else>": ...        // TypeScript-owned, ignored by --check
}
```

- A **value is a lowercase hex string of raw bytes** (no `0x`, no separators),
  except fields whose name ends in `_text`, which are plain strings.
- Integers appear as fixed-width big-endian hex at the width of the layout they
  go in: `u8` 2 chars, `u16` 4, `u32` 8, `u64` 16. A boolean is a `u8`: `01` or `00`.
  A UTF-8 name is the hex of its bytes.
- `_text` fields: `label_text` is the KDF label as given (for example
  `pair-join`); `wire_b64url_text` and `qr_b64url_text` are unpadded base64url
  of the binary layout.
- `--check` compares `vectors` and `ed25519` only. A missing id, a missing
  field, an unknown extra id or extra field, and any differing value are all
  failures, reported by id and field. Anything else at the top level (the
  TypeScript worker's negative vectors, for example under `"negatives"`) is
  listed as not reproduced and does not fail the check. `openssl_differences`
  is written by `--emit` only and is ignored by `--check`.
- Key order does not matter. Both implementations take every input from
  `inputs.json` and the draft file, nothing else.

### TypeScript-owned sections

`UPDATE_VECTORS=1 pnpm --filter @buridan/core test` rewrites the file from
`inputs.json` (`core/test/sync/vectors.test.ts`, builder in
`core/test/sync/vectors-build.ts`). A normal run asserts the committed file is
reproduced byte for byte and replays every negative through the real function.
`--check` ignores two top-level sections:

- `negative_setups`: the receiver states (roster, key, clock, known op types)
  that `receive` negatives start from.
- `negatives`: one entry per negative with `id`, `description`, `kind` (the
  function it runs: `receive`, `parse_wire`, `open_inner`, `ed25519_verify`,
  `welcome_roster`, `open_welcome`, `verify_join`, `inviter_join`,
  `inviter_restart`, `verify_confirm`), the input bytes as hex, and `expect`,
  the outcome code (for example `dropped_bad_sig`, `consumed_bad_item:aead`,
  `update_required:key_class`, `welcome_sig`, `alarm_abort`). A `receive` entry
  also names its `setup` and the `prelude` wires applied first.

### `vectors`

`Z(x)` is `buridan/v1/x` plus 0x00. `KDF(ikm, salt, label, ctx, n)` is
HKDF-SHA-256 with info `Z(label) || ctx`. `A` is the creator and inviter, `B`
the joiner. Field names below are the exact keys.

| id                                                                                                                                                                                | fields (all hex unless noted)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin`                                                                                                                                                                          | `host_text` (`relay_host` as given, a `_text` field), `origin` = `LEN16(lowercase host bytes)`, which includes the port                                                                                                                                                                                                                                                                                                                                                                                 |
| `id.couple`                                                                                                                                                                       | `couple_nonce`, `couple_id` = SHA-256(`Z("couple-id") \|\| couple_nonce`)[0..16]                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `id.couple_other`                                                                                                                                                                 | same, for `couple_nonce_other`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `id.device.creator`, `.joiner`, `.third`                                                                                                                                          | `sign_seed`, `sign_pk`, `device_id` = SHA-256(`Z("device-id") \|\| sign_pk`)[0..16]                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `dr.creator`, `.joiner`, `.third`                                                                                                                                                 | `slot` (u8), `device_id`, `sign_pk`, `kem_pk` (draft `pk`, 1216), `dr` (1265), `fp` = SHA-256(`Z("dr-fp") \|\| dr`)                                                                                                                                                                                                                                                                                                                                                                                     |
| `roster.welcome`                                                                                                                                                                  | `entry` (DR, status 0, final_counter 0, authority 0; 1275), `roster` (`count` 0001, entry, `reg_count` 00; 1278)                                                                                                                                                                                                                                                                                                                                                                                        |
| `roster.two_devices`                                                                                                                                                              | `entry_creator`, `entry_joiner` (status 0, final_counter 0, authority 1), `roster` (count 0002, both, reg_count 00; 2553)                                                                                                                                                                                                                                                                                                                                                                               |
| `anchor.lengths`                                                                                                                                                                  | `hdr`, `dr`, `roster_entry`, `welcome_roster`, `welcome_pt_fixed`, `qr` (u16 stated lengths) and `measured_*` (u16 lengths of the built layouts; `welcome_pt_fixed` is WELCOME_PT with an empty name)                                                                                                                                                                                                                                                                                                   |
| `kdf.pair-join`, `.pair-seal`, `.pair-name`, `.pair-mac`, `.pair-id`, `.pair-confirm`, `.hseal`                                                                                   | `ikm`, `salt` (empty), `label_text`, `ctx`, `n` (u8), `info` (`Z(label) \|\| ctx`), `out`. ikm and ctx: `s` and `couple_id` for the pair-* labels except `pair-confirm` (`ck_1`, `couple_id`); `hseal` uses the standalone HybridSeal's `ss \|\| extra` and `SHA-256(aad)`                                                                                                                                                                                                                              |
| `kdf.h_list`                                                                                                                                                                      | `item1`, `item2`, `out` = SHA-256(`u16 2 \|\| LEN32(item1) \|\| LEN32(item2)`)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `op.<id>` for `device-add`, `idea-add`, `empty`, `exact-block`, `block-plus-one`                                                                                                  | `key` (`ck_1`), `author_device_id`, `counter` (u64), `hlc` (u64), `op_type` (u16), `flags` (u8), `vv` (entries concatenated), `payload`, `hdr` (47), `aad_op` = `Z("op-aad") \|\| hdr`, `inner` (3.2 layout before padding), `padded_plaintext` (zero padded to a multiple of 256), `nonce`, `ct` (AEAD output with the 16 byte tag), `ct_sha256`, `sig_op_input` = `Z("sig/op") \|\| hdr \|\| nonce \|\| LEN32(ct)`, `sig` (64), `wire` = `hdr \|\| nonce \|\| LEN32(ct) \|\| sig`, `wire_b64url_text` |
| `hybrid.standalone`                                                                                                                                                               | `kem_pk`, `msg_rand` (draft `eseed`), `kct` (draft `ct`, 1120), `ss` (draft `ss`), `extra`, `aad`, `aad_sha256`, `key` = `KDF(ss \|\| extra, "", "hseal", SHA-256(aad), 32)`, `nonce`, `pt`, `aead` (ciphertext and tag), `sealed` = `kct \|\| nonce \|\| aead`                                                                                                                                                                                                                                         |
| `sig.create`                                                                                                                                                                      | `couple_id`, `couple_nonce`, `dr` (creator), `ts`, `origin`, `input`, `sig` (creator key)                                                                                                                                                                                                                                                                                                                                                                                                               |
| `sig.http`                                                                                                                                                                        | `origin`, `method`, `path` (ASCII bytes), `ts`, `body`, `body_sha256`, `input`, `sig` (creator key)                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sig.ws`                                                                                                                                                                          | `couple_id`, `origin`, `nonce`, `device_id` (creator), `proto` (u8), `epoch` (u32), `since` (u64), `input`, `sig` (creator key)                                                                                                                                                                                                                                                                                                                                                                         |
| `sig.leave`                                                                                                                                                                       | `couple_id`, `deleted_at`, `input`, `sig` (creator key)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `tombstone.valid`, `tombstone.at_skew_bound`, `tombstone.malformed`, `tombstone.wrong_couple`, `tombstone.unknown_device`, `tombstone.bad_signature`, `tombstone.from_the_future` | `couple_id` (ours), `now_ms`, `t_couple_id`, `t_deleted_at`, `t_device_id`, `t_leave_sig` (the tombstone), `input` (SIG_LEAVE over the tombstone's own couple and time), `expect_text` (`ok` or the reason). Roster is the creator and the joiner; checks run malformed, wrong_couple, from_the_future (`deleted_at > now_ms + 300000`), unknown_device, bad_signature.                                                                                                                                 |
| `pair.derive`                                                                                                                                                                     | `s`, `couple_id`, `jt`, `sk`, `kn`, `mk` (32 each), `pair_id` (16)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pair.verifier`                                                                                                                                                                   | `jt`, `verifier` = SHA-256(`Z("pair-verifier") \|\| jt`)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pair.qr`                                                                                                                                                                         | `couple_id`, `s`, `inviter_fp` (`fp` of A), `qr` (`01 01 01 00` then the three; 84), `qr_b64url_text`                                                                                                                                                                                                                                                                                                                                                                                                   |
| `pair.name`                                                                                                                                                                       | `kn`, `name_nonce`, `aad_name` (`Z("join-name-aad") \|\| couple_id \|\| device_id_B`), `name_pt` (`LEN16(name) \|\| LEN16(model)`), `name_ct`                                                                                                                                                                                                                                                                                                                                                           |
| `pair.join`                                                                                                                                                                       | `pair_id`, `dr_joiner`, `name_nonce`, `name_ct`, `mk`, `join_mac_input`, `mac`, `sig_join_input`, `sig_join` (B's key), `join_hash_input`, `join_hash`                                                                                                                                                                                                                                                                                                                                                  |
| `pair.welcome`                                                                                                                                                                    | `epoch` (u32 1), `ck`, `couple_nonce`, `inviter_name`, `roster` (the welcome roster), `welcome_pt`, `aad_welcome`, `kem_pk_joiner`, `msg_rand`, `kct`, `ss`, `sk`, `key`, `nonce`, `welcome` (`kct \|\| nonce \|\| aead`; 2512 plus name length), `welcome_sha256`                                                                                                                                                                                                                                      |
| `pair.sig_welcome`                                                                                                                                                                | `fp_inviter`, `fp_joiner`, `join_hash`, `welcome_sha256`, `input`, `sig` (A's key)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pair.confirm`                                                                                                                                                                    | `confirm_key`, `input`, `confirm`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### `ed25519`

Every id has the fields `pk`, `msg` (`inputs.ed25519.message`), `sig` (64) and
`accept` (`01` or `00`). `accept` is the result of strict RFC 8032 verification:
A and R must be canonical encodings of curve points, `S < L`, and the
cofactorless equation must hold. The TypeScript side writes what noble
`ed25519.verify(..., {zip215: false})` returns for the same bytes (a thrown
decode error counts as `00`). Each negative breaks exactly one rule and has a
twin that verifies (the unit tests build the twins):

| id                             | construction                                                                                                                                                                                                                               | `accept` |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `ed25519.valid`                | an honest signature by the creator key                                                                                                                                                                                                     | `01`     |
| `ed25519.s_ge_l`               | honest key, canonical R, `S` replaced by `S + L` (same value mod L). Only the range check fails                                                                                                                                            | `00`     |
| `ed25519.a_noncanonical`       | `A` is the identity written with `y = p + 1`; `R = [r]B` (full order, canonical) and `S = r`, with `r` from `inputs.ed25519.r_scalar`. The signature is valid for the equation; the same `R` and `S` under `A` written with `y = 1` verify | `00`     |
| `ed25519.r_noncanonical`       | honest creator key; `R` is the identity written with `y = p + 1` and `S = k * a mod L`, where `k` hashes those bytes. The same construction with `R` written with `y = 1` verifies                                                         | `00`     |
| `ed25519.small_order_identity` | `A` = `R` = identity (canonical), `S = 0`. **Informational** (`"informational": true`)                                                                                                                                                     | `01`     |

Why the identity: a non-canonical encoding needs `y < 19` (so that `y + p`
fits in 255 bits). The curve points with `y` in 0 to 18 are `y = 0` (order 4),
`y = 1` (the identity) and ten points that are not small-order and whose
discrete logs are not known. A signature under a key needs that discrete log (the hash `k` depends on
the encoding, so `[k]A` cannot be cancelled), so the only usable non-canonical
`A` is the identity, where `[k]A` vanishes. For `R` the equation needs `[S]B = R + [k]A`, so `R` needs a known discrete log
too, which again leaves only the identity. `R` is therefore the identity and
`S = k * a` uses the honest secret scalar. The non-canonical points are therefore small-order points, but
the strict verifier does not reject small-order points, so the rejection is
caused by the encoding alone (the canonical twins verify).

**Informational vectors.** A case with `"informational": true` records how a
verifier behaves where the spec text does not decide. `--check` compares only
its `pk`, `msg` and `sig` (the construction), requires the flag, and ignores
`accept` and any extra field. The TypeScript side writes noble's answer in
`accept`.

## Where OpenSSL (the `cryptography` library) disagrees

Observed with `cryptography` 50.0.2, which bundles OpenSSL 4.0.3:

| case                           | strict RFC 8032 | OpenSSL                                                           |
| ------------------------------ | --------------- | ----------------------------------------------------------------- |
| `ed25519.valid`                | accept          | accept                                                            |
| `ed25519.s_ge_l`               | reject          | reject                                                            |
| `ed25519.a_noncanonical`       | reject          | **accept** (it reduces `y` mod `p`, so a non-canonical A decodes) |
| `ed25519.r_noncanonical`       | reject          | reject (it compares the re-encoded `R` bytes, which differ)       |
| `ed25519.small_order_identity` | accept          | accept (informational)                                            |

So a verifier that only calls OpenSSL would accept a non-canonical A. That is
why the strict verifier is hand-written here, and why `zip215: false` matters on
the TypeScript side. Signing through the library is unaffected (Ed25519
signatures are deterministic, so they match byte for byte).

## Spec ambiguities and how they are read

1. **Small-order public keys.** Section 1 says `zip215: false` rejects S >= L
   and non-canonical A and R. It does not mention small-order keys, and bare
   RFC 8032 accepts them. Read: not mandated, so the small-order identity is an
   informational vector and no strict-policy rejection is built on it.
2. **Padding at an exact multiple.** "Zero padding to a multiple of PAD_BLOCK":
   an inner plaintext that is already a multiple of 256 gets no padding
   (vector `op.exact-block`).
3. **`vv` order.** The spec lists `vv_count x (device_id || counter)` without an
   order. Vectors write the order given in `inputs.json` and a receiver must not
   depend on it. Duplicate `device_id` entries are not tested.
4. **`LEN32(ct)` and `LEN32(name_ct)` in signed layouts** include the bytes
   (u32 length then the bytes), per the notation line.
5. **`SHA-256(aad)` in HybridSeal** is the plain 32 byte digest used as `ctx`
   (no `Z()` prefix). Likewise `H_list` has no domain prefix.
6. **Empty KDF salt** is RFC 5869's default, a string of zero bytes.
7. **Method and path in SIG_HTTP** are ASCII; the method is upper case. The
   path excludes the query string (design file). `origin` is one rule for
   SIG_CREATE, SIG_HTTP and SIG_WS: `LEN16` of the lowercase Host value including
   a non-default port (design, "Calls the spec leaves open"). The spec's "relay
   host" in SIG_CREATE and SIG_WS is read as that same value.
8. **`device_add` flags.** The spec does not set CRITICAL for 0x0001. The vector
   uses `flags = 01`; the choice is test input only.
9. **Welcome roster slot of the inviter** is `authority 0`, `final_counter 0`,
   `status 0`, `reg_count 0` as section 2.2 says; the two-device roster vector
   gives the joiner `authority 1`.
10. **`NAME_PT`** is `LEN16(name) || LEN16(model)` with both limits (64 bytes)
    checked by the script; no `Z()` prefix, nothing else in the plaintext.
