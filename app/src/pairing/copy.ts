// Every string the pairing screens show, in one place. Source: design sections 6 to 8 of
// docs/superpowers/specs/2026-12-12-pairing-screens-design.md, plus the mockups in
// docs/design/src/screens/p-*.html. Strings the design does not specify live under `extra`
// until the owner approves them.
//
// Functions take names that are already sanitised (`sanitisePeerText`), dates and times that are
// already formatted, and return text. Nothing here reads a clock or touches a secret.

import type { StartOverReason, SyncNoticeCode } from '@buridan/core';
import { COPY as IDEAS_COPY } from '../ideas/copy';
import { PEER_FALLBACK } from './peer-text';

/** What the notice copy needs. `partner` is null when the named device is not on the roster. */
export type NoticeArgs = {
  readonly partner: string | null;
  /** For `clock_skew`: how far off the phone's clock looks, in whole minutes. */
  readonly minutes: number;
  /** For `cannot_reach`: the date the streak began, already formatted. */
  readonly date: string;
};

export type NoticeCopy = {
  /** The banner text, or null for a code that is never shown on its own (`space_deleted`). */
  body(a: NoticeArgs): string | null;
  /** Action labels in display order, empty when the notice has none. */
  actions(a: NoticeArgs): string[];
  /** The loud ones also show a blocking sheet once (design 7.1). */
  readonly alarm: boolean;
};

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The stand-in name with a capital, for the start of a sentence ("Your partner ..."). */
export const PEER_FALLBACK_CAPITAL = PEER_FALLBACK.charAt(0).toUpperCase() + PEER_FALLBACK.slice(1);

/** "your partner's phone": the phone of a partner whose name is not known here. */
const partnerPhone = (partner: string | null, capital: boolean): string => {
  if (partner !== null) return `${partner}'s phone`;
  return `${capital ? PEER_FALLBACK_CAPITAL : PEER_FALLBACK}'s phone`;
};

/** "Sam's phone", or "an unknown phone" for a device that is not on the roster. */
const phoneOf = (partner: string | null, capital = false): string => {
  if (partner !== null) return `${partner}'s phone`;
  return capital ? 'An unknown phone' : 'an unknown phone';
};

const PAIRING_DID_NOT_FINISH = 'Pairing did not finish. Nothing was shared.';
const RELAY_REFUSED = 'The relay turned this down. Try again in a minute.';
const SECOND_PARTY_ALARM =
  'A second phone tried to join while you were pairing. If you did not plan this, stop and start over. Nothing was shared yet.';
const INTERNAL_ERROR = 'Something went wrong inside Buridan. Your list is safe.';
const UNPROVEN_END = 'The relay says the space was ended but could not prove it.';
const CLOCK_MAY_BE_WRONG = "your phone's clock may be wrong";
// Labels used in more than one place: one definition each.
const START_NEW_LIST = 'Start a new list';
const DELETE_THIS_COPY = 'Delete this copy';
const NOT_THIS_PHONE = 'Not this phone? Start over';
const LEAVE_THIS_LIST = 'Leave this list';

