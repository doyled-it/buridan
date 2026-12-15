#!/usr/bin/env python3
"""Independent second implementation of the Buridan stage 1a envelope vectors.

Written from docs/superpowers/specs/2026-12-09-sync-protocol.md (sections 1 to 4,
6 and 8) and the X-Wing draft known answers only. It does not read or share any
code with the TypeScript implementation.

    verify.py --emit OUT.json     compute every vector from inputs.json
    verify.py --check FILE.json   recompute and compare with a vector file

See core/vectors-check/README.md for the vector file schema.
"""

import argparse
import base64
import hashlib
import hmac
import json
import struct
import sys
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

HERE = Path(__file__).resolve().parent
DEFAULT_INPUTS = HERE.parent / "test" / "vectors" / "inputs.json"
DEFAULT_DRAFT = HERE.parent / "test" / "vectors" / "xwing-draft.json"

SCHEMA = "buridan-sync-1a-vectors/1"
PAD_BLOCK = 256

# ---------------------------------------------------------------------------
# Byte helpers
# ---------------------------------------------------------------------------


def u8(n):
    return int(n).to_bytes(1, "big")


def u16(n):
    return int(n).to_bytes(2, "big")


def u32(n):
    return int(n).to_bytes(4, "big")


def u64(n):
    return int(n).to_bytes(8, "big")


def Z(label):
    """ASCII `buridan/v1/<label>` plus one 0x00 byte."""
    return b"buridan/v1/" + label.encode("ascii") + b"\x00"


def LEN16(x):
    return u16(len(x)) + x


def LEN32(x):
    return u32(len(x)) + x


def sha256(*parts):
    return hashlib.sha256(b"".join(parts)).digest()


def hmac_sha256(key, *parts):
    return hmac.new(key, b"".join(parts), hashlib.sha256).digest()


def b64url(x):
    return base64.urlsafe_b64encode(x).rstrip(b"=").decode("ascii")


# ---------------------------------------------------------------------------
# KDF, ids and layouts (spec 1, 2.1, 2.2)
# ---------------------------------------------------------------------------


def KDF(ikm, salt, label, ctx, n):
    """HKDF-SHA-256(ikm, salt, Z(label) || ctx, n). An empty salt is the RFC 5869
    default (a string of zero bytes), which `cryptography` takes as None."""
    return HKDF(
        algorithm=hashes.SHA256(),
        length=n,
        salt=salt if salt else None,
        info=Z(label) + ctx,
    ).derive(ikm)


def origin_of(host):
    """`origin` is LEN16 of the lowercase Host value, including any non-default
    port. One rule for SIG_CREATE, SIG_HTTP and SIG_WS."""
    return LEN16(host.lower().encode("ascii"))


def device_id(sign_pk):
    return sha256(Z("device-id"), sign_pk)[:16]


def couple_id(couple_nonce):
    return sha256(Z("couple-id"), couple_nonce)[:16]


def DR(slot, sign_pk, kem_pk):
    assert len(sign_pk) == 32 and len(kem_pk) == 1216
    return u8(slot) + device_id(sign_pk) + sign_pk + kem_pk


def FP(dr):
    return sha256(Z("dr-fp"), dr)


def H_list(items):
    return sha256(u16(len(items)), *[LEN32(i) for i in items])


def roster_entry(dr, status, final_counter, authority):
    return dr + u8(status) + u64(final_counter) + u8(authority)


def ROSTER(entries):
    """1a: reg_count is always 0 (registration records are 1b)."""
    return u16(len(entries)) + b"".join(entries) + u8(0)


def HDR(v, kind, couple, key_class, epoch, dev, counter):
    return u8(v) + u8(kind) + couple + u8(key_class) + u32(epoch) + dev + u64(counter)


# ---------------------------------------------------------------------------
# XChaCha20-Poly1305: hand-written HChaCha20 plus the library ChaCha20Poly1305
# ---------------------------------------------------------------------------

_M32 = 0xFFFFFFFF


def _rotl(v, c):
    return ((v << c) & _M32) | (v >> (32 - c))


def _quarter(s, a, b, c, d):
    s[a] = (s[a] + s[b]) & _M32
    s[d] = _rotl(s[d] ^ s[a], 16)
    s[c] = (s[c] + s[d]) & _M32
    s[b] = _rotl(s[b] ^ s[c], 12)
    s[a] = (s[a] + s[b]) & _M32
    s[d] = _rotl(s[d] ^ s[a], 8)
    s[c] = (s[c] + s[d]) & _M32
    s[b] = _rotl(s[b] ^ s[c], 7)


def hchacha20(key, nonce16):
    assert len(key) == 32 and len(nonce16) == 16
    s = [0x61707865, 0x3320646E, 0x79622D32, 0x6B206574]
    s += list(struct.unpack("<8I", key))
    s += list(struct.unpack("<4I", nonce16))
    for _ in range(10):
        _quarter(s, 0, 4, 8, 12)
        _quarter(s, 1, 5, 9, 13)
        _quarter(s, 2, 6, 10, 14)
        _quarter(s, 3, 7, 11, 15)
        _quarter(s, 0, 5, 10, 15)
        _quarter(s, 1, 6, 11, 12)
        _quarter(s, 2, 7, 8, 13)
        _quarter(s, 3, 4, 9, 14)
    return struct.pack("<8I", *(s[0:4] + s[12:16]))


