# Ideas screens: phone and simulator checks

Task 32 of the ideas-screens plan. This file lists every check that only a real build
can prove, where each one runs, and what came of it. Merge criteria are the rows marked
"merge" for the owner's Android phone and the iOS simulator (gate S, owner, 2026-12-14).
Rows marked "owed" need a real iPhone and are not merge criteria. Keychain access groups,
App Groups, APNs and the feel of haptics are out of scope for this issue.

## The builds

Two release APKs come from `app/scripts/android-build.sh` (arm64, R8 minification and
resource shrinking on), both with the scratch output folder `app/.scratch/`:

- The flagged build, made with `EXPO_PUBLIC_RUNTIME_CHECK=1`. It carries the runtime check
  route with the buttons "Add 500 test ideas" and "Add 5000 test ideas". Use it for the
  performance and memory rows.
- The flagless build, made without the variable. It is the product build. The runtime check
  route and its buttons are not in its bundle. Use it for every other row.

Rebuilt on 2026-12-20 from commit 59618f9 (the head after the final review fixes; the first pair, built earlier, opened on the Tonight tab after onboarding and is superseded), with
`app/scripts/android-build.sh` and `app/scripts/ios-sim-run.sh` (output folders under
`app/.scratch/`, which is git-ignored):

| Build | Path | Size | SHA-256 |
|---|---|---|---|
| Android flagged APK | `app/.scratch/flagged/buridan.apk` | 33,837,421 bytes | `056ec6c2b96cedd4305a9478aafb867e2cc1246f16a55af7b14674eef810419b` |
| Android flagless APK | `app/.scratch/flagless/buridan.apk` | 33,813,117 bytes | `93acf56e15fde625879d0e2f00e9df39b65555735746c4434cac1923282ba90d` |
| iOS simulator app (flagged) | `app/.scratch/ios/dd/Build/Products/Release-iphonesimulator/Buridan.app` | 45 MB | not recorded |

Bundle search: the strings "Add 500 test ideas", "Add 5000 test ideas" and "runtime-check"
are in the flagged APK's `assets/index.android.bundle` and not anywhere in the flagless
APK. The iOS simulator app installed on an iPhone 17 Pro (iOS 26.5) simulator and launched
to the first-launch screen; the screenshot is `app/.scratch/ios-launch.png`. The rows below
stay "pending" because nobody has yet gone through them by hand. No Android emulator was
used. The full command list is in `.superpowers/sdd/ideas-plan/task-32-report.md`.

## How to read the table

