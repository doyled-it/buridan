# ideas-screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Dependency (read first):** this plan is built against the REAL `AppSession` on `feat/app-runtime` (draft PR #33), not the design's section 4 seam. Implementation starts only after PR #33 is merged to `main`. Before Task 1, confirm `app/src/runtime/app-session.ts`, `session-context.tsx` and `launch.ts` exist on the base branch; if PR #33 changed them again, re-read them and fix Task 4 first.

**Goal:** Native tab shell, first launch, the idea list (filter, search, reactions, "you both love this"), add and edit form, labels, starter stack and read-only rendering, in the Stackyard look, working solo and paired, proven on an Android release APK and the iOS simulator.

**Architecture:** Pure TypeScript logic modules (`core` for `guessKind` and the starter pack; `app/src/ideas/` for list derivation, form planning, label rules, starter ordering, write orchestration) each with its own tests, under thin React Native components. Screens read one `IdeasSession` adapter (`app/src/ideas/session.ts`) wrapped around the real `AppSession`, through `useSyncExternalStore`; every write is a `DraftWriter` draft sent through that adapter. Theme tokens are generated from the agreed CSS tokens into hex.

**Tech Stack:** Expo SDK 58.1.2, React Native 0.88.1, Expo Router 58 native tabs, TypeScript, Jest with `jest-expo` and `@testing-library/react-native` (already a devDependency on `main` and `feat/app-runtime`; no new test dependency), Vitest in core, `react-native-svg`, `expo-font`.

**Spec:** `docs/superpowers/specs/2026-12-12-ideas-screens-design.md` (gate D passed 2026-12-13; "design N" below means its section N). Also `2026-12-09-core-data-model.md`, `docs/design/README.md` and the mockups listed in design Appendix B (`docs/design/png/stackyard/`, sources `docs/design/src/screens/*.html`), `docs/research/03-mobile-ux.md` and `07-google-play-requirements.md`. Task procedure: Step 1 writes the listed tests, Step 2 runs them and expects FAIL, Step 3 implements the signatures, Step 4 runs and expects PASS, Step 5 commits. Run commands from the repo root with Homebrew node@22 and Homebrew pnpm on `PATH` (no corepack). Before any commit run `pnpm check` once per task (not per step); the full relay suite is not needed because no relay or pairing code changes.

## Global Constraints

