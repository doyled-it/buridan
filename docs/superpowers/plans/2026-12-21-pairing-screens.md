# pairing-screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Dependency (read first):** this plan is built against the REAL code on `feat/ideas-screens`, which holds the app-runtime work (draft PR #33: `AppSession`, `PairingSession`, tombstone-verifying transport, `JoinerUi.showConfirming`) and the ideas screens (draft PR #35: theme, ui primitives, toasts, icons, `copy.ts`, `IdeasSession` adapter, fake session). Implementation starts only after both are merged to `main`. Before Task 1 confirm `app/src/runtime/pairing-session.ts`, `app/src/runtime/launch.ts`, `app/src/ideas/session.ts` and `app/src/shell/RootShell.tsx` exist on the base branch; if either PR changed them again, re-read them and fix Tasks 1 to 3 first. The design's section 4 seam is NOT the real one (conflict table below).

**Goal:** The pairing screens end to end: the inviter's in-app QR, the joiner's camera scan, Allow and Yes/No prompts, the joiner's pre-scan read-only-copy notice, the Us sheet, Leave, the ended-space state with both read-only copies, "Add all" of the joiner's old ideas, the real read-only banner, the tombstone rule, "cannot reach your space since <date>", and the sync notice copy. Proven on the owner's GrapheneOS phone and the iOS simulator.

**Architecture:** Pure TypeScript modules in `app/src/pairing/` (QR text and matrix, scan gate, peer-text sanitiser, countdown, screen-state mapping, notice and failure copy mapping, space status, Add all planner), each with failing tests first. Thin screens read two screen-facing seams: the real `PairingSession` (one per launch, `Launch.pairing`, view stream `PairingView`) and a `UsSession` adapter over the real `AppSession` (mode, partner, banner, status, notices, ended copy, solo copy, leave). No core change is planned. Every user-visible string lives in `app/src/pairing/copy.ts`; strings the design does not specify sit under `COPY.extra` for the owner's eye.

**Tech Stack:** Expo SDK 58.1.2, React Native 0.88.1, Expo Router 58, TypeScript, Jest (`jest-expo`, `@testing-library/react-native`), `react-native-svg` (installed, 15.16.0), `qr` 0.7.2, `expo-camera` 58.0.15, optional `expo-screen-capture` 58.0.6.

**Spec:** `docs/superpowers/specs/2026-12-12-pairing-screens-design.md` (gate D passed; "design N" below means its section N; its section 14 and Owner decisions are binding). Built on `2026-12-09-qr-pairing.md`, `2026-12-09-sync-client.md`, `2026-12-09-sync-protocol.md` (5.2 and 5.3 as edited 2026-12-13), `2026-12-13-app-runtime-design.md` (6.7, 6.8, 6.11), the plans `2026-12-14-app-runtime.md` and `2026-12-15-ideas-screens.md`, `docs/design/README.md`, the mockups in "Mockups per screen" below, `docs/research/03-mobile-ux.md` and `07-google-play-requirements.md`. Task procedure: Step 1 writes the listed tests, Step 2 runs them and expects FAIL, Step 3 implements the signatures, Step 4 runs and expects PASS, Step 5 runs `pnpm check` once per task, then commits. Run from the repo root with Homebrew node@22 and Homebrew pnpm on `PATH` (no corepack). Test commands are `pnpm --filter @buridan/app exec jest <path>`; any task that touches `core/src/sync/` or the pairing session also runs `pnpm --filter @buridan/relay test` (the two-phone pairing and sync simulations in `relay/test/`) before its commit.

## Global Constraints

- Versions: Expo SDK 58.1.2, React Native 0.88.1, Expo Router 58, New Architecture. The app is portrait only (`app/app.json`), so there is no landscape scanner.
- `core/src` has no React, React Native or Expo imports. Screens never touch keys, ciphers or wire layouts; `core/src/sync/` is the only crypto and wire code. The signing key never enters a screen. No core change is planned; if a task finds one it stops and escalates to root, and that change carries its own relay simulation re-run.
- Dependencies approved for this issue (owner 2026-12-13), each installed only by the task that first needs it, pinned exactly: `qr` 0.7.2 (Task 6), `expo-camera` 58.0.15 with the microphone off (Task 16), optional `expo-screen-capture` 58.0.6 (Task 32, only if root approves). `react-native-svg` is already installed. Nothing else, and no install outside the repo, without root's approval first (list it in the Appendix).
- No PNG QR and no raster QR anywhere. The QR is vector drawing of the `qr` library's matrix with `react-native-svg`. No typed or manual QR fallback in v0.1 (owner 2026-12-13); the accessibility gap is recorded in docs (Task 36).
- Camera: `CameraView` with `barcodeScannerSettings={{ barcodeTypes: ['qr'] }}`; microphone never requested (`recordAudioAndroid: false` in the `expo-camera` config plugin, no `RECORD_AUDIO` in the manifest, `NSMicrophoneUsageDescription` absent). The camera permission is requested only when the scan screen opens, never at launch.
- Secrets (design 9): the QR bytes and text live only in a ref owned by the invite screen and the session, never in props that persist, navigation params, route state, logs, toasts, error messages, accessibility text or test snapshots. They are cleared at expiry, on close, when the app is inactive or backgrounded, and at Allow. The scanner hands bytes to `join` exactly once and zero-fills its buffer after the call. No `console` in `app/src` outside `app/src/app/runtime-check.tsx`; the runtime logs through `log()` only.
- The tombstone rule (sync protocol 5.2 and 5.3, owner 2026-12-13): only a tombstone whose `leave_sig` verifies against the stored roster, or the person's own Leave, makes the copy read-only. An unverifiable tombstone keeps the copy read-write and shows "the relay says the space was ended but could not prove it". A `not_found` with no tombstone never makes the copy read-only; the phone shows "cannot reach your space since <date>", keeps retrying, and offers "start a new space" (design 7.2 says after 24 hours across at least 3 launches; the runtime offers it on any `cannot_reach`, the owner-ratified D7 behaviour, which supersedes that timing, Appendix 18). Screens render `AppSession.banner()` and never decide this themselves.
- Partner reactions: ended copies are read through `AppSession.endedCopy()` (which already strips the other person's reactions) and `reactionView`; never `reactionsForDrawing` or the raw `.reactions` map (ESLint bans both in `app`).
- Untrusted text: the partner's name and phone model are shown only through `sanitisePeerText` (Task 5): plain text, control and bidirectional override characters stripped, clipped, full text on long press.
- Copy and hygiene: no em dashes and no emoji anywhere (code, comments, copy, commits; `app/test/hygiene.test.ts` scans). Icons come from the vendored Lucide subset in `app/src/icons/` only. Strings come from `app/src/pairing/copy.ts`; unspecified ones go in `COPY.extra`.
- Accessibility: every screen works at 200 percent text with VoiceOver and TalkBack in light and dark; targets 44 pt iOS, 48 dp Android, primary button 56; never color alone; reduced motion replaces motion with a cross-fade. The scanner screen is dark in both themes. Countdowns are text with one polite live-region announcement at the start and one at 30 seconds, never every second. Android back on the Allow and Yes/No prompts means "Don't allow" and "No".
- Android release builds: arm64, R8 and resource shrinking on (`app/scripts/android-build.sh`); `app/android` and `app/ios` are never committed. Real pairing works only in a `--dev-relay` build (the production relay table is empty, so a normal build shows "Pairing is not available in this build").
- Gate S (owner 2026-12-14): the owner's GrapheneOS phone and the iOS simulator. The simulator has no camera, so scanning is proven on the Android phone only. Checks only a real iPhone or a second real phone can prove are "owed" and are not merge criteria (keychain groups, App Groups, APNs, and the reverse pairing direction).
- Process (AGENTS.md): owner's git identity, Conventional Commits, no coauthor line, feature branch, no push or merge without authorization (draft PRs on `feat/`, `fix/`, `docs/`, `chore/` branches are pre-authorized, merges are root's alone). `pnpm check` before each commit. Never run `wrangler deploy`, `wrangler login` or anything that changes a Cloudflare resource; never write an `account_id`, route, secret or token to a file. A local relay runs only as `wrangler dev --local --persist-to <scratch>` inside one `env -i HOME=<scratch dir> WRANGLER_SEND_METRICS=false PATH=...` command that prints HOME first, and is stopped afterwards with the port confirmed free. Real external tools that can write state run as one `env -i HOME=<scratch>` command.

**Interface-craft quality floor items** (tasks cite them as Q1 to Q10; every UI task meets the cited ones and says so in its report):
Q1 every action acknowledged within 0.1 s by the control's own pressed or pending state; Q2 every control has default, focus, pressed, disabled and loading states, every data view has loading, empty, no-results and error states and never shows "No data" while loading; Q3 never lose input and guard double submits; Q4 undo over confirm, destructive buttons named by outcome; Q5 errors explain and point to the fix, next to the cause, words plus icon; Q6 focus moves into an opened overlay and returns on close; Q7 contrast 4.5:1 for text and 3:1 for large text and UI parts in light and dark; Q8 target sizes above, labels on every input, accessible names on icon-only buttons, status messages announced without stealing focus; Q9 reduced motion honoured, no layout shift as content arrives; Q10 one icon system, no emoji, text scales to 200 percent without clipping.

## Review Focus

Failure modes the design implies that no happy path exercises, most likely first. Each has a named test in the owning task.

1. A foreign, photographed, stale or malformed QR is accepted or crashes the scanner, or an expired invite is joined. Or the QR itself outlives its two minutes (stays in a prop, a route param, a log, a screenshot after background). Tests: Task 6 (`the matrix is never kept after clear`), Task 7 (`classifyScan` table, `a second code after a valid read is ignored`), Task 18 (`the QR is gone from the tree after background`), Task 34 (`no QR bytes or text in nav params, logs or snapshots`).
2. A relay that lies about the end of the space freezes the couple, or a real leave is missed. An unverifiable tombstone must keep the copy editable with the exact words; `not_found` with no tombstone never turns the copy read-only; only a verified `leave_sig` or the person's own Leave does. Tests: Task 11, Task 25, Task 34 (`tombstone cases end to end`).
3. "Add all" duplicates ideas, loses ideas, or never resumes: a kill halfway, a double tap, a partner editing meanwhile, the quota pause. Tests: Tasks 12 and 13.
4. The partner's name or phone model spoofs the prompt (bidirectional override, control characters, a 5000 character name, "Allow" words inside the name) or a stale prompt answers the wrong request after resume or expiry. Tests: Tasks 5, 9, 19.
5. A person loses data or sees a partner's data wrongly: Leave, Delete this copy or Start a new list run without naming the outcome or a double tap, an ended copy shows the partner's reactions, or the joiner's pre-scan wording is shown when the phone holds no ideas (or not shown when it does). Tests: Tasks 21, 27, 28, 29, 34.

## File Structure

