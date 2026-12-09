# Buridan visual design: agree the look

Date: 2026-12-09. Status: **proposal, pending the owner's approval.** Mockups only, no app code.
Design behaviour comes from [the design spec](../superpowers/specs/2026-12-09-buridan-design.md)
(sections 1, 5, 7, 8.1, 8.8, 8.9); nothing here changes it. Process: the owner's `interface-craft`
skill (plan, review against generic tells, build, critique). The independent review is run by the lead.

**Recommendation: direction A, Stackyard.** Three directions are on one-page boards below; only A has
all five screens, on iPhone and Android, light and dark.

## The brief, grounded

- **Subject.** A couple who both say "I don't know, what do you want?" keep a shared list of ideas
  (eat, do, watch, chore) and narrow it to one choice in under a minute. Default method: the blind
  cut, where both secretly cross off one option.
- **Use.** Daily-ish, one-handed, often in the evening, sometimes with the phone passed between
  partners. That pushes the design toward big targets, a dark mode that is a first-class citizen
  (not an afterthought), and screens that say one thing at a time.
- **Tone.** Warm, a little wry, never a scoreboard, never homework, never nagging. The donkey that
  starved between two equal haystacks is the joke; the product is the thing that gets it eating.
- **Native look rule (spec 8.1).** Each platform keeps its own tab bar, toolbars, sheets, menus and
  controls. Buridan's own look applies to idea cards, decision screens, reveals and empty states.
  The mockups therefore draw system chrome in each platform's idiom and style only the content.

**Honesty about the chrome.** Everything outside the content area (status bar, iOS glass nav and
tab bar, Android top app bar and navigation bar, gesture handles, the iOS sheet) is a hand-built
**approximation** of native chrome, drawn in HTML and CSS. Inter stands in for San Francisco and
Roboto for the Android system font. The glass is a CSS blur. Real Liquid Glass and Material 3 will
look different, and that is intended: we do not restyle them. Android chrome is tinted from the
brand seed (the research's "brand seed scheme"); iOS chrome stays monochrome.

## Recommended direction: Stackyard

### Plan

**Palette** (OKLCH; the hex of each is whatever the browser or the platform gamut-maps to).
Tokens live in `src/tokens/stackyard*.css`; components read semantic tokens only.

| Name | Role | Light | Dark |
| --- | --- | --- | --- |
| Mist | Canvas (`--bg`) | oklch(0.962 0.014 290) | oklch(0.185 0.035 285) |
| Card | Cards and fields (`--surface`) | oklch(0.995 0.005 290) | oklch(0.23 0.04 285) |
| Dusk | Text (`--ink`), and the primary button in light | oklch(0.26 0.07 285), button oklch(0.36 0.15 285) | text oklch(0.945 0.014 290) |
| Hay | Reveal, badges, primary button in dark (`--hay`) | oklch(0.86 0.155 90) | oklch(0.84 0.15 90) |
| Rope | The straw strike (`--cut`) | oklch(0.55 0.15 55) | oklch(0.78 0.13 70) |
| Moss | Partner avatar, "done" (`--moss`) | oklch(0.5 0.11 155) | oklch(0.8 0.12 155) |

Supporting neutrals, all tinted toward the hue 285 to 290 (chroma 0.005 to 0.05, no pure grey):
muted text `--ink2`, chip fill `--surface2`, hairline `--line`, control outline `--edge`.
Dark is a designed surface ladder (L 0.185, 0.23, 0.285; higher is lighter), not an inversion: the
primary button changes from indigo to hay gold, accent text lifts and loses chroma, light-mode
shadows become a 1 px hairline.

**Type.** Display: **Bricolage Grotesque** 700, tracking -0.02em, for headings, card titles, the
pointer and avatars. Body: **Figtree** 400 to 700. Chosen because Bricolage has slightly
off-kilter, friendly letterforms (wry without being a costume) and Figtree stays calm at small sizes. Scale,
in px (ratio about 1.2, one scale for both platforms): 13, 15, 17 (body, line 1.45), 20, 24, 32,
44; headings line 1.15. All sizes are `calc(Npx * var(--fs))` so a text-scale setting multiplies
the whole scale. System chrome uses the system face (stand-ins above).

**Spacing, radius, elevation.** 4 px base: 4, 8, 12, 16, 24, 32, 48. Radius hierarchy, not one
radius: chip 8 (Android) or full (iOS), tiles and fields 12, cards 22, reveal 26, sheet 28 to 38,
buttons and avatars full (partner avatar is a 12 px rounded square, see accessibility). Elevation
has three levels: resting (flat or soft shadow, `0 1px 2px` plus `0 6px 16px` at 7 to 8 percent
Dusk), raised (system glass), overlay (system sheet). Dark mode uses hairlines instead of shadows.

**Touch targets.** Every interactive control is at least `--hit`: 44 pt on iOS, 48 dp on Android
(set per platform in `src/tokens/base.css`). Primary button 56.

**The one memorable element: the straw strike.** Cutting an option is drawn as one hand-made
stroke of rope-coloured straw across the option's name (two overlapping strokes, one thick, one
thin). It appears on the blind-cut card, again on the result screen beside each cut (with who cut
it), and is the only place the Rope colour appears. Everything else stays quiet. It also does the
work of a status: struck text is muted and the card is tinted, so cut state is never colour alone.

