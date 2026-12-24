// Task 29: the one place that says what a session may do. Pure: a snapshot's editable, mode and boot
// in, five booleans and a notice out.

import { capabilities } from '../../src/ideas/capabilities';
import type { BootState, Mode } from '../../src/runtime/app-session';

const ALL = {
  canAdd: true,
  canReact: true,
  canEdit: true,
  canDelete: true,
  canLabel: true,
  notice: 'none',
} as const;

const NOTHING = {
  canAdd: false,
  canReact: false,
  canEdit: false,
  canDelete: false,
  canLabel: false,
  notice: 'read_only',
} as const;

function snap(mode: Mode, boot: BootState) {
  return { mode, boot, editable: (mode === 'solo' || mode === 'paired') && boot === 'normal' };
}

describe('capabilities', () => {
  it('solo and paired normal allow everything', () => {
    expect(capabilities(snap('solo', 'normal'))).toEqual(ALL);
    expect(capabilities(snap('paired', 'normal'))).toEqual(ALL);
  });

  it('readonly and lost allow nothing and give the read_only notice', () => {
    expect(capabilities(snap('readonly', 'normal'))).toEqual(NOTHING);
    expect(capabilities(snap('lost', 'normal'))).toEqual(NOTHING);
  });

  it('a non-normal boot (lost_keys, mismatch, keys_unreadable) gives nothing', () => {
    const boots: BootState[] = ['lost_keys', 'mismatch', 'keys_unreadable'];
    for (const boot of boots) {
      expect(capabilities(snap('solo', boot))).toEqual(NOTHING);
      expect(capabilities(snap('paired', boot))).toEqual(NOTHING);
    }
  });

  it('follows editable alone when the pair disagrees with it', () => {
    // A snapshot that says editable is false never allows a write, whatever mode and boot read.
    expect(capabilities({ mode: 'solo', boot: 'normal', editable: false })).toEqual(NOTHING);
    // And a non-normal boot never allows one even if editable were stale.
    expect(capabilities({ mode: 'solo', boot: 'mismatch', editable: true })).toEqual(NOTHING);
  });
});