- Runtime (credential-grade, high review): `app/src/runtime/launch.ts`, `app/src/runtime/session-context.tsx`, `app/src/runtime/app-session.ts`, `app/src/runtime/index.ts` (additive changes only).
- Modules in `app/src/pairing/`: `copy.ts`, `pairing-port.ts` (seam, hook, fake), `us-session.ts` (adapter, hook), `peer-text.ts`, `qr-render.ts`, `scan-model.ts`, `countdown.ts`, `flow-model.ts`, `notice-map.ts`, `space-model.ts`, `add-all.ts`, `add-all-store.ts`, `join-intent.ts`, `alarm-seen.ts`, and `components/` (`QrTile`, `Countdown`, `PeerCard`, `Scanner`, `PermissionPanel`, `SpaceBanner`, `NoticeBanner`, `AlarmSheet`, `LeaveDialog`, `EndedPanel`, `AddAllPanel`).
- Routes in `app/src/app/`: `pair/invite.tsx`, `pair/join.tsx`, `us.tsx`, `ended.tsx`, `earlier.tsx` (your ideas from before), `recovery.tsx`; modified `shell/RootShell.tsx`, `app/onboarding.tsx`, `ideas/components/IdeasView.tsx`, `app/(tabs)/tonight.tsx`, `ideas/capabilities.ts`, `ideas/components/ReadOnlyNotice.tsx` (replaced).
- Scripts and config: `app/scripts/gen-icons.mjs` (add icons), `app/app.json` (camera plugin), `app/package.json`, `pnpm-lock.yaml`.
- Tests: `app/test/pairing/`, `app/test/screens/pairing-*.test.tsx`, `app/test/a11y/pairing.test.tsx`, `app/test/contract/pairing-contract.test.tsx`, shared `app/test/support/fake-pairing.ts` (new), `fake-session.ts` and `render.tsx` (extended).

## Mockups per screen

All under `docs/design/png/stackyard/` as `<name>-<ios|android>-<light|dark>.png`; sources `docs/design/src/screens/p-*.html`, manifest `pairing-screens.manifest.json`.

| Screen | Files |
|---|---|
| p-invite | `p-invite-{ios,android}-{light,dark}`, `p-invite-expired-ios-light`, `p-invite-ios-light-xl` |
| p-prescan | `p-prescan-{ios,android}-{light,dark}`, `p-prescan-ios-light-xl` |
| p-scan | `p-scan-ios-light`, `p-scan-android-light` (dark by design in both themes) |
| p-allow | `p-allow-{ios,android}-{light,dark}`, `p-allow-ios-light-xl` |
| p-check (joiner) | `p-check-{ios,android}-{light,dark}` |
| p-confirm (inviter Yes/No) | `p-confirm-{ios,android}-{light,dark}` |
| p-paired | `p-paired-{ios,android}-{light,dark}` |
| p-startover | `p-startover-{ios,android}-{light,dark}` |
| p-readonly | `p-readonly-{ios,android}-{light,dark}` |

Icons the mockups use that `ICON_NAMES` lacks: hourglass, refresh-cw, users, lock, shield-check, scan-line, camera, circle-check (Task 15). The Us sheet, notice banners and recovery screens have no mockup; build them from the tokens and the same primitives and list them in the Appendix for the owner's eye.

## Where the design's seam differs from the real code

| Design | Real code | This plan |
|---|---|---|
| Section 4 `PairingSession`: `startInvite`, `onInvite`, `join`, `onJoin`, `peer`, `leave`, `status`, `restart` | `app/src/runtime/pairing-session.ts:81`: `startInviting()`, `startJoining(qr)`, `cancel()`, `subscribe(l: (PairingView) => void)`, `allow()`, `deny()`, `yes()`, `no()`, `giveUp()`. Leave, partner and status live on `AppSession` | Screens consume `PairingPort` (Task 1), a thin wrapper of the real session. A `UsSession` (Task 3) carries `leave`, `partner`, `banner`, `status`, `endedCopy`, `soloCopy` |
| One pairing session | `createPairingSession` is exported but created nowhere in app code; `Launch` (`launch.ts`) has no pairing field | Task 1 adds `Launch.pairing`, created once per launch |
| Notices by closed code with `serverTimeMs` | `AppSession` exposes only `status()` and `banner()`; core `SyncClient.notices()` is not surfaced | Task 2 adds an additive `AppSession.notices()` |
| 14.9 `JoinerUi.showConfirming` core change | Already in `core/src/sync/joiner-driver.ts` and surfaced as `PairingView` kind `check` | No core change. The sim re-run still applies to Task 1 |
| Partner "name and phone model" | `AppSession.partner()` returns `{ deviceId, name }` only; the joiner's `paired` view has `model: null` | Show the model only where known (the inviter at pairing time); omit the rest (Appendix 3) |
| `react-native-svg` 15.16.2 | `app/package.json` pins 15.16.0 (SDK 58 table) | Keep 15.16.0 |
| Allow expiry: `deny()` then `p-startover` | `pairing-session.ts:590` `deny()` and `:592` `no()` change no view; the driver shows a new QR | A screen-local "Pairing did not finish. Nothing was shared." notice above the new QR, for expiry and for an explicit Deny or No alike (Appendix 5) |

## Screen state machines

Inviter (route `pair/invite`, driven by `PairingView` plus screen-local facts):

| View or fact | Screen state | Exits |
|---|---|---|
| `idle` | starting (spinner, Cancel) | `qr`, `failed` |
| `qr` | `p-invite`: tile, "Expires in m:ss", Cancel | Allow prompt, expiry, Cancel |
| QR time reached, view `expired` | `p-invite` veiled, "Show a new code" | `qr` (via `startInviting` again) |
| app inactive or background | tile replaced by a blank, no countdown | `qr` again on active (session restarts the invite) |
| `allow` | `p-allow`, screen-owned 2:00 timer, no autofocus on Allow | `allow()`, `deny()`, back means `deny()`, timer end means `deny()`. An explicit Don't allow, back and the timer are handled identically: the driver shows a fresh QR, and the invite route shows the local notice "Pairing did not finish. Nothing was shared." above it (held in invite route state, see Task 18) |
| `confirm` | `p-confirm`, 2:00 timer | `yes()`, `no()`, back means `no()`, timer end means `no()`; No, back and the timer end are handled identically to Allow's (fresh QR plus the same local notice) |
| `confirming` | calm wait, no actions but Cancel | `paired`, `failed` |
| `paired` | `p-paired` | "See our list" |
| `failed` (reason) | `p-startover` for inviter reasons the session ends as failed: `aborted`, `second_party_alarm`, `pairing_did_not_finish`, `relay_refused`, `internal_error`, `not_available`. Deny, No and expiry are not among them (they yield a fresh `qr`) | "Start over" (new `startInviting`), Cancel |
| `notice` on any view | one toast and live-region line from `notice-map`; `join_attempt_failed` is a non-terminal banner on `p-invite` ("Someone tried to join and it did not work. Nothing was shared. Your code still works.") | none |

