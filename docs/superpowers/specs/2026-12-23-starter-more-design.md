# More starter ideas, with a keep-going prompt

Status: approved by the owner (2026-12-23) with one change to the cadence, recorded in section 5.
Phase 1 of issue `starter-more` was the card list and the prompt design; phase 2 builds it.

Builds on `2026-12-12-ideas-screens-design.md` (section 6.6 and Appendix A). Where this page and
that one disagree about the starter pack, this page wins once approved.

## Owner decision (2026-12-23)

After swiping the 40 card stack the owner said the stack is fine, but wants more cards, and a
question partway through: keep going, or stop, with a reminder that starter ideas can be reopened
any time. Agreed shape: about 100 cards, about 25 per kind, and a prompt after 20 cards (the owner later narrowed it to once only, see section 5).

## What exists today

- `core/src/starter-ideas.ts` holds `STARTER_IDEAS`: 40 entries (12 eat, 12 do, 8 watch, 8 chore),
  each `{ key, kind, fields }`. `key` is a slug of the name and is what the skipped set stores.
- `app/src/ideas/starter-model.ts` orders them round robin over the kinds (Eat, Do, Watch, Chore),
  each kind in its authored order, and hides a card whose name matches an existing idea or whose key
  is skipped. Progress is `decided + 1` of the total.
- `use-starter-stack.ts` owns the skipped set, the undo history of the visit and the write guard.
  `StarterStack.tsx` draws the card and the end of the pack. `starter.tsx` owns Done.
- The skipped set is a plain set of keys in `buridan-ui.db`. It has no size limit, so 100 keys is
  fine. Nothing else stores starter state.

## 1. The card list

100 cards, exactly 25 per kind. Because the stack is round robin over the kinds, each kind runs
out on the same card, so the end of the pack still touches every kind and the last cards are not a
run of one kind.

### Ordering rule

Within each kind the table order is the authored order, and round robin takes one from each kind in
turn. So cards 1 to 20 of the stack are the first five of each kind, and they are the broadest
crowd pleasers: familiar, cheap or free, doable tonight, no special gear. Later cards get more
specific (a skill, a venue, a bigger commitment, a heavier chore). Many people stop at the first
prompt, so the first five of every kind carry the weight.

### Existing 40: all kept, reordered

No existing card is dropped. They were approved as written (decision 14.2) and none is weak enough
to cut. Two reasons they move: the five that lead each kind change so the first 20 are the broadest,
and `Hike a local trail` (lots of energy, half a day) and `Clean the oven` (heavy) move later.
`key`s do not change, so skipped sets and kept ideas written by the 40 card build keep working.
People who finished the old 40 will see the 60 new cards, and the Ideas screen "Starter ideas" action
returns for them (it shows while any card is still undecided).

### Field rules

Every card is a create draft valid against `FIELD_SPECS` (the existing core test enforces it).
Only cooked eat cards carry cook time and effort. A cuisine of "none" is left out. Names use plain
letters and spaces only (no apostrophes, hyphens or digits), no brand names, unique ignoring case.
Cost, effort, time and place are varied on purpose, so a stack of picks does not all feel the same.

Display values below are the labels people see. Stored values are the `FIELD_SPECS` enums
(`order_in`, `go_out`, `under_30`, `30_to_60`, `over_60`, `under_1h`, `1_to_3h`, `half_day`,
`all_day`, and so on).

### Eat (25): how, cost, cuisine, cook time and effort (cooked only)