- Versions: Expo SDK 58.1.2, React Native 0.88.1, Expo Router 58 (`expo-router` ~58.0.35) with native tabs, New Architecture. Tabs: Tonight, Ideas, History (plus the iOS-only search tab). Tonight and History are plain code-marked placeholders (owner, 2026-12-13, design 14.7).
- `core/src` has no React, React Native or Expo imports and no `Date`, `Math.random`, Node or DOM (ESLint enforces). Screens never touch crypto, keys, ciphers or wire layouts. All writes are `DraftWriter` drafts through `session.write`.
- Partner reactions are read only through `reactionView(state, idea, viewer)`. Never `reactionsForDrawing`, never the raw `.reactions` map (ESLint bans both in `app`). The only partner signal anywhere is the badge "You both love this".
- Idea kind is immutable (`ideaCreate(now, kind, fields)`, `ideaEdit(now, idea, fields)`). "Change kind" is create-new plus delete-old (owner decision 14.4). Field limits come from `LIMITS` (name 120, notes 2000, link 2048, cuisine 60, genre 40, label name 40, 20 labels per idea), counted in code points as `core/src/payloads.ts` does.
- Only `name` is required. Time of day and day type are stored, never shown (14.1). Untouched pre-filled fields are not sent.
- Newest first only, no other sort, no counts of reactions (14.5). Custom reaction popover (14.6). Starter pack is the 40 ideas of Appendix A as written, as a stack (14.2).
- No em dashes and no emoji anywhere (code, comments, copy, commits). Icons come from one system: a vendored Lucide subset in `app/src/icons/` with the ISC notice; no `lucide-react-native`. Tab bar icons are native chrome (SF Symbols, Material), not Lucide.
- Dependencies approved for this issue, each installed only by the task that first needs it with `pnpm --filter @buridan/app exec expo install <pkg>` (use the SDK 58 table's version, say so in the PR): `react-native-svg` 15.16.2 (Task 6), `expo-font` ~58.0.12 (Task 6), optional `expo-haptics` 58.0.8 (not planned; Task 10 leaves a no-op `tick()` seam). `expo-sqlite`, `expo-secure-store`, `expo-crypto`, `expo-device` already arrive with app-runtime. Nothing else, and no install outside the repo, without root's approval first. No state library, no gesture or animation library (swipes use `PanResponder` and RN `Animated`).
- Android: arm64 release APK with R8 minification and resource shrinking on (`app/scripts/android-build.sh`); the only raster-free art is Buri as SVG, freed on unmount; no PNG mascots (research 07, Google Play from 2027-02-15).
- Accessibility: every screen works at 200 percent text with VoiceOver and TalkBack in light and dark; targets 44 pt iOS, 48 dp Android, primary button 56, reaction button at least 44 by 58; never color alone; reduced motion replaces motion with a cross-fade.
- Gate S for this issue (owner 2026-12-14): the owner's Android phone and the iOS simulator. Checks only a real iPhone proves are "owed on a real iPhone" and not merge criteria; keychain groups, App Groups and APNs are out of scope and out of the merge criteria.
- Process: owner's git identity, Conventional Commits, no coauthor line, feature branch, never push or merge without authorization. No secrets, no `account_id`, no `wrangler` commands.

**Interface-craft quality floor items** (tasks cite them as Q1 to Q10; every UI task meets the cited ones and says so in its report):
Q1 every action acknowledged within 0.1 s by the control's own pressed or pending state; Q2 every control has default, focus, pressed, disabled and loading states, every data view has loading, empty, no-results and error states and never shows "No data" while loading; Q3 never lose input and guard double submits; Q4 undo over confirm, destructive buttons named by outcome; Q5 errors explain and point to the fix, next to the cause, words plus icon; Q6 focus moves into an opened overlay and returns on close; Q7 contrast 4.5:1 for text and 3:1 for large text and UI parts in light and dark; Q8 target sizes above, labels on every input, accessible names on icon-only buttons, status messages announced without stealing focus; Q9 reduced motion honoured, no layout shift as fonts or content arrive; Q10 one icon system, no emoji, text scales to 200 percent without clipping.

## Review Focus

Failure modes the design implies that no happy path exercises, most likely first. Each has a named test in the owning task.

1. A partner's reaction other than "both love" leaks (a `not_for_me` in an accessibility label, a toast, a popover state, or the sort). Tests: Task 14 (`derive never exposes the partner's single reaction`), Task 20, Task 31 (`rendered tree never contains a partner not_for_me`).
2. 5000 ideas: derive, filter and search stay fast, the list virtualises, one edit re-renders one row. Tests: Tasks 14, 23, device check in Task 32.
3. Long and odd names at 200 percent text: 120 code points of emoji and ZWJ sequences, right-to-left text, lone surrogates pasted in, never truncated, never crashing `guessKind` or the form. Tests: Tasks 1, 13, 16, 20, 25, 30.
4. Empty and near-empty lists: zero ideas, a filter that matches nothing, and a label filter whose label the partner removed meanwhile. Tests: Tasks 14, 22, 27.
5. A write that fails at the worst moment: first idea `maybe_saved`, `not_started`, a double tap, or the session turning read-only (space ended) while the form is open. Tests: Tasks 19, 26, 29.

## File Structure

- `core/src/guess-kind.ts`, `core/src/starter-ideas.ts` (exported from `core/src/index.ts`); tests `core/test/guess-kind.test.ts`, `core/test/starter-ideas.test.ts`.
- `app/src/ideas/`: `session.ts` (adapter), `copy.ts` (every string), `display.ts` (enum value text), `card-model.ts`, `derive.ts`, `reaction-model.ts`, `form-model.ts`, `label-ops.ts`, `starter-model.ts`, `skipped-store.ts`, `write-flow.ts`, `name.ts`, `query-store.ts`, `capabilities.ts`, and `components/` (`IdeaCard`, `ReactionButton`, `ReactionPopover`, `FilterBar`, `EmptyState`, `Skeleton`, `IdeaList`, `SwipeRow`, `FormFields`, `LabelsPanel`, `StarterStack`, `ReadOnlyNotice`).
- `app/src/theme/` (`tokens.ts` generated, `colors.generated.ts`, `contrast.ts`, `theme.tsx`, `fonts.ts`, `AppText.tsx`), `app/src/ui/` (`Button`, `Chip`, `TextField`, `Card`, `ToastHost`, `feedback.ts`, `Buri.tsx`), `app/src/icons/` (`icon-data.ts` generated, `Icon.tsx`, `ISC-LICENSE.txt`), `app/assets/fonts/`.
- Scripts: `app/scripts/gen-theme.mjs`, `app/scripts/gen-icons.mjs` (both support `--check`, chained into the app `lint` script).
- Routes in `app/src/app/`: `_layout.tsx` (modified), `onboarding.tsx`, `(tabs)/_layout.tsx`, `(tabs)/index.tsx` (Tonight), `(tabs)/ideas.tsx`, `(tabs)/history.tsx`, `(tabs)/search.tsx`, `idea/new.tsx`, `idea/[id].tsx`, `labels.tsx`, `starter.tsx`; the old `app/src/app/index.tsx` is replaced by `(tabs)/index.tsx`.
- Tests: `app/test/ideas/`, `app/test/theme/`, `app/test/ui/`, `app/test/screens/`, `app/test/a11y/`, `app/test/contract/`, shared `app/test/support/` (`fake-session.ts`, `render.tsx`, `text-scale.ts`).

## Where the design's seam differs from the real session, and the adapter's answer

| Design section 4 | Real `AppSession` (PR #33) | Adapter (`app/src/ideas/session.ts`, Task 4) |
|---|---|---|
| `model` plus a version number | `model(): ModelState` only; the model may be replaced or mutated by sync | The adapter bumps its own `version` on every `subscribe` callback and caches one `Snapshot` per version; screens never compare model identity |
| `mode: solo, paired, readonly` | `mode: 'solo' \| 'paired' \| 'readonly' \| 'lost'` plus `boot: BootState` | `editable = (mode is solo or paired) and boot === 'normal'`; `readonly` and `lost` render the read-only list; `needsOnboarding(boot)` is true for `first_launch` and `keys_present_db_empty` |
| `self { name, slot }` | `self(): { deviceId, name \| null }`, no slot | Missing and required by `reactionView`. Task 3 adds an additive `slot(): 0 \| 1` accessor to `AppSession` (the session already holds `slot` internally) |
| `partnerName` | `partner(): { deviceId, name } \| null` | `Snapshot.partnerName` |
| `write(draft): WriteOutcome` incl. `closed` | `AppWriteResult` = sync `WriteResult` (`not_started`, `space_deleted`, `payload_too_large`, `invalid_draft`, `seal_failed`, `maybe_saved` with counter) or `SoloWriteResult` or `{ ok: false, reason: 'read_only' }`; `closed` is retried inside the session | `mapWrite` folds it to `WriteOutcome` below (`seal_failed` and a stray `closed` become `not_started`; `space_deleted` becomes `read_only`; counter `bigint` becomes `number`) |
| `nowMs(): number` | `nowMs(): bigint` | adapter returns `Number(...)`; drafts take a number |
| `status` and notices | `status()`, `banner()` | not read here; the list takes a `banner` slot for pairing-screens |
| first launch | `createIdentity(name)` (name rule: 1 to 40 code points, 64 UTF-8 bytes, no control characters, else it throws `invalid_name`) | pass-through; `app/src/ideas/name.ts` pre-validates with the same rule |
| local profile for the starter progress | none | Task 18 stores the skipped set in a separate file `buridan-ui.db` via `useLaunch().openNamedDb`, keyed by device id |
| new idea id | the op key `opKey(deviceId, counter)` of its create op | `IdeasSession.ideaIdFor(counter)` |

---

### Task 1: `guessKind` in core

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `core/src/guess-kind.ts`; Modify `core/src/index.ts` (export); Test `core/test/guess-kind.test.ts`.

**Interfaces:** Produces `export function guessKind(name: string): Kind | null` (design 8). Word lists are exactly the four lists in design 8, kept in one `const WORDS: Record<Kind, readonly string[]>`.

- [ ] **Step 1: Tests (Vitest).** `every listed word alone maps to its kind` (table over the four lists, including the phrase "ice cream"); `a word belongs to one list only` (set intersection of lists is empty); `accents and case: "CAFÉ" is eat`; `punctuation is stripped: "Thai takeout!!" is eat`; `plural forms hit: "burgers" eat, "taco" is null but "tacos" eat`; `a tie is null: "Walk to the new bakery" (do vs eat) and "Pizza and a movie"`; `zero hits is null: "Dune: Part Two", "", "   "`; `highest unique score wins: "board game night" is do`; `"picnic" is eat, not do`; `120 code points of emoji and a ZWJ family sequence do not throw and return null`; `a lone surrogate does not throw` (property style: `fc` is not installed, so loop 200 random strings built from a fixed seed).
- [ ] **Step 2:** Run `pnpm --filter @buridan/core exec vitest run test/guess-kind.test.ts`. Expect FAIL (module missing).
- [ ] **Step 3: Implement** `guessKind` in `core/src/guess-kind.ts`. Normalise with `normalize('NFD')`, strip combining marks, lower-case, replace non-alphanumerics with spaces; score words by exact token or token plus or minus a trailing "s"; match phrases ("ice cream") against the space-padded string; highest strictly unique score wins, else `null`. Export from `core/src/index.ts`.
- [ ] **Step 4:** Re-run the command. Expect PASS.
- [ ] **Step 5:** `pnpm check`, then commit `feat(core): guess an idea kind from its name`.

### Task 2: Starter pack data in core

**Tier:** Haiku (mechanical transcription of a table). **Review:** Sonnet.

**Files:** Create `core/src/starter-ideas.ts`; Modify `core/src/index.ts`; Test `core/test/starter-ideas.test.ts`.

**Interfaces:** Produces `export interface StarterIdea { key: string; kind: Kind; fields: Partial<Record<FieldName, FieldValue>> }` and `export const STARTER_IDEAS: readonly StarterIdea[]` in the authored order of design Appendix A (eat 12, do 12, watch 8, chore 8). `key` is a stable slug of the name (`thai-takeout`). `fields` always holds `name`. Value mapping from Appendix A: How `Cook`=`cook`, `Order in`=`order_in`, `Go out`=`go_out`; cost `Free`=`free`; cook time `under 30 min`=`under_30`, `30 to 60 min`=`30_to_60`; cook effort `low`/`some`; Energy `Low`/`Some`/`Lots`=`low`/`some`/`lots`; Time `Under 1 hour`=`under_1h`, `1 to 3 hours`=`1_to_3h`, `Half day`=`half_day`; Place `Home`/`Out` map to the lowercase enums `home`/`out`; Format `Movie`/`Show`; Length `Short`/`Regular`/`Long`; chore effort `Light`/`Medium`/`Heavy`=`light`/`medium`/`heavy`. A cuisine of "none" is omitted. Cook time and effort appear only on `how: 'cook'` entries.

- [ ] **Step 1: Tests (Vitest).** `has 40 entries: 12 eat, 12 do, 8 watch, 8 chore`; `keys are unique`; `names are unique ignoring case`; `every entry builds a valid create draft` (`new DraftWriter(new HlcClock(0n)).ideaCreate(0, kind, fields)` does not throw, which uses the real validator); `only cooked eat entries carry cookTime and cookEffort`; `exact rows`: Thai takeout (`order_in`, `$$`, cuisine Thai), Homemade pizza (`cook`, `$`, Italian, `30_to_60`, `some`), Stargazing (`low`, `under_1h`, `out`, `free`), Clean the oven (`heavy`, `1_to_3h`), A comedy special (`show`, `regular`); `no em dash and no emoji in any name`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/core exec vitest run test/starter-ideas.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the const array and export it.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(core): add the 40 starter ideas`.

### Task 3: `AppSession.slot()` (runtime change)

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (touches the credential-grade session file, one additive line).

**Files:** Modify `app/src/runtime/app-session.ts`; Test `app/test/runtime/app-session-slot.test.ts` (reuse the existing session test helpers in `app/test/runtime/`).

**Interfaces:** Produces on `AppSession`: `slot(): 0 | 1` returning the session's existing internal `slot` variable (0 for solo and inviter, 1 for a joiner). Nothing else in the file changes. If root already added this to PR #33 before the merge, skip this task.

- [ ] **Step 1: Tests.** `slot is 0 in solo`; `slot is 1 after a joiner boots paired`; `slot is 0 for an inviter`; `slot follows a join completed while the app is open`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/runtime/app-session-slot.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `slot: () => slot` on the returned session object and the interface.
- [ ] **Step 4:** Re-run. Expect PASS; also run `pnpm --filter @buridan/app exec jest test/runtime` (no regressions).
- [ ] **Step 5:** `pnpm check`; commit `feat(app): expose the session slot to screens`.

### Task 4: The `IdeasSession` adapter, hooks and the fake session

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/session.ts`, `app/test/support/fake-session.ts`, `app/test/support/render.tsx`; Test `app/test/ideas/session.test.ts`.

**Interfaces:**
- Consumes `AppSession`, `AppWriteResult`, `Mode`, `BootState` from `app/src/runtime`; `OpDraft`, `DraftWriter`, `ModelState`, `Slot`, `opKey` from `@buridan/core`.
- Produces:
  ```ts
  export type AppSessionPort = Pick<AppSession, 'mode'|'boot'|'model'|'self'|'slot'|'partner'|'write'|'subscribe'|'drafts'|'nowMs'|'createIdentity'>;
  export type WriteOutcome =
    | { kind: 'ok'; counter: number } | { kind: 'maybe_saved'; counter: number }
    | { kind: 'not_started' } | { kind: 'invalid_draft' } | { kind: 'payload_too_large' } | { kind: 'read_only' };
  export interface Snapshot { version: number; model: ModelState; mode: Mode; boot: BootState; editable: boolean; slot: Slot; selfDeviceId: string; selfName: string | null; partnerName: string | null }
  export interface IdeasSession { snapshot(): Snapshot; subscribe(l: () => void): () => void; write(d: OpDraft): Promise<WriteOutcome>; drafts(): DraftWriter; nowMs(): number; ideaIdFor(counter: number): string; createIdentity(name: string): Promise<void> }
  export function adaptSession(app: AppSessionPort): IdeasSession;
  export function mapWrite(r: AppWriteResult): WriteOutcome;
  export function needsOnboarding(boot: BootState): boolean;
  export function IdeasSessionProvider(p: { session: IdeasSession; children: ReactNode }): ReactElement;
  export function useIdeasSession(): IdeasSession;          // throws outside the provider
  export function useSnapshot(): Snapshot;                  // useSyncExternalStore(session.subscribe, session.snapshot)
  export function AppIdeasSessionProvider(p: { children: ReactNode }): ReactElement; // adapts useLaunch().session, memoised once
  ```
  Fake (tests only): `createFakeSession(o?: { mode?; boot?; slot?; partnerName?; selfName? }): FakeSession` implementing `AppSessionPort` with a real `DraftWriter`, `applyOp` and a roster, assigning counters; extras `script(outcome)` (next write returns `maybe_saved`, `not_started`, `read_only`...), `writes: OpDraft[]`, `partnerWrites(build: (w: DraftWriter) => OpDraft[])` (applies drafts as the other device), `setMode(mode, boot?)`. `renderWithSession(ui, fake?)` wraps the provider.

- [ ] **Step 1: Tests.** `mapWrite maps ok with a bigint counter to a number`; `mapWrite folds seal_failed and closed into not_started`; `mapWrite folds space_deleted and read_only into read_only`; `mapWrite keeps maybe_saved with its counter`; `snapshot returns the same object until a subscribe callback fires, then a new one with version + 1`; `editable is true only for solo or paired with boot normal` (table over modes and boots); `needsOnboarding is true for first_launch and keys_present_db_empty only`; `ideaIdFor(3) equals opKey(deviceId, 3)`; `nowMs returns a number`; `a model that is mutated in place still produces a new snapshot version`; `fake session: a write applies to model(), notifies once, and a created idea appears in listIdeas`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/session.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the module and the fake. `useSnapshot` uses `useSyncExternalStore`; no state library.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): adapt the app session for the ideas screens`.

### Task 5: Copy table and text hygiene

**Tier:** Haiku (copy transcription). **Review:** Sonnet.

**Files:** Create `app/src/ideas/copy.ts`; Test `app/test/ideas/copy.test.ts`, `app/test/hygiene.test.ts`.

**Interfaces:** Produces `export const COPY` with a key per row of design section 7 (exact strings), `{name}` templates as functions (`added(name)`, `deleted(name)`, `unconfirmed(name)`, `noResults(kindLabel | null, labelName | null)`, `ideasCount(n)` giving "1 idea" or "n ideas", `starterProgress(position, total, kept)` giving "Idea 7 of 40 · 12 kept"), and the strings that exist only in the mockups (extract from `docs/design/src/screens/{f-first-launch,e-empty,e-ideas,d-add,g-starter,h-labels}.html`: labels sheet intro and footer, form section titles, "Done", "Skip", "Keep", "Back to the last one", "New label", "Search ideas", "Clear filters", "Starter ideas"). Strings the design does not specify are collected under `COPY.extra` and listed in the PR for the owner: placeholder line "Picking arrives in a later update", reaction failure "Could not save that reaction. Try again.", name too long "Use a shorter name", duplicate label rename "A label called {name} already exists", read-only notice "This copy is read-only.", "Could not add the label {name}. Add it from the edit screen.", "Shorten the notes."

- [ ] **Step 1: Tests.** `copy.test.ts`: one assertion per design section 7 row against the literal string (for example `COPY.bothLove === 'You both love this'`, `COPY.discard.keep === 'Keep editing'`, `COPY.unconfirmed('Thai takeout') === 'Could not confirm that Thai takeout saved. If it is missing, add it again.'`, `COPY.noResults('Watch', 'Just us') === 'No Watch ideas with the label Just us.'`, `COPY.noResults(null, null)` has no stray spaces). `hygiene.test.ts`: read every `.ts` and `.tsx` file under `app/src` and `core/src` and fail on U+2014 or any `\p{Emoji_Presentation}`; the test file reports the offending path and line.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/copy.test.ts test/hygiene.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `copy.ts` as `as const` data plus the small template functions.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): one copy table for the ideas screens`.

### Task 6: Theme tokens, contrast, and the two dependencies

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/scripts/gen-theme.mjs`, `app/src/theme/colors.generated.ts`, `app/src/theme/tokens.ts`, `app/src/theme/contrast.ts`; Modify `docs/design/src/tokens/stackyard-light.css` and `stackyard-dark.css` (add `--popover-bg`, `--popover-edge`: lifted surface and a 1 px edge; light uses the large shadow, dark a lighter surface plus the edge), `docs/design/contrast.mjs` (add the popover pairs, design 6.5 and 9), `app/package.json` (install `react-native-svg`, `expo-font`; `lint` script gains `&& node scripts/gen-theme.mjs --check`); Test `app/test/theme/tokens.test.ts`.

