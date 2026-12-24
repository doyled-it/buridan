// Words for what the pairing and sync layers report: a failed pairing attempt (design 7.3), a
// notice that does not end it (7.1, last paragraph) and the closed sync notice set (7.1). Pure: the
// clock arrives as `ctx.nowMs`, nothing here reads a timer, React or the platform. The other
// person's name always passes through `sanitisePeerText`, and the stand-in for a name that is not
// known is `PEER_FALLBACK` (owned by `peer-text.ts`, re-exported through `copy.ts`). A device id is
// never put in a sentence; it only picks the partner by roster.

import type { SyncUiNotice, SyncUiNoticeCode } from '@buridan/core';
import type { PairingFailure, PairingNotice } from '../runtime/pairing-session';
import { COPY, PEER_FALLBACK_CAPITAL } from './copy';
import type { NoticeArgs } from './copy';
import { PEER_FALLBACK, sanitisePeerText } from './peer-text';

/** Which phone the failed attempt was on: the one that showed the code, or the one that scanned it. */
export type PairingRole = 'inviter' | 'joiner';

/** A `gap` is shown only after it has lasted this long (design 7.1). */
export const GAP_VISIBLE_AFTER_MS = 3_600_000;

function assertNever(x: never): never {
  throw new Error(`unhandled value: ${JSON.stringify(x)}`);
}

/** The other person's name for a sentence: sanitised, or the stand-in when nothing visible is left. */
function nameOf(raw: string | null): string {
  return sanitisePeerText(raw ?? '').text;
}

/** Puts a capital on the stand-in name when it opens a sentence. A real name is left as written. */
function openSentence(text: string, name: string): string {
  return name === PEER_FALLBACK && text.startsWith(PEER_FALLBACK)
    ? PEER_FALLBACK_CAPITAL + text.slice(PEER_FALLBACK.length)
    : text;
}

/**
 * The words for a failed pairing attempt. `inviterName` is the other person's name as the screen
 * knows it (null when unknown); it is sanitised here. `welcomeCode` goes into `details` for
 * `welcome_rejected` on the joiner and nowhere else, so the primary sentence stays generic. The
 * role matters: `aborted` and the joiner-only reasons read differently on the inviter's phone.
 */
export function failureText(
  f: PairingFailure,
  inviterName: string | null,
  welcomeCode: string | undefined,
  role: PairingRole,
  retryAfterMs?: number,
): { primary: string; details?: string } {
  const name = nameOf(inviterName);
  const reasons = COPY.startOver.reasons;
  const byInviter = COPY.startOver.byInviter;
  const joiner = role === 'joiner';
  switch (f) {
    case 'not_available':
      return { primary: byInviter.not_available };
    case 'internal_error':
      return { primary: byInviter.internal_error };
    case 'cannot_reach':
      return { primary: COPY.extra.cannotReachServer };
    case 'rate_limited':
      return { primary: COPY.extra.createRateLimited(retryAfterMs ?? null) };
    case 'relay_refused':
      return { primary: joiner ? reasons.relay_refused(name) : byInviter.relay_refused };
    case 'gave_up':
      return { primary: reasons.gave_up(name) };
    case 'restart':
      return { primary: reasons.restart(name) };
    case 'aborted':
      return {
        primary: joiner ? openSentence(reasons.aborted(name), name) : COPY.extra.inviterAborted,
      };
    case 'bad_qr':
      return { primary: joiner ? reasons.bad_qr(name) : byInviter.pairing_did_not_finish };
    case 'expired':
      return { primary: joiner ? reasons.expired(name) : byInviter.pairing_did_not_finish };
    case 'welcome_timeout':
      return {
        primary: joiner
          ? openSentence(reasons.welcome_timeout(name), name)
          : byInviter.pairing_did_not_finish,
      };
    case 'welcome_rejected': {
      if (!joiner) return { primary: byInviter.pairing_did_not_finish };
      const primary = reasons.welcome_rejected(name);
      return welcomeCode === undefined || welcomeCode === ''
        ? { primary }
        : { primary, details: welcomeCode };
    }
    case 'second_party_alarm':
      // Only an inviter can see a second phone; the joiner gets the generic sentence.
      return {
        primary: joiner ? byInviter.pairing_did_not_finish : byInviter.second_party_alarm,
      };
    case 'pairing_did_not_finish':
      return { primary: byInviter.pairing_did_not_finish };
    default:
      return assertNever(f);
  }
}

/** The words for a notice that leaves the attempt running, and whether a retry button goes with it. */
export function pairingNoticeText(n: PairingNotice): { text: string; action: 'retry' | 'none' } {
  switch (n) {
    case 'join_attempt_failed':
      return { text: COPY.pairingNotices.join_attempt_failed, action: 'none' };
    case 'connection_problem':
      return { text: COPY.pairingNotices.connection_problem, action: 'retry' };
    case 'relay_refused':
      return { text: COPY.pairingNotices.relay_refused, action: 'retry' };
    case 'internal_error':
      return { text: COPY.pairingNotices.internal_error, action: 'none' };
    case 'still_trying':
      return { text: COPY.extra.stillTrying, action: 'none' };
    default:
      return assertNever(n);
  }
}

// ---- the closed sync notice set ----

export type NoticeSeverity = 'info' | 'warn' | 'alarm';

export type NoticeAction =
  | 'open_date_settings'
  | 'open_store'
  | 'retry'
  | 'open_idea'
  | 'dismiss'
  | 'ask_first'
  | 'copy_details'
  | 'none';

