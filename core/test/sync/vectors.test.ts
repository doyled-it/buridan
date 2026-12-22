import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hexToBytes } from '@noble/hashes/utils.js';
import { decodeDR } from '../../src/sync/layouts';
import { verifyTombstone } from '../../src/sync/tombstone';
import { build, replay } from './vectors-build';
import type { Doc, Negative } from './vectors-build';

// The stage 1a vector file. `UPDATE_VECTORS=1 pnpm --filter @buridan/core test`
// rewrites core/test/vectors/sync-1a.json from inputs.json; a normal run asserts
// that the committed file is reproduced byte for byte and that every negative
// does what the file says it does. core/vectors-check/verify.py reproduces the
// `vectors` and `ed25519` sections independently:
//   python core/vectors-check/verify.py --check core/test/vectors/sync-1a.json

const FILE = decodeURIComponent(new URL('../vectors/sync-1a.json', import.meta.url).pathname);
const updating = process.env['UPDATE_VECTORS'] === '1';

const render = (doc: Doc): string => `${JSON.stringify(doc, null, 2)}\n`;
const load = (): Doc => JSON.parse(readFileSync(FILE, 'utf8')) as Doc;

const hdrFlipIds = Array.from({ length: 47 }, (_, i) => `hdr.flip.${String(i).padStart(2, '0')}`);

// The leave tombstone vectors (app-runtime design 6.7): one valid, the exact skew bound,
// and one mutation per reason.
const TOMBSTONE_IDS = [
  'tombstone.valid',
  'tombstone.at_skew_bound',
  'tombstone.malformed',
  'tombstone.wrong_couple',
  'tombstone.unknown_device',
  'tombstone.bad_signature',
  'tombstone.from_the_future',
];

// Every positive vector of spec section 8, by id.
const POSITIVE_IDS = [
  'origin',
  'id.couple',
  'id.couple_other',
  'id.device.creator',
  'id.device.joiner',
  'id.device.third',
  'dr.creator',
  'dr.joiner',
  'dr.third',
  'roster.welcome',
  'roster.two_devices',
  'anchor.lengths',
  'kdf.pair-join',
  'kdf.pair-seal',
  'kdf.pair-name',
  'kdf.pair-mac',
  'kdf.pair-id',
  'kdf.pair-confirm',
  'kdf.hseal',
  'kdf.h_list',
  'op.device-add',
  'op.idea-add',
  'op.empty',
  'op.exact-block',
  'op.block-plus-one',
  'hybrid.standalone',
  'sig.create',
  'sig.http',
  'sig.ws',
  'sig.leave',
  ...TOMBSTONE_IDS,
  'pair.derive',
  'pair.verifier',
  'pair.qr',
  'pair.name',
  'pair.join',
  'pair.welcome',
  'pair.sig_welcome',
  'pair.confirm',
];
const ED25519_IDS = [
  'ed25519.valid',
  'ed25519.s_ge_l',
  'ed25519.a_noncanonical',
  'ed25519.r_noncanonical',
  'ed25519.small_order_identity',
];

// Every negative vector of spec section 8, by id (one id per listed case).
const NEGATIVE_IDS = [
  ...hdrFlipIds,
  'aead.wrong_aad',
  'aead.wrong_key',
  'dup.identical',
  'dup.different',
  'gap',
  'device_id.swapped',
  'couple.cross',
  'ed25519.s_ge_l',
  'ed25519.a_noncanonical',
  'ed25519.r_noncanonical',
  'op.sig.s_ge_l',
  'op.sig.r_noncanonical',
  'padding.nonzero',
  'inner.couple_id',
  'inner.device_id',
  'inner.counter',
  'inner.epoch',
  'v.unknown',
  'op_type.unknown_no_critical',
  'op_type.unknown_critical',
  'key_class.1',
  'epoch.2',
  'vv.ahead',
  'welcome_roster.count_0',
  'welcome_roster.count_2',
  'welcome_roster.status_1',
  'welcome_roster.final_counter_1',
  'welcome_roster.authority_1',
  'welcome_roster.reg_count_1',
  'welcome_roster.trailing_byte',
  'welcome_roster.truncated',
  'welcome_roster.device_id_not_derived',
  'welcome_roster.dr_not_inviter_fp',
  'welcome.count_2',
  'welcome.status_1',
  'welcome.dr_not_inviter_fp',
  'welcome.device_id_not_derived',
  'device_add.occupied',
  'welcome.other_joiner_fp_in_aad',
  'welcome.other_joiner_fp_in_sig',
  'welcome.other_join_hash',
  'join.wrong_pair_id',
  'welcome.wrong_pair_id',
  'join.bad_sig_join',
  'inviter.second_valid_join_locked',
  'inviter.restart_without_lock',
  'confirm.wrong',
  'welcome.wrong_inviter_id',
];