**Mascot: "Buri", a donkey between two haystacks.** A front-view bust on a plain body, mauve-grey
with a cream muzzle, long ears that carry the emotion, two haystacks of equal size. Drawn only
from ellipses, one head path and a few arcs (`src/mascot.mjs`), no tracing. Style per direction
is a token swap (flat fill, monoline, sticker). Poses: **deciding** (eyes slide to one side, ears
split toward the two stacks), **result** (eyes closed, straw in mouth, one stack left, the other
reduced to a few straws), **empty** (ears flat, eyes shut, haystacks as dotted outlines because
there are no ideas yet), and the **mark** for the app icon (head between two mounds on a tile).
Where it shows: result (large), empty states (large), the waiting step and the start screen (small,
filling spare space), the icon. Never on error or loading states, never as a scoreboard avatar.

**Iconography.** Lucide (ISC license), 2 px stroke, `currentColor`, one family: utensils-crossed
(eat), footprints (do), clapperboard (watch), brush-cleaning (chore), scissors (cut), lock
(sealed), heart (love), check (fine), ban (not for me). Selection always adds a check mark, not just
a fill. No emoji anywhere. The iOS and Android tab bars use the same glyphs here because SF Symbols
and Material Symbols cannot be redistributed or drawn offline; on device each platform uses its own.

**Motion (described, mockups are static).** Press 120 ms; the strike draws left to right in
250 ms ease-out (`cubic-bezier(0.2, 0, 0, 1)`); the reveal card rises 300 ms with a light haptic
(spec 8.7). Under reduced motion every duration token collapses (see `src/tokens/base.css`) and
the strike and reveal become a 150 ms crossfade (spec 8.8).

### Layouts (ASCII, left aligned; mascot is the only centred element)

```
(a) Start a decision           (b) Blind cut, your turn        (c) Result
+----------------------+       +----------------------+       +----------------------+
| Tonight    [A S] [+] |       | [x] Blind cut [Not t]|       | [x] Result           |
| (A) Next pick: you   |       | Cross off one.       |       |      (donkey, eating)|
|              Pass it |       | Sam is doing the same|       | +------------------+ |
| What are we deciding?|       | [ico] Thai takeout   |       | | hay: Thai takeout| |
| [Eat][Do][Watch][Chore]       |       [Order in][$$] [Cut]    | | [Order in][$$]   | |
| (v Weeknight in) (Sat)|      | [ico] ~~Mushroom~~  [Undo]    | +------------------+ |
| Tonight  Low energy >|       | [ico] Ramen         [Cut]     | (A) ~~Risotto~~ you  |
| Method   Blind cut,3 >|      |  lock: Sealed until Sam is in | (S) ~~Ramen~~   Sam  |
|     (donkey)         |       | [   Lock in my cut        ]   | [ We did it         ]|
| [ Start blind cut   ]|       +----------------------+       |   Open the menu      |
| Tonight Ideas History|                                       +----------------------+
+----------------------+
```

Alignment: titles and body left; buttons full width; chips wrap. States designed: default,
selected (check), struck/cut, waiting (sealed), disabled-by-wait, empty (mascot), result, large text.