export type SyncNoticeView = {
  readonly code: SyncUiNoticeCode;
  /** Stable per code and device: a dismissal or a first-seen time is stored under it. Never shown. */
  readonly key: string;
  /** The public device id the notice names, or null. The alarm memory is keyed by it. Never shown. */
  readonly device: string | null;
  readonly severity: NoticeSeverity;
  readonly text: string;
  /** The primary action the screen wires up. */
  readonly action: NoticeAction;
  /** Every button label in display order (the alarm sheet shows more than one). */
  readonly actionLabels: readonly string[];
  /** For `clock_skew` when the relay's time is known. */
  readonly minutesOff?: number;
};

export type NoticeCtx = {
  /** The partner's name as the roster holds it, or null when it is not known. */
  readonly partnerName: string | null;
  /** The partner's public device id, or null while unpaired. */
  readonly partnerDeviceId: string | null;
  readonly nowMs: number;
  /**
   * When each notice first appeared, by `noticeKey`. A notice carries no age of its own, so the
   * session that holds them keeps this. Needed only to age a `gap`.
   */
  readonly firstSeenMs?: ReadonlyMap<string, number>;
};

const SEVERITY: Record<SyncUiNoticeCode, NoticeSeverity> = {
  clock_skew: 'warn',
  update_required: 'warn',
  cannot_reach: 'warn',
  space_deleted: 'info',
  // `COPY.notices[code].alarm` wins in `syncNoticeView`; this row is the fallback the Record needs.
  equivocation: 'alarm',
  bad_item: 'warn',
  gap: 'info',
  storage_failed: 'warn',
  quota_full: 'info',
  write_too_large: 'warn',
  write_conflict: 'warn',
  delivery_stalled: 'warn',
  internal_error: 'warn',
};

const ACTION: Record<SyncUiNoticeCode, NoticeAction> = {
  clock_skew: 'open_date_settings',
  update_required: 'open_store',
  cannot_reach: 'retry',
  space_deleted: 'none',
  equivocation: 'ask_first',
  bad_item: 'dismiss',
  gap: 'none',
  storage_failed: 'retry',
  quota_full: 'none',
  write_too_large: 'open_idea',
  write_conflict: 'open_idea',
  delivery_stalled: 'none',
  internal_error: 'copy_details',
};

/** The key a notice is stored under: its code and, for the codes that name one, its device. */
export function noticeKey(n: {
  readonly code: SyncUiNoticeCode;
  readonly device?: string;
}): string {
  return `${n.code}:${n.device ?? ''}`;
}

function sameDevice(a: string | undefined, b: string | null): boolean {
  return a !== undefined && b !== null && a.toLowerCase() === b.toLowerCase();
}

/** The partner's sanitised name when the notice names the partner's device and a name is known. */
function partnerFor(n: SyncUiNotice, ctx: NoticeCtx): string | null {
  if (!sameDevice(n.device, ctx.partnerDeviceId) || ctx.partnerName === null) return null;
  const name = nameOf(ctx.partnerName);
  return name === PEER_FALLBACK ? null : name;
}

/** Whole minutes between the relay's clock and ours, rounded, at least 1, never negative. */
function minutesApart(serverTimeMs: bigint, nowMs: number): number {
  const apartMs = Math.abs(Number(serverTimeMs) - nowMs);
  return Math.max(1, Math.round(apartMs / 60000));
}

/**
 * The view of one notice, or null for a code that has no words of its own here: `space_deleted`
 * (handled by the tombstone check, design 7.2) and `cannot_reach` (the banner from
 * `AppSession.banner()` words it with the real date, which a notice does not carry).
 */
export function syncNoticeView(n: SyncUiNotice, ctx: NoticeCtx): SyncNoticeView | null {
  if (n.code === 'cannot_reach') return null;
  const entry = COPY.notices[n.code];
  const minutes =
    n.code === 'clock_skew' && n.serverTimeMs !== undefined
      ? minutesApart(n.serverTimeMs, ctx.nowMs)
      : undefined;
  const args: NoticeArgs = { partner: partnerFor(n, ctx), minutes: minutes ?? 0, date: '' };
  const body =
    n.code === 'clock_skew' && minutes === undefined
      ? COPY.extra.clockWrongNoMinutes
      : entry.body(args);
  if (body === null) return null;
  const view = {
    code: n.code,
    key: noticeKey(n),
    device: n.device ?? null,
    severity: entry.alarm ? 'alarm' : SEVERITY[n.code],
    text: body,
    action: ACTION[n.code],
    actionLabels: entry.actions(args),
  } satisfies SyncNoticeView;
  return minutes === undefined ? view : { ...view, minutesOff: minutes };
}

function isVisible(n: SyncUiNotice, ctx: NoticeCtx): boolean {
  switch (n.code) {
    case 'space_deleted':
    case 'cannot_reach':
      return false;
    case 'gap': {
      const since = ctx.firstSeenMs?.get(noticeKey(n));
      return since !== undefined && ctx.nowMs - since >= GAP_VISIBLE_AFTER_MS;
    }
    case 'delivery_stalled':
      return sameDevice(n.device, ctx.partnerDeviceId);
    default:
      return true;
  }
}

/** The notices a screen shows now, alarms first and the rest in the order given. */
export function visibleNotices(
  ns: readonly SyncUiNotice[],
  ctx: NoticeCtx,
): readonly SyncNoticeView[] {
  const views: SyncNoticeView[] = [];
  for (const n of ns) {
    if (!isVisible(n, ctx)) continue;
    const v = syncNoticeView(n, ctx);
    if (v !== null) views.push(v);
  }
  return [
    ...views.filter((v) => v.severity === 'alarm'),
    ...views.filter((v) => v.severity !== 'alarm'),
  ];
}
