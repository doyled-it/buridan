import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { OP } from '../../src/payloads';
import { applyOp, canonicalState, createState } from '../../src/state';
import { deviceIdOf } from '../../src/sync/kdf';
import { rosterOf, toModelOp } from '../../src/sync/model-bridge';
import type { PersistedSolo } from '../../src/sync/ports';
import { createReceiverState } from '../../src/sync/receive';
import { modelFromSolo } from '../../src/sync/solo-model';
import { listIdeas, reactionView } from '../../src/views';

const SIGN_PK = ed25519.getPublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const SELF = deviceIdOf(SIGN_PK);
const SELF_HEX = bytesToHex(SELF);
const hlcAt = (n: number): bigint => (1_800_000_000_000n + BigInt(n)) << 16n;

function solo(ops: PersistedSolo['ops'], hlc?: bigint): PersistedSolo {
  const last = ops[ops.length - 1];
  return {
    deviceId: SELF.slice(),
    localCounter: last?.counter ?? 0n,
    hlc: hlc ?? last?.hlc ?? 0n,
    ops,
  };
}

const op = (counter: number, opType: number, payload: unknown, hlc = hlcAt(counter)) => ({
  counter: BigInt(counter),
  hlc,
  opType,
  payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
});

describe('modelFromSolo', () => {
  it('replays solo ops into the model the same way the receive path would', () => {
    const ops = [
      op(1, OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'ramen' } }),
      op(2, OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'tacos' } }),
      op(3, OP.REACTION_SET, { idea: `${SELF_HEX}:1`, value: 'love' }),
      op(4, OP.IDEA_EDIT, { idea: `${SELF_HEX}:2`, fields: { name: 'street tacos' } }),
    ];
    const built = modelFromSolo(solo(ops), SELF);

    // The same ops through the receive path's own pieces: a receiver whose roster is this
    // phone alone (slot 0, the creator), `toModelOp`, then `applyOp`.
    const receiver = createReceiverState({
      coupleId: new Uint8Array(16),
      selfDeviceId: SELF,
      roster: [
        {
          dr: { slot: 0, deviceId: SELF, signPk: SIGN_PK, kemPk: new Uint8Array(1216) },
          status: 0,
          finalCounter: 0n,
          authority: 0,
        },
      ],
    });
    const roster = rosterOf(receiver);
    const expected = createState();
    for (const o of ops) {
      const m = toModelOp({
        device: SELF_HEX,
        counter: o.counter,
        hlc: o.hlc,
        opType: o.opType,
        flags: 0,
        vv: [],
        payload: utf8ToBytes(o.payload),
      });
      if (!m.ok) throw new Error('fixture op must convert');
      expect(applyOp(expected, m.op, roster).status).toBe('applied');
    }

    expect(built.skipped).toBe(0);
    expect(canonicalState(built.model)).toBe(canonicalState(expected));
    expect(listIdeas(built.model)).toEqual(listIdeas(expected));
    expect(listIdeas(built.model).map((i) => i.id)).toEqual([`${SELF_HEX}:1`, `${SELF_HEX}:2`]);
    expect(reactionView(built.model, `${SELF_HEX}:1`, 0)).toEqual(
      reactionView(expected, `${SELF_HEX}:1`, 0),
    );
    expect(reactionView(built.model, `${SELF_HEX}:1`, 0).mine).toBe('love');
  });

  it('null record gives an empty model', () => {
    const r = modelFromSolo(null, SELF);
    expect(r.skipped).toBe(0);
    expect(r.hlc.value).toBe(0n);
    expect(canonicalState(r.model)).toBe(canonicalState(createState()));
    expect(listIdeas(r.model)).toEqual([]);
    expect(canonicalState(modelFromSolo(solo([]), SELF).model)).toBe(canonicalState(createState()));
  });

  it('a bad payload is skipped and counted', () => {
    const ops = [
      op(1, OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'ramen' } }),
      op(2, OP.IDEA_CREATE, '{not json'),
      op(3, OP.IDEA_CREATE, { kind: 'no such kind', fields: {} }),
      op(4, OP.REACTION_SET, { idea: `${SELF_HEX}:1`, value: 'love' }),
    ];
    const r = modelFromSolo(solo(ops), SELF);
    expect(r.skipped).toBe(2);
    expect(listIdeas(r.model).map((i) => i.id)).toEqual([`${SELF_HEX}:1`]);
    expect(reactionView(r.model, `${SELF_HEX}:1`, 0).mine).toBe('love');
  });

  it('the returned hlc is at least the record hlc', () => {
    const ops = [op(1, OP.IDEA_CREATE, { kind: 'eat', fields: { name: 'ramen' } })];
    const ahead = hlcAt(50);
    expect(modelFromSolo(solo(ops, ahead), SELF).hlc.value).toBeGreaterThanOrEqual(ahead);
    expect(modelFromSolo(solo(ops), SELF).hlc.value).toBeGreaterThanOrEqual(hlcAt(1));
    // A clock that is stamped next stays ahead of everything written.
    const next = modelFromSolo(solo(ops, ahead), SELF).hlc.send(1_800_000_000_000);
    expect(next).toBeGreaterThan(ahead);
  });
});