| # | Name | Fields | New |
|---|---|---|---|
| 1 | Thai takeout | Order in, $$, Thai | |
| 2 | Homemade pizza | Cook, $, Italian, 30 to 60 min, some effort | |
| 3 | Sushi night | Go out, $$$, Japanese | |
| 4 | Taco night | Cook, $, Mexican, under 30 min, low effort | |
| 5 | Burgers and fries | Go out, $$, American | |
| 6 | Pasta and a bottle of wine | Cook, $$, Italian, 30 to 60 min, some effort | |
| 7 | Brunch out | Go out, $$ | |
| 8 | Ramen | Go out, $$, Japanese | |
| 9 | Breakfast for dinner | Cook, $, under 30 min, low effort | |
| 10 | Curry takeout | Order in, $$, Indian | |
| 11 | Picnic lunch | Cook, $, under 30 min, low effort | |
| 12 | Grilled cheese and tomato soup | Cook, $, under 30 min, low effort | yes |
| 13 | Dim sum | Go out, $$, Chinese | yes |
| 14 | Falafel wraps | Order in, $, Middle Eastern | yes |
| 15 | Sheet pan dinner | Cook, $, 30 to 60 min, low effort | yes |
| 16 | Pho | Go out, $, Vietnamese | yes |
| 17 | Cheese board dinner | Cook, $$, under 30 min, low effort | yes |
| 18 | Bake something sweet together | Cook, $, 30 to 60 min, some effort | yes |
| 19 | Greek takeout | Order in, $$, Greek | yes |
| 20 | Korean barbecue | Go out, $$$, Korean | yes |
| 21 | Stir fry from what is in the fridge | Cook, $, under 30 min, low effort | |
| 22 | Slow cooker chili | Cook, $, over 60 min, low effort | yes |
| 23 | Bakery run and coffee | Go out, $ | yes |
| 24 | Dumplings from scratch | Cook, $, Chinese, over 60 min, lots of effort | yes |
| 25 | Fancy steak dinner at home | Cook, $$$, 30 to 60 min, lots of effort | yes |

### Do (25): energy, time needed, place, cost

| # | Name | Fields | New |
|---|---|---|---|
| 1 | Walk around the neighbourhood | Low, under 1 hour, out, free | |
| 2 | Board game night | Low, 1 to 3 hours, home, free | |
| 3 | Coffee and a long talk | Low, under 1 hour, out, $ | |
| 4 | Mini golf | Some, 1 to 3 hours, out, $$ | |
| 5 | Visit a museum | Some, 1 to 3 hours, out, $$ | |
| 6 | Hike a local trail | Lots, half day, out, free | |
| 7 | Bowling | Some, 1 to 3 hours, out, $$ | |
| 8 | Farmers market | Low, 1 to 3 hours, out, $ | |
| 9 | Puzzle together | Low, 1 to 3 hours, home, free | |
| 10 | Bike ride | Lots, 1 to 3 hours, out, free | |
| 11 | Dance in the living room | Some, under 1 hour, home, free | |
| 12 | Stargazing | Low, under 1 hour, out, free | |
| 13 | Browse a bookshop | Low, under 1 hour, out, free | yes |
| 14 | Go for a drive with no destination | Low, 1 to 3 hours, out, $ | yes |
| 15 | Arcade night | Some, 1 to 3 hours, out, $$ | yes |
| 16 | Day at the beach or lake | Some, half day, out, $ | yes |
| 17 | Plan a trip together | Low, under 1 hour, home, free | yes |
| 18 | Live music night | Some, 1 to 3 hours, out, $$ | yes |
| 19 | Karaoke | Some, 1 to 3 hours, out, $$ | yes |
| 20 | Play a video game together | Low, 1 to 3 hours, home, free | yes |
| 21 | Thrift store trip | Some, 1 to 3 hours, out, $ | yes |
| 22 | Ice skating | Some, 1 to 3 hours, out, $$ | yes |
| 23 | Pottery or painting class | Some, 1 to 3 hours, out, $$$ | yes |
| 24 | Climbing gym | Lots, 1 to 3 hours, out, $$ | yes |
| 25 | Day trip somewhere new | Some, all day, out, $$ | yes |

### Watch (25): format, length, genre (where it helps)