def xchacha_seal(key, nonce24, aad, pt):
    """AEAD output is ciphertext followed by the 16 byte tag."""
    assert len(key) == 32 and len(nonce24) == 24
    subkey = hchacha20(key, nonce24[:16])
    return ChaCha20Poly1305(subkey).encrypt(b"\x00\x00\x00\x00" + nonce24[16:], pt, aad)


def xchacha_open(key, nonce24, aad, ct):
    subkey = hchacha20(key, nonce24[:16])
    return ChaCha20Poly1305(subkey).decrypt(b"\x00\x00\x00\x00" + nonce24[16:], ct, aad)


# ---------------------------------------------------------------------------
# HybridSeal (spec 1). Python has no ML-KEM: kct and ss come from the draft.
# ---------------------------------------------------------------------------


def hybrid_key(ss, extra, aad):
    return KDF(ss + extra, b"", "hseal", sha256(aad), 32)


def hybrid_seal(kct, ss, extra, aad, nonce24, pt):
    assert len(kct) == 1120 and len(ss) == 32
    key = hybrid_key(ss, extra, aad)
    return kct + nonce24 + xchacha_seal(key, nonce24, aad, pt)


# ---------------------------------------------------------------------------
# Ed25519: signing through the library, strict verification written here
# ---------------------------------------------------------------------------

P = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493
D = (-121665 * pow(121666, P - 2, P)) % P
SQRT_M1 = pow(2, (P - 1) // 4, P)


def _recover_x(y, sign):
    """Return x for the curve point with this y and sign bit, or None."""
    x2 = ((y * y - 1) * pow(D * y * y + 1, P - 2, P)) % P
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (P + 3) // 8, P)
    if (x * x - x2) % P != 0:
        x = (x * SQRT_M1) % P
    if (x * x - x2) % P != 0:
        return None
    if (x & 1) != sign:
        x = P - x
    return x


def _decode_point(b, canonical):
    """RFC 8032 5.1.3. With canonical=True a y that is not below p is rejected."""
    if len(b) != 32:
        return None
    n = int.from_bytes(b, "little")
    sign = n >> 255
    y = n & ((1 << 255) - 1)
    if canonical and y >= P:
        return None
    y %= P
    x = _recover_x(y, sign)
    if x is None:
        return None
    return (x, y, 1, (x * y) % P)


def _add(p1, p2):
    a = ((p1[1] - p1[0]) * (p2[1] - p2[0])) % P
    b = ((p1[1] + p1[0]) * (p2[1] + p2[0])) % P
    c = (2 * p1[3] * p2[3] * D) % P
    d = (2 * p1[2] * p2[2]) % P
    e, f, g, h = b - a, d - c, d + c, b + a
    return ((e * f) % P, (g * h) % P, (f * g) % P, (e * h) % P)


def _mul(s, pt):
    q = (0, 1, 1, 0)
    while s > 0:
        if s & 1:
            q = _add(q, pt)
        pt = _add(pt, pt)
        s >>= 1
    return q


def _eq(p1, p2):
    if (p1[0] * p2[2] - p2[0] * p1[2]) % P != 0:
        return False
    return (p1[1] * p2[2] - p2[1] * p1[2]) % P == 0


_BY = (4 * pow(5, P - 2, P)) % P
_BX = _recover_x(_BY, 0)
BASE = (_BX, _BY, 1, (_BX * _BY) % P)
IDENTITY = (0, 1, 1, 0)


def is_small_order(pt):
    """True when [8]pt is the identity (order divides 8)."""
    return _eq(_mul(8, pt), IDENTITY)


def strict_verify(pk, msg, sig):
    """Strict RFC 8032 5.1.7 verification, cofactorless, and nothing more.

    Rejects: wrong lengths, S >= L, A or R that is not a canonical encoding of a
    curve point (y >= p, off curve, or x = 0 with the sign bit set). Returns
    (accepted, reason). It does NOT reject small-order keys: the spec does not
    ask for it, so those cases are informational vectors."""
    if len(pk) != 32 or len(sig) != 64:
        return False, "bad length"
    s = int.from_bytes(sig[32:], "little")
    if s >= L:
        return False, "S >= L"
    a_pt = _decode_point(pk, True)
    if a_pt is None:
        return False, "A not a canonical point encoding"
    r_pt = _decode_point(sig[:32], True)
    if r_pt is None:
        return False, "R not a canonical point encoding"
    k = int.from_bytes(hashlib.sha512(sig[:32] + pk + msg).digest(), "little") % L
    if _eq(_mul(s, BASE), _add(r_pt, _mul(k, a_pt))):
        return True, "ok"
    return False, "equation fails"


def ed_pub(seed):
    return (
        Ed25519PrivateKey.from_private_bytes(seed)
        .public_key()
        .public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    )


def ed_sign(seed, msg):
    return Ed25519PrivateKey.from_private_bytes(seed).sign(msg)


def openssl_verify(pk, msg, sig):
    """The `cryptography` library (OpenSSL). Returns (accepted, detail)."""
    try:
        Ed25519PublicKey.from_public_bytes(pk).verify(sig, msg)
        return True, "accepted"
    except InvalidSignature:
        return False, "InvalidSignature"
    except ValueError as e:
        return False, "ValueError: " + str(e)


# ---------------------------------------------------------------------------
# Vector computation
# ---------------------------------------------------------------------------


TOMBSTONE_SKEW_MS = 300000  # app-runtime design 6.7: five minutes, the HTTP window


def tombstone_outcome(roster, our_couple, now_ms, t_couple, t_deleted_at, t_device, t_sig):
    """What a client must answer for a leave tombstone: "ok" or one reason.

    `roster` maps device_id to sign_pk. The key is the roster's, never the
    tombstone's; a revoked device is still on the roster. Order of checks:
    malformed, wrong_couple, from_the_future, unknown_device, bad_signature."""
    if len(t_couple) != 16 or len(t_device) != 16 or len(t_sig) != 64:
        return "malformed"
    if not 0 <= t_deleted_at < 2**64:
        return "malformed"
    if t_couple != our_couple:
        return "wrong_couple"
    if t_deleted_at > now_ms + TOMBSTONE_SKEW_MS:
        return "from_the_future"
    pk = roster.get(t_device)
    if pk is None:
        return "unknown_device"
    accepted, _ = strict_verify(pk, Z("sig/leave") + t_couple + u64(t_deleted_at), t_sig)
    return "ok" if accepted else "bad_signature"


class Out:
    """Collects vectors. Values are bytes (stored as lowercase hex) or str for
    fields whose name ends in `_text` (stored as is)."""

    def __init__(self):
        self.vectors = {}
        self.ed25519 = {}
        self.openssl = {}

    @staticmethod
    def _fields(fields):
        out = {}
        for k, v in fields.items():
            if k == "informational":
                assert v is True
                out[k] = True
            elif k.endswith("_text"):
                assert isinstance(v, str), k
                out[k] = v
            else:
                assert isinstance(v, (bytes, bytearray)), k
                out[k] = bytes(v).hex()
        return out

    def add(self, vid, **fields):
        assert vid not in self.vectors, vid
        self.vectors[vid] = self._fields(fields)

    def add_ed(self, vid, **fields):
        assert vid not in self.ed25519, vid
        self.ed25519[vid] = self._fields(fields)


def load_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def hx(s):
    return bytes.fromhex(s)


def resolve_payload(spec, parties):
    if "hex" in spec:
        return hx(spec["hex"])
    if "utf8" in spec:
        return spec["utf8"].encode("utf-8")
    if "utf8_repeat" in spec:
        unit = spec["utf8_repeat"]["unit"].encode("utf-8")
        n = spec["utf8_repeat"]["bytes"]
        return (unit * (n // len(unit) + 1))[:n]
    if "device_add_for" in spec:
        # 0x0001 device_add: DR || authority u8 || req_id b16 || rec_sig b64
        # (1a: authority 1, req_id and rec_sig zero)
        return parties[spec["device_add_for"]]["dr"] + u8(1) + b"\x00" * 16 + b"\x00" * 64
    raise ValueError("unknown payload spec %r" % (spec,))


def compute(inputs, draft):
    out = Out()
    dv = draft["vectors"]
    origin = origin_of(inputs["relay_host"])

    # --- parties --------------------------------------------------------
    parties = {}
    for name in ("creator", "joiner", "third"):
        spec = inputs[name]
        draft_vec = dv[spec["xwing_draft_index"]]
        if spec["xwing_seed"] != draft_vec["seed"]:
            raise SystemExit(
                "inputs.%s.xwing_seed is not draft vector %d's seed"
                % (name, spec["xwing_draft_index"])
            )
        seed = hx(spec["sign_seed"])
        sign_pk = ed_pub(seed)
        kem_pk = hx(draft_vec["pk"])
        dr = DR(spec["slot"], sign_pk, kem_pk)
        parties[name] = {
            "seed": seed,
            "sign_pk": sign_pk,
            "kem_pk": kem_pk,
            "slot": spec["slot"],
            "id": device_id(sign_pk),
            "dr": dr,
            "fp": FP(dr),
            "draft": draft_vec,
            "name": spec.get("display_name", ""),
            "model": spec.get("device_model", ""),
        }

    couple_nonce = hx(inputs["couple_nonce"])
    cid = couple_id(couple_nonce)
    ck = hx(inputs["ck_1"])
    s = hx(inputs["s"])

    out.add("origin", host_text=inputs["relay_host"], origin=origin)
    out.add("id.couple", couple_nonce=couple_nonce, couple_id=cid)
    out.add(
        "id.couple_other",
        couple_nonce=hx(inputs["couple_nonce_other"]),
        couple_id=couple_id(hx(inputs["couple_nonce_other"])),
    )
    for name, p in parties.items():
        out.add("id.device." + name, sign_seed=p["seed"], sign_pk=p["sign_pk"], device_id=p["id"])
        out.add(
            "dr." + name,
            slot=u8(p["slot"]),
            device_id=p["id"],
            sign_pk=p["sign_pk"],
            kem_pk=p["kem_pk"],
            dr=p["dr"],
            fp=p["fp"],
        )

    A, B = parties["creator"], parties["joiner"]

    # --- rosters ----------------------------------------------------------
    welcome_roster = ROSTER([roster_entry(A["dr"], 0, 0, 0)])
    two_roster = ROSTER(
        [roster_entry(A["dr"], 0, 0, 0), roster_entry(B["dr"], 0, 0, 1)]
    )
    out.add(
        "roster.welcome",
        entry=roster_entry(A["dr"], 0, 0, 0),
        roster=welcome_roster,
    )
    out.add(
        "roster.two_devices",
        entry_creator=roster_entry(A["dr"], 0, 0, 0),
        entry_joiner=roster_entry(B["dr"], 0, 0, 1),
        roster=two_roster,
    )

    # --- length anchors ----------------------------------------------------
    qr_probe = u8(1) + u8(1) + u8(1) + u8(0) + cid + s + A["fp"]
    out.add(
        "anchor.lengths",
        hdr=u16(47),
        dr=u16(1265),
        roster_entry=u16(1275),
        welcome_roster=u16(1278),
        welcome_pt_fixed=u16(1352),
        qr=u16(84),
        measured_hdr=u16(len(HDR(1, 1, cid, 0, 1, A["id"], 1))),
        measured_dr=u16(len(A["dr"])),
        measured_roster_entry=u16(len(roster_entry(A["dr"], 0, 0, 0))),
        measured_welcome_roster=u16(len(welcome_roster)),
        measured_welcome_pt_fixed=u16(len(u32(1) + ck + couple_nonce + LEN16(b"") + LEN32(welcome_roster))),
        measured_qr=u16(len(qr_probe)),
    )

    # --- KDF per label -----------------------------------------------------
    def kdf_vec(vid, ikm, salt, label, ctx, n):
        out.add(
            vid,
            ikm=ikm,
            salt=salt,
            label_text=label,
            ctx=ctx,
            n=u8(n),
            info=Z(label) + ctx,
            out=KDF(ikm, salt, label, ctx, n),
        )

    jt = KDF(s, b"", "pair-join", cid, 32)
    sk = KDF(s, b"", "pair-seal", cid, 32)
    kn = KDF(s, b"", "pair-name", cid, 32)
    mk = KDF(s, b"", "pair-mac", cid, 32)
    pair_id = KDF(s, b"", "pair-id", cid, 16)
    kdf_vec("kdf.pair-join", s, b"", "pair-join", cid, 32)
    kdf_vec("kdf.pair-seal", s, b"", "pair-seal", cid, 32)
    kdf_vec("kdf.pair-name", s, b"", "pair-name", cid, 32)
    kdf_vec("kdf.pair-mac", s, b"", "pair-mac", cid, 32)
    kdf_vec("kdf.pair-id", s, b"", "pair-id", cid, 16)
    kdf_vec("kdf.pair-confirm", ck, b"", "pair-confirm", cid, 32)
    hs = inputs["hybrid_standalone"]
    hs_draft = dv[hs["xwing_draft_index"]]
    hs_extra = hx(hs["extra"])
    hs_aad = hx(hs["aad"])
    kdf_vec(
        "kdf.hseal",
        hx(hs_draft["ss"]) + hs_extra,
        b"",
        "hseal",
        sha256(hs_aad),
        32,
    )
    out.add(
        "kdf.h_list",
        item1=hx(inputs["h_list_items"][0]),
        item2=hx(inputs["h_list_items"][1]),
        out=H_list([hx(i) for i in inputs["h_list_items"]]),
    )

    # --- operations (spec 3.1, 3.2) -----------------------------------------
    for spec in inputs["ops"]:
        author = parties[spec["author"]]
        counter = int(spec["counter"])
        hdr = HDR(1, 1, cid, 0, 1, author["id"], counter)
        vv = b"".join(
            parties[e["device"]]["id"] + u64(int(e["counter"])) for e in spec["vv"]
        )
        payload = resolve_payload(spec["payload"], parties)
        inner = (
            u8(1) + cid + author["id"] + u64(counter) + u32(1)
            + u64(int(spec["hlc"]))
            + u16(spec["op_type"]) + u8(spec["flags"])
            + u8(len(spec["vv"])) + vv
            + u32(len(payload)) + payload
        )
        padded = inner + b"\x00" * (-len(inner) % PAD_BLOCK)
        nonce = hx(spec["nonce"])
        aad = Z("op-aad") + hdr
        ct = xchacha_seal(ck, nonce, aad, padded)
        sig_input = Z("sig/op") + hdr + nonce + LEN32(ct)
        sig = ed_sign(author["seed"], sig_input)
        wire = hdr + nonce + LEN32(ct) + sig
        assert len(ct) == len(padded) + 16
        assert len(wire) == 139 + len(ct)
        out.add(
            "op." + spec["id"],
            key=ck,
            author_device_id=author["id"],
            counter=u64(counter),
            hlc=u64(int(spec["hlc"])),
            op_type=u16(spec["op_type"]),
            flags=u8(spec["flags"]),
            vv=vv,
            payload=payload,
            hdr=hdr,
            aad_op=aad,
            inner=inner,
            padded_plaintext=padded,
            nonce=nonce,
            ct=ct,
            ct_sha256=sha256(ct),
            sig_op_input=sig_input,
            sig=sig,
            wire=wire,
            wire_b64url_text=b64url(wire),
        )

    # --- HybridSeal standalone (spec 1) ------------------------------------
    hs_pk = hx(hs_draft["pk"])
    if hs["msg_rand"] != hs_draft["eseed"]:
        raise SystemExit("inputs.hybrid_standalone.msg_rand is not the draft eseed")
    hs_kct = hx(hs_draft["ct"])[:1120]
    hs_ss = hx(hs_draft["ss"])
    hs_nonce = hx(hs["nonce"])
    hs_pt = hx(hs["pt"])
    hs_key = hybrid_key(hs_ss, hs_extra, hs_aad)
    hs_sealed = hybrid_seal(hs_kct, hs_ss, hs_extra, hs_aad, hs_nonce, hs_pt)
    out.add(
        "hybrid.standalone",
        kem_pk=hs_pk,
        msg_rand=hx(hs["msg_rand"]),
        kct=hs_kct,
        ss=hs_ss,
        extra=hs_extra,
        aad=hs_aad,
        aad_sha256=sha256(hs_aad),
        key=hs_key,
        nonce=hs_nonce,
        pt=hs_pt,
        aead=xchacha_seal(hs_key, hs_nonce, hs_aad, hs_pt),
        sealed=hs_sealed,
    )

    # --- HTTP and relay signatures (spec 2.2) --------------------------------
    create_ts = int(inputs["create"]["ts"])
    sig_create_in = Z("sig/create") + cid + couple_nonce + A["dr"] + u64(create_ts) + origin
    out.add(
        "sig.create",
        couple_id=cid,
        couple_nonce=couple_nonce,
        dr=A["dr"],
        ts=u64(create_ts),
        origin=origin,
        input=sig_create_in,
        sig=ed_sign(A["seed"], sig_create_in),
    )
    http = inputs["http"]
    body = hx(http["body"])
    sig_http_in = (
        Z("sig/http") + origin
        + LEN16(http["method"].encode("ascii")) + LEN16(http["path"].encode("ascii"))
        + u64(int(http["ts"])) + sha256(body)
    )
    out.add(
        "sig.http",
        origin=origin,
        method=http["method"].encode("ascii"),
        path=http["path"].encode("ascii"),
        ts=u64(int(http["ts"])),
        body=body,
        body_sha256=sha256(body),
        input=sig_http_in,
        sig=ed_sign(A["seed"], sig_http_in),
    )
    ws = inputs["ws"]
    ws_nonce = hx(ws["nonce"])
    sig_ws_in = (
        Z("sig/ws") + cid + origin + ws_nonce + A["id"]
        + u8(ws["proto"]) + u32(ws["epoch"]) + u64(int(ws["since"]))
    )
    out.add(
        "sig.ws",
        couple_id=cid,
        origin=origin,
        nonce=ws_nonce,
        device_id=A["id"],
        proto=u8(ws["proto"]),
        epoch=u32(ws["epoch"]),
        since=u64(int(ws["since"])),
        input=sig_ws_in,
        sig=ed_sign(A["seed"], sig_ws_in),
    )
    deleted_at = int(inputs["leave"]["deleted_at"])
    sig_leave_in = Z("sig/leave") + cid + u64(deleted_at)
    out.add(
        "sig.leave",
        couple_id=cid,
        deleted_at=u64(deleted_at),
        input=sig_leave_in,
        sig=ed_sign(A["seed"], sig_leave_in),
    )

    # --- leave tombstones (app-runtime design 6.7) -----------------------------
    # Our couple is `cid`, our roster the creator and the joiner. Each mutation breaks
    # one rule. Every vector is checked against an independent verifier below, so the
    # stated outcome is the outcome of the rule, not of the writer.
    cid_other = couple_id(hx(inputs["couple_nonce_other"]))
    now_ms = int(inputs["leave"]["now_ms"])
    assert deleted_at <= now_ms
    tomb_roster = {A["id"]: A["sign_pk"], B["id"]: B["sign_pk"]}
    bound_at = now_ms + TOMBSTONE_SKEW_MS
    valid_sig = ed_sign(A["seed"], sig_leave_in)
    flipped_sig = bytes([valid_sig[0] ^ 1]) + valid_sig[1:]

    def tomb(vid, expect, signer, t_couple, t_at, t_sig=None, t_device=None):
        msg = Z("sig/leave") + t_couple + u64(t_at)
        sig = ed_sign(signer["seed"], msg) if t_sig is None else t_sig
        device = signer["id"] if t_device is None else t_device
        got = tombstone_outcome(tomb_roster, cid, now_ms, t_couple, t_at, device, sig)
        assert got == expect, (vid, expect, got)
        out.add(
            vid,
            couple_id=cid,
            now_ms=u64(now_ms),
            t_couple_id=t_couple,
            t_deleted_at=u64(t_at),
            t_device_id=device,
            t_leave_sig=sig,
            input=msg,
            expect_text=expect,
        )

    tomb("tombstone.valid", "ok", A, cid, deleted_at)
    tomb("tombstone.at_skew_bound", "ok", A, cid, bound_at)
    tomb("tombstone.malformed", "malformed", A, cid, deleted_at, t_sig=valid_sig[:63])
    tomb("tombstone.wrong_couple", "wrong_couple", A, cid_other, deleted_at)
    tomb("tombstone.unknown_device", "unknown_device", parties["third"], cid, deleted_at)
    tomb("tombstone.bad_signature", "bad_signature", A, cid, deleted_at, t_sig=flipped_sig)
    tomb("tombstone.from_the_future", "from_the_future", A, cid, bound_at + 1)

    # --- pairing (spec 6) ----------------------------------------------------
    verifier = sha256(Z("pair-verifier"), jt)
    out.add("pair.derive", s=s, couple_id=cid, jt=jt, sk=sk, kn=kn, mk=mk, pair_id=pair_id)
    out.add("pair.verifier", jt=jt, verifier=verifier)

    qr = u8(1) + u8(1) + u8(1) + u8(0) + cid + s + A["fp"]
    assert len(qr) == 84
    out.add(
        "pair.qr",
        couple_id=cid,
        s=s,
        inviter_fp=A["fp"],
        qr=qr,
        qr_b64url_text=b64url(qr),
    )

    pairing = inputs["pairing"]
    name_nonce = hx(pairing["name_nonce"])
    name_pt = LEN16(B["name"].encode("utf-8")) + LEN16(B["model"].encode("utf-8"))
    assert len(B["name"].encode("utf-8")) <= 64 and len(B["model"].encode("utf-8")) <= 64
    aad_name = Z("join-name-aad") + cid + B["id"]
    name_ct = xchacha_seal(kn, name_nonce, aad_name, name_pt)
    out.add(
        "pair.name",
        kn=kn,
        name_nonce=name_nonce,
        aad_name=aad_name,
        name_pt=name_pt,
        name_ct=name_ct,
    )

    join_core = cid + pair_id + B["dr"] + name_nonce + LEN32(name_ct)
    join_mac_in = Z("join-mac") + join_core
    mac = hmac_sha256(mk, join_mac_in)
    sig_join_in = Z("sig/join") + join_core
    sig_join = ed_sign(B["seed"], sig_join_in)
    join_hash_in = Z("join-hash") + join_core + mac + sig_join
    join_hash = sha256(join_hash_in)
    out.add(
        "pair.join",
        pair_id=pair_id,
        dr_joiner=B["dr"],
        name_nonce=name_nonce,
        name_ct=name_ct,
        mk=mk,
        join_mac_input=join_mac_in,
        mac=mac,
        sig_join_input=sig_join_in,
        sig_join=sig_join,
        join_hash_input=join_hash_in,
        join_hash=join_hash,
    )

    welcome_name = A["name"].encode("utf-8")
    assert len(welcome_name) <= 64
    welcome_pt = u32(1) + ck + couple_nonce + LEN16(welcome_name) + LEN32(welcome_roster)
    assert len(welcome_pt) == 1352 + len(welcome_name)
    aad_welcome = Z("welcome-aad") + cid + pair_id + A["id"] + B["id"] + B["fp"]
    w_draft = dv[pairing["welcome_xwing_draft_index"]]
    if w_draft["pk"] != B["draft"]["pk"]:
        raise SystemExit("welcome draft vector is not the joiner's X-Wing key")
    if pairing["welcome_msg_rand"] != w_draft["eseed"]:
        raise SystemExit("inputs.pairing.welcome_msg_rand is not the draft eseed")
    w_kct = hx(w_draft["ct"])[:1120]
    w_ss = hx(w_draft["ss"])
    w_nonce = hx(pairing["welcome_nonce"])
    w_key = hybrid_key(w_ss, sk, aad_welcome)
    welcome = hybrid_seal(w_kct, w_ss, sk, aad_welcome, w_nonce, welcome_pt)
    assert len(welcome) == 1120 + 24 + len(welcome_pt) + 16
    welcome_hash = sha256(welcome)
    out.add(
        "pair.welcome",
        epoch=u32(1),
        ck=ck,
        couple_nonce=couple_nonce,
        inviter_name=welcome_name,
        roster=welcome_roster,
        welcome_pt=welcome_pt,
        aad_welcome=aad_welcome,
        kem_pk_joiner=B["kem_pk"],
        msg_rand=hx(pairing["welcome_msg_rand"]),
        kct=w_kct,
        ss=w_ss,
        sk=sk,
        key=w_key,
        nonce=w_nonce,
        welcome=welcome,
        welcome_sha256=welcome_hash,
    )

    sig_welcome_in = (
        Z("sig/welcome") + cid + pair_id + A["fp"] + B["fp"] + join_hash + welcome_hash
    )
    out.add(
        "pair.sig_welcome",
        fp_inviter=A["fp"],
        fp_joiner=B["fp"],
        join_hash=join_hash,
        welcome_sha256=welcome_hash,
        input=sig_welcome_in,
        sig=ed_sign(A["seed"], sig_welcome_in),
    )

    confirm_key = KDF(ck, b"", "pair-confirm", cid, 32)
    confirm_in = Z("pair-confirm-mac") + cid + pair_id + join_hash + welcome_hash
    out.add(
        "pair.confirm",
        confirm_key=confirm_key,
        input=confirm_in,
        confirm=hmac_sha256(confirm_key, confirm_in),
    )

    # --- Ed25519 canonicality cases ------------------------------------------
    ed_cases(out, inputs, parties)
    return out


def clamped_scalar(seed):
    """The secret scalar a of an Ed25519 seed (RFC 8032 5.1.5)."""
    a = bytearray(hashlib.sha512(seed).digest()[:32])
    a[0] &= 248
    a[31] &= 127
    a[31] |= 64
    return int.from_bytes(a, "little")


def sign_with_identity_r(seed, msg, r_bytes):
    """A valid signature (honest key) whose R is the identity point written as
    `r_bytes` (canonical or not). With R = identity the equation reads
    [S]B = [k]A, so S = k * a mod L, where k hashes the bytes as written."""
    pk = ed_pub(seed)
    k = int.from_bytes(hashlib.sha512(r_bytes + pk + msg).digest(), "little") % L
    return r_bytes + ((k * clamped_scalar(seed)) % L).to_bytes(32, "little")


def sign_with_identity_a(r_scalar):
    """A signature under the identity point written as `a_bytes`. With A = the
    identity, [k]A vanishes for every k, so any (R = [r]B, S = r) verifies."""
    r = r_scalar % L
    return _encode(_mul(r, BASE)) + r.to_bytes(32, "little")


IDENTITY_CANONICAL = (1).to_bytes(32, "little")  # y = 1, sign 0
IDENTITY_NONCANONICAL = (P + 1).to_bytes(32, "little")  # y = p + 1 reduces to 1


def ed_cases(out, inputs, parties):
    msg = hx(inputs["ed25519"]["message"])
    r_scalar = int.from_bytes(hx(inputs["ed25519"]["r_scalar"]), "big")
    A = parties["creator"]

    def case(cid_, why, pk, sig, informational=False):
        strict_ok, strict_detail = strict_verify(pk, msg, sig)
        ssl_ok, ssl_detail = openssl_verify(pk, msg, sig)
        fields = dict(pk=pk, msg=msg, sig=sig, accept=u8(1 if strict_ok else 0))
        if informational:
            fields["informational"] = True
        out.add_ed(cid_, **fields)
        out.openssl[cid_] = {
            "reason": why,
            "informational": informational,
            "strict_accepts": strict_ok,
            "strict_detail": strict_detail,
            "small_order_pk": is_small_order_safe(pk),
            "openssl_accepts": ssl_ok,
            "openssl_detail": ssl_detail,
            "differs_from_strict": ssl_ok != strict_ok,
        }

    # Control: an honest signature.
    good = ed_sign(A["seed"], msg)
    case("ed25519.valid", "control: honest signature by the creator key", A["sign_pk"], good)

    # (a) S >= L, everything else valid: add L to S (same value mod L).
    s_plus_l = int.from_bytes(good[32:], "little") + L
    assert s_plus_l < 2**256
    case(
        "ed25519.s_ge_l",
        "honest key, canonical R, S replaced by S + L",
        A["sign_pk"],
        good[:32] + s_plus_l.to_bytes(32, "little"),
    )

    # (b) Non-canonical A, everything else valid. A non-canonical encoding needs
    # y < 19, and no signature can be built for such a point unless its discrete
    # log is known, which holds only for the identity. So A is the identity
    # written with y = p + 1, and R = [r]B (a full-order point), S = r form a
    # valid signature under the equation. The canonical twin (A written with
    # y = 1) with the same R and S verifies under strict RFC 8032, so the only
    # fault is the encoding of A.
    sig_a = sign_with_identity_a(r_scalar)
    case(
        "ed25519.a_noncanonical",
        "A is the identity written with y = p + 1; R = [r]B canonical, S = r",
        IDENTITY_NONCANONICAL,
        sig_a,
    )

    # (c) Non-canonical R, everything else valid: an honest key and an honest S.
    # R is the identity written with y = p + 1 and S = k * a mod L with k hashed
    # over those bytes. The twin with R written canonically (y = 1) and its own S
    # verifies, so the only fault is the encoding of R.
    case(
        "ed25519.r_noncanonical",
        "honest key; R is the identity written with y = p + 1; S = k * a mod L",
        A["sign_pk"],
        sign_with_identity_r(A["seed"], msg, IDENTITY_NONCANONICAL),
    )

    # Informational: a small-order key with everything canonical. Bare RFC 8032
    # accepts it; the spec text does not say to reject it. Records noble's and
    # OpenSSL's behaviour only.
    case(
        "ed25519.small_order_identity",
        "A = R = identity (canonical), S = 0: valid under the bare RFC 8032 equation",
        IDENTITY_CANONICAL,
        IDENTITY_CANONICAL + (0).to_bytes(32, "little"),
        informational=True,
    )


def is_small_order_safe(pk):
    pt = _decode_point(pk, False)
    return pt is not None and is_small_order(pt)


def _encode(pt):
    zinv = pow(pt[2], P - 2, P)
    x = (pt[0] * zinv) % P
    y = (pt[1] * zinv) % P
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------


def document(out):
    return {
        "schema": SCHEMA,
        "vectors": out.vectors,
        "ed25519": out.ed25519,
        "openssl_differences": out.openssl,
    }


def short(v, n=96):
    return v if len(v) <= n else v[: n // 2] + "..." + v[-n // 2 :] + " (%d chars)" % len(v)


def compare(expected, got):
    """Print every mismatch by vector id; return the mismatch count."""
    bad = 0
    if got.get("schema") != SCHEMA:
        print("MISMATCH schema: expected %r got %r" % (SCHEMA, got.get("schema")))
        bad += 1
    for section in ("vectors", "ed25519"):
        exp_sec = expected[section]
        got_sec = got.get(section)
        if not isinstance(got_sec, dict):
            print("MISSING section %r in the file" % section)
            bad += 1
            continue
        for vid, exp in exp_sec.items():
            if vid not in got_sec:
                print("MISSING %s.%s: not in the file" % (section, vid))
                bad += 1
                continue
            g = got_sec[vid]
            if exp.get("informational") is True:
                # Records a verifier's behaviour: only the construction is
                # compared, never `accept` or any note the writer adds.
                if g.get("informational") is not True:
                    print("MISMATCH %s: informational must be true" % vid)
                    bad += 1
                for field in ("pk", "msg", "sig"):
                    if g.get(field) != exp[field]:
                        print(
                            "MISMATCH %s: %s\n    python: %s\n    file:   %s"
                            % (vid, field, short(exp[field]), short(str(g.get(field))))
                        )
                        bad += 1
                continue
            for field, ev in exp.items():
                if field not in g:
                    print("MISSING %s: field %s" % (vid, field))
                    bad += 1
                elif g[field] != ev:
                    print(
                        "MISMATCH %s: %s\n    python: %s\n    file:   %s"
                        % (vid, field, short(ev), short(str(g[field])))
                    )
                    bad += 1
            for field in g:
                if field not in exp:
                    print("EXTRA %s: field %s is not in the schema" % (vid, field))
                    bad += 1
        for vid in got_sec:
            if vid not in exp_sec:
                print("EXTRA %s.%s: not reproduced by this script" % (section, vid))
                bad += 1
    return bad


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--emit", metavar="OUT", help="write all vectors to OUT")
    mode.add_argument("--check", metavar="FILE", help="recompute and compare with FILE")
    ap.add_argument("--inputs", default=str(DEFAULT_INPUTS), help="inputs.json path")
    ap.add_argument("--draft", default=str(DEFAULT_DRAFT), help="xwing-draft.json path")
    args = ap.parse_args(argv)

    out = compute(load_json(args.inputs), load_json(args.draft))
    doc = document(out)

    if args.emit:
        with open(args.emit, "w", encoding="utf-8") as f:
            json.dump(doc, f, indent=2, ensure_ascii=False)
            f.write("\n")
        n = len(doc["vectors"]) + len(doc["ed25519"])
        print("wrote %d vectors to %s" % (n, args.emit))
        diff = [k for k, v in doc["openssl_differences"].items() if v["differs_from_strict"]]
        print("OpenSSL disagrees with strict RFC 8032 on: %s" % (", ".join(diff) or "nothing"))
        return 0

    got = load_json(args.check)
    bad = compare(doc, got)
    ts_only = {k: v for k, v in got.items() if k not in ("schema", "vectors", "ed25519")}
    for k, v in ts_only.items():
        size = len(v) if hasattr(v, "__len__") else 1
        print("note: section %r (%d entries) is not reproduced here" % (k, size))
    total = len(doc["vectors"]) + len(doc["ed25519"])
    if bad:
        print("FAILED: %d problem(s) across %d expected vectors" % (bad, total))
        return 1
    print("OK: %d vectors reproduced byte for byte" % total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