- Where it runs: Android phone (the owner's phone, no emulator is installed), iOS
  simulator, or a real iPhone.
- Merge or owed: "merge" counts toward merging. "owed" is a real iPhone check that stays
  open after merge. "confirm" is a real iPhone look that confirms a merge row.
- Result: "pending" until the owner has done it on the device, then "pass", "fail" with a
  note, or "informational". Real iPhone rows read "owed".
- Date and evidence stay empty until the check runs. Evidence is a path under
  `app/.scratch/` or a short note. Do not put screenshots of the owner's phone in the
  repository.

## Checklist

| Check | Where it runs | Merge or owed | Result | Date | Evidence |
|---|---|---|---|---|---|
| Release APK (R8 and shrinking on) opens every screen and sheet once: onboarding, Ideas, form create and edit, labels, starter, popover, read-only | Android phone | merge | pending | | |
| Flagged build: 500 ideas scroll at full frame rate | Android phone | merge | pending | | |
| Flagged build: 5000 ideas open and filter without a freeze | Android phone | merge | pending | | |
| Flagged build: memory stays flat after scrolling (`adb shell dumpsys meminfo com.doyledit.buridan`) | Android phone | merge | pending | | |
| Light and dark match the mockups (`e-ideas`, `d-add`, `f-first-launch`, `g-starter`, `e-empty`, `h-labels`) | Android phone | merge | pending | | |
| Light and dark match the mockups (same six) | iOS simulator | merge | pending | | |
| Reaction popover is separated from the card in dark (the owner's nit) | Android phone | merge | pending | | |
| Reaction popover is separated from the card in dark | iOS simulator | merge | pending | | |
| Reaction popover is separated from the card in dark | real iPhone | confirm | owed | | |
| 200 percent text on the list, form and starter: nothing clips, the primary button stays reachable (system font scale) | Android phone | merge | pending | | |
| 200 percent text on the list, form and starter (Dynamic Type) | iOS simulator | merge | pending | | |
| TalkBack pass at 200 percent: cards read the full sentence, custom actions, popover menu items | Android phone | merge | pending | | |
| VoiceOver spoken pass | real iPhone | owed | owed | | |
| VoiceOver: Accessibility Inspector audit only | iOS simulator | informational | pending | | |
| iOS 26 glass tab bar and toolbar (iOS 26 runtime) | iOS simulator | merge | pending | | |
| iOS 18 classic fallback recorded (only if an iOS 18 runtime is installed) | iOS simulator | merge | pending | | |
| iOS 26 glass tab bar and toolbar | real iPhone | confirm | owed | | |
| Native tabs, system search tab and `formSheet` behave | iOS simulator | merge | pending | | |
| Material search bar, FAB, hardware back on a dirty form | Android phone | merge | pending | | |
| Add form on the keyboard: name visible, Save reachable, one-handed | Android phone | merge | pending | | |
| Add form on the keyboard: name visible, Save reachable | iOS simulator | merge | pending | | |
| Add form on the keyboard: one-handed | real iPhone | owed | owed | | |
| Starter stack: 40 cards acceptable, or the checklist fallback is wanted | Android phone | merge | pending | | |
| Starter stack: 40 cards acceptable, or the checklist fallback is wanted | real iPhone | owed | owed | | |
| Timed task: fresh install, first idea in under a minute (name, Start, add, Save) | Android phone | merge | pending | | |
| Timed task (same) | iOS simulator | informational | pending | | |
| Timed task (same) | real iPhone | owed | owed | | |
| Keychain access groups, App Groups, APNs, haptics feel | any | out of scope here | owed, not a merge criterion | | |

## Manual script for the end-to-end flow

Run it on the flagless build first, with a fresh install. Each step lists what you should
see. Stop and note the step if anything differs.

1. Fresh install. Delete the app if it is already there, then install the build and open
   it. The first screen is the first-launch screen asking for your name, and the tab bar is
   not visible yet.
2. Onboarding. Type a name, then tap Start. Start is reachable with the keyboard open. The
   Ideas tab opens with the empty state and an offer of the starter ideas. Time this from
   the first tap to a saved first idea for the timed row.
3. Add an idea. Tap the add button, type a name such as "Tacos at home", leave the other
   fields alone, and tap Save. You return to the list and the new idea is the first card.
   Open the form again and cancel with text typed: a dirty form asks before it closes, and
   on Android the hardware back button does the same.
4. React. Tap the reaction button on a card and choose Love. The popover is clearly
   separate from the card in dark mode. The card shows your reaction. Change it to Fine,
   then to Not for me. No count of reactions appears anywhere. With a paired phone, a
   "You both love this" badge appears only when you both chose Love.
5. Filter and search. Open the filter bar, pick a kind, then a label as a
   second filter. The list narrows and the active filters are visible by more than color. Clear
   them. Type in search and see the list narrow. Search for a word that matches nothing and
   see the no-results state with a way back.
6. Labels. Open the labels screen, create a label, attach it to an idea from the form, then
   filter by it. Remove the label from the labels screen and confirm that the filter does
   not leave you on an empty list with no explanation.
7. Starter keep. Open the starter stack. Keep a few cards and skip a few. Leave the stack
   and return: the kept ideas are in the list and the skipped ones do not come back.
8. Delete and undo. Delete an idea by swipe or from its screen. The control is named by
   what it does, and an undo is offered. Tap undo within the time shown and the idea
   returns in its place. Delete another idea and let the undo expire.
9. Read-only. In a paired setup, end the shared space from the other phone, or use a build
   state that is read-only. The list stays readable, the add and edit controls are gone or
   disabled, and a notice says why. An open form turns read-only without losing what was
   typed.
10. Large lists (flagged build only). Open the runtime check route and tap "Add 500 test
    ideas". A progress line counts up in chunks of 25. Scroll the list from top to bottom
    and watch for dropped frames. Then tap "Add 5000 test ideas", open Ideas, filter by
    kind and by label, and search. Nothing freezes. For memory, run
    `adb shell dumpsys meminfo com.doyledit.buridan` before and after a long scroll and
    compare the totals. If a chunk fails, the line stops and shows the error code.

Then repeat steps 1 to 9 with the system font at its largest setting (Android) or the
largest Dynamic Type size (iOS), and once in dark mode, with TalkBack or VoiceOver on for
the cards and the popover.
