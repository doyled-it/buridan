import { ALLOW_WINDOW_MS, YESNO_WINDOW_MS } from '../../src/pairing/countdown';
import { inviterScreen, joinerScreen, startOverKind } from '../../src/pairing/flow-model';
import type { Permission } from '../../src/pairing/flow-model';
import { PAIRING_NOT_AVAILABLE_TEXT } from '../../src/runtime/pairing-session';
import type { PairingFailure, PairingView } from '../../src/runtime/pairing-session';

const NOW = 1_000_000;

const ALL_FAILURES: PairingFailure[] = [
  'not_available',
  'bad_qr',
  'relay_refused',
  'aborted',
  'expired',
  'welcome_rejected',
  'welcome_timeout',
  'gave_up',
  'restart',
  'second_party_alarm',
  'pairing_did_not_finish',
  'internal_error',
  'cannot_reach',
  'rate_limited',
];

const INVITER_UI = { appActive: true, allowShownAtMs: null, nowMs: NOW, ranOut: false };
const JOINER_UI = {
  hasIdeas: false,
  permission: 'granted' as Permission,
  prescanDone: true,
};

const qr = (): PairingView => ({
  kind: 'qr',
  qr: new Uint8Array(84),
  expiresAtMs: 5n,
});
const allow = (): PairingView => ({ kind: 'allow', name: 'Sam', model: 'Pixel' });
const confirm = (): PairingView => ({ kind: 'confirm', name: 'Sam', model: 'Pixel' });

describe('inviterScreen', () => {
  it('idle is starting', () => {
    expect(inviterScreen({ kind: 'idle' }, INVITER_UI)).toEqual({
      screen: 'starting',
      ranOut: false,
    });
  });

  it('qr is invite', () => {
    expect(inviterScreen(qr(), INVITER_UI)).toEqual({ screen: 'invite', ranOut: false });
  });

  it('expired is the veiled invite', () => {
    expect(inviterScreen({ kind: 'expired' }, INVITER_UI)).toEqual({
      screen: 'invite_veiled',
      ranOut: false,
    });
  });

  it('an inactive app blanks the invite even when the view is qr', () => {
    const ui = { ...INVITER_UI, appActive: false };
    expect(inviterScreen(qr(), ui).screen).toBe('invite_blank');
    expect(inviterScreen({ kind: 'expired' }, ui).screen).toBe('invite_blank');
  });

  it('allow is the allow prompt, confirm the yes/no prompt', () => {
    expect(inviterScreen(allow(), INVITER_UI)).toEqual({ screen: 'allow', ranOut: false });
    expect(inviterScreen(confirm(), INVITER_UI)).toEqual({ screen: 'confirm', ranOut: false });
  });

  it('confirming is confirming', () => {
    expect(inviterScreen({ kind: 'confirming' }, INVITER_UI).screen).toBe('confirming');
  });

  it('paired is paired', () => {
    expect(inviterScreen({ kind: 'paired', name: 'Sam', model: 'Pixel' }, INVITER_UI)).toEqual({
      screen: 'paired',
      ranOut: false,
    });
  });

  it('joiner-only views on the inviter route wait calmly', () => {
    expect(inviterScreen({ kind: 'waiting' }, INVITER_UI).screen).toBe('starting');
    expect(inviterScreen({ kind: 'check', inviterName: 'Sam' }, INVITER_UI).screen).toBe(
      'starting',
    );
  });

  it('a stale allow view older than 2 minutes when the app returns maps to invite with ranOut true, never to startover', () => {
    const shown = NOW - ALLOW_WINDOW_MS - 1;
    const ui = { ...INVITER_UI, allowShownAtMs: shown };
    expect(inviterScreen(allow(), ui)).toEqual({ screen: 'invite', ranOut: true });
    expect(inviterScreen(allow(), { ...ui, allowShownAtMs: NOW - ALLOW_WINDOW_MS })).toEqual({
      screen: 'invite',
      ranOut: true,
    });
    expect(inviterScreen(allow(), { ...ui, allowShownAtMs: NOW - ALLOW_WINDOW_MS + 1 })).toEqual({
      screen: 'allow',
      ranOut: false,
    });
  });

  it('a stale confirm view maps to invite with ranOut true', () => {
    const ui = { ...INVITER_UI, allowShownAtMs: NOW - YESNO_WINDOW_MS - 5 };
    expect(inviterScreen(confirm(), ui)).toEqual({ screen: 'invite', ranOut: true });
  });

  it('an allow view with no shown time yet is not stale', () => {
    expect(inviterScreen(allow(), INVITER_UI).screen).toBe('allow');
  });

  it('a fresh qr view after an answered prompt maps to invite with ranOut true until dismissed', () => {
    const ui = { ...INVITER_UI, ranOut: true };
    expect(inviterScreen(qr(), ui)).toEqual({ screen: 'invite', ranOut: true });
    expect(inviterScreen({ kind: 'expired' }, ui)).toEqual({
      screen: 'invite_veiled',
      ranOut: true,
    });
    expect(inviterScreen(qr(), { ...ui, appActive: false })).toEqual({
      screen: 'invite_blank',
      ranOut: true,
    });
  });

  it('ranOut never accompanies a screen outside the invite family', () => {
    const ui = { ...INVITER_UI, ranOut: true };
    const views: PairingView[] = [
      { kind: 'idle' },
      allow(),
      confirm(),
      { kind: 'confirming' },
      { kind: 'paired', name: 'Sam', model: null },
      { kind: 'failed', reason: 'aborted' },
      { kind: 'failed', reason: 'not_available', text: PAIRING_NOT_AVAILABLE_TEXT },
    ];
    for (const v of views) {
      const out = inviterScreen(v, ui);
      expect(out.screen.startsWith('invite')).toBe(false);
      expect(out.ranOut).toBe(false);
    }
  });

  it.each(ALL_FAILURES)('failed %s maps to startover or unavailable', (reason) => {
    const out = inviterScreen({ kind: 'failed', reason }, INVITER_UI);
    expect(out).toEqual({
      screen: reason === 'not_available' ? 'unavailable' : 'startover',
      ranOut: false,
    });
  });

  it('not_available maps to unavailable with PAIRING_NOT_AVAILABLE_TEXT', () => {
    const view: PairingView = {
      kind: 'failed',
      reason: 'not_available',
      text: PAIRING_NOT_AVAILABLE_TEXT,
    };
    expect(inviterScreen(view, INVITER_UI).screen).toBe('unavailable');
    expect(view.kind === 'failed' && view.text).toBe(PAIRING_NOT_AVAILABLE_TEXT);
  });

  it('reads only the injected time', () => {
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => {
      throw new Error('Date.now read');
    });
    try {
      expect(inviterScreen(allow(), { ...INVITER_UI, allowShownAtMs: NOW }).screen).toBe('allow');
    } finally {
      spy.mockRestore();
    }
  });

  it('carries no view data in the result', () => {
    const out = inviterScreen(qr(), INVITER_UI);
    expect(Object.keys(out).sort()).toEqual(['ranOut', 'screen']);
  });
});