Joiner (route `pair/join`): pre-scan (only when the phone holds ideas) then permission (`undetermined`, `granted`, `denied`, `denied_blocked`) then scanning then `waiting` ("Waiting for the other phone", Cancel is `giveUp()`) then `check` (`p-check`, Cancel is `giveUp()`) then `paired`, or `failed` with the reason table of design 7.3 (`bad_qr`, `relay_refused`, `aborted`, `expired`, `welcome_rejected`, `welcome_timeout`, `gave_up`, `restart`). A kill and relaunch resumes from the stored record: `joining` becomes `failed restart`; the inviter side resumes `locked` into the Allow prompt (timer restarts from the prompt's appearance).

## Tasks

### Task 1: `Launch.pairing`, the `PairingPort` seam and its fake

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (credential-grade runtime files, instantiates the pairing drivers).

**Files:** Modify `app/src/runtime/launch.ts`, `app/src/runtime/session-context.tsx`, `app/src/runtime/index.ts`; Create `app/src/pairing/pairing-port.ts`, `app/test/support/fake-pairing.ts`; Test `app/test/pairing/pairing-port.test.tsx`, existing `app/test/runtime/session-gate.test.tsx`.

**Interfaces:**
- Consumes `createPairingSession`, `PairingSession`, `PairingView`, `PairingFailure`, `PairingNotice`, `PAIRING_NOT_AVAILABLE_TEXT` from `app/src/runtime/pairing-session.ts`; `useLaunch()`.
- Produces `Launch.pairing: PairingSession` (created once in `makeRealLaunch`, stopped with the session); `export type PairingPort = PairingSession`; `export function PairingProvider(p: { port: PairingPort; children: ReactNode }): ReactElement`; `export function usePairing(): PairingPort` (throws outside the provider); `export function usePairingView(): PairingView` (`useSyncExternalStore` over `subscribe`, `idle` before the first event); `export function AppPairingProvider(p: { children }): ReactElement` (uses `useLaunch().pairing`, memoised). Fake: `createFakePairing(): FakePairing` implementing `PairingPort` with `emit(view: PairingView)`, `calls: string[]` (names of methods called, never QR bytes), `qrBytesPassed: Uint8Array[]`.

- [ ] **Step 1: Tests.** `makeRealLaunch builds exactly one pairing session`; `Launch.pairing is the same object on every read`; `usePairingView starts idle and follows emit`; `usePairing throws outside the provider`; `the fake records method names only`; `session-gate test still passes`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/pairing-port.test.tsx`. Expect FAIL (module missing).
- [ ] **Step 3: Implement** the additive `pairing` field, the provider and hooks, and the fake. The pairing session's constructor already resumes from the stored record; do not change that.
- [ ] **Step 4:** Re-run, then `pnpm --filter @buridan/app exec jest test/runtime` (no regressions) and `pnpm --filter @buridan/relay test` (pairing simulation, belt and braces: no core file changed). Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): give each launch one pairing session`.

### Task 2: `AppSession.notices()`

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (runtime session file; notices carry partner device ids and server time).

**Files:** Modify `app/src/runtime/app-session.ts`; Test `app/test/runtime/app-session-notices.test.ts` (reuse `session-fixtures.ts`).

**Interfaces:** Produces on `AppSession`: `notices(): readonly SyncUiNotice[]` (the sync client's current closed-set notices, `[]` when solo, readonly or no client). `SyncUiNotice = { code, device?, serverTimeMs? }` from core, re-exported from `app/src/runtime/index.ts`. Subscribers are already notified through `subscribe` when notices change; add a test, do not add a second channel.

- [ ] **Step 1: Tests.** `notices is empty when solo`; `notices returns clock_skew with serverTimeMs after the relay reports skew`; `notices returns equivocation with the partner device id`; `notices clears after the client clears the condition`; `the subscribe callback fires when a notice appears`; `the returned array is not the client's internal array` (mutating it changes nothing).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/runtime/app-session-notices.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `notices` returning a copy of `client.notices()`; empty outside paired mode.
- [ ] **Step 4:** Re-run plus `pnpm --filter @buridan/app exec jest test/runtime`. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): expose sync notices to screens`.

### Task 3: The `UsSession` adapter and fake extension

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/pairing/us-session.ts`; Modify `app/test/support/fake-session.ts`, `app/test/support/render.tsx`; Test `app/test/pairing/us-session.test.ts`.

**Interfaces:**
- Consumes `AppSession` (`mode`, `boot`, `self`, `partner`, `status`, `banner`, `notices`, `unreachableSince`, `endedCopy`, `soloCopy`, `leave`, `nowMs`, `deleteThisCopy`, `startNewSpace`, `subscribe`).
- Produces:
  ```ts
  export type UsPort = Pick<AppSession, 'mode'|'boot'|'self'|'partner'|'status'|'banner'|'notices'|'unreachableSince'|'endedCopy'|'soloCopy'|'leave'|'nowMs'|'deleteThisCopy'|'startNewSpace'|'subscribe'>;
  export interface UsSnapshot { version: number; mode: Mode; boot: BootState; selfName: string | null; partner: { deviceId: string; name: string } | null; status: SyncStatus; banner: Banner; notices: readonly SyncUiNotice[]; unreachableSinceMs: number | null; ended: { model: ModelState; endedAtMs: number; by: 'self' | 'partner' } | null; earlierIdeaCount: number; nowMs: number }
  export interface UsSession { snapshot(): UsSnapshot; subscribe(l: () => void): () => void; leave(): ReturnType<AppSession['leave']>; deleteThisCopy(): Promise<void>; startNewSpace(): Promise<void>; earlierModel(): ModelState | null }
  export function adaptUs(app: UsPort): UsSession;
  export function UsProvider / useUs(): UsSession / useUsSnapshot(): UsSnapshot / AppUsProvider
  ```
  `earlierIdeaCount` counts live ideas in `soloCopy()`; `bigint` times become numbers. The fake session gains `setBanner`, `setNotices`, `setEnded`, `setSoloCopy`, `leaveResult(outcome)`.

- [ ] **Step 1: Tests.** `snapshot is stable until subscribe fires, then version increments`; `bigint times convert to numbers`; `earlierIdeaCount counts live ideas only, not deleted ones`; `ended is null unless mode is readonly`; `earlierModel returns null for a non-joiner`; `leave and deleteThisCopy pass through once`; `a notice array mutated by the caller does not change the snapshot`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/us-session.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `adaptUs` (memoised per port with a `WeakMap`, like `adaptSession`) and the hooks.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the Us session adapter`.

### Task 4: The pairing copy module

**Tier:** Haiku (transcription of the design's tables). **Review:** Sonnet.

**Files:** Create `app/src/pairing/copy.ts`; Test `app/test/pairing/copy.test.ts`.

**Interfaces:** Produces `COPY` with groups `invite`, `prescan`, `scan`, `permission`, `allow`, `confirm`, `check`, `paired`, `startOver` (the eight reasons of design 7.3 exactly), `us`, `leave`, `notices` (design 7.1 table, one entry per code with a function for names and counts), `tombstone` (design 7.2 words), `unreachable`, `ended` (both read-only copies, 6.5), `earlier` (Add all), `recovery` (design 8), and `extra`. Functions take the already-sanitised name as a string and return text. `extra` holds every string found only in a mockup or not in the design (list in Task 4's report, for the owner's eye): "Ask your partner to scan this code.", "It only works for 2 minutes.", "A new code appears if you wait.", the On-their-phone instruction of p-invite, "Camera on. No photos are taken.", "Alex will look at this screen and tap Yes. Keep it open.", "Nothing is shared until Alex taps Yes.", "Not this phone? Start over" (only if root keeps it), the screen-capture sentence, the permission-denied explanation, and the generic recovery lines.

- [ ] **Step 1: Tests.** `every design 7.3 reason has a sentence`; `every closed SyncNoticeCode plus internal_error has an entry in COPY.notices`; `copy functions never place a name inside a longer sentence without the name argument` (call each with a marker and find it); `no string holds an em dash or emoji`; `startOver.welcome_rejected is the generic sentence and never names the welcome code`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/copy.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the module; text copied from design 6, 7.1 to 7.3, 8 and the mockup HTML.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the pairing copy module`.

### Task 5: Peer text sanitiser

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (spoofing of the Allow prompt).

**Files:** Create `app/src/pairing/peer-text.ts`; Test `app/test/pairing/peer-text.test.ts`.

**Interfaces:** Produces `sanitisePeerText(raw: string, maxCodePoints?: number): { text: string; clipped: boolean; full: string }` (default 40 for names, 60 for models; `full` is the stripped but unclipped text for a long press) and `PEER_FALLBACK = 'your partner'`. Strips C0 and C1 controls, U+202A to U+202E, U+2066 to U+2069, zero-width characters and unpaired surrogates; collapses whitespace; trims. An empty result returns the fallback.

- [ ] **Step 1: Tests.** `strips bidi overrides so "‮evil" reads as "evil"`; `strips controls and newlines`; `a 5000 code point name clips to 40 and keeps full`; `lone surrogates are removed without throwing`; `ZWJ emoji sequences are kept whole when under the limit`; `empty after stripping returns the fallback`; `a name made of "Allow" words is returned as plain text unchanged`; `idempotent`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/peer-text.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** with code point iteration (no regex on surrogates).
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): sanitise the partner's name and phone model`.

### Task 6: QR text and matrix (installs `qr`)

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (QR content, secret lifetime).

**Files:** Modify `app/package.json`, `pnpm-lock.yaml` (install `qr` exactly 0.7.2 with `pnpm --filter @buridan/app add --save-exact qr@0.7.2`; the lockfile diff is stat only in review); Create `app/src/pairing/qr-render.ts`; Test `app/test/pairing/qr-render.test.ts`.

**Interfaces:** Produces `qrToText(bytes: Uint8Array): string` (base64url, 112 characters for the 84 byte payload, via `toB64u`); `qrMatrix(text: string): QrMatrix` where `QrMatrix = { size: number; dark(x: number, y: number): boolean }` from the library's `encodeQR(text, 'raw')` at error correction low, quiet zone handled by the drawing code not the matrix; `qrPath(m: QrMatrix): string` (one SVG path string of unit squares, runs merged per row); `class QrHolder { set(bytes): void; matrix(): QrMatrix | null; clear(): void }` which keeps the matrix only until `clear()`, copies the bytes in, zero-fills the copy after encoding.

- [ ] **Step 1: Tests.** `qrToText of an 84 byte payload is 112 characters and round-trips through fromB64u and decodeQr`; `the matrix decodes back to the same text` (use the library's own decoder if present, else compare against a stored vector for a fixed payload); `qrPath is deterministic and has no "NaN"`; `the matrix is never kept after clear` (matrix() returns null, internal copy is all zeros); `QrHolder.set zero-fills its byte copy`; `a payload that is not 84 bytes throws before encoding`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/qr-render.test.ts`. Expect FAIL (package missing).
- [ ] **Step 3: Install and implement.** Confirm `pnpm ls qr` shows 0.7.2 and nothing else was added; if the package needs a polyfill under Hermes, stop and escalate (Appendix 7).
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): draw the pairing code as a vector matrix`.

### Task 7: Scan model

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (QR content).

**Files:** Create `app/src/pairing/scan-model.ts`; Test `app/test/pairing/scan-model.test.ts`.

**Interfaces:** Consumes `fromB64u`, `decodeQr` (`core/src/sync/pairing.ts:703`: accepts qr_v 1, mode 1, slot 1, 84 bytes). Produces `classifyScan(text: string): { kind: 'ok'; bytes: Uint8Array } | { kind: 'ignored' }` (any non-Buridan, wrong length, wrong version, wrong mode or slot is `ignored`; the relay id is not checked here, the session answers `not_available` or `relay_refused`); `createScanGate(opts?: { wrongToastAfterMs?: number }): ScanGate` with `feed(text: string, nowMs: number): { kind: 'none' } | { kind: 'found'; bytes: Uint8Array } | { kind: 'wrong_code' }` and `reset()`. The gate returns `found` once only, then ignores everything until `reset()`; it returns `wrong_code` once when only wrong codes have been fed for 3000 ms (default), again no sooner than 3000 ms after.

- [ ] **Step 1: Tests.** `classifyScan table`: valid, empty string, a URL, 111 and 113 character strings, valid base64url of 83 and 85 bytes, qr_v 2, mode 2, slot 0, trailing garbage, a standard (non url-safe) base64 string; `a valid code gives bytes that decodeQr accepts`; `gate: first valid read is found, a second valid read is none`; `gate: wrong codes for 2.9 s give none, at 3 s give wrong_code once`; `gate: a valid code after wrong codes still wins`; `gate: reset allows another read`; `feeding 10000 random strings never throws`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/scan-model.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): classify scanned codes and gate repeats`.

### Task 8: Countdown model

**Tier:** Haiku. **Review:** Sonnet.

**Files:** Create `app/src/pairing/countdown.ts`; Test `app/test/pairing/countdown.test.ts`.

**Interfaces:** Produces `remainingMs(deadlineMs: number, nowMs: number): number` (never negative); `formatClock(ms: number): string` (`m:ss`, rounded up to the second); `announcement(deadlineMs, nowMs, state: { startDone: boolean; thirtyDone: boolean }): 'start' | 'thirty' | null` (one each, never twice); `ALLOW_WINDOW_MS = 120000`, `YESNO_WINDOW_MS = 120000` (mirrors core, asserted against `QR_TTL_MS` for the QR).

- [ ] **Step 1: Tests.** `formatClock(108000) is "1:48"`, `(0) is "0:00"`, `(100) is "0:01"`; `remainingMs never goes negative`; `announcement gives start once then null`; `announcement gives thirty when 30 s or less remain, once`; `a deadline already under 30 s at first render gives start then thirty, never both at once`; `the QR window equals QR_TTL_MS`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/countdown.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the pairing countdown model`.

### Task 9: Flow model (screen state for every driver state)

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/pairing/flow-model.ts`; Test `app/test/pairing/flow-model.test.ts`.

**Interfaces:** Consumes `PairingView`, `PairingFailure`. Produces `inviterScreen(view: PairingView, ui: { appActive: boolean; allowShownAtMs: number | null; nowMs: number; ranOut: boolean }): InviterScreen` with `InviterScreen = { screen: 'starting' | 'invite' | 'invite_veiled' | 'invite_blank' | 'allow' | 'confirm' | 'confirming' | 'paired' | 'startover' | 'unavailable'; ranOut: boolean }` (`ranOut` is passed through from the invite route's state, Task 18, and only ever accompanies the `invite` family); `joinerScreen(view: PairingView, ui: { hasIdeas: boolean; permission: Permission; prescanDone: boolean }): JoinerScreen` with `JoinerScreen = 'prescan' | 'permission' | 'denied' | 'denied_blocked' | 'scanning' | 'waiting' | 'check' | 'paired' | 'startover' | 'unavailable'`; `export type Permission = 'undetermined' | 'granted' | 'denied' | 'denied_blocked'`; `startOverKind(f: PairingFailure): 'joiner_reason' | 'inviter_stopped' | 'unavailable'`. The mapping is total: a `switch` with an exhaustive `never` check.

- [ ] **Step 1: Tests.** One test per view kind for each role (`idle`, `qr`, `expired`, `allow`, `confirm`, `confirming`, `waiting`, `check`, `paired`, `failed` with each of the 12 `PairingFailure` values); `an inactive app blanks the invite even when the view is qr`; `the prescan screen is shown only when hasIdeas and not yet done`; `hasIdeas false skips straight to permission`; `denied versus denied_blocked`; `a stale allow view older than 2 minutes when the app returns maps to invite with ranOut true, never to startover`; `a fresh qr view after an answered prompt maps to invite with ranOut true until dismissed`; `not_available maps to unavailable with PAIRING_NOT_AVAILABLE_TEXT`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/flow-model.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): map pairing views to screen states`.

### Task 10: Notice and failure copy mapping

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/pairing/notice-map.ts`; Test `app/test/pairing/notice-map.test.ts`.

