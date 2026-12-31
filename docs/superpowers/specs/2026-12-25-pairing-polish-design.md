# Pairing polish: design addendum

Date: 2026-12-25. Branch `feat/pairing-polish`, stacked on `feat/pairing-screens`. Extends
`2026-12-12-pairing-screens-design.md`. Nothing in this file is built until the owner approves it.
Section A items (pure matches of approved mockups) are already built and are not described here.

All strings below are proposals. They go under `COPY.extra` in `app/src/pairing/copy.ts` when built,
and the owner reads each one before the PR leaves draft. Mockups are `docs/design/src/screens/pp-*.html`,
rendered to `docs/design/png/stackyard/pp-*`. The review page for the owner is
`~/.claude/handoffs/buridan/reports/pairing-polish-review.html` (every image is a data URI).

## B1. Us sheet row "Not this phone? Start over", first 24 hours

Spec 6.4 lists the row. The paired screen already has the link (`useStartOverPaired`,
`AppSession.startOverAfterPairing()`); this adds the same action to the Us sheet while it is still the
likely mistake.

- Layout: a secondary row directly above "Leave this list", label `COPY.us.startOver` ("Not this phone? Start over"),
  icon `refresh-cw`. Mode `paired` only. Same confirm alert as the paired screen (`COPY.extra.startOverPaired`).
- Shown while `0 <= now - pairedAt < 24 h`. A clock earlier than `pairedAt` hides the row (fail closed).
  No stamp (a pairing made before this build) means no row.
- Data: one stamp in `buridan-ui.db`, not synced, keyed by couple id plus device id. Written when the pairing
  finalizes (not when a screen mounts, so a locked phone does not lose it). Overwritten on re-pair. Deleted in
  `wipeAll`, `archiveEndedAndStartSolo`, `startOverAfterPairing` and on any end of the space. Root approved this
  storage shape on 2026-12-25; it touches `app/src/runtime/` only, not `core/` or `relay/`.
- Stress-test finding to settle: the action is destructive for the partner. Within the 24 hours, the other person
  may already have added ideas, and they are removed from this phone and the pairing ends on both phones. Proposal:
  the confirm alert gets the counts, "Sam's 12 ideas leave this phone and the pairing ends on both phones." The
  alternative the challenger raised is a shorter window or "until the partner has written anything". Owner decides
  the window; the default stays 24 hours as already approved.

## B2. Ended copy with 0 ideas

Today the ended banner says "read-only copy of your 0 ideas" and the list below shows the solo empty state ("Nothing on
the list yet", which invites adding, though the copy is read-only).

- Banner: "Sam ended the shared list on Dec 3. There were no ideas on it. You can start a new list or delete this copy."
  Same two buttons. (`COPY.extra.leftBanner` and `COPY.ended.partnerEnded` get a zero branch.)
- Empty state while read-only: Buri `empty` pose, "Nothing was on this list." and "It ended before anyone added an idea."
  No Add idea or Starter ideas buttons.
- Mockup: `pp-readonly-zero`.

## B3. F-013, the joiner's check screen says "Paired with Alex." before Alex confirms

Constraint found while designing: "Paired with Alex." is the phrase the inviter compares (spec 6.2, 6.3) before tapping
Yes. Renaming the headline removes it from the screen unless it is kept somewhere.

- Recommended (option 1): keep the headline, add a pill above it: "Waiting for Alex to confirm". The anti-substitution
  phrase stays the largest thing on the screen and the "done" misreading is cancelled by the pill. Mockup `pp-check`.
- Alternative (option 2): headline "Waiting for Alex.", with the phrase in a bordered panel labelled "Alex will check that
  this phone says:" at heading size, plus "Alex will look at this screen and tap Yes. Keep it open. Nothing is shared
  until Alex taps Yes." Mockup `pp-check-panel`. Stress test: it risks wrong "No" taps (the biggest text no longer
  matches what the inviter is asked), and it needs `COPY.confirm.phrase`, `COPY.check.headline` and the panel to share one
  constant with a test. The inviter's question would also change to "look for the box that says".
- Either way the screen-reader order reads the phrase before the pill or the panel label.

## B4. F-014 and F-015, invite screen

- F-014: under the headline, "Keep this screen open while they scan." (hidden at large text with the headline, spec 10).
- F-015: pairing is a face to face step by design (each person reads the other's screen). Say so, and promise nothing about
  remote pairing: "You need to be together to pair. You will each check the other phone's screen before anything is
  shared." Add the same sentence as a caption under the Us sheet Invite row.
- First-screen wording on the partner's side: "On their phone: open Buridan, choose "My partner already started one", then
  scan. Nothing is shared until you tap Allow here."
- Mockup `pp-invite`. Owner question: is "being together" the intended v0.1 promise? (Recommended: yes, state the fact only.)

## B5. F-017, "read-only copy" explained, and zero ideas on the prescan

- `COPY.prescan.readOnlyCopyDetail` becomes: "You can look at them but not change them. They stay on this phone, and you
  can copy any of them into the shared list later."
- Zero ideas: today the joiner with no ideas skips the prescan and goes straight to the camera. Proposal: show the same screen
  with two rows, lead "You have no ideas on this phone yet. Here is what happens if you join.". Mockups `pp-prescan` and
  `pp-prescan-zero`. Alternative: keep skipping it (less to read, but the "nothing is shared yet" reassurance is lost).

## B6. Joiner waiting screen (no mockup existed)

Chrome title "Join a list", Buri deciding pose, "Waiting for the other phone.", "Keep this screen open. Your partner has to
tap Allow on their phone.", Cancel pinned. Mockup `pp-waiting`.

## Not designed

The leave confirmation reuses `ConfirmDialog` unchanged. The Us sheet mockup `pp-us` is new (it shows the B1 row highlighted).

## Stress test summary

Fresh Sonnet reviewer, failure-mode and assumption lenses. Kept: the chip as the recommended F-013 fix; stamping at finalize
and keying by couple plus device id; counts in the start-over confirm. Left to the owner: the F-013 panel alternative and
the length of the B1 window. Accepted as written: F-014, F-015, F-017, B2, B6.

## Owner questions

1. F-013: chip (recommended) or panel?
2. B1: keep 24 hours, or shorten it? Add idea counts to the alert (recommended)?
3. F-015: state "you need to be together" and nothing more (recommended)?
4. B5: show the prescan for a joiner with zero ideas (recommended) or keep skipping it?
