# Decide screens design

Date: 2026-12-25. Status: draft for owner approval (gate D). Roadmap issue
`decide-screens` (v0.1). Nothing here is built. Building waits for this design
to be approved, and for `pairing-screens` (#37) and `smoke-build` to be done.

Mockups: `docs/design/src/screens/t-*.html` (manifest `decide-screens.manifest.json`),
renders in `docs/design/png/stackyard/t-*`, and one self-contained review page
(every image embedded as a data URI, about 8 MB, built for Orca mobile where
relative paths fail). The page is generated, so it is not committed; it sits at
`~/.claude/handoffs/buridan/reports/decide-screens-review.html`. Section 14
indexes the mockups.

Root stood in for the owner during brainstorming. Three calls were taken to root
and are written below as proposals for the owner, not as settled: two paired
phones only (section 2), a new core op `uncut` (section 6), and a separate
`push-your-move` issue (section 9). Section 15 lists every decision left for
the owner.

## 1. Intent

Buridan exists so two people who both say "I don't know, what do you want?"
can get to an answer fast and fairly. Everything so far builds the list. This
issue makes the app decide: start a decision, make the moves, see the result,
record that you did it, and look back.

Done means: a couple with two paired phones can start any of the four runnable
methods from Tonight, play it to a result with the other person (each on their
own phone), log "We did it", and see it in History. A person who has not paired
yet can still try Surprise me. The Stackyard look, the pointer for fairness and
the privacy rule (you never see a partner's open cut) all hold.

## 2. Goals, non-goals, anti-goals

Goals

- Tonight: start flow, resume of open decisions, the next-pick pointer, the
  unpaired state.
- The four runnable methods end to end: blind cut, cut and pick, surprise me,
  you choose for us.
- Pass, swap, "Later" (leave it open) and "Not tonight" (close it).
- The result, the link, "We did it", and its undo.
- History: a plain timeline with a kind filter and undo.
- Honest copy for every end state: partner closed it, it timed out, it was
  superseded, every option turned down, an unsupported method, clocks that
  disagree, offline, read-only and ended copies.
- The Android font size carry-in (section 11).
- A design for "your move" notifications (section 9), built as its own issue.
- Triage of the 18 ux-stories findings (section 13).

Non-goals

- One phone passed between partners. Core cannot do it (below).
- Knockout, rate and rank. They are the v0.2 `more-methods` issue. A start with
  one of them renders as "needs an update" (section 7.6).
- A settings screen. Method and count are remembered, nothing else is tuned.
- Stats, streaks, counts of who picked, any leaderboard (design 7.7).
- Sealed answers (v1.0 `sealed-answers`). The blind cut here is the stage 1 kind:
  hidden in the UI, not cryptographically sealed.
- Manual history entries that have no decision.

Anti-goals (a build that does these has failed even if it works)

- Showing a partner's open cut on any screen, in any log, or to a screen reader.
- Any reminder, nag, streak or digest notification.
- Scorekeeping of who chose.
- A decision screen that traps someone: every screen has a way out (Later,
  Not tonight, or Back to Tonight).

### Constraint found in core: one phone cannot play both seats

Every decision event is authored by the device slot (`rec.at.by`: slot 0 for solo
and the inviter, slot 1 for the joiner). A cut is accepted once per device per
round, and `pick` is checked against the author (the picker, or not the starter
for you choose). `suggest`, `accept` and `reject` check no author.
So "pass the phone to your partner" cannot run on core as built, and the
`b-handoff` mockup is dropped for v0.1 (the file stays as a record). A one-phone
mode is proposed as a v0.2 issue (section 12). It needs a seat field on moves
and it conflicts with sealed answers, because a sealed commitment belongs to one
device key.

What can run on one device: Surprise me. A throwaway core test (deleted) ran
start, suggest, reject, suggest, accept on slot 0 alone with no new ops and ended
`done` with `chosenBy: null`. Cut and pick and You choose for us need two
devices (`pick` by the starter is refused; cuts alternate by slot). So the
unpaired Tonight offers Surprise me beside the invite card (section 4.1).

## 3. App seam

Screens must not touch `AppSession` directly (the ideas rule). Add a decide
adapter next to the ideas one:

- `app/src/decide/session.ts`: `DecideSession`, built over the same
  `AppSessionPort` plus a new `decisionDrafts()` returning `DecisionDrafts`.
  Same pattern as `IdeasSession`: wraps once (WeakMap), bumps its own `version`
  on every notification, caches one `Snapshot` per version, folds write results
  into `WriteOutcome`, turns `bigint` and `nowMs` into numbers.
- Snapshot adds: `decisions: DecisionCard[]` (open ones, one per kind plus any paused
  ones, newest first), `byId(id): DecisionScreenState | null`, `nextPicker`, `history`
  (from `historyView`), `defaults` (`defaultMethod`, `defaultOptionCount`),
  `pairing: 'solo' | 'paired'`, `editable`, `notice`.
- Actions: `start`, `cut`, `uncut`, `pick`, `pass`, `swapRequest`, `swapAccept`,
  `suggest`, `accept`, `reject`, `close`, `weDidIt`, `undoDidIt`, `removeEntry`,
  `restoreEntry`. Each returns a `WriteOutcome` plus the new `ClockBehind` case
  (section 7.5).
- The screen state for a decision is a pure function of
  `decisionView(state, viewer)` (the only reader screens may use; it hides the
  partner's open cut) and `deriveDecisions(model, nowMs)`. New pure modules:
  `app/src/decide/flow-model.ts` (view to screen state), `card-model.ts` (resume
  cards), `start-model.ts` (kinds, conditions, method, count), `history-model.ts`.
- Reactions: the badge "You both love this" comes only from `reactionView`
  (`bothLove`). The existing ESLint ban on `reactionsForDrawing` and `.reactions`
  in `app/**` applies unchanged; the contract test is extended to `app/src/decide`.
- `editable` follows the ideas rule: true only for `solo` or `paired` with
  `boot === 'normal'`. Otherwise every move button is absent and a read-only
  notice shows (section 7.4).
- Text: `COPY.decide` in `app/src/ideas/copy.ts` (one source of screen text, so the
  AGENTS.md rule stays true). `PlaceholderScreen` and `COPY.extra.pickingLater` are
  deleted when Tonight and History become real.
- Routes (thin): `(tabs)/tonight.tsx`, `(tabs)/history.tsx`, `decide/[id].tsx`
  (the decision, full screen in the root stack, with Later and Not tonight),
  `decide/conditions.tsx` and `decide/method.tsx` (sheets, same sheet options as
  the ideas forms). Android keeps in-page headers; iOS uses the system header
  through `nativeHeader` (add `decide`, `conditions`, `method` screen ids).
- Tests: `createFakeSession` gains decisions (real `DecisionDrafts`, the Duo
  pattern from core tests, `partnerMoves` and `setClock`), rendered through
  `renderWithSession`. No relay, no mock of the model.

## 4. Tonight

Tonight is the home of deciding. Its state is a function of three facts:
paired or not, whether decisions are open, and whether the phone is read-only.

### 4.1 Unpaired (mockup `t-unpaired`)

A card, "Deciding is for two.", with the single action "Invite your partner"
(opens the pairing invite from #37). Below it, "Or try one on your own": the four
kind tiles and one button, "Surprise me". The tile choice is remembered for the
session only. The solo run is the `t-surprise` "solo" variant. No pointer, no
method row, no count (Surprise me draws the default count).

This answers F-001 and F-016: the first Tonight screen does something real on
day one, and it names the one thing a person has to do to unlock the rest.

### 4.2 Paired, nothing open (mockup `a-start`, existing)

The pointer ("Next pick: you" or "Next pick: Sam"), the four kind tiles, the
preset chips, the Conditions row, the Method row and the Start button, whose
label follows the method ("Start blind cut", "Start cut and pick", "Start
surprise me", "Start you choose for us").

The pointer on `a-start` carried "Pass it" and "I'd really like to choose
tonight". Pass and swap are events on a decision (`pass` needs a decision id),
so they cannot live on Tonight. The pointer here is display only; the buttons
move to the screens where they apply (sections 5.2 to 5.4). `a-start` is
superseded on those two buttons only. This is flagged for the owner (D6).

Start behaviour: `drawOptions(model, {kind, conditions, count, today, nowMs}, rng)`
runs on the starter's phone and the result is written into the start event, so
both phones show the same options. If it comes back `short` (fewer ideas than the
count) the screen says so before starting: "Only 2 ideas fit. Start with 2, or
loosen the conditions." with both actions. If `relax` suggests dropping a
condition, the same line names it ("Drop Low energy to get 3"). With zero ideas
the Start button is replaced by "Add ideas" (opens the Ideas tab), and the line
"Nothing fits yet."

Method and count: `defaultMethod` and `defaultOptionCount` (shared settings,
`SETTING_DEFAULTS` is blind cut and 3). After a successful start, if the choice
differs from the defaults, write `setting_set` for both so the next start (on
either phone) begins there. No settings screen.

One open decision per kind: a second start of a kind with an open decision is
closed by core as `superseded`. So Start never creates one. A kind tile whose
kind has an open decision is shown disabled with the line "Eat is already open,
so pick a different kind." and the resume card for it shows above (mockup
`t-resume`). A paused decision (4.3, `aheadMs > 0`) does not disable its tile:
core never lets it block a start.

Decisions that closed while this phone was on another screen would vanish from
Tonight without a word. A small module store (`seen-closed`, like `skipped-store`)
remembers which closed decisions this phone has shown. Tonight lists each unseen
one as a single dismissible line above the cards: "Sam called it off.", "Eat
timed out.", "Eat was superseded by Sam's." (the same words as 7.6, tap to read the
full screen). Tapping or dismissing marks it seen.

### 4.3 Open decisions (mockup `t-resume`)

One card per open decision, newest first, at most four. Each card: kind icon,
a title ("Eat, blind cut"), one status line and one button, both from the
method and who is in `waitingOn`:

| Method and phase | Waiting on | Status line | Button |
| --- | --- | --- | --- |
| Blind cut, cutting | me | "{name} is in. Your cut is next." | Make your cut |
| Blind cut, cutting | partner | "Your cut is in. Waiting for {name}." | Open |
| Blind cut, cutting | both | "You are both cutting." | Make your cut |
| Blind cut or cut and pick, picking | me | "You pick." | Pick one |
| Blind cut or cut and pick, picking | partner | "{name} is picking." | Open |
| Cut and pick, cutting | me | "{name} cut. Your turn." | Make your cut |
| Cut and pick, cutting | partner | "{name} is cutting." | Open |
| Surprise me, suggested | me (answering) | "{name} suggests something." | Answer {name} |
| Surprise me, suggested or suggesting | partner | "Waiting for {name}." | Open |
| You choose, handed | me | "{name} handed these over." | Choose |
| You choose, handed | partner | "{name} is choosing." | Open |
| Any, swap requested of me | me | "{name} would like to pick." | Open |

A decision whose `aheadMs > 0` shows "Paused. The dates on your phones disagree."
and a button "See why" (section 7.5). It never blocks Start. After "Start a new one" the paused decision and the new
one are more than 24 hours apart in event time, so neither supersedes the other
and two decisions of that kind are open. The card list is therefore "one open per
kind, plus any paused ones"; a paused card always shows, under the new one. It
leaves by itself when real time passes its date and 24 hours go by (quiet close).
"Not tonight" on it stays disabled until the clocks agree, because core refuses a
close while the decision is ahead.

### 4.4 Conditions and method sheets (mockups `t-conditions`, `t-method`)

Conditions: presets row (chips, plus "Save these" which opens a name field,
`presetCreate`; long press a preset for Rename and Delete, `presetEdit`), then
Energy, Place, Time, Cost chips. The footer line counts fits live: "9 ideas fit.
Only ideas neither of you marked "not for me" are drawn." Reset clears. The sheet
takes `Conditions`: kind (from the tile), energy, time, place, costMax, and
`require` and `exclude` labels (labels are a second, collapsed section "Labels",
because most couples never use them).

Method: the four runnable methods as radio cards with one sentence each, then the
count (2, 3, 4, 5, 6, 8, 10; core allows 2 to 10). Knockout, rate and rank do not
appear until `more-methods`. Selected state is a check plus a heavier border, not
colour alone.

## 5. The decision screens

All decision screens share one frame: title is the method, leading "Later" (leaves
it open), trailing "Not tonight" (closes it, section 5.7). The headline names who
acts ("Alex, cross off one."), the sub line says what happens next. A wait screen
names who it waits for and shows the mascot. Phone and role names come from the
roster (`self()`, `partner()`), never hard coded.

### 5.1 Blind cut (mockups `b-cut`, `b-cut-after`, `b-cut-waiting`, `t-picker`, `c-result`)

Phases and what each phone sees:

| `decisionView` | I see | Partner sees |
| --- | --- | --- |
| `cutting`, my cut open | `b-cut`: options, a Cut button each | their own cut screen |
| `cutting`, `myCut` set, `partnerHasCut` false | `b-cut-waiting`: "Your cut is in.", Undo my cut | "Alex is in." plus their cut screen (never which one) |
| `cutting`, both in | the round reveals (`revealed`), next round or picker | same |
| `picking`, I hold the pick | `t-picker`: "Alex, you pick.", two options, Pass it to Sam if `canPass` | `t-picker` wait: "Alex is picking.", Ask to swap |
| `picking`, swap requested by partner | `t-picker` swap: "Sam would like to pick." Swap or Keep | their wait screen, "Waiting for Alex" |
| done | `c-result` | same |

Rounds: with more than three options the round repeats until one or two remain
(core rule); the screen shows "Round 2. Four left." in the sub line. The cut row
of a finished round stays visible, struck through, with "Cut by you" or "Cut by
Sam". The three-option case where cuts differ ends with the third option and no
chooser: "You cut different ones, so nobody had to choose." (the existing mock).

Cut and undo: one tap cuts with no confirm. The cut is written at once. The card
turns struck and the button becomes Undo (mockup `b-cut-after`). Undo is the new
`uncut` op (section 6), valid until the partner is in. If the partner was already
in, the screen explains why the cut stands (mockup `t-notices` "late").

The partner's open cut never reaches a screen, a log or an accessibility label.
Only `partnerHasCut` does.

### 5.2 Cut and pick (mockup `t-cutpick`)

Alternating cuts with the picker cutting last. With three options the non-picker
cuts first. The mover sees the same cut cards as blind cut (cuts are public here),
the waiter sees the struck option with "Cut by Sam". The pick holder, before any
cut, sees "Pass it to Sam" if `canPass`. With an odd option count the non-picker
cuts first, so the holder's pre-cut screen is a wait screen (the wait layout of `t-cutpick`, seen from the holder's phone, plus the quiet pass button; the mockup shows the other phone's view):
the pass button sits on it while Sam is cutting, and goes away when the first
cut lands (core's `pickerMayChange` is true only before any cut). With an even
count the holder cuts first and sees it on the cut screen. Undo applies to the latest cut while the
partner has not moved (the same `uncut` rule, section 6). The last cut ends the
decision and shows the result with "You cut last" as the sub line.

### 5.3 Surprise me (mockup `t-surprise`)

One suggestion at a time, weighted toward both-love (3, 2, 1). The starter's phone
writes `suggest` (with an injected `rng`; fairness, not security, so the runtime's
ordinary random source is enough). The other phone shows "Sam suggests this."
with "Yes, that one" and "Another one" (`accept`, `reject`), and a line "You have
turned down 1 so far." The starter's phone shows "Asking Sam." and the suggestion.
When every option is turned down the decision closes as `exhausted`
(section 7.6). Solo, with no partner, one phone writes all three events; the
button labels are the same and the sub line is dropped.

The suggestion shows the badge "You both love this" only through `reactionView`.

Who writes the next `suggest`: the starter's phone, as soon as it sees a reject,
and also right after `start` for the first one, so the answerer has a suggestion
the moment they open it. Core enforces none of the roles: the reducer checks no
author on `suggest`, `accept` or `reject`, and `waitingOn` and `suggestion.by`
only assume the starter suggests and the other phone answers. The app keeps to that
assumption because the view and the hints depend on it. The write is made by
`DecideSession` (a session level reaction to the snapshot, guarded by the state so
a repeat does nothing and a concurrent one is refused harmlessly), not by a screen
effect, so it runs while the starter is on Tonight. Cost: if the starter's phone
is offline or closed, the answerer waits. The screen says "Waiting for Alex to
send another." and the decision stays resumable.

### 5.4 You choose for us (mockup `t-choose`)

The starter hands the options over; the other partner picks one. The starter sees
"Sam is choosing." The partner sees "Alex handed these over. Sam, choose one for
both of you." with Pick on each option. A hand-over counts as the recipient
choosing for pointer purposes (core rule), so the next pick moves.

### 5.5 Pass and swap

Pass (`pass`): the pick holder, once per decision, never twice in a row across
decisions (owner rule 2026-12-09, enforced by core; `canPass` carries it). Shown
as a quiet button, "Pass it to Sam", on the holder's screen until the first cut
in cut and pick (a wait screen can carry it), and until the pick in blind cut. A disabled pass is
hidden, not greyed with no reason; the one case that needs a reason is "You
passed last time, so this one is yours." shown as a sub line when the holder
just used a pass on the previous decision.

Swap (`swapRequest`, `swapAccept`): the non-holder asks, the holder accepts, once
per decision and never after a pass. The asker sees "Asked Alex to swap. Waiting."
(and can still wait). The holder sees `t-picker` swap. Accepting changes who picks;
declining ("Keep the pick") just clears the banner on both phones for that
decision.

### 5.6 The result (mockup `c-result`)

Reveal card with the chosen idea and its chips, a line saying how it landed
("You cut different ones, so nobody had to choose.", "Sam picked.", "You cut
last.", "Surprise me chose it."), the cut rows (blind cut and cut and pick),
and two actions: "We did it" and, when the idea has a link, "Open the link".
(The mock reads "Open the menu"; the copy is generic because ideas of any kind
carry links.)

"We did it" writes `historyAdd` with the decision id and turns into "Logged" with
an Undo link (`historyUndo`, which voids every live entry for the decision, since
both partners may tap). The result stays reachable from Tonight until "We did it"
or Close; closing without logging leaves no history, and the decision is `done`
either way. A result screen opened later from History is read-only except Undo.

### 5.7 Later, Not tonight, and ending

"Later" (leading) leaves the decision open and goes back to Tonight, where its
card waits. "Not tonight" (trailing) asks nothing beyond a one-line confirm
because it is shared and cannot be undone: the alert "Call it off for both of
you?" with "Not tonight" and "Keep going". It writes `close`. After it, both
phones show the closed screens (section 7.6). The 24 hour quiet close needs no
UI: a decision with no move for 24 hours closes on its own, derived by replay.

## 6. Proposed core change: `uncut` (owner decision, a protocol change)

This is a proposal, not a done deal. The owner decided on 2026-12-09 that a cut
is one tap with an inline Undo until the partner is in. Core has no undo op.

Options considered:

1. A 5 second local hold before writing the cut. Rejected: the cut is lost if the
   app is killed or the phone locks inside the window, and 5 seconds is shorter
   than "until the partner is in", which the owner decision names.
2. New op `0x030A uncut` (recommended).

`uncut` payload: `{ d, step }`. Accepted only when all of these hold at its place
in the `(hlc, device, counter)` order: the decision is open; the author has a cut
at that step; that cut is the author's most recent accepted event; and the cut
did not complete a round or the decision (the partner had not cut in that round
for blind cut; there is no later accepted event for cut and pick). Otherwise it
is ignored like any refused event. The accepted effect removes the author's cut
from the open round. Both phones order by HLC, so they agree: if the partner's cut
sorts before the uncut, the uncut is refused and the cut stands; the author's
phone then shows "Sam was already in, so your cut stands." This can arrive late
and flip a screen: if Sam cut offline earlier than my undo, my phone first shows
my cut removed and the Cut buttons back, and when Sam's cut syncs in the replay
puts it before my undo, the round reveals and my cut is back. The late notice is
therefore shown whenever replay refuses my own uncut, at any time, not only at the
moment I tap. The author may cut
again after an accepted uncut (and uncut again); no limit is needed, because an
uncut leaves no information the partner has seen.

What changes, exactly:

- Core code: `DECISION_OP.UNCUT = 0x030A` in `core/src/decision.ts`, the
  reducer case and payload shape, `DecisionDrafts.uncut(now, model, d)` in
  `decision-drafts.ts` (refuses with `ClockBehindError` like every move), and the
  `decisionView` flag `canUncut`. `core/src/payloads.ts` needs no change:
  `isDecisionEventType` already covers 0x0301 to 0x03FF and `KNOWN_OP_TYPES`
  already holds the whole range.
- Read-side additions with no wire effect, needed by the screens: `canUncut` on
  `decisionView`, and `supersededBy` (the id of the decision that closed this one
  as superseded) on `DecisionState` and the view, recorded where `openAt` sets
  the supersede. Without it the superseded screen cannot name which decision to
  open. If that decision is no longer open when the button is tapped it opens
  as the read-only result or closed screen.
- Specs: `2026-12-09-core-deciding.md` gains one row in the events table and a
  paragraph on ordering. `2026-12-09-core-data-model.md` (rows for 0x0300 and
  0x0301 to 0x03FF) and `2026-12-09-sync-protocol.md` section 4 (the registry
  row "0x0100 to 0x7FFF data-model operations, payload opaque here") need no
  edit, because 0x030A is already inside a reserved, known range.
- Tests: reducer tests, the property test (arbitrary interleavings still
  converge), the offline test, a Duo test for the race above.
- Sync test vectors: `core/test/vectors/sync-1a.json` holds only op types 0x0001
  and 0x0100, and `core/vectors-check/verify.py` recomputes envelopes and crypto
  from the protocol spec, not decision payloads. So the vectors and the Python
  check need no regeneration. The build verifies that:
  `UPDATE_VECTORS=1 pnpm --filter @buridan/core test` must leave the file
  unchanged (git diff empty) and `python core/vectors-check/verify.py --check`
  must still pass.
- The relay is unaffected: it never sees an op type (design 3, the relay sees
  ciphertext).

How an older client treats it: the type is inside the known decision range, so
the receive path does not skip it and does not show "update Buridan". It is
handed to the decision reducer, which does not know `uncut`, refuses the event
and keeps the cut. That phone would show the cut as standing while the author's
phone shows it removed: a quiet divergence. It cannot happen on a real log for
now, because no shipped build writes or reads any decision event (the app has no
decision API and no screen), so every phone runs this build before the first
decision. For later ops the same trap exists, so the proposal adds one more core
rule: a decision event type inside 0x0301 to 0x03FF that the reducer does not
know marks that decision `unsupported` ("needs an update"), exactly like an
unsupported method, instead of being ignored. That rule ships with `uncut`, so
it protects the ops after it. It applies only to types the reducer has never
heard of; a known type that is refused (a cut from the wrong phase, a second cut)
stays quietly ignored as today, and a test pins both.

## 7. States and end screens

### 7.1 Solo and paired

Solo: Tonight unpaired (4.1) and the solo Surprise me. Paired: everything else.
A solo decision still open when the couple pairs becomes an ordinary open decision
once its events join the shared log (pre-pairing ops merge this way for the
model). That path has no test for decisions yet, so it is added to the test plan
(section 18). A solo result logs to history the same way as a paired one.

### 7.2 Partner behind or you offline (mockup `t-notices` "offline")

The protocol has no presence, so the app never says "Sam is offline". It knows
only its own connection and unacknowledged writes. When this phone is offline
(from `status()` and the pairing notices `cannot_reach`, `delivery_stalled`) a
banner says "You are offline. Your cut is saved here and will reach Sam when you
have a signal." Moves still work; the wait screen still says "Waiting for Sam."
After 24 hours of silence, core closes the decision itself.

### 7.3 Late undo (mockup `t-notices` "late")

"Sam was already in, so your cut stands." with the revealed round below.

### 7.4 Read-only and ended copies (mockup `t-notices` "readonly")

`readonly` and `lost` render Tonight with no Start and no moves, and a notice:
"This is a read-only copy. You can look at past decisions here. To decide again,
start a new list." History stays readable. Open decisions are listed without their
action buttons and say "Open when this was copied." The ended copy (Sam ended the
shared list) reuses the pairing notice and shows the same Tonight.

### 7.5 Dates disagree: `ClockBehindError` and `aheadMs` (mockup `t-notices` "clock")

Core owes the words. A move is refused, without ticking the clock, when it would
sort at or before the decision's latest accepted event; this happens when a
partner's event is dated more than 24 hours ahead of this phone. Whose clock is
wrong cannot be known from here (ours may be behind), so the wording blames
neither phone:

- Title: "The dates on your phones disagree."
- Body: "A move here is dated about 2 days from now. Check the date and time on both
  phones. Moves wait until they match." (the number comes from `aheadMs`, rounded
  to hours below two days, then days.)
- Primary: "Start a new one" (core never blocks a start; ours sorts before the
  ahead event, so it is accepted and the old one stays open and paused).
- Secondary, Android only: "Open date and time settings" (the system date
  settings intent). iOS has no deep link to that pane, so the iOS body adds
  "Settings, General, Date and Time."

Fixing the clock does not un-date the old event, so the paused decision may stay
paused until real time catches up or 24 hours after its last move closes it. That
is why the primary action is a new decision, not Retry. The paused card on Tonight
(4.3) carries the same words in short form. The cut buttons on a paused decision
are disabled, with the banner as the reason, not silently dead.

### 7.6 Closed and unsupported (mockup `t-closed`)

| Case | Title | Body | Button |
| --- | --- | --- | --- |
| Partner closed | "Sam called it off." | "No pick tonight. Nothing was lost, and the ideas are all still there." | Start another |
| I closed | "Not tonight." | "You closed this one. Start another whenever you like." | Start another |
| Quiet close | "This one timed out." | "Nobody moved for a day, so it closed on its own." | Start another |
| Superseded | "Sam started this first." | "You both started an Eat decision at the same time. Sam's is the one that counts. Open it to join in." | Open Sam's decision |
| Exhausted | "Nothing landed." | "You turned down every idea. Loosen the conditions or add a few more, then try again." | Start another |
| Unsupported | "Needs an update." | "Sam started this with a way of deciding this version of Buridan does not have yet. Update the app to join in." | Update Buridan |

The partner's closure never says why (`closedReason` is for the log only).
"Update Buridan" opens the store page. After the update the decision resumes (the
sync client keeps unknown ops and re-applies after an update).

## 8. History (mockup `t-history`)

The History tab is `historyView(state, {kind?})`, newest first, grouped by local
day ("Today", "Yesterday", then "Dec 20"). Kind chips filter. Each row: kind icon,
idea name, one chip with the method ("Blind cut", "Cut and pick", "Surprise me",
"You choose"); no one is credited with choosing (anti-goal), and no counts. The
two partners' "We did it" for one decision show once (core dedupes). Undo
(`historyUndo`) appears on entries from today; older ones offer "Remove from
history" on long press (`historyVoid`) with a toast "Removed. Undo." Empty state:
the donkey and "Nothing here yet. When you tap We did it on a result, it shows up
here." Tapping a row opens the read-only result. `lastDone` already feeds the
"last done" line the Ideas screen can show; this issue does not change Ideas.

## 9. Push for your move (new issue `push-your-move`)

Designed here, built as a separate v0.1 issue after decide-screens and the
smoke-build iPhone half. It needs the owner's approval of new dependencies and
credentials (D3).

What the relay allows (`relay/src/space.ts`, `limits.ts`; unchanged):

- `PUT /v1/spaces/{c}/devices/me/push` registers `{platform, token, quiet:{enabled,
  start_utc_min, end_utc_min}}`.
- A hint to a connected partner is a `{"t":"hint"}` frame and no push. Otherwise
  one generic push, "Your move in Buridan". The relay cannot name a decision; it
  never sees content.
- `HINT_MIN_INTERVAL` 5 seconds per phone. `PUSH_BUDGET` 30 per 24 hours per
  space, checked before any write, silently dropping past it. Quiet hours are a
  UTC range with one pending flag per phone, flushed when the range ends.

What the client does not have today: `SyncConnection.hint()` exists but nothing
calls it; there is no token registration client; `expo-notifications` is not a
dependency.

Behaviour (design 7.6: only your move, never reminders):

- When to hint: after a write the sync driver has uploaded (the build must find
  the signal for this; `WriteOutcome` `ok` may mean only saved on the phone), if the new state has the
  partner in `waitingOn` and not me. That covers: my cut (partner still to cut),
  the pick handed to the partner, a suggestion for them to answer, a hand-over, a
  swap request to the picker, and my close of a decision the partner started
  (design 7.6; a close leaves `waitingOn` empty, so this is its own rule, "the
  decision just closed and the partner started it or had a move pending", not
  the `waitingOn` test). Proposed fourth, for the owner (D5): the decision reaching a
  result while the partner waited on me.
- Never: undo, reveal for the person who just made the last move, anything while
  the partner is connected (the relay sends the frame instead), history.
- Debounce to one hint per decision state change; coalesce inside 6 seconds. If
  the write was made offline, send one hint on the next live connection only if
  the partner is still in `waitingOn` and the move is under an hour old.
- Budget: a blind cut uses about 3 hints, so 30 a day is roughly 10 decisions. The
  app never relies on a push: opening the app shows the state, and a dropped push
  costs nothing. No retry logic fights the relay budget.
- Permission: not at first launch. The first time someone makes a move that
  waits on their partner, a card asks: "Want a nudge when it is your turn? Only
  when it is your move. No reminders." with "Turn on nudges" and "Not now". "Not
  now" asks again only from the Us sheet (a row "Nudges"), never by itself.
- Quiet hours: registered as UTC minutes converted from a local range. Proposed
  default on, 22:00 to 07:00 local (D4), re-registered on foreground when the UTC
  offset changes. The Us sheet row shows the range and switch.
- Tap: opens Tonight, where the resume card shows the move. The push carries no
  decision id because the relay cannot know one.
- Platform facts to confirm before building: Android 13 and later needs the
  `POST_NOTIFICATIONS` runtime permission; Expo push on Android needs an FCM
  project and credentials, and iOS needs an APNs key, both owner accounts (never
  in the repo, per AGENTS.md); a phone without Google Play services (for example
  an unmodified GrapheneOS) receives no Android pushes at all. The app is fully
  usable without them.

The new issue's scope: `expo-notifications` (new dependency, pinned), the
registration call in `core/src/sync/relay-http.ts` next to the other signed
calls with a `PushRegistrar` port, the policy module (`hint-policy.ts`, pure),
the permission card, the Us sheet rows, and relay-side no change. Test with a
fake relay and the existing two-phone sync simulation (extended to count hints).

## 10. Accessibility

Large text. Every decision screen is a scroll view with the action button in the
scroll flow when text exceeds the viewport, never pinned over content (F-006
lesson). Cards use the existing container query so at 200 percent the icon hides
and the Cut or Pick button goes full width. 200 percent renders: `t-cutpick`,
`t-picker`, `t-closed` (partner), `t-notices` (clock).

Screen reader.

- Each screen has one heading, the headline. On a phase change focus moves to it
  and a polite live region announces it ("Sam is in. Your cut is next.").
- Cut buttons are labelled "Cut Thai takeout". Struck options read "Mushroom
  risotto, cut by Sam" (text, not strike alone).
- The partner's open cut is never announced, labelled or exposed to
  `accessibilityValue`. The wait screen says only "Sam is cutting."
- Pointer: "Next pick: Sam", reads as one element.
- Disabled kind tiles read their reason ("Eat, already open").
- The "late" and "clock" notices use `role="alert"`; the offline banner
  `role="status"`.

Colour is never the only signal (avatars carry shape and initial; selected chips
carry a check). The reveal animation (the straw strike) is skipped under reduced
motion. No timer on any screen demands a response.

## 11. Android font size carry-in

Owner-agreed 2026-12-23: on Android, changing the system font size while a sheet
is open recreates the activity and drops back to the Ideas tab.

Cause (from the manifest template, not yet confirmed on a prebuild because this
issue builds nothing): Expo's generated `MainActivity` declares
`configChanges="keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode"`
and not `fontScale` or `density`, so a font size or display size change recreates
the activity and the navigation state is lost.

Change: a config plugin `app/plugins/with-config-changes.js` (plain CommonJS, like
`with-window-background.js`) using `withAndroidManifest` to append
`fontScale|density|smallestScreenSize` to the `MainActivity` `android:configChanges`
value, keeping what is there, idempotent, throwing if the activity is not found.
Register it in `app.json`. Unit test with a template manifest (run twice gives
the same result; keeps existing tokens; throws on a missing activity). Add the
tokens to the prebuild checks in `android-build.sh --dry-run` output.

Open risk, and why a phone check decides it: with `configChanges` handled,
React Native receives `onConfigurationChanged` and updates `Dimensions`, but
already laid out `Text` may not remeasure. The check: with the Starter sheet open,
set the font size to the largest from the system settings (over adb, as in earlier
checks), confirm the sheet stays, then confirm the text grows without leaving the
screen. If text does not rescale, fall back to remounting the screen subtree when
`PixelRatio.getFontScale()` changes (module stores already hold draft state, so
nothing typed is lost). Restore the setting afterwards.

## 12. Parked and proposed follow ups (not scheduled)

- `one-phone-decisions` (v0.2): one phone passed between partners. Needs a seat
  field on moves so a phone can write the other seat, new hand-off screens (the
  `b-handoff` mock is the starting point), and a rule for the fairness of who
  sees what. It conflicts with sealed answers, whose commitments belong to one
  device key, so the two modes would be exclusive.
- `push-your-move` (v0.1, after decide-screens and smoke-build iPhone): section 9.
- `ideas-polish` (v0.1, small): the ideas-screen findings in section 13.
- `more-methods`, `cut-learning` (v0.2): unchanged.

## 13. ux-stories triage

Source: `ux-stories-findings.md`, run against main before the pairing screens
merged. "Folded" means this issue's build covers it. Proposals only; scope
changes are the owner's through root.

| ID | Finding | Route | How or why |
| --- | --- | --- | --- |
| F-001 | Pitch promises picking, app only keeps a list | Folded | Tonight and the four methods make the promise true; the unpaired Surprise me gives a real first action. Release order: first-screen pitch is not edited, it becomes accurate when this lands. |
| F-002 | Dimmed Start gives no visible reason | `ideas-polish` | Onboarding button: show the reason line ("Add your name to continue") instead of only dimming. |
| F-003 | Join route is a disabled text link | Fixed by #37 | `joinIntent` enables "My partner already started one" on the pairing branch. Recheck on the merged build. |
| F-004 | Empty list says nothing about the partner joining later | Folded and `ideas-polish` | Tonight's invite card says it for Tonight. The Ideas empty state still needs one line ("Your partner can add ideas here once they join."), which goes to `ideas-polish`. |
| F-005 | First screen addressed to the person who starts | `pairing-polish` | The joiner's name label ("What should your partner call you?") reads wrong for the second person; wording belongs with the pairing copy pass. |
| F-006 | Largest text: name field and button unusable (blocker) | `ideas-polish` (first) | Onboarding scroll plus the button in the scroll flow at large text. Blocker, small, and does not depend on this design; propose doing it before or beside decide-screens. |
| F-007 | Icon buttons 38 by 36 pt | `ideas-polish` | Raise to 44. On iOS the system header already sizes them; check Android's in-page header. |
| F-008 | Top-right buttons have no words | `ideas-polish` | Accessible names exist; add visible text or a longer label for the sparkle and plus on Android. |
| F-009 | React button and picker do not say whose reaction | `ideas-polish` | Label "Your reaction"; the partner's is never shown (privacy rule). |
| F-010 | Add form preselects How and Cost without saying why | `ideas-polish` | A hint line under the preselected values ("Guessed from the name. Change it."). |
| F-011 | No "N added" message after the starter stack | `ideas-polish` | Toast on Done: "12 added." Recheck against #45, which added the keep-going prompt. |
| F-012 | Starter stack does not say what Skip, Back and Done do | `ideas-polish` | One line on the first card. Recheck against #45. |
| F-013 | Waiting screen says "Paired with Alex." before Alex confirms | `pairing-polish` | Wording. |
| F-014 | Invite screen does not say to keep it open | `pairing-polish` | Wording. |
| F-015 | Invite flow assumes both people are together | `pairing-polish` | Wording and the remote path. |
| F-016 | Nothing tells the setup person how the partner gets in | Folded and `pairing-polish` | The Tonight invite card names the action; the invite screen's own wording is `pairing-polish`. |
| F-017 | "Read-only copy" unexplained, only 23 ideas mocked | `pairing-polish` | Wording of the join screen's "read-only copy" (the joiner's existing ideas). Section 7.4 is a different case (a lost or read-only device copy) and must not reuse that sentence. |
| F-018 | Tonight and History are placeholders sharing one sentence | Folded | Both become real screens; `PlaceholderScreen` and `COPY.extra.pickingLater` are deleted. |

Proposed new issue `ideas-polish` (v0.1): F-002, F-004 (the Ideas empty state), F-006,
F-007, F-008, F-009, F-010, F-011, F-012. Scope: copy and layout only, no model or
core change, one phone check pass. Why separate: none of it depends on deciding,
and F-006 is a blocker that should not wait for a large issue. Recommend F-006 first.

## 14. Mockup index

Rendered in `docs/design/png/stackyard/` (iOS 390 by 844 and Android 412 by 915,
light and dark, 2x). Existing screens reused as is: `a-start`, `b-cut` (all three
variants), `c-result`. New:

| File id | Variants | Shows |
| --- | --- | --- |
| `t-unpaired` | one | Tonight before pairing: invite card, Surprise me |
| `t-resume` | default, waiting | Open decision card, kind disabled |
| `t-conditions` | one | Presets, chips, live fit count |
| `t-method` | one | Four methods, count |
| `t-cutpick` | default, wait (+200 percent) | Cut and pick |
| `t-picker` | default, wait, swap (+200 percent) | Pick step, ask to swap, swap request |
| `t-surprise` | default, wait, solo | Suggestion, asking, solo |
| `t-choose` | default, wait | You choose for us |
| `t-closed` | partner, mine, quiet, superseded, exhausted, update | End states (+200 percent) |
| `t-notices` | offline, clock, clockios, late, readonly | Banners (+200 percent) |
| `t-history` | default, empty | Timeline |

Not mocked in v0.1: hand-off screens, the unseen-closed lines on Tonight, the notification permission card, the
discard confirm for Not tonight (a system alert), and Settings.

## 15. Dependencies and decisions for the owner

Dependencies: `deciding` (done), `ideas-screens` (done), `qr-pairing` (done),
`pairing-screens` #37 (draft PR, mergeable), `smoke-build` (iPhone half pending).
The core change in section 6 lands first inside this issue, with its own tests.

Decisions for the owner at gate D:

- D1. Decisions need two paired phones in v0.1; one phone is a v0.2 issue.
- D2. The `uncut` core op (a protocol change) and the unknown-decision-event
  rule. Alternative offered: the 5 second local hold.
- D3. `push-your-move` as a new v0.1 issue, with `expo-notifications` as a new
  dependency, an FCM project and an APNs key (owner accounts).
- D4. Quiet hours on by default, 22:00 to 07:00.
- D5. A fourth notification, "the result is ready", beyond design 7.6.
- D6. Pass and swap leave Tonight and appear on the decision screens.
- D7. The unpaired Tonight offers Surprise me.
- D8. The dates-disagree words and the "Start a new one" way out.
- D9. The new `ideas-polish` issue and routing in section 13.
- D10. History chips show the method, not who chose.

Judgment calls made without asking (reversible, flagged here): the four runnable
methods only, no settings screen with last method and count remembered, an open
decision of a kind is resumed instead of starting a second, and `COPY.decide`
lives in the existing copy file.

## 16. Copy

All strings, for `COPY.decide` in `app/src/ideas/copy.ts`. No em dashes, no emoji.
`{name}` is the partner name from the roster.

| Key | Text |
| --- | --- |
| tonight.title | Tonight |
| tonight.unpairedTitle | Deciding is for two. |
| tonight.unpairedBody | Blind cut, Cut and pick and You choose need your partner's phone. Invite them when you are ready. |
| tonight.invite | Invite your partner |
| tonight.solo | Or try one on your own |
| tonight.soloBody | Surprise me picks one idea at a time. Say yes or ask for another. |
| tonight.surprise | Surprise me |
| tonight.pointerYou | Next pick: you |
| tonight.pointerPartner | Next pick: {name} |
| tonight.whatDeciding | What are we deciding? |
| tonight.startAnother | Start another |
| tonight.kindOpen | {kind} is already open, so pick a different kind. |
| tonight.start.blind_cut | Start blind cut |
| tonight.start.cut_and_pick | Start cut and pick |
| tonight.start.surprise_me | Start surprise me |
| tonight.start.you_choose | Start you choose for us |
| tonight.short | Only {n} ideas fit. Start with {n}, or loosen the conditions. |
| tonight.relax | Drop {condition} to get {n}. |
| tonight.noneFit | Nothing fits yet. |
| tonight.addIdeas | Add ideas |
| tonight.paused | Paused. The dates on your phones disagree. |
| card.theirMove | {name} is in. Your cut is next. |
| card.myWait | Your cut is in. Waiting for {name}. |
| card.bothCutting | You are both cutting. |
| card.open | Open |
| card.youPick | You pick. |
| card.partnerPicking | {name} is picking. |
| card.pickOne | Pick one |
| card.theirCut | {name} cut. Your turn. |
| card.partnerCutting | {name} is cutting. |
| card.suggests | {name} suggests something. |
| card.answer | Answer {name} |
| card.waitingFor | Waiting for {name}. |
| card.handed | {name} handed these over. |
| card.choose | Choose |
| card.makeCut | Make your cut |
| conditions.title | Conditions |
| conditions.presets | Presets |
| conditions.save | Save these |
| conditions.reset | Reset |
| conditions.fits | {n} ideas fit. Only ideas neither of you marked "not for me" are drawn. |
| conditions.use | Use these conditions |
| method.title | Method |
| method.count | How many options |
| method.blind_cut | Each of you crosses one off in secret. Your cuts show together. |
| method.cut_and_pick | You take turns crossing off. The one holding the pick cuts last. |
| method.surprise_me | One idea at a time, leaning toward what you both love. |
| method.you_choose | Hand the options over. Your partner picks. |
| method.done | Done |
| flow.later | Later |
| flow.notTonight | Not tonight |
| flow.confirmTitle | Call it off for both of you? |
| flow.confirmKeep | Keep going |
| flow.cutHeadline | {self}, cross off one. |
| flow.cutSub | The other person cuts too. You will not see each other's cut until you are both in. |
| flow.cutRound | Round {n}. {left} left. |
| flow.cut | Cut |
| flow.undo | Undo |
| flow.undoCut | Undo my cut |
| flow.cutIn | Your cut is in. |
| flow.hidden | Hidden until {name} is in. |
| flow.partnerIn | {name} is in. |
| flow.partnerCutting | {name} is cutting. |
| flow.cutPickSub | {name} holds the pick, so {name} cuts last. |
| flow.pickHeadline | {self}, you pick. |
| flow.pickSub | You both cut {idea}. These two are left. |
| flow.pickWait | {name} is picking. |
| flow.pick | Pick |
| flow.pass | Pass it to {name} |
| flow.passedLast | You passed last time, so this one is yours. |
| flow.swapAsk | Ask to swap |
| flow.swapAsked | Asked {name} to swap. Waiting. |
| flow.swapRequest | {name} would like to pick. |
| flow.swapRequestBody | If you swap, {name} makes the final choice and you hold the pick next time. |
| flow.swap | Swap with {name} |
| flow.keepPick | Keep the pick |
| flow.lateUndo | {name} was already in, so your cut stands. |
| flow.lateUndoBody | Your undo came too late to take back. |
| surprise.title | Surprise me |
| surprise.suggests | {name} suggests this. |
| surprise.turnedDown | You have turned down {n} so far. |
| surprise.yes | Yes, that one |
| surprise.another | Another one |
| surprise.asking | Asking {name}. |
| surprise.askingBody | {name} sees one idea at a time and says yes or asks for another. |
| surprise.waitSend | Waiting for {name} to send another. |
| surprise.how | How about this? |
| choose.title | You choose for us |
| choose.handed | {name} handed these over. |
| choose.body | {self}, choose one for both of you. |
| choose.wait | {name} is choosing. |
| choose.waitBody | You handed over {n} options. {name} picks one for both of you. |
| result.title | Result |
| result.differentCuts | You cut different ones, so nobody had to choose. |
| result.pickedBy | {name} picked. |
| result.cutLast | You cut last. |
| result.surprise | Surprise me chose it. |
| result.didIt | We did it |
| result.logged | Logged |
| result.openLink | Open the link |
| result.cutBy | Cut by {name} |
| result.cutByYou | Cut by you |
| closed.partner | {name} called it off. |
| closed.partnerBody | No pick tonight. Nothing was lost, and the ideas are all still there. |
| closed.mine | Not tonight. |
| closed.mineBody | You closed this one. Start another whenever you like. |
| closed.quiet | This one timed out. |
| closed.quietBody | Nobody moved for a day, so it closed on its own. |
| closed.superseded | {name} started this first. |
| closed.supersededBody | You both started an {kind} decision at the same time. {name}'s is the one that counts. Open it to join in. |
| closed.openTheirs | Open {name}'s decision |
| closed.exhausted | Nothing landed. |
| closed.exhaustedBody | You turned down every idea. Loosen the conditions or add a few more, then try again. |
| closed.update | Needs an update. |
| closed.updateBody | {name} started this with a way of deciding this version of Buridan does not have yet. Update the app to join in. |
| closed.updateButton | Update Buridan |
| closed.back | Back to Tonight |
| notice.offline | You are offline. |
| notice.offlineBody | Your cut is saved here and will reach {name} when you have a signal. |
| notice.clock | The dates on your phones disagree. |
| notice.clockBody | A move here is dated about {when} from now. Check the date and time on both phones. Moves wait until they match. |
| notice.clockIos | Settings, General, Date and Time. |
| notice.startNew | Start a new one |
| notice.dateSettings | Open date and time settings |
| notice.readonly | This is a read-only copy. |
| notice.readonlyBody | You can look at past decisions here. To decide again, start a new list. |
| history.title | History |
| history.today | Today |
| history.yesterday | Yesterday |
| history.empty | Nothing here yet. |
| history.emptyBody | When you tap We did it on a result, it shows up here. |
| history.undo | Undo {idea} |
| history.remove | Remove from history |
| history.removed | Removed. Undo. |
| nudge.title | Want a nudge when it is your turn? |
| nudge.body | Only when it is your move. No reminders. |
| nudge.on | Turn on nudges |
| nudge.notNow | Not now |

## 17. Phone and simulator checks

Recorded in `docs/superpowers/plans/ideas-screens-checks.md` style after the build.
Rows to run: two phones paired (one Android, one iPhone or simulator) play each
method to a result; blind cut undo before and after the partner is in (the late
case needs two quick taps, so use airplane mode on one phone to stage it); swap
and pass; Later and Not tonight both ways; a partner close while the other is
mid-move; airplane mode mid-cut; a phone clock set two days ahead (Android date
settings, restored after); the Android font size carry-in (section 11); large
text (iOS 200 percent, Android largest) on every decision screen; TalkBack and
VoiceOver through a blind cut with the partner's cut never read out; read-only
and ended copies; History undo and remove. Push checks belong to `push-your-move`.

## 18. Test plan

Core: a solo decision started before pairing and finished after it; `uncut` reducer, property and offline tests; unknown decision event marks
`unsupported`; vectors unchanged (git diff empty) and the Python check passes.
App: pure modules (`flow-model`, `card-model`, `start-model`, `history-model`)
unit tested; screens through `createFakeSession` with real `DecisionDrafts`;
contract test extended for the privacy rule (no `.cuts` or open-cut text reaches
a rendered screen or accessibility label, a source scan of `app/src/decide`);
hygiene test (no em dash or emoji) covers the new files; Android layout test
includes the decision roots (SafeAreaView top edge, toast anchor on tab screens);
config plugin unit test. Relay: no change, the two-phone simulation gains a
decision scenario in `push-your-move`.

## 19. Stress test

Review: Self-review by the proposer. A fresh agent was not launched here because
the owner's rules allow sub-sessions only as nested Orca workers, and one Opus 4.8
worker review of the whole package follows (section 20 records it). The challenge
below was done against the code, not from memory.

Strongest form of the proposal: two paired phones decide together through four
methods, every move is an event ordered by HLC, the partner's cut never reaches a
screen, one core op is added so a one-tap cut can be undone, and notifications
are a separate, optional issue because the app must work without them.

Challenges and what changed:

1. A paused (clock ahead) decision is still open, so the one-per-kind rule would
   have disabled its kind tile, contradicting "core never blocks a start". Changed:
   4.2 now exempts paused decisions.
2. Closed decisions would disappear from Tonight with no word when the phone was
   not on the decision screen (a partner's "Not tonight" was only visible if you
   were inside it). Changed: 4.2 adds the `seen-closed` store and unseen closed
   lines.
3. The first draft said core requires the starter to write `suggest`. Reading the
   reducer shows no author check on `suggest`, `accept` or `reject`. Changed: 5.3
   says the roles are an app convention that the view and hints rely on, moves the
   auto suggest into `DecideSession`, and writes the first suggestion with `start`.
4. `uncut` converges, but a partner's offline cut that syncs late reverses what
   the author's screen showed. Changed: section 6 says so and the late notice is
   shown whenever replay refuses the author's own uncut.
5. The unknown-decision-event rule could swallow known but refused events.
   Changed: section 6 limits it to never-heard-of types and pins both in a test.
6. The hint trigger assumed an upload acknowledgement the client may not expose.
   Changed: section 9 makes finding that signal a build task.

Conceded: one phone cannot play both seats (checked in the reducer and in a test),
so two paired phones are required; the 5 second hold really is the weaker undo;
the push budget (30 a day) is fine for the expected use because nothing depends
on it.

Not changed, with reason: the Android `configChanges` fix stays a hypothesis until
a prebuild and a phone confirm it (the spec says so and gives the fallback).

Revised recommendation: approve with D1 to D10, and treat D2 (the protocol
change) as the one with real cost if wrong: it is reversible before any build
ships a decision, and not after.

## 20. Independent review

One round by an Opus 4.8 reviewer at medium effort (a nested Orca worker, findings
only). It found 8 issues, no blockers, and confirmed the core claims for `uncut`
(no payload, vector or relay change), the older-client behaviour, the solo Surprise me
run, clock-behind, the push limits and the hidden partner cut. All 8 were right and
are fixed in this version. A second round was not needed.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | Section 2 said accept and reject are author checked (false, contradicted 5.3) | Section 2 now says only `cut` and `pick` are author bound |
| 2 | Resume card status lines existed only for blind cut | 4.3 has a full method by phase table; copy keys added in section 16 |
| 3 | In cut and pick with an odd count the holder cannot pass at their own turn | 5.2 and 5.5 say the pass button sits on the holder's wait screen until the first cut |
| 4 | Superseded screen had no id of the rival decision | Section 6 adds a read-side `supersededBy` and `canUncut`, with the fallback when the rival is closed |
| 5 | Push hint on close never satisfied the `waitingOn` test | Section 9 makes close its own hint rule |
| 6 | One open per kind hid the paused card that 7.5 shows | Section 3 and 7.5 now say "one per kind plus any paused ones" and how a paused card leaves |
| 7 | `t-closed` partner mockup leaked template markers | Template fixed and re-rendered |
| 8 | F-017 row mixed two meanings of "read-only copy" | Triage row now keeps them apart |