**Interfaces:** Consumes `COPY`, `sanitisePeerText`, `SyncUiNotice`, `PairingNotice`, `PairingFailure`. Produces `failureText(f: PairingFailure, inviterName: string | null, welcomeCode?: string): { primary: string; details?: string }` (design 7.3; `welcome_rejected` puts the code only in `details`); `pairingNoticeText(n: PairingNotice): { text: string; action: 'retry' | 'none' }`; `syncNoticeView(n: SyncUiNotice, ctx: { partnerName: string | null; partnerDeviceId: string | null; nowMs: number }): { code; severity: 'info' | 'warn' | 'alarm'; text: string; action: 'open_date_settings' | 'open_store' | 'retry' | 'open_idea' | 'dismiss' | 'ask_first' | 'copy_details' | 'none'; minutesOff?: number }`; `visibleNotices(ns: readonly SyncUiNotice[], ctx): readonly SyncNoticeView[]` (hides `space_deleted`, hides `gap` until it has lasted an hour, shows `delivery_stalled` only when the partner is the named device, orders alarms first).

- [ ] **Step 1: Tests.** `every PairingFailure has text`; `welcome_rejected primary text never contains the welcome code`; `clock_skew says "about N minutes" from serverTimeMs and nowMs, rounded, never negative`; `equivocation names the partner and uses the benign cause first`; `space_deleted is never visible`; `gap is hidden under an hour and visible after`; `alarms sort first`; `an unknown device id falls back to "your partner"`; `a partner name with a bidi override is sanitised in the sentence`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/notice-map.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): map pairing and sync notices to words`.

### Task 11: Space status model (banner, ended copy, "since" dates)

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (tombstone and verification rule).

**Files:** Create `app/src/pairing/space-model.ts`; Test `app/test/pairing/space-model.test.ts`.

**Interfaces:** Consumes `UsSnapshot`, `Banner` (`none | cannot_reach | not_reaching_partner | relay_unproven_end | relay_unproven_end_clock`). Produces `spaceStatus(s: UsSnapshot): SpaceStatus` with `SpaceStatus = { editable: boolean; banner: 'none' | 'cannot_reach' | 'not_reaching_partner' | 'relay_unproven_end' | 'relay_unproven_end_clock' | 'ended_self' | 'ended_partner' | 'lost'; sinceMs: number | null; endedAtMs: number | null; offerStartNew: boolean; retry: boolean }`; `formatDate(ms: number, locale?: string): string` (short, e.g. "Dec 3", takes the clock from the snapshot, no `Date.now`); `readOnlyCopyKind(s: UsSnapshot): 'left' | 'ended_by_partner' | null`. Rules: `relay_unproven_end*` and `cannot_reach` are always `editable: true`; `offerStartNew` is true whenever the banner is `cannot_reach` (the runtime offers the new space on any `cannot_reach`: `bannerNow()` at `app-session.ts:484` and the `startNewSpace()` guard at `:1027`; design 7.2's 24 hours across 3 launches is superseded, Appendix 18); this model never recomputes it; `readonly` mode is `editable: false` with the copy kind from `ended.by`.

- [ ] **Step 1: Tests.** `relay_unproven_end keeps editable true and uses the exact tombstone words`; `relay_unproven_end_clock uses the clock wording of design 7.2`; `cannot_reach is editable, has retry, has sinceMs, offerStartNew is true exactly when the banner is cannot_reach`; `not_reaching_partner is editable with no start-new offer`; `readonly with by self gives left, by partner gives ended_by_partner`; `readonly without an ended record is treated as lost, never as editable`; `mode lost is not editable`; `no function reads Date.now` (source scan of the file); `formatDate uses the snapshot clock`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/space-model.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): model the space status for the banner`.

### Task 12: Add all planner

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (copies the person's ideas into a shared list).

**Files:** Create `app/src/pairing/add-all.ts`; Test `app/test/pairing/add-all.test.ts`.

**Interfaces:** Consumes `ModelState`, `listIdeas`, `ideaView`, `DraftWriter` types from `@buridan/core`. Produces `planAddAll(earlier: ModelState, current: ModelState, added: ReadonlySet<string>, opts: { skipDuplicates: boolean }): AddAllPlan` with `AddAllPlan = { toAdd: { earlierId: string; kind: Kind; fields: Partial<Record<FieldName, FieldValue>> }[]; duplicates: number; alreadyAdded: number }` (`duplicates` is always counted so the screen can ask first); `buildDraft(w: DraftWriter, nowMs: number, item): OpDraft` (an `ideaCreate`); `CHUNK = 25`. Rules (design 6.5 and 14, v0.1 "Add all" only): ideas only, no labels, no reactions, newest first order preserved; an idea whose earlier id is in `added` is skipped; an idea whose kind and exact name equals a live idea in the current list is a duplicate: the screen first offers "N are already on our list. Skip them?" (design 6.5, yes by default) and the planner drops duplicates from `toAdd` only when `skipDuplicates` is true; deleted earlier ideas are ignored; fields over a limit are dropped by the same rule `ideaCreate` enforces, never truncated silently (name is required).

- [ ] **Step 1: Tests.** `plans every live earlier idea once`; `a duplicate by kind and exact name is counted in duplicates and left out of toAdd only when skipDuplicates is true`; `with skipDuplicates false the duplicates are added`; `the same name with a different kind is added`; `ids in added are skipped`; `deleted earlier ideas are ignored`; `running the plan twice against the updated current list with skipDuplicates true adds nothing` (idempotence); `order is newest first`; `a 2000 idea earlier list plans in under 200 ms`; `every built draft parses with parseOp`; `labels and reactions of earlier ideas are not copied`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/add-all.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): plan copying the earlier ideas into the shared list`.

### Task 13: Add all store and runner

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high**.

**Files:** Create `app/src/pairing/add-all-store.ts`; Test `app/test/pairing/add-all-store.test.ts`.

**Interfaces:** Follows the pattern of `app/src/ideas/skipped-store.ts` (`buridan-ui.db` through `launch.openNamedDb`, keyed by device id). Produces `createAddAllStore(db: SqlDb, deviceId: string): { load(): Promise<ReadonlySet<string>>; mark(ids: readonly string[]): Promise<void>; clear(): Promise<void> }`; `runAddAll(deps: { skipDuplicates: boolean; ideas: IdeasSession; earlier: ModelState; store: AddAllStore; onProgress(done: number, total: number): void; signal: { cancelled: boolean } }): Promise<AddAllResult>` with `AddAllResult = { status: 'done'; added: number; skipped: number } | { status: 'paused_quota' } | { status: 'cancelled'; added: number } | { status: 'failed'; reason: 'not_started' | 'read_only'; added: number }`. Order: write a chunk of drafts through `ideas.write`, mark the earlier ids only after each write returns `ok`; a `maybe_saved` is not marked and is not retried inside the run (the next run's duplicate check reconciles); `read_only` or `not_started` stops at once.

- [ ] **Step 1: Tests.** `marks ids only after an ok write`; `a maybe_saved write is not marked and the next run does not add a duplicate once the idea appears`; `a kill after chunk 2 resumes at chunk 3` (store persists across a new runner); `cancel stops between chunks`; `read_only stops with added count`; `a double tap runs once` (second call returns the same promise); `a quota pause is reported as paused_quota`; `a partner editing the list meanwhile does not break dedupe`; `clear wipes the set at Delete this copy`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/add-all-store.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.** The `quota_full` pause is read from `AppSession.notices()` through the `UsSession` snapshot.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): run Add all in resumable chunks`.

### Task 14: Join intent and first-launch name

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/src/pairing/join-intent.ts`; Test `app/test/pairing/join-intent.test.ts`.

**Interfaces:** Produces `createJoinIntent(): { set(): void; take(): boolean; peek(): boolean }` held in a module singleton with `resetJoinIntentForTests()`; it stores nothing on disk (a killed app returns to onboarding). The onboarding join button (Task 23) calls `set()` after `createIdentity(name)` succeeds with the typed name (the same `validateDisplayName` rule as "Start our list"); the main shell calls `take()` once after the guard flips and routes to `pair/join`.

- [ ] **Step 1: Tests.** `take returns true once then false`; `peek does not consume`; `set twice is one intent`; `nothing is written to storage` (spy on the vault and db: no calls).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/join-intent.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): remember the join intent across the name step`.

### Task 15: Pairing icons

**Tier:** Haiku (mechanical). **Review:** Sonnet.

**Files:** Modify `app/scripts/gen-icons.mjs` (`ICON_NAMES`), regenerated `app/src/icons/icon-data.ts`; Test `app/test/ui/icons.test.ts` (extend).

**Interfaces:** Adds `hourglass`, `refresh-cw`, `users`, `lock`, `shield-check`, `scan-line`, `camera`, `circle-check`, `smartphone`, `qr-code`, `wifi` (sources exist in `docs/design/src/icons/`; `x`, `check` and `triangle-alert` are already present). Order follows the file.

- [ ] **Step 1: Tests.** `every pairing icon name resolves to path data`; `gen-icons --check passes`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/ui/icons.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the list change and run `node app/scripts/gen-icons.mjs`.
- [ ] **Step 4:** Re-run plus `node app/scripts/gen-icons.mjs --check`. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the pairing icons`.

### Task 16: Install `expo-camera` and configure the plugin

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (a stray microphone permission is a privacy defect).

**Files:** Modify `app/package.json`, `pnpm-lock.yaml`, `app/app.json`; Test `app/test/pairing/camera-config.test.ts`.

**Interfaces:** `expo-camera` installed with `pnpm --filter @buridan/app exec expo install expo-camera` and verified to resolve to 58.0.15 exactly (pin it; if the table gives another version, stop and escalate). `app.json` plugin entry `["expo-camera", { "cameraPermission": <text from COPY.extra>, "recordAudioAndroid": false }]` and nothing that requests the microphone.

- [ ] **Step 1: Tests.** `app.json carries the expo-camera plugin with recordAudioAndroid false`; `no microphone permission or description string in app.json`; `the camera usage text says what the camera is for and that no photos are kept`; `package.json pins expo-camera 58.0.15`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/pairing/camera-config.test.ts`. Expect FAIL.
- [ ] **Step 3: Install and configure.** Then run `app/scripts/android-build.sh --dry-run` and `app/scripts/ios-sim-run.sh --dry-run` (as written in AGENTS.md; they prebuild into a scratch copy) and confirm the scratch manifest holds `CAMERA` and no `RECORD_AUDIO`, and the scratch Info.plist holds `NSCameraUsageDescription` and no microphone key; `node app/scripts/verify-backup.mjs` still passes.
- [ ] **Step 4:** Re-run the jest command. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the camera for reading the pairing code`.

### Task 17: Shared pairing components (QR tile, countdown, peer card)

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (renders the QR and untrusted text). Quality floor: Q1, Q2, Q7, Q8, Q9, Q10.

**Files:** Create `app/src/pairing/components/QrTile.tsx`, `Countdown.tsx`, `PeerCard.tsx`; Test `app/test/screens/pairing-components.test.tsx`.

**Interfaces:** `QrTile({ holder: QrHolder; veiled: boolean; blank: boolean })` draws the matrix with `react-native-svg` on a white tile with a quiet zone in both themes, label "Pairing code, expires in 2 minutes" and no description of the pattern, the veil text "Code expired"; `Countdown({ deadlineMs, nowMs, label })` renders `formatClock` and calls a polite live-region announcement via `accessibilityLiveRegion` and `AccessibilityInfo.announceForAccessibility` only at the two moments of `announcement()`; `PeerCard({ name, model, onLongPress })` renders sanitised text, the full text on long press in an accessible dialog.

- [ ] **Step 1: Tests.** `QrTile draws one path and no Image`; `QrTile blank renders no path at all`; `the tile has the label and no matrix data in any accessibility prop`; `Countdown announces twice at most`; `PeerCard shows a clipped name and the full text on long press`; `PeerCard never renders raw bidi characters`; `at font scale 2 the PeerCard wraps and the QR size is unchanged`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-components.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement** with theme tokens and `AppText`; reduced motion makes the veil a cross-fade.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the QR tile, countdown and peer card`.

