// Conformance of the relay's independent wire code (src/wire.ts, no @buridan/core import) with the
// sync test vectors that core generates and the Python check reproduces. The vector file is read
// as test data only; every expected value below comes from it, never from core code.
import { JOIN_TTL_MS, QR_TTL_MS, WELCOME_WAIT_MS, YESNO_TTL_MS } from '@buridan/core';
import { describe, expect, it } from 'vitest';
import vectorFile from '../../core/test/vectors/sync-1a.json';
import {
  DR_LEN,
  HDR_LEN,
  coupleIdOf,
  deviceIdOf,
  originOf,
  parseDr,
  parseEnvelope,
  parseHdr,
  sha256,
  sigCreateInput,
  sigHttpInput,
  sigLeaveInput,
  sigOpInput,
  sigWsInput,
  verifierOf,
  verifyStrict,
  z,
} from '../src/wire';
import { INVITE_MAX_TTL, JOIN_TTL } from '../src/limits';
import { fromHex, toHex } from './fixtures';

type Fields = Record<string, string>;
interface Negative {
  id: string;
  kind: string;
  wire?: string;
  pk?: string;
  msg?: string;
  sig?: string;
}
interface VectorFile {
  schema: string;
  vectors: Record<string, Fields>;
  ed25519: Record<string, Fields & { accept: string }>;
  negatives: Negative[];
}

const file = vectorFile as unknown as VectorFile;
const dec = new TextDecoder();

/** The hex field `field` of vector `id`, as bytes. Throws on a missing id or field. */
function bytes(id: string, field: string): Uint8Array {
  const value = file.vectors[id]?.[field];
  if (value === undefined) throw new Error(`vector ${id} has no field ${field}`);
  return fromHex(value);
}

/** A fixed-width big-endian hex integer field as a bigint. */
function big(id: string, field: string): bigint {
  const value = file.vectors[id]?.[field];
  if (value === undefined) throw new Error(`vector ${id} has no field ${field}`);
  return BigInt(`0x${value}`);
}

function negative(id: string): Negative {
  const found = file.negatives.find((n) => n.id === id);
  if (!found) throw new Error(`no negative ${id}`);
  return found;
}

function flipBit(source: Uint8Array, index: number): Uint8Array {
  const out = source.slice();
  out[index] = out[index]! ^ 1;
  return out;
}

describe('sync vectors: file', () => {
  it('has the expected schema', () => {
    expect(file.schema).toBe('buridan-sync-1a-vectors/1');
  });

  it('keeps every hex field lowercase', () => {
    for (const [id, fields] of Object.entries(file.vectors)) {
      for (const [name, value] of Object.entries(fields)) {
        if (name.endsWith('_text') || name === 'informational') continue;
        expect(typeof value, `${id}.${name}`).toBe('string');
        expect(value, `${id}.${name}`).toMatch(/^([0-9a-f]{2})*$/);
      }
    }
  });
});

describe('sync vectors: ids', () => {
  it('couple_id is derived from the couple nonce', () => {
    expect(toHex(coupleIdOf(bytes('id.couple', 'couple_nonce')))).toBe(
      toHex(bytes('id.couple', 'couple_id')),
    );
    expect(toHex(coupleIdOf(bytes('id.couple_other', 'couple_nonce')))).toBe(
      toHex(bytes('id.couple_other', 'couple_id')),
    );
  });

  it.each(['creator', 'joiner', 'third'])('device_id of the %s is derived from sign_pk', (who) => {
    const id = `id.device.${who}`;
    expect(toHex(deviceIdOf(bytes(id, 'sign_pk')))).toBe(toHex(bytes(id, 'device_id')));
  });

  it('originOf lowercases the host and keeps the port', () => {
    const entry = file.vectors['origin'];
    expect(entry?.['host_text']).toBe('Relay.Buridan.Test:8443');
    expect(toHex(originOf(entry!['host_text']!))).toBe(toHex(bytes('origin', 'origin')));
  });

  it('verifierOf matches pair.verifier, with jt from pair.derive', () => {
    // pair.derive.jt is the KDF output for label pair-join, also recorded as kdf.pair-join.out.
    expect(toHex(bytes('pair.verifier', 'jt'))).toBe(toHex(bytes('pair.derive', 'jt')));
    expect(toHex(bytes('pair.verifier', 'jt'))).toBe(toHex(bytes('kdf.pair-join', 'out')));
    expect(toHex(verifierOf(bytes('pair.verifier', 'jt')))).toBe(
      toHex(bytes('pair.verifier', 'verifier')),
    );
  });
});