// One entry per code of the closed set (design 7.1), plus the driver's `internal_error`. Typed as
// a Record so a code added to core fails the typecheck until it has words.
const NOTICES: Record<SyncNoticeCode | 'internal_error', NoticeCopy> = {
  clock_skew: {
    body: (a) =>
      `Your phone's clock looks wrong (off by about ${a.minutes} ${plural(a.minutes, 'minute', 'minutes')}). Sync is paused until it is fixed.`,
    actions: () => ['Open date settings'],
    alarm: false,
  },
  update_required: {
    body: (a) =>
      `${phoneOf(a.partner, true)} or the relay needs a newer Buridan. Update to keep syncing.`,
    actions: () => ['Open the store'],
    alarm: false,
  },
  cannot_reach: {
    body: (a) =>
      `Cannot reach your space since ${a.date}. Your changes are saved here and will send when it is back.`,
    actions: () => ['Try again'],
    alarm: false,
  },
  // A hint only, unverified: handled by the tombstone check, never shown on its own (7.2).
  space_deleted: { body: () => null, actions: () => [], alarm: false },
  equivocation: {
    body: (a) => {
      const who = a.partner ?? PEER_FALLBACK;
      return `${partnerPhone(a.partner, true)} sent two different changes with the same number. This usually happens after ${who} restored a backup or moved to a new phone. Ask ${who}. If ${who} did not, leave this list and start a new one.`;
    },
    actions: (a) => [`Ask ${a.partner ?? PEER_FALLBACK} first`, LEAVE_THIS_LIST],
    alarm: true,
  },
  bad_item: {
    body: (a) => `One change from ${phoneOf(a.partner)} was ignored because it did not check out.`,
    actions: () => ['OK'],
    alarm: false,
  },
  // Not shown unless it lasts over an hour (7.1).
  gap: {
    body: (a) => `Some of ${a.partner ?? PEER_FALLBACK}'s changes have not arrived yet.`,
    actions: () => [],
    alarm: false,
  },
  storage_failed: {
    body: () => 'This phone could not save. Free some space, then try again.',
    actions: () => ['Try again'],
    alarm: false,
  },
  quota_full: {
    body: () => 'You have sent a lot today. The rest will send tomorrow.',
    actions: () => [],
    alarm: false,
  },
  write_too_large: {
    body: () => 'One idea is too large to send. Shorten its notes.',
    actions: () => ['Open it'],
    alarm: false,
  },
  write_conflict: {
    body: () => 'One recent change was lost. Check your latest edit.',
    actions: () => ['Open it'],
    alarm: false,
  },
  delivery_stalled: {
    body: (a) => {
      const who = a.partner ?? PEER_FALLBACK_CAPITAL;
      return `${who} is not receiving your latest changes. Check that ${partnerPhone(a.partner, false)} is online.`;
    },
    actions: () => [],
    alarm: false,
  },
  internal_error: {
    body: () => INTERNAL_ERROR,
    actions: () => ['Copy details'],
    alarm: false,
  },
};

// The joiner's eight reasons (design 7.3). The argument is the inviter's name.
const REASONS: Record<StartOverReason, (inviter: string) => string> = {
  bad_qr: (inviter: string) => `That code could not be read. Ask ${inviter} for a new one.`,
  relay_refused: () => RELAY_REFUSED,
  aborted: (inviter: string) => `${inviter} stopped the pairing. Nothing was shared.`,
  expired: (inviter: string) => `That code ran out. Ask ${inviter} to show a new one.`,
  // The generic sentence on purpose: `inviter_fp` is the sign of a substituted code (7.3).
  welcome_rejected: (inviter: string) =>
    `Something did not check out, so nothing was shared. Start over, and make sure you scan the code on ${inviter}'s phone.`,
  welcome_timeout: (inviter: string) =>
    `${inviter}'s phone did not answer. Check that both phones are online.`,
  gave_up: () => 'You stopped the pairing.',
  restart: () => 'Pairing was interrupted. Start over.',
};

