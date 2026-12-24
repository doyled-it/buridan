# Buridan visual design: agree the look

Date: 2026-12-09. Status: **direction A (Stackyard) chosen by the owner; final mockups pending a check on real phones.** Mockups only, no app code.
Design behaviour comes from [the design spec](../superpowers/specs/2026-12-09-buridan-design.md)
(sections 1, 5, 7, 8.1, 8.8, 8.9); nothing here changes it. Process: the owner's `interface-craft`
skill (plan, review against generic tells, build, critique, independent review). Review rounds 1 and 2 are
recorded at the end of the Critique section.

**Chosen: direction A, Stackyard.** Three directions are on one-page boards below; only A has
all the screens, on iPhone and Android, light and dark.

## Owner decisions (2026-12-09)

- **The look is A, Stackyard.** B (Meadow Line) and C (Barn Door) stay in this folder as the record of
  alternatives not chosen.
- **The cut is one tap that commits, with an inline Undo until the partner is in. There is no lock-in
  step.** The lock-in variant (`b-cut-lockin-ios-light`) is rejected; its PNG and template were deleted.
- **"Later" leaves the decision open and it closes itself after 24 hours with no moves** (design 7.4).
  **"Not tonight" ends it.** Both stay.
- **Hand-off copy** ("Pass the phone to Sam.", "I am Sam") stays as drawn, but has not yet been asked of the
  owner.
- **Brand.** The code is AGPL-3.0. The name "Buridan" and the donkey mascot artwork are the owner's project
  brand and are not licensed with the code. See [mascot/README.md](mascot/README.md) and the root NOTICE. A
  trademark search is planned before launch.

## The brief, grounded

- **Subject.** A couple who both say "I don't know, what do you want?" keep a shared list of ideas
  (eat, do, watch, chore) and narrow it to one choice in under a minute. Default method: the blind
  cut, where both secretly cross off one option.
- **Use.** Daily-ish, one-handed, often in the evening, sometimes with the phone passed between
  partners. That pushes the design toward big targets, a first-class dark mode, and screens that say
  one thing at a time.
- **Tone.** Warm, a little wry, never a scoreboard, never homework, never nagging. The donkey that
  starved between two equal haystacks is the joke; the product gets it eating.
- **Native look rule (spec 8.1).** Each platform keeps its own tab bar, toolbars, sheets, menus and
  controls. Buridan's look applies to idea cards, decision screens, reveals and empty states.

**Honesty about the chrome.** Everything outside the content (status bar, iOS glass nav and tab bar,
Android top app bar and navigation bar, gesture handles, the iOS sheet, the keyboards) is a hand-built
**approximation** of native chrome in HTML and CSS. Inter stands in for San Francisco, Roboto for the
Android system font, the glass is a CSS blur and the keyboards are simplified. Real Liquid Glass,
Material 3 and system keyboards will look different, which is intended: we do not restyle them.
Android chrome is tinted from the brand seed; iOS chrome stays monochrome.

## Recommended direction: Stackyard

### Plan

**Palette** (OKLCH). Tokens live in `src/tokens/stackyard*.css`; components read semantic tokens
only. Review round 1 moved the look off the lilac default: the canvas is near-neutral (chroma 0.006),
the ink is a blue (hue 262, lower chroma), and **Hay is the selection colour in both modes**.

| Name | Role | Light | Dark |
| --- | --- | --- | --- |
| Mist | Canvas (`--bg`) | oklch(0.968 0.006 265) | oklch(0.185 0.02 262) |
| Card | Cards and fields (`--surface`) | oklch(0.997 0.003 265) | oklch(0.23 0.025 262) |
| Dusk | Text (`--ink`); primary button in light | text oklch(0.25 0.05 262), button oklch(0.33 0.09 262) | text oklch(0.945 0.01 262) |
| Hay | Selection, reveal in light, badges, primary button in dark | oklch(0.86 0.155 90) | oklch(0.84 0.15 90) |
| Rope | The straw strike (`--cut`) | oklch(0.52 0.16 45) | oklch(0.66 0.19 38), a redder ochre so it never reads as the gold button |
| Moss | Partner avatar, "done" | oklch(0.5 0.11 155) | oklch(0.8 0.12 155) |

Explicit tokens, never computed by mixing (mixing hay into blue in OKLCH wanders through plum and
orange, which was a bug twice): `--chip-sel` (light oklch(0.92 0.09 92), dark oklch(0.42 0.08 90)),
`--cut-bg`, `--nav-pill`, and the reveal set (`--reveal-bg`, `--on-reveal`, `--reveal-title`,
`--reveal-chip`). In dark the reveal is an indigo card with a gold title, so the primary button is the
only gold slab on the result screen. Other neutrals are tinted toward the blue hue: muted text
`--ink2`, chip fill `--surface2`, hairline `--line`, control outline `--edge`. Dark is a designed
surface ladder (L 0.185, 0.23, 0.285), not an inversion: the primary button turns from ink blue to
hay gold and shadows become a hairline.

**Type.** Display: **Bricolage Grotesque** 700, tracking -0.02em, for headings, card titles, the
pointer and avatars. Body: **Figtree**. Scale in px (ratio about 1.2): 13, 15, 17 (body, line 1.45),
20, 24, 32, 44; headings line 1.15. All sizes are `calc(Npx * var(--fs))` so a text-scale setting
multiplies the scale. System chrome uses the system face (stand-ins above).