describe('sync vectors: Z(label)', () => {
  // The relay computes z() only for device-id, couple-id, pair-verifier and the sig/* labels, which
  // the id, verifier and signature vectors above and below cover. The kdf vectors record
  // info = Z(label) || ctx, so z() is also checked against every label the vector file names.
  const kdfIds = Object.keys(file.vectors).filter((id) => id.startsWith('kdf.'));

  it.each(kdfIds.filter((id) => file.vectors[id]?.['label_text'] !== undefined))(
    'z(label) is the prefix of the info of %s',
    (id) => {
      const label = file.vectors[id]!['label_text']!;
      const info = bytes(id, 'info');
      const prefix = z(label);
      expect(toHex(info.slice(0, prefix.length))).toBe(toHex(prefix));
      expect(prefix[prefix.length - 1]).toBe(0);
    },
  );

  it('z ends in a single zero byte after the ASCII prefix', () => {
    expect(dec.decode(z('sig/op').slice(0, -1))).toBe('buridan/v1/sig/op');
  });
});

describe('sync vectors: signatures', () => {
  const creatorPk = bytes('id.device.creator', 'sign_pk');

  const cases: {
    name: string;
    id: string;
    input: () => Uint8Array;
  }[] = [
    {
      name: 'SIG_CREATE',
      id: 'sig.create',
      input: () =>
        sigCreateInput(
          bytes('sig.create', 'couple_id'),
          bytes('sig.create', 'couple_nonce'),
          bytes('sig.create', 'dr'),
          big('sig.create', 'ts'),
          bytes('sig.create', 'origin'),
        ),
    },
    {
      name: 'SIG_HTTP',
      id: 'sig.http',
      input: () =>
        sigHttpInput(
          bytes('sig.http', 'origin'),
          dec.decode(bytes('sig.http', 'method')),
          dec.decode(bytes('sig.http', 'path')),
          big('sig.http', 'ts'),
          bytes('sig.http', 'body'),
        ),
    },
    {
      name: 'SIG_WS',
      id: 'sig.ws',
      input: () =>
        sigWsInput(
          bytes('sig.ws', 'couple_id'),
          bytes('sig.ws', 'origin'),
          bytes('sig.ws', 'nonce'),
          bytes('sig.ws', 'device_id'),
          Number(big('sig.ws', 'proto')),
          Number(big('sig.ws', 'epoch')),
          big('sig.ws', 'since'),
        ),
    },
    {
      name: 'SIG_LEAVE',
      id: 'sig.leave',
      input: () => sigLeaveInput(bytes('sig.leave', 'couple_id'), big('sig.leave', 'deleted_at')),
    },
  ];

  it.each(cases)('$name input is rebuilt byte for byte', ({ id, input }) => {
    expect(toHex(input())).toBe(toHex(bytes(id, 'input')));
  });

  it.each(cases)('$name signature verifies under the creator key', ({ id, input }) => {
    expect(verifyStrict(bytes(id, 'sig'), input(), creatorPk)).toBe(true);
  });

  it.each(cases)('$name rejects one flipped bit in the signature or the message', ({ id }) => {
    const sig = bytes(id, 'sig');
    const msg = bytes(id, 'input');
    expect(verifyStrict(sig, msg, creatorPk)).toBe(true);
    // R, S, and a message byte at the start, middle and end.
    for (const at of [0, 31, 32, 63]) {
      expect(verifyStrict(flipBit(sig, at), msg, creatorPk), `${id} sig byte ${at}`).toBe(false);
    }
    for (const at of [0, Math.floor(msg.length / 2), msg.length - 1]) {
      expect(verifyStrict(sig, flipBit(msg, at), creatorPk), `${id} msg byte ${at}`).toBe(false);
    }
  });

  it('SIG_HTTP hashes the body, and the vector records the digest', () => {
    expect(toHex(sha256(bytes('sig.http', 'body')))).toBe(toHex(bytes('sig.http', 'body_sha256')));
  });
});

describe('sync vectors: Ed25519 canonicality', () => {
  const msgOf = (id: string) => fromHex(file.ed25519[id]!['msg']!);

  it.each(Object.keys(file.ed25519))('%s follows the recorded result', (id) => {
    const entry = file.ed25519[id]!;
    const got = verifyStrict(fromHex(entry['sig']!), msgOf(id), fromHex(entry['pk']!));
    if (entry['informational'] !== undefined) {
      // Small-order keys: the vector file does not demand a verdict. The relay rejects them, and
      // this assertion only pins that verifyStrict answers with a boolean and never throws.
      expect(typeof got).toBe('boolean');
      return;
    }
    expect(got).toBe(entry['accept'] === '01');
  });

  it('records valid as accepted and the three malleability cases as rejected', () => {
    expect(file.ed25519['ed25519.valid']?.['accept']).toBe('01');
    for (const id of ['s_ge_l', 'a_noncanonical', 'r_noncanonical']) {
      expect(file.ed25519[`ed25519.${id}`]?.['accept'], id).toBe('00');
    }
  });

  it.each(file.negatives.filter((n) => n.kind === 'ed25519_verify').map((n) => n.id))(
    'negative %s is rejected',
    (id) => {
      const n = negative(id);
      expect(verifyStrict(fromHex(n.sig!), fromHex(n.msg!), fromHex(n.pk!))).toBe(false);
    },
  );
});