| # | Name | Fields | New |
|---|---|---|---|
| 1 | A comfort movie we have both seen | Movie, regular | |
| 2 | Next episode of whatever we are watching | Show, short | |
| 3 | A comedy special | Show, regular | |
| 4 | A show neither of us has tried | Show, regular | |
| 5 | An animated movie | Movie, regular | |
| 6 | A romantic comedy | Movie, regular, genre Romance | yes |
| 7 | A thriller | Movie, regular | |
| 8 | A documentary | Movie, regular | |
| 9 | A cooking competition show | Show, regular, genre Reality | yes |
| 10 | A heist movie | Movie, regular, genre Crime | yes |
| 11 | A sitcom marathon | Show, short, genre Comedy | yes |
| 12 | A mystery | Movie, regular, genre Mystery | yes |
| 13 | A musical | Movie, long, genre Musical | yes |
| 14 | A sci fi movie | Movie, regular, genre Sci fi | yes |
| 15 | A nature series | Show, short, genre Documentary | yes |
| 16 | A true crime series | Show, regular, genre True crime | yes |
| 17 | A movie based on a true story | Movie, regular | yes |
| 18 | A mini series we can finish this week | Show, regular | yes |
| 19 | An old classic | Movie, long | |
| 20 | A scary movie | Movie, regular, genre Horror | yes |
| 21 | A movie from the year we met | Movie, regular | yes |
| 22 | A movie in another language | Movie, regular | yes |
| 23 | A concert film | Movie, regular, genre Music | yes |
| 24 | A big game or match | Show, long, genre Sports | yes |
| 25 | A fantasy epic | Movie, long, genre Fantasy | yes |

### Chore (25): effort, time needed

| # | Name | Fields | New |
|---|---|---|---|
| 1 | Tidy the entryway | Light, under 1 hour | |
| 2 | Change the bedsheets | Light, under 1 hour | |
| 3 | Declutter one drawer | Light, under 1 hour | |
| 4 | Wipe down the kitchen | Light, under 1 hour | yes |
| 5 | Plan the meals for the week together | Light, under 1 hour | yes |
| 6 | Wash the car | Medium, 1 to 3 hours | |
| 7 | Clean the bathroom | Medium, 1 to 3 hours | |
| 8 | Fold and put away the laundry | Light, under 1 hour | yes |
| 9 | Water the plants | Light, under 1 hour | yes |
| 10 | Sort the pantry | Medium, 1 to 3 hours | |
| 11 | Grocery run | Medium, 1 to 3 hours | yes |
| 12 | Tackle the dish pile together | Light, under 1 hour | yes |
| 13 | Vacuum the whole place | Medium, 1 to 3 hours | |
| 14 | Meal prep for the week | Medium, 1 to 3 hours | yes |
| 15 | Dust the shelves | Light, under 1 hour | yes |
| 16 | Clean out the fridge | Medium, under 1 hour | yes |
| 17 | Mop the floors | Medium, 1 to 3 hours | yes |
| 18 | Clean the windows | Medium, 1 to 3 hours | yes |
| 19 | Sort the paperwork and bills | Medium, 1 to 3 hours | yes |
| 20 | Tidy the balcony or garden | Medium, 1 to 3 hours | yes |
| 21 | Donate old clothes | Medium, 1 to 3 hours | yes |
| 22 | Organize the closet | Heavy, half day | yes |
| 23 | Clean the oven | Heavy, 1 to 3 hours | |
| 24 | Deep clean the kitchen | Heavy, half day | yes |
| 25 | Clear out the garage or storage | Heavy, half day | yes |

The first 20 of the stack, in round robin order, are: Thai takeout, Walk around the neighbourhood,
A comfort movie we have both seen, Tidy the entryway, Homemade pizza, Board game night, Next episode
of whatever we are watching, Change the bedsheets, Sushi night, Coffee and a long talk, A comedy
special, Declutter one drawer, Taco night, Mini golf, A show neither of us has tried, Wipe down the
kitchen, Burgers and fries, Visit a museum, An animated movie, Plan the meals for the week together.

Known soft spots for the owner to cut or swap: the chores are the weakest kind to flip through
(the lead five are chosen to be quick wins), and a few new ones are generic (Grocery run, Water the
plants, Tackle the dish pile together). Easy to swap for anything the owner prefers.