describe('joinerScreen', () => {
  const idle: PairingView = { kind: 'idle' };

  it('the prescan screen is shown only when hasIdeas and not yet done', () => {
    expect(joinerScreen(idle, { ...JOINER_UI, hasIdeas: true, prescanDone: false })).toBe(
      'prescan',
    );
    expect(joinerScreen(idle, { ...JOINER_UI, hasIdeas: true, prescanDone: true })).toBe(
      'scanning',
    );
  });

  it('hasIdeas false skips straight to permission', () => {
    expect(
      joinerScreen(idle, {
        hasIdeas: false,
        permission: 'undetermined',
        prescanDone: false,
      }),
    ).toBe('permission');
  });

  it('denied versus denied_blocked', () => {
    expect(joinerScreen(idle, { ...JOINER_UI, permission: 'denied' })).toBe('denied');
    expect(joinerScreen(idle, { ...JOINER_UI, permission: 'denied_blocked' })).toBe(
      'denied_blocked',
    );
  });

  it('undetermined asks, granted scans', () => {
    expect(joinerScreen(idle, { ...JOINER_UI, permission: 'undetermined' })).toBe('permission');
    expect(joinerScreen(idle, { ...JOINER_UI, permission: 'granted' })).toBe('scanning');
  });

  it('waiting, check and paired map straight through', () => {
    const ui = { ...JOINER_UI, hasIdeas: true, prescanDone: false, permission: 'denied' as const };
    expect(joinerScreen({ kind: 'waiting' }, ui)).toBe('waiting');
    expect(joinerScreen({ kind: 'check', inviterName: 'Alex' }, ui)).toBe('check');
    expect(joinerScreen({ kind: 'paired', name: 'Alex', model: null }, ui)).toBe('paired');
  });

  it('inviter-only views fall back to the entry screens', () => {
    for (const v of [
      qr(),
      { kind: 'expired' } as PairingView,
      allow(),
      confirm(),
      { kind: 'confirming' } as PairingView,
    ]) {
      expect(joinerScreen(v, JOINER_UI)).toBe('scanning');
    }
  });

  it.each(ALL_FAILURES)('failed %s maps to startover or unavailable', (reason) => {
    expect(joinerScreen({ kind: 'failed', reason }, JOINER_UI)).toBe(
      reason === 'not_available' ? 'unavailable' : 'startover',
    );
  });

  it('a failure shows even when the entry gates are unmet', () => {
    const ui = { hasIdeas: true, permission: 'denied' as const, prescanDone: false };
    expect(joinerScreen({ kind: 'failed', reason: 'gave_up' }, ui)).toBe('startover');
  });

  it('not_available maps to unavailable with PAIRING_NOT_AVAILABLE_TEXT', () => {
    const view: PairingView = {
      kind: 'failed',
      reason: 'not_available',
      text: PAIRING_NOT_AVAILABLE_TEXT,
    };
    expect(joinerScreen(view, JOINER_UI)).toBe('unavailable');
  });
});

describe('startOverKind', () => {
  it('names the joiner reason table', () => {
    for (const r of [
      'bad_qr',
      'relay_refused',
      'aborted',
      'expired',
      'welcome_rejected',
      'welcome_timeout',
      'gave_up',
      'restart',
    ] as PairingFailure[]) {
      expect(startOverKind(r)).toBe('joiner_reason');
    }
  });

  it('names the inviter failures outside that table', () => {
    for (const r of [
      'second_party_alarm',
      'pairing_did_not_finish',
      'internal_error',
      'cannot_reach',
      'rate_limited',
    ] as PairingFailure[]) {
      expect(startOverKind(r)).toBe('inviter_stopped');
    }
  });

  it('not_available is unavailable', () => {
    expect(startOverKind('not_available')).toBe('unavailable');
  });

  it('covers every failure', () => {
    for (const r of ALL_FAILURES) {
      expect(['joiner_reason', 'inviter_stopped', 'unavailable']).toContain(startOverKind(r));
    }
  });
});
