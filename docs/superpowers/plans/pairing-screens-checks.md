# Pairing screens: phone and simulator checks

Task 35 of the pairing-screens plan. This file lists every check that only a real build
can prove, where each one runs, and what came of it. Merge criteria are the rows marked
"merge" for the owner's GrapheneOS phone and the iOS simulator (gate S, owner,
2026-12-14). Rows marked "owed" need a real iPhone or a second real phone and are not
merge criteria. Keychain access groups, App Groups and APNs are out of scope for this
issue.

On 2026-12-21 the owner is away from home: no USB and no shared network with the Mac.
Rows that need the Mac's local network (the phone scanning a code shown by the simulator,
or either build talking to the scratch relay from the phone) read "pending until the owner
is home". They are still merge rows. Nothing else waits on them.

## The builds

Three builds, all from commit 3e2dee0 on `feat/pairing-screens`, made with
`app/scripts/android-build.sh` and `app/scripts/ios-sim-run.sh` (arm64, R8 minification and
resource shrinking on for the APKs; output folders under `app/.scratch/`, which is
git-ignored). Real pairing only works in a `--dev-relay` build, because the production
relay table is empty. The dev builds carry the Mac's LAN URL (the scratch relay on port
8790), passed only through the environment of the build. It is not in any committed file.
If the Mac's address changes before the phone check, the dev builds must be rebuilt.

- The product build has no `--dev-relay`. It must say "Pairing is not available in this
  build" and hold no cleartext exception.
- The dev-relay Android build is the one shipped to the phone for every pairing row.
- The dev-relay iOS simulator app is the inviter side of direction A.

| Build | Path | Size | SHA-256 |
|---|---|---|---|
| Android product APK (no dev relay) | `app/.scratch/pairing-product/buridan.apk` | 41,029,030 bytes | `69040f5329bbe7f76572168ace9c7d5a65fc6fb4488a2d3f260e90a6e323e07d` |
| Android dev-relay APK | `app/.scratch/pairing-dev/buridan.apk` | 41,029,074 bytes | `324c366f992797c6f432048cabc98fd0da72397b62b34a6df365ab0e1f57cdfa` |
| iOS simulator app (dev relay) | `app/.scratch/pairing-ios/dd/Build/Products/Release-iphonesimulator/Buridan.app` | 48 MB | not recorded |

Builds for the second rerun (2026-12-24, from `9fe8ad9` on `feat/pairing-screens`, carrying round 2
fixes A to G; both are `--dev-relay` builds with the relay on `http://<the Mac's LAN address>:8790`
from the environment). They replace the older dev builds above. The iOS build was made build-only
(nothing was installed on the booted simulator); `feat/db-scrub` carries the same code by merge.

| Build | Path | Size | SHA-256 |
|---|---|---|---|
| Android dev-relay APK | `app/.scratch/android-r2/buridan.apk` | 41,685,325 bytes | `a7628769f5d3dbbc05151fc48cba11cce87d49837e90775c6f91e3fe9c25ed61` |
| iOS simulator app (dev relay) | `app/.scratch/ios-r2/app/Buridan.app` | 48 MB | `48df677a6f58d112c53e760e53120b583f17e84a23213e1340d7efc303680dd1` (SHA-256 of the sorted per-file SHA-256 list of the app folder) |

The Android build script's manifest check passed with the new telemetry rule, and `aapt dump xmltree`
on the APK shows no `TransportBackendDiscovery` (the job scheduler service and the alarm receiver stay).
Nothing was installed on the phone or the simulator.

What was checked on the builds themselves, with no phone:

- Permissions (`aapt dump permissions`): both APKs hold `android.permission.CAMERA` and no
  `RECORD_AUDIO`. Compared with the ideas flagless APK, the only new permissions are
  `CAMERA` and `ACCESS_NETWORK_STATE`. The iOS app has `NSCameraUsageDescription` and no
  `NSMicrophoneUsageDescription`.