### Key flows

1. **Start.** Home shows the pointer ("Next pick: you", with "Pass it") and one question, "What are
   we deciding?". Kind tile, preset chip, then "Start blind cut". One or two taps from opening the app when the defaults are right (Eat and Weeknight in are preselected).
2. **Blind cut.** Each partner sees the same three options. Tap "Cut" on one (the strike draws,
   the button becomes "Undo"), then "Lock in my cut". After locking: "Your cut is in", Sam's cut is
   a hatched bar with a lock, nobody can see it. When both are in the result opens.
3. **Result.** Different cuts: the remaining option is the answer and the screen says so
   ("nobody had to choose"). "We did it" records it. Reveals show who cut what by avatar and name.

## Three directions

Each board shows light and dark swatches (with OKLCH read from the live tokens), type specimen,
mascot, an idea card and the "Next pick: you" pointer.

| | A. Stackyard (recommended) | B. Meadow Line | C. Barn Door |
| --- | --- | --- | --- |
| Palette | Indigo dusk, hay gold, mist | Sage paper, berry, straw | Sky, tomato, sun |
| Type | Bricolage Grotesque + Figtree | Newsreader (italic headings) + Schibsted Grotesk | Caprasimo + DM Sans |
| Mascot | Flat fills, no outline | Monoline, 3.2 px | Sticker, 4.5 px ink outline |
| Cards | Tonal, 22 px, soft shadow (hairline in dark) | Outlined 1.5 px, 14 px, flat | 2 px outline, hard 4 px shadow, 20 px |
| Voice | Quiet, a little wry | Dry, literary | Loud, playful |

Boards: `png/boards/stackyard.png`, `png/boards/meadow.png`, `png/boards/barndoor.png`.
The result screen for B and C (iPhone, light and dark) is in `png/meadow/` and `png/barndoor/`.
The mascot poses and mark, light and dark, are on `png/mascot-sheet.png`.

![Stackyard board](png/boards/stackyard.png)

### Why Stackyard

- **Evening, one-handed, passed between partners.** It is the one direction whose dark mode is the
  hero rather than a variant: indigo that is not near-black, with a warm gold that reads as lamplight.
  B is gentle but its outlines get heavy at night. C's hard shadows and loud type work against
  "never homework, never a scoreboard": it looks like a game, and games keep score.
- **It leaves room for the native chrome.** Spec 8.1 keeps the bars native, so the content must
  not fight them. Flat tonal cards sit quietly under Liquid Glass and Material 3; C's heavy outlines
  clash with both.
- **Wry without a costume.** The humour lives in two places only: the straw strike and the
  donkey. B's serif voice is lovely but more literary than the owner's "a little wry"; C
  shouts the joke.
- **Cheapest to keep accessible.** All three pass (A's lowest text pair is 5.5:1 in light and 6.7:1
  in dark against the 4.5 floor). A's flat mascot has no outline to thin out, so the mark stays
  legible at 20 px (see `png/mascot-sheet.png`).

B is the fallback if the owner finds A too cool; C only if the owner wants the app to feel like a game.

## Generic-tells review: what I changed and why

Checked the first plan against `generic-tells.md` before building.

| First plan | Tell | Changed to |
| --- | --- | --- |
| Straw yellow, barn red, cream (the research note in `06-names.md`) | Cream background plus warm accent | Mist (cool lilac-grey), indigo and hay gold. No cream, no terracotta. Cream survives only as the mascot's muzzle. |
| Serif display for warmth | Serif plus warm palette | Bricolage Grotesque for A. A serif is used only in B, deliberately, on sage and berry. |
| Dark mode: near-black plus one gold accent | Near-black plus single acid accent | Deep indigo (chroma 0.035, hue 285) surface ladder, gold used as the primary button and nothing decorative. Still the closest call; flagged for the reviewer. |
| Every item a rounded white card | Card kit | A radius hierarchy; only ideas, the pointer and the revealed cuts are cards. Settings are grouped rows, the result is a hay-coloured reveal rather than a card, option cards use a grid with the strike. |
| Ideas described as "Order in, $$, Thai" strings | Middots and meta strings | Real chips (they are the editable fields in spec 7.1, so they are also controls in the add screen). |
| Eyebrow labels such as "TONIGHT" above headings | All-caps tracked labels | None. Sentence-case headings only. |
| Indigo hero plus glow behind the mascot | Purple-blue gradient, orbs | No gradients anywhere (one scroll-edge fade uses the canvas colour). Indigo is flat. Risk: indigo is violet-leaning, so the reviewer should check A does not read as the purple default. |
| "Submit", "OK" | Generic button labels | Buttons name the result: "Start blind cut", "Lock in my cut", "We did it", "Pass it". |
| Hover lift on cards, fade-up on sections | Motion tell | No ambient motion. Motion answers an action (strike, reveal) only. |
| Emoji heart and scissors | Emoji as icons | Lucide icons. |
| Sam shown as a coloured dot | Colour-only identity | Avatar shape, initial and name together (see accessibility). |

