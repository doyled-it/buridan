import { describe, expect, it } from 'vitest';
import { KNOWN_OP_TYPES, OP, isKnownType } from '../src/payloads';

describe('KNOWN_OP_TYPES', () => {
  it('KNOWN_OP_TYPES matches isKnownType for every OP value and rejects the rest', () => {
    for (const t of Object.values(OP)) {
      expect(KNOWN_OP_TYPES.has(t)).toBe(isKnownType(t));
    }
    // Every u16 op type: the set and the predicate agree, so no type is missed.
    for (let t = 0; t <= 0xffff; t++) {
      expect(KNOWN_OP_TYPES.has(t), `type ${t}`).toBe(isKnownType(t));
    }
    // Spot checks on both sides of the line.
    for (const t of [OP.IDEA_CREATE, OP.HISTORY_VOID, OP.DECISION_START, OP.DECISION_EVENT_LAST]) {
      expect(KNOWN_OP_TYPES.has(t)).toBe(true);
    }
    // device_add belongs to the envelope layer; reserved ranges are not understood.
    for (const t of [0x0001, 0x0000, OP.PRIVATE_FIRST, OP.CHORE_PREFS_FIRST, 0x0104, 0x8000]) {
      expect(KNOWN_OP_TYPES.has(t)).toBe(false);
    }
  });
});
