import type { SyncUiNotice, SyncUiNoticeCode } from '@buridan/core';
import { COPY } from '../../src/pairing/copy';
import {
  failureText,
  noticeKey,
  pairingNoticeText,
  syncNoticeView,
  visibleNotices,
} from '../../src/pairing/notice-map';
import type { NoticeCtx } from '../../src/pairing/notice-map';
import type { PairingFailure, PairingNotice } from '../../src/runtime/pairing-session';

const ALL_FAILURES: Record<PairingFailure, true> = {
  not_available: true,
  bad_qr: true,
  relay_refused: true,
  aborted: true,
  expired: true,
  welcome_rejected: true,
  welcome_timeout: true,
  gave_up: true,
  restart: true,
  second_party_alarm: true,
  pairing_did_not_finish: true,
  internal_error: true,
  cannot_reach: true,
  rate_limited: true,
};

const ALL_PAIRING_NOTICES: Record<PairingNotice, true> = {
  join_attempt_failed: true,
  connection_problem: true,
  relay_refused: true,
  internal_error: true,
  still_trying: true,
};

const ALL_CODES: Record<SyncUiNoticeCode, true> = {
  clock_skew: true,
  update_required: true,
  equivocation: true,
  bad_item: true,
  gap: true,
  cannot_reach: true,
  space_deleted: true,
  storage_failed: true,
  quota_full: true,
  write_too_large: true,
  write_conflict: true,
  delivery_stalled: true,
  internal_error: true,
};

const WELCOME_CODES = [
  'decrypt',
  'malformed',
  'roster',
  'inviter_fp',
  'inviter_slot',
  'inviter_id',
  'welcome_sig',
  'epoch',
  'couple_nonce',
];

const NOW = 10_000_000_000;
const HOUR = 3_600_000;
const PARTNER = 'aa11';

function ctx(over: Partial<NoticeCtx> = {}): NoticeCtx {
  return { partnerName: 'Sam', partnerDeviceId: PARTNER, nowMs: NOW, ...over };
}

