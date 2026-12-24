# Ideas screens: add and browse ideas

Date: 2026-12-12. Status: implemented on feat/ideas-screens (PR pending); gate D passed 2026-12-13 (see Owner decisions, 2026-12-13). Roadmap issue: `ideas-screens`
("Add and browse ideas"), app epic. Author: the app epic lead.

Implementation notes. These seams differ from the design as written (the seam table and appendix of
`docs/superpowers/plans/2026-12-15-ideas-screens.md` have the detail):

- Section 4 describes a `model` plus a version number, `mode` of three values and `self { name, slot }`.
  The real `AppSession` has none of those. `app/src/ideas/session.ts` adapts it: its own version bumped
  per notification, `editable` derived from `mode` and `boot`, and an additive `slot()` accessor on the
  session.
- The starter stack's skipped set lives in a separate UI-only database, `buridan-ui.db`, opened through
  `openNamedDb` and keyed by device id (the session offers no local profile store).
- Strings the design does not specify are collected in `COPY.extra` in `app/src/ideas/copy.ts` for the
  owner's review.
- There is no Maestro flow; the end to end flow is the manual script in
  `docs/superpowers/plans/ideas-screens-checks.md`.
- A `lost` boot shows a plain read-only list with a notice until the pairing screens exist.

Original status, kept for the record: Depends on: `data-model` (done), `visual-design` (done),
`smoke-build` (simulator and emulator proof passed, real phones pending). Nothing below was
implemented when this was written; per the owner's 2026-12-12 decision this was design only, ahead of
the smoke build's iPhone result. The owner approved the design on 2026-12-13, including 14.7.

Read with: the product design (`2026-12-09-buridan-design.md`, sections 7.1, 7.2, 7.8, 8.8), the
data model (`2026-12-09-core-data-model.md`), the Stackyard look (`docs/design/README.md`) and the
sync client design (`2026-12-09-sync-client-design.md`). Mockups sit beside this file in
`docs/design/png/stackyard/` (list below).

## 1. Intent

A person opens Buridan for the first time and can put their first idea on the list within a
minute, without an account and without a partner. They can then browse, search, react to and edit
the list. When a partner is paired later (`pairing-screens`), the same screens show one shared
list. The issue also carries the owner's phone checks of the Stackyard look: the first time the
agreed look runs as real native screens on real phones.

The list is the raw material of every later feature. If adding an idea feels like homework, the
list stays empty and the decide screens have nothing to draw from. So the whole issue is tuned
for one thing: the cheapest honest way to capture "we could do this".

## 2. Goals, non-goals, anti-goals

Goals

- Native tab shell (Tonight, Ideas, History) with the Ideas tab fully working.
- Idea list: kind filter, label filter, search, reaction control, "you both love this".
- Add and edit an idea in one form with every required field pre-filled; kind guessed from the
  name.
- Labels: attach, create, rename, remove, filter by.
- Reactions: love, fine, not for me, private, with the one public exception (both love).
- Starter ideas: an optional accept-or-skip stack of 40 ideas, offered quietly: on the empty list
  "Add an idea" is the one primary action and "Browse starter ideas" is the quiet one.
- First launch: name, then straight into a usable list. Empty states that point at the next step.
- Works solo (no partner) and, with no change to the screens, paired.
- Accessible at 200 percent text, with VoiceOver and TalkBack, in light and dark.

Non-goals (other issues own them)

- Tonight and History content (`decide-screens`). This issue ships their tabs with a plain
  placeholder.
- Pairing, scanner, leaving, ended-space handling, the read-only copy screen (`pairing-screens`).
- Share-in from other apps and the widget (post-v0.1 stages in the product design).
- Notifications (`decide-screens` and later).
- Importing from other apps, link previews, photos on ideas.

Anti-goals (what would make this a failure even if it works)

- Homework: any required field the person must think about, any setup before the first idea, any
  nag to fill in more detail.
- Scorekeeping: counts of ideas added per person, streaks, "you have 3 more ideas than Sam".
- Surprise exposure: a partner's reaction visible anywhere except "you both love this".
- A screen that behaves differently solo and paired in ways the person must learn.

## 3. Constraints that shape the design

- Core is pure TypeScript (`core/src`); screens are in `app/`. Screens never touch crypto,
  keys, ciphers or wire layouts (only `core/src/sync` does). All writes go through the core
  `DraftWriter` into either the `SoloWriter` (before pairing) or the `SyncClient` (after).
- Reading partner reactions: screens call `reactionView(state, idea, viewer)` only. They never
  call `reactionsForDrawing`; ESLint already enforces this.
- Ideas have an immutable kind. `ideaCreate(now, kind, fields)` takes the kind;
  `ideaEdit(now, idea, fields)` takes fields only. Fixing a wrong kind means delete and re-add.
- Field set per kind is fixed by `FIELD_SPECS`, `KIND_DEFAULTS` and `fieldAppliesTo`: eat has how,
  cost, cuisine, and (only when how is cook) cook time and cook effort; do has energy, time
  needed, place, cost; watch has format, length, genre; chore has chore effort and time needed;
  every kind has link, notes, time of day, day type. Limits: name 120, notes 2000, link 2048,
  label name 40, 20 labels per idea (`LIMITS`).
