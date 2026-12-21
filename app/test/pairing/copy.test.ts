import type { StartOverReason, SyncNoticeCode } from '@buridan/core';
import { COPY } from '../../src/pairing/copy';
import { PEER_FALLBACK } from '../../src/pairing/peer-text';

declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');

// A Record over the closed set, so a code added to core makes this file fail to typecheck until
// the copy (and this table) names it.
const ALL_NOTICE_CODES: Record<SyncNoticeCode | 'internal_error', true> = {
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

const ALL_REASONS: Record<StartOverReason, true> = {
  bad_qr: true,
  relay_refused: true,
  aborted: true,
  expired: true,
  welcome_rejected: true,
  welcome_timeout: true,
  gave_up: true,
  restart: true,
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

const MARK = 'ZQXNAME';

/** Every string in the copy tree, calling each function with the marker for strings and 3 for numbers. */
function everyString(node: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof node === 'string') {
    out.push({ path, text: node });
  } else if (typeof node === 'function') {
    const fn = node as (...a: unknown[]) => unknown;
    const args = Array.from({ length: fn.length }, () => MARK);
    // A function that wants a number gets the marker too; the template renders it as text.
    everyString(fn(...args), `${path}()`, out);
  } else if (Array.isArray(node)) {
    node.forEach((n, i) => everyString(n, `${path}[${i}]`, out));
  } else if (node !== null && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) everyString(v, `${path}.${k}`, out);
  }
}