**Spacing, radius, elevation.** 4 px base: 4, 8, 12, 16, 24, 32, 48. Radius hierarchy: chip 8
(Android) or full (iOS), tiles and fields 12, cards 22, reveal 26, sheet 28 to 38, buttons and
avatars full (the partner avatar is a 12 px rounded square). Elevation: resting (soft shadow in
light, hairline in dark), raised and overlay (system glass and sheets).

**Touch targets.** Every control is at least `--hit`: 44 pt on iOS, 48 dp on Android (set per platform
in `src/tokens/base.css`). Primary button 56. Reaction control 58 by 76.

**The one memorable element: the straw strike.** Cutting an option is drawn as a hand-made stroke
of rope-coloured straw across the option's own name. It is generated per text run
(`src/strikes.mjs`): a tapered main stroke plus a thinner second pass, with a slight slope and wobble
seeded from the idea's name so no two look alike, sitting at mid x-height and repeating on every
wrapped line of the name. It appears on the blind-cut card and on the result beside each cut (with who
cut it), and Rope appears nowhere else. Struck text is muted and the card tinted, so a cut is never
colour alone. B and C have their own cutting marks (see below).

**Mascot: "Buri", a donkey in profile between two haystacks.** Redrawn in review round 1 after the
front-view version read as a rabbit. Now: a long face with a dark nose on a pale muzzle, long ears (one
forward, one back), a stiff mane along the neck, a rope tail, hooves. Drawn only from ellipses and a
few paths (`src/mascot.mjs`), no tracing. Style per direction is a token swap (flat fill, monoline,
sticker). Poses: **deciding** (head up, eye looking at the left stack, the far ear flicked toward the
right one), **result** (facing the right stack, head down, eyes closed, a straw in its mouth, the left
stack gone), **empty** (head low, ears flat, haystacks as dotted outlines because there are no ideas
yet). The **mark** for the app icon is a separate simplified drawing (one big head, no eye ring or
nostril, two small mounds), not a scaled copy. Smallest size at which I could tell it is a donkey, looking at
the render: **32 px** (long face, ear and pale muzzle show). At 20 px it is a head-shaped light
shape with an ear on a blue tile; do not rely on it below 32 px. Where it shows: result, empty
states, the waiting and start screens (small, filling spare space), the icon. Never on errors or loading.

**Iconography.** Lucide (ISC license), 2 px stroke, `currentColor`: utensils-crossed (eat),
footprints (do), clapperboard (watch), brush-cleaning (chore), package, cooking-pot and map-pin
(order in, cook at home, go out), scissors (cut), undo-2 (undo), eye-off (hidden), heart (love),
thumbs-up (fine), ban (not for me), smile-plus (react), check (selected, and nothing else),
calendar-check (we did it). Each reaction has its own glyph and a visible label. No emoji.

**Motion (described, mockups are static).** Press 120 ms; the strike draws left to right in 250 ms
ease-out; the reveal rises 300 ms with a light haptic. Under reduced motion every duration token
collapses and the strike and reveal become a 150 ms crossfade (spec 8.8).

### Layouts (ASCII, left aligned)

```
(a) Start                       (b) Blind cut, tap Cut              (c) Result
+----------------------+       +----------------------+       +----------------------+
| Tonight    [A S] [+] |       | [<Later] Blind [Not t]|      | [x] Result           |
| (A) Next pick: you   |       | (A) Alex, cross off  |       |   (donkey eating)    |
|              Pass it |       |     one.             |       | +------------------+ |
| What are we deciding?|       | [pkg] Thai takeout   |       | | You cut different| |
| [Eat][Do][Watch][Chore]      | [pot] ~~Mushroom~~ [Undo]    | | Thai takeout     | |
| (v Weeknight in) (Sat)|      | [pin] Ramen          |       | +------------------+ |
| Conditions Low energy|       | eye-off Hidden until |       | (A) ~~Risotto~~ you  |
| Method     Blind cut |       |  Sam is in.          |       | (S) ~~Ramen~~   Sam  |
|     (donkey)         |       |     (donkey)         |       | [ We did it         ]|
| [ Start blind cut   ]|       +----------------------+       |   Open the menu      |
| Tonight Ideas History|                                       +----------------------+
+----------------------+
```

States designed: default, selected (check plus Hay), cut with inline Undo, waiting (neutral, nothing
cut is shown), hand-off, empty (mascot), result, large text.

### Key flows

1. **Start.** Home shows the pointer ("Next pick: you", "Pass it") and one question. Eat and
   Weeknight in are preselected, so it is one or two taps to "Start blind cut".