- Labels are shared, and they are used by drawing (a drawing can require or exclude a label, for
  example require "Just us" or exclude "Alcohol"). Label changes are last-writer-wins; a label on
  an idea is an add-wins set.
- Native chrome stays native (tabs, toolbars, sheets, menus, dialogs, controls). The Buridan look
  lives on idea cards, decision screens, reveals and empty states (`docs/design/README.md`).
- Expo SDK 58.1.2, React Native 0.88.1, Expo Router 58 with native tabs, New Architecture. Google
  Play from 2027-02-15 needs R8 shrinking, and bitmap memory matters (research 07).
- No new dependency is installed by this design. Section 12 lists what the implementation needs,
  for the owner to approve first.

## 4. What the screens sit on: the app session

Every core port the screens depend on is "implemented in the app epic": `Store` on SQLite, `Keys`
on secure storage, `Random`, `Clock`, `Timer`, the relay `Transport` over HTTP and the
`SyncTransport` over a WebSocket. Neither `ideas-screens` nor `pairing-screens` lists that work in
the roadmap. It is a real piece of work (and credential-grade: it holds device keys), and both
screens issues are blocked without it.

The owner approved an `app-runtime` issue on 2026-12-13, before both screens issues, depending on
`qr-pairing` and `smoke-build`, with the security-grade review. Both designs write against one
narrow seam, the app session, so screens can be built and tested against an in-memory fake while the
runtime is built.

```
AppSession (what screens see)
  model           ModelState, plus a version number that changes on every change
  subscribe(cb)   notify on any change to the model, the status or the notices
  mode            'solo' | 'paired' | 'readonly'      (readonly: left or ended, section 6.8)
  self            { name, slot }                       (slot is the core Slot for reactionView)
  partnerName     string | null
  write(draft)    Promise<WriteOutcome>                (solo writer, then the sync client once paired)
  nowMs()         the clock, for building drafts
  status          sync status and notices (shown by the pairing screens, not here)
```

`write` hides which writer is current and maps the two result types to one:
`ok`, `maybe_saved` (the commit failed and could not be read back), `not_started` (nothing saved,
safe to retry), `invalid_draft`, `payload_too_large`, and `closed` (ops sealed into a space while
the screen was open; the session retries once through the sync client and the screen never sees
it). Screens hold no writer and no store.

The screens use `useSyncExternalStore` over this one store. No state library is added; derived
lists (filtered, searched, sorted) are computed with `useMemo` keyed on the model version.

## 5. Approaches considered

Tab structure. (a) Native tabs Tonight, Ideas, History, with search as the iOS system search tab
and a search field on Android. (b) One screen with a segmented control. (c) A stack with no tabs,
home is Tonight. Chosen: (a). Native tabs are stable in Expo Router 58, give the iOS 26 glass bar
for free, and research 03 section 3 recommends them. The limits are known and acceptable: Android
allows at most 5 tabs (we have 3), every tab mounts eagerly at launch (so Tonight and History
stay cheap), and `FlatList` does not support minimize-on-scroll (we do not use it).

Adding an idea. (a) One form in a sheet (iOS) or full-screen route (Android), name first,
everything else pre-filled, as in the agreed `d-add` mockup. (b) An inline quick-add row at the
top of the list, details later. (c) Both. Chosen: (a). The product design says every required
field is pre-filled, so a one-field form is already one field plus Save, and (b) would add a second
entry path to design, test and explain for no saved effort. Revisit (b) only if phone checks show
the sheet is slow in practice.

Starter ideas. (a) The accept-or-skip stack from the product design. (b) A checklist grouped by
kind with one "Add 12 ideas" button. (c) None for v0.1. Chosen: (a). It matches the design and
the agreed mockup, it reads as "nothing here is a commitment" and each card can be skipped
without scrolling. The cost is up to 40 taps; mitigated by round-robin ordering across kinds (the
first 10 cards cover all four), "Done" at any moment, and the pack being optional. (b) is faster
for a person who wants most of the pack, and is the fallback if phone checks say the stack is
tedious.

State. (a) `useSyncExternalStore` over the app session (chosen), (b) a state library, (c) React
context with `useReducer` mirroring core. (a) adds no dependency and the core model is already the
single source of truth; (b) and (c) would duplicate it.

Reaction picker. (a) A custom popover built from React Native primitives, anchored under the
reaction button, with real menu semantics. (b) Native menus through a package such as
`@react-native-menu/menu` or the Expo Router link menu. (c) An inline three-button row on every
card. Chosen: (a). (b) is the more native look on iOS but is a new dependency or an unstable
Expo Router API; (c) makes every card taller and louder, against the agreed list. (a) lets us fix
the owner's dark-mode nit (the menu needs separation from the card under it) with an explicit
edge and shadow token, and the same component works on both platforms. If phone checks say the
iOS popover feels wrong, swapping in (b) later touches one component.

## 6. Screens

### 6.1 Navigation map