describe('pairing COPY', () => {
  it('every design 7.3 reason has a sentence', () => {
    for (const reason of Object.keys(ALL_REASONS) as StartOverReason[]) {
      const text = COPY.startOver.reasons[reason]('Alex');
      expect(text.length).toBeGreaterThan(10);
    }
    expect(Object.keys(COPY.startOver.reasons).sort()).toEqual(Object.keys(ALL_REASONS).sort());
    expect(COPY.startOver.reasons.bad_qr('Alex')).toBe(
      'That code could not be read. Ask Alex for a new one.',
    );
    expect(COPY.startOver.reasons.relay_refused('Alex')).toBe(
      'The relay turned this down. Try again in a minute.',
    );
    expect(COPY.startOver.reasons.aborted('Alex')).toBe(
      'Alex stopped the pairing. Nothing was shared.',
    );
    expect(COPY.startOver.reasons.expired('Alex')).toBe(
      'That code ran out. Ask Alex to show a new one.',
    );
    expect(COPY.startOver.reasons.welcome_rejected('Alex')).toBe(
      "Something did not check out, so nothing was shared. Start over, and make sure you scan the code on Alex's phone.",
    );
    expect(COPY.startOver.reasons.welcome_timeout('Alex')).toBe(
      "Alex's phone did not answer. Check that both phones are online.",
    );
    expect(COPY.startOver.reasons.gave_up('Alex')).toBe('You stopped the pairing.');
    expect(COPY.startOver.reasons.restart('Alex')).toBe('Pairing was interrupted. Start over.');
  });

  it('every closed SyncNoticeCode plus internal_error has an entry in COPY.notices', () => {
    const args = { partner: 'Sam', minutes: 7, date: 'Dec 3' };
    for (const code of Object.keys(ALL_NOTICE_CODES) as (SyncNoticeCode | 'internal_error')[]) {
      const entry = COPY.notices[code];
      expect(entry).toBeDefined();
      const body = entry.body(args);
      if (code === 'space_deleted') {
        // A hint only: never shown on its own (design 7.2).
        expect(body).toBeNull();
        expect(entry.actions(args)).toEqual([]);
      } else {
        expect(typeof body).toBe('string');
        expect((body as string).length).toBeGreaterThan(10);
      }
    }
    expect(Object.keys(COPY.notices).sort()).toEqual(Object.keys(ALL_NOTICE_CODES).sort());
    expect(COPY.notices.equivocation.alarm).toBe(true);
    expect(COPY.notices.bad_item.alarm).toBe(false);
    expect(COPY.notices.clock_skew.body(args)).toBe(
      "Your phone's clock looks wrong (off by about 7 minutes). Sync is paused until it is fixed.",
    );
    expect(COPY.notices.clock_skew.actions(args)).toEqual(['Open date settings']);
    expect(COPY.notices.cannot_reach.body(args)).toBe(
      'Cannot reach your space since Dec 3. Your changes are saved here and will send when it is back.',
    );
    expect(COPY.notices.equivocation.actions(args)).toEqual(['Ask Sam first', 'Leave this list']);
    expect(COPY.notices.internal_error.actions(args)).toEqual(['Copy details']);
  });

  it('a notice that names a phone falls back to an unknown phone, never a hex id', () => {
    const args = { partner: null, minutes: 1, date: 'Dec 3' };
    expect(COPY.notices.bad_item.body(args)).toBe(
      'One change from an unknown phone was ignored because it did not check out.',
    );
    expect(COPY.notices.clock_skew.body(args)).toContain('about 1 minute)');
  });

  it('delivery_stalled and equivocation read as your partner when the device is unknown', () => {
    const args = { partner: null, minutes: 1, date: 'Dec 3' };
    expect(COPY.notices.delivery_stalled.body(args)).toBe(
      "Your partner is not receiving your latest changes. Check that your partner's phone is online.",
    );
    expect(COPY.notices.equivocation.body(args)).toBe(
      "Your partner's phone sent two different changes with the same number. This usually happens after your partner restored a backup or moved to a new phone. Ask your partner. If your partner did not, leave this list and start a new one.",
    );
    expect(COPY.notices.equivocation.actions(args)).toEqual([
      'Ask your partner first',
      'Leave this list',
    ]);
    for (const text of [
      COPY.notices.delivery_stalled.body(args) as string,
      COPY.notices.equivocation.body(args) as string,
    ]) {
      expect(text).not.toMatch(/unknown/i);
      expect(text).not.toMatch(/the other person/i);
    }
  });

  it('the copy file defines each repeated label once', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../src/pairing/copy.ts'), 'utf8');
    for (const literal of [
      'Start a new list',
      'Delete this copy',
      'Not this phone? Start over',
      'Leave this list',
      'your partner',
    ]) {
      const count = source.split(`'${literal}'`).length - 1;
      expect([literal, count <= 1]).toEqual([literal, true]);
    }
    expect(COPY.recovery.startNewList).toBe(COPY.ended.startNewList);
    expect(COPY.extra.startNewSpace).toBe(COPY.ended.startNewList);
    expect(COPY.us.deleteCopy).toBe(COPY.ended.deleteCopy);
    expect(COPY.extra.notThisPhone).toBe(COPY.us.startOver);
    expect(COPY.extra.yourPartner).toBe(PEER_FALLBACK);
    expect(COPY.extra.partner).toBe('Your partner');
  });

  it('copy functions never place a name inside a longer sentence without the name argument', () => {
    const named: [string, string][] = [
      ['allow.heading', COPY.allow.heading(MARK)],
      ['allow.safety', COPY.allow.safety(MARK)],
      ['allow.allow', COPY.allow.allow(MARK)],
      ['allow.phoneLine', COPY.allow.phoneLine(MARK, 'Pixel 9')],
      ['confirm.heading', COPY.confirm.heading(MARK)],
      ['confirm.question', COPY.confirm.question(MARK, 'Pixel 9')],
      ['confirm.phrase', COPY.confirm.phrase(MARK)],
      ['check.headline', COPY.check.headline(MARK)],
      ['check.stillToConfirm', COPY.check.stillToConfirm(MARK)],
      ['paired.heading', COPY.paired.heading(MARK)],
      ['paired.onItsWay', COPY.paired.onItsWay(MARK)],
      ['ended.partnerEnded', COPY.ended.partnerEnded(MARK, 'Dec 3', 41)],
      ['recovery.body', COPY.recovery.body(MARK)],
      ['us.partnerLastSent', COPY.us.partnerLastSent(MARK, '3 minutes ago')],
      ['unreachable.notReaching', COPY.unreachable.notReaching(MARK)],
      ['unreachable.partnerSilent', COPY.unreachable.partnerSilent(MARK, 3)],
      ['extra.checkNothingShared', COPY.extra.checkNothingShared(MARK)],
    ];
    for (const [name, text] of named) {
      expect([name, text.includes(MARK)]).toEqual([name, true]);
    }
    // And no function hard-codes a sample name from the design.
    const all: { path: string; text: string }[] = [];
    everyString(COPY, 'COPY', all);
    for (const { path, text } of all) {
      expect([path, /\b(Sam|Alex)\b/.test(text.replace(MARK, ''))]).toEqual([path, false]);
    }
  });

  it('no string holds an em dash or emoji', () => {
    const all: { path: string; text: string }[] = [];
    everyString(COPY, 'COPY', all);
    expect(all.length).toBeGreaterThan(100);
    for (const { path, text } of all) {
      expect([path, text.includes('\u2014')]).toEqual([path, false]);
      expect([path, /\p{Extended_Pictographic}/u.test(text)]).toEqual([path, false]);
    }
  });

  it('startOver.welcome_rejected is the generic sentence and never names the welcome code', () => {
    const text = COPY.startOver.reasons.welcome_rejected('Alex');
    for (const code of WELCOME_CODES) expect(text).not.toContain(code);
    expect(text).not.toMatch(/welcome|fingerprint|signature|decrypt/i);
    // The reasons take a name and nothing else, so no code can reach the sentence.
    expect(COPY.startOver.reasons.welcome_rejected.length).toBe(1);
    expect(COPY.startOver.details).toBe('Details');
  });

  it('the tombstone words keep the unverifiable end editable and never say the space ended', () => {
    expect(COPY.tombstone.unprovenEnd).toBe(
      'The relay says the space was ended but could not prove it.',
    );
    // The design's fragment stays in the group; the sentence the design does not give is under extra.
    expect(COPY.tombstone.clockMayBeWrong).toBe("your phone's clock may be wrong");
    expect('unprovenEndClock' in COPY.tombstone).toBe(false);
    expect(COPY.extra.unprovenEndClock).toBe(
      "The relay says the space was ended but could not prove it. The end date is in the future, so your phone's clock may be wrong.",
    );
    expect(COPY.unreachable.since('Dec 3')).toBe('Cannot reach your space since Dec 3.');
  });

  it('the design strings the screens quote are exact', () => {
    expect(COPY.invite.expiresIn('1:48')).toBe('Expires in 1:48');
    expect(COPY.invite.qrLabel).toBe('Pairing code, expires in 2 minutes');
    expect(COPY.allow.safety('Sam')).toBe('Only allow this if Sam is sitting next to you.');
    expect(COPY.allow.expires('1:40')).toBe('This request expires in 1:40');
    expect(COPY.confirm.question('Sam', 'Pixel 9')).toBe("Does Sam's Pixel 9 say this?");
    expect(COPY.confirm.phrase('Alex')).toBe('Paired with Alex');
    expect(COPY.confirm.answerWithin('1:52')).toBe('Answer within 1:52');
    expect(COPY.check.headline('Alex')).toBe('Paired with Alex.');
    expect(COPY.paired.heading('Sam')).toBe('Paired with Sam.');
    expect(COPY.prescan.readOnlyCopy(23)).toBe('Your 23 ideas become a read-only copy.');
    expect(COPY.prescan.lead(23)).toBe(
      'You have 23 ideas on this phone. Here is what happens to them if you join.',
    );
    expect(COPY.ended.partnerEnded('Sam', 'Dec 3', 41)).toBe(
      'Sam ended the shared list on Dec 3. This is a read-only copy of your 41 ideas. You can still look through it.',
    );
    expect(COPY.earlier.alreadyOnList(5)).toBe('5 are already on our list. Skip them?');
    expect(COPY.earlier.paused).toBe('Paused until tomorrow');
    expect(COPY.recovery.body('Sam')).toBe(
      "Something is missing on this phone. Your partner's list is safe. Start a new list, or ask Sam to leave and pair again.",
    );
    expect(COPY.leave.keepCopy).toBe('Leave and keep a read-only copy');
    expect(COPY.pairingNotices.second_party_alarm).toBe(
      'A second phone tried to join while you were pairing. If you did not plan this, stop and start over. Nothing was shared yet.',
    );
    expect(COPY.pairingNotices.join_attempt_failed).toBe(
      'Someone tried to join and it did not work. Nothing was shared. Your code still works.',
    );
  });

  it('the not-available sentence matches the runtime text', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PAIRING_NOT_AVAILABLE_TEXT } = require('../../src/runtime/pairing-session') as {
      PAIRING_NOT_AVAILABLE_TEXT: string;
    };
    expect(COPY.startOver.byInviter.not_available).toBe(PAIRING_NOT_AVAILABLE_TEXT);
  });
});