## Mascot originality: how I checked

I drew the donkey from scratch out of ellipses and arcs in code (`src/mascot.mjs`), with no
reference image, trace or font glyph in the path. To check it does not echo an existing character I
compared it by description against the donkeys and similar animals I know of: the grey, droopy
cartoon donkey with a pink bow on its tail and a sad slouch; the talking donkey from a famous
ogre film (orange-grey with a huge grin and tongue); the Democratic Party's donkey logo (a profile
silhouette in motion); and mascots of app brands that use a single animal head on a flat tile
(an owl, a bird, a fox, a gecko, an elephant). Buri differs on silhouette (front-facing bust with
upright ears), proportions (small round muzzle, no teeth), colouring (mauve-grey with a cream muzzle
and indigo tile) and context (always paired with two equal haystacks). This is a self-check by
description, **not a legal or trademark search**. Before launch someone should run a proper
search on the final artwork and the name together.

## Screens

Recommended direction, `png/stackyard/<screen>-<platform>-<mode>.png`, platform `ios` (390 by 844)
or `android` (412 by 915), mode `light` or `dark`, rendered at 2x:

| Screen | File stem |
| --- | --- |
| (a) Start a decision, with "Next pick: you" | `a-start` |
| (b) Blind cut, your turn | `b-cut` |
| (b) Blind cut, waiting for your partner | `b-cut-waiting` |
| (c) Result | `c-result` |
| (d) Add an idea (pre-filled fields as chips) | `d-add` |
| (e) Idea list (kind filter, own reaction only, "you both love this") | `e-ideas` |
| Large text, iPhone light, 1.5x text | `a-start-ios-light-large`, `e-ideas-ios-light-large` |

That is 5 screens x 2 platforms x 2 modes = 20 PNGs, plus 4 waiting-state PNGs and 2 large-text PNGs.
Behaviour shown, all from spec 7.x: the pointer and "Pass it" (7.4); kind tiles and presets (7.4);
the three cuts, "Not tonight" and sealed answers (7.4, stage 1 hides by screen only);
"We did it" and the link (7.4, "After choosing"); required fields as pre-filled chips and kind guessed
from the name (7.1, 7.2); reactions private, only your own shown, "You both love this" only when both
chose love (7.1). No counts, tallies or history of who picked appear anywhere. No donation link.

Reaction on the list is an icon-only circle at the top right of each card (heart filled = love it,
check = fine, ban = not for me, dashed heart = no reaction yet), each with an accessible name such
as "Your reaction: love it". Shape differs per state, so it is not colour alone. See the first
question for the lead.

## Accessibility checks

All numbers are computed, not eyeballed: `node docs/design/contrast.mjs` reads the token files,
converts OKLCH to sRGB (clipped to gamut), applies the WCAG 2.x relative-luminance formula and exits
non-zero on any failing pair. Last run: **0 failing pairs** across all three directions in light and
dark. Text pairs must reach 4.5:1, controls and graphics 3:1 (spec 8.8). Selected-chip fill is
computed as `color-mix(in oklch, accent 16%, surface)` the same way the CSS does.

Stackyard (recommended), full output:

#### Light

