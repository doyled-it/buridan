"""Self-tests for verify.py: length anchors, primitives against published known
answers, and the X-Wing draft vectors' internal consistency.

Run: python -m unittest core/vectors-check/test_verify.py  (or discover from
inside core/vectors-check). Needs only `cryptography`; `pynacl` is used as an
extra cross-check when it is installed.
"""

import contextlib
import hashlib
import hmac
import io
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import verify as v  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey  # noqa: E402

INPUTS = v.load_json(v.DEFAULT_INPUTS)
DRAFT = v.load_json(v.DEFAULT_DRAFT)


def x25519_pub(scalar):
    return (
        X25519PrivateKey.from_private_bytes(scalar)
        .public_key()
        .public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    )


def read_text(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def hkdf_by_hand(ikm, salt, info, n):
    """RFC 5869 written out, to check the library call in verify.KDF."""
    prk = hmac.new(salt if salt else b"\x00" * 32, ikm, hashlib.sha256).digest()
    okm, t, i = b"", b"", 1
    while len(okm) < n:
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest()
        okm += t
        i += 1
    return okm[:n]


class Anchors(unittest.TestCase):
    """The numbers in anchors.md, derived from the spec text."""

    def setUp(self):
        self.out = v.compute(INPUTS, DRAFT)

    def test_stated_lengths(self):
        a = self.out.vectors["anchor.lengths"]
        self.assertEqual(int(a["hdr"], 16), 47)
        self.assertEqual(int(a["dr"], 16), 1265)
        self.assertEqual(int(a["roster_entry"], 16), 1275)
        self.assertEqual(int(a["welcome_roster"], 16), 1278)
        self.assertEqual(int(a["welcome_pt_fixed"], 16), 1352)
        self.assertEqual(int(a["qr"], 16), 84)

    def test_measured_equals_stated(self):
        a = self.out.vectors["anchor.lengths"]
        for k in ("hdr", "dr", "roster_entry", "welcome_roster", "welcome_pt_fixed", "qr"):
            self.assertEqual(a[k], a["measured_" + k], k)

    def test_raw_byte_counts(self):
        self.assertEqual(len(v.sha256(b"")), 32)  # b32
        self.assertEqual(len(bytes(24)), 24)  # b24 is 24 raw bytes
        self.assertEqual(len(bytes(64)), 64)  # b64 is 64 raw bytes
        sig = bytes.fromhex(self.out.vectors["op.empty"]["sig"])
        nonce = bytes.fromhex(self.out.vectors["op.empty"]["nonce"])
        self.assertEqual((len(sig), len(nonce)), (64, 24))

    def test_z_prefix(self):
        self.assertEqual(v.Z("sig/op"), b"buridan/v1/sig/op\x00")
        self.assertEqual(len(v.Z("sig/op")), 18)

    def test_wire_and_padding(self):
        for oid, padded in (
            ("empty", 256),
            ("exact-block", 512),
            ("block-plus-one", 768),
            ("idea-add", 256),
            ("device-add", 1536),
        ):
            op = self.out.vectors["op." + oid]
            self.assertEqual(len(bytes.fromhex(op["padded_plaintext"])), padded, oid)
            self.assertEqual(len(bytes.fromhex(op["ct"])), padded + 16, oid)
            self.assertEqual(len(bytes.fromhex(op["wire"])), 139 + padded + 16, oid)
        # the exact-block inner plaintext needs no padding at all
        eb = self.out.vectors["op.exact-block"]
        self.assertEqual(eb["inner"], eb["padded_plaintext"])
        self.assertEqual(len(bytes.fromhex(self.out.vectors["op.empty"]["inner"])), 61)

    def test_welcome_blob_length(self):
        w = self.out.vectors["pair.welcome"]
        name = bytes.fromhex(w["inviter_name"])
        self.assertEqual(len(bytes.fromhex(w["welcome_pt"])), 1352 + len(name))
        self.assertEqual(len(bytes.fromhex(w["welcome"])), 2512 + len(name))


class Primitives(unittest.TestCase):
    def test_hchacha20_known_answer(self):
        # draft-irtf-cfrg-xchacha section 2.2.1
        key = bytes(range(32))
        nonce = bytes.fromhex("000000090000004a0000000031415927")
        self.assertEqual(
            v.hchacha20(key, nonce).hex(),
            "82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc",
        )

    def test_xchacha_aead_known_answer(self):
        # draft-irtf-cfrg-xchacha appendix A.3.1
        pt = (
            b"Ladies and Gentlemen of the class of '99: If I could offer you "
            b"only one tip for the future, sunscreen would be it."
        )
        aad = bytes.fromhex("50515253c0c1c2c3c4c5c6c7")
        key = bytes(range(0x80, 0xA0))
        nonce = bytes(range(0x40, 0x58))
        ct = v.xchacha_seal(key, nonce, aad, pt)
        self.assertTrue(ct.startswith(bytes.fromhex("bd6d179d3e83d43b9576579493c0e939")))
        self.assertEqual(ct[-16:].hex(), "c0875924c1c7987947deafd8780acf49")
        self.assertEqual(v.xchacha_open(key, nonce, aad, ct), pt)

    def test_xchacha_against_pynacl(self):
        try:
            from nacl import bindings
        except ImportError:
            self.skipTest("pynacl not installed")
        key, nonce = bytes(range(32)), bytes(range(24))
        aad, pt = b"aad", b"x" * 300
        self.assertEqual(
            v.xchacha_seal(key, nonce, aad, pt),
            bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(pt, aad, nonce, key),
        )

    def test_hkdf_rfc5869_case3_and_by_hand(self):
        ikm = bytes([0x0B] * 22)
        okm = v.HKDF(
            algorithm=v.hashes.SHA256(), length=42, salt=None, info=b""
        ).derive(ikm)
        self.assertEqual(
            okm.hex(),
            "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d"
            "9d201395faa4b61a96c8",
        )
        self.assertEqual(hkdf_by_hand(ikm, b"", b"", 42), okm)

    def test_kdf_matches_by_hand(self):
        ikm, ctx = bytes(range(32)), bytes(range(16))
        for label, n in (("pair-join", 32), ("pair-id", 16), ("hseal", 32)):
            self.assertEqual(
                v.KDF(ikm, b"", label, ctx, n),
                hkdf_by_hand(ikm, b"", v.Z(label) + ctx, n),
            )

    def test_strict_verifier_rfc8032_vectors(self):
        # RFC 8032 section 7.1, test 1 (empty message)
        pk = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        sig = bytes.fromhex(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
            "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        )
        self.assertEqual(v.strict_verify(pk, b"", sig), (True, "ok"))
        self.assertFalse(v.strict_verify(pk, b"x", sig)[0])

    def test_strict_verifier_agrees_with_library(self):
        for i in range(8):
            seed = hashlib.sha256(b"agree %d" % i).digest()
            pk = v.ed_pub(seed)
            msg = b"message %d" % i
            sig = v.ed_sign(seed, msg)
            self.assertTrue(v.strict_verify(pk, msg, sig)[0])
            self.assertTrue(v.openssl_verify(pk, msg, sig)[0])
            bad = bytearray(sig)
            bad[40] ^= 1
            self.assertFalse(v.strict_verify(pk, msg, bytes(bad))[0])
            self.assertFalse(v.openssl_verify(pk, msg, bytes(bad))[0])

    def test_ed25519_cases(self):
        out = v.compute(INPUTS, DRAFT)
        accept = {k: c["accept"] for k, c in out.ed25519.items()}
        self.assertEqual(accept["ed25519.valid"], "01")
        for k in ("ed25519.s_ge_l", "ed25519.a_noncanonical", "ed25519.r_noncanonical"):
            self.assertEqual(accept[k], "00", k)
            self.assertNotIn("informational", out.ed25519[k])
        # the small-order identity is informational and valid under bare RFC 8032
        info = out.ed25519["ed25519.small_order_identity"]
        self.assertIs(info["informational"], True)
        self.assertEqual(info["accept"], "01")

    def test_each_negative_isolates_one_rule(self):
        msg = bytes.fromhex(INPUTS["ed25519"]["message"])
        creator = v.ed_pub(bytes.fromhex(INPUTS["creator"]["sign_seed"]))
        seed = bytes.fromhex(INPUTS["creator"]["sign_seed"])
        out = v.compute(INPUTS, DRAFT)

        def parts(cid):
            c = out.ed25519[cid]
            return bytes.fromhex(c["pk"]), bytes.fromhex(c["sig"])

        # S >= L: only the range check fails; reducing S restores validity
        pk, sig = parts("ed25519.s_ge_l")
        self.assertEqual(v.strict_verify(pk, msg, sig), (False, "S >= L"))
        s = int.from_bytes(sig[32:], "little") - v.L
        self.assertTrue(v.strict_verify(pk, msg, sig[:32] + s.to_bytes(32, "little"))[0])
        # non-canonical A: the same R and S verify with A written canonically
        pk, sig = parts("ed25519.a_noncanonical")
        self.assertEqual(pk, v.IDENTITY_NONCANONICAL)
        self.assertEqual(v.strict_verify(pk, msg, sig)[1], "A not a canonical point encoding")
        self.assertTrue(v.strict_verify(v.IDENTITY_CANONICAL, msg, sig)[0])
        self.assertFalse(v.is_small_order(v._decode_point(sig[:32], True)))  # R is full order
        # non-canonical R: honest key, and the canonical twin with its own S verifies
        pk, sig = parts("ed25519.r_noncanonical")
        self.assertEqual(pk, creator)
        self.assertEqual(sig[:32], v.IDENTITY_NONCANONICAL)
        self.assertEqual(v.strict_verify(pk, msg, sig)[1], "R not a canonical point encoding")
        twin = v.sign_with_identity_r(seed, msg, v.IDENTITY_CANONICAL)
        self.assertTrue(v.strict_verify(pk, msg, twin)[0])
        # the equation itself holds for the non-canonical R once decoded leniently
        k = int.from_bytes(hashlib.sha512(sig[:32] + pk + msg).digest(), "little") % v.L
        a_pt = v._decode_point(pk, True)
        self.assertTrue(
            v._eq(
                v._mul(int.from_bytes(sig[32:], "little"), v.BASE),
                v._add(v._decode_point(sig[:32], False), v._mul(k, a_pt)),
            )
        )

    def test_tombstone_vectors_each_break_one_rule(self):
        out = v.compute(INPUTS, DRAFT)
        creator = bytes.fromhex(out.vectors["id.device.creator"]["sign_pk"])
        t = {k: f for k, f in out.vectors.items() if k.startswith("tombstone.")}
        self.assertEqual(
            sorted(f["expect_text"] for f in t.values()),
            sorted(
                ["ok", "ok", "malformed", "wrong_couple", "unknown_device",
                 "bad_signature", "from_the_future"]
            ),
        )
        valid = t["tombstone.valid"]
        msg = bytes.fromhex(valid["input"])
        sig = bytes.fromhex(valid["t_leave_sig"])
        self.assertEqual(msg, v.Z("sig/leave") + bytes.fromhex(valid["couple_id"]) + bytes.fromhex(valid["t_deleted_at"]))
        self.assertTrue(v.strict_verify(creator, msg, sig)[0])
        # bad_signature: one bit of an otherwise valid signature
        bad = t["tombstone.bad_signature"]
        self.assertFalse(v.strict_verify(creator, msg, bytes.fromhex(bad["t_leave_sig"]))[0])
        self.assertEqual(
            bytes.fromhex(bad["t_leave_sig"])[1:], sig[1:]
        )
        # wrong_couple: a genuine signature over the other couple's id
        wc = t["tombstone.wrong_couple"]
        self.assertNotEqual(wc["t_couple_id"], wc["couple_id"])
        self.assertTrue(v.strict_verify(creator, bytes.fromhex(wc["input"]), bytes.fromhex(wc["t_leave_sig"]))[0])
        # unknown_device: genuine under its own key, which is not on the roster
        ud = t["tombstone.unknown_device"]
        third = bytes.fromhex(out.vectors["id.device.third"]["sign_pk"])
        self.assertTrue(v.strict_verify(third, bytes.fromhex(ud["input"]), bytes.fromhex(ud["t_leave_sig"]))[0])
        self.assertNotIn(
            ud["t_device_id"],
            [out.vectors["id.device.creator"]["device_id"], out.vectors["id.device.joiner"]["device_id"]],
        )
        # from_the_future: genuine, one millisecond past the bound; the bound itself is ok
        ff = t["tombstone.from_the_future"]
        bound = t["tombstone.at_skew_bound"]
        now = int(ff["now_ms"], 16)
        self.assertEqual(int(bound["t_deleted_at"], 16), now + v.TOMBSTONE_SKEW_MS)
        self.assertEqual(int(ff["t_deleted_at"], 16), now + v.TOMBSTONE_SKEW_MS + 1)
        self.assertTrue(v.strict_verify(creator, bytes.fromhex(ff["input"]), bytes.fromhex(ff["t_leave_sig"]))[0])
        # malformed: 63 bytes
        self.assertEqual(len(bytes.fromhex(t["tombstone.malformed"]["t_leave_sig"])), 63)

    def test_origin_is_one_rule(self):
        self.assertEqual(
            v.origin_of("Relay.Example:8787"), b"\x00\x12relay.example:8787"
        )
        out = v.compute(INPUTS, DRAFT)
        host = INPUTS["relay_host"].lower()
        self.assertIn(":", host)  # a non-default port is exercised
        origin = out.vectors["origin"]["origin"]
        self.assertEqual(bytes.fromhex(origin), v.LEN16(host.encode()))
        for vid in ("sig.create", "sig.http", "sig.ws"):
            self.assertEqual(out.vectors[vid]["origin"], origin, vid)
            self.assertIn(origin, out.vectors[vid]["input"], vid)


class XWingDraft(unittest.TestCase):
    """Internal consistency of core/test/vectors/xwing-draft.json that needs no
    ML-KEM: sizes, the X25519 halves and the HybridSeal key derivation."""

    def test_sizes(self):
        for i, vec in enumerate(DRAFT["vectors"]):
            self.assertEqual(len(bytes.fromhex(vec["seed"])), 32, i)
            self.assertEqual(vec["sk"], vec["seed"], i)
            self.assertEqual(len(bytes.fromhex(vec["pk"])), 1216, i)
            self.assertEqual(len(bytes.fromhex(vec["eseed"])), 64, i)
            self.assertEqual(len(bytes.fromhex(vec["ct"])), 1120, i)
            self.assertEqual(len(bytes.fromhex(vec["ss"])), 32, i)

    def test_x25519_halves(self):
        # X-Wing: SHAKE256(seed, 96) = d || z || sk_X; pk = pk_M || pk_X;
        # eseed = m (32) || ek_X (32); ct = ct_M (1088) || ct_X.
        for i, vec in enumerate(DRAFT["vectors"]):
            seed = bytes.fromhex(vec["seed"])
            pk = bytes.fromhex(vec["pk"])
            ct = bytes.fromhex(vec["ct"])
            eseed = bytes.fromhex(vec["eseed"])
            expanded = hashlib.shake_256(seed).digest(96)
            self.assertEqual(x25519_pub(expanded[64:96]), pk[1184:], "pk_X %d" % i)
            self.assertEqual(x25519_pub(eseed[32:64]), ct[1088:], "ct_X %d" % i)

    def test_hybridseal_key_from_draft_ss(self):
        for i, vec in enumerate(DRAFT["vectors"]):
            ss = bytes.fromhex(vec["ss"])
            extra, aad = bytes([i + 1]) * 32, b"aad %d" % i
            expected = hkdf_by_hand(
                ss + extra, b"", v.Z("hseal") + hashlib.sha256(aad).digest(), 32
            )
            self.assertEqual(v.hybrid_key(ss, extra, aad), expected)
            kct = bytes.fromhex(vec["ct"])
            nonce = bytes(range(24))
            sealed = v.hybrid_seal(kct, ss, extra, aad, nonce, b"hello")
            self.assertEqual(len(sealed), 1120 + 24 + 5 + 16)
            self.assertEqual(sealed[:1120], kct)
            self.assertEqual(sealed[1120:1144], nonce)
            self.assertEqual(
                v.xchacha_open(expected, nonce, aad, sealed[1144:]), b"hello"
            )

    def test_inputs_use_the_draft_keys(self):
        for name in ("creator", "joiner", "third"):
            spec = INPUTS[name]
            self.assertEqual(
                spec["xwing_seed"], DRAFT["vectors"][spec["xwing_draft_index"]]["seed"], name
            )
        hs = INPUTS["hybrid_standalone"]
        self.assertEqual(hs["msg_rand"], DRAFT["vectors"][hs["xwing_draft_index"]]["eseed"])
        p = INPUTS["pairing"]
        self.assertEqual(
            p["welcome_msg_rand"], DRAFT["vectors"][p["welcome_xwing_draft_index"]]["eseed"]
        )
        self.assertEqual(
            p["welcome_xwing_draft_index"], INPUTS["joiner"]["xwing_draft_index"]
        )


class EmitAndCheck(unittest.TestCase):
    def run_main(self, *argv):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = v.main(list(argv))
        return code, buf.getvalue()

    def test_emit_is_deterministic_and_checks_clean(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = os.path.join(d, "a.json"), os.path.join(d, "b.json")
            self.assertEqual(self.run_main("--emit", a)[0], 0)
            self.assertEqual(self.run_main("--emit", b)[0], 0)
            self.assertEqual(read_text(a), read_text(b))
            code, text = self.run_main("--check", a)
            self.assertEqual(code, 0, text)

    def test_informational_case_ignores_behaviour_not_construction(self):
        with tempfile.TemporaryDirectory() as d:
            a = os.path.join(d, "a.json")
            self.run_main("--emit", a)
            doc = v.load_json(a)
            case = doc["ed25519"]["ed25519.small_order_identity"]
            case["accept"] = "00"
            case["noble_note"] = "rejected"
            with open(a, "w", encoding="utf-8") as f:
                json.dump(doc, f)
            self.assertEqual(self.run_main("--check", a)[0], 0)
            case["sig"] = "00" * 64
            with open(a, "w", encoding="utf-8") as f:
                json.dump(doc, f)
            code, text = self.run_main("--check", a)
            self.assertEqual(code, 1)
            self.assertIn("MISMATCH ed25519.small_order_identity: sig", text)

    def test_check_reports_a_flipped_byte_by_id(self):
        with tempfile.TemporaryDirectory() as d:
            a = os.path.join(d, "a.json")
            self.run_main("--emit", a)
            doc = v.load_json(a)
            h = doc["vectors"]["pair.confirm"]["confirm"]
            doc["vectors"]["pair.confirm"]["confirm"] = ("0" if h[0] != "0" else "1") + h[1:]
            del doc["vectors"]["kdf.pair-id"]
            doc["vectors"]["bogus.id"] = {"x": "00"}
            with open(a, "w", encoding="utf-8") as f:
                json.dump(doc, f)
            code, text = self.run_main("--check", a)
            self.assertEqual(code, 1)
            self.assertIn("MISMATCH pair.confirm: confirm", text)
            self.assertIn("MISSING vectors.kdf.pair-id", text)
            self.assertIn("EXTRA vectors.bogus.id", text)


if __name__ == "__main__":
    unittest.main()