**Interfaces:** Produces `export type ColorName` (every `--name` of the Stackyard light and dark files, camel-cased) and `export const colors: { light: Record<ColorName, string>; dark: Record<ColorName, string> }` as hex generated by converting OKLCH with `docs/design/src/color.mjs`; `tokens.ts` exports `space = {1:4,2:8,3:12,4:16,5:24,6:32,7:48}`, `radius = { chip: 8, field: 12, card: 22, reveal: 26, sheet: 28, full: 999 }`, `typeScale = { xs: 13, sm: 15, md: 17, lg: 20, xl: 24, xxl: 32, xxxl: 44 }`, `lineHeight = { body: 1.45, tight: 1.15 }`, `motion = { press: 120, menu: 200, sheet: 300 }`, `hit = Platform.select({ ios: 44, default: 48 })`, `primaryHeight = 56`; `contrast.ts` exports `contrastRatio(a: string, b: string): number` (WCAG 2.x on hex). `gen-theme.mjs --check` exits 1 when `colors.generated.ts` is stale.

- [ ] **Step 1: Tests.** `every light token also exists in dark`; `all values are 7-char hex`; `contrastRatio of black on white is 21`; `ink on bg, surface, surface2 and chip-sel is at least 4.5 in light and dark`; `ink2 on bg is at least 4.5 in both`; `popover-edge on popover-bg is at least 3 in both`; `popover-bg differs from surface in both modes`; `edge on surface is at least 3`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/theme/tokens.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the generator, token modules and CSS additions; run `node docs/design/contrast.mjs` (exit 0) and `node app/scripts/gen-theme.mjs`. Install `react-native-svg` and `expo-font` as in Global Constraints, then `pnpm install` is only the workspace lockfile update.
- [ ] **Step 4:** Re-run the jest test, `node app/scripts/gen-theme.mjs --check` and `node docs/design/contrast.mjs`. Expect PASS and exit 0.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): Stackyard theme tokens and contrast checks`.

### Task 7: Fonts, theme provider, text, large-text and reduced-motion hooks

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/assets/fonts/` (static TTFs: Bricolage Grotesque 700; Figtree 400, 500, 600, 700; plus `OFL.txt`), `app/src/theme/fonts.ts`, `app/src/theme/theme.tsx`, `app/src/theme/AppText.tsx`, `app/test/support/text-scale.ts`; Test `app/test/theme/theme.test.tsx`.

**Interfaces:** `docs/design/src/fonts` holds only `woff2`, which React Native cannot load; source static TTFs from the fonts' SIL OFL releases once (a download the owner approves by popup; no package is added and no runtime download) and commit them with `OFL.txt`. If they cannot be obtained, ship the system font and record it for root (lead decision 1). Produces:
```ts
export const fontFamilies: { display: string; body: string; bodyMedium: string; bodySemi: string; bodyBold: string };
export function useAppFonts(): boolean;                         // expo-font useFonts over app/assets/fonts
export type Theme = { scheme: 'light' | 'dark'; colors: Record<ColorName, string>; space; radius; typeScale; hit: number };
export function ThemeProvider(p: { scheme?: 'light'|'dark'; children }): ReactElement;   // default from useColorScheme
export function useTheme(): Theme;
export function useLargeText(): boolean;                        // fontScale >= 1.5
export function useReducedMotion(): boolean;                    // AccessibilityInfo.isReduceMotionEnabled plus change listener
export function AppText(p: TextProps & { variant?: 'caption'|'small'|'body'|'title'|'heading'|'hero'; tone?: 'ink'|'ink2'|'accent'|'onAccent' }): ReactElement;
// test support
export function mockFontScale(scale: number): void;             // sets PixelRatio.getFontScale and Dimensions fontScale; returns nothing, restored in afterEach by the caller
```
Display face on `title` and above, body face below; display text sets `maxFontSizeMultiplier={2}`, body text no cap.