| Pair | Ratio | Needs | Result |
| --- | --- | --- | --- |
| Body text on canvas (ink on bg) | 14.11:1 | 4.5:1 | pass |
| Body text on card (ink on surface) | 15.54:1 | 4.5:1 | pass |
| Text on chip, unselected (ink on surface2) | 12.60:1 | 4.5:1 | pass |
| Text on chip, selected (ink on chip-sel) | 11.42:1 | 4.5:1 | pass |
| Muted text on canvas (ink2 on bg) | 6.18:1 | 4.5:1 | pass |
| Muted text on card (ink2 on surface) | 6.81:1 | 4.5:1 | pass |
| Muted text on chip (ink2 on surface2) | 5.52:1 | 4.5:1 | pass |
| Link and accent text on canvas (accent-text on bg) | 8.12:1 | 4.5:1 | pass |
| Accent text on card (accent-text on surface) | 8.95:1 | 4.5:1 | pass |
| Primary button label (on-accent on accent) | 11.02:1 | 4.5:1 | pass |
| Badge and highlight text (on-hay on hay) | 9.98:1 | 4.5:1 | pass |
| Done label (on-moss on moss) | 5.54:1 | 4.5:1 | pass |
| Avatar initial, you (p1-fg on p1-bg) | 11.02:1 | 4.5:1 | pass |
| Avatar initial, partner (p2-fg on p2-bg) | 5.54:1 | 4.5:1 | pass |
| Primary button against canvas (accent on bg) | 10.31:1 | 3:1 | pass |
| Control outline against card (edge on surface) | 3.63:1 | 3:1 | pass |
| Control outline against canvas (edge on bg) | 3.30:1 | 3:1 | pass |
| Straw strike against card (cut on surface) | 5.02:1 | 3:1 | pass |
| Avatar, you, against canvas (p1-bg on bg) | 10.31:1 | 3:1 | pass |
| Avatar, partner, against canvas (p2-bg on bg) | 5.08:1 | 3:1 | pass |

#### Dark

| Pair | Ratio | Needs | Result |
| --- | --- | --- | --- |
| Body text on canvas (ink on bg) | 15.90:1 | 4.5:1 | pass |
| Body text on card (ink on surface) | 14.44:1 | 4.5:1 | pass |
| Text on chip, unselected (ink on surface2) | 12.31:1 | 4.5:1 | pass |
| Text on chip, selected (ink on chip-sel) | 10.72:1 | 4.5:1 | pass |
| Muted text on canvas (ink2 on bg) | 8.64:1 | 4.5:1 | pass |
| Muted text on card (ink2 on surface) | 7.85:1 | 4.5:1 | pass |
| Muted text on chip (ink2 on surface2) | 6.69:1 | 4.5:1 | pass |
| Link and accent text on canvas (accent-text on bg) | 12.20:1 | 4.5:1 | pass |
| Accent text on card (accent-text on surface) | 11.08:1 | 4.5:1 | pass |
| Primary button label (on-accent on accent) | 10.68:1 | 4.5:1 | pass |
| Badge and highlight text (on-hay on hay) | 10.68:1 | 4.5:1 | pass |
| Done label (on-moss on moss) | 10.04:1 | 4.5:1 | pass |
| Avatar initial, you (p1-fg on p1-bg) | 8.95:1 | 4.5:1 | pass |
| Avatar initial, partner (p2-fg on p2-bg) | 10.04:1 | 4.5:1 | pass |
| Primary button against canvas (accent on bg) | 11.42:1 | 3:1 | pass |
| Control outline against card (edge on surface) | 4.62:1 | 3:1 | pass |
| Control outline against canvas (edge on bg) | 5.08:1 | 3:1 | pass |
| Straw strike against card (cut on surface) | 8.31:1 | 3:1 | pass |
| Avatar, you, against canvas (p1-bg on bg) | 9.16:1 | 3:1 | pass |
| Avatar, partner, against canvas (p2-bg on bg) | 10.51:1 | 3:1 | pass |

Lowest ratios per direction (all pass; run the script for every pair):

| Direction and mode | Lowest text pair | Lowest control or graphic pair |
| --- | --- | --- |
| Meadow Line, light | 6.15:1 (muted on chip) | 3.60:1 (outline on canvas) |
| Meadow Line, dark | 6.33:1 (muted on chip) | 4.17:1 (outline on card) |
| Barn Door, light | 5.42:1 (avatar initial) | 4.90:1 (avatar on canvas) |
| Barn Door, dark | 6.40:1 (muted on chip) | 4.30:1 (outline on card) |