## 2. The keep-going prompt

### Where it appears

A card shaped interstitial inside the stack, not a sheet. The starter screen is already a sheet, so
a sheet on a sheet is awkward on both platforms, and a card in the same place keeps the screen calm:
the person sees one thing at a time, in the spot they have been looking at. It uses the same `Card`
component and the same Buri art as the end of the pack, so no new visual language.

### When it appears

Once, ever, on this phone. After the 20th decision of a visit (a Keep or a Skip each count as one; a
Back that undoes one takes it off) the stack shows the interstitial instead of the next card. It is
never shown again after that, in this visit or any later one, so people learn they can come back and
are not nagged. It never appears when no card is left (the end screen shows instead), and never while
loading.

The decision count is per visit, so the prompt is not tied to how many cards earlier visits decided
or how many were hidden because an idea of that name already exists.

That it was shown is saved on this phone in the UI only database `buridan-ui.db` (table
`starter_prompt`, one row per device id, like the skipped set). It is not synced data and not part of
the data model. The row is written when the prompt first appears. If the database cannot be used the
flag lives in memory for the run, like the skipped set. A wiped copy (new device id) starts clean.
Back from the interstitial undoes the 20th decision and closes it; deciding again does not bring it
back.

### Copy (all in `COPY.extra`, none in a component)

| Where | Text |
|---|---|
| Card title (heading) | Keep going? |
| Card body | You can come back to starter ideas any time from the Ideas screen. |
| Primary button | Keep going |
| Secondary button | Done for now |
| Count line while the prompt shows | `{decided} of {total} done · {kept} kept` |
| Screen reader announcement on appearing | Keep going? You can come back to starter ideas any time from the Ideas screen. |
| End of pack | That is all {total}. Add your own any time. |

The card body and title are the owner's wording. "Keep going" and "Keep" as button labels sit
close together, so the prompt's primary button is the only one on screen when it appears and the
Keep and Skip buttons are not drawn (see below), which removes the clash.

### Actions

- **Keep going** (primary, 56 point minimum): dismisses the interstitial and shows the next card.
  Writes nothing.
- **Done for now** (secondary): the same as Done in the existing stack. Reports "Added N ideas"
  once if anything was kept this visit, then goes back. Nothing is marked, nothing is lost: every
  Keep was already saved when it happened and every skip is already in the skipped set. Reopening
  Starter ideas resumes at the next undecided card.
- **Back to the last one** (quiet, as now): stays available and undoes the 20th decision, which
  closes the interstitial and brings that card back. This keeps undo uniform.
- **iOS header Done** and **system back or swipe down**: unchanged, and they end the visit the same
  way Done for now does. The footer on both platforms is Keep going, Done for now and Back to the
  last one; Android's separate quiet Done button is not drawn while the prompt shows, because Done
  for now replaces it.
- Swipe: the card is not swipeable while the interstitial shows (a swipe has no keep or skip meaning
  here). The Keep and Skip buttons are not drawn.
- Read-only mode (a copy that is read-only): Keep is off but Skip still works today, so the cadence
  counts skips and the prompt appears the same way. Keep going and Done for now work as normal.

### Count line

The line keeps its place under the intro. `Idea N of 100 · K kept` shows on cards: N is the card now
showing counted over the whole pack (decided plus one, where decided includes earlier visits and
cards hidden because an idea of that name exists). While the prompt shows there is no card N, so
the line reads `20 of 100 done · K kept` with the real decided count, and goes back to
`Idea 21 of 100` when the person continues. The total is the pack length (100), no longer a literal
`40`. The accessibility label of a card, `Card N of 100`, follows the same total.

### 200 percent text and the two platforms

- The footer is pinned and already stacks full width buttons in a column, so "Keep going", "Done for
  now" and "Back to the last one" never share a row at large text. Labels wrap instead of clipping.