function clean(text: string): void {
  expect(text.length).toBeGreaterThan(10);
  expect(text).not.toContain('\u2014');
  expect(text).not.toMatch(/undefined|null|\[object/);
}

describe('failureText', () => {
  it('every PairingFailure has text', () => {
    for (const role of ['inviter', 'joiner'] as const) {
      for (const f of Object.keys(ALL_FAILURES) as PairingFailure[]) {
        const out = failureText(f, 'Alex', undefined, role);
        clean(out.primary);
        expect([f, role, 'details' in out]).toEqual([f, role, false]);
        // A name that is not known yet still gives a whole sentence.
        clean(failureText(f, null, undefined, role).primary);
      }
    }
  });

  it('the joiner gets the design 7.3 sentences', () => {
    const j = (f: PairingFailure): string => failureText(f, 'Alex', undefined, 'joiner').primary;
    expect(j('bad_qr')).toBe('That code could not be read. Ask Alex for a new one.');
    expect(j('relay_refused')).toBe('The relay turned this down. Try again in a minute.');
    expect(j('aborted')).toBe('Alex stopped the pairing. Nothing was shared.');
    expect(j('expired')).toBe('That code ran out. Ask Alex to show a new one.');
    expect(j('welcome_timeout')).toBe(
      "Alex's phone did not answer. Check that both phones are online.",
    );
    expect(j('gave_up')).toBe('You stopped the pairing.');
    expect(j('restart')).toBe('Pairing was interrupted. Start over.');
  });

  it('the inviter reads aborted and the generic failures in its own words', () => {
    const i = (f: PairingFailure): string => failureText(f, 'Alex', undefined, 'inviter').primary;
    expect(i('aborted')).toBe('The pairing was stopped. Nothing was shared.');
    expect(i('aborted')).not.toContain('Alex');
    expect(i('relay_refused')).toBe(COPY.startOver.byInviter.relay_refused);
    expect(i('second_party_alarm')).toBe(COPY.startOver.byInviter.second_party_alarm);
    expect(i('pairing_did_not_finish')).toBe('Pairing did not finish. Nothing was shared.');
    // Joiner-only reasons never reach an inviter; if one does, the sentence names no code.
    for (const f of ['bad_qr', 'expired', 'welcome_rejected', 'welcome_timeout'] as const) {
      expect(i(f)).toBe(COPY.startOver.byInviter.pairing_did_not_finish);
    }
  });

  it('the inviter whose new code could not be made hears why (rerun problem F)', () => {
    const t = (f: PairingFailure, ms?: number): string =>
      failureText(f, null, undefined, 'inviter', ms).primary;
    expect(t('cannot_reach')).toBe(COPY.extra.cannotReachServer);
    expect(t('cannot_reach')).toMatch(/cannot reach the server/i);
    expect(t('rate_limited', 1_800_000)).toBe(
      'Too many codes were made in a short time. Try again in 30 minutes.',
    );
    expect(t('rate_limited', 30_000)).toBe(
      'Too many codes were made in a short time. Try again in 1 minute.',
    );
    expect(t('rate_limited', 61_000)).toContain('2 minutes');
    expect(t('rate_limited')).toBe('Too many codes were made in a short time. Try again later.');
    expect(t('rate_limited', 0)).toBe('Too many codes were made in a short time. Try again later.');
  });

  it('a joiner internal_error uses the inviter-side wording', () => {
    const want = COPY.startOver.byInviter.internal_error;
    expect(failureText('internal_error', 'Alex', undefined, 'joiner').primary).toBe(want);
    expect(failureText('internal_error', 'Alex', undefined, 'inviter').primary).toBe(want);
  });

  it('not_available is the runtime sentence for both roles', () => {
    for (const role of ['inviter', 'joiner'] as const) {
      expect(failureText('not_available', 'Alex', undefined, role).primary).toBe(
        COPY.startOver.byInviter.not_available,
      );
    }
  });

  it('welcome_rejected primary text never contains the welcome code', () => {
    for (const code of WELCOME_CODES) {
      const out = failureText('welcome_rejected', 'Alex', code, 'joiner');
      expect(out.primary).toBe(COPY.startOver.reasons.welcome_rejected('Alex'));
      expect(out.primary).not.toContain(code);
      expect(out.details).toBe(code);
    }
    expect('details' in failureText('welcome_rejected', 'Alex', undefined, 'joiner')).toBe(false);
  });

  it('the welcome code is shown for welcome_rejected only', () => {
    for (const f of Object.keys(ALL_FAILURES) as PairingFailure[]) {
      if (f === 'welcome_rejected') continue;
      expect('details' in failureText(f, 'Alex', 'inviter_fp', 'joiner')).toBe(false);
    }
    expect('details' in failureText('welcome_rejected', 'Alex', 'inviter_fp', 'inviter')).toBe(
      false,
    );
  });

  it('the inviter name is sanitised in the sentence', () => {
    const out = failureText('aborted', '‮Alex\u0007‬', undefined, 'joiner').primary;
    expect(out).toBe('Alex stopped the pairing. Nothing was shared.');
    const long = failureText('bad_qr', 'x'.repeat(5000), undefined, 'joiner').primary;
    expect(long.length).toBeLessThan(200);
  });

  it('an unknown or empty inviter name falls back to "your partner" with a capital at the start', () => {
    expect(failureText('bad_qr', null, undefined, 'joiner').primary).toBe(
      'That code could not be read. Ask your partner for a new one.',
    );
    expect(failureText('aborted', null, undefined, 'joiner').primary).toBe(
      'Your partner stopped the pairing. Nothing was shared.',
    );
    expect(failureText('welcome_timeout', '‮‬', undefined, 'joiner').primary).toBe(
      "Your partner's phone did not answer. Check that both phones are online.",
    );
  });
});

describe('pairingNoticeText', () => {
  it('every PairingNotice has text and an action', () => {
    for (const n of Object.keys(ALL_PAIRING_NOTICES) as PairingNotice[]) {
      clean(pairingNoticeText(n).text);
    }
    expect(pairingNoticeText('join_attempt_failed')).toEqual({
      text: COPY.pairingNotices.join_attempt_failed,
      action: 'none',
    });
    expect(pairingNoticeText('connection_problem')).toEqual({
      text: 'No connection. Both phones need to be online.',
      action: 'retry',
    });
    expect(pairingNoticeText('relay_refused')).toEqual({
      text: 'The relay turned this down. Try again in a minute.',
      action: 'retry',
    });
    expect(pairingNoticeText('internal_error')).toEqual({
      text: COPY.pairingNotices.internal_error,
      action: 'none',
    });
    expect(pairingNoticeText('still_trying')).toEqual({
      text: "Still trying to reach your partner's phone. You can wait or cancel.",
      action: 'none',
    });
  });
});

describe('syncNoticeView', () => {
  it('every code has a view except space_deleted and cannot_reach, which have none', () => {
    for (const code of Object.keys(ALL_CODES) as SyncUiNoticeCode[]) {
      const n: SyncUiNotice = { code, device: PARTNER, serverTimeMs: BigInt(NOW) + 420000n };
      const view = syncNoticeView(n, ctx());
      if (code === 'space_deleted' || code === 'cannot_reach') {
        expect(view).toBeNull();
      } else {
        expect(view).not.toBeNull();
        clean(view?.text ?? '');
        expect(view?.code).toBe(code);
      }
    }
  });

  it('clock_skew says "about N minutes" from serverTimeMs and nowMs, rounded, never negative', () => {
    const ahead = syncNoticeView(
      { code: 'clock_skew', serverTimeMs: BigInt(NOW) + 7n * 60000n },
      ctx(),
    );
    expect(ahead?.text).toBe(
      "Your phone's clock looks wrong (off by about 7 minutes). Sync is paused until it is fixed.",
    );
    expect(ahead?.minutesOff).toBe(7);
    expect(ahead?.action).toBe('open_date_settings');
    const behind = syncNoticeView(
      { code: 'clock_skew', serverTimeMs: BigInt(NOW) - 7n * 60000n },
      ctx(),
    );
    expect(behind?.minutesOff).toBe(7);
    expect(behind?.text).toContain('about 7 minutes');
    // 90 seconds rounds to 2; anything under half a minute still reads "about 1 minute".
    expect(
      syncNoticeView({ code: 'clock_skew', serverTimeMs: BigInt(NOW) + 90000n }, ctx())?.minutesOff,
    ).toBe(2);
    const tiny = syncNoticeView({ code: 'clock_skew', serverTimeMs: BigInt(NOW) + 5000n }, ctx());
    expect(tiny?.minutesOff).toBe(1);
    expect(tiny?.text).toContain('about 1 minute)');
  });

  it('clock_skew without the relay time gives the sentence with no number', () => {
    const view = syncNoticeView({ code: 'clock_skew' }, ctx());
    expect(view?.text).toBe("Your phone's clock looks wrong. Sync is paused until it is fixed.");
    expect(view?.minutesOff).toBeUndefined();
  });

  it('equivocation names the partner and uses the benign cause first', () => {
    const view = syncNoticeView({ code: 'equivocation', device: PARTNER }, ctx());
    expect(view?.text).toBe(
      "Sam's phone sent two different changes with the same number. This usually happens after Sam restored a backup or moved to a new phone. Ask Sam. If Sam did not, leave this list and start a new one.",
    );
    const text = view?.text ?? '';
    expect(text.indexOf('restored a backup')).toBeGreaterThan(-1);
    expect(text.indexOf('restored a backup')).toBeLessThan(text.indexOf('leave this list'));
    expect(view?.severity).toBe('alarm');
    expect(view?.action).toBe('ask_first');
    expect(view?.actionLabels).toEqual(['Ask Sam first', 'Leave this list']);
  });

  it('an unknown device id falls back to "your partner"', () => {
    const eq = syncNoticeView({ code: 'equivocation', device: 'ffff' }, ctx());
    expect(eq?.text.startsWith("Your partner's phone sent two different changes")).toBe(true);
    expect(eq?.text).toContain('Ask your partner.');
    expect(eq?.text).not.toContain('ffff');
    expect(eq?.actionLabels).toEqual(['Ask your partner first', 'Leave this list']);
    const gap = syncNoticeView({ code: 'gap', device: 'ffff' }, ctx());
    expect(gap?.text).toBe("Some of your partner's changes have not arrived yet.");
    // The right device but no name known: the same fallback.
    const nameless = syncNoticeView({ code: 'gap', device: PARTNER }, ctx({ partnerName: null }));
    expect(nameless?.text).toBe("Some of your partner's changes have not arrived yet.");
    // A name that sanitises to nothing is not a name.
    const blank = syncNoticeView(
      { code: 'equivocation', device: PARTNER },
      ctx({ partnerName: '‮‬' }),
    );
    expect(blank?.text.startsWith("Your partner's phone sent")).toBe(true);
  });

  it('a partner name with a bidi override is sanitised in the sentence', () => {
    const view = syncNoticeView(
      { code: 'bad_item', device: PARTNER },
      ctx({ partnerName: '‮Sam‬' }),
    );
    expect(view?.text).toBe(
      "One change from Sam's phone was ignored because it did not check out.",
    );
    expect(view?.text).not.toMatch(/[‪-‮]/);
    expect(view?.action).toBe('dismiss');
  });

  it('maps severity and action for the rest of the closed set', () => {
    const v = (code: SyncUiNoticeCode): ReturnType<typeof syncNoticeView> =>
      syncNoticeView({ code, device: PARTNER, serverTimeMs: BigInt(NOW) }, ctx());
    expect([v('update_required')?.severity, v('update_required')?.action]).toEqual([
      'warn',
      'open_store',
    ]);
    expect(v('storage_failed')?.action).toBe('retry');
    expect(v('write_too_large')?.action).toBe('open_idea');
    expect(v('write_conflict')?.action).toBe('open_idea');
    expect(v('internal_error')?.action).toBe('copy_details');
    expect(v('quota_full')?.action).toBe('none');
    expect(v('quota_full')?.severity).toBe('info');
    expect(v('gap')?.action).toBe('none');
    expect(v('delivery_stalled')?.action).toBe('none');
  });
});

describe('visibleNotices', () => {
  it('cannot_reach never appears: the banner owns it, with a real date', () => {
    expect(visibleNotices([{ code: 'cannot_reach' }], ctx())).toEqual([]);
    expect(syncNoticeView({ code: 'cannot_reach' }, ctx())).toBeNull();
  });

  it('no visible notice text has an empty interpolation', () => {
    const everything: SyncUiNotice[] = (Object.keys(ALL_CODES) as SyncUiNoticeCode[]).map(
      (code) => ({ code, device: PARTNER, serverTimeMs: BigInt(NOW) + 420000n }),
    );
    const bare: SyncUiNotice[] = (Object.keys(ALL_CODES) as SyncUiNoticeCode[]).map((code) => ({
      code,
    }));
    const seenAll = new Map(everything.map((n) => [noticeKey(n), NOW - 2 * HOUR]));
    for (const list of [everything, bare]) {
      for (const c of [
        ctx({ firstSeenMs: seenAll }),
        ctx({ partnerName: null, firstSeenMs: seenAll }),
      ]) {
        for (const v of visibleNotices(list, c)) {
          expect(v.text).not.toMatch(/since \.|since\s*$|\s{2,}|\(\)|undefined|null|NaN/);
          expect(v.text).not.toMatch(/ \./);
          expect(v.text.trim()).toBe(v.text);
        }
      }
    }
    // The populated pass really did reach several notices.
    expect(visibleNotices(everything, ctx({ firstSeenMs: seenAll })).length).toBeGreaterThan(8);
  });

  it('space_deleted is never visible', () => {
    const out = visibleNotices([{ code: 'space_deleted' }, { code: 'quota_full' }], ctx());
    expect(out.map((v) => v.code)).toEqual(['quota_full']);
    expect(visibleNotices([{ code: 'space_deleted' }], ctx())).toEqual([]);
  });

  it('gap is hidden under an hour and visible after', () => {
    const gap: SyncUiNotice = { code: 'gap', device: PARTNER };
    const key = noticeKey(gap);
    const seen = (at: number): NoticeCtx => ctx({ firstSeenMs: new Map([[key, at]]) });
    expect(visibleNotices([gap], seen(NOW - HOUR + 1))).toEqual([]);
    expect(visibleNotices([gap], seen(NOW - HOUR)).map((v) => v.code)).toEqual(['gap']);
    expect(visibleNotices([gap], seen(NOW - 5 * HOUR)).map((v) => v.code)).toEqual(['gap']);
    // Nothing known about its age: hidden, never guessed.
    expect(visibleNotices([gap], ctx())).toEqual([]);
    // A future first-seen time (a clock that moved back) does not show it.
    expect(visibleNotices([gap], seen(NOW + HOUR))).toEqual([]);
  });

  it('delivery_stalled shows only when the partner is the named device', () => {
    const stalled = (device?: string): SyncUiNotice =>
      device === undefined ? { code: 'delivery_stalled' } : { code: 'delivery_stalled', device };
    expect(visibleNotices([stalled(PARTNER)], ctx()).map((v) => v.code)).toEqual([
      'delivery_stalled',
    ]);
    expect(visibleNotices([stalled('ffff')], ctx())).toEqual([]);
    expect(visibleNotices([stalled()], ctx())).toEqual([]);
    expect(visibleNotices([stalled(PARTNER)], ctx({ partnerDeviceId: null }))).toEqual([]);
    expect(visibleNotices([stalled(PARTNER)], ctx())[0]?.text).toBe(
      "Sam is not receiving your latest changes. Check that Sam's phone is online.",
    );
  });

  it('alarms sort first and the rest keep their order', () => {
    const out = visibleNotices(
      [
        { code: 'storage_failed' },
        { code: 'bad_item', device: PARTNER },
        { code: 'equivocation', device: PARTNER },
        { code: 'quota_full' },
      ],
      ctx(),
    );
    expect(out.map((v) => v.code)).toEqual([
      'equivocation',
      'storage_failed',
      'bad_item',
      'quota_full',
    ]);
  });

  it('two notices of one code for different devices stay separate and keyed', () => {
    const out = visibleNotices(
      [
        { code: 'bad_item', device: PARTNER },
        { code: 'bad_item', device: 'ffff' },
      ],
      ctx(),
    );
    expect(out).toHaveLength(2);
    expect(new Set(out.map((v) => v.key)).size).toBe(2);
    expect(out.map((v) => v.text).join('\n')).not.toContain('ffff');
  });
});