- [ ] **Step 1: Tests.** `AppText title uses the display family and body uses Figtree`; `ThemeProvider scheme dark gives the dark ink`; `useLargeText is false at 1.0 and true at 1.5 and 2.0`; `useReducedMotion follows AccessibilityInfo and its change event`; `AppText never sets numberOfLines`; `hit is 44 on ios and 48 on android` (Platform mock).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/theme/theme.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement** the modules. Quality floor: Q7, Q9, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): fonts, theme provider and text primitives`.

### Task 8: Icons (vendored Lucide subset) and Buri

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Modify `app/package.json` (the `lint` script also gains `&& node scripts/gen-icons.mjs --check`); Create `app/scripts/gen-icons.mjs`, `app/src/icons/icon-data.ts` (generated), `app/src/icons/Icon.tsx`, `app/src/icons/ISC-LICENSE.txt` (the Lucide ISC notice, copied from the notice shipped with `docs/design/src/icons` or Lucide's licence text), `app/src/ui/Buri.tsx`; Test `app/test/ui/icons.test.tsx`.

**Interfaces:** Produces `export type IconName` = the union of the icons this issue uses: `utensils-crossed footprints clapperboard brush-cleaning package cooking-pot map-pin undo-2 heart thumbs-up ban smile-plus check plus search tag trash-2 pencil chevron-right chevron-left x link lightbulb moon history triangle-alert sparkles arrow-left`; `export function Icon(p: { name: IconName; size?: number; color?: string; accessibilityLabel?: string }): ReactElement` (decorative by default: `accessible={false}` and hidden from the accessibility tree unless a label is given; stroke width 2, `currentColor` replaced by `color`); `export function Buri(p: { pose: 'empty'|'mark'; size: number; accessibilityLabel?: string }): ReactElement` ported from `docs/design/mascot/buridan-empty.svg` and `buridan-mark.svg` with fills from the theme's `--m-*` tokens (add the `m*` tokens to the generated colors if Task 6 did not expose them). Generator reads `docs/design/src/icons/*.svg` for exactly the `IconName` list and `--check` fails when `icon-data.ts` is stale.

- [ ] **Step 1: Tests.** `every IconName has path data`; `Icon renders an svg with the requested size`; `a decorative Icon is hidden from accessibility and a labelled one is exposed as an image`; `ISC-LICENSE.txt exists and names Lucide`; `no file under app/src imports lucide-react-native`; `Buri empty renders at 120 and warns nothing`; `Buri unmounts without leaving timers` (render, unmount, `jest.getTimerCount() === 0`).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ui/icons.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement** generator, `Icon`, `Buri`. Run `node app/scripts/gen-icons.mjs`. Quality floor: Q8, Q10 (Buri is never used below 32 px, per `docs/design/README.md`; it is an SVG, never a bitmap).
- [ ] **Step 4:** Re-run plus `node app/scripts/gen-icons.mjs --check`. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): vendored Lucide icon subset and the Buri mascot`.

### Task 9: UI primitives (Button, Chip, TextField, Card)

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ui/Button.tsx`, `Chip.tsx`, `TextField.tsx`, `Card.tsx`; Test `app/test/ui/primitives.test.tsx`.

**Interfaces:**
```ts
export function Button(p: { label: string; onPress: () => void; variant?: 'primary'|'secondary'|'quiet'|'destructive'; icon?: IconName; disabled?: boolean; loading?: boolean; onDisabledPress?: () => void; testID?: string }): ReactElement;
export function Chip(p: { label: string; selected?: boolean; onPress?: () => void; role?: 'radio'|'checkbox'|'button'|'text'; icon?: IconName; disabled?: boolean; dashed?: boolean; testID?: string }): ReactElement;
export function TextField(p: { label: string; value: string; onChangeText: (t: string) => void; error?: string; hint?: string; multiline?: boolean; maxCodePoints?: number; onFocus?; autoFocus?: boolean; testID?: string }): ReactElement; // forwardRef to the TextInput
export function Card(p: { children; style? }): ReactElement;
```
Selected chips show a check icon plus the Hay fill (`chipSel`), never fill alone. A disabled Button stays focusable for a screen reader, exposes `accessibilityState.disabled`, and calls `onDisabledPress` (used for the "Give it a name" reason). `loading` replaces the label with an indicator but keeps the accessible name and ignores presses (double-tap guard).

- [ ] **Step 1: Tests.** `Button primary has minHeight 56 and others at least hit`; `Chip radio exposes role radio with checked state and shows a check icon when selected`; `Chip checkbox exposes checked`; `a disabled Button ignores onPress but calls onDisabledPress`; `a loading Button ignores a second press`; `TextField links its label, shows the error text with an icon and sets accessibilityHint`; `TextField counts code points: 120 emoji is at the limit, 121 shows no more input`; `every primitive has a pressed style` (style function receives `pressed: true`).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ui/primitives.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q2, Q3, Q5, Q7, Q8, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): button, chip, text field and card primitives`.

### Task 10: Toast host, announcements and the feedback seam

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ui/ToastHost.tsx`, `app/src/ui/feedback.ts`; Test `app/test/ui/toast.test.tsx`.

**Interfaces:** `ToastHost({ children })` provides context; `useToast(): { show(t: { message: string; actionLabel?: string; onAction?: () => void; durationMs?: number }): void; dismiss(): void }`; default duration 6000 ms, 15000 ms when a screen reader is on; a new toast replaces the old; `announce(message: string): void` (iOS `AccessibilityInfo.announceForAccessibility`, Android `accessibilityLiveRegion="polite"` on the toast text); `feedback.ts` exports `tick(): void` (a no-op seam; haptics are deferred, no `expo-haptics`).

- [ ] **Step 1: Tests.** `show renders the message and the Undo action`; `pressing the action calls onAction once and dismisses`; `auto-dismisses after 6000 ms (fake timers)`; `lasts 15000 ms with a screen reader on`; `a second toast replaces the first`; `announces the message without moving focus` (spy on `announceForAccessibility`); `reduced motion: no animated value is started` (reduced motion mocked on); `unmount clears the timer`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ui/toast.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q4, Q6 (focus is not stolen), Q8, Q9.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): toast host with undo and announcements`.

### Task 11: Root layout, native tabs and placeholders

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Modify `app/src/app/_layout.tsx` (keep `import '../runtime'` FIRST; a test pins it), `app/test/index.test.tsx`; Create `app/src/app/(tabs)/_layout.tsx`, `(tabs)/index.tsx` (Tonight), `(tabs)/history.tsx`, `(tabs)/ideas.tsx` (stub until Task 24), `(tabs)/search.tsx` (stub until Task 24); Delete `app/src/app/index.tsx`; Test `app/test/screens/shell.test.tsx`.

**Interfaces:** `_layout` order: `SessionGate` (existing) > `AppIdeasSessionProvider` > `ThemeProvider` > fonts gate (renders only a theme-background `View` until `useAppFonts()` is true, so no layout shift) > `ToastHost` > `Stack` with `Stack.Protected guard={needsOnboarding(boot)}` around `onboarding` and `guard={!needsOnboarding(boot)}` around `(tabs)`, `idea/new`, `idea/[id]`, `labels`, `starter`. The tabs layout uses `NativeTabs` with triggers `index` (label "Tonight"), `ideas` ("Ideas"), `history` ("History"), and on iOS a fourth trigger `search` with `role="search"`; icons are SF Symbols and Material icons (native chrome). Verify these exact Expo Router 58.0.35 APIs (`NativeTabs`, `Stack.Protected`, the search role) in `node_modules/expo-router` before coding; if one is absent, use the nearest stable equivalent and record it in the report (iOS search then falls back to an in-list field, Task 24). Tonight and History render `Buri pose="empty"` size 120 plus "Picking arrives in a later update", with a code comment `placeholder: replaced by decide-screens`. The runtime-check link (`process.env.EXPO_PUBLIC_RUNTIME_CHECK === '1' ? <Link href="/runtime-check">` as it is in the old `index.tsx`) moves unchanged into Tonight so the debug route stays reachable; the Metro gate test must still pass.

- [ ] **Step 1: Tests.** `the root layout imports ../runtime first` (existing pin, updated path); `with boot first_launch the onboarding route is the only reachable group` (guard values asserted through the layout's rendered `Stack.Protected` props or Expo Router test helpers); `with boot normal the tabs are reachable and onboarding is not`; `Tonight and History render the placeholder line and the Buri image`; `the tab labels are Tonight, Ideas, History`; `the runtime-check link renders only with the flag` (set and unset `process.env` before import); `fonts not loaded renders the background only and no text`. Replace the two old `index.test.tsx` assertions with these.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/shell.test.tsx test/metro-config.test.ts test/index.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q2, Q6, Q9, Q10; native chrome stays native (design 3).
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): native tab shell with Tonight and History placeholders`.

### Task 12: First launch

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/name.ts`, `app/src/app/onboarding.tsx`; Test `app/test/ideas/name.test.ts`, `app/test/screens/onboarding.test.tsx`.

**Interfaces:** `validateDisplayName(raw: string): { ok: true; name: string } | { ok: false; reason: 'empty' | 'too_long' | 'bad_chars' }` with the session's own rule (trim, 1 to 40 code points, at most 64 UTF-8 bytes, no control characters or lone surrogates); screen copy from `COPY` (design 6.2): Buri mark, title, promise line, field "What should your partner call you?" with hint "Only your partner sees this. There is no account.", primary "Start our list", quiet "My partner already started one" (navigates to a `/join` route that does not exist yet: render it disabled with the hint text "Joining arrives in a later update" in `COPY.extra`; pairing-screens enables it). Start calls `session.createIdentity(name)`; the field starts empty; at 200 percent (`useLargeText`) the mascot and second paragraph are removed and the page scrolls with the buttons pinned.

- [ ] **Step 1: Tests.** `name`: `trims and accepts "Alex"`; `rejects empty and spaces`; `rejects 41 code points`; `accepts 40 code points of ASCII`; `rejects 40 emoji because it is over 64 bytes (reason too_long)`; `rejects a control character`; `a lone surrogate is bad_chars`. Screen: `Start is disabled until one character and a tap while disabled reads the reason`; `Start calls createIdentity with the trimmed name once even on a double tap`; `a rejected createIdentity (invalid_name) shows "Use a shorter name" and keeps the text`; `the field is empty by default`; `at font scale 2 the Buri image and the second paragraph are absent and the buttons are outside the scroll view`; `after success the screen does not navigate itself` (the layout guard flips).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/name.test.ts test/screens/onboarding.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q2, Q3, Q5, Q8, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): first launch name screen`.

### Task 13: Display text and card model

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/display.ts`, `app/src/ideas/card-model.ts`; Test `app/test/ideas/card-model.test.ts`.

**Interfaces:**
```ts
export function displayValue(field: FieldName, value: FieldValue): string | null;   // 'order_in' -> 'Order in', 'low' (energy) -> 'Low energy', 'under_1h' -> 'Under 1 hour', '$$' -> '$$', null -> null
export const KIND_LABEL: Record<Kind, string>;                                          // Eat, Do, Watch, Chore
export interface ChipSpec { key: string; text: string }
export function cardChips(view: IdeaView, lastDoneDate: string | null, labelNames: string[]): { kind: ChipSpec[]; labels: ChipSpec[]; overflow: number };
export function cardA11yLabel(p: { view: IdeaView; chips: ChipSpec[]; mine: Reaction | null; bothLove: boolean; byline: string | null }): string;
```
Chips (design 6.3): eat how, cost, cuisine; do place, energy, time; watch format, length, genre; chore effort and "Last done in {Month}" from `lastDoneDate` (`YYYY-MM-DD`; omitted when null); null values are skipped; at most 3 kind chips; label chips show the first 2 and the rest collapse into `overflow` ("+N", which opens edit).

- [ ] **Step 1: Tests.** `eat shows how, cost, cuisine in that order and skips a null cuisine`; `do shows place, energy and time`; `watch shows format, length and genre`; `chore shows effort and Last done in October for 2026-10-04`; `chore without history shows only effort`; `three labels give two label chips and overflow 1`; `a11y label reads "Thai takeout, Eat, Order in, $$, Thai. Your reaction: love it. You both love this."`; `a11y label for no reaction omits the reaction sentence`; `a 120 code point emoji name appears whole in the label`; `displayValue covers every enum value of FIELD_SPECS` (loop all enum fields, none return `undefined`).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/card-model.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): card chips and display text`.

### Task 14: List derivation, search and filters

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/derive.ts`, `app/src/ideas/query-store.ts`; Test `app/test/ideas/derive.test.ts`.

**Interfaces:**
```ts
export interface Filters { kind: Kind | null; labelIds: readonly string[]; query: string }
export interface IdeaRow { id: string; view: IdeaView; mine: Reaction | null; bothLove: boolean; lastDone: string | null; labelNames: string[]; addedByPartner: boolean; stamp: string }
export function deriveRows(model: ModelState, slot: Slot, f: Filters): IdeaRow[];            // newest first, no other sort
export function listState(model: ModelState, f: Filters): 'loading' | 'empty' | 'no_results' | 'list';   // never 'loading' from here; screens pass loading separately
export function pruneFilters(f: Filters, existingLabelIds: readonly string[]): Filters;
export function normalizeForSearch(s: string): string;                                       // NFD, strip marks, lower-case, collapse spaces
export function describeNoResults(f: Filters, labelNames: Record<string, string>): { kind: string | null; label: string | null };
export function createQueryStore(): { get(): string; set(q: string): void; subscribe(l: () => void): () => void };   // shared by the iOS search tab and the list
```
`deriveRows` uses `listIdeas`, `reactionView`, `listLabels` and (chores only) `lastDone`; the row `stamp` is the greatest `changed` hlc plus labels, `mine` and `bothLove`, so a memoised row re-renders only when one of those changes. Search matches name, cuisine, genre and label names; all query words must appear (case and accent insensitive). Labels combine with AND; one kind.

- [ ] **Step 1: Tests.** `newest first: the idea created last is first`; `a deleted idea never appears`; `kind filter keeps only that kind`; `two labels combine with AND`; `search is case and accent insensitive: "cafe" finds "Café crawl"`; `search matches cuisine, genre and label names`; `search of two words requires both`; `derive never exposes the partner's single reaction: with the partner at not_for_me the row has mine null and bothLove false, and no field of the row contains "not_for_me"`; `bothLove is true only when both love`; `addedByPartner is true for the other slot`; `pruneFilters drops a label id the partner removed`; `listState: empty with no ideas, no_results when the filter matches nothing, list otherwise`; `describeNoResults names kind and label`; `5000 ideas: deriveRows with a kind filter and a query finishes under 300 ms` (build with real `DraftWriter` and `applyOp`); `stamp changes for exactly the edited row among 100`; `normalizeForSearch does not throw on emoji, a lone surrogate or 120 code points of ZWJ sequences`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/derive.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check` (includes the ESLint bans on `.reactions` and `reactionsForDrawing`); commit `feat(app): derive the idea list, filters and search`.

### Task 15: Reaction model and optimistic overlay

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/reaction-model.ts`; Test `app/test/ideas/reaction-model.test.ts`.

**Interfaces:**
```ts
export interface ReactionItem { value: Reaction | null; label: string; glyph: IconName }
export function reactionButton(current: Reaction | null): { label: string; glyph: IconName };   // null -> 'React' + smile-plus; love 'Love it' heart; fine 'Fine' thumbs-up; not_for_me 'Not for me' ban
export function reactionItems(kind: Kind, current: Reaction | null): ReactionItem[];            // Love it, Fine, Not for me (never on chores), Clear (only when set)
export interface ReactionOverlay { get(id: string): Reaction | null | undefined; set(id: string, v: Reaction | null): void; clear(id: string): void; subscribe(l: () => void): () => void }
export function createReactionOverlay(): ReactionOverlay;
```
- [ ] **Step 1: Tests.** `chore items omit Not for me`; `eat items include all three and no Clear when unset`; `Clear appears when a reaction is set`; `a chore holding not_for_me shows it on the button and offers Clear, Love it and Fine`; `button label is React when empty`; `overlay set then get returns the optimistic value and clear removes it`; `overlay notifies subscribers on set and clear`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/reaction-model.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): reaction items and optimistic overlay`.

### Task 16: Form model (state, defaults, validation, save plan)

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/form-model.ts`; Test `app/test/ideas/form-model.test.ts`.

**Interfaces:**
```ts
export interface FormState { mode: 'create' | 'edit'; ideaId: string | null; kind: Kind; kindSource: 'guess'|'filter'|'last'|'default'|'user'|'existing'; name: string; values: Partial<Record<FieldName, FieldValue>>; touched: ReadonlySet<FieldName>; link: string; notes: string; labels: string[]; baseline: IdeaView | null }
export type FormAction = { type: 'name'; value: string } | { type: 'kind'; kind: Kind } | { type: 'field'; field: FieldName; value: FieldValue } | { type: 'link'; value: string } | { type: 'notes'; value: string } | { type: 'labels'; ids: string[] };
export function initialCreate(p: { filterKind: Kind | null; lastKind: Kind | null; initialName?: string }): FormState;   // kind: filter chip, else last used, else eat
export function initialEdit(view: IdeaView): FormState;
export function formReducer(s: FormState, a: FormAction): FormState;      // a name change re-runs guessKind until the person taps a kind chip
export function visibleFields(s: FormState): FieldName[];                 // by KIND_DEFAULTS and fieldAppliesTo; never name, link, notes (own controls), timeOfDay or dayType: effectively the kind's enum fields plus cuisine and genre; cookTime and cookEffort only when how is cook
export function displayedValue(s: FormState, f: FieldName): FieldValue;   // touched value, else baseline, else KIND_DEFAULTS
export type FormErrors = Partial<Record<'name' | 'link' | 'notes' | FieldName, string>>;
export function validateForm(s: FormState): { ok: true } | { ok: false; errors: FormErrors };
export interface SavePlan { create?: { kind: Kind; fields: Partial<Record<FieldName, FieldValue>> }; edit?: { idea: string; fields: Partial<Record<FieldName, FieldValue>> }; labelAdds: string[]; labelRemoves: string[]; newLabels: string[] }
export function toSavePlan(s: FormState): SavePlan | null;                // null when an edit changed nothing
export function isDirty(s: FormState): boolean;
export function planChangeKind(view: IdeaView, newKind: Kind, mine: Reaction | null): { create: { kind: Kind; fields: Partial<Record<FieldName, FieldValue>> }; labelAdds: string[]; reaction: Reaction | null }
```
Rules (design 6.4): create sends `name` (trimmed) plus touched visible fields plus non-empty link and notes; untouched defaults are not sent; a kind change re-fills untouched fields and drops touched fields the new kind lacks (shared fields such as cost keep their value); edit sends only fields whose value differs from `view.fields` (a cleared link or notes becomes `null`); a name of only spaces fails with `COPY` "Give it a name"; text limits are counted in code points; a link that does not parse as http or https fails with a field error; `planChangeKind` carries name, link, notes, labels, fields present in both kinds with the baseline's values, and the person's own reaction (`not_for_me` is dropped when the new kind is chore).

- [ ] **Step 1: Tests.** `create with only a name sends only name`; `a touched cost is sent and an untouched default is not`; `cook time and effort appear only when how is cook and are not sent otherwise`; `typing "Thai takeout" guesses eat; a later tap on Chore stops the guess for later typing`; `no match keeps the filter kind, else the last kind, else eat`; `changing kind swaps visible fields and re-fills defaults for untouched ones`; `timeOfDay and dayType are never visible nor sent`; `edit diffs against ideaView: only the changed field is in the plan`; `clearing notes in edit plans notes: null`; `an edit that changed nothing returns a null plan and isDirty is false`; `a 121 code point name fails; 120 emoji passes`; `a pasted lone surrogate fails with a field error and does not throw`; `newline in name fails`; `a javascript: link fails, https passes`; `labels diff gives labelAdds and labelRemoves`; `planChangeKind drops a partner-visible reaction by carrying only mine and drops not_for_me for chore`; `planChangeKind keeps cost when eat becomes do and drops how`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/form-model.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** (imports `guessKind`, `FIELD_SPECS`, `KIND_DEFAULTS`, `fieldAppliesTo`, `LIMITS` from core).
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): idea form model and save plan`.

### Task 17: Label operations

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/label-ops.ts`; Test `app/test/ideas/label-ops.test.ts`.

**Interfaces:**
```ts
export function labelCounts(model: ModelState): Map<string, number>;                         // live non-deleted ideas per label id, via listIdeas
export function planNewLabel(labels: LabelView[], raw: string): { kind: 'select'; id: string } | { kind: 'create'; name: string } | { kind: 'invalid'; reason: 'empty' | 'too_long' };
export function planRename(labels: LabelView[], id: string, raw: string): { ok: true; name: string } | { ok: false; reason: 'empty' | 'too_long' | 'duplicate' };
export function attachLimit(selectedIds: readonly string[]): { atLimit: boolean; message: string | null };   // 20 per idea, "An idea can have 20 labels"
```
Name rules: trim, 1 to `LIMITS.labelName` code points; a name equal to an existing label ignoring case selects it (design 6.7); rename to another label's name is `duplicate`. Removal is `labelEdit(now, id, { removed: true })` built by Task 19.

- [ ] **Step 1: Tests.** `counts ignore deleted ideas`; `a new name equal to "just us" ignoring case selects std:just-us`; `trims and creates "Rainy day"`; `rejects empty and 41 code points`; `accepts 40 emoji code points`; `rename to its own name is ok, to a different label's name is duplicate`; `atLimit is true at 20 selected and gives the message`; `starter labels can be renamed and removed like any label` (planRename on std ids ok).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/label-ops.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): label rules`.

### Task 18: Starter stack model and skipped-set store

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/starter-model.ts`, `app/src/ideas/skipped-store.ts`; Test `app/test/ideas/starter-model.test.ts`, `app/test/ideas/skipped-store.test.ts`.

**Interfaces:**
```ts
export function orderStarter(): readonly StarterIdea[];                                       // round robin eat, do, watch, chore, then the rest; the first 4 cards cover every kind
export function remainingCards(existing: readonly IdeaView[], skipped: ReadonlySet<string>): StarterIdea[];   // drops names equal (case and accent insensitive) to a non-deleted idea, and skipped keys
export function starterProgress(existing: readonly IdeaView[], skipped: ReadonlySet<string>): { position: number; total: 40; kept: number };
export type StarterAction = { key: string; action: 'keep'; ideaId: string } | { key: string; action: 'skip' };
export interface SkippedStore { load(deviceId: string): Promise<string[]>; save(deviceId: string, keys: string[]): Promise<void> }
export function createMemorySkippedStore(): SkippedStore;
export function createSqliteSkippedStore(db: SqlDb): SkippedStore;   // table starter_skipped(device_id TEXT, key TEXT, PRIMARY KEY (device_id, key)); use the SqlDb methods in core/src/sync ports
```
Keying by device id means a wiped copy (new identity) starts clean without touching the runtime.

- [ ] **Step 1: Tests.** `orderStarter has 40 cards and the first 4 cover all kinds and the first 10 as well`; `a card matching an existing idea ignoring accent and case is not shown`; `a deleted idea does not hide its card`; `a skipped key is not shown`; `progress position counts decided cards plus one and kept counts starter names present`; memory store: `save then load round trips and is per device id`; sqlite store with a fake `SqlDb`: `creates its table once, saves a set and loads it, and a second device id sees none`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/starter-model.test.ts test/ideas/skipped-store.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): starter stack model and skipped-set store`.

### Task 19: Write flow (save, delete, restore, react, change kind, reconcile)

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (data-loss paths).

**Files:** Create `app/src/ideas/write-flow.ts`; Test `app/test/ideas/write-flow.test.ts`.

**Interfaces:**
```ts
export type SaveResult =
  | { status: 'saved'; ideaId: string }
  | { status: 'saved_unconfirmed'; ideaId: string; counter: number }
  | { status: 'partial'; ideaId: string; failedLabels: string[] }
  | { status: 'failed'; reason: 'not_started' | 'invalid_draft' | 'payload_too_large' | 'read_only'; field?: 'notes' | 'name' };
export function saveIdea(s: IdeasSession, plan: SavePlan): Promise<SaveResult>;       // newLabels via labelCreate first (ids by ideaIdFor), then ideaCreate or ideaEdit, then labelAdd and labelRemove (real signatures `labelAdd(nowMs, state: ModelState, idea, label): OpDraft | null` and `labelRemove(nowMs, state, idea, label)`: read the live ModelState from the snapshot after the create or edit write resolves, skip a `null` return, and `labelAdd` throws RangeError at the 20-label limit, already guarded by `attachLimit`); a RangeError from DraftWriter becomes invalid_draft
export function deleteIdea(s: IdeasSession, id: string): Promise<WriteOutcome>;
export function restoreIdea(s: IdeasSession, id: string): Promise<WriteOutcome>;
export function setReaction(s: IdeasSession, overlay: ReactionOverlay, id: string, v: Reaction | null): Promise<WriteOutcome>;   // overlay set before the write, cleared when it resolves, reverted on failure
export function changeKind(s: IdeasSession, view: IdeaView, newKind: Kind, mine: Reaction | null): Promise<{ status: 'changed'; newId: string } | { status: 'failed'; reason: string }>;   // create new first, then delete old
export function undoChangeKind(s: IdeasSession, oldId: string, newId: string): Promise<WriteOutcome>;
export function removeLabel(s: IdeasSession, id: string): Promise<WriteOutcome>;       // labelEdit removed: true
export function confirmSaved(s: IdeasSession, ideaId: string, o: { waitMs: number; setTimer: (f: () => void, ms: number) => () => void }): Promise<'confirmed' | 'missing'>;   // present at any snapshot: confirmed; solo mode and absent now: missing; paired: missing after waitMs (20000)
```
- [ ] **Step 1: Tests (fake session).** `create sends ideaCreate then labelAdd for each chosen label with the id from the counter`; `a new label is labelCreate then ideaCreate then labelAdd`; `a failed labelAdd after a saved idea returns partial with the label names`; `not_started leaves nothing saved and returns failed not_started`; `maybe_saved returns saved_unconfirmed with the counter and is not retried`; `confirmSaved: present after a reload is confirmed; absent in solo is missing at once; absent in paired is missing only after waitMs`; `read_only while saving returns failed read_only and the plan is untouched`; `invalid text becomes invalid_draft, not a thrown error`; `payload_too_large reports field notes when notes are set`; `edit sends only plan.edit.fields`; `setReaction applies the overlay before the write resolves and reverts it on not_started`; `setReaction on a chore never sends not_for_me`; `changeKind creates the new idea with name, link, notes, labels, shared fields and my reaction, then deletes the old one`; `changeKind where the delete fails leaves both ideas and returns failed`; `undoChangeKind restores the old idea and deletes the new one`; `removeLabel sends labelEdit removed true`; `two rapid saveIdea calls with the same plan write once` (in-flight guard keyed by plan).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/write-flow.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.** Counters become ids through `IdeasSession.ideaIdFor`; drafts come from `session.drafts()` per use.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): write flow for ideas, labels and reactions`.

### Task 20: Idea card and reaction button

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/IdeaCard.tsx`, `ReactionButton.tsx`; Test `app/test/ideas/idea-card.test.tsx`.

**Interfaces:**
```ts
export const IdeaCard: React.MemoExoticComponent<(p: { row: IdeaRow; editable: boolean; partnerName: string | null; onEdit: (id: string) => void; onDelete: (id: string) => void; onReact: (id: string, anchor: Anchor) => void; onOverflow: (id: string) => void }) => ReactElement>;   // memo compares row.stamp, editable, partnerName and font scale class
export function ReactionButton(p: { current: Reaction | null; disabled?: boolean; onPress: (anchor: Anchor) => void; label: string }): ReactElement;   // at least 44 by 58, glyph plus visible label
export type Anchor = { x: number; y: number; width: number; height: number };
```
Card: kind icon tile (hidden when `useLargeText()`), name in the display face with no `numberOfLines`, up to three kind chips, label chips and "+N", the badge `COPY.bothLove` with the heart glyph only when `row.bothLove`, byline "{partner} added this" (square avatar shape) only when `addedByPartner` and a partner name exists; one accessible element with `accessibilityLabel` from `cardA11yLabel` and `accessibilityActions` Edit, Delete, React (hidden when not `editable`); the reaction button is hidden when not `editable`. Each render calls `cardChips` once through a module-level function `cardModelFor` so the test can count renders.

- [ ] **Step 1: Tests.** `renders name, chips and the reaction label`; `shows You both love this only when bothLove`; `a row where the partner holds not_for_me looks identical to one with no partner reaction` (snapshot of both trees equal, privacy); `accessibility label reads the full sentence and actions are Edit, Delete and React`; `activating the custom action Delete calls onDelete`; `editable false hides the reaction button and the actions`; `at font scale 2 the kind tile is absent and the reaction button follows the name in tree order`; `a 120 code point emoji and ZWJ name renders whole with no numberOfLines`; `right-to-left text renders without throwing`; `reaction button measures at least 44 by 58`; `re-render with an equal stamp does not call cardModelFor again`; `byline shows for a partner idea and not for my own`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/idea-card.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q2, Q7, Q8, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): idea card and reaction button`.

### Task 21: Reaction popover

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/ReactionPopover.tsx`; Test `app/test/ideas/reaction-popover.test.tsx`.

**Interfaces:** `ReactionPopover(p: { visible: boolean; anchor: Anchor | null; kind: Kind; current: Reaction | null; onChoose: (v: Reaction | null) => void; onClose: () => void; restoreFocusTo: React.RefObject<View | null> }): ReactElement` built on RN `Modal` (transparent), positioned under the anchor and clamped to the screen, items from `reactionItems`, `accessibilityRole="menu"` with `menuitem` rows, 1 px `popoverEdge` border on `popoverBg`, large shadow in light, no shadow plus the edge in dark (owner nit); closes on choice, on outside press and on hardware back; announces "{label} selected" or "Reaction cleared"; moves focus to the first item on open and back to the button on close (`AccessibilityInfo.setAccessibilityFocus`); `tick()` on choice.

- [ ] **Step 1: Tests.** `chore popover has no Not for me`; `Clear shows only when a reaction is set`; `choosing Love it calls onChoose('love') and onClose once`; `Clear calls onChoose(null)`; `an outside press closes without choosing`; `the popover is clamped inside a 360 by 640 window when the anchor is at the bottom edge`; `announces the new state`; `focus returns to the button on close` (spy on `setAccessibilityFocus` with the ref); `dark scheme uses popoverEdge and popoverBg and no elevation`; `items are menuitems with accessibility labels`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/reaction-popover.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q6, Q7, Q8, Q9.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): reaction popover`.

### Task 22: Filter bar and list states

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/FilterBar.tsx`, `EmptyState.tsx`, `Skeleton.tsx`; Test `app/test/ideas/filter-bar.test.tsx`.

**Interfaces:**
```ts
export function FilterBar(p: { kind: Kind | null; onKind: (k: Kind | null) => void; labelCount: number; onOpenLabels: () => void; anyFilter: boolean; onClear: () => void }): ReactElement;   // radio group All, Eat, Do, Watch, Chore (checked state plus check icon), a Labels chip, "Clear filters"
export function EmptyState(p: { variant: 'empty' | 'no_results'; noResultsText?: string; onAdd?: () => void; onBrowseStarter?: () => void; onClear?: () => void; editable: boolean }): ReactElement;
export function Skeleton(): ReactElement;   // three card outlines, no animation under reduced motion
```
Empty: Buri empty pose, title and body from `COPY`, primary "Add an idea", quiet "Browse starter ideas" (both hidden when not editable); no-results: the one-line text and "Clear filters"; the empty list never shows while loading (the screen passes `loading` to show `Skeleton`).

- [ ] **Step 1: Tests.** `kind chips form a radio group with one checked`; `tapping the checked kind keeps it (All is how you clear)`; `Clear filters shows only when anyFilter`; `Labels chip shows the selected count in its accessible name`; `empty state shows both actions when editable and none when read-only`; `no-results shows the passed sentence and Clear filters`; `Skeleton has three outlines and is hidden from screen readers with a loading label on the list`; `a filter bar at font scale 2 wraps its chips and keeps 48 dp targets`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/filter-bar.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q2, Q8, Q9, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): filter bar and empty, no-results and loading states`.

### Task 23: Idea list with swipe actions

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/IdeaList.tsx`, `SwipeRow.tsx`; Test `app/test/ideas/idea-list.test.tsx`.

**Interfaces:**
```ts
export function IdeaList(p: { rows: IdeaRow[]; loading: boolean; editable: boolean; partnerName: string | null; header?: ReactElement; banner?: ReactNode; empty: ReactElement; onEdit; onDelete; onReact; onOverflow }): ReactElement;   // FlatList, keyExtractor row.id, no getItemLayout, initialNumToRender 12, windowSize 7, removeClippedSubviews on Android
export function swipeDecision(dx: number, vx: number, width: number): 'open' | 'close';   // pure
export function SwipeRow(p: { children; onDelete: () => void; enabled: boolean }): ReactElement;   // PanResponder plus Animated; a visible Delete button when open; cross-fade only under reduced motion
```
`editable={false}` renders the same cards with no reaction button, no swipe, no actions (design 6.8; pairing-screens reuses the component with `soloCopy()` or `endedCopy().model`). Swipe-left reveals "Delete"; deleting shows no confirm (Q4); every swipe has the custom action equivalent from Task 20.

- [ ] **Step 1: Tests.** `renders 5000 rows without mounting them all` (rendered card count is below 60); `keyExtractor is the idea id`; `loading shows the skeleton, not the empty element`; `no rows and not loading shows the empty element`; `editable false: no swipe responder, no reaction buttons, same card text`; `swipeDecision opens past 40 percent of the width or at a fast leftward velocity and closes otherwise`; `one edited row re-renders one card` (spy `cardModelFor` call counts across a list of 50 after a one-idea edit); `the banner slot renders above the first card`; `deleting a row calls onDelete with its id and no dialog opens`; `reduced motion: opening the swipe sets no running Animated timing`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/idea-list.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q2, Q4, Q8, Q9.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): idea list with swipe actions`.

### Task 24: Ideas tab screen and search tab

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Modify `app/src/app/(tabs)/ideas.tsx`, `(tabs)/search.tsx`; Create `app/src/ideas/use-ideas-list.ts`; Test `app/test/screens/ideas-screen.test.tsx`.

**Interfaces:** `useIdeasList(): { rows: IdeaRow[]; filters: Filters; setKind(k: Kind | null): void; toggleLabel(id: string): void; setQuery(q: string): void; clear(): void; state: ReturnType<typeof listState> | 'loading'; noResultsText: string | null }` memoised on `snapshot.version` and the filters; filters are local state, the query lives in `createQueryStore` (one module instance in `app/src/ideas/query-store.ts`) so the iOS search tab and the list agree. The screen wires `IdeaList`, `FilterBar`, `ReactionPopover`, toolbar `+` (iOS, Expo Router toolbar API verified in the installed version) or FAB "Add idea" (Android), an Android Material-style search bar in the list header (iOS uses the search tab; if the system search tab API was absent in Task 11, show the same bar on iOS too), the toolbar menu item "Starter ideas" until the pack is exhausted, delete with toast `COPY.deleted(name)` and Undo (`restoreIdea`), reactions through `setReaction`, `maybe_saved` captions "Checking that this saved" on the new card (via `confirmSaved`; on `missing` the card is removed and the `COPY.unconfirmed` message with "Add again" reopens the form with the text), and `pruneFilters` whenever the label list changes.

- [ ] **Step 1: Tests (fake session).** `shows the skeleton until the first snapshot then the list`; `an empty model shows the empty state with Add an idea and Browse starter ideas`; `choosing Watch plus the label Just us with no match shows "No Watch ideas with the label Just us." and Clear filters restores the list`; `typing in search filters as you type and the query is not persisted`; `tapping the reaction button opens the popover and Love it writes reactionSet love and shows the new label at once`; `when the partner also loves it the badge appears and nothing else about the partner shows`; `delete shows "Deleted Thai takeout." with Undo and Undo writes ideaRestore`; `a label removed by the partner while selected as a filter clears that filter`; `read-only mode (mode readonly) hides add, FAB, reaction buttons and swipe`; `the list never calls reactionsForDrawing` (module mock throws if imported).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/ideas-screen.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q2, Q4, Q6 (focus returns to the toolbar plus or FAB after the form closes), Q8.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): the Ideas tab`.

### Task 25: Add and edit form, fields

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/FormFields.tsx`, `app/src/app/idea/new.tsx`, `app/src/app/idea/[id].tsx` (fields only; Task 26 adds the rest); Test `app/test/screens/idea-form-fields.test.tsx`.

**Interfaces:** `FormFields(p: { state: FormState; dispatch: (a: FormAction) => void; errors: FormErrors })` renders Name (autofocused on open, focus returns to the opener on close), the Kind chips (radio, plus the hint `COPY` "Guessed from the name. Tap to change." while `kindSource === 'guess'`), and one chip group per `visibleFields` entry with the labels from `display.ts` ("Cuisine, optional" and "Genre, optional" as text fields with Add chips as in `d-add`). Route presentation: iOS `formSheet` with detents, Android full-screen; the route reads `filterKind` and `initialName` from params.

- [ ] **Step 1: Tests.** `the name field is focused on open`; `typing "Thai takeout" selects Eat and shows the guess hint; tapping Do hides the hint and keeps Do while typing more`; `Eat shows How, Cost and Cuisine; Cook at home also shows cook time and effort`; `Watch shows format, length and genre and no cost`; `time of day and day type are not rendered for any kind`; `every enum field renders one chip per FIELD_SPECS value with exactly one selected (the default)`; `a 120 code point name wraps and the count never blocks pasting 121 (it shows the error)`; `at font scale 2 the fields stack and chips wrap`; `each field group has an accessibility label naming the field`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/idea-form-fields.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q2, Q3, Q5, Q6, Q8, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): idea form fields`.

### Task 26: Form save, discard, errors, delete, change kind

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (first-idea trust, data-loss paths).

**Files:** Modify `app/src/app/idea/new.tsx`, `app/src/app/idea/[id].tsx`; Create `app/src/ideas/components/LinkNotes.tsx`; Test `app/test/screens/idea-form-save.test.tsx`.

**Interfaces:** Save button disabled until the name has text, with `onDisabledPress` showing "Give it a name" at the field (Q5); pressing Save sets it loading at once and calls `saveIdea` (Q1, Q3). Results: `saved` closes the form and shows the toast `COPY.added(name)` with Undo (`deleteIdea`) for 6 s; `saved_unconfirmed` closes and shows "Checking that this saved" via Task 24's path; `partial` closes and shows `COPY.extra.partialLabel`; `failed not_started` stays open with "Could not save. Nothing was lost. Try again."; `failed read_only` stays open, keeps the text, shows the `COPY.extra.readOnly` notice and disables Save; `payload_too_large` names the field ("Shorten the notes."). "Add a link or notes" is one collapsed row; a link is tappable only when it parses as http or https and opens with `Linking.openURL`. iOS: when `isDirty`, set `gestureEnabled: false` on the sheet and prompt "Discard this idea?" with "Discard idea" and "Keep editing" on close and on the Android back button; the draft survives backgrounding (state is held above the route in a module-level draft store cleared on discard or save). Edit adds "Delete idea" (no confirm, toast with Undo) and "Change kind" (kind sheet, then `changeKind`, with the line "Your partner's reaction does not carry over. They can react again." shown before confirming and a toast with Undo calling `undoChangeKind`). Labels row opens Task 27's picker.

- [ ] **Step 1: Tests (fake session).** `Save is disabled with an empty name and a tap shows "Give it a name"`; `a double tap on Save writes once`; `save success writes ideaCreate with only the touched fields and closes with the Added toast`; `Undo on the toast writes ideaDelete`; `not_started keeps the form open with the text and shows the message`; `maybe_saved closes and the card shows "Checking that this saved"`; `a maybe_saved that never appears reopens the form with the same text and the Add again message` (review focus 5, with the fake clock past waitMs); `the session turning read_only while the form is open keeps the text, shows the read-only notice and disables Save`; `a dirty form blocks the swipe-down and shows the discard prompt with the two buttons`; `Keep editing returns to the form with the text intact`; `backgrounding and returning keeps the draft`; `a non-https link is not tappable and https opens the system browser`; `edit sends only changed fields`; `Delete idea writes ideaDelete and shows Deleted with Undo`; `Change kind shows the reaction-reset line, creates the new idea, deletes the old and Undo restores`; `payload_too_large names the notes`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/idea-form-save.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1 to Q6, Q8.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): save, discard, delete and change kind in the idea form`.

### Task 27: Labels sheet and picker

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/LabelsPanel.tsx`, `app/src/app/labels.tsx`; Test `app/test/screens/labels.test.tsx`.

**Interfaces:** `LabelsPanel(p: { mode: 'filter' | 'attach' | 'manage'; selected: string[]; onChange: (ids: string[]) => void; ideaLabelCount?: number })` shows every label with "{n} ideas" (`COPY.ideasCount`), a rename pencil, "New label" (inline in attach mode), swipe-left or the rename sheet's Remove, the sheet intro and footer from the mockup. Filter mode multi-selects with check marks; attach mode disables unselected labels at 20 with "An idea can have 20 labels". Remove asks "Removing a label takes it off every idea, for both of you." with "Remove label" and "Keep label", then `removeLabel`; if the removed label was a filter it is pruned. Create uses `planNewLabel` (a duplicate selects the existing one); rename uses `planRename`.

- [ ] **Step 1: Tests (fake session).** `lists every label with its idea count and "1 idea" singular`; `filter mode toggles check marks and reports ids`; `New label "just us" selects the existing label and writes nothing`; `New label "Rainy day" writes labelCreate then selects it`; `rename writes labelEdit name`; `rename to another label's name shows the duplicate message and writes nothing`; `Remove shows the copy, Keep label writes nothing, Remove label writes labelEdit removed true`; `a starter label can be renamed and removed`; `attach mode at 20 selected disables the others and shows the message`; `the partner removing a selected filter label drops it from the selection`; `read-only mode hides rename, remove and New label`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/labels.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q2, Q4 (remove is the one confirmation because it affects both phones), Q5, Q6, Q8.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): labels sheet and picker`.

### Task 28: Starter ideas stack

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/components/StarterStack.tsx`, `app/src/app/starter.tsx`; Test `app/test/screens/starter.test.tsx`.

**Interfaces:** `StarterStack` shows one card (name, kind icon, chips from `cardChips`), "Keep" (primary, 56), "Skip", "Back to the last one", "Done", the intro line and `COPY.starterProgress(...)`. Keep writes `ideaCreate` immediately with the starter's fields (every field the pack sets is sent, since the person did not "touch" them but they are the card's values), Skip adds the key to the skipped set and saves it through `SkippedStore` (opened once with `useLaunch().openNamedDb('buridan-ui.db')`, keyed by `selfDeviceId`; failure to open falls back to the memory store and the stack still works). Swipe right keeps and left skips (PanResponder), both with buttons; reduced motion cross-fades. Back undoes the last action (`deleteIdea` for Keep, remove from skipped for Skip). Done goes back with toast `COPY` "Added N ideas"; the end state shows "That is all 40. Add your own any time." Entry: the empty state and the Ideas menu item. Read-only mode disables Keep.

- [ ] **Step 1: Tests (fake session).** `shows round-robin cards: the first four kinds are eat, do, watch, chore`; `Keep writes ideaCreate with the card's fields at once`; `a kept card is not shown again and an existing idea hides its card`; `Skip persists the key and a remount does not show it again`; `Back after Keep writes ideaDelete and the card returns`; `Back after Skip returns the card`; `Done returns to the list and shows "Added 12 ideas" for 12 keeps`; `exhausting the pack shows the end line`; `a failing skipped store does not block Keep or Skip`; `at font scale 2 the buttons stay on screen and the card text wraps`; `reduced motion uses no translation animation`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/starter.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.** Quality floor: Q1, Q2, Q4, Q8, Q9, Q10.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): starter ideas stack`.

### Task 29: Session modes, capabilities and the read-only notice

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/ideas/capabilities.ts`, `app/src/ideas/components/ReadOnlyNotice.tsx`; Modify `(tabs)/ideas.tsx`, `idea/*.tsx`, `labels.tsx`, `starter.tsx` to consume them; Test `app/test/ideas/capabilities.test.ts`, `app/test/screens/read-only.test.tsx`.

**Interfaces:** `capabilities(s: Snapshot): { canAdd: boolean; canReact: boolean; canEdit: boolean; canDelete: boolean; canLabel: boolean; notice: 'none' | 'read_only' }` (all true only when `editable`); `ReadOnlyNotice` renders `COPY.extra.readOnly` and a code comment `placeholder: pairing-screens owns the real banner and recovery`. Every screen re-reads capabilities from the live snapshot so a session turning read-only while a screen is open disables writes at once.

- [ ] **Step 1: Tests.** `solo and paired normal allow everything`; `readonly and lost allow nothing and give the read_only notice`; `a non-normal boot (lost_keys, mismatch, keys_unreadable) gives nothing`; screens: `mode readonly renders the full list with no add, FAB, reaction button, swipe, edit route or label rename`; `an open form turns read-only when setMode('readonly') is called and Save is disabled`; `an open labels sheet hides rename and remove when the session goes read-only`; `the list keeps rendering the model from a lost session`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ideas/capabilities.test.ts test/screens/read-only.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): read-only mode across the ideas screens`.

### Task 30: Accessibility suite and reduced motion

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/test/a11y/screens.test.tsx`, `app/test/a11y/helpers.ts`; fix findings in the screens (no new feature code).

**Interfaces:** `auditTree(tree): string[]` returns violations: a pressable without an accessible name, an `accessibilityRole` missing on a custom control, a target under the platform minimum (style or `hitSlop` considered), a `numberOfLines` prop on a name, color-only state (a selected chip without a check icon). The suite renders Onboarding, Ideas (empty, list, no-results, read-only), the form (create, edit), Labels, Starter, the popover and a toast, each in light and dark, at font scale 1 and 2, with reduced motion on and off.

- [ ] **Step 1: Tests.** `no screen has an audit violation` (parametrised over the 4 combinations); `at scale 2 the Ideas card has no kind tile and the primary Save and Keep buttons stay in the fixed footer`; `a 120 code point emoji name wraps in the card, the form and the starter card at scale 2`; `with reduced motion on no component starts an Animated timing or spring` (spy on `Animated.timing` and `Animated.spring`); `every IconName used for an icon-only button has an accessibilityLabel`; `contrast pairs used by chips, badge and popover pass 4.5 and 3 in both schemes` (reuses Task 6 `contrastRatio` on the pairs the components actually use).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/a11y`. Expect FAIL where screens have gaps.
- [ ] **Step 3: Fix** every reported violation in the owning component; do not weaken the audit.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `test(app): accessibility and reduced motion suite for the ideas screens`.

### Task 31: Contract and privacy tests

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (privacy).

**Files:** Create `app/test/contract/ideas-contract.test.tsx`.

**Interfaces:** None new. Builds real drafts with `DraftWriter`, applies them through the fake session (`applyOp`), and checks what the screens show against `listIdeas`, `reactionView` and `listLabels` (screens must not compute their own view of the model; design 13).

- [ ] **Step 1: Tests.** `the Ideas screen shows exactly the names listIdeas returns, newest first`; `chips and labels shown equal ideaView fields and listLabels names`; `rendered tree never contains a partner not_for_me: for each of love, fine, not_for_me held by the partner, the full rendered JSON, every accessibilityLabel and every toast on the Ideas screen contains the badge only when both love` (review focus 1); `with the partner at fine, my row equals the row with no partner reaction`; `the partner clearing their love removes the badge on the next snapshot`; `source scan: no file under app/src imports reactionsForDrawing or reads .reactions` (reads files, fails with the path); `a kind change leaves the old idea deleted and the new one visible with my reaction and without the partner's`; `starter names, labels and reactions written by the screens pass the real parseOp` (every draft the fake session saw parses).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/contract`. Expect FAIL only if a gap exists; any failure is a bug in the owning task, fix it there.
- [ ] **Step 3: Fix** gaps found, if any, in the owning module.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `test(app): contract and privacy tests for the ideas screens`.

### Task 32: Phone-check builds, Android release and simulator checks

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. Agents run builds; the owner does the phone steps.

**Files:** Modify `app/src/app/runtime-check.tsx` (flagged builds only: buttons "Add 500 test ideas" and "Add 5000 test ideas" that write through `session.write` in chunks, with a progress line); Modify `app/test/runtime-check.test.tsx`; Create `docs/superpowers/plans/ideas-screens-checks.md` (the checklist below, with columns for result and date).

**Interfaces:** the test buttons exist only in a build made with `EXPO_PUBLIC_RUNTIME_CHECK=1` (the Metro gate already removes the screen otherwise). Builds use the existing scripts: `app/scripts/android-build.sh` (release APK, arm64, R8 and resource shrinking on) and `app/scripts/ios-sim-run.sh`; run them as written in `AGENTS.md` and never create `app/android` or `app/ios`.

Checks and where each one runs (merge criteria are the Android and simulator rows):

| Check | Android phone or emulator | iOS simulator | Owed on a real iPhone |
|---|---|---|---|
| Release APK (R8 and shrinking on) opens every screen and sheet once: onboarding, Ideas, form create and edit, labels, starter, popover, read-only | merge | | |
| Flagged build: 500 ideas scroll at full frame rate, 5000 ideas open and filter without a freeze, memory flat after scrolling (`adb shell dumpsys meminfo`) | merge | | |
| Light and dark match the mockups (`e-ideas`, `d-add`, `f-first-launch`, `g-starter`, `e-empty`, `h-labels`) | merge | merge | |
| Reaction popover separated from the card in dark (the owner's nit) | merge | merge | confirm |
| 200 percent text on the list, form and starter: nothing clips, the primary button stays reachable | merge (system font scale) | merge (Dynamic Type) | |
| TalkBack pass at 200 percent (cards read the full sentence, custom actions, popover menu items) | merge | | |
| VoiceOver spoken pass | | Accessibility Inspector audit only | owed |
| iOS 26 glass tab bar and toolbar; iOS 18 classic fallback recorded | | merge (iOS 26 runtime; iOS 18 runtime if installed) | confirm |
| Native tabs, system search tab and `formSheet` behave | | merge | |
| Material search bar, FAB, hardware back on a dirty form | merge | | |
| Add form on the keyboard: name visible, Save reachable, one-handed | merge | merge | owed |
| Starter stack: 40 cards acceptable or the checklist fallback wanted | merge | | owed |
| Timed task: fresh install, first idea in under a minute (name, Start, add, Save) | merge | informational | owed |
| Keychain access groups, App Groups, APNs, haptics feel | out of scope | out of scope | owed, not a merge criterion |

- [ ] **Step 1: Test.** `the test-idea buttons render only when the flag is set` and `Add 500 writes 500 ideaCreate drafts and shows progress` in `runtime-check.test.tsx` (fake session); the Metro gate test and `app/test/metro-config.test.ts` keep passing.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/runtime-check.test.tsx test/metro-config.test.ts`. Expect FAIL on the new tests.
- [ ] **Step 3: Implement** the buttons (chunks of 25 writes, awaiting each). Then run `app/scripts/android-build.sh --dry-run`, then the real build and a flagless build; grep the flagless bundle for "Add 5000 test ideas" and expect no match. Run `app/scripts/ios-sim-run.sh` and install the APK on the emulator; record each row of the table in `ideas-screens-checks.md` with evidence paths.
- [ ] **Step 4:** Re-run the jest command. Expect PASS. The checklist file lists every row with its result or "owed".
- [ ] **Step 5:** `pnpm check`; commit `chore(app): phone-check builds and the ideas checklist`.

The end-to-end flow (add idea, react, filter, starter keep, delete and undo) is the manual script in `ideas-screens-checks.md` (the same rows). No Maestro flow is added: a flow file turns on the unexercised `e2e.yml` jobs (see `app/.maestro/README.md`), which is root's call (lead decision 3).

### Task 33: Documentation and final review prep

**Tier:** Haiku. **Review:** final whole-feature review by Opus 4.8 **high** on the packaged diffs (once); this task itself Sonnet.

**Files:** Modify `AGENTS.md` (layout bullets), `docs/superpowers/specs/2026-12-12-ideas-screens-design.md` (status line: implemented, with the seam notes of this plan's table), `README.md` "Develop" section if it lists app scripts.

- [ ] **Step 1: Write** the AGENTS.md bullets: `app/src/ideas/` layout and the `IdeasSession` adapter; `copy.ts` is the only copy source; theme tokens are generated (`node app/scripts/gen-theme.mjs`, `gen-icons.mjs`, both `--check` in `lint`); icons are vendored (add an icon by adding it to `gen-icons.mjs` and the `IconName` list); `app/test/support/fake-session.ts` is the way to test a screen; the hygiene test scans for em dashes and emoji; screens read partner reactions only through `reactionView`; the flagged test-idea buttons.
- [ ] **Step 2:** Run `pnpm check`. Expect exit 0 (typecheck, lint, format:check, test).
- [ ] **Step 3:** Run `git diff --stat main...HEAD` and confirm no `app/ios`, `app/android`, `.codegraph` or secret file is tracked, and the only package additions are `react-native-svg` and `expo-font`.
- [ ] **Step 4:** Package the diffs for the final review (lockfile and binaries as stat only).
- [ ] **Step 5:** Commit `docs: record the ideas screens conventions`.

---

## Self-review record

- Spec coverage: 6.1 Task 11; 6.2 Task 12; 6.3 Tasks 13, 14, 20, 22, 23, 24; 6.4 Tasks 16, 25, 26 (guess, pre-fill, touched-only writes, link and notes, never lose input, delete, change kind); 6.5 Tasks 15, 20, 21; 6.6 Tasks 2, 18, 28; 6.7 Tasks 17, 27; 6.8 Tasks 23, 29; 7 Task 5; 8 Task 1; 9 Tasks 7 to 10, 30; 10 Tasks 8, 23, 32; 11 Task 32; 12 Tasks 6, 7, 8; 13 test plan in each task, contract in Task 31, accessibility Task 30, end to end as the manual script in Task 32. Owner decisions: hidden time of day and day type (Tasks 16, 25), starter pack as written (Task 2), app-runtime dependency (top, Tasks 3 and 4), kind immutable (Tasks 16, 19, 26), newest first and custom popover (Tasks 14, 21), dependency list and vendored icons (Tasks 6, 8), placeholders (Task 11).
- Type consistency: `Filters`, `IdeaRow`, `SavePlan`, `FormState`, `WriteOutcome`, `Snapshot`, `Anchor` and `IconName` are defined once and used with those names downstream.
- Proportion: the plan is about the length of the design (about 690 lines against 698); code bodies appear nowhere, only signatures and named tests.

## Appendix: decisions and ambiguities for root

1. Fonts: React Native cannot load the repo's `woff2` files; the plan sources static TTFs of the same OFL fonts once (owner popup for the download, no package). Fallback is the system font.
2. Starter progress needs a store the session does not offer; the plan uses a separate `buridan-ui.db` through `openNamedDb`, keyed by device id. Note: `openNamedDb`'s doc comment in the runtime says it is for the debug route's scratch file; this repurposes it for a persistent UI store, so root confirms (or app-runtime blesses a UI-db helper) before Task 18.
3. No Maestro flow (it would enable unexercised CI jobs); the end to end flow is the manual script.
4. `slot()` is a one-line additive change to the credential-grade session file; ideally root adds it to PR #33 before merge.
5. Strings the design does not specify are collected in `COPY.extra` for the owner's eye; `lost` boot states show a plain read-only list and notice until pairing-screens.
