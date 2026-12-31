// What the space banner says and offers, from one `UsSnapshot` (pairing-screens plan, Task 25; design
// 7.2 and 6.5). Pure: no React, no clock (the snapshot carries `nowMs`), no platform. The words are in
// `copy.ts`; the partner's name is sanitised here before it goes into a sentence.
//
// The tombstone rule (owner, 2026-12-13): the unproven-end kinds and `cannot_reach` leave the list
// editable, and the model never turns a banner into a read-only copy. Only `spaceStatus` says a copy is
// read-only (a verified end or the person's own Leave), and the two `ended_*` kinds follow that.

import { listIdeas } from '@buridan/core';
import type { IconName } from '../icons/Icon';
import { COPY as IDEAS_COPY } from '../ideas/copy';
import { COPY, PEER_FALLBACK_CAPITAL } from './copy';
import { PEER_FALLBACK, sanitisePeerText } from './peer-text';
import { formatDate, spaceStatus } from './space-model';
import type { UsSnapshot } from './us-session';

export type SpaceBannerKind =
  | 'cannot_reach'
  | 'not_reaching_partner'
  | 'relay_unproven_end'
  | 'relay_unproven_end_clock'
  | 'ended_self'
  | 'ended_partner'
  /** A read-only copy with no record of an ending: the plain line. */
  | 'read_only';

export type SpaceBannerAction = 'retry' | 'start_new_space' | 'start_new_list' | 'delete_copy';

export type SpaceBannerView = {
  readonly kind: SpaceBannerKind;
  /** The whole sentence group: what a screen reader and the live region speak. */
  readonly text: string;
  /** The first line, drawn semibold, and the lines after it, drawn quieter. Null for a one line banner. */
  readonly headline: string | null;
  readonly detail: string | null;
  readonly icon: IconName;
  /** Display order. */
  readonly actions: readonly SpaceBannerAction[];
  /** The copy cannot be changed. False for every kind that leaves the list editable. */
  readonly readOnly: boolean;
};

/** The partner's name for a sentence: sanitised, clipped with an ellipsis, the stand-in when empty. */
export function partnerName(s: UsSnapshot, capital: boolean): string {
  const t = sanitisePeerText(s.partner?.name ?? '');
  if (t.text === PEER_FALLBACK) return capital ? PEER_FALLBACK_CAPITAL : PEER_FALLBACK;
  return t.clipped ? `${t.text}${COPY.extra.ellipsis}` : t.text;
}

function cannotReachText(sinceMs: number | null): string {
  const noDate = `${COPY.extra.cannotReachNoDate} ${COPY.unreachable.saved}`;
  if (sinceMs === null) return noDate;
  // The one sentence for the date lives in `COPY.notices.cannot_reach`; it is null only for a code that
  // has no words, which this one does.
  const dated = COPY.notices.cannot_reach.body({
    partner: null,
    minutes: 0,
    date: formatDate(sinceMs),
  });
  return dated ?? noDate;
}

export type SpaceBannerOptions = {
  /**
   * The caller's own word that the screen is read-only although the session reports no banner (a boot
   * that is not normal): it gets the plain line.
   */
  readOnly?: boolean;
  /**
   * A form or starter notice slot: always the plain read-only line, never an ended banner with its
   * "Start a new list" and "Delete this copy" buttons (those belong on the list, not inside an idea form).
   */
  plainLine?: boolean;
};

/** The banner to show, or null for none. */
export function spaceBannerView(
  s: UsSnapshot,
  { readOnly = false, plainLine: plain = false }: SpaceBannerOptions = {},
): SpaceBannerView | null {
  if (plain) return plainLine();
  const status = spaceStatus(s);
  switch (status.banner) {
    case 'cannot_reach':
      return {
        kind: 'cannot_reach',
        text: cannotReachText(status.sinceMs),
        headline: null,
        detail: null,
        icon: 'triangle-alert',
        actions: status.retry ? ['retry', 'start_new_space'] : [],
        readOnly: false,
      };
    case 'not_reaching_partner':
      return {
        kind: 'not_reaching_partner',
        text: COPY.unreachable.notReaching(partnerName(s, false)),
        headline: null,
        detail: null,
        icon: 'triangle-alert',
        actions: [],
        readOnly: false,
      };
    case 'relay_unproven_end':
      return {
        kind: 'relay_unproven_end',
        text: COPY.tombstone.unprovenEnd,
        headline: null,
        detail: null,
        icon: 'triangle-alert',
        actions: [],
        readOnly: false,
      };
    case 'relay_unproven_end_clock':
      return {
        kind: 'relay_unproven_end_clock',
        text: COPY.extra.unprovenEndClock,
        headline: null,
        detail: null,
        icon: 'triangle-alert',
        actions: [],
        readOnly: false,
      };
    case 'ended_self':
    case 'ended_partner': {
      const ended = s.ended;
      if (ended === null || status.endedAtMs === null) return plainLine();
      const date = formatDate(status.endedAtMs);
      const count = listIdeas(ended.model).length;
      return {
        kind: status.banner,
        text:
          status.banner === 'ended_self'
            ? COPY.extra.leftBanner(date, count)
            : COPY.ended.partnerEnded(partnerName(s, true), date, count),
        headline:
          status.banner === 'ended_self'
            ? COPY.extra.leftBannerHeadline(date)
            : COPY.ended.partnerEndedHeadline(partnerName(s, true), date),
        detail:
          status.banner === 'ended_self'
            ? COPY.extra.leftBannerDetail(count)
            : COPY.ended.partnerEndedDetail(count),
        icon: 'lock',
        actions: ['start_new_list', 'delete_copy'],
        readOnly: true,
      };
    }
    case 'lost':
      return plainLine();
    case 'none':
      return readOnly ? plainLine() : null;
  }
}

function plainLine(): SpaceBannerView {
  return {
    kind: 'read_only',
    text: IDEAS_COPY.extra.readOnly,
    headline: null,
    detail: null,
    icon: 'lock',
    actions: [],
    readOnly: true,
  };
}