- The interstitial card hides the Buri art at large text (like the kind tile on a card), shows the
  title at the `title` variant and wraps the body. The card scrolls with the screen like any card.
- iOS: Done stays a header item; the footer has Keep going (primary), Done for now (secondary),
  Back to the last one. Android: same footer, no extra quiet Done.
- Reduced motion: the interstitial arrives with the same cross fade as a card. Otherwise it slides
  in as a card does. No new animation.
- Screen readers: the interstitial is one accessible element with the title as a header. It is
  announced when it appears, and focus moves to it.

## 3. Changes this implies (for phase 2)

- `core/src/starter-ideas.ts`: the 100 cards, authored order as in the tables. Header comment says
  100. `core/test/starter-ideas.test.ts`: counts become 25 each; the file stays in kind blocks (eat, do, watch, chore), each block in the
  table order, so the kind-block ordering test stays with new counts and ends; the unique, valid-draft and cook field tests stay.
- `app/src/ideas/starter-model.ts`: remove the `40` literals (`TOTAL`, return type), add a pure
  `shouldPrompt(decisions, shown, remaining)` and `PROMPT_AFTER = 20`. `orderStarter` is unchanged.
- `app/src/ideas/use-starter-stack.ts`: a visit counter and the persisted shown flag, a `prompt`
  field on the model (`{ kind: 'card' | 'prompt' | 'end' }` or a boolean), and `continueStarter()`.
  Keep, Skip and Back are ignored while the prompt shows, except Back.
- `app/src/ideas/components/StarterStack.tsx`: the interstitial body and the footer variant.
  `app/src/app/starter.tsx` passes Done for now through the same `done` handler.
- `app/src/ideas/prompt-store.ts` (new) and `starter-skipped.ts`: the shown flag in `buridan-ui.db`, with a
  memory fallback, same shape as the skipped store.
- `app/src/ideas/copy.ts`: the copy above; `starter.end` becomes a function of the total.
- Tests to change: `app/test/ideas/starter-model.test.ts` (40 becomes 100, add cadence tests),
  `app/test/ideas/copy.test.ts`, `app/test/screens/starter.test.tsx`,
  `app/test/a11y/screens.test.tsx`, `core/test/starter-ideas.test.ts`. New: the cadence table,
  the interstitial, Back from the prompt, 200 percent, and a skipped set of 100 keys through
  `skipped-store`.
- Docs: the 2026-12-12 spec section 6.6 and Appendix A get a one line pointer to this page. The
  `AGENTS.md` ideas screens bullet needs no change.
- Phone and simulator checks (root runs them): the first prompt after 20 cards, Keep going, Done for
  now and reopening, Back from the prompt, and that it never shows twice, 200 percent text on both platforms, a full pass to
  the end screen. Rows go into `docs/superpowers/plans/ideas-screens-checks.md`.

## 4. Risks and what I checked

- Existing users who finished the 40 see 60 new cards and the Ideas screen entry returns. That is
  the intended result of the owner's request, but it is a visible change to people who thought they
  were done. The Ideas screen entry is already quiet.
- Pack ordering changes. Keys are stable, so every skip or keep from the 40 build still hides its
  card. A person mid stack sees the remaining cards in the new order.
- 100 skipped keys is well inside what the UI database holds, and `remainingCards` is a linear
  filter over 100 items on each snapshot, which is negligible.
- The prompt counts both Keep and Skip, so a person who skips fast sees it after 20 swipes and a
  person who keeps everything sees it after 20 saves. A person who never reaches 20 decisions in one
  visit never sees it, which is acceptable: they have already come back.

## 5. Owner decisions (2026-12-23)

1. The card list is approved as written: 100 cards, 25 per kind, the order in the tables.
2. The prompt is an interstitial card inside the stack, not a sheet.
3. "Done for now" behaves exactly like Done, including the "Added N ideas" toast.
4. Cadence changed from the draft: the prompt is shown once only, after the first 20 decisions, so
   people learn they can come back any time. It never appears again. That it was shown is persisted
   on this phone (not synced).
