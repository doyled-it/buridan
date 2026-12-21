declare const __dirname: string;
const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');

import type { Banner } from '../../src/runtime/app-session';
import type { UsSnapshot } from '../../src/pairing/us-session';
import { COPY } from '../../src/pairing/copy';
import { formatDate, readOnlyCopyKind, spaceStatus } from '../../src/pairing/space-model';
import { modelWith } from '../support/fake-session';

// Formatting tests pin the timezone to UTC, so they pass in every timezone the machine may use.
const DEC_3_NOON_UTC = Date.UTC(2026, 11, 3, 12, 0, 0);
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

function snap(over: Partial<UsSnapshot> = {}): UsSnapshot {
  return {
    version: 1,
    mode: 'paired',
    boot: 'normal',
    selfName: 'Sam',
    partner: { deviceId: 'aa', name: 'Alex' },
    status: 'connected' as UsSnapshot['status'],
    banner: 'none',
    notices: [],
    firstSeenMs: new Map(),
    unreachableSinceMs: null,
    ended: null,
    earlierIdeaCount: 0,
    nowMs: NOW,
    keysRetryFailures: 0,
    oldListRecorded: false,
    ...over,
  };
}

function ended(by: 'self' | 'partner', endedAtMs = DEC_3_NOON_UTC): UsSnapshot['ended'] {
  return { model: modelWith(() => []), endedAtMs, by };
}

describe('spaceStatus', () => {
  it('relay_unproven_end keeps editable true and uses the exact tombstone words', () => {
    const s = spaceStatus(snap({ banner: 'relay_unproven_end' }));
    expect(s.banner).toBe('relay_unproven_end');
    expect(s.editable).toBe(true);
    expect(s.offerStartNew).toBe(false);
    expect(s.endedAtMs).toBeNull();
    // The model returns a kind; the words come from COPY.
    expect(COPY.tombstone.unprovenEnd).toBe(
      'The relay says the space was ended but could not prove it.',
    );
  });

  it('relay_unproven_end_clock uses the clock wording of design 7.2', () => {
    const s = spaceStatus(snap({ banner: 'relay_unproven_end_clock' }));
    expect(s.banner).toBe('relay_unproven_end_clock');
    expect(s.editable).toBe(true);
    expect(s.offerStartNew).toBe(false);
    expect(COPY.tombstone.clockMayBeWrong).toBe("your phone's clock may be wrong");
    expect(COPY.extra.unprovenEndClock).toContain(COPY.tombstone.clockMayBeWrong);
  });

  it('cannot_reach is editable, has retry, has sinceMs, offerStartNew is true exactly when the banner is cannot_reach', () => {
    const since = DEC_3_NOON_UTC;
    const s = spaceStatus(snap({ banner: 'cannot_reach', unreachableSinceMs: since }));
    expect(s).toEqual({
      editable: true,
      banner: 'cannot_reach',
      sinceMs: since,
      endedAtMs: null,
      offerStartNew: true,
      retry: true,
    });
    const banners: Banner[] = [
      'none',
      'cannot_reach',
      'not_reaching_partner',
      'relay_unproven_end',
      'relay_unproven_end_clock',
    ];
    for (const banner of banners) {
      expect(spaceStatus(snap({ banner, unreachableSinceMs: since })).offerStartNew).toBe(
        banner === 'cannot_reach',
      );
    }
  });

  it('cannot_reach with no recorded start has a null sinceMs', () => {
    const s = spaceStatus(snap({ banner: 'cannot_reach', unreachableSinceMs: null }));
    expect(s.sinceMs).toBeNull();
    expect(s.offerStartNew).toBe(true);
  });

  it('sinceMs is only reported while the banner is cannot_reach', () => {
    const s = spaceStatus(snap({ banner: 'none', unreachableSinceMs: DEC_3_NOON_UTC }));
    expect(s.sinceMs).toBeNull();
    expect(s.retry).toBe(false);
  });

  it('not_reaching_partner is editable with no start-new offer', () => {
    const s = spaceStatus(snap({ banner: 'not_reaching_partner' }));
    expect(s.editable).toBe(true);
    expect(s.banner).toBe('not_reaching_partner');
    expect(s.offerStartNew).toBe(false);
    expect(s.retry).toBe(false);
  });

  it('a paired copy with no banner is editable and quiet', () => {
    expect(spaceStatus(snap())).toEqual({
      editable: true,
      banner: 'none',
      sinceMs: null,
      endedAtMs: null,
      offerStartNew: false,
      retry: false,
    });
  });

  it('a solo copy is editable with no banner, whatever a stale snapshot banner says', () => {
    const s = spaceStatus(snap({ mode: 'solo', partner: null, banner: 'cannot_reach' }));
    expect(s.editable).toBe(true);
    expect(s.banner).toBe('none');
    expect(s.offerStartNew).toBe(false);
  });

  it('readonly with by self gives left, by partner gives ended_by_partner', () => {
    const mine = snap({ mode: 'readonly', ended: ended('self') });
    const theirs = snap({ mode: 'readonly', ended: ended('partner') });
    expect(readOnlyCopyKind(mine)).toBe('left');
    expect(readOnlyCopyKind(theirs)).toBe('ended_by_partner');
    expect(spaceStatus(mine)).toEqual({
      editable: false,
      banner: 'ended_self',
      sinceMs: null,
      endedAtMs: DEC_3_NOON_UTC,
      offerStartNew: false,
      retry: false,
    });
    const t = spaceStatus(theirs);
    expect(t.banner).toBe('ended_partner');
    expect(t.editable).toBe(false);
    expect(t.endedAtMs).toBe(DEC_3_NOON_UTC);
  });

  it('readonly without an ended record is treated as lost, never as editable', () => {
    const s = spaceStatus(snap({ mode: 'readonly', ended: null }));
    expect(s.editable).toBe(false);
    expect(s.banner).toBe('lost');
    expect(s.endedAtMs).toBeNull();
    expect(readOnlyCopyKind(snap({ mode: 'readonly', ended: null }))).toBeNull();
  });

  it('mode lost is not editable', () => {
    const s = spaceStatus(snap({ mode: 'lost', partner: null }));
    expect(s.editable).toBe(false);
    expect(s.banner).toBe('lost');
    expect(s.offerStartNew).toBe(false);
  });

  it('only a readonly snapshot with an ended record is ever not editable among live modes', () => {
    const banners: Banner[] = [
      'none',
      'cannot_reach',
      'not_reaching_partner',
      'relay_unproven_end',
      'relay_unproven_end_clock',
    ];
    for (const mode of ['solo', 'paired'] as const) {
      for (const banner of banners) {
        // Even a stale ended record cannot freeze a live copy.
        expect(spaceStatus(snap({ mode, banner, ended: ended('partner') })).editable).toBe(true);
      }
    }
  });

  it('readOnlyCopyKind is null for every mode but readonly', () => {
    for (const mode of ['solo', 'paired', 'lost'] as const) {
      expect(readOnlyCopyKind(snap({ mode, ended: ended('self') }))).toBeNull();
    }
  });
});