- Product build: `verify-backup.mjs` ran inside the build script and passed (backup rules
  present, no cleartext exception), and the script's check of the built manifest passed. The
  strings "Pairing is not available in this build", "Waiting for the other phone",
  "Pairing did not finish" and "Show a new code" are in `assets/index.android.bundle`. The
  runtime check route is not in it. Neither the Mac's LAN address nor port 8790 appears in
  the product bundle or in any file of the product APK, and no `BURIDAN_DEV_RELAY` key does
  either.
- Dev-relay build: `verify-backup.mjs --dev` passed, `usesCleartextTraffic` is true in the
  built manifest, and the bundle carries the relay URL (so the dev APK is private to the
  owner's phone).
- Size of the camera library: the product APK is 41,029,030 bytes against 33,813,117 for
  the ideas flagless APK, a growth of 7,215,913 bytes (21 percent). The two largest new
  files are `lib/arm64-v8a/libbarhopper_v3.so` (4,946,720 bytes, the bundled barcode
  scanner) and about 2.2 MB more `classes.dex`. R8 and shrinking were on for both. The
  bundled scanner needs no Google service, which is what the GrapheneOS row checks.
- iOS: the app installed on an iPhone 17 Pro (iOS 26.5) simulator and launched to the
  first-launch screen ("Never argue about what to do again."). Screenshot:
  `app/.scratch/pairing-ios-launch.png`. The full command list is in
  `.superpowers/sdd/pairing-plan/task-35-report.md`.

## How to read the table

- Where it runs: Android phone (the owner's GrapheneOS phone, no emulator is installed),
  iOS simulator, or a real iPhone or second real phone.
- Merge or owed: "merge" counts toward merging. "owed" needs a real iPhone or two real
  phones and stays open after merge. "informational" is recorded and not a criterion.
- Result: "pending" until someone has done it, then "pass", "fail" with a note, or
  "informational". "pending until the owner is home" marks a merge row that needs the
  Mac's local network. "owed" marks a real-device row.
- Date and evidence stay empty until the check runs, except where this file's builds
  section already proved part of a row. Evidence is a path under `app/.scratch/` or a short
  note. Do not put screenshots of the owner's phone in the repository.

## How a two-phone pairing test is staged with one Android phone and one simulator

The simulator has no camera, so the scan is always done by the Android phone.

1. Start the scratch relay on the Mac as one command, never deployed: `env -i
   HOME=<scratch> WRANGLER_SEND_METRICS=false PATH=... wrangler dev --local --persist-to
   <scratch> --ip 0.0.0.0 --port 8790` (print HOME first). It listens on the Mac's LAN
   address that the dev builds were made with. Never run `wrangler deploy` or `wrangler
   login`, and never write an account id, route, secret or token into a file.
2. Direction A (merge): the simulator is the inviter and shows the code on the Mac screen.
   The Android phone, on the same network, scans it with its camera. Tap Allow and then Yes
   on the simulator, and read "Paired with" on the phone. State "direction A" in the
   evidence column.
3. Direction B (the phone shows the code, a second phone scans) is owed on two real phones.
4. Backup if glare on the Mac screen defeats the scan: a saved image of the code shown full
   screen on the Mac. Take the code text only from a scratch run, never commit it, and
   delete the image afterwards.
5. When done, stop the relay and confirm the port is free (`lsof -nP -iTCP:8790`).

## Checklist

| Check | Where it runs | Merge or owed | Result | Date | Evidence |
|---|---|---|---|---|---|
| Release APK (R8 on) opens every pairing screen once: invite, expired, prescan, scan, allow, confirm, check, paired, startover, Us, banner, ended, earlier, recovery | Android phone | merge | pending until the owner is home | | dev-relay APK; most screens need the scratch relay |
| Product build says "Pairing is not available in this build" and holds no cleartext exception | Android phone | merge | pending | | Bundle string present and cleartext absent (build time, verify-backup ok); the screen itself not yet seen on the phone |
| Scan and pair, direction A: simulator inviter, phone scanner, Allow, Yes, both lists in sync | Android phone | merge | pass | 2026-12-23 | Phone scanned the Mac screen, Allow, No then Yes, both lists in sync; ideas travel both ways within seconds (Ramen from phone, Sushi from Sim). Inviter side shows no joiner name: finding 1, fixed, rerun below |
| Scan and pair, direction A (inviter side) | iOS simulator | merge | pass | 2026-12-23 | Simulator invited and paired; the partner name did not show on this side (finding 1, fixed, rerun below) |
| Scan and pair, direction B: phone shows the code, a second phone scans | two real phones | owed | owed | | |
| The scanner works with no Google service on GrapheneOS (no Play services) | Android phone | merge | pass | 2026-12-23 | Scanned the Mac screen on GrapheneOS; logcat showed ML Kit queueing telemetry for Google (finding 10, rerun below) |
| Camera permission: allow, deny, deny with "Don't ask again" then Open Settings; the microphone is never asked | Android phone | merge | partial | 2026-12-24 | One deny goes straight to the Settings card, no second system ask, no microphone prompt, Open Settings opens the app info; the return from Settings kept saying the camera is off (finding 9, fixed, rerun below) |
| Code expires and regenerates; Allow expires; No on the confirm | Android phone | merge | pending until the owner is home | | |
| Code expires and regenerates; Allow expires; No on the confirm | iOS simulator | merge | partial | 2026-12-24 | Code expiry and regenerate seen on the simulator (new pattern, countdown back near 2:00); the wording is right. Allow expiry and the confirm No are not rerun yet |
| First launch to paired in under a minute (timed) | Android phone | merge | pending until the owner is home | | |
| First launch to paired in under a minute (timed) | iOS simulator | informational | pending until the owner is home | | |
| First launch to paired in under a minute (timed) | two real phones | owed | owed | | |
| Joiner with ideas: prescan wording, then Add all, resume after a kill, duplicates skipped | Android phone | merge | partial | 2026-12-24 | Prescan wording for 50 ideas is correct; Add all, the kill and the timing not yet checked |
| Joiner with ideas: prescan wording (scanning is on the phone only) | iOS simulator | merge | pending | | |
| Leave from the Us sheet, read-only copy, partner's reactions absent | Android phone | merge | pending until the owner is home | | |
| Leave from the Us sheet, read-only copy, partner's reactions absent | iOS simulator | merge | partial | 2026-12-24 | Simulator saw "Your partner ended the shared list" within seconds, reactions absent, Delete this copy returned to onboarding. The banner asked for Delete this copy twice (finding 5) and had no partner name (finding 1); both fixed, rerun below |
| Tombstone cases against the scratch relay: delete the space in the relay store, then read-only only with a real leave; unverifiable keeps editing | Android phone | merge | pending until the owner is home | | |
| Tombstone cases against the scratch relay (same) | iOS simulator | merge | pending until the owner is home | | |
| Cannot reach since the date: stop the relay, wait, banner and Try again; start a new space after the offer | Android phone | merge | fail | 2026-12-24 | Relay stopped for 2+ minutes: no banner on either device (finding 3). Owner decision D1: banner after one hour; fixed, rerun below |
| Cannot reach since the date (same) | iOS simulator | merge | pending until the owner is home | | |
| Light and dark match the mockups (`p-invite`, `p-prescan`, `p-scan`, `p-allow`, `p-check`, `p-confirm`, `p-paired`, `p-startover`, `p-readonly`) | Android phone | merge | pending | | |
| Light and dark match the mockups (same nine, except `p-scan`, which needs a camera) | iOS simulator | merge | pending | | |
| 200 percent text on invite, allow, confirm, scan, prescan, Us (system font scale) | Android phone | merge | partial | 2026-12-24 | Us sheet fits at Android 14 non-linear 200 percent; the other screens not yet checked |
| 200 percent text on invite, allow, confirm, prescan, Us (Dynamic Type) | iOS simulator | merge | pending | | |
| TalkBack through the pairing once | Android phone | merge | pending | | |
| VoiceOver spoken pass | real iPhone | owed | owed | | |
| VoiceOver: Accessibility Inspector audit only | iOS simulator | informational | pending | | |
| App size and R8 effect of the camera library recorded (release APK size before and after) | Android phone | merge | pass | 2026-12-21 | 33,813,117 to 41,029,030 bytes (plus 7,215,913); see the builds section |
| Screen-capture protection (only if Task 32 ships; the plan closed Task 32, so none) | any | n/a | not shipped | | |
| Keychain access groups, App Groups, APNs, real-device iOS backup flag | real iPhone | owed, not a merge criterion | owed | | |

## Rerun rows for the pairing-fix changes

The device check of 2026-12-24 (relay on port 8790, the owner's phone and a simulator) found ten
problems and took two owner decisions (D1: a plain outage raises the "Cannot reach" banner after
one hour; D2: a row on the Us sheet reopens the recovery screen). Every row below is a merge
criterion for the rerun. Evidence is a short note, never a screenshot of the phone.

| Finding | Check | Where it runs | Result | Date | Evidence |
|---|---|---|---|---|---|
| 6 | Invite showing, go Home (Android) or to the Home screen (iOS), come back: a code with its countdown shows within a few seconds, no long blank tile; a code that expired meanwhile is replaced by a fresh one | Android phone and iOS simulator | pass (iOS) | 2026-12-24 | iOS simulator: fresh code with countdown on return. Android not rerun. |
| 8 | Cancel the invite, force stop and relaunch: the relay log shows no more invite PUTs for that space; scanning the other phone's code then joins | Android phone and iOS simulator | pass (iOS) | 2026-12-24 | iOS simulator: no invite PUTs after Cancel and relaunch; a fresh invite then worked. Android not rerun. |
| 10 | Scanner open for a minute: logcat has no `Storing event` for `FIREBASE_ML_SDK` and the network shows nothing to `firebaselogging.googleapis.com`; the scanner still reads the code on GrapheneOS | Android phone | partial | 2026-12-24 | Short scan on the phone: no FIREBASE_ML_SDK or CctTransport lines. The one-minute check is still owed. |
| 1 | After pairing, the inviter's Us sheet and the paired screen name the joiner, cards from the joiner say "<name> added this", the Allow prompt names the joiner, and the name is still there after a force stop and relaunch | Both | partial | 2026-12-24 | Allow, paired screen, Us and the cards name the joiner, also after a force stop of both. The inviter ended banner after a relaunch had no name; fixed in 6799769 (problem B), rerun owed. |
| 3 (D1) | Stop the relay for over an hour: the "Cannot reach your space since <date>" banner shows with Try again; a short blip shows nothing; the banner clears when the relay is back | Android phone | pending | | A shorter wait cannot show it |
| 2 | While the Us sheet says Offline or Catching up it does not say "Everything is working." | Both | pass | 2026-12-24 | Both devices. |
| 4 | Move the phone clock a day ahead: the Us sheet shows the clock notice (Open date settings) and the list shows no "not reaching" line; set the clock back and the notice clears on the next connection | Android phone | pass (Android) | 2026-12-24 | Clock notice shown. Sync stays paused while the app stays open after the clock is fixed; a return to the app retries. |
| 9 | On the scan screen after "The camera is off", open Settings, allow the camera, return: the scanner starts without closing the screen | Android phone | pending | | |
| 5 | Leave from the Us sheet, then on the read-only banner press Delete this copy: the first screen is the confirmation, Cancel returns to the ended screen, confirming returns to onboarding. The same for Start a new list | Both | pass (Android) | 2026-12-24 | Delete path, first screen is the confirmation. Start path not rerun. |
| 7 | Us sheet "See the ended list" lands on the list with its ideas and the banner | Both | pass (Android) | 2026-12-24 | Lands on the list. |
| D2 | Break the keys so the recovery screen shows, close it: the Us sheet has the recovery row and it opens the screen again. The row is absent in a healthy state | Android phone | pending | | `db_unreadable` and `update_needed` also show this row, but the recovery screen draws nothing for them; not changed |
| A (round 2) | Phone leaves while the simulator is in a long reconnect backoff (relay stopped for minutes, then back): the simulator shows "Your partner ended the shared list" at its next attempt, not up to 15 minutes later. React Native hides the 410 of a refused upgrade, so a network close this long after the last tombstone check now asks for the tombstone at once | Both | pending | | The first rerun saw an editable, Offline list for minutes after the leave |
| B (round 2) | After the leave, force stop and relaunch the inviter: the ended banner names the joiner ("<name> ended the shared list on <date>") | iOS simulator | pending | | |
| C (round 2) | After a pairing, Leave from the Us sheet on the other phone, Delete this copy on the ended screen (no relaunch), type a name and press "My partner already started one": the join flow opens (scanner), not "Paired with ...". The same after Start a new list. | Both | pending | | Seen on the simulator with the build of c7c9267; the cause was the pairing view that survived the wipe |
| D (round 2) | Freeze the relay after the inviter taps Yes (or kill the Wi-Fi on the inviter), wait past two minutes, then unfreeze: both phones end paired, or both say it did not finish. After about 30 seconds the inviter's waiting screen adds "Still trying to reach your partner's phone. You can wait or cancel." (owner reads the words). Cancel during the freeze: if the relay had finalized, both end paired, else both end not paired | iOS simulator inviter, Android phone joiner | pending | | The owner decides whether the spinner row in the carried checks (a failed state at two minutes) still stands: the inviter now retries until the relay answers and the Yes window no longer discards a space whose finalize is unanswered. |
| E (round 2) | The inviter taps No on its check screen: the joiner shows "<inviter> stopped the pairing. Nothing was shared.", not "That code ran out" | Android phone joiner | pending | | The relay answers `not_found` once the inviter deleted the space, so the joiner cannot tell it from a timeout by the relay's body; the joiner reads a space that vanishes under a poll as the inviter ending it, and a real timeout still arrives as the `expired` join status. No wire change. |
| F (round 2) | Open the invite with the relay unreachable (Mac on another network), and again with the relay answering 429 (more than 10 spaces in an hour from one address): within about 15 seconds the screen shows "Cannot reach the server. Check your connection and try again." or "Too many codes were made in a short time. Try again in N minutes." with Start over and Cancel, never a spinner without an end. Start over works once the relay answers | iOS simulator and Android phone | pending | | The relay sends `retry_after_ms` on the 429, so the minutes come from the relay. The button reads Start over, as on every other failed invite. |
| G1 (round 2) | On the paired screen of the inviter, then of the joiner, tap "Not this phone? Start over" and confirm: the other phone shows the ended banner, this phone closes to a solo list. The joiner's list is what it had before pairing; the inviter's list has only the ideas it wrote (add one on each phone first, then start over from each side in turn). Cancel in the alert changes nothing. With the relay stopped the link shows a toast and the phone stays paired | Both | pending | | Failed on the build of 9fe8ad9 (2026-12-31, iOS simulator): the inviter's leave went through but the phone showed the invite spinner. The answer came after the wipe had unmounted the paired prompt, so the close was dropped. Fixed in 12f9ef0; recheck on the next build. Round 3 (build of 7dcf4dd, iOS simulator): the failure toast was drawn under the native modal and never seen, and the inviter landed on the Us sheet instead of the list. Fix: the toast is drawn in a window overlay on iOS, and See our list and a successful start over use `dismissTo('/')` for both roles. Recheck on the next build. |
| G2 (round 2) | Header titles: invite and allow say "Invite your partner", the check step "Check the other phone", the paired screen has none, and a failed start "Pairing" | iOS simulator and Android phone | pending | | |
| G3 (round 2) | iOS at 200 percent text: the allow screen shows the safety sentence and the timer above the pinned bar, and the check screen shows its phrase, without scrolling past a large title | iOS simulator | pending | | |

## Rerun rows for the pairing-polish change

The screens changed by `feat/pairing-polish` (design gaps against the p-* mockups). The owner's phone and the simulator rerun every row; nothing here has been seen on a device yet. Rows for the design addendum items (`2026-12-25-pairing-polish-design.md`) are added when the owner approves them.

| Check | Where it runs | Merge or owed | Result | Date | Evidence |
|---|---|---|---|---|---|
| PP1 Avatars: the paired, allow and joiner check screens show you as a navy circle and the partner as a green rounded square with the first letters; at largest text the avatars are gone and nothing clips | iOS simulator and Android phone, light, dark and largest text | Merge | pending | | |
| PP2 Header chrome: iOS pairing steps use the system header (round X on the left, centred title, no title on the paired and check screens); Android shows a left X with no word, still reachable by TalkBack as Close | iOS simulator and Android phone | Merge | pending | | |
| PP3 Paired screen: avatars, one card "Their phone" with the partner's name (and model when known), the link "Not this phone? Start over", content centred, both roles. A joiner shows the name only (the runtime sends no joiner model; see the report) | iOS simulator and Android phone, light and dark | Merge | pending | | |
| PP4 Allow and confirm screens: partner tile and card, the safety sentence and timer fit above the pinned bar at largest text on iOS | iOS simulator and Android phone, largest text | Merge | pending | | |
| PP5 Start over (failed pairing) screen: icon tile, "Pairing did not finish.", body, pinned Start over with Cancel below, both roles | iOS simulator and Android phone, light, dark and largest text | Merge | pending | | |
| PP6 Prescan: the points sit in one white card and the icons grow with text; Scan the code and Not now are pinned | iOS simulator and Android phone, light, dark and largest text | Merge | pending | | |
| PP7 Read-only banner: sits above the filter chips with a bold headline, quieter detail and the two buttons side by side (stacked at largest text); the Add button is absent | iOS simulator and Android phone, light, dark and largest text | Merge | pending | | |
| PP8 Android header button shows the A and S avatar pair once paired, keeps its name "Us" or "Us, needs attention", and shows the badge dot; solo keeps the people icon; iOS is unchanged | Android phone, light and dark | Merge | pending | | |

## Device checks carried from earlier tasks

These came up in review of Tasks 6 to 34 and could not be proven in Jest. Each names the
task that parked it.

| Check | Where it runs | Merge or owed | Result | Date | Evidence |
|---|---|---|---|---|---|
| Hermes runs the `qr` library with its own small text encoder: the invite tile draws and scans (Task 6) | Android phone | merge | pass | 2026-12-23 | The tile drew under Hermes and scanned |
| ML Kit scan works offline on GrapheneOS, no Play services (Task 16) | Android phone | merge | pass | 2026-12-23 | Same run as the scanner row; no Play services |
| "Add all": the cost of one write on the phone, so the progress line is honest (Tasks 13 and 30) | Android phone | merge | pending until the owner is home | | Note milliseconds per idea for 5, 50 and 200 ideas |
| "Add all": the progress count is read by TalkBack, or the line must be focused to hear it (Task 30) | Android phone | merge | pending | | |
| Hung Allow or Yes: if the relay stops answering after the tap, the prompt shows a failed state and not a spinner until the two minutes end (Task 19). The Yes half became a retry loop with a "Still trying" line (row D); whether the Allow half needs the same is the owner's call | Android phone | merge | pending until the owner is home | | |
| iOS inactive timing: the code disappears when the app goes inactive and the countdown restarts on return | iOS simulator | merge | pending until the owner is home | | |
| Android: the code disappears when the app goes to the background and returns fresh | Android phone | merge | pending until the owner is home | | |
| First-launch "My partner already started one" pushes to `pair/join` and the scanner opens (Task 23) | Android phone | merge | pending | | |
| First-launch "My partner already started one" (same) | iOS simulator | merge | pending | | |
| "See our list" from the paired screen returns to the list with `router.dismissTo('/')` (Task 22) | Android phone | merge | pending until the owner is home | | |
| "See our list" (same) | iOS simulator | merge | pending until the owner is home | | |
| "Show a new code" and "Try again": cancel, then start again against the real session gives a fresh code, not a stale failed view (Task 18) | Android phone | merge | pending until the owner is home | | |
| Kill test on a real WAL: kill the app in the middle of Add all and in the middle of pairing, relaunch, nothing lost or doubled (Task 29) | Android phone | merge | pending until the owner is home | | |
| Delete this copy from the ended screen pops back to onboarding from the stacked modal (Task 28) | Android phone | merge | pending until the owner is home | | |
| Delete this copy (same) | iOS simulator | merge | pending until the owner is home | | |
| Recovery screens: after Close there is no way back to the recovery screen until relaunch; record whether that is acceptable or an Us sheet row is wanted (Task 31, owner decision) | Android phone | merge | decided | 2026-12-24 | Owner decision D2: an Us sheet row in the broken state reopens the recovery screen; rerun below |
| Accessibility device rows: TalkBack and VoiceOver focus order, real 200 percent scaling, camera preview, live reduce-motion toggle (Task 33) | Android phone | merge | pending | | |
| Accessibility device rows: VoiceOver spoken order, live reduce-motion toggle (Task 33) | real iPhone | owed | owed | | |

## Manual script for the end-to-end flow

Run it on the dev-relay build with a fresh install. The scratch relay must be running (see
the staging section). The owner's partner role is played by the simulator. Each step lists
what you should see. Stop and note the step if anything differs.

1. Fresh install. Delete the app if it is already there, then install the build and open it.
   The first screen asks for your name. "My partner already started one" is below the main
   button. As a first check, install the product build once and open the invite from the
   Us sheet: it says "Pairing is not available in this build" and nothing else happens.
2. Invite from the Us sheet. Do onboarding with a name, add two or three ideas, then open
   the Us sheet (the avatars button in the Ideas header) and start an invite. A code appears
   with "Expires in" and a countdown, and Cancel. The code is a drawing, not a picture, and
   the countdown does not announce itself every second.
3. Expiry and a new code. Leave the code alone until the countdown ends. The code is
   veiled and "Show a new code" appears. Tap it and a fresh code replaces the veil.
4. Scan and Allow. On the other phone choose "My partner already started one". If it holds
   ideas, it first shows the notice that its ideas stay on this phone as a read-only copy.
   Allow the camera, point it at the code. The inviter shows Allow and Don't allow with the
   other phone's name and a two minute timer. Tap Allow.
5. The Yes/No look at the other phone. Both phones show a short check of the other phone
   (a confirmation, not a code to type). Tap No once: the inviter shows a new code and a
   line "Pairing did not finish. Nothing was shared." Scan again, Allow, then tap Yes.
6. Paired and the list syncing. Both phones show "Paired" and a "See our list" button.
   Tap it: the list opens and an idea added on one phone reaches the other.
7. Add all with a few earlier ideas. On the joiner, open "your ideas from before". Tap Add
   all. The progress line counts up. Ideas already on the shared list are skipped. Kill the
   app halfway and reopen: the button reads "Add the remaining N" and finishes without
   duplicates.
8. A kill and relaunch mid-flow. Start a new invite, scan it, and kill the inviter at
   Allow. On relaunch the inviter resumes at the Allow prompt with a fresh timer. Kill the
   joiner while it waits: on relaunch it shows the start-over screen, never a stale code.
9. Leave and the read-only copy on the partner. From the Us sheet on one phone choose
   Leave and confirm the dialog that names the outcome. That phone returns to a solo list.
   The other phone shows the space ended: its list stays readable, add and edit are gone,
   there is a notice with the way to start a new list, and the partner's reactions are not
   shown.
10. Stop the relay and see the unreachable banner. Pair again, then stop the relay. After
    the first failed attempt the Us sheet and the list show the plain cannot-reach line
    with Try again. Wait, tap Try again, and the date in "cannot reach your space since" is
    when the trouble began. Offer "start a new space" appears and works. Restart the relay
    and Try again: the banner clears.
11. A notice, by clock skew. On one phone, set the clock a day ahead. The next sync shows
    a notice with the alarm wording and a way to fix it. Set the clock back and the notice
    clears. The notice and the alarm sheet read well in dark mode.
12. Delete a copy. On an ended copy choose "Delete this copy" and confirm. The app returns
    to the first-launch screen (onboarding) and the old ideas are gone. Start a new list
    from an ended space as a second path and confirm the dialog says which things are not
    carried over.
13. Repeat steps 2 to 9 with the system font at its largest setting (Android) or the
    largest Dynamic Type size (iOS), then once in dark mode, with TalkBack or VoiceOver on.
    Nothing clips, buttons stay reachable, and the code tile is announced as a code without
    reading its contents.

Real-phone items that this script cannot prove (a second real phone for direction B, the
keychain and App Group behaviour, push, and the VoiceOver spoken pass) stay in the owed rows.