### Task 18: Inviter screen (p-invite) and the invite route

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (QR lifetime). Quality floor: Q1, Q2, Q3, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/app/pair/invite.tsx`; Modify `app/src/shell/RootShell.tsx` (register `pair/invite` as a full-screen modal inside the main group); Test `app/test/screens/pairing-invite.test.tsx`.

**Interfaces:** The route calls `startInviting()` on mount and `cancel()` on unmount or close; it holds the `QrHolder` in a ref and feeds it from `qr` views, clearing it at `expired`, `cancel`, any non-qr view and when `AppState` is not `active`. Screen states follow the inviter table (`starting`, `invite`, `invite_veiled`, `invite_blank`, `startover`, `unavailable`). "Show a new code" calls `startInviting()` again. The local ran-out notice lives in invite route state (`useState` in `pair/invite.tsx`, never in params): the prompt components report `onAnswered('deny' | 'no' | 'timeout')` upward, the route sets `ranOut` before calling `deny()` or `no()`, and the flag survives the view swap to a fresh `qr`, renders above the tile as "Pairing did not finish. Nothing was shared." (polite live region), and clears on dismiss, on the next prompt, or on cancel. `join_attempt_failed` renders as the non-terminal banner of design 6.2 beside the live tile. The headline and instruction hide at 200 percent text so the QR and Cancel stay on screen (design 10). The one-line instruction and the on-their-phone sentence come from `COPY.invite` and `COPY.extra`.

- [ ] **Step 1: Tests (fake pairing).** `shows the tile and Expires in 2:00 for a qr view`; `at expiry the tile is veiled and the primary action is Show a new code`; `the QR is gone from the tree after the app goes inactive and back with no flash of the old code`; `Cancel and close call cancel exactly once`; `unmount calls cancel`; `the route params are empty` (no QR in params); `a connection_problem notice shows No connection. Both phones need to be online. with Try again`; `a join_attempt_failed notice shows exactly "Someone tried to join and it did not work. Nothing was shared. Your code still works." above a still-live tile and the countdown keeps running`; `after deny(), no() or a prompt timeout swaps the view to a fresh qr the ran-out notice shows above the new tile and the tile is the new code`; `the ran-out notice clears when dismissed and when the next prompt opens`; `not_available shows Pairing is not available in this build and no tile`; `at font scale 2 the headline is hidden and the tile and Cancel remain`; `a double tap on Show a new code calls startInviting once`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-invite.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): show the pairing code to the inviter`.

### Task 19: Allow and Yes/No prompts (p-allow, p-confirm)

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (a wrong tap pairs a stranger or loses the list; stale prompts). Quality floor: Q1, Q3, Q4, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/pairing/components/AllowPrompt.tsx`, `ConfirmPrompt.tsx`; Modify `app/src/app/pair/invite.tsx`; Test `app/test/screens/pairing-prompts.test.tsx`.

**Interfaces:** `AllowPrompt({ name, model, deadlineMs, onAllow, onDeny })`: PeerCard, the safety sentence, "Allow <name>" primary and "Don't allow" with equal reach, "This request expires in m:ss"; never autofocuses Allow; focus lands on the heading. `ConfirmPrompt({ name, model, inviterName, deadlineMs, onYes, onNo })`: "Look at <name>'s phone", the sentence the other phone should show, "Yes, it says that" primary, "No". The screen starts the 2:00 timer when the view first appears (design 6.2); at the end it calls `deny()` or `no()`; the route (Task 18) then shows the local ran-out notice above the fresh QR. An explicit tap on Don't allow or No does the same. Android back and close mean Don't allow and No. Every action disables both buttons once pressed (Q3).

- [ ] **Step 1: Tests (fake timers).** `Allow shows the sanitised name and model, never raw bidi`; `a name of "Allow Sam now" is plain text and the primary label is Allow plus the sanitised name`; `focus is not on Allow when the prompt opens`; `Allow calls allow() once even on a double tap`; `Don't allow calls deny()`; `back calls deny()`; `after 2:00 deny() is called once and onAnswered('timeout') fires`; `Don't allow and No report onAnswered the same way as the timer`; `the timer restarts from the prompt appearance after a resume`; `Yes calls yes() once, No calls no(), back calls no()`; `a confirm view replaced by paired cancels its timer`; `an allow view that arrives while a confirm timer is running resets state` (stale prompt never answers the wrong request).
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-prompts.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): ask the inviter to allow and confirm`.

### Task 20: Scanner and p-scan with permission states

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (camera permission, QR handoff). Quality floor: Q1, Q2, Q5, Q6, Q7, Q8, Q9, Q10.

**Files:** Create `app/src/pairing/components/Scanner.tsx`, `PermissionPanel.tsx`; Test `app/test/screens/pairing-scanner.test.tsx` (mock `expo-camera`).

**Interfaces:** `Scanner({ onCode(bytes: Uint8Array): void; onWrongCode(): void; active: boolean })` wraps `CameraView` (back camera, `barcodeScannerSettings={{ barcodeTypes: ['qr'] }}`, `onBarcodeScanned` unset when `active` is false, torch off, no audio) and the `createScanGate()` from Task 7; `usePairingPermission(): { state: Permission; request(): Promise<void>; openSettings(): void }` over `useCameraPermissions`, state `denied_blocked` when the OS says it cannot ask again. `PermissionPanel`: first-time sentence plus Continue; denied panel (calm, no error color, no Buri) with "Open Settings" and "Not now" and the one line that re-prompting needs Settings. The scanner screen is dark in both themes, has a viewfinder frame, one instruction line, a close control and the pill "Camera on. No photos are taken." On a valid read the camera stops at once, a "Joining..." veil covers the frozen preview, the bytes go to `startJoining` once and are zero-filled after the call returns. "That is not a Buridan code." is a toast announced to the screen reader after 3 s of wrong codes only. Orientation is portrait; there is no torch control in v0.1 (Appendix 8).

- [ ] **Step 1: Tests.** `the permission is requested only when the scan screen opens, never earlier`; `undetermined shows the sentence and Continue, then the OS prompt`; `denied shows Open Settings and Not now`; `denied_blocked says re-prompting needs Settings and does not call request`; `a valid code calls onCode once and a second valid code does nothing`; `the bytes passed to startJoining are zero after the call returns`; `a foreign code is ignored, and after 3 s a toast is announced once`; `onBarcodeScanned is unset when active is false (backgrounded)`; `no microphone permission is requested`; `the scanner background is dark in light and dark themes`; `the close control returns focus to the previous screen`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-scanner.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): scan the pairing code with the camera`.

### Task 21: Joiner route, pre-scan notice and Add all hand-off

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (tells a person what happens to their ideas). Quality floor: Q2, Q3, Q4, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/app/pair/join.tsx`, `app/src/pairing/components/PrescanPanel.tsx`; Modify `app/src/shell/RootShell.tsx`; Test `app/test/screens/pairing-join.test.tsx`.

**Interfaces:** The route takes N, the phone's own live ideas count, from `listIdeas` on the current model through `useSnapshot()` of the ideas session. If N > 0 it shows `p-prescan` first (design 14.5 wording: "Your N ideas become a read-only copy", "They stay on this phone. You can copy any of them into the shared list later", "Nothing is shared yet", buttons "Scan the code" and "Not now"); if N is 0 it goes straight to the permission step. It calls `startJoining(bytes)` from the scanner and renders the joiner states of the table; leaving the route calls `cancel()`.

- [ ] **Step 1: Tests.** `with 23 ideas the prescan shows 23 and both read-only sentences`; `with 0 ideas the prescan is skipped`; `with 1 idea the count is singular`; `deleted ideas are not counted`; `Not now closes without calling startJoining or requesting the camera`; `Scan the code opens the permission step`; `the route cancels the session on unmount`; `a joiner who is already paired is redirected out of the route`; `at font scale 2 Scan the code stays reachable`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-join.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the joiner route and the pre-scan notice`.

### Task 22: Joiner waiting, check, paired and start-over screens

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. Quality floor: Q1, Q2, Q3, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/pairing/components/JoinerStates.tsx`; Modify `app/src/app/pair/join.tsx`, `app/src/app/pair/invite.tsx` (shared `p-paired` and `p-startover`); Test `app/test/screens/pairing-joiner-states.test.tsx`.

**Interfaces:** `waiting` ("Waiting for the other phone", Buri `deciding`, Cancel is `giveUp()`); `check` ("Paired with <inviter>", "<inviter> still has to confirm", "Keep it open", Cancel is `giveUp()`, no "See our list"); `paired` (headline, `PeerCard` with the model only when known, "Your list is on its way" line, "See our list" leaves the route and opens Ideas); `startover` (one sentence from `failureText`, one primary "Start over" that resets to the first step of the role, a "Details" line only for `welcome_rejected`). The p-paired "Not this phone? Start over" link is omitted until root decides (Appendix 6).

- [ ] **Step 1: Tests.** `check shows the exact sentence and no See our list`; `Cancel on waiting and check calls giveUp once`; `each of the 8 joiner reasons shows its sentence and a single primary action`; `welcome_rejected hides the code behind Details and the main sentence is generic`; `paired shows no model when it is null`; `See our list opens the Ideas tab`; `a failed view for the inviter shows aborted wording, not a joiner reason`; `Start over returns to the prescan or scan step and resets the gate`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-joiner-states.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): show the joiner's waiting, paired and start-over states`.

### Task 23: Enable the onboarding join path

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. Quality floor: Q2, Q3, Q5, Q8.

**Files:** Modify `app/src/app/onboarding.tsx` (the `onboarding-join` button, currently disabled with `COPY.extra.joiningLater`), `app/src/shell/RootShell.tsx` (consume the join intent once after the guard flips), `app/src/ideas/copy.ts` (retire `extra.joiningLater`); Test `app/test/screens/onboarding-join.test.tsx` (extend the existing onboarding tests).