describe('formatDate', () => {
  it('formatDate uses the snapshot clock', () => {
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => {
      throw new Error('Date.now read');
    });
    try {
      expect(formatDate(DEC_3_NOON_UTC, 'en-US', 'UTC')).toBe('Dec 3');
      const s = spaceStatus(snap({ banner: 'cannot_reach', unreachableSinceMs: DEC_3_NOON_UTC }));
      expect(formatDate(s.sinceMs ?? 0, 'en-US', 'UTC')).toBe('Dec 3');
    } finally {
      spy.mockRestore();
    }
  });

  it('is short, deterministic and explicit about the locale', () => {
    expect(formatDate(DEC_3_NOON_UTC, 'en-US', 'UTC')).toBe('Dec 3');
    expect(formatDate(Date.UTC(2026, 0, 15, 12), 'en-US', 'UTC')).toBe('Jan 15');
    // The default locale is en-US and the default timezone is local: only the shape is fixed.
    expect(formatDate(DEC_3_NOON_UTC)).toMatch(/^Dec [34]$/);
    expect(formatDate(DEC_3_NOON_UTC)).toBe(formatDate(DEC_3_NOON_UTC, 'en-US'));
  });
});

describe('source hygiene', () => {
  it('no function reads Date.now', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/pairing/space-model.ts'), 'utf8');
    const code = src
      .split('\n')
      .filter((l: string) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .join('\n');
    expect(code).not.toMatch(/Date\.now/);
    expect(code).not.toMatch(/new Date\(\s*\)/);
    expect(code).not.toMatch(/performance\.now/);
  });
});