Not computed: system chrome (bars, glass), which is the platform's job and drawn here only as a
stand-in. The mockup glass is not claimed to meet 4.5:1 over arbitrary content; the list screen
adds a scroll-edge fade under the tab bar for that reason. Real Liquid Glass needs a device check.

Other checks:

- **200% text and reflow.** Spec 8.8 says 200%; the brief asked for a 1.5x render, so that is what
  is shown (`a-start-ios-light-large.png`, `e-ideas-ios-light-large.png`). At 1.5x: kind tiles
  reflow from one row of four to a two by two grid, chips wrap onto new lines, the pointer line
  wraps, the idea card title wraps beside its icon-only reaction, the primary button stays pinned
  above the tab bar, and spare-space artwork hides. Nothing is clipped or overlaps. The same rules
  (flexible grids, `flex-wrap`, no fixed heights on text containers, scrolling region) carry
  to 200%, but **200% itself is not rendered**; that is a known gap, easy to add with `--fs: 2`.
- **Touch targets.** Buttons, chips, tiles, reaction circles, rows and the glass buttons are all
  at least 44 pt (iOS) or 48 dp (Android). Static read-only chips on idea cards (26 to 28 px) are
  not controls. Primary button 56.
- **Partners told apart without colour.** You are a circle with your initial, your partner a
  rounded square with theirs, and a name or "you" always sits beside it. Colour only reinforces.
  Cut state: strike, muted text, tinted card and the words "Your cut", "Cut by Sam". Selected
  chip: check mark, bolder text, outline. Sealed: lock icon and the word "Sealed".
- **Reduced motion.** Duration tokens collapse to 0 and the strike and reveal become a short
  crossfade. Only transform and opacity move. No looping or ambient animation.
- **Focus and screen readers.** Mockups are static, but markup carries roles (radio groups for
  kind and filter, labels on the name field, `aria-label` on icon-only buttons and avatars).
  Reveals are to be announced by the app (spec 8.8); no visual stand-in is drawn for that.
- **Text spacing and zoom.** No `user-scalable=no`; type uses scalable tokens.

## Critique

I rendered every screen, looked at both platforms and both modes, then fixed:

1. **Strike hit the chips and wrapped.** The first cut card had the stroke across two wrapped chips
   and the title. Option cards are now a grid (icon, title and button, chips on their own row)
   and the strike sits on the title only.
2. **Chips on the result turned orange.** Mixing indigo into hay in OKLCH passes through orange.
   Replaced by a translucent white fill.
3. **List rows wasted a full line.** A lone "Fine" button under each card left empty rows. The
   reaction moved to an icon-only circle at the top right; the badge row exists only for the
   "you both love this" card.
4. **Tab bar showed list text through the glass.** Added a scroll-edge fade under the tab bar, on
   the scrolling screen only (first it also faded the pinned button on the start screen; scoped).
5. **Control outlines failed 3:1** in Stackyard (1.85:1 light, 2.80:1 dark). Raised to 3.30 or more.
6. **Large text did not scale.** The scale variable was resolved at the root before the override;
   moved the override to the root element. Also pinned the primary button, let the start screen
   scroll behind it, hid the donkey when it would be a speck, and fixed the search icon, which grew
   with the font size.
7. **Waiting screen:** the donkey touched the home indicator; added bottom spacing. The "Sealed"
   line's lock icon sat low; aligned to the first line.
8. **Board layout:** a platform width class leaked onto the board panels and clipped them. Fixed.
9. **Android list:** the floating action button covers part of the last card. Accepted, it is how
   Material scrolls.

**Removed one accessory:** the donkey peeking over the pointer card on the start screen. It crowded
the one element that carries the fairness idea; the donkey now lives only in the spare space below.

Not done: the independent review (the lead runs it); a screen reader pass (needs a device); an
iOS Increase Contrast and Android high-contrast variant of each token set (spec 8.8 asks for
light and dark only; research 03 suggests adding contrast variants later).

## Fonts and licenses

Self-hosted, Latin subset woff2, committed under `src/fonts/`. Nothing is loaded from the network
at render time. Facts checked against the npm package metadata on 2026-12-09.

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