2. **Blind cut.** The heading names whose turn it is ("Alex, cross off one." with Alex's avatar).
   Before cutting, each option has its own named **Cut** button (`b-cut`). Tapping it commits at once and shows the strike with an inline **Undo** until Sam is in (`b-cut-after`); there
   is no confirm step in the main flow (undo over confirm). The screen then collapses to a neutral
   "Your cut is in. Hidden until Sam is in." with "Undo my cut"; the struck cut is not shown again.
3. **One phone, passed.** After a cut, a hand-off screen says "Pass the phone to Sam." in large type
   with Sam's avatar and nothing of Alex's answer, and one button, "I am Sam". Sam's own turn then uses
   the same cut screen with "Sam, cross off one."
4. **Leaving.** The leading control is **Later** (back arrow on Android): it leaves the decision open
   and returns to Tonight. **Not tonight** is the only control that ends it (spec 7.4, plus the
   24-hour quiet close). X is used only on the result, where nothing is left open.
5. **Result.** Different cuts: the remaining option is the answer and the screen says nobody had to
   choose. "We did it" records it (spec 7.4, "After choosing"). Cuts show who made them by avatar and name.
6. **Rejected:** an explicit "Lock in my cut" step. The owner chose the one-tap cut with inline Undo
   (see Owner decisions). Its mockup was deleted.
7. **Pointer states.** "Next pick: you" with "Pass it" is on the start screen. When it is Sam's pick
   the card shows "I'd really like to choose tonight" (spec 7.4 swap request), drawn as
   `a-start-partner-ios-*.png` and on the boards.

## Three directions

Each board shows light and dark swatches (OKLCH read from the live tokens), type specimen, mascot, an
idea card and both pointer states.

![Stackyard board](png/boards/stackyard.png)

**What is truly different** (after review round 1, which found the first versions were one layout in
three skins). All three share the same behaviour, content and screen structure, because that is
fixed by the spec. Beyond palette and fonts they differ in:

| | A. Stackyard (recommended) | B. Meadow Line | C. Barn Door |
| --- | --- | --- | --- |
| Palette | Ink blue, hay gold, near-neutral mist | Sage paper, berry, straw | Sky, tomato, sun |
| Type | Bricolage Grotesque + Figtree | Newsreader italic + Schibsted Grotesk | Caprasimo + DM Sans |
| Cut mark | Tapered straw stroke with a second pass | Thin pen line with a looping tail | Thick marker slash plus a rotated "Cut" stamp |
| Result layout | Reveal slab (gold in light, indigo with gold title in dark), cuts in a card | Editorial page: handwritten kicker, large italic title with a hand-drawn underline and an annotation arrow ("nobody had to choose"), cuts as struck words on ruled lines with margin notes, large monoline donkey head in the lower margin | A ticket: sticker donkey on the corner, big title, perforation with notches, stub with stamped cuts |
| Mascot | Flat fill, full figure | Monoline outline, head-and-neck in the margin | Sticker with white outline and shadow, head-and-neck on the ticket |
| Cards | Tonal, 22 px, soft shadow (hairline in dark) | Outlined 1.5 px, 14 px, flat | 2 px outline, hard 4 px shadow, 20 px |
| Voice | Quiet, a little wry | Dry, literary | Loud, playful |

What is still the same underneath: the five-screen structure, the avatars, the chips, the native
chrome, and the mascot geometry (one original drawing, restyled). B and C show only the result screen
in this round, as asked; their other screens would follow the same token swap plus their own cut mark.

Boards: `png/boards/`. The result screen for B and C (iPhone, light and dark) is in `png/meadow/`
and `png/barndoor/`. Mascot poses and mark: `png/mascot-sheet.png`.

### Why Stackyard

- **Evening, one-handed, passed between partners.** Its dark mode is the hero: ink blue that is not
  near-black, with gold that reads as lamplight, and a result screen with a single gold slab. B's
  outlines get heavy at night. C's hard shadows and loud type make it feel like a game, and games
  keep score.
- **Room for the native chrome.** Flat tonal cards sit quietly under Liquid Glass and Material 3.
- **Wry without a costume.** The humour lives in two places only: the straw strike and the donkey.
- **Accessible with headroom.** All three pass. A's lowest text pair is 5.5:1 (light) and 6.7:1 (dark).

B is the fallback if the owner finds A too cool; C only if the owner wants the app to feel like a game.

## Generic-tells review: what I changed and why

| First plan | Tell | Changed to |
| --- | --- | --- |
| Straw yellow, barn red, cream (`06-names.md`) | Cream background plus warm accent | Near-neutral canvas, ink blue and hay gold. No cream, no terracotta. |
| Serif display for warmth | Serif plus warm palette | Bricolage Grotesque for A; a serif only in B, on sage and berry. |
| Round 1 of the build: lilac canvas (hue 290) and violet button, selection and links, gold only on the mascot | The default purple look | Canvas chroma 0.006, ink blue hue 262 at lower chroma, gold is the selection colour and the whole reveal in light. |
| Dark: near-black plus one gold accent | Near-black plus single acid accent | Blue-tinted surface ladder, gold limited to the primary action, selection and title of the reveal. Still the closest call; flagged for the reviewer. |
| Every item a rounded white card | Card kit | A radius hierarchy; only ideas, the pointer and cut summaries are cards. Settings are grouped rows, the reveal differs per direction. |
| "Order in, $$, Thai" strings | Middots and meta strings | Real chips (they are the editable fields in spec 7.1). |
| Eyebrow labels such as "TONIGHT" | All-caps tracked labels | None. Sentence case only. (B has a handwritten kicker, "Tonight, then.", which is content.) |
| Glow behind the mascot | Gradients, orbs | No gradients anywhere. |
| "Submit", "OK" | Generic labels | "Start blind cut", "Undo my cut", "We did it", "I am Sam", "Pass it". |
| Hover lift, fade-up | Motion tell | No ambient motion. |
| Emoji heart and scissors | Emoji as icons | Lucide icons. |
| Sam as a coloured dot | Colour-only identity | Avatar shape, initial and name together. |

## Mascot originality: how I checked

I drew the donkey from scratch out of ellipses and paths in code (`src/mascot.mjs`), with no reference
image, trace or font glyph. To check it does not echo an existing character I compared it by
description against the donkeys and similar animals I know of: the grey, slouching cartoon donkey
with a pink bow on its tail; the talking donkey from a famous ogre film (orange-grey, huge grin);
the Democratic Party's donkey logo (a profile silhouette in motion, kicking); and app mascots that use
a single animal head on a flat tile (an owl, a bird, a fox, a gecko, an elephant). Buri differs on
silhouette (standing profile with a mane and rope tail, not a kicking pose or a front bust),
colouring (warm grey-brown with a pale muzzle and dark nose, on an ink-blue tile) and context (always
with two equal haystacks). This is a self-check by description, **not a legal or trademark search**.

## Screens

Recommended direction: `png/stackyard/<screen>-<platform>-<mode>.png`, platform `ios` (390 by 844)
or `android` (412 by 915), mode `light` or `dark`, rendered at 2x.

| Screen | File stem | Platforms and modes |
| --- | --- | --- |
| (a) Start a decision, with "Next pick: you" | `a-start` | all four |
| (a) Pointer when it is Sam's pick, with the swap request | `a-start-partner` | iOS light and dark |
| (b) Blind cut, your turn, before cutting (a Cut button on each option) | `b-cut` | all four |
| (b) Blind cut, after tapping Cut (struck card, inline Undo) | `b-cut-after` | all four |
| (b) Blind cut, waiting for your partner (neutral) | `b-cut-waiting` | all four |
| (b) Hand-off to the other partner | `b-handoff` | all four |
| (c) Result | `c-result` | all four |
| (d) Add an idea, keyboard up (form scrolls above it) | `d-add` | all four |
| (d) Add an idea, whole form | `d-add-form` | iOS light and dark |
| (e) Idea list | `e-ideas` | all four |
| (e) Reaction picker on a chore (no "Not for me" offered, spec 7.1) | `e-ideas-picker` | iOS light and dark |
| 150 percent text | `a-start-ios-light-large`, `e-ideas-ios-light-large` | iPhone light |
| 200 percent text | `a-start`, `b-cut`, `b-cut-after`, `c-result`, `d-add` with suffix `-xl` | iPhone light and Android dark (add screen: iPhone light, keyboard up) |

The required 20 are `a-start`, `b-cut`, `c-result`, `d-add`, `e-ideas` x 2 platforms x 2 modes; the rest
are extra states. 57 PNGs in total, about 3.1 MB. Behaviour shown, all from spec 7.x: the pointer, Pass it and the swap
request (7.4); kind tiles and presets (7.4); the blind cut and Not tonight (7.4); "We did it" and the
link (7.4); required fields as pre-filled chips and kind guessed from the name (7.1, 7.2); reactions
private, only your own shown, "You both love this" only when both chose love (7.1, which also says not
for me does not apply to chores, so the example is a film). No counts, tallies or history of who
picked appear anywhere. No donation link.

Reactions on the list: a labelled control at the top right of each card, each with its own glyph:
heart "Love it", thumbs-up "Fine", ban "Not for me", smile-plus "React" (none yet, dashed). The check
mark is used only for "selected" on chips and tiles.

## Accessibility checks

All numbers are computed: `node docs/design/contrast.mjs` reads the token files, converts OKLCH to sRGB
(clipped to gamut), applies the WCAG 2.x relative-luminance formula and exits non-zero on a failing
pair. Last run: **0 failing pairs** across all three directions in light and dark. Text pairs must reach
4.5:1, controls and graphics 3:1 (spec 8.8). Every selected-state pair, the strike on both card
backgrounds, the struck name, the reveal and the focused field are checked. Because the selection
colours are now explicit tokens there is no mixing left to approximate. One pair is deliberately
checked against a lower bar of 2:1: the strike against the primary button in Stackyard, so Rope
cannot be mistaken for the gold button in dark (2.06:1, and 2.10:1 in light against the blue button).

Stackyard (recommended), full output:

<!-- contrast:start (generated by contrast.mjs, do not edit) -->

#### Light

| Pair | Ratio | Needs | Result |
| --- | --- | --- | --- |
| Body text on canvas (ink on bg) | 14.62:1 | 4.5:1 | pass |
| Body text on card (ink on surface) | 15.90:1 | 4.5:1 | pass |
| Text on chip, unselected (ink on surface2) | 13.06:1 | 4.5:1 | pass |
| Text on chip, selected (ink on chip-sel) | 12.69:1 | 4.5:1 | pass |
| Reaction popover label (ink on popover-bg) | 16.05:1 | 4.5:1 | pass |
| Reaction popover muted label (ink2 on popover-bg) | 7.45:1 | 4.5:1 | pass |
| Text on a cut card (ink on cut-bg) | 13.66:1 | 4.5:1 | pass |
| Struck name and chips on a cut card (ink2 on cut-bg) | 6.34:1 | 4.5:1 | pass |
| Reveal body text (on-reveal on reveal-bg) | 10.45:1 | 4.5:1 | pass |
| Reveal title (reveal-title on reveal-bg) | 10.45:1 | 4.5:1 | pass |
| Chip on the reveal (on-reveal on reveal-chip) | 13.06:1 | 4.5:1 | pass |
| Selected navigation label on its pill (neutral label approximated by ink) (ink on nav-pill) | 11.93:1 | 4.5:1 | pass |
| Muted text on canvas (ink2 on bg) | 6.79:1 | 4.5:1 | pass |
| Muted text on card (ink2 on surface) | 7.38:1 | 4.5:1 | pass |
| Muted text on chip (ink2 on surface2) | 6.06:1 | 4.5:1 | pass |
| Link and accent text on canvas (accent-text on bg) | 9.24:1 | 4.5:1 | pass |
| Accent text on card (accent-text on surface) | 10.04:1 | 4.5:1 | pass |
| Primary button label (on-accent on accent) | 11.82:1 | 4.5:1 | pass |
| Badge and highlight text (on-hay on hay) | 10.45:1 | 4.5:1 | pass |
| Done label (on-moss on moss) | 5.54:1 | 4.5:1 | pass |
| Avatar initial, you (p1-fg on p1-bg) | 11.82:1 | 4.5:1 | pass |
| Avatar initial, partner (p2-fg on p2-bg) | 5.54:1 | 4.5:1 | pass |
| Primary button against canvas (accent on bg) | 11.25:1 | 3:1 | pass |
| Control outline against card (edge on surface) | 3.91:1 | 3:1 | pass |
| Control outline against canvas (edge on bg) | 3.60:1 | 3:1 | pass |
| Reaction popover edge against its own fill (popover-edge on popover-bg) | 3.95:1 | 3:1 | pass |
| Reaction popover edge against the card under it (popover-edge on surface) | 3.91:1 | 3:1 | pass |
| Reaction popover edge against the canvas (popover-edge on bg) | 3.60:1 | 3:1 | pass |
| Straw strike against card (cut on surface) | 5.83:1 | 3:1 | pass |
| Straw strike on a cut card (cut on cut-bg) | 5.01:1 | 3:1 | pass |
| Strike against the primary button (Stackyard only, where dark Hay is the button) (cut on accent) | 2.10:1 | 2:1 | pass |
| Focused field outline against card (accent-text on surface) | 10.04:1 | 3:1 | pass |
| Selected tile outline against canvas (ink on bg) | 14.62:1 | 3:1 | pass |
| Avatar, you, against canvas (p1-bg on bg) | 11.25:1 | 3:1 | pass |
| Avatar, partner, against canvas (p2-bg on bg) | 5.18:1 | 3:1 | pass |

#### Dark

| Pair | Ratio | Needs | Result |
| --- | --- | --- | --- |
| Body text on canvas (ink on bg) | 15.88:1 | 4.5:1 | pass |
| Body text on card (ink on surface) | 14.39:1 | 4.5:1 | pass |
| Text on chip, unselected (ink on surface2) | 12.23:1 | 4.5:1 | pass |
| Text on chip, selected (ink on chip-sel) | 7.22:1 | 4.5:1 | pass |
| Reaction popover label (ink on popover-bg) | 10.41:1 | 4.5:1 | pass |
| Reaction popover muted label (ink2 on popover-bg) | 5.69:1 | 4.5:1 | pass |
| Text on a cut card (ink on cut-bg) | 13.23:1 | 4.5:1 | pass |
| Struck name and chips on a cut card (ink2 on cut-bg) | 7.24:1 | 4.5:1 | pass |
| Reveal body text (on-reveal on reveal-bg) | 11.66:1 | 4.5:1 | pass |
| Reveal title (reveal-title on reveal-bg) | 8.93:1 | 4.5:1 | pass |
| Chip on the reveal (on-reveal on reveal-chip) | 8.54:1 | 4.5:1 | pass |
| Selected navigation label on its pill (neutral label approximated by ink) (ink on nav-pill) | 7.22:1 | 4.5:1 | pass |
| Muted text on canvas (ink2 on bg) | 8.68:1 | 4.5:1 | pass |
| Muted text on card (ink2 on surface) | 7.87:1 | 4.5:1 | pass |
| Muted text on chip (ink2 on surface2) | 6.69:1 | 4.5:1 | pass |
| Link and accent text on canvas (accent-text on bg) | 12.16:1 | 4.5:1 | pass |
| Accent text on card (accent-text on surface) | 11.02:1 | 4.5:1 | pass |
| Primary button label (on-accent on accent) | 10.59:1 | 4.5:1 | pass |
| Badge and highlight text (on-hay on hay) | 10.59:1 | 4.5:1 | pass |
| Done label (on-moss on moss) | 10.04:1 | 4.5:1 | pass |
| Avatar initial, you (p1-fg on p1-bg) | 9.05:1 | 4.5:1 | pass |
| Avatar initial, partner (p2-fg on p2-bg) | 10.04:1 | 4.5:1 | pass |
| Primary button against canvas (accent on bg) | 11.37:1 | 3:1 | pass |
| Control outline against card (edge on surface) | 4.64:1 | 3:1 | pass |
| Control outline against canvas (edge on bg) | 5.12:1 | 3:1 | pass |
| Reaction popover edge against its own fill (popover-edge on popover-bg) | 3.93:1 | 3:1 | pass |
| Reaction popover edge against the card under it (popover-edge on surface) | 5.43:1 | 3:1 | pass |
| Reaction popover edge against the canvas (popover-edge on bg) | 5.99:1 | 3:1 | pass |
| Straw strike against card (cut on surface) | 5.02:1 | 3:1 | pass |
| Straw strike on a cut card (cut on cut-bg) | 4.61:1 | 3:1 | pass |
| Strike against the primary button (Stackyard only, where dark Hay is the button) (cut on accent) | 2.06:1 | 2:1 | pass |
| Focused field outline against card (accent-text on surface) | 11.02:1 | 3:1 | pass |
| Selected tile outline against canvas (ink on bg) | 15.88:1 | 3:1 | pass |
| Avatar, you, against canvas (p1-bg on bg) | 9.30:1 | 3:1 | pass |
| Avatar, partner, against canvas (p2-bg on bg) | 10.47:1 | 3:1 | pass |

Lowest ratios per direction and mode (the 2:1 strike-against-button pair is excluded; the script prints every pair):

| Direction and mode | Lowest text pair | Lowest control or graphic pair |
| --- | --- | --- |
| Stackyard, light | 5.54:1 (Done label) | 3.60:1 (Control outline against canvas) |
| Stackyard, dark | 5.69:1 (Reaction popover muted label) | 3.93:1 (Reaction popover edge against its own fill) |
| Meadow Line, light | 6.15:1 (Muted text on chip) | 3.60:1 (Control outline against canvas) |
| Meadow Line, dark | 6.33:1 (Muted text on chip) | 4.17:1 (Control outline against card) |
| Barn Door, light | 5.42:1 (Primary button label) | 4.61:1 (Straw strike on a cut card) |
| Barn Door, dark | 6.40:1 (Muted text on chip) | 4.30:1 (Control outline against card) |

<!-- contrast:end -->

Not computed: system chrome (bars, glass, keyboards), which is the platform's job and drawn here only
as a stand-in. The mockup glass is not claimed to meet 4.5:1 over arbitrary content; the list screen
fades the content under the tab bar for that reason. Real Liquid Glass needs a device check.

Other checks:

- **Text size.** 150 percent renders of the start screen and the list (iPhone light), and **200
  percent** renders (`*-xl.png`) of the start screen (iPhone light, Android dark), the blind cut before and
  after tapping Cut (iPhone light, Android dark), the result (iPhone light, Android dark) and the add screen
  with the keyboard up (iPhone light). At large sizes: kind tiles go from one row of four to a two by two
  grid; chips wrap; the pointer card stacks its action under its text; the cut cards drop the kind icon and
  put the Cut or Undo button full width under the name and chips; the strike repeats on each wrapped line of a
  name; the result rows stack the "Cut by" line under the name; primary buttons stay pinned and the content
  above them scrolls (the blind-cut and result content fade out at the bottom to show that, clipped in a
  static image). `b-cut-after-*-xl.png` is rendered scrolled so the struck card and its Undo are in view.
  `b-cut-*-xl.png` (before cutting) shows the heading and the first Cut button, with the rest below the fold.
  Artwork hides when it would shrink to a speck. At 200 percent the iOS glass buttons are not scaled and
  can sit close to the title. I viewed every `-xl` render. The list screen was not rendered at 200 percent.
- **Touch targets.** Buttons, chips, tiles, reaction controls, rows and glass buttons are at least
  44 pt (iOS) or 48 dp (Android). Static read-only chips on cards (28 px) are not controls.
- **Partners told apart without colour.** You are a circle with your initial, your partner a rounded
  square with theirs, and a name or "you" sits beside them. Cut state: strike, muted text, tinted card
  and words ("Cut by Sam"). Selected: check mark, bolder text, outline and the hay fill. Hidden
  answers: eye-off icon and the words "Hidden until Sam is in".
- **Reduced motion.** Duration tokens collapse to 0; the strike and reveal become a short crossfade.
- **Screen readers.** Mockups are static, but markup carries roles (radio groups), labels and
  `aria-label` on icon-only buttons, avatars and reactions ("Your reaction: love it", "Later, leaves
  the decision open"). Reveals are announced by the app (spec 8.8); no stand-in is drawn.
- **Keyboard up.** The add screen renders with the keyboard and the form scrolled above it: the name
  field, kind, how, cost and part of cuisine stay visible (at 200 percent, name and kind), and Save is in the toolbar, not under the
  keyboard.

## Critique

First pass (before review round 1), what I fixed after looking at every render:

1. Strike hit the chips and wrapped: option cards became a grid (icon, title and button, chips on
   their own row).
2. Result chips turned orange (OKLCH mix of indigo into hay): replaced by an explicit fill.
3. List rows wasted a line under a lone button: reactions moved into the card header.
4. Tab bar showed list text through the glass: added a fade under the bar on the scrolling screen only.
5. Control outlines failed 3:1 in the first Stackyard tokens (1.85:1 light, 2.80:1 dark): raised.
6. Large text did not scale: the scale variable was resolved at the root before the override; fixed,
   plus pinned buttons and hidden artwork when tiny.
7. **Correction.** I first recorded that the waiting screen's donkey touching the home indicator was
   fixed. It was not fixed on iPhone: the donkey was cut off at the bottom and crossed by the home
   indicator, as the reviewer found. Fixed in round 1 by removing the option list from that screen
   (see below) and giving the artwork its own spare space.
8. Board panels were clipped by a leaked platform width class: fixed.
9. Android: the floating action button covered the last card: in round 1 added bottom padding.

Removed one accessory in the first pass: the donkey peeking over the pointer card.

### Review rounds 1 and 2

#### Round 1

An independent reviewer looked at every PNG and recomputed contrast (it matched mine within 0.05).
Verdict: agree with Stackyard on conditions; not ready for the owner. Changes, by item:

1. **Strike craft.** Replaced the fixed-offset overlay with a per-text-run mark (see the memorable
   element). It follows the words, sits at mid x-height, tapers, varies per idea, repeats per wrapped
   line, and is different in each direction.
2. **"Not for me" on a chore.** Spec 7.1 says it does not apply to chores. The example is now
   "Dune: Part Two"; "Clean the oven" shows no reaction.
3. **Cut-off donkey on the iOS waiting screen.** The waiting screen no longer lists options, so the
   donkey has room; no home-indicator overlap.
4. **200 percent text.** Added `-xl` renders of start, blind cut and result on iPhone light and Android
   dark. Cards stack at large sizes via container queries (the Cut button under the name, the kind icon
   dropped, the pointer and result rows reflowed). The 150 percent renders are kept.
5. **Not the default purple.** Canvas chroma 0.014 to 0.006, ink hue 290 to 262 at lower chroma, hay
   is the selection colour (chips, tiles, nav pill) in both modes, the light result is a hay reveal.
6. **Dark selected state was off-palette plum.** Replaced every computed selection mix with explicit
   tokens (`--chip-sel`, `--cut-bg`, `--nav-pill`, reveal set). Remaining `color-mix` uses are alpha
   fades and glass in sRGB, not hue mixes.
7. **Gold collisions in dark.** Rope is a redder ochre; the dark reveal is an indigo card with a gold
   title, so "We did it" is the only gold slab.
8. **One idea in three skins.** B and C now have their own cut mark, result layout and mascot
   composition (table above). B and C show the result screen only, so their remaining screens are not
   yet drawn; the first-pass claim that all three were genuinely different was overstated.
9. **Passing one phone.** Added the hand-off screen ("Pass the phone to Sam.", Sam's avatar, "I am
   Sam"). The cut heading is "Alex, cross off one." with the avatar. The waiting state hides the cut.
10. **Two ways out.** Leading control is now "Later" (back on Android) and leaves the decision open;
    "Not tonight" is the only action that ends it. Undo uses the undo glyph.
11. **Lock-in was invented.** The main flow is now: Cut commits, inline Undo until the partner is in.
    "Sealed" wording is gone ("Hidden until Sam is in"). A lock-in variant was drawn as an alternative and later rejected by the owner (deleted).
12. **Reaction icons.** Love, fine, not for me and react each have a distinct glyph and a visible
    label; check means only "selected".
13. **Keyboard.** The add screen renders with a keyboard stand-in (iPhone and Android) and the
    whole form is in `d-add-form`.
14. **Mascot.** Redrawn in profile (see Plan); simplified separate mark; the sheet is updated and the
    claims about legibility are stated after looking: 32 px is the smallest I trust.
- **Nits.** The row "Tonight" is now "Conditions". "Sam is choosing" is "Still cutting". The hatched
  bar and the lock in a circle are gone; hidden answers are an eye-off icon with a sentence. The edge
  fade on the start screen is gone. Cut cards use the how icon (package, cooking-pot, map-pin) and the
  kind tile icons are larger (32 px). "Last done 5 weeks ago" is now "Last done in October". The Android
  button no longer covers a reaction (page padding). Android blind cut and result fill their spare space
  with the donkey. The heading on iOS no longer crowds the glass buttons. "I'd really like to choose
  tonight" is drawn on the partner pointer state.

(Item 14 note and the kind-tile icon size: round 1 claimed 32 px tile icons; round 2 found they
rendered at about 15 px, see below.)

#### Round 2

The reviewer confirmed the round 1 fixes and found these. Changes:

1. **The before-cut state was missing.** `b-cut-*` showed only the state after tapping Cut, and the Cut
   controls existed only in the lock-in variant. `b-cut-*` is now the state before cutting, with a
   named Cut button on every option (44 pt iOS, 48 dp Android, accessible names such as "Cut Thai
   takeout"); `b-cut-after-*` is the struck card with inline Undo and "Hidden until Sam is in. You can
   undo until then." The waiting and hand-off screens are unchanged and consistent with it. `-xl`
   renders exist for both states.
2. **Grain.** The 256-colour reduction dithered glass buttons, chips and icon tiles. Dithering is off
   now. I looked at 2x crops of "Later", the cut card and a chip, light and dark: no grain.
3. **Icon sizes.** A system-chrome rule (`.device svg.ic`) outranked the content icon sizes, so kind
   tile icons were about 15 px rather than the 32 px I had claimed. Fixed by lowering that rule's
   specificity; on screen the tile icons are now 32 px, chip checks 16 px, reaction glyphs 22 px.
4. **Shadows clipped** under the result cut card and the pointer card: the scrolling region now has
   padding for them.
5. **Android 200 percent top bar:** "Not tonight" now scales with the title, and the title wraps
   cleanly. The iOS glass buttons do not scale (still unscaled chrome).
6. **"Undo my cut"** is flush with the left edge.
7. **Stackyard board** no longer says "Indigo dusk" (ink blue and hay gold on near-neutral mist).
8. **Dark selected fill** was murky olive; lifted to oklch(0.42 0.08 90) (and the Android nav pill the
   same), contrast re-checked.
9. **Extended FAB** covers no reaction in `e-ideas-android-*`: the Android list ends before it
   (the fifth card is iOS only, where the tab bar is glass).
10. **Result at 200 percent** fades out under the pinned buttons so the clipped cut card reads as
    scrolling, not as a bug.
11. **Barn Door's red bar** moved from cap height to the lower middle of the letters.
12. **Add screen at 200 percent with the keyboard up** (iPhone, `d-add-ios-light-xl.png`). What a user
    would see: the Name field at large size with the caret, the Kind label and chips (wrapped onto two
    lines) and the hint, and the top of the "How" row peeking above the keyboard. The rest of the form is
    reached by scrolling above the keyboard; Save stays in the toolbar; the keyboard does not scale with the
    app's text, as on a real device. Drawn as a static image, so the scrolling itself is not shown.
13. **Reaction picker.** `e-ideas-picker-ios-*` draws the menu opened from "Clean the oven" (a chore):
    it offers "Love it" and "Fine" only, because spec 7.1 says "Not for me" does not apply to chores.
    The Dune card still shows "Not for me", which is available there. The picker is a stand-in for the
    system menu.

What is still approximate: all native chrome and the keyboards; glass contrast (not computed); B and C
beyond the result screen; the add and list screens at 200 percent without the keyboard; 256-colour
PNGs (checked at 2x on glass, chips and tiles); the mark below 32 px; static images for motion; no
screen reader pass; iOS Increase Contrast and Android high-contrast variants; real device chrome.

## Fonts and licenses

Self-hosted, Latin subset woff2 under `src/fonts/`. Nothing loads from the network at render time.
Facts checked against the npm package metadata on 2026-12-09.

| Face | Used for | Source package | License |
| --- | --- | --- | --- |
| Bricolage Grotesque (variable) | A display | `@fontsource-variable/bricolage-grotesque` | SIL OFL 1.1 |
| Figtree (variable) | A body | `@fontsource-variable/figtree` | SIL OFL 1.1 |
| Newsreader (variable, roman and italic) | B display | `@fontsource-variable/newsreader` | SIL OFL 1.1 |
| Schibsted Grotesk (variable) | B body | `@fontsource-variable/schibsted-grotesk` | SIL OFL 1.1 |
| Caprasimo 400 | C display | `@fontsource/caprasimo` | SIL OFL 1.1 |
| DM Sans 400, 500, 700 | C body | `@fontsource/dm-sans` | SIL OFL 1.1 |
| Inter (variable) | iOS chrome stand-in only | `@fontsource-variable/inter` | SIL OFL 1.1 |
| Roboto 400, 500, 700 | Android chrome stand-in only | `@fontsource/roboto` | per package metadata, SIL OFL 1.1 |

Icons: Lucide static v1.89.0, ISC license (notice kept in each SVG in `src/icons/`). Mascot: original,
drawn in code; not covered by the code's AGPL grant (see the Brand paragraph in the root [README](../../README.md)). Only Bricolage Grotesque and
Figtree would ship in the app if A is chosen.

## How to render

```
node docs/design/render.mjs                 # everything: 57 PNGs, mascot SVGs
node docs/design/render.mjs --only meadow   # one direction
node docs/design/contrast.mjs               # contrast ratios, exit 1 on failure
```

Needs the preinstalled Playwright and Chromium. PNGs are 2x for screens and 1.5x for boards; when
ImageMagick `convert` is present they are reduced to a 256-colour palette with dithering off and
maximum compression (flat fills are exact, soft shadows step slightly; dithering had shown visible grain
on glass buttons and chips), about 3.1 MB in total. A direction
swap is a token swap: `src/tokens/<direction>.css` (fonts, radii, card and mascot style) plus the
`-light` and `-dark` files (colour); cut marks per direction are in `src/strikes.mjs`. Each screen is
one template in `src/screens/` shared by both platforms (B and C have their own result templates);
chrome is built by `src/chrome.mjs`.

## Questions for the lead

Still open after the owner's decisions above.

1. **Reactions as labelled controls** at the top right of each idea card. Spec 7.1 fixes the three
   reactions and privacy, not their look.
2. **Does the struck cut stay visible** for a moment after the tap, as drawn in `b-cut-after`, before the
   screen collapses to the neutral waiting state?
3. **Hand-off screen** ("Pass the phone to Sam.", "I am Sam") and the "Alex, cross off one." heading stay
   as drawn, but they have **not yet been put to the owner**. Whether the app asks for a confirmation (a tap
   or a long press) is not designed.
4. **Wording.** "Hidden until Sam is in" replaces "Sealed", which the spec reserves for stage 2.
   "You cut different ones, so nobody had to choose." and "Guessed from the name. Tap to change." are mine.
5. **"I'd really like to choose tonight"** is drawn on the partner-pointer state. The spec defines the
   swap request but not where it lives.
6. **Placeholder names** Alex (you) and Sam; initials only, no photos.
7. **Tabs** (Tonight, Ideas, History, plus an iOS search tab and an Android search bar on Ideas) come
   from research 03, not the spec. Android dynamic colour is not drawn.

## Files

```
docs/design/
  README.md                this brief
  render.mjs               render script (screens, boards, mascot sheet, mascot SVGs)
  contrast.mjs             contrast checker for the token files
  mascot/                  buridan-mark, -deciding, -result, -empty, -head (.svg, original), README.md (brand note)
  png/
    boards/                stackyard.png, meadow.png, barndoor.png
    mascot-sheet.png       poses and mark, light and dark
    stackyard/             a-start, a-start-partner, b-cut, b-cut-after, b-cut-waiting, b-handoff,
                           c-result, d-add, d-add-form, e-ideas, e-ideas-picker (per platform and mode as listed),
                           plus -large (150 percent) and -xl (200 percent) renders
    meadow/, barndoor/     c-result-ios-light.png and c-result-ios-dark.png
  src/
    directions.json        names, taglines and palette labels for the boards
    mascot.mjs, color.mjs  donkey generator; OKLCH to sRGB helpers
    strikes.mjs            per-direction cut marks (generated shapes)
    chrome.mjs, chrome.css native chrome stand-ins, keyboards and the template filler
    app.css                Buridan content components
    fonts.css, fonts/      self-hosted woff2 (13 files)
    icons/                 Lucide SVGs in use
    tokens/                base.css and <direction>.css, -light.css, -dark.css
    screens/               a-start, b-cut, b-handoff, c-result (+ -meadow, -barndoor), d-add, e-ideas
    board.html, board.css  direction board
```