describe('sync vectors: op envelopes', () => {
  const opIds = ['op.device-add', 'op.idea-add', 'op.empty', 'op.exact-block', 'op.block-plus-one'];
  const keys: Record<string, Uint8Array> = {
    [toHex(bytes('id.device.creator', 'device_id'))]: bytes('id.device.creator', 'sign_pk'),
    [toHex(bytes('id.device.joiner', 'device_id'))]: bytes('id.device.joiner', 'sign_pk'),
  };
  const coupleId = bytes('id.couple', 'couple_id');

  it.each(opIds)('%s parses and its header fields match', (id) => {
    const env = parseEnvelope(bytes(id, 'wire'));
    expect(env).not.toBeNull();
    expect(toHex(env!.hdrBytes)).toBe(toHex(bytes(id, 'hdr')));
    expect(env!.hdrBytes.length).toBe(HDR_LEN);
    expect(toHex(env!.nonce)).toBe(toHex(bytes(id, 'nonce')));
    expect(toHex(env!.ct)).toBe(toHex(bytes(id, 'ct')));
    expect(toHex(env!.sig)).toBe(toHex(bytes(id, 'sig')));
    expect(toHex(sha256(env!.ct))).toBe(toHex(bytes(id, 'ct_sha256')));

    const hdr = parseHdr(bytes(id, 'hdr'));
    expect(hdr).not.toBeNull();
    expect(hdr!.v).toBe(1);
    expect(hdr!.kind).toBe(1);
    expect(toHex(hdr!.coupleId)).toBe(toHex(coupleId));
    expect(hdr!.keyClass).toBe(0);
    expect(hdr!.epoch).toBe(1);
    expect(toHex(hdr!.deviceId)).toBe(toHex(bytes(id, 'author_device_id')));
    expect(hdr!.counter).toBe(big(id, 'counter'));
    expect(env!.hdr).toEqual(hdr);
  });

  it.each(opIds)('%s signature verifies under the author sign_pk', (id) => {
    const env = parseEnvelope(bytes(id, 'wire'))!;
    const msg = sigOpInput(env.hdrBytes, env.nonce, env.ct);
    expect(toHex(msg)).toBe(toHex(bytes(id, 'sig_op_input')));
    const pk = keys[toHex(env.hdr.deviceId)];
    expect(pk, 'author key').toBeDefined();
    expect(verifyStrict(env.sig, msg, pk!)).toBe(true);
    // Another device's key must not verify it.
    const other = Object.values(keys).find((k) => toHex(k) !== toHex(pk!))!;
    expect(verifyStrict(env.sig, msg, other)).toBe(false);
  });

  describe('header bit flips', () => {
    const flips = file.negatives.filter((n) => n.id.startsWith('hdr.flip.'));
    const creatorPk = bytes('id.device.creator', 'sign_pk');

    it('covers every header byte once', () => {
      expect(flips.length).toBe(HDR_LEN);
      expect(flips.map((n) => n.id)).toEqual(
        Array.from({ length: HDR_LEN }, (_, i) => `hdr.flip.${String(i).padStart(2, '0')}`),
      );
    });

    it.each(flips.map((n) => n.id))('%s is rejected or fails signature verification', (id) => {
      const flipped = fromHex(negative(id).wire!);
      const env = parseEnvelope(flipped);
      if (env === null) return;
      const msg = sigOpInput(env.hdrBytes, env.nonce, env.ct);
      expect(verifyStrict(env.sig, msg, creatorPk)).toBe(false);
    });

    it.each(flips.map((n) => n.id))('%s verifies once the flipped bit is restored', (id) => {
      // Guards the test above: the base envelope is genuinely signed, so a failure is the flip.
      const at = Number(id.slice('hdr.flip.'.length));
      const restored = flipBit(fromHex(negative(id).wire!), at);
      const env = parseEnvelope(restored)!;
      expect(env).not.toBeNull();
      expect(verifyStrict(env.sig, sigOpInput(env.hdrBytes, env.nonce, env.ct), creatorPk)).toBe(
        true,
      );
    });
  });

  describe('signature and identity negatives', () => {
    const creatorPk = bytes('id.device.creator', 'sign_pk');
    const joinerPk = bytes('id.device.joiner', 'sign_pk');

    it.each(['op.sig.s_ge_l', 'op.sig.r_noncanonical'])('%s fails strict verification', (id) => {
      const env = parseEnvelope(fromHex(negative(id).wire!))!;
      expect(env).not.toBeNull();
      expect(verifyStrict(env.sig, sigOpInput(env.hdrBytes, env.nonce, env.ct), creatorPk)).toBe(
        false,
      );
    });

    it('device_id.swapped verifies under neither the creator nor the joiner key', () => {
      const env = parseEnvelope(fromHex(negative('device_id.swapped').wire!))!;
      expect(toHex(env.hdr.deviceId)).toBe(toHex(bytes('id.device.joiner', 'device_id')));
      const msg = sigOpInput(env.hdrBytes, env.nonce, env.ct);
      expect(verifyStrict(env.sig, msg, creatorPk)).toBe(false);
      expect(verifyStrict(env.sig, msg, joinerPk)).toBe(false);
    });

    it('couple.cross parses and names the other couple', () => {
      const env = parseEnvelope(fromHex(negative('couple.cross').wire!))!;
      expect(env).not.toBeNull();
      expect(toHex(env.hdr.coupleId)).toBe(toHex(bytes('id.couple_other', 'couple_id')));
    });
  });

  describe('wire framing negatives', () => {
    it.each(file.negatives.filter((n) => n.kind === 'parse_wire').map((n) => n.id))(
      '%s is rejected by parseEnvelope',
      (id) => {
        expect(parseEnvelope(fromHex(negative(id).wire!))).toBeNull();
      },
    );

    it('rejects an empty buffer and a header-only buffer', () => {
      expect(parseEnvelope(new Uint8Array(0))).toBeNull();
      expect(parseEnvelope(bytes('op.empty', 'hdr'))).toBeNull();
    });
  });
});