**Interfaces:** The button validates the name with `validateDisplayName` (same rule as Start), calls `createIdentity(name)`, then `createJoinIntent().set()`; the main shell calls `take()` once and pushes `pair/join`. A thrown `invalid_name` or a failed create shows the same inline error as Start (`COPY.extra.startFailed`).

- [ ] **Step 1: Tests.** `the join button is enabled once the name is valid`; `an empty name shows the name error and does not create an identity`; `a valid name creates the identity then opens the join route once`; `a double tap creates one identity`; `a failed createIdentity keeps the typed name and shows the error`; `Start our list is unchanged`; `after joining is abandoned the person lands on Ideas, not on onboarding`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/onboarding-join.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run plus the existing onboarding and shell tests. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): let a first launch join a partner's list`.

### Task 24: Us sheet and the avatars entry

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. Quality floor: Q1, Q2, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/app/us.tsx`, `app/src/pairing/components/UsHeaderButton.tsx`; Modify `app/src/ideas/components/IdeasView.tsx` (header avatars button), `app/src/app/(tabs)/tonight.tsx` (toolbar avatars button, over `PlaceholderScreen`), `app/src/shell/RootShell.tsx` (`us` with `formScreenOptions`); Test `app/test/screens/pairing-us.test.tsx`.

**Interfaces:** The Us sheet content by mode (design 6.4): solo shows "Invite your partner" (opens `pair/invite`) and "My partner already started one" (opens `pair/join`); paired shows both names, read-only (self from the snapshot, the partner sanitised; design 6.4's "name (editable)" is deferred because no rename API exists, Appendix 19), the connection line from `status`, active notices through `visibleNotices`, the "Your ideas from before" row when `earlierIdeaCount > 0`, and "Leave this list"; readonly shows the ended panel entry (Task 28); `lost` shows the recovery entry (Task 31). The avatars button has the accessible name "Us" and a badge dot when a notice or banner is active (never color alone: the dot has a text label in the accessible name).

- [ ] **Step 1: Tests.** `solo shows invite and join rows and no Leave`; `paired shows both names, the partner sanitised, and no edit control for the name`; `the avatars button appears in the Ideas header and the Tonight toolbar`; `the badge dot is present with a notice and the accessible name says so`; `readonly shows the ended entry and no Leave`; `the Us sheet focus returns to the avatars button on close`; `at font scale 2 every row stays reachable`; `no partner phone model is invented where the session does not know it`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-us.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run plus `test/screens` for the Ideas header. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): add the Us sheet`.

### Task 25: Space banner, unreachable and unproven-end states

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (tombstone rule shown to the person). Quality floor: Q2, Q5, Q7, Q8, Q9, Q10.

**Files:** Create `app/src/pairing/components/SpaceBanner.tsx`; Modify `app/src/ideas/components/ReadOnlyNotice.tsx` (replaced by the banner), `app/src/ideas/components/IdeasView.tsx` (banner slot at line ~372), `app/src/ideas/capabilities.ts`; Test `app/test/screens/pairing-banner.test.tsx`.

**Interfaces:** `SpaceBanner` reads `spaceStatus()` and renders: `cannot_reach` ("Cannot reach your space since <date>. Your changes are saved here and will send when it is back." with "Try again", and "Start a new space" (offered with the banner, per the runtime) which opens a confirm dialog naming the outcome and calls `startNewSpace()`); `not_reaching_partner`; `relay_unproven_end` and `_clock` (the exact words of design 7.2, no read-only effect); `ended_self` and `ended_partner` (the read-only banner with the date, "Start a new list" and "Delete this copy", Task 28). `capabilities()` keeps `canAdd` and the rest from `editable`; the placeholder `COPY.extra.readOnly` is removed.

- [ ] **Step 1: Tests.** `relay_unproven_end shows the exact words and the list stays editable`; `cannot_reach shows the date, Try again and no read-only effect`; `Start a new space appears whenever the banner is cannot_reach (the runtime rule) and confirms before calling startNewSpace`; `a failed startNewSpace shows the reason and keeps the list`; `a banner of none renders nothing and no layout gap`; `readonly renders the real read-only banner with the ended date and who ended it`; `the old ReadOnlyNotice export is gone`; `Try again calls the session once per tap`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-banner.test.tsx test/screens`. Expect FAIL.
- [ ] **Step 3: Implement.** Run the existing ideas capability tests and update their expectations only where the notice type changed.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): show the real space banner instead of the read-only placeholder`.

### Task 26: Notice banners and the alarm sheet

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. Quality floor: Q2, Q4, Q5, Q6, Q8, Q10.

**Files:** Create `app/src/pairing/components/NoticeBanner.tsx`, `AlarmSheet.tsx`, `app/src/pairing/alarm-seen.ts`; Modify `app/src/app/us.tsx`; Test `app/test/screens/pairing-notices.test.tsx`, `app/test/pairing/alarm-seen.test.ts`.

**Interfaces:** `NoticeBanner` renders one `SyncNoticeView` with its action (open date settings via `Linking.openSettings`, open the store, retry, open the idea, dismiss, copy details). `AlarmSheet` opens once per `(deviceId, code)` for `equivocation` and the second-party alarm, with "Ask Sam first" and "Leave this list"; `alarm-seen.ts` records the pair in `buridan-ui.db` so a relaunch does not reopen it (Appendix 9). The sheet moves focus in and returns it on close (Q6).

- [ ] **Step 1: Tests.** `each visible notice renders its copy and action`; `clock_skew shows about N minutes`; `the alarm sheet opens once per device and code across a relaunch`; `Ask Sam first closes and keeps the banner`; `Leave this list opens the Leave dialog`; `dismiss on bad_item removes it`; `internal_error offers Copy details that copies no secret`; `notices never steal focus when they appear`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-notices.test.tsx test/pairing/alarm-seen.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): show sync notices and the alarm sheet`.

### Task 27: Leave this list

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (leave; irreversible for the shared copy). Quality floor: Q1, Q3, Q4, Q5, Q6, Q8.

**Files:** Create `app/src/pairing/components/LeaveDialog.tsx`; Modify `app/src/app/us.tsx`; Test `app/test/screens/pairing-leave.test.tsx`.

**Interfaces:** The dialog names the outcome: "Leave and keep a read-only copy" (primary) and "Cancel" (design 8). Confirm calls `UsSession.leave()` once; both buttons disable while it runs. `{ ok: true }` closes the dialog and the screens show the ended panel; `{ ok: false, reason: 'network' | 'refused' }` shows the plain reason with "Try again" and keeps the list editable (nothing changed).

- [ ] **Step 1: Tests.** `the primary button text is the outcome`; `a double tap sends leave once`; `network failure keeps the list editable and offers Try again`; `refused shows its own sentence`; `success shows the read-only copy with the partner's reactions absent`; `Cancel changes nothing`; `leave is not offered in solo or readonly`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-leave.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): leave the shared list and keep a read-only copy`.

### Task 28: Ended-space screen (p-readonly) and Delete this copy

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (deletes the only copy; both read-only copies). Quality floor: Q1, Q3, Q4, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/app/ended.tsx`, `app/src/pairing/components/EndedPanel.tsx`; Test `app/test/screens/pairing-ended.test.tsx`.

**Interfaces:** Two copies of the read-only wording (design 6.5): "You left this list on <date>. This is a read-only copy of your N ideas." and "<Name> ended the shared list on <date>. This is a read-only copy of your N ideas. You can still look through it." (N from `ended.model`). Actions: "Start a new list" (Task 29, behind root's decision) and "Delete this copy" (a confirm dialog naming "Delete this copy and its N ideas", then `UsSession.deleteThisCopy()` once, then the app returns to first launch). The ideas list and form stay read-only through `capabilities()`.

- [ ] **Step 1: Tests.** `by self shows the left sentence`; `by partner shows the ended sentence with the sanitised name`; `N counts live ideas in the ended copy`; `the ended model contains no partner reaction` (assert through `reactionView` and through the fake's `endedCopy`); `Delete this copy asks first and names the outcome, runs deleteThisCopy once, then routes to first launch`; `a failed delete keeps the copy and shows the error`; `no add or edit control is reachable in readonly`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-ended.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): show the ended space and let the person delete the copy`.

### Task 29: Start a new list from an ended space

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (could lose the read-only copy). **Decision (owner, 2026-12-21):** option (a), see Decisions recorded. The real runtime offers no way to pair again while keeping the ended copy (`pairing-session.ts:188` needs `mode === 'solo'`; `startNewList()` is only for lost-key boot states).

**Files:** Modify `app/src/runtime/app-session.ts` (a new additive operation that archives the ended copy as a solo "ideas from before" record the existing `soloCopy()` path reads) with its own tests in `app/test/runtime/`, and `app/src/pairing/components/EndedPanel.tsx`.

**Interfaces:** `AppSession.archiveEndedAndStartSolo(): Promise<void>`. The button is named by outcome and confirmed.

- [ ] **Step 1: Tests.** `the ended copy survives as the earlier ideas and mode becomes solo`; `Add all offers those ideas after the next pairing`; `a kill halfway leaves either the old state or the new, never neither` (kill the process at every commit boundary of the operation; required); `no key or roster of the ended space survives in the new solo state`; `a double tap runs once`.
- [ ] **Step 2:** Run the new test files. Expect FAIL.
- [ ] **Step 3: Implement** the operation as one atomic `Store.commit` where the store allows it.
- [ ] **Step 4:** Re-run plus `pnpm --filter @buridan/app exec jest test/runtime`. Expect PASS. If this touches nothing in core, no relay simulation is needed; if it does, re-run `pnpm --filter @buridan/relay test`.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): start a new list from an ended space`.

### Task 30: Your ideas from before and the Add all screen

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (copies ideas into the shared list). Quality floor: Q1, Q2, Q3, Q4, Q5, Q6, Q8, Q9, Q10.

**Files:** Create `app/src/app/earlier.tsx`, `app/src/pairing/components/AddAllPanel.tsx`; Test `app/test/screens/pairing-earlier.test.tsx`.

**Interfaces:** Lists the earlier ideas read-only (name and kind chip only), shows N, and offers one button "Add all N to our list" (v0.1 has no per-idea add). It runs `runAddAll` with progress "Adding 25 of 120", Cancel, the quota pause line "Paused until tomorrow" (from `paused_quota`), a prompt before the run when duplicates exist ("N are already on our list. Skip them?", yes by default, design 6.5), the finished line with the added and skipped counts, and keeps the screen reachable from the Us sheet until the person clears it.

- [ ] **Step 1: Tests.** `shows N and the names, read only`; `Add all runs once on a double tap and shows progress`; `when duplicates exist a prompt reads "N are already on our list. Skip them?" with yes selected, and choosing no adds them too`; `with zero duplicates no prompt shows`; `cancel stops and reports how many were added`; `quota pause shows Paused until tomorrow and allows resume later`; `after done the button is replaced by the finished line`; `when the space turns read-only mid run the run stops and the added count is shown`; `the screen opens with no ideas from before as an empty state with a way back`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-earlier.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): copy a joiner's earlier ideas into the shared list`.

### Task 31: Recovery screens for lost, mismatched or unreadable keys

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (wipes keys). Quality floor: Q2, Q3, Q4, Q5, Q6, Q8, Q10.

