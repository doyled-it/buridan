# Length anchors and byte-count notation

Derived from `docs/superpowers/specs/2026-12-09-sync-protocol.md` (sections 2.2,
3.1, 3.2, 6.1) before any code was written. Each number is the sum of the field
widths listed in the spec text. The spec states some of these totals itself
(marked "stated"); the others are my arithmetic.

## Notation

`b24`, `b32`, `b64`, `b16`, `b1216` are raw byte counts (24, 32, 64, 16 and 1216
bytes), not base64 characters. Integers are unsigned big-endian. `LEN16(x)` is a
u16 byte length then x. `LEN32(x)` is a u32 byte length then x. `Z("x")` is the
ASCII bytes of `buridan/v1/x` followed by one 0x00 byte.

## Anchors

| Name                     | Bytes                       | Derivation                                                                                 |
| ------------------------ | --------------------------- | ------------------------------------------------------------------------------------------ |
| `HDR`                    | 47 (stated)                 | v 1 + kind 1 + couple_id 16 + key_class 1 + epoch 4 + device_id 16 + counter 8             |
| `DR`                     | 1265 (stated)               | slot 1 + device_id 16 + sign_pk 32 + kem_pk 1216                                           |
| `ROSTER` entry           | 1275 (stated)               | DR 1265 + status 1 + final_counter 8 + authority 1                                         |
| `ROSTER` in a 1a welcome | 1278 (stated)               | count u16 2 + one entry 1275 + reg_count u8 1 (reg_count is 0, so no registration records) |
| `WELCOME_PT`             | 1352 plus the name (stated) | epoch 4 + CK 32 + couple_nonce 32 + LEN16(name) 2 + name + LEN32(ROSTER) 4 + ROSTER 1278   |
| QR payload               | 84 (stated)                 | qr_v 1 + mode 1 + slot 1 + relay_id 1 + couple_id 16 + s 32 + inviter_fp 32                |

## Further anchors I derive (not stated in the spec)

| Name                                               | Bytes                                                                                          | Derivation                                                                                                                    |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| inner plaintext before padding                     | 61 + 24 x vv_count + payload_len                                                               | inner_v 1 + couple_id 16 + device_id 16 + counter 8 + epoch 4 + hlc 8 + op_type 2 + flags 1 + vv_count 1 + payload_len 4 = 61 |
| padded plaintext                                   | smallest multiple of 256 that is at least the inner length (an exact multiple gets no padding) | "zero padding to a multiple of PAD_BLOCK"                                                                                     |
| `ct`                                               | padded plaintext + 16                                                                          | XChaCha20-Poly1305 tag 16                                                                                                     |
| wire op                                            | 47 + 24 + 4 + len(ct) + 64 = 139 + len(ct)                                                     | HDR, nonce b24, LEN32(ct), sig b64                                                                                            |
| `SIG_OP`                                           | 93 + len(ct)                                                                                   | Z("sig/op") is `buridan/v1/sig/op` (17 bytes) plus 0x00, so 18; then HDR 47, nonce 24, LEN32 prefix 4, ct                     |
| HybridSeal output                                  | 1120 + 24 + len(pt) + 16                                                                       | kct 1120 + nonce 24 + AEAD(pt)                                                                                                |
| welcome blob                                       | 1120 + 24 + (1352 + len(name)) + 16 = 2512 + len(name)                                         | HybridSeal over WELCOME_PT                                                                                                    |
| `pair_id`                                          | 16                                                                                             | KDF output length 16                                                                                                          |
| `jt`, `sk`, `kn`, `mk`, `confirm_key`              | 32                                                                                             | KDF output length 32                                                                                                          |
| `couple_id`, `device_id`                           | 16                                                                                             | first 16 bytes of a SHA-256                                                                                                   |
| `FP`, `VERIFIER`, `JOIN_HASH`, `CONFIRM`, `H_list` | 32                                                                                             | SHA-256 or HMAC-SHA-256 output                                                                                                |