export const COPY = {
  invite: {
    title: 'Invite your partner',
    qrLabel: 'Pairing code, expires in 2 minutes',
    expiresIn: (mmss: string) => `Expires in ${mmss}`,
    expiresAnnounceStart: 'Expires in 2 minutes',
    codeExpired: 'Code expired',
    showNewCode: 'Show a new code',
    cancel: 'Cancel',
    // The screen-local notice above a fresh code after Don't allow, No or a timeout (plan 4).
    didNotFinish: PAIRING_DID_NOT_FINISH,
  },
  prescan: {
    title: 'Join a list',
    heading: "Join your partner's list.",
    lead: (n: number) =>
      `You have ${n} ${plural(n, 'idea', 'ideas')} on this phone. Here is what happens to them if you join.`,
    startFromPartner: "You start from your partner's list.",
    startFromPartnerDetail: 'Their ideas appear on your phone.',
    readOnlyCopy: (n: number) =>
      `Your ${n} ${plural(n, 'idea becomes', 'ideas become')} a read-only copy.`,
    readOnlyCopyDetail:
      'They stay on this phone. You can copy any of them into the shared list later.',
    nothingShared: 'Nothing is shared yet.',
    nothingSharedDetail: 'Your partner has to tap Allow on their phone first.',
    scan: 'Scan the code',
    notNow: 'Not now',
  },
  scan: {
    title: 'Scan the code',
    instruction: "Point the camera at the code on your partner's phone.",
    notBuridan: 'That is not a Buridan code.',
    joining: 'Joining...',
    codeFound: 'Code found',
  },
  permission: {
    priming:
      "Buridan uses the camera only to read the code on your partner's phone. It does not take or keep photos.",
    continue: 'Continue',
    openSettings: 'Open Settings',
    notNow: 'Not now',
  },
  allow: {
    title: 'Invite your partner',
    heading: (name: string) => `${name} wants to join.`,
    theirPhone: 'Their phone',
    phoneLine: (name: string, model: string) => `${name}, ${model}`,
    safety: (name: string) => `Only allow this if ${name} is sitting next to you.`,
    sharing: 'Allowing starts a shared list that you both edit.',
    expires: (mmss: string) => `This request expires in ${mmss}`,
    allow: (name: string) => `Allow ${name}`,
    deny: "Don't allow",
  },
  confirm: {
    title: 'Check the other phone',
    heading: (name: string) => `Look at ${name}'s phone.`,
    question: (name: string, model: string) => `Does ${name}'s ${model} say this?`,
    phrase: (inviterName: string) => `Paired with ${inviterName}`,
    hint: 'If it says anything else, or nothing, tap No. Nothing is shared until you tap Yes.',
    answerWithin: (mmss: string) => `Answer within ${mmss}`,
    yes: 'Yes, it says that',
    no: 'No',
  },
  check: {
    waiting: 'Waiting for the other phone',
    headline: (inviterName: string) => `Paired with ${inviterName}.`,
    stillToConfirm: (inviterName: string) => `${inviterName} still has to confirm.`,
    cancel: 'Cancel',
  },
  paired: {
    heading: (name: string) => `Paired with ${name}.`,
    theirPhone: 'Their phone',
    /** Between the name and the model on the one-line card ("Sam, Pixel 9"). */
    phoneJoin: ', ',
    phoneLine: (name: string, model: string) => `${name}, ${model}`,
    onItsWay: (name: string) =>
      `Your list is on its way to ${name}. You can keep using Buridan while it sends.`,
    seeList: 'See our list',
  },
  startOver: {
    title: 'Pairing',
    heading: 'Pairing did not finish.',
    body: 'Nothing was shared. Start over to try again, and keep both phones next to each other.',
    startOver: 'Start over',
    cancel: 'Cancel',
    // The small line that hides the welcome check behind it, for a support conversation (7.3).
    details: 'Details',
    reasons: REASONS,
    // The inviter's failures the session ends as `failed` (plan 4). `aborted` is in `extra`.
    byInviter: {
      second_party_alarm: SECOND_PARTY_ALARM,
      pairing_did_not_finish: PAIRING_DID_NOT_FINISH,
      relay_refused: RELAY_REFUSED,
      internal_error: INTERNAL_ERROR,
      not_available: 'Pairing is not available in this build',
    },
  },
  // Pairing-time notices (design 7.1, last paragraph, and 6.2 and 6.6).
  pairingNotices: {
    join_attempt_failed:
      'Someone tried to join and it did not work. Nothing was shared. Your code still works.',
    second_party_alarm: SECOND_PARTY_ALARM,
    pairing_did_not_finish: PAIRING_DID_NOT_FINISH,
    connection_problem: 'No connection. Both phones need to be online.',
    relay_refused: RELAY_REFUSED,
    internal_error: INTERNAL_ERROR,
    tryAgain: 'Try again',
  },
  us: {
    invite: 'Invite your partner',
    join: 'Join a list',
    startOver: NOT_THIS_PHONE,
    leave: LEAVE_THIS_LIST,
    earlier: 'Your ideas from before',
    deleteCopy: DELETE_THIS_COPY,
    status: { live: 'Live', catching_up: 'Catching up', offline: 'Offline' },
    partnerLastSent: (name: string, ago: string) => `${name}'s phone last sent a change ${ago}`,
  },
  leave: {
    keepCopy: 'Leave and keep a read-only copy',
    cancel: 'Cancel',
    // The second, separate confirmation (design 8), never offered next to the first.
    deleteEverything: 'Leave and delete everything',
  },
  // One entry per code of the closed set (design 7.1), plus the driver's `internal_error`.
  notices: NOTICES,
  // The unverifiable tombstone (design 7.2): the copy stays editable, the words say why.
  tombstone: {
    unprovenEnd: UNPROVEN_END,
    // The design's fragment for a tombstone dated in the future (7.2). The full sentence is
    // composed, not specified, so it sits in `extra.unprovenEndClock`.
    clockMayBeWrong: CLOCK_MAY_BE_WRONG,
  },
  unreachable: {
    since: (date: string) => `Cannot reach your space since ${date}.`,
    saved: 'Your changes are saved here and will send when it is back.',
    tryAgain: 'Try again',
    notReaching: (name: string) =>
      `Your changes are not reaching ${name}. Leave this list, or keep waiting.`,
    partnerSilent: (name: string, days: number) =>
      `${name}'s phone has not sent anything for ${days} ${plural(days, 'day', 'days')}`,
  },
  ended: {
    // The read-only copy after a verified tombstone (design 6.5, p-readonly).
    // The banner draws the first sentence as its headline and the rest as its detail.
    partnerEndedHeadline: (name: string, date: string) =>
      `${name} ended the shared list on ${date}.`,
    partnerEndedDetail: (count: number) =>
      `This is a read-only copy of your ${count} ${plural(count, 'idea', 'ideas')}. You can still look through it.`,
    partnerEnded: (name: string, date: string, count: number) =>
      `${name} ended the shared list on ${date}. This is a read-only copy of your ${count} ${plural(count, 'idea', 'ideas')}. You can still look through it.`,
    // The copy the person left (design 6.5): their own words, so no "You can still look through it".
    leftSelf: (date: string, count: number) =>
      `You left this list on ${date}. This is a read-only copy of your ${count} ${plural(count, 'idea', 'ideas')}.`,
    startNewList: START_NEW_LIST,
    deleteCopy: DELETE_THIS_COPY,
    addAllToNew: 'Add all to the new list',
  },
  earlier: {
    title: 'Your ideas from before',
    addToOurList: 'Add to our list',
    // The button names its outcome (Task 30): where the ideas go, and how many.
    addAll: (n: number) => (n === 1 ? 'Add 1 to our list' : `Add all ${n} to our list`),
    alreadyOnList: (n: number) =>
      n === 1 ? '1 is already on our list. Skip it?' : `${n} are already on our list. Skip them?`,
    paused: 'Paused until tomorrow',
  },
  recovery: {
    body: (partnerName: string) =>
      `Something is missing on this phone. Your partner's list is safe. Start a new list, or ask ${partnerName} to leave and pair again.`,
    leaveOldThenNew: 'Leave the old list, then start a new one',
    startNewList: START_NEW_LIST,
  },
  extra: {
    // ---- invite (p-invite mockup) ----
    askToScan: 'Ask your partner to scan this code.',
    onlyTwoMinutes: 'It only works for 2 minutes.',
    newCodeAppears: 'A new code appears if you wait.',
    onTheirPhone: `On their phone: open Buridan, choose "${IDEAS_COPY.firstLaunch.alreadyStarted}", then scan. Your ideas are not shared until you tap Allow.`,
    expiresAnnounce30: 'Expires in 30 seconds',
    starting: 'Getting your code ready',
    close: 'Close',
    // ---- the other phone's name and model (PeerCard) ----
    peerLongPressHint: 'Press and hold to read the full text',
    peerFullTitle: 'Full text from the other phone',
    // Ends a name or model that was cut short.
    ellipsis: '\u2026',
    // ---- the Allow and Yes/No prompts (Task 19, no mockup text for these) ----
    // Spoken at the start and at 30 seconds, in place of the invite code's own announcements.
    requestExpiresAnnounceStart: 'This request expires in 2 minutes',
    requestExpiresAnnounce30: 'This request expires in 30 seconds',
    answerAnnounceStart: 'Answer within 2 minutes',
    answerAnnounce30: 'Answer within 30 seconds',
    // The question when the other phone's model is unreadable (the design's line names the model).
    confirmQuestionNoModel: (name: string) => `Does ${name}'s phone say this?`,
    // ---- scan and camera permission ----
    cameraPill: 'Camera on. No photos are taken.',
    permissionTitle: 'Camera',
    // The OS permission prompt text. `app/app.json` carries the same literal (it cannot import
    // this file); `app/test/pairing/camera-config.test.ts` asserts the two match.
    cameraUsage:
      "Buridan uses the camera only to read the code on your partner's phone. It does not take or keep photos.",
    permissionDenied:
      'The camera is off for Buridan, so it cannot read the code. Nothing is lost. You can turn it on in Settings.',
    permissionSettings:
      'After one refusal, your phone only lets you change this in Settings. Open Settings, allow the camera, then come back.',
    // ---- check and paired ----
    checkWillLook: (inviterName: string) =>
      `${inviterName} will look at this screen and tap Yes. Keep it open.`,
    checkNothingShared: (inviterName: string) => `Nothing is shared until ${inviterName} taps Yes.`,
    notThisPhone: NOT_THIS_PHONE,
    // The joiner's side of the same screen: the partner's list arrives, nothing is sent.
    onItsWayJoiner: (name: string) =>
      `${name}'s list is on its way to your phone. You can keep using Buridan while it arrives.`,
    // ---- start over ----
    // The inviter's own `aborted` (the joiner's is `startOver.reasons.aborted`).
    inviterAborted: 'The pairing was stopped. Nothing was shared.',
    // Stands in for a name when the screen does not know the other person's yet.
    yourPartner: PEER_FALLBACK,
    // `clock_skew` when the relay did not say what time it is, so no number can be given.
    clockWrongNoMinutes: "Your phone's clock looks wrong. Sync is paused until it is fixed.",
    // ---- the Us sheet (no mockup) ----
    usTitle: 'Us',
    // The avatars button's name while a notice or banner is active. The badge dot is never the only
    // signal, so the words are in the name.
    usNeedsAttention: 'Us, needs attention',
    // The join row on the Us sheet: the same words as the first-launch button.
    usJoin: IDEAS_COPY.firstLaunch.alreadyStarted,
    usPartnerLabel: 'Partner',
    // The row that opens the read-only copy of an ended list.
    usEndedEntry: 'See the ended list',
    you: 'You',
    partner: PEER_FALLBACK_CAPITAL,
    thisPhone: 'This phone',
    statusConnecting: 'Connecting',
    noNotices: 'Everything is working.',
    // The text "Copy details" shows for `internal_error`: the code and the app version, nothing else
    // (no key, name, id or text from the other phone). No clipboard package is installed, so it is
    // shown for the person to select and copy.
    noticeDetails: (code: string, version: string) => `Buridan ${version}: ${code}`,
    // Shown next to a notice whose button could not open the settings or the store.
    noticeActionFailed: 'Could not open that. Try again.',
    alarmTitle: 'Please check this',
    keepWaiting: 'Keep waiting',
    dismiss: 'OK',
    // ---- unreachable ----
    startNewSpace: START_NEW_LIST,
    // The banner's first sentence when the session has no record of when the streak began, so no date
    // is invented. `COPY.unreachable.saved` follows it.
    cannotReachNoDate: 'Cannot reach your space.',
    // The confirmation before "Start a new list" on the unreachable banner (composed, owner to approve).
    // It names the outcome: the shared list ends and a read-only copy stays here.
    startNewSpaceTitle: 'Start a new list?',
    startNewSpaceBody:
      'This ends the shared list for both of you. You keep a read-only copy on this phone, and you can start a new list from it. It cannot be undone.',
    startNewSpaceConfirm: 'End it and keep a read-only copy',
    startNewSpaceRefused:
      'The relay turned this down. Your list is unchanged. Try again in a minute.',
    // The 7.2 sentence for a tombstone that is dated in the future (composed, owner to approve).
    unprovenEndClock: `${UNPROVEN_END} The end date is in the future, so ${CLOCK_MAY_BE_WRONG}.`,
    // ---- leave and delete ----
    leaveTitle: 'Leave this list?',
    leaveBody: (name: string) =>
      `${name}'s phone will show the list as ended. You keep a read-only copy on this phone.`,
    leaveDeleteBody:
      'This removes the list from this phone and sends the end to your partner. It cannot be undone.',
    leaveFailed: 'Could not leave. Check your connection and try again.',
    // "Not this phone? Start over" on the paired screen: the question, then what a failure says.
    startOverPaired: {
      title: 'Start over?',
      body: 'This ends the pairing on both phones. Anything from the other phone is removed from this one.',
      confirm: 'Start over',
      cancel: 'Cancel',
    },
    startOverDone: 'You started over. Your list is on this phone.',
    startOverFailed: {
      network: 'Could not start over. Check your connection and try again.',
      refused: 'The relay turned this down, so nothing changed. Try again in a minute.',
      failed:
        'The pairing ended, but this phone could not set up a new list. Open the ended list and choose Start a new list.',
      not_available: 'Could not start over. Try again.',
    },
    // The relay answered and said no, so a retry needs a minute, not a better connection (composed).
    leaveRefused:
      'The relay turned this down, so you have not left. Your list is unchanged. Try again in a minute.',
    // The progress line while the signed leave is out, and what is announced once it is done (composed).
    leaving: 'Leaving the list',
    leftDone: 'You left the shared list. You now have a read-only copy.',
    deleteCopyTitle: 'Delete this copy?',
    deleteCopyBody:
      'This wipes the list from this phone and returns it to the start. It cannot be undone.',
    // The confirm button names the outcome and the count (composed, owner to approve).
    deleteCopyConfirm: (count: number) =>
      `Delete this copy and its ${count} ${plural(count, 'idea', 'ideas')}`,
    // For a read-only copy with no ended record, so no count to name.
    deleteCopyConfirmNoCount: 'Delete this copy and all its ideas',
    deleteCopyFailed: 'Could not delete this copy. Try again.',
    // The inviter's invite could not be made: the relay did not answer, or it limits how many codes
    // one address makes an hour (it may say how long to wait).
    cannotReachServer: 'Cannot reach the server. Check your connection and try again.',
    createRateLimited: (waitMs: number | null): string => {
      const minutes = waitMs === null || waitMs <= 0 ? null : Math.ceil(waitMs / 60_000);
      return minutes === null
        ? 'Too many codes were made in a short time. Try again later.'
        : `Too many codes were made in a short time. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
    },
    // Shown on the invite after Yes when the relay has not answered for about 30 seconds.
    stillTrying: "Still trying to reach your partner's phone. You can wait or cancel.",
    deleting: 'Deleting this copy',
    // ---- the ended screen ----
    endedTitle: 'Read-only copy',
    startingNewList: 'Starting a new list',
    startNewListFailed: 'Could not start a new list. Your copy is unchanged. Try again.',
    // The question before "Start a new list" on an ended copy (owner to approve). It names the outcome.
    startNewListTitle: 'Start a new list?',
    startNewListBody:
      'The ideas in this copy become a list only you can change. This read-only copy is then removed from this phone, and its labels and reactions are not kept. After you pair again you can add these ideas to the new shared list.',
    startNewListConfirm: (count: number) =>
      count === 0
        ? 'Start a new, empty list'
        : `Start a new list with ${count} ${plural(count, 'idea', 'ideas')}`,
    // ---- the ended copies ----
    leftBannerHeadline: (date: string) => `You left the shared list on ${date}.`,
    leftBannerDetail: (count: number) =>
      `This is a read-only copy of your ${count} ${plural(count, 'idea', 'ideas')}. You can still look through it.`,
    leftBanner: (date: string, count: number) =>
      `You left the shared list on ${date}. This is a read-only copy of your ${count} ${plural(count, 'idea', 'ideas')}. You can still look through it.`,
    // ---- Add all and the earlier ideas screen (Task 30; owner to approve) ----
    earlierCount: (n: number) => `${n} ${plural(n, 'idea', 'ideas')} from before you paired`,
    earlierEmpty: 'There are no ideas from before on this phone.',
    // The button after a stop or a pause: the saved plan has this many left.
    addRest: (n: number) => `Add the remaining ${n} to our list`,
    // The confirm button of the duplicates question: it names how many it will add.
    addNToList: (n: number) => `Add ${n} to our list`,
    // The duplicates question when every idea is already on the list and Skip is chosen.
    nothingToAdd: (n: number) =>
      n === 1
        ? 'That idea is already on our list, so there is nothing to add.'
        : `All ${n} are already on our list, so there is nothing to add.`,
    skipThem: 'Skip them',
    addThemAnyway: 'Add them anyway',
    addProgress: (done: number, total: number) => `Adding ${done} of ${total}`,
    // Spoken when a run starts (the progress line itself is not announced on every step).
    addStarting: (n: number) => `Adding ${n} ${plural(n, 'idea', 'ideas')} to our list`,
    pausedDetail: (done: number, total: number) =>
      `${done} of ${total} added so far. The rest is waiting.`,
    stoppedAdded: (n: number) => `Stopped. ${n} added so far.`,
    readOnlyStopped: (n: number) => `This list is read-only now, so adding stopped. ${n} added.`,
    addFailed: (n: number) => `Could not finish adding. ${n} added so far. Try again.`,
    addUnsure: (added: number, unsure: number) =>
      `Added ${added}. ${unsure} ${plural(unsure, 'is', 'are')} not confirmed yet. Try again to check.`,
    finished: (added: number, skipped: number) => `Done. ${added} added, ${skipped} skipped.`,
    // ---- recovery ----
    recoveryTitle: 'Something is missing',
    recoveryKeysGone: 'The keys for the old list are gone, so only your partner can end it.',
    // Task 31 (no mockup; owner to approve). The keys do not match the database that is stored here.
    recoveryMismatch:
      'The keys on this phone do not match the list stored on it. This can happen after a phone is restored from a backup.',
    // The reinstall boot: the keys are still here, so the old list can be left properly first.
    recoveryKeysHere:
      'The keys for the old list are still on this phone, so you can leave it before you start a new one.',
    recoveryCanLook:
      'You can still look through the ideas saved on this phone. They are read-only.',
    // Unreadable keys: often temporary (a locked phone, a busy keychain), so Try again comes first.
    recoveryUnreadableTitle: "Cannot read this phone's keys",
    recoveryUnreadableBody:
      'Buridan could not read the keys it keeps on this phone. This is often temporary. Unlock your phone and try again. Your ideas are still here.',
    recoveryUnreadableStuck:
      'It still did not work. You can keep trying, or start a new list. A new list deletes the old copy on this phone, and it cannot be recovered.',
    recoveryChecking: 'Checking the keys again',
    recoveryStillUnreadable: 'Still cannot read the keys. Try again.',
    recoveryReadable: 'The keys are readable again',
    // "Start a new list" (the wipe): the question names the outcome.
    recoveryStartTitle: 'Start a new list?',
    recoveryStartBody:
      "The old copy on this phone is deleted and cannot be recovered. Your partner's phone is not changed. You start again with an empty list on this phone.",
    recoveryStartConfirm: 'Delete the old copy and start a new list',
    recoveryStartFailed: 'Could not finish starting a new list. Try again.',
    recoveryStartDone: 'The old copy is deleted. You can start your new list.',
    // "Leave the old list, then start a new one": the question names both outcomes.
    recoveryLeaveTitle: 'Leave the old list?',
    recoveryLeaveBody:
      'This ends the old shared list for both of you. Your partner keeps a read-only copy on their phone. The keys for the old list on this phone are deleted and cannot be recovered. Then you start a new list.',
    recoveryLeaveConfirm: 'Leave the old list and delete its keys',
    recoveryLeaving: 'Leaving the old list',
    recoveryLeaveDone: 'You left the old list. You can start your new list.',
    recoveryLeaveFailed:
      'Could not leave the old list, and nothing was changed on this phone. Check your connection and try again, or start a new list without leaving.',
  },
};