**Files:** Create `app/src/app/recovery.tsx`; Modify `app/src/shell/RootShell.tsx` (route guard for the non-normal boots `lost_keys`, `mismatch`, `keys_present_db_empty`, `keys_unreadable`); Test `app/test/screens/pairing-recovery.test.tsx`.

**Interfaces:** Uses only existing operations: `leaveOldThenStartNew()` ("Leave the old list and start a new one"), `startNewList()` (the screen derives "allowed" itself: boot is `lost_keys`, `mismatch` or `keys_present_db_empty`, or boot is `keys_unreadable` and `keysRetryFailures() >= 3`; the runtime's `newListAllowed` at `app-session.ts:826` is internal and not on the interface), `retryKeys()` with `keysRetryFailures()`, and `deleteThisCopy()`. Words from design 8 ("Something is missing on this phone..."). Each action is named by outcome and confirmed when it wipes.

- [ ] **Step 1: Tests.** `keys_unreadable offers Try again and after 3 failures offers Start a new list`; `leave and start new calls leaveOldThenStartNew once and shows a failure without wiping`; `lost_keys offers Start a new list`; `every wiping action confirms with the outcome named`; `the normal boot never shows the recovery route`; `the ideas screens for these boots stay read-only as before`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-recovery.test.tsx`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): recovery screens for a lost or unreadable phone`.

### Task 32: Screen-capture protection (CLOSED: skipped in v0.1, owner and root 2026-12-21; do not build)

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. **Gate:** only if root approves the dependency (design 9, owner approved it as optional). Installed by this task only: `pnpm --filter @buridan/app exec expo install expo-screen-capture` resolving to 58.0.6, pinned.

**Files:** Modify `app/package.json`, `pnpm-lock.yaml`, `app/src/app/pair/invite.tsx`; Test `app/test/screens/pairing-capture.test.tsx` (mock the module).

**Interfaces:** `usePreventScreenCapture('pairing-invite')` active only while the QR tile is visible; released at expiry, close and background. On iOS the effect needs a real device (owed row).

- [ ] **Step 1: Tests.** `capture is prevented only while a QR is shown`; `released on expiry, cancel and background`; `a missing module does not crash the invite screen`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/screens/pairing-capture.test.tsx`. Expect FAIL.
- [ ] **Step 3: Install and implement.**
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `feat(app): block screenshots while the pairing code shows`.

### Task 33: Accessibility suite, 200 percent text, reduced motion

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium.

**Files:** Create `app/test/a11y/pairing.test.tsx`; fix findings in the screens (no new feature code); reuse `app/test/a11y/helpers.ts` and `app/test/support/text-scale.ts`.

**Interfaces:** `auditTree` from the ideas suite. Renders the invite (qr, expired, blank), allow, confirm, prescan, scan (granted, denied, denied_blocked), waiting, check, paired, startover (each reason), Us (solo, paired, readonly), banner (each kind), ended (both copies), earlier, leave dialog, alarm sheet, recovery, in light and dark, at font scale 1 and 2, with reduced motion on and off.

- [ ] **Step 1: Tests.** `no screen has an audit violation`; `at scale 2 the invite hides the headline and keeps the tile and Cancel`; `a 120 code point emoji partner name wraps on allow, confirm and the Us sheet at scale 2`; `with reduced motion no component starts an Animated timing or spring`; `every icon-only button has an accessibilityLabel`; `the countdown announces exactly twice over a full 2 minutes`; `contrast pairs used by the veil, banners and the scanner pill pass 4.5 and 3 in both schemes`; `the scan screen is dark in both themes`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/a11y/pairing.test.tsx`. Expect FAIL where screens have gaps.
- [ ] **Step 3: Fix** each violation in the owning component; do not weaken the audit.
- [ ] **Step 4:** Re-run. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `test(app): accessibility suite for the pairing screens`.

### Task 34: Contract and privacy tests

**Tier:** Sonnet medium. **Review:** Opus 4.8 **high** (privacy, tombstone rule, secrets).

**Files:** Create `app/test/contract/pairing-contract.test.tsx`; use the real `AppSession` fixtures from `app/test/runtime/session-fixtures.ts` for the tombstone cases.

**Interfaces:** None new.

- [ ] **Step 1: Tests.** `no QR bytes or text in navigation params, router state, console, logs, toasts or snapshots` (run a full inviter flow with spies; search every captured string for the QR text and for any 8 byte window of the bytes); `source scan: only pair/invite and the pairing components import the qr library, and nothing under app/src/pairing imports from core/src/sync internals except fromB64u, toB64u and decodeQr`; `source scan: no console call and no Date.now under app/src/pairing`; `tombstone cases end to end on the real session`: verified leave_sig makes the copy read-only with the right ended copy; unverifiable tombstone keeps it editable and the banner says it could not prove it; not_found with no tombstone repeated many times keeps it editable and shows cannot reach since the first date; the person's own Leave makes it read-only; `endedCopy holds no partner reaction`; `a partner name with bidi characters never reaches an accessibility label raw`; `the microphone is never requested` (mock records zero calls); `dependency allowlist: package.json adds only qr, expo-camera and optionally expo-screen-capture relative to main`.
- [ ] **Step 2:** Run `pnpm --filter @buridan/app exec jest test/contract/pairing-contract.test.tsx`. Expect FAIL only where a gap exists; any failure is a bug in the owning task.
- [ ] **Step 3: Fix** gaps in the owning module.
- [ ] **Step 4:** Re-run, then `pnpm --filter @buridan/relay test` (the pairing and sync simulations, once for the issue). Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `test(app): contract and privacy tests for the pairing screens`.

### Task 35: Phone-check builds, checklist and manual script

**Tier:** Sonnet medium. **Review:** Opus 4.8 medium. Agents run builds; the owner does the phone steps.

**Files:** Create `docs/superpowers/plans/pairing-screens-checks.md` (same shape as `ideas-screens-checks.md`: the builds table with path, size and SHA-256, a "How to read the table" section, the checklist table with columns Check, Where it runs, Merge or owed, Result, Date, Evidence, and the manual script); no app code.

**Interfaces:** Builds use the existing scripts as written in AGENTS.md; never create `app/android` or `app/ios`. Two builds, both with `--dev-relay` (real pairing needs it) and `EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL` set to the Mac's LAN URL for the scratch relay: an Android release APK (`app/scripts/android-build.sh --dev-relay`) and the iOS simulator app (`app/scripts/ios-sim-run.sh --dev-relay`). A third build without `--dev-relay` proves the product build shows "Pairing is not available in this build" and holds no cleartext exception (`verify-backup.mjs`). Record size and SHA-256 per APK; confirm with `aapt dump permissions` (or the scratch manifest) that the APK has `CAMERA` and no `RECORD_AUDIO`.

**How a two-phone pairing test is staged with one Android phone and one simulator.** Start the local relay as one `env -i HOME=<scratch> WRANGLER_SEND_METRICS=false PATH=...` command running `wrangler dev --local --persist-to <scratch>` (print HOME first; stop it afterwards and confirm the port is free; never deploy). Direction A (merge): the simulator is the inviter and shows the QR on the Mac screen; the Android phone, on the same LAN, scans it with its camera, then Allow and Yes are tapped on the simulator and "Paired with" is read on the phone. Direction B (the phone shows the QR, a second phone scans) is owed on two real phones, because the simulator has no camera. Backup staging if the Mac screen glare defeats the scan: a saved QR image shown full screen on the Mac (QR text taken only from a scratch run, never committed, deleted after). Whichever direction runs, state it in the evidence column.

| Check | Android phone (GrapheneOS) | iOS simulator | Owed (two real phones or real iPhone) |
|---|---|---|---|
| Release APK (R8 on) opens every pairing screen once: invite, expired, prescan, scan, allow, confirm, check, paired, startover, Us, banner, ended, earlier, recovery | merge | | |
| Scan and pair, direction A: simulator inviter, phone scanner, Allow, Yes, both lists in sync | merge | merge (inviter side) | |
| Scan and pair, direction B: phone shows the QR, a second phone scans | | | owed |
| The scanner works offline of any Google service on GrapheneOS (no Play services) | merge | | |
| Camera permission: allow, deny, deny with "Don't ask again" then Open Settings, and the microphone never asked | merge | | |
| Code expires and regenerates; Allow expires; No on the confirm | merge | merge | |
| First launch to paired in under a minute (timed) | merge | informational | owed |
| Joiner with ideas: prescan wording, then Add all, resume after a kill, duplicates skipped | merge | merge (joiner shows prescan only; scanning is on the phone) | |
| Leave from the Us sheet, read-only copy, partner's reactions absent | merge | merge | |
| Tombstone cases against the scratch relay: delete the space in the relay store, then read-only only with a real leave; unverifiable keeps editing | merge | merge | |
| Cannot reach since <date>: stop the relay, wait, banner and Try again; start a new space after the offer | merge | merge | |
| Light and dark match the mockups (`p-invite`, `p-prescan`, `p-scan`, `p-allow`, `p-check`, `p-confirm`, `p-paired`, `p-startover`, `p-readonly`) | merge | merge | |
| 200 percent text on invite, allow, confirm, scan, prescan, Us | merge (font scale) | merge (Dynamic Type) | |
| TalkBack through the pairing once | merge | | |
| VoiceOver spoken pass | | Accessibility Inspector only | owed |
| App size and R8 effect of the camera library recorded (release APK size before and after) | merge | | |
| Screen-capture protection (only if Task 32 ships) | merge | | owed (iOS) |
| Keychain access groups, App Groups, APNs | out of scope | out of scope | owed, not a merge criterion |

- [ ] **Step 1: Test.** Extend `app/test/runtime/build-scripts.test.ts` with `the checks file lists every row of this plan's table` only if it already reads docs; otherwise a short `app/test/pairing/checks-file.test.ts`: `pairing-screens-checks.md exists, has the table header and no em dash`.
- [ ] **Step 2:** Run the new test. Expect FAIL.
- [ ] **Step 3: Build and record.** Run each script with `--dry-run` first, then for real; the full command list goes in `.superpowers/sdd/pairing-plan/task-35-report.md` (git-ignored). Write the checks file with every row "pending" or "owed". The manual script has these steps with what to see: fresh install; invite from the Us sheet; expiry and a new code; scan and Allow; the Yes/No look at the other phone; paired and the list syncing; Add all with a few earlier ideas; a kill and relaunch mid-flow; Leave and the read-only copy on the partner; stop the relay and see the unreachable banner; a notice (clock skew by changing the phone clock) and the alarm wording; delete a copy; repeat at the largest font and in dark with the screen reader on.
- [ ] **Step 4:** Re-run the test. Expect PASS.
- [ ] **Step 5:** `pnpm check`; commit `chore(app): phone-check builds and the pairing checklist`.

### Task 36: Documentation and final review prep

**Tier:** Haiku. **Review:** final whole-feature review by Opus 4.8 **high** on the packaged diffs (once); this task itself Sonnet.

**Files:** Modify `AGENTS.md` (layout bullets), `docs/superpowers/specs/2026-12-12-pairing-screens-design.md` (status line: implemented, the seam notes of this plan's table, the recorded v0.1 accessibility gap), `README.md` "Develop" section if it lists app scripts.

- [ ] **Step 1: Write** the AGENTS.md bullets: `app/src/pairing/` layout; the screen-facing seams (`PairingPort` over `Launch.pairing`, `UsSession` over `AppSession`); `copy.ts` is the only pairing copy source and `COPY.extra` is the owner's list; the QR is vector only and is never held outside `QrHolder`; `sanitisePeerText` for every partner string; the tombstone rule lives in the runtime and screens only render `banner()`; a change to a pairing screen that touches `startInviting`, `startJoining` or the notices accessor re-runs `pnpm --filter @buridan/relay test`; the checks file and the dev-relay build rule; the v0.1 gap (no typed QR fallback).
- [ ] **Step 2:** Run `pnpm check`. Expect exit 0.
- [ ] **Step 3:** Run `git diff --stat main...HEAD` and confirm no `app/ios`, `app/android`, `.codegraph` or secret file is tracked, and the only package additions are `qr`, `expo-camera` and (if approved) `expo-screen-capture`.
- [ ] **Step 4:** Package the diffs for the final review (lockfile and binaries as stat only), with the checks file and the Appendix.
- [ ] **Step 5:** Commit `docs: record the pairing screens conventions`.

---

## Self-review record

- Spec coverage: 5 (QR and scanner) Tasks 6, 7, 16, 17, 20; 6.1 to 6.3 Tasks 18 to 23; 6.4 Us sheet Task 24; 6.5 both read-only copies Tasks 25, 28, 29, 30; 6.6 resume Tasks 1, 9, 22; 7.1 Tasks 10, 26; 7.2 Tasks 11, 25, 34; 7.3 Tasks 4, 10, 22; 8 Tasks 27, 31; 9 Tasks 6, 17, 18, 20, 32, 34; 10 Task 33; 11 Tasks 6, 16, 32; 12 test plan in each task; 13 phone checks Task 35. Owner decisions: dependencies (Tasks 6, 16, 32), unverifiable tombstone stays read-write (Tasks 11, 25, 34), Us sheet and leaving here (Tasks 24, 27), no typed fallback (Constraints, Task 36), Add all in v0.1 (Tasks 12, 13, 30), 14.9 already done (table), 14.10 not in v0.1.
- Type consistency: `PairingPort`, `PairingView`, `UsSnapshot`, `SpaceStatus`, `Permission`, `InviterScreen`, `JoinerScreen`, `QrHolder`, `ScanGate`, `AddAllPlan`, `SyncNoticeView` are defined once and used with those names downstream.
- Core touched: none planned. Relay simulation re-run: Task 1 (belt and braces), Task 34 (once per issue), and any task that finds a core change.
- Proportion: about 780 lines against the 716 line design; no code bodies, only signatures and named tests.

## Conflicts between the design and the real code

1. `PairingSession` shape: design section 4 versus `app/src/runtime/pairing-session.ts:81` (and `:590`, `:592`). No `leave`, `peer`, `status`, `restart`, `onInvite` or `onJoin`.
2. `Launch` (`app/src/runtime/launch.ts`, the `Launch` interface near line 22) has no `pairing`; `createPairingSession` is instantiated only in tests.
3. `AppSession` has no `notices()` (`app/src/runtime/app-session.ts:61` to `:109`); core `SyncClient.notices()` and `serverTimeMs` are unreachable from screens.
4. `AppSession.partner()` (`app-session.ts:89`) has no phone model; the joiner's `paired` view carries `model: null`. No source for "Sam's phone last sent a change N minutes ago".
5. "Start a new list" from an ended space: `PairingSession` `ready()` (`pairing-session.ts:188`) needs `mode === 'solo'`; `startNewList()` (`app-session.ts:945`, guarded by `newListAllowed` at `:826`) is for lost-key boots; `deleteThisCopy()` (`:938`) wipes everything. No path keeps the ended copy and pairs again.
6. "Not this phone? Start over" on p-paired has no API after `finalize`.
7. Allow and Yes/No expiry: design says `p-startover`, but `deny()` and `no()` (`pairing-session.ts:590`, `:592`) change no view and the driver shows a new QR.
8. `react-native-svg` is 15.16.0 in `app/package.json`, the design says 15.16.2.
9. 14.9 (`JoinerUi.showConfirming`) is already in core (`core/src/sync/joiner-driver.ts:74`) and surfaced as `PairingView` kind `check`; no core change is needed.
10. No Us entry exists: `IdeasView.tsx` has no avatars button and `PlaceholderScreen.tsx` has no toolbar.
11. The onboarding join button is a disabled placeholder (`app/src/app/onboarding.tsx:125` to `:132`).
12. `AppSessionPort` (`app/src/ideas/session.ts:15`) omits `leave`, `banner`, `soloCopy`, `endedCopy`, `status`, `unreachableSince`, `deleteThisCopy` and `startNewSpace`; the Us adapter (Task 3) covers them instead of widening the ideas adapter.
13. The "start a new space" offer timing: design 7.2 (24 hours across 3 launches) versus the runtime (`app-session.ts:484`, `:1027`: any `cannot_reach`). Appendix 18.
14. Us sheet "name (editable)" (design 6.4) has no runtime support (`app-session.ts:907`). Appendix 19.

## Decisions recorded 2026-12-21

The owner decided items 4 and 19 of the Appendix below (2026-12-21); root decided the rest. These bind the build and replace the recommendations where they differ.

1. Runtime additions (`Launch.pairing`, `AppSession.notices()`): approved, but not added to PR #33 (its head is under the owner's phone test). Tasks 1 and 2 are the first tasks of `feat/pairing-screens`, each with an Opus 4.8 high review.
2. Appendix 2 confirmed: the alarm-sheet memory is UI state only in `buridan-ui.db` through `openNamedDb`, excluded from backup.
3. Appendix 4 (owner): option (a). Start a new list from an ended space archives the ended copy as the solo "your ideas from before" record and goes solo; Add all offers those ideas after the next pairing. Task 29 is ungated, high review, and its kill-halfway test is a must.
4. Appendix 19 (owner): the Us sheet shows names read-only in v0.1. Renaming is deferred until after the two weeks of real use; no rename API is added.
5. Appendix 18: the runtime rule stands (owner ruling: a banner only, never a lock, offer a new space). Design 7.2's 24-hour timing is superseded.
6. Appendix 11: `expo-screen-capture` is skipped in v0.1. Task 32 is closed and not built.
7. Appendix 10: Add all copies ideas only, with the design's "N are already on our list. Skip them?" offer, yes by default.
8. Appendix 7: if `qr` or `expo-camera` needs a polyfill, a native config change or any extra dependency under Hermes, stop and ask root.
9. Appendix 5: an explicit Deny or No behaves like expiry: a fresh QR plus the design's "Pairing did not finish. Nothing was shared." notice.
10. Every other Appendix recommendation stands.
11. Owner away from home: the LAN scan row (Mac and phone on one network) waits until they are back and does not block other tasks.

## Appendix: decisions and ambiguities for root

1. Two new credential-grade runtime changes (`Launch.pairing`, `AppSession.notices()`): approve the additive shape, or add them to PR #33 before it merges (Tasks 1 and 2). Recommendation: add them to the runtime before this plan starts.
2. Notice copy needs the partner's device id mapped to a name, and the alarm sheet shown "once": recommendation, persist `(deviceId, code)` in `buridan-ui.db` through `openNamedDb`, the same store as the ideas skipped set (Task 26). Confirm `openNamedDb` may hold a persistent UI store (the same open question as the ideas plan).
3. Partner phone model and "last sent": recommendation, show the model only for the inviter at pairing time and drop the "last sent" line in v0.1, or add `model` to `partner()` and a last-seen time to `status()`.
4. Start a new list from an ended space (Task 29): choose (a) a new runtime operation that archives the ended copy as earlier ideas, or (b) confirm then delete the old copy. Recommendation: (a), because the design promises "with the read-only copy intact"; (b) is the cheap v0.1 fallback and loses Add all for this case.
5. Allow and Yes/No expiry, and an explicit Deny or No: the driver aborts and shows a new QR in all of these (`inviter-driver.ts` deny, no and `yesno_expired`). Recommendation: handle all alike with a screen-local "Pairing did not finish. Nothing was shared." notice (design 6.2 wording) above the new QR, held in invite route state, never a separate `p-startover`.
6. "Not this phone? Start over" on p-paired (design 6.2 and 6.3): recommendation, omit in v0.1 (no safe API after finalize); the person can use Leave.
7. `qr` 0.7.2 and `expo-camera` 58.0.15 have not been tried under Hermes and the New Architecture here; if either needs a polyfill, a native config change or another dependency, the task stops and asks.
8. Torch, haptic "Code found", and landscape on the scanner: recommendation, none in v0.1 (portrait only; haptics are deferred, `feedback.tick()` stays a no-op).
9. Allow prompt timer after a resume: the driver has no deadline for Allow; recommendation, restart the screen's 2:00 from the moment the prompt reappears.
10. Add all scope: ideas only (no labels, no reactions); dedupe by kind and exact name; the quota pause reads `quota_full` from `notices()`. Confirm.
11. Screen-capture protection (`expo-screen-capture` 58.0.6): ship or skip? Recommendation, skip in v0.1 and keep Task 32 closed; the iOS effect cannot be shown on the simulator.
12. The camera permission text and every string under `COPY.extra` (including the p-invite and p-check lines found only in the mockups) are for the owner's eye before the PR leaves draft.
13. Two-phone testing: only direction A (simulator shows, Android scans) is a merge row; direction B and the timed under-a-minute run on real devices are owed. The owner needs the Mac and phone on one LAN and the scratch relay URL in `EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL`. A production build shows "Pairing is not available in this build" until the relay table has an entry (app-runtime D6).
14. GrapheneOS has no Google Play services: the ML Kit barcode path inside `expo-camera` must be proven offline on the phone (a check row). If it fails, the fallback is a JS decoder over frames, which is a new dependency and needs root's approval.
15. Recovery screens (Task 31) have no mockup; the Us sheet, banners, alarm sheet and earlier-ideas screen also have none. Recommendation: build them from existing tokens now and ask the owner for a design pass later.
16. `react-native-svg` stays at 15.16.0 (the SDK 58 table version) instead of the design's 15.16.2.
17. The design's p-invite hides the headline at 200 percent text; the mockup `p-invite-ios-light-xl` is the reference.
18. Design 7.2 says "start a new space" is offered after 24 hours across at least 3 launches. The runtime offers it on any `cannot_reach` (`app-session.ts:484` and the `startNewSpace()` guard at `:1027`). Recommendation: accept the runtime rule (the owner-ratified D7 behaviour: show cannot reach since the date, keep retrying, offer a new space) and treat design 7.2's timing as superseded. The alternative is a distinct runtime signal for the later offer, a credential-grade change.
19. Design 6.4 lists "name (editable)" in the Us sheet. No rename exists: `createIdentity` is limited to `first_launch` and `keys_present_db_empty` (`app-session.ts:907`). Recommendation: defer renaming to the later settings issue and show the name read-only. The alternative is an additive `AppSession.rename(name)` with credential-grade review and its own task.