describe('sync 1a vectors', () => {
  if (updating) {
    it('writes core/test/vectors/sync-1a.json (UPDATE_VECTORS=1)', () => {
      writeFileSync(FILE, render(build()), 'utf8');
    });
  }

  it('the committed file is reproduced byte for byte from inputs.json', () => {
    expect(readFileSync(FILE, 'utf8')).toBe(render(build()));
  });

  it('every section 8 vector is present', () => {
    const doc = load();
    const missing: string[] = [];
    for (const id of POSITIVE_IDS) if (doc.vectors[id] === undefined) missing.push(`vectors.${id}`);
    for (const id of ED25519_IDS) if (doc.ed25519[id] === undefined) missing.push(`ed25519.${id}`);
    for (const id of NEGATIVE_IDS) {
      if (!doc.negatives.some((n) => n.id === id)) missing.push(`negatives.${id}`);
    }
    expect(missing).toEqual([]);
  });

  it('every tombstone vector verifies as the committed file says, in the real function', () => {
    const doc = load();
    const setup = doc.negative_setups['recv.paired'];
    if (setup === undefined) throw new Error('no recv.paired');
    const roster = setup.roster.map((r) => ({
      dr: decodeDR(hexToBytes(r.dr)),
      status: r.status === 1 ? (1 as const) : (0 as const),
      finalCounter: BigInt(r.final_counter),
      authority: r.authority === 1 ? (1 as const) : (0 as const),
    }));
    const field = (id: string, name: string): string => {
      const v = doc.vectors[id]?.[name];
      if (typeof v !== 'string') throw new Error(`${id}.${name}`);
      return v;
    };
    const wrong: string[] = [];
    for (const id of TOMBSTONE_IDS) {
      const r = verifyTombstone({
        tombstone: {
          coupleId: hexToBytes(field(id, 't_couple_id')),
          deletedAtMs: BigInt(`0x${field(id, 't_deleted_at')}`),
          deviceId: hexToBytes(field(id, 't_device_id')),
          leaveSig: hexToBytes(field(id, 't_leave_sig')),
        },
        coupleId: hexToBytes(field(id, 'couple_id')),
        roster,
        nowMs: BigInt(`0x${field(id, 'now_ms')}`),
      });
      const got = r.ok ? 'ok' : r.reason;
      if (got !== field(id, 'expect_text')) wrong.push(`${id}: ${got}`);
    }
    expect(wrong).toEqual([]);
    // One vector per reason, so each reason is pinned by a committed input.
    expect(TOMBSTONE_IDS.map((id) => field(id, 'expect_text')).sort()).toEqual(
      [
        'bad_signature',
        'from_the_future',
        'malformed',
        'ok',
        'ok',
        'unknown_device',
        'wrong_couple',
      ].sort(),
    );
  });

  it('has no duplicate negative ids and every negative states its outcome', () => {
    const doc = load();
    const ids = doc.negatives.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const n of doc.negatives) {
      expect(n.description.length, n.id).toBeGreaterThan(10);
      expect(n.expect.length, n.id).toBeGreaterThan(0);
    }
  });

  it('every negative does what the committed file says, in the real function', () => {
    const doc = load();
    const wrong: string[] = [];
    for (const n of doc.negatives) {
      const got = replay(n, doc.negative_setups);
      if (got !== n.expect) wrong.push(`${n.id}: expected ${n.expect}, got ${got}`);
    }
    expect(wrong).toEqual([]);
  });

  it('the header flips cover all 47 bytes and each changes the outcome from applied', () => {
    const doc = load();
    const flips = doc.negatives.filter((n) => n.id.startsWith('hdr.flip.'));
    expect(flips.map((n) => n.id)).toEqual(hdrFlipIds);
    for (const n of flips) expect(n.expect).not.toBe('applied');
  });

  describe('controls: undoing the one fault gives an accepted input', () => {
    const doc = load;
    const find = (id: string): Negative => {
      const n = doc().negatives.find((o) => o.id === id);
      if (n === undefined) throw new Error(`no negative ${id}`);
      return n;
    };

    it('a header flipped back is applied', () => {
      const n = find('hdr.flip.46');
      const wire = String(n['wire']);
      const lastHdrByte = 46 * 2;
      const original = (parseInt(wire.slice(lastHdrByte, lastHdrByte + 2), 16) ^ 1)
        .toString(16)
        .padStart(2, '0');
      const fixed = wire.slice(0, lastHdrByte) + original + wire.slice(lastHdrByte + 2);
      expect(replay({ ...n, wire: fixed }, doc().negative_setups)).toBe('applied');
    });

    it('the unknown-type op is applied once its type is known', () => {
      const n = find('op_type.unknown_no_critical');
      const setups = { ...doc().negative_setups };
      const paired = setups['recv.paired'];
      if (paired === undefined) throw new Error('no recv.paired');
      setups['recv.paired'] = { ...paired, known_op_types: [0x0100, 0x0150] };
      expect(replay(n, setups)).toBe('applied');
    });

    it('the welcome opens with the right inviter_id', () => {
      const n = find('welcome.wrong_inviter_id');
      const creatorId = doc().vectors['id.device.creator']?.['device_id'];
      expect(typeof creatorId).toBe('string');
      expect(replay({ ...n, inviter_id: creatorId }, doc().negative_setups)).toBe('ok');
    });

    it('the join verifies before the QR expires', () => {
      const n = find('join.expired');
      const early = { ...n, now_ms: '1796817600000' };
      expect(replay(early, doc().negative_setups)).toBe('ok');
    });
  });

  describe('Ed25519 as noble decides it (zip215: false)', () => {
    // These are the values noble writes; the Python strict verifier writes the
    // same accept bytes except for the informational case, which --check ignores.
    it('records accept per case', () => {
      const ed = load().ed25519;
      const accept = (id: string): unknown => ed[id]?.['accept'];
      expect(accept('ed25519.valid')).toBe('01');
      expect(accept('ed25519.s_ge_l')).toBe('00');
      expect(accept('ed25519.a_noncanonical')).toBe('00');
      expect(accept('ed25519.r_noncanonical')).toBe('00');
      // noble also refuses the canonical small-order identity under zip215: false.
      expect(accept('ed25519.small_order_identity')).toBe('00');
      expect(ed['ed25519.small_order_identity']?.['informational']).toBe(true);
    });
  });
});