describe('sync vectors: device records', () => {
  it.each(['creator', 'joiner', 'third'])('parseDr reads dr.%s', (who) => {
    const id = `dr.${who}`;
    const dr = bytes(id, 'dr');
    expect(dr.length).toBe(DR_LEN);
    const parsed = parseDr(dr);
    expect(parsed).not.toBeNull();
    expect(parsed!.slot).toBe(Number(big(id, 'slot')));
    expect(toHex(parsed!.deviceId)).toBe(toHex(bytes(id, 'device_id')));
    expect(toHex(parsed!.signPk)).toBe(toHex(bytes(id, 'sign_pk')));
    expect(toHex(parsed!.kemPk)).toBe(toHex(bytes(id, 'kem_pk')));
    expect(toHex(deviceIdOf(parsed!.signPk))).toBe(toHex(parsed!.deviceId));
  });

  // The vector file has no DR-level negative the relay can see: the welcome_roster and welcome
  // negatives (device_id not derived, fingerprint mismatch, count, status) are client-side checks
  // of rosters and welcomes, which the relay never receives in the clear. The wrong-length cases
  // below are built from dr.creator rather than read from the file.
  it('rejects a DR that is one byte short or one byte long', () => {
    const dr = bytes('dr.creator', 'dr');
    expect(parseDr(dr.slice(0, -1))).toBeNull();
    expect(parseDr(new Uint8Array([...dr, 0]))).toBeNull();
    expect(parseDr(new Uint8Array(0))).toBeNull();
  });
});

// The relay keeps its own copy of the two limits it uses (it must stay independent of core); the
// phones' windows come from core. These tests tie the two sides together so one cannot drift.
describe('pairing constants: relay and core agree', () => {
  it("JOIN_TTL equals core's JOIN_TTL_MS", () => {
    expect(JOIN_TTL).toBe(JOIN_TTL_MS);
    expect(JOIN_TTL).toBe(10 * 60 * 1000);
  });

  it('QR_TTL <= INVITE_MAX_TTL', () => {
    // A's invite expiry is QR_TTL from now; the relay refuses one longer than INVITE_MAX_TTL.
    expect(QR_TTL_MS).toBeLessThanOrEqual(INVITE_MAX_TTL);
  });

  it('QR_TTL + YESNO_TTL (confirm window) + YESNO_TTL (yes/no window) + WELCOME_WAIT <= JOIN_TTL', () => {
    // The longest honest pairing: the QR is scanned at the last moment, A allows within the
    // confirm window, the welcome is opened at WELCOME_WAIT, and the Yes or No window restarts
    // from the CONFIRM. 2 + 2 + 2 + 0.5 = 6.5 minutes against 10, so the relay's join outlives
    // every wait a phone has.
    const longest = QR_TTL_MS + YESNO_TTL_MS + YESNO_TTL_MS + WELCOME_WAIT_MS;
    expect(longest).toBe(6.5 * 60 * 1000);
    expect(longest).toBeLessThanOrEqual(JOIN_TTL);
  });
});
