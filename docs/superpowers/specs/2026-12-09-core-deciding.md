# Buridan: core decision engine

Date: 2026-12-09. Status: implemented in `core/` by the deciding issue; design
approved by the owner on 2026-12-09, including the added pass rule below.
Implements design section 7.4 on top of the
[core data model](2026-12-09-core-data-model.md).

## Principles

- A decision's state is a pure function of its events. Events are ordered by
  `(hlc, device, counter)` and an event counts only if the state machine
  accepts it from that author at that step; otherwise every phone ignores it.
- Core never reads the clock or randomness. "Now", "today" and a random source
  are passed in. Anything random (the option draw, a Surprise me suggestion) is
  made on one phone and written into its event, so both phones show the same.
- The next picker is derived by replaying completed decisions. It is never
  stored.
- Screens must use `decisionView`, which hides the partner's cut until both
  are in. `DecisionState` holds both cuts and is for core and tests.

## Events

A decision id is the op key of its start event. Types are in the data model's
decision range.

| Type | Event | Payload | Accepted when |
| --- | --- | --- | --- |
| 0x0300 | start | `kind`, `method`, `conditions`, `options` (1 to 10 idea ids as drawn) | well formed; the author is the starter |
| 0x0301 | cut | `d`, `step`, `idea` | blind cut: the open round, once per partner, an option still in; cut and pick: it is that partner's turn at that step |
| 0x0302 | pick | `d`, `idea` | blind cut: the picker chooses among the two left; you choose for us: the partner who did not start |
| 0x0303 | pass | `d` | the picker, before the pick is used (blind cut: before the pick; cut and pick: before any cut), once, and not right after passing last time |
| 0x0304 | swap request | `d` | the partner who does not hold the pick, same window, once, not after a pass |
| 0x0305 | swap accept | `d` | the picker, after a request |
| 0x0306 | suggest | `d`, `idea` | Surprise me, no suggestion pending, option not turned down |
| 0x0307 | accept | `d`, `idea` | the pending suggestion |
| 0x0308 | reject | `d`, `idea` | the pending suggestion; when all are turned down the decision closes as exhausted |
| 0x0309 | close ("Not tonight") | `d` | either partner, while open |

Payloads reject unknown keys. Start events with a method this version cannot
run (knockout, rate, rank) are kept and shown as unsupported until the methods
epic lands.

## Methods

- **Blind cut.** Both cut one option per round, hidden until both are in. 3
  options: different cuts leave the third, nobody decides; the same cut leaves
  two for the picker. More options: rounds repeat until one or two remain. Two
  at the start go straight to the picker; one is decided at once.
- **Cut and pick.** Alternating cuts; the picker makes the last cut. With 3
  options the non-picker cuts first.
- **Surprise me.** One weighted suggestion at a time (both love 3, one loves 2,
  the rest 1), never repeating a turned-down option.
- **You choose for us.** The starter hands the set over; the other partner
  picks.

## Next picker, pass and swap

The first picker is the creating phone. After a decision where a partner made
the final choice, the other partner holds the pick. When nobody chose (cuts
resolved it, Surprise me, closed) it is unchanged. A hand-over counts as the
recipient choosing.

- **Pass:** once per decision, no pass-back. **Added rule (owner, 2026-12-09):**
  after you pass a pick, the next time you hold it you take it, so you cannot
  pass two of your turns in a row. Without this an always-passing partner would
  leave the other making every final choice; with it they still choose at least
  one decision in three.
- **Swap:** the partner without the pick asks, the picker accepts, once per
  decision, never after a pass.
- A decision starts with the pick held by whoever held it at its start, from
  decisions that finished before that start.

## Ending

Either partner can close ("Not tonight"). A decision with no accepted event for
24 hours closes quietly, judged from event times. Two decisions of the same
kind: the one that started first wins while it is open; a later start is
superseded. A decision left open for over a day no longer blocks. Whether a
decision is superseded, and who holds the pick, never depends on when the log
is read: a quiet close always lands 24 hours after the last move, however late
it is noticed.

## A partner clock far ahead (sync protocol 1a rule 7)

A partner op dated more than 24 hours ahead keeps its own hlc but does not move
our clock, so our next ops sort before it. Ruling (root, 2026-12-09, no op
format or data model change):

- Every move and "Not tonight" in `DecisionDrafts` refuses, without ticking the
  clock, when it would sort at or before the decision's latest accepted event,
  and throws `ClockBehindError` with the decision id, the partner whose event
  is ahead and roughly how far. Core has no wording for it; the words and the
  offered way out go to the owner with the decide-screens design.
- `DecisionState.aheadMs` and `DecisionView.aheadMs` give how far the latest
  accepted event is ahead of the `nowMs` it was derived at (0 within the 24 hour
  limit), so the app can label or hide the decision.
- A decision that far ahead is not superseded by a new start, because it starts
  more than 24 hours after it; it stays open and flagged until its time comes,
  and it never blocks a start (ours sort before it). A decision whose start we
  hold is still playable; a partner move more than 24 hours after our last
  accepted move quiet-closes it, as for any gap.
- Known and accepted: the check is conservative. If the partner already made a
  future-dated blind cut, our own cut in that round is refused though it would
  have been accepted. The relay refuses calls from a phone more than 300 s off
  its clock, so this is expected to be rare.

## Drawing options (design 7.4)

`drawOptions` keeps ideas of the kind that fit tonight's conditions and are not
deleted or marked "not for me" by either partner (chores ignore "not for me").
It prefers both-love, then one-love, then the rest; holds back options offered
in the last two decisions of that kind unless too few remain; fills one slot
(when 3 or more options are asked for and the setting is on) with something new
or not done in 60 days, or for chores the most overdue; keeps the two partners'
ideas in balance (author balance is applied before the love tiers, so an
under-represented partner's best idea is taken before a better-loved idea from
the partner who already has more); breaks ties at random. The held-back ideas
are also out of the fresh slot unless too few others remain. When fewer match it says so, and when
none match it names the one condition whose removal frees the most ideas. The
mapping from each kind to energy, time, place and cost is one table in
`core/src/conditions.ts`.

## Not in this issue

Learning from cuts ("hide this?" after three cuts) and the smarter fresh-slot
choice are deferred by the owner to a later issue. Cut events are kept in the
log, so they can be added without a data change.