```
Root (Stack)
  Onboarding   first launch only: name, then Ideas
  (tabs)  NativeTabs
     Tonight   placeholder until decide-screens
     Ideas     list; toolbar: add (iOS) / FAB (Android); labels; starter ideas
     History   placeholder until decide-screens
     Search    iOS only, system search tab (role "search")
  idea/new      sheet (iOS) / route (Android)
  idea/[id]     edit, same form
  labels        sheet
  starter       full-screen stack
```

Tonight and History placeholders show the Buri "empty" pose and one line ("Picking arrives in
a later update"). They are code-marked as placeholders and replaced by `decide-screens`. They
exist so the tab bar is the real one on the owner's phones from day one.

Settings and "Us" (the avatars button in the Tonight toolbar in the mockups) belong to
`pairing-screens`, which owns pairing, leaving and the partner's name. This issue ships no
settings screen.

### 6.2 First launch

Mockup: `f-first-launch-*`. The Buri mark, one line of promise, one field (your name, the name your
partner will see), and two actions.

```
 [ Buri ]
 Never argue about what to do again.
 Keep one list of things you both might want to do. Buridan picks fairly when neither of you can.

 What should your partner call you?
 [ Alex_____________ ]
 Only your partner sees this. There is no account.

 [ ->  Start our list ]            primary
 My partner already started one    quiet: goes to the join flow (pairing-screens)
```

"Start our list" saves the name locally and lands on an empty Ideas tab (6.3). It works with no
partner: the person is useful at once (product design 7.8). The field starts empty ("Alex" in the
mockup is sample text, not a default), and Start is disabled until there is at least one
character (trimmed, 40 max).
"My partner already started one" does not ask for a name here; the join flow asks for it after
the scan wording (pairing-screens) so the name is entered once either way. At 200 percent text the
mascot and the second paragraph drop away and the page scrolls with the buttons pinned
(`f-first-launch-ios-light-xl.png`).

### 6.3 Ideas list

Mockups: `e-ideas-*` (existing, agreed), `e-empty-*` (new).

```
 Ideas                                        [ + ]  iOS toolbar plus (glass)
 [ Search ideas ]                                     Android only
 ( All ) ( Eat ) ( Do ) ( Watch ) ( Chore )   ( Labels v )

 +--------------------------------------------------+
 | [kind] Thai takeout                      [heart] |
 |        Order in  $$  Thai                Love it |
 |        (heart) You both love this                |
 +--------------------------------------------------+
 | [kind] Walk to the new bakery            [thumb] |
 |        Out  Low energy  Under 1 hour    Fine    |
 +--------------------------------------------------+
 ...                                         FAB "Add idea" (Android)
```

- Card contents come from `ideaView`: kind icon tile, name (display face), up to three read-only
  chips chosen per kind (eat: how, cost, cuisine; do: place, energy, time; watch: format, length,
  genre; chore: effort, "Last done <month>" from `lastDone`), then label chips if any. Chips that
  would overflow collapse into "+2" which opens the edit sheet.
- "You both love this" is shown only when `reactionView(...).bothLove` is true. No other signal of
  the partner's reaction exists anywhere in the app.
- Partner-added ideas show a small byline "Sam added this" with the partner's avatar shape (square),
  paired only. Own ideas show no byline.
- Order: newest first (by creation HLC), stable. There is no ranking, no "most loved" sort and no
  count of reactions; that would turn the list into a scoreboard.
- Kind chips are a radio group ("All" plus four kinds); selected adds a check mark, not only a
  fill. The Labels chip opens the labels sheet in filter mode (6.7). One kind and any number of
  labels can be combined; labels combine with AND. A "Clear filters" action shows when any filter
  is on.
- Search: iOS uses the system search tab (the glass search button in the tab bar); Android shows a
  Material search bar at the top of the list. Both filter the same list on name, cuisine, genre and
  label names, case and accent insensitive, as the person types. The query is local state only.
- Empty states (never a bare "No data"):
  - Empty list: Buri, "Nothing on the list yet", Add an idea, Browse starter ideas
    (`e-empty-*`).
  - No results for a search or filter: one line naming the filter ("No Watch ideas with the label
    Just us"), and "Clear filters".
  - Loading (the store is still reading): a skeleton of three card outlines, never the empty
    state. The first paint waits for the store read, which is local and short.
- 200 percent text: kind tile hides and the reaction control drops below the title (existing
  `@container` rule in the Stackyard CSS); the list was not rendered at 200 percent in the
  original design, and that gap is part of the phone check (section 11).

### 6.4 Adding and editing an idea

Mockup: `d-add-*` (existing, agreed). This issue implements it and adds three behaviours.

1. Kind guessed from the name. As the person types, `guessKind(name)` (section 8) pre-selects the
   Kind chip and shows "Guessed from the name. Tap to change." Once the person taps a kind chip the
   guess stops for that session of the form. With no match the form keeps the kind of the active
   filter chip, else the kind used last, else Eat.
2. Fields follow the kind. Changing the Kind chip swaps the field group and re-fills defaults from
   `KIND_DEFAULTS` for fields the person has not touched. Cook time and effort appear only when
   How is "Cook at home" (`fieldAppliesTo`).
3. Only the name is required. Save is disabled until the name has non-space text, and shows the
   field-level reason ("Give it a name") on a tap while disabled.

What the form writes. `ideaCreate(now, kind, fields)` with `name` plus every field the person
touched. Untouched pre-filled fields are not sent; they read back through the kind defaults, which
keeps ops small and lets a partner's later edit be the only write to that field. Labels chosen in
the form follow as `labelAdd` ops after the create op. Starter-label ids are `std:*`; custom labels
come from `labelCreate`. Edit sends `ideaEdit` with only the fields whose values changed (the form
diffs against `ideaView`), then `labelAdd` and `labelRemove` for label changes. The kind cannot be
changed on an existing idea (core ruling). To make a wrong guess cheap to fix, the edit form has a
"Change kind" action. It creates a new idea of the chosen kind with the name, link, notes, labels,
the fields that exist in both kinds and the person's own reaction, then deletes the old one, and
says first: "Your partner's reaction does not carry over. They can react again." (Undo restores
the old idea and removes the new one.) It is two ops, not a core change.

Time of day and day type. The agreed mockup puts these in a collapsed "Time of day, day type" row
(default Any). The core ruling is that drawing does not use them. Do not show the
row in v0.1, and the owner decided so (14.1). A field that changes nothing is homework. The data
model keeps both fields, so showing the row later is a screens change only.

Link and notes. Behind one "Add a link or notes" row, collapsed by default. Link is stored as
typed; it is only made tappable when it parses as an http or https URL, and opens in the system
browser. No preview is fetched (no network from the form).

Never lose input. The form keeps its draft in memory when the sheet is dragged down or the app is
backgrounded; on iOS the sheet uses `isModalInPresentation` when the draft is dirty and shows
"Discard this idea?" with "Discard idea" and "Keep editing". Save is guarded against double taps
(disabled the moment it is pressed, until the write result arrives). On `not_started` the form
stays open with "Could not save. Nothing was lost. Try again."; on `maybe_saved` the form closes, the new card shows at once with the caption "Checking that
this saved" and the session reconciles by counter on the next load. If the idea is there, the
caption goes. If it is not, the card is removed and a message reads "Could not confirm that Thai
takeout saved. If it is missing, add it again." with an Add again action that reopens the form
with the same text (the person never silently loses a first idea); `payload_too_large` names the
field to shorten (notes). After Save the form closes and a short
toast "Added Thai takeout" with Undo shows for about 6 seconds. Undo sends `ideaDelete`.

Delete. A destructive action at the bottom of the edit form ("Delete idea"), and a swipe-left
action on list cards on both platforms. It does not ask for confirmation: it sends `ideaDelete` and
shows "Deleted Thai takeout. Undo" (undo sends `ideaRestore`). Every swipe has this button
equivalent, and VoiceOver and TalkBack get custom actions (Edit, Delete, React). Deleted ideas
stay in the model (`ideaView.deleted`) but never show in the list; a "Recently deleted" screen is
out of scope for v0.1.

### 6.5 Reactions

Mockups: `e-ideas-*` and `e-ideas-picker-ios-*`. Each card carries one labelled reaction button
("Love it", "Fine", "Not for me", or "React" when empty), at least 44 by 58 points, never color
alone: distinct glyph and visible label. Tapping opens the popover with Love it, Fine and, except
on chores, Not for me, plus "Clear" when a reaction is set. The popover is one tap deep, closes on
choice, announces the new state, and returns focus to the button.

- Reaction writes are `reactionSet(now, idea, value | null)`. They apply instantly in the UI and
  are reconciled by the write result.
- `not_for_me` is not offered for chores (product design 7.1). If a model already holds a
  `not_for_me` on a chore (an older or foreign op), the button shows it and the popover offers
  Clear, Love it and Fine.
- Privacy: a partner's reaction is never read except through `reactionView.bothLove`. The only
  place it shows is the badge "You both love this", with the heart glyph and text.
- Owner nit carried from the visual design: the dark-mode picker needs separation from the card
  under it. The popover gets a 1 pixel edge in the border token, a lifted surface token and the
  large shadow in light, and a lighter surface plus the edge in dark (checked with
  `docs/design/contrast.mjs`). It is a phone check item.
- The board specimen text "Sam is doing the same" (second owner nit) belongs to the design board,
  not to a screen; it is fixed in the board by `decide-screens` if the board is regenerated.

### 6.6 Starter ideas

Update 2026-12-23: the pack grew to 100 cards with a keep-going prompt shown once; see
`2026-12-23-starter-more-design.md`. The 40 card text below is the original design.

Mockup: `g-starter-*`. A full-screen stack of cards, one at a time, each a real idea (name, kind
icon, chips) with Keep and Skip buttons, and "Back to the last one". Swipe right keeps, swipe left
skips, and both have buttons; reduced motion replaces the fling with a cross-fade.

- Entry: the empty-list state, and a "Starter ideas" item in the Ideas toolbar menu until the pack
  is exhausted. Never forced; first launch does not mention it before the list exists.
- Ordering: round-robin across kinds so the first ten cards touch every kind. A card whose name
  matches an existing idea (case and accent insensitive) is not shown.
- Keep writes `ideaCreate` immediately (a local commit), not at the end, so a kill loses nothing.
  The position and the skipped set are saved in the local profile so reopening resumes.
- "Done" ends the stack at any time and goes to the list with a toast "Added 12 ideas". At the end
  of the pack: "That is all 40. Add your own any time."
- "Back to the last one" undoes the previous Keep (`ideaDelete`) or Skip.
- Fields: every starter idea ships with fields set to typical values (the mockup shows Go out,
  $$$, Japanese). They are ordinary ideas afterwards; nothing marks them as starters.
- Content: 40 ideas (12 eat, 12 do, 8 watch, 8 chore), English, neutral, no brands, authored as
  data in `core/src/starter-ideas.ts` with a unit test that every entry validates against
  `FIELD_SPECS`. The list is in Appendix A; the owner approved it as written (14.2).

### 6.7 Labels

Mockup: `h-labels-*`. A sheet (iOS) or screen (Android) listing every label with its idea count and
a rename button, a "New label" button, and swipe left (or the rename sheet's Remove) to remove.

- Open from the Labels chip in filter mode (tap a label to filter by it; multi-select with check
  marks) and from the edit form's Labels row (tap to attach or detach, "New label" inline).
- Create: `labelCreate(now, name)`, name 1 to 40 characters, trimmed; a name equal to an existing
  label (case insensitive) selects that label instead of making a second one.
- Rename: `labelEdit(now, label, { name })`. Remove: `labelEdit(now, label, { removed: true })`
  after the person sees "Removing a label takes it off every idea, for both of you." with
  "Remove label" and "Keep label". Starter labels (Just us, With friends, Alcohol, No alcohol,
  Outdoors, Date night) can be renamed or removed like any other.
- 20 labels per idea (`LIMITS`): the attach list disables further labels with "An idea can have 20
  labels".
- Labels are visible to both phones and are used by drawing conditions, so the sheet says so in
  one line (shown in the mockup). The filter here is a view filter only.

### 6.8 Read-only mode

When `session.mode` is `readonly` (after leaving or when a space has ended; screens owned by
`pairing-screens`), the list shows the same cards with reaction, add, edit, delete and label
changes hidden and a banner supplied by the pairing screens. The list component takes
`editable: boolean` and a model source, so `pairing-screens` can show the joiner's read-only copy
of their own earlier ideas with the same component, and offer "Copy to shared list" per idea. This
issue builds the component with that seam and a test for `editable={false}`.

## 7. Copy

Plain, sentence case, no em dashes, actions named by outcome. Names are examples.

| Where | Text |
|---|---|
| First launch title | Never argue about what to do again. |
| First launch field | What should your partner call you? / Only your partner sees this. There is no account. |
| Primary / quiet | Start our list / My partner already started one |
| Empty list | Nothing on the list yet. / Add the first thing you could do tonight, or flip through some starter ideas and keep the ones you like. |
| No results | No {kind} ideas{ with the label {label}}. / Clear filters |
| Add title / Save | New idea / Save |
| Name error | Give it a name |
| Kind hint | Guessed from the name. Tap to change. |
| Change kind (edit) | Change kind / Your partner's reaction does not carry over. They can react again. |
| Unconfirmed save | Checking that this saved / Could not confirm that {name} saved. If it is missing, add it again. |
| Added | Added {name}. Undo |
| Deleted | Deleted {name}. Undo |
| Save failed | Could not save. Nothing was lost. Try again. |
| Discard | Discard this idea? / Discard idea / Keep editing |
| Both love | You both love this |
| Reactions | Love it / Fine / Not for me / React / Clear |
| Remove label | Removing a label takes it off every idea, for both of you. / Remove label / Keep label |
| Starter | Keep what sounds good. Skip the rest. Nothing here is a commitment, and you can change any detail after you keep one. |
| Starter end | That is all 40. Add your own any time. |

## 8. `guessKind(name)`

A pure function added to `core` (`core/src/guess-kind.ts`, exported from the index), so the rule
is unit-tested and shared with any later share-in. It is not a model call and never touches the
network.

```
guessKind(name: string): Kind | null
```

Normalise (lower case, strip accents and punctuation, split on spaces). Score each kind by
word-list hits and return the kind with the highest unique score; a tie or zero returns `null`
(the form then falls back as in 6.4). Starting lists, English only and meant to grow from phone
use:

- eat: eat, dinner, lunch, brunch, breakfast, takeout, takeaway, pizza, sushi, ramen, tacos,
  burger, pasta, curry, cook, bake, restaurant, cafe, coffee, bar, bakery, noodles, steak,
  picnic, bbq, dessert, ice cream.
- do: walk, hike, bike, ride, park, beach, museum, gallery, bowling, golf, climb, swim, visit,
  trip, concert, market, festival, board, game, dance, stargazing.
- watch: watch, movie, film, show, series, season, episode, documentary, netflix, stream,
  trailer, anime, sitcom, thriller.
- chore: clean, wash, tidy, vacuum, laundry, declutter, organize, organise, fix, repair, sort,
  mow, mop, dishes, bathroom, oven, bedsheets.

Words belong to one list; "picnic" is a deliberate eat-only word. Tests cover accents, case,
plurals ("tacos"), empty and 120-character names, ties and each list. Because kind is immutable
after saving, the function favours returning `null` over a weak guess.

## 9. Accessibility

- Targets: 44 by 44 points on iOS and 48 by 48 dp on Android for every control, 56 for the
  primary button; the labelled reaction button is at least 44 by 58.
- Text: scales to 200 percent without clipping. Cards reflow (kind tile hides, reaction drops
  under the title); long names wrap and never truncate; chips wrap. The `f-first-launch-*-xl` and
  `g-starter-*-xl` mockups show the large-text layouts; the list and add form at 200 percent are
  checked on the phone.
- Screen readers: each card is one accessible element reading "Thai takeout, Eat, Order in, $$,
  Thai. Your reaction: love it. You both love this." with custom actions Edit, Delete and React.
  Kind chips are a radio group with checked state. Reaction popover items are menu items. Toast
  and result messages are announced without taking focus.
- Color: partner and reaction state are never color alone (glyph, text, avatar shape).
- Motion: card fling and tab transitions honor reduced motion (cross-fade).
- Focus: opening the add sheet focuses the name field; closing returns focus to the toolbar plus
  or the FAB; the popover traps focus until closed.
- Contrast: all tokens come from the agreed palette, already checked by `docs/design/contrast.mjs`;
  any new token (popover edge) is added to that check.

## 10. Android and performance notes

- R8 and shrinking (research 07): the plan adds a release-build smoke test that opens every
  screen and every sheet once with R8 minification and resource shrinking on, so a stripped class
  shows up before Google Play's requirement (2027-02-15) does.
- Bitmap memory: the only raster art is Buri. Ship the SVG (`docs/design/mascot/*.svg`) rendered
  through `react-native-svg`, sized to its view, and free it when the screen unmounts; no PNG
  mascots. Hidden tabs mount eagerly, so Tonight and History placeholders carry no heavy art.
- List: `FlatList` with a stable `keyExtractor` (idea id), `getItemLayout` not assumed (cards vary),
  memoised card rows keyed on the idea's `changed` hlc so one edit re-renders one row. Target 500
  ideas scrolling at full frame rate on a mid-range Android phone, checked on the emulator and the
  owner's phone.
- Startup: first paint waits only for the local store read; fonts load before the splash hides
  (Bricolage Grotesque 700 and Figtree, self-hosted from `docs/design/src/fonts`, SIL OFL).
- GrapheneOS and direct installs give no Android vitals (research 07); the plan's checks are local
  (emulator and a release build on the phone).

## 11. Phone checks (owner)

The owner's checks of the Stackyard look, on their iPhone and Android phone, once the app runs:

1. Light and dark: cards, chips, reaction button and the "You both love this" badge read well and
   match the PNGs in `docs/design/png/stackyard/` (`e-ideas`, `d-add`, `f-first-launch`,
   `g-starter`, `e-empty`, `h-labels`).
2. The iOS 26 glass tab bar and toolbar look right; on iOS 18 the tab bar degrades to the classic
   bar without breaking layout (recorded either way).
3. The reaction popover is clearly separated from the card under it in dark (the nit).
4. 200 percent text on the list, the add form and the starter stack: nothing clips, the primary
   button stays reachable.
5. The add form on the keyboard: name visible, Save reachable, one-handed.
6. The starter stack: 40 cards is acceptable, or the checklist fallback is wanted.
7. Timed task: from a fresh install, add a first idea in under a minute (name, Start, add,
   Save). Time it on both phones. There is no analytics by design, so this and the owner's own use
   over the first weeks (does the list keep growing without nagging) are the measures of the goal.
8. Anything that reads wrong in the words.

## 12. Dependencies for the owner to approve first

Nothing is installed by this design. The implementation needs the following. Versions and facts
were read from the npm registry on 2026-12-12 and are rechecked at install time.

| Package | Version | Licence | Why | Notes |
|---|---|---|---|---|
| expo-sqlite | 58.0.19 | MIT | `Store` for the model, outbox, cursors | native, ships with SDK 58, 31 MB unpacked (mostly native source) |
| expo-secure-store | 58.0.4 | MIT | device keys for `Keys` | Keychain and Android Keystore; runtime issue, credential grade |
| expo-crypto | 58.0.9 | MIT | `getRandomValues` for `Random` and noble | no permissions |
| expo-font | 58.0.12 | MIT | Bricolage Grotesque and Figtree | font files are SIL OFL, self-hosted |
| react-native-svg | 15.16.2 | MIT | Buri and the icons; also the QR renderer in pairing | 3.8 MB unpacked |
| Lucide icons | n/a | ISC | the agreed icon set | vendored subset, approved |
| expo-haptics | 58.0.8 | MIT | light tick on reaction and Keep (optional) | respect the system setting |

The first four and `react-native-svg` are also needed by `pairing-screens` and the runtime; they
are listed once and approved once. Icons: `lucide-react-native` 1.91.0 (ISC) ships every Lucide
icon (35 MB unpacked, about 15,000 files) and relies on bundler tree-shaking; the approved choice is to copy the
roughly 40 Lucide icons the app uses into `app/src/icons/` as small `react-native-svg`
components (the design already vendors them under `docs/design/src/icons`), keeping the ISC notice.
It avoids a large dependency and the R8 and bundle-size question, at the cost of adding an icon by
hand. The owner approved the vendored subset (14.8). Haptics: approved, optional, deferrable.

No camera, no network packages and no state library are needed by this issue.

## 13. Test plan

- Core: `guessKind` unit tests (table driven); `starter-ideas` validates against `FIELD_SPECS`;
  a view helper for the card chips per kind.
- App (Jest, React Native Testing Library, the existing `app/test` setup): the form for each kind
  (defaults, field swapping, only-touched fields sent, name required, double-tap guard, discard
  prompt), the list (filter, search, empty states, both-love badge, never reading partner
  reactions, kind icon and chips), reaction popover (chore has no Not for me, clear, announce),
  labels (create duplicate selects existing, remove copy), starter (round-robin order, dedupe,
  resume, undo), read-only (`editable={false}`). All against an in-memory fake `AppSession`.
- Contract: a test builds real drafts through `DraftWriter`, applies them with `applyOp` from a
  fake session and checks `listIdeas`, `reactionView` and `listLabels` agree with what the screens
  show (the screens are not allowed to compute their own view of the model).
- Accessibility: automated name, role and state assertions; manual VoiceOver and TalkBack pass at
  200 percent text, recorded in the PR.
- End to end: a Maestro flow (add idea, react, filter, starter keep, delete and undo) on the
  simulator and emulator, once the smoke build is green. If Maestro is not approved, the same flow
  is a manual script in the plan.
- Gates for the issue itself (roadmap): D (this design), R (task reviews and a final review), S
  (smoke build passed, phones), M (the owner's phone checks, section 11).

## Owner decisions, 2026-12-13

Gate D passed. The owner decided these items of section 14, each as recommended:

1. (14.1) Time of day and day type are hidden from the add and edit screens (stored, not used by
   drawing).
2. (14.2) The 40-idea starter pack as written in Appendix A, shown as a stack rather than a
   checklist.
3. (14.3) The `app-runtime` issue is approved as a v0.1 issue that this one depends on. It owns the
   SQLite `Store`, secure-storage `Keys`, the relay `Transport` and `SyncTransport`, the
   tombstone-verifying transport and `AppSession`. Its design is `2026-12-13-app-runtime-design.md`.
4. (14.4) Kind is immutable; "Change kind" creates a new idea and deletes the old one.
5. (14.5, 14.6) Newest first only, and the custom reaction popover.
6. (14.8) Dependencies: `expo-sqlite`, `expo-secure-store`, `expo-crypto`, `expo-font`,
   `react-native-svg`, optional `expo-haptics`, and a vendored Lucide subset instead of
   `lucide-react-native`. The approval covers adding them when the build starts; nothing is
   installed before then.

14.7: Tonight and History ship as visible placeholders on the real tab bar (owner, 2026-12-13).

The rest of the design text is approved as part of the design. The build waits for gate S and a
plan.

## 14. Owner decisions and open questions

Each item has the recommendation it was decided on. Items 14.1 to 14.8 are all decided (see
Owner decisions, 2026-12-13); 14.7 was decided the same day.

1. Show time of day and day type in the add form? Recommend no for v0.1 (drawing ignores them).
2. Starter pack: the 40 in Appendix A, and the stack over a checklist. Decided: the stack, with the
   checklist as the fallback after phone checks.
3. An `app-runtime` issue before both screens issues. Decided: a separate issue.
4. Idea kind is immutable (core ruling). Accept for v0.1 with the "Change kind" copy-and-delete
   action (6.4)? Recommend yes. The cost is that the partner's reaction resets on a kind change.
5. Order newest first with no other sort. Recommend yes (anti-scoreboard).
6. Reaction popover as a custom component rather than native menus. Recommend yes for now.
7. Tonight and History ship as visible placeholders on the real tab bar. Decided: yes (owner,
   2026-12-13).
   Known property carried from the product design, for awareness: "You both love this" lets a
   person who loves every idea learn which ideas their partner loves. The design keeps the product
   rule (mutual love is the one public signal) and adds no counts or history of it.
8. Dependencies in section 12, in particular the vendored icon subset over `lucide-react-native`.

## 15. Stress test

**Review: Independent review by a fresh `claude -p --model claude-opus-4-8 --effort medium` session
that saw only this document (pre-mortem and assumptions lenses).** It was not an Agent tool launch
(the owner's model rules block that route for Opus), so there is no agent identifier; the
challenges below are its output, checked by the proposer.

**Proposal in its strongest form.** A native three-tab shell where only Ideas works, so a
first-time solo person names themselves and lands on a usable list, then captures an idea in one
name-first form with every other field pre-filled and the kind guessed. Reads go through the core
model, writes through one seam, and a partner's reactions stay invisible except mutual love.

**Strongest challenges and what changed**

1. `maybe_saved` on the first idea could close the form and leave an empty list, breaking trust in
   the first minute. Fixed in 6.4: the card shows at once with "Checking that this saved", and an
   unconfirmed save gives an "Add again" action with the text kept. Check: force `maybe_saved` in
   the fake session test.
2. Kind is immutable and the guess is conservative, so a wrong or missing guess on the first idea
   costs delete and re-add, which is the homework the anti-goals forbid. Fixed in 6.4 with a
   "Change kind" action (copy and delete, two ops); the partner's reaction resetting is the stated
   cost and was accepted by the owner (14.4). Check: time the wrong-kind correction on the phone.
3. "You both love this" lets someone who loves everything probe their partner's loves. This is the
   product design's own rule, so the screens keep it; the design adds no counts or history, and
   the owner is told in item 7 so the trade is a conscious one.
4. With no analytics and no scoreboard, nothing says whether "first idea in a minute" and "the
   list stays alive" were met. Added a timed task to the phone checks (11.7) and named the
   owner's own use as the measure. Check: do the timed task on both phones.
5. Offering starter cards next to "Add an idea" could swap real ideas for stock ones. Kept, with
   "Add an idea" as the single primary action and starter ideas quiet (the mockup already shows
   this). Check: owner reaction at the phone check; the checklist fallback stays open.

**What holds up.** Solo-first, no-account onboarding; the one pre-filled form; the core model as
single source with `reactionView`-only reads (ESLint-enforced); starter keeps written at once so a
kill loses nothing; vendored icons over a 35 MB package; empty states that name the next step.

**Revised recommendation.** Approved with the fixes above (2026-12-13). The `app-runtime` prerequisite
stays the blocker for building either screens issue.

## Appendix A. Starter pack (40, approved as written)

Eat (12). Name, how, cost, cuisine (cook time and effort shown only when cooked at home).

| Name | How | Cost | Cuisine |
|---|---|---|---|
| Thai takeout | Order in | $$ | Thai |
| Homemade pizza | Cook | $ | Italian (30 to 60 min, some effort) |
| Taco night | Cook | $ | Mexican (under 30 min, low effort) |
| Sushi night | Go out | $$$ | Japanese |
| Burgers and fries | Go out | $$ | American |
| Pasta and a bottle of wine | Cook | $$ | Italian (30 to 60 min, some effort) |
| Breakfast for dinner | Cook | $ | none (under 30 min, low effort) |
| Ramen | Go out | $$ | Japanese |
| Curry takeout | Order in | $$ | Indian |
| Picnic lunch | Cook | $ | none (under 30 min, low effort) |
| Brunch out | Go out | $$ | none |
| Stir fry from what is in the fridge | Cook | $ | none (under 30 min, low effort) |

Do (12). Name, energy, time needed, place, cost.

| Name | Energy | Time | Place | Cost |
|---|---|---|---|---|
| Walk around the neighbourhood | Low | Under 1 hour | Out | Free |
| Hike a local trail | Lots | Half day | Out | Free |
| Mini golf | Some | 1 to 3 hours | Out | $$ |
| Board game night | Low | 1 to 3 hours | Home | Free |
| Bowling | Some | 1 to 3 hours | Out | $$ |
| Visit a museum | Some | 1 to 3 hours | Out | $$ |
| Farmers market | Low | 1 to 3 hours | Out | $ |
| Bike ride | Lots | 1 to 3 hours | Out | Free |
| Puzzle together | Low | 1 to 3 hours | Home | Free |
| Coffee and a long talk | Low | Under 1 hour | Out | $ |
| Stargazing | Low | Under 1 hour | Out | Free |
| Dance in the living room | Some | Under 1 hour | Home | Free |

Watch (8). Name, format, length.

| Name | Format | Length |
|---|---|---|
| A comfort movie we have both seen | Movie | Regular |
| A documentary | Movie | Regular |
| Next episode of whatever we are watching | Show | Short |
| An old classic | Movie | Long |
| A comedy special | Show | Regular |
| An animated movie | Movie | Regular |
| A thriller | Movie | Regular |
| A show neither of us has tried | Show | Regular |

Chore (8). Name, effort, time needed.

| Name | Effort | Time |
|---|---|---|
| Tidy the entryway | Light | Under 1 hour |
| Declutter one drawer | Light | Under 1 hour |
| Change the bedsheets | Light | Under 1 hour |
| Wash the car | Medium | 1 to 3 hours |
| Clean the bathroom | Medium | 1 to 3 hours |
| Sort the pantry | Medium | 1 to 3 hours |
| Vacuum the whole place | Medium | 1 to 3 hours |
| Clean the oven | Heavy | 1 to 3 hours |

## Appendix B. Mockups (in `docs/design/png/stackyard/`)

Rendered from `docs/design/src/screens/*.html` with `docs/design/render.mjs --screens ...`, iPhone
and Android, light and dark. Existing and agreed: `e-ideas-*`, `d-add-*`. New for this design:

| File prefix | Screen | Notes |
|---|---|---|
| `f-first-launch-*` | First launch | plus `-xl` (200 percent text, iPhone light) |
| `g-starter-*` | Starter ideas stack | plus `-xl` |
| `e-empty-*` | Empty Ideas list | |
| `h-labels-*` | Labels sheet | |

Not mocked (described in the text, judged low risk): the discard prompt, the toast, the no-results
state, the Tonight and History placeholders. The mockups are HTML approximations of native chrome,
as in the agreed set; the real tab bar, toolbars and sheets are native and are checked on the
phone. `convert` (ImageMagick) was not installed when these were rendered, so the PNGs are
unreduced.