Icons: Lucide static v1.89.0, ISC license (the notice is kept as a comment in each SVG in
`src/icons/`). Mascot: original, drawn in code; its license is the owner's call (see the questions).
Only the recommended direction's fonts (Bricolage Grotesque and Figtree) would ship in the app.

## How to render

```
node docs/design/render.mjs                 # everything: 34 PNGs, mascot SVGs
node docs/design/render.mjs --only meadow   # one direction
node docs/design/contrast.mjs               # contrast ratios, exit 1 on failure
```

Needs the preinstalled Playwright and Chromium (no `playwright install`). PNGs are 2x for screens
and 1.5x for boards; they are recompressed losslessly when ImageMagick `convert` is present
(about 5.3 MB in total). A direction swap is a token swap: `src/tokens/<direction>.css` (fonts,
radii, card and mascot style) plus `<direction>-light.css` and `<direction>-dark.css` (colour).
Each screen is one template in `src/screens/` shared by both platforms; chrome is built by
`src/chrome.mjs` per platform.

## Questions for the lead

These go beyond or sit at the edge of spec 7.x and are not mine to decide.

1. **Reactions as icon-only circles** on the idea list (heart, check, ban, dashed heart). Spec 7.1
   fixes the three reactions and privacy but not how they look. Labels cost a full row per card;
   the alternative is a labelled button and shorter lists. Owner to choose.
2. **A lock-in step in the blind cut.** The mockup shows tap "Cut" (reversible with "Undo"), then
   "Lock in my cut", then a waiting screen. Spec 7.4 says "privately cross off one option" without
   saying whether there is a confirm step. If not wanted, the "Undo" and lock line drop out.
3. **Copy I wrote** that states behaviour: "Sealed until Sam is in. Nobody can change a locked
   cut." (screens hide only in stage 1; see spec 7.4 "Sealed answers" and 7.1 on what hidden means),
   "Guessed from the name. Tap to change.", "You cut different ones, so nobody had to choose."
   Please confirm the wording, especially "Sealed", which the spec defers to stage 2 as a promise
   stronger than the screens can keep.
4. **Placeholder partner names** "Alex" (you) and "Sam". Real names come from the app. Avatars use
   initials; the spec does not say whether avatars could be photos.
5. **Tabs** are Tonight, Ideas, History plus an iOS search tab and an Android search bar on Ideas,
   taken from research 03 section 4, not from the spec. The tab names are research's.
6. **Android dynamic colour.** Research 03 suggests an optional "Match wallpaper" mode. Not in the
   spec, not drawn. Stackyard's chrome tint is derived from the brand seed.
7. **Title and name.** The app name and mascot name "Buri" (from research 06) appear only in
   this document and the SVG alt text, nowhere on screen.
8. **Mascot license.** The repository is AGPL-3.0. Whether the artwork should be under the same terms or kept as a trademarked logo is the owner's decision.
9. **Trademark.** Before launch, the final mascot and the name need a real search (see mascot section).

## Files

```
docs/design/
  README.md                this brief
  render.mjs               render script (screens, boards, mascot sheet, mascot SVGs)
  contrast.mjs             contrast checker for the token files
  mascot/                  buridan-mark.svg, buridan-deciding.svg, buridan-result.svg,
                           buridan-empty.svg, buridan-head.svg (original, hand-built shapes)
  png/
    boards/                stackyard.png, meadow.png, barndoor.png
    mascot-sheet.png       poses and mark, light and dark
    stackyard/             a-start, b-cut, b-cut-waiting, c-result, d-add, e-ideas
                           x ios/android x light/dark, plus two -large renders
    meadow/, barndoor/     c-result-ios-light.png and c-result-ios-dark.png
  src/
    directions.json        names, taglines and palette labels used by the boards
    mascot.mjs             donkey generator (poses and mark)
    chrome.mjs, chrome.css native chrome stand-ins and the template filler
    app.css                Buridan content components
    fonts.css, fonts/      self-hosted woff2 (13 files)
    icons/                 20 Lucide SVGs
    tokens/                base.css and <direction>.css, -light.css, -dark.css
    screens/               a-start, b-cut, c-result, d-add, e-ideas (one template each)
    board.html, board.css  direction board
```
