# Pairing screens design

Status: gate D passed 2026-12-13 (see Owner decisions, 2026-12-13). Implemented in the pairing-screens build on `feat/pairing-screens`; see the checks file `docs/superpowers/plans/pairing-screens-checks.md`. Was: draft for gate D (design approval). Issue: `pairing-screens`, "Pair two phones on screen".
Written 2026-12-12 on branch `docs/pairing-screens-design`. No app code exists for this issue and
none will until the smoke build has passed on both phones (the owner approved this design on 2026-12-13).

Related: the sibling design `2026-12-12-ideas-screens-design.md` (separate branch and PR), the
product design `2026-12-09-buridan-design.md`, `2026-12-09-qr-pairing-design.md`,
`2026-12-09-sync-client-design.md` and `2026-12-09-sync-protocol.md`. The Stackyard look is in
`docs/design/README.md`; the mockups named below are in `docs/design/png/stackyard/` (index in
Appendix A).

## 1. Intent

Two people who both say "I don't know, what do you want?" need one shared list. This issue is the
only place where two phones become one couple, so it carries the most trust in the app. The
screens must do four jobs.

1. Walk two people through pairing on screen with the least ceremony that is still safe: one phone
   shows a code, the other scans it, the first phone says Allow, and both people confirm what the
   other phone shows.
2. Tell the person who is joining, before they scan, what happens to the ideas already on their
   phone. Owner decision 2026-12-09: a joiner starts from the creator's list, and their own ideas
   stay on their phone as a read-only copy (the same copy a person keeps after leaving), which they
   can copy into the shared list afterwards.
3. Show the plain state of the pairing afterwards: who is paired, on which phones, whether the
   phones are talking, and what is wrong when they are not. The sync client raises a closed set of
   notices; this design gives each one words and an action.
4. Handle the end of a pairing: leaving, the partner leaving, a space that is gone. The sync client
   cannot tell a real deletion from a lying relay. This design adds the check that can (the
   tombstone and its `leave_sig`) and says what the screens show before and after it.

## 2. Goals, non-goals, anti-goals

Goals

- A pair of strangers to the app can pair two fresh phones in under a minute with no help, on iOS
  and Android, with the camera permission prompt included.
- Every decision that shares data (Allow, Yes) happens on a screen that names the other phone by
  name and model, and says what saying yes does.
- Every notice and failure the pairing and sync code can produce has words, a next step and a way
  out. No screen shows a bare code.
- Nothing the QR holds outlives the screen that needs it.

Non-goals (v0.1)

- Typing a code by hand, a link or a share sheet. The code is scanned only by the in-app scanner
  (qr-pairing spec). A phone with no working camera cannot join; section 14 asks the owner to
  accept that gap.
- Re-pairing a third phone, three-person spaces, or moving a space to a new phone. The lost-phone
  path is leave and start a new space (sync protocol 5.2, 5.3).
- Account recovery, backups, push settings, quiet hours. Those belong to a later settings issue.
- Sync algorithms, the wire format, the relay. All of that exists in `core/src/sync` and `relay/`;
  these screens only call it.

Anti-goals (a failure even if it works)

- A screen that makes the person feel they cannot undo something when they can, or the reverse:
  a button that deletes a space under a label like "OK".
- A pairing that becomes final without the inviter having looked at the other phone's screen.
- A code that stays on screen, in a screenshot folder or in a log after its two minutes.
- Raw error codes, hex device ids, or the word "relay" in copy that a non-technical person reads
  (the one exception, the unverifiable tombstone, is spelled out in section 7.2 and is owner
  decision 3).

## 3. Constraints

- React Native 0.88.1, React 19.3, Expo SDK 58.1.2, Expo Router 58 (native stack for modals),
  New Architecture. Stackyard tokens and components from the agreed look; Lucide icons; native
  chrome stays native. Targets 44 pt iOS, 48 dp Android, primary buttons 56.
- `core/` stays pure. Everything below talks to `core/src/sync` through its ports and drivers
  (`createInviterDriver`, `createJoinerDriver`, `createSyncClient`) and never touches keys,
  ciphers or wire layouts. `core/src/sync/` is the only crypto and wire code; the tombstone check
  in section 7 is therefore a small addition inside `core/src/sync/`, not screen code.
- The inviter driver zero-fills the QR bytes as soon as `showQr` returns, and zero-fills every
  secret it holds. The screens must copy what they need first and then wipe their own copy.
- The Allow prompt has no core timeout. The screens own dismissing a stale prompt.
- Android release builds are R8-shrunk and minified (research 07). Anything that loads classes by
  reflection needs a keep rule or an Expo config plugin that adds it; the dependency table in
  section 11 says which packages have one.
- AGENTS.md rules: no new dependency is installed by this design. Any install outside the repo
  goes to the owner through root first.

## 4. What the screens sit on

`ideas-screens` section 4 defines the `AppSession` seam and recommends an `app-runtime` issue that
builds the real ports (SQLite `Store`, secure-storage `Keys`, `Random`, `Clock`, `Timer`, the HTTP
relay `Transport`, the WebSocket `SyncTransport`). Neither screens issue lists that work, and this
issue needs more of it than the ideas screens do: it needs the drivers wired to real ports, the
tombstone-verifying transport, and the persisted pairing state. The recommendation stands: add
`app-runtime` before both screens issues, with the credential-grade review.

This design adds one narrow object next to `AppSession`.

```
PairingSession (what the pairing screens see)
  phase            'none' | 'inviting' | 'joining' | 'paired'
  startInvite()    shows the QR through callbacks; Promise resolves when the inviter driver started
  onInvite(cb)     QR matrix + expiry, or 'expired', or the Allow / Yes-No prompt, or a notice
  join(qrBytes)    the joiner driver's scan; the screen zeroes its own copy after the call
  onJoin(cb)       'waiting' | paired(inviterName, inviterModel) | startOver(reason, welcomeCode?)
  allow() deny() yes() no()   (inviter)        giveUp() restart()   (joiner)
  peer             { name, model } | null      (the other phone, once paired)
  leave()          signs and sends the delete, then the copy goes read-only (section 8)
  status           sync status + notices (section 7), from the sync client's SyncUi
```

It is a thin object over the drivers' `InviterUi` and `JoinerUi` callbacks. The screens never hold
a driver. In tests a fake `PairingSession` drives every screen state without a relay; the real
two-phone behaviour is already covered by `relay/test/pairing-sim*.test.ts`.

## 5. Approaches considered

### 5.1 How the QR is drawn

| | A. `qr` 0.7.2 matrix drawn with `react-native-svg` | B. `react-native-qrcode-svg` | C. a native view |
|---|---|---|---|
| Dependencies | `qr` (zero deps, 539 KB unpacked), `react-native-svg` | `react-native-qrcode-svg`, `qrcode`, `prop-types`, `text-encoding`, `react-native-svg` | a native module per platform |
| Control over secret handling | Full. We get a `boolean[][]` and draw rectangles. No intermediate string stays in a component's props. | The component takes the string as a prop and re-renders from it. | Unknown |
| Maintenance | One maintainer (paulmillr), audited, MIT OR Apache-2.0 | Maintained but on an older `qrcode` fork chain | Not worth it |

Chosen: A. The same `qr` package has a decoder-free encoder only, which is all we need. The text
input is the base64url string of the 84-byte QR payload (112 characters), about QR version 7 at
error correction M (45 modules). JavaScript strings cannot be wiped; the string is created
inside `showQr`, turned into the matrix at once and dropped. The remaining exposure is stated in
section 8.

### 5.2 How the code is scanned

| | A. `expo-camera` 58.0.15 `CameraView` | B. `react-native-vision-camera` 5.2.5 | C. `react-native-camera-kit` 18.0.1 |
|---|---|---|---|
| Licence | MIT | MIT | MIT |
| Needs | nothing beyond Expo | `react-native-nitro-modules`, nitro-image, frame processors | none, but bundles face detection on Android |
| Android barcode engine | Google ML Kit (bundled) | ML Kit | ML Kit |
| Fit | Official Expo module, versioned with the SDK, config plugin sets permissions | Most powerful, far more than a one-shot scan needs | Smaller community |

Chosen: A, `expo-camera`, because it ships with the Expo SDK we already follow, has a config
plugin (`recordAudioAndroid: false` removes the unneeded `RECORD_AUDIO` permission), and a single
`CameraView` with `barcodeScannerSettings={{ barcodeTypes: ['qr'] }}` is the whole scanner.
Costs to accept: 32.5 MB unpacked in `node_modules` (install size, not app size) and, on Android,
ML Kit bundled into the APK (the gradle property `expo.camera.barcode-scanner-enabled` and the
plugin option `barcodeScannerEnabled` control it). The app-size and DEX figures are measured when
the dependency is added, in the smoke-style build, not guessed here.

### 5.3 Screen structure

| | A. One full-screen modal stack, started from the Us sheet and from first launch | B. A tab for pairing | C. A single screen with state |
|---|---|---|---|
| Fit | Pairing happens once. It should feel like a task with a start and an end. | Pairing then occupies a permanent tab for a one-time job. | Hard to give each step a back/close behaviour. |

Chosen: A. A native stack modal with a close control on every step (never a dead end), entered from
two places: first launch ("My partner already started one", ideas-screens 6.2) and the Us sheet
("Invite your partner" while solo). The Us sheet (section 6.4) is also where the paired state,
leaving and the read-only copies live, so this issue owns a small settings surface and the ideas
screens do not.

## 6. Screens and flows

Mockups: `p-invite`, `p-prescan`, `p-scan`, `p-allow`, `p-check`, `p-confirm`, `p-paired`,
`p-startover`, `p-readonly` (Appendix A). Light and dark, iOS and Android, plus a 200% text render for the
riskiest. The QR in the mockups is drawn from random data and is not scannable.

### 6.1 Flow at a glance

```
Inviter (A, has a list)                         Joiner (B)
 Us > "Invite your partner"                      First launch > "My partner already started one"
   p-invite: QR, 2 min, regenerates               name (if not set) > p-prescan (read-only copy notice)
        |  B scans  ------------------------->      camera priming > p-scan
   p-allow: "Sam wants to join"  (Pixel 9)          "Waiting for the other phone"  (join wait 2 min)
        | Allow                                          |
        |  ------- welcome (30 s wait) ------------>  p-check: "Paired with Alex" + "Alex still has to confirm"
   p-confirm: "Does Sam's phone say 'Paired with Alex'?"   (the check phrase, shown before Yes)
        | Yes (finalize)  ------------------------>  status final: p-paired (both phones name the other phone)
 No, or no tap in 2 min: space deleted, p-startover "Pairing did not finish. Nothing was shared."
```

### 6.2 Inviter

Entry: the Us sheet shows "Invite your partner" while the session is solo (and, once paired,
"Start over" appears only under the paired record, section 6.4).

`p-invite`. A white tile (always white, even in dark mode, so every scanner can read it) holds the
QR at the largest size the width allows, at most 300 points square with a 4-module quiet zone. Below it a
line "Expires in 1:48" with a quiet note. The countdown is text, not a progress ring, and the screen
reader hears "Expires in 2 minutes" once and again at 30 seconds, not every second. At expiry the
tile is veiled ("Code expired") and the primary action becomes "Show a new code"; the inviter
driver regenerates a new QR on its own in state `invite`, so the veil lasts only until the driver
calls `showQr` again. If the driver is slow, the button asks for it. The close control and a
"Cancel" action stop the driver and delete the half-made space (the driver's own cancel path).

A garbage join (someone who scans, fails the checks) raises the driver notice
`join_attempt_failed`: a plain banner on `p-invite`, "Someone tried to join and it did not work.
Nothing was shared. Your code still works." The driver continues and so does the screen. A garbage
join can occupy the relay's single join slot; if the code then stops working the next regeneration
fixes it, and the banner says so only if a second notice arrives.

`p-allow`. The driver's `promptAllow(name, model)` opens it. It shows the other phone as the person
named it plus the device model, in plain size-17 text, the safety sentence "Only allow this if Sam
is sitting next to you", and two actions of equal reach: "Allow Sam" (primary) and "Don't allow".
A line "This request expires in 1:40" counts the screen's own 2 minutes (the inviter's join wait
is 2 minutes; the driver has no timeout for the prompt, so the screen starts its own timer from
the moment the prompt opened and calls `deny()` at expiry, then shows `p-startover`). The prompt
never autofocuses "Allow". The name and model are untrusted text typed or reported by the other
phone: they are shown as plain text (never interpreted), clipped to a safe length with the full
text on long press, and stripped of control and bidirectional override characters before display.

`p-confirm`. After Allow, the driver sends the welcome; when a valid CONFIRM from the joiner
arrives, the inviter sees `promptYesNo(name, model)`. The screen asks the human to look at the
other phone, the one in their partner's hand, and say whether it shows "Paired with <inviter>",
with "Yes, it says that" (primary) and "No". Both actions are named by outcome. "No", close, or no
answer in 2 minutes abort: the space is deleted and `p-startover` shows "Pairing did not finish.
Nothing was shared." Answering Yes sends `finalize`; that is the moment pairing is final.

Threat model of this step (sync protocol 6.3, D20, W5). The name and model on `p-allow` are
chosen by the other phone, so comparing names is not the defence. The defences are that Allow is a
deliberate choice made next to the person, and that a phone which scanned a photographed code
cannot show "Paired with <you>" unless the inviter allowed it. Someone who photographs the code
and joins first is stopped only if the inviter looks at the real partner's phone, finds it not
showing the phrase, and taps No. The copy says "the phone in their hand" for that reason, and the
Allow prompt says "Only allow this if Sam is sitting next to you". A short authentication string
derived from the session keys would make the check stronger than reading a name; that is a
protocol change, outside this issue, and recorded for the protocol owner in section 14.

`p-paired` (inviter, after Yes). "Paired with Sam." Two avatars (Alex circle, Sam rounded square, the Stackyard rule
for you and partner), the other phone's name and model in a quiet card, a sentence "Your list is on
its way to Sam", an inline action "Not this phone? Start over", and one primary action "See our
list". "Start over" here deletes the space exactly as `no()` does; it is available for as long
as the record says pairing was recent (the same screen is reachable from the Us sheet for 24
hours, matching the driver's stall window, then the action is hidden in favour of "Leave this
list", section 6.4).

### 6.3 Joiner

Entry: first launch "My partner already started one" or the Us sheet "Join a list" when a phone
that already has ideas wants to join (the pre-scan screen makes the consequence explicit).

Name. If the phone has no name yet, the join path starts with the same single name field as
first launch (ideas-screens 6.2). The name is what the inviter sees on `p-allow`.

`p-prescan`. Shown before the camera, every time, whenever the phone holds at least one idea. It
says in plain words what happens:

- You start from your partner's list. Their ideas appear on your phone.
- Your N ideas become a read-only copy. They stay on this phone. You can copy any of them into the
  shared list later.
- Nothing is shared yet. Your partner has to tap Allow on their phone first.

The primary action is "Scan the code" and the secondary is "Not now". N is the count of live
ideas in the solo model (`listIdeas`, excluding deleted). When N is zero (a first launch) the
read-only-copy line is omitted, so a fresh phone does not read about a copy it does not have. The
mockup `p-prescan` shows the N = 23 case and a 200% render keeps both actions reachable by
scrolling with the actions in a pinned bottom bar.

Camera permission. Before the OS prompt the first-time screen has one sentence: "Buridan uses the
camera only to read the code on your partner's phone. It does not take or keep photos." with
"Continue". The OS prompt follows. If the answer is "Don't allow", the scanner area becomes a
calm explanation (no Buri, no error colours) with "Open Settings" and "Not now". iOS 17+ and Android
13+ both allow re-prompting only through Settings after one denial; the screen says that in a short
line. The permission is requested only when the scan screen opens, never at launch.

`p-scan`. A full-bleed `CameraView` (back camera), a viewfinder frame, one line of instruction, a
close control, and a pill that says "Camera on. No photos are taken." (a plain statement of what
`CameraView` does here; the preview is not recorded). Only `qr` is enabled. The scanner reads the
first code, validates it with `decodeQr`, and ignores anything that is not an 84-byte Buridan
payload. A code that is not a Buridan code is ignored; after 3 seconds of only-wrong codes a toast
says "That is not a Buridan code." and is announced to the screen reader. On a valid read the
camera stops at once (the preview freezes behind a "Joining..." veil), the bytes go to
`join(qrBytes)` exactly once, and the screen zeroes its buffer after the call returns (the driver
copies, and zero-fills what it keeps).

"Waiting for the other phone." The joiner shows a calm waiting state (Buri `deciding`, which is
allowed because nothing has failed) with a Cancel action that calls `giveUp()`. The join wait is 2
minutes and the welcome wait 30 seconds. If either ends, `p-startover` with the reason text from
section 7.3.

`p-check` (joiner, before the inviter taps Yes). The protocol (sync protocol 6.2 step 6) has B show
"Paired with <A>" as soon as it sent CONFIRM, because that sentence is what the inviter is asked to
look for. The joiner is not final yet, so the screen shows that exact sentence as the headline and
says plainly under it: "Alex still has to confirm. Alex will look at this screen and tap Yes. Keep
it open." Its only action is Cancel (`giveUp()`). There is no "See our list" yet and nothing is
shared.

Finding for the plan: the joiner driver as built (`core/src/sync/joiner-driver.ts`) calls
`JoinerUi.showPaired` only at status `final`, after the paired record is stored, and has no
callback for the stage between CONFIRM and `final`. With the driver unchanged, the joiner's phone
shows nothing at the moment the inviter is asked to read it. The plan therefore needs a small core
addition, `JoinerUi.showConfirming(inviterName)` called after CONFIRM is sent, with a reducer test
that it never fires before a welcome has opened and verified, and a re-run of the pairing
simulation. This is a core change; root should know it exists before this issue is planned.

`p-paired` (joiner, at status `final`). The same screen as the inviter's, headed "Paired with
Alex.", with "Not this phone? Start over" (the joiner's `restart()` while joining must start
over, it does not resume). After "See our list" the joiner lands on the shared list and the Us
sheet offers "Your ideas from before" (section 6.5).

### 6.4 The Us sheet

The paired state needs a home. This design adds a sheet, opened from the avatar pair in the Ideas
header (ideas-screens 6.1 leaves the entry as a placeholder). It holds:

- Who you are on this phone: name (editable), and the phone model.
- Partner: name and phone model, and "Sam's phone last sent a change 3 minutes ago" when known.
- Sync state in a single line with an icon: "Live", "Catching up", "Offline" (never colour alone).
- The active notices (section 7), each with its action.
- "Invite your partner" (solo), "Not this phone? Start over" (during the first 24 hours of a
  pairing), "Leave this list" (paired, section 8), "Your ideas from before" (a joiner),
  and "Delete this copy" (read-only).

It is a standard native sheet with a grabber on iOS and a bottom sheet on Android, so the
platform back gesture closes it.

### 6.5 The read-only copies

There are two read-only lists, and both reuse the ideas list with its `editable={false}` seam
(ideas-screens 6.8).

- Your ideas from before (a joiner): the ideas that were on the phone before it joined. Reached
  from the Us sheet. Each idea has "Add to our list". "Add all 23" runs the writes in order with a
  progress line and resumes if interrupted (each write is an `ideaCreate` draft through the sync
  client; the relay's daily cap, notice `quota_full`, pauses the run with "Paused until tomorrow",
  and the rest stay queued). Dedupe is by exact name within the same kind and is offered as a
  line: "5 are already on our list. Skip them?" with yes as the default.
- The ended or left space: after a verified tombstone or after leaving, the shared list stays on
  the phone read-only. `p-readonly` shows a status banner at the top of Ideas: "Sam ended the shared
  list on Dec 3. This is a read-only copy of your 41 ideas." with "Start a new list" and
  "Delete this copy". Starting a new list copies nothing automatically; it opens the pairing entry
  with the read-only copy intact and offers "Add all to the new list" after pairing, as above.

### 6.6 Restart, resume and interruption

- A close or back gesture while a QR is showing: the inviter driver is stopped and the half-made
  space is deleted.
- Killing the app during pairing. The qr-pairing design's restart rule decides, not the screens:
  the inviter persists a lock before the Allow prompt. With the lock present the driver resumes:
  it re-emits the Allow prompt (state `locked`) or keeps waiting for CONFIRM inside the remaining
  two minutes (state `allowed`), and the screens simply render whatever `onInvite` says next, with
  the countdown computed from the driver's deadline, never restarted. Without the lock, `locked`
  aborts and `allowed` discards the space, and the screens show `p-startover`. A killed joiner
  holds `CK_1` in memory only until `final`, so a joiner killed before final shows `p-startover`
  on relaunch; one killed after `finalize` and before its write is a registered device without
  keys, which the qr-pairing design records as a known limit with "leave and start over" as the
  recovery. The screens must handle both ends; the plan checks each against the persisted driver
  state in a test.
- No network during a pairing: the drivers raise `connection_problem`. The screen shows "No
  connection. Both phones need to be online." with "Try again", never auto-retrying silently
  beyond what the driver does.

## 7. Notices and the tombstone

### 7.1 Copy for the closed notice set

The sync client raises codes from a closed set (`SyncNoticeCode` plus `internal_error`), and each
needs words. A notice shows as a banner in the Us sheet and as one badge dot on the avatar pair;
it never interrupts a list. The loud ones (marked "alarm") also show a blocking sheet once.

| Code | What it means | Copy | Action |
|---|---|---|---|
| `clock_skew` | the relay refuses the phone's clock | "Your phone's clock looks wrong (off by about N minutes). Sync is paused until it is fixed." | "Open date settings" |
| `update_required` | the relay or partner speaks a newer version | "Sam's phone or the relay needs a newer Buridan. Update to keep syncing." | "Open the store" |
| `cannot_reach` | handshake keeps failing | "Cannot reach your space since Dec 3. Your changes are saved here and will send when it is back." | "Try again" |
| `space_deleted` | a hint only, unverified | handled in 7.2, never shown on its own | none |
| `equivocation` (alarm) | the partner's phone sent two different things with the same number | "Sam's phone sent two different changes with the same number. This usually happens after Sam restored a backup or moved to a new phone. Ask Sam. If Sam did not, leave this list and start a new one." | "Ask Sam first", "Leave this list" |
| `bad_item` | an item failed its checks | "One change from Sam's phone was ignored because it did not check out." | "OK" (dismiss) |
| `gap` | partner's data has a hole waiting to fill | not shown unless it lasts over an hour: "Some of Sam's changes have not arrived yet." | none |
| `storage_failed` | the disk write failed | "This phone could not save. Free some space, then try again." | "Try again" |
| `quota_full` | relay daily cap | "You have sent a lot today. The rest will send tomorrow." | none |
| `write_too_large` | an op is too large for the relay | "One idea is too large to send. Shorten its notes." | "Open it" |
| `write_conflict` | an outbox entry was dropped | "One recent change was lost. Check your latest edit." | "Open it" |
| `delivery_stalled` | an op was resent repeatedly | "Sam is not receiving your latest changes. Check that Sam's phone is online." | none |
| `internal_error` | a bug | "Something went wrong inside Buridan. Your list is safe." | "Copy details" |

The partner-stalled and end-of-space evidence the client exposes (`partnerStalled`,
`endOfSpaceSuspected`) feed the same banner: "Sam's phone has not sent anything for 3 days" and
"Cannot reach your space since Dec 3", never a verdict. The device named by `equivocation`,
`bad_item`, `gap` and `update_required` is a hex id; the screen maps it to the partner by roster
and to "an unknown phone" if it is neither, and never shows the hex.

Pairing notices on the pairing screens: `join_attempt_failed` (section 6.2), `second_party_alarm`
(alarm: "A second phone tried to join while you were pairing. If you did not plan this, stop and
start over. Nothing was shared yet."), `pairing_did_not_finish`, `connection_problem`,
`relay_refused` ("The relay turned this down. Try again in a minute.") and `internal_error`.

### 7.2 The tombstone check

The sync client deliberately treats `space_deleted` as an unverified hint and `closed gone` as a
stop it cannot verify (sync-client design, known limits). A hostile relay could otherwise end a
couple's space by lying. The check is this issue's, and it lives in the app's transport so the
client never has to know about it.

Rule: no code path reports a space as gone or ended, and no screen says so, until the app has
fetched the tombstone and verified it.

1. Triggers: a handshake closes with `gone`, the client counts `space_deleted` toward the
   end-of-space record, or `endOfSpaceSuspected` becomes true (24 hours of failed attempts across
   at least 3 launches).
2. Fetch: `GET /spaces/{couple_id}/tombstone` (no authentication; it returns `{couple_id,
   deleted_at, device_id, leave_sig}` for 90 days).
3. Verify, all of: the `couple_id` equals ours; `device_id` is a device in our stored roster;
   `leave_sig` is a valid signature by that device's signing key over
   `sigLeaveInput(coupleId, deletedAt)` (`core/src/sync/layouts.ts`, `Z("sig/leave") ||
   couple_id || deleted_at u64`); and `deleted_at` is not later than our clock plus a skew
   allowance (a tombstone from the future is rejected). The check is one pure function in
   `core/src/sync/` so it is unit-testable with vectors, and the app transport calls it.
4. Outcomes:
   - Verified: the space is ended. The copy becomes read-only, the leaver's reactions and private
     answers are removed per the product design 7.9, and `p-readonly` appears. The date shown is
     the signed `deleted_at`, not any relay metadata. The transport then reports `gone` to the sync
     client, which stops.
   - Fetch failed or relay still says `not_found` only: nothing is reported; the handshake counts
     as `not_found` (the client's own 24-hour, 3-launch rule continues) and the banner is "Cannot
     reach your space since Dec 3".
   - The relay returned a tombstone that does not verify: the transport does not report `gone`;
     it counts the handshake as `not_found`, and the banner adds "the relay says the space was
     ended but could not prove it".

Settled by the owner on 2026-12-13 (see Owner decisions, 2026-12-13), and sync protocol 5.3 is
edited to match. The earlier reading of 5.3, that an unverifiable tombstone shows "the relay says
the space was ended" and freezes the copy read-only, was rejected by the owner: read literally it
lets a hostile relay freeze both phones with one bad response. An unverifiable tombstone shows
"the relay says the space was ended but could not prove it" and keeps both phones read-write
(changes stay queued locally and send when the relay recovers). "Leave this list" stays a user
choice that produces the read-only copy. The relay can already refuse service, so this loses
nothing; it only stops a lie from making writes impossible.

The risk of this rule, stated plainly: a real deletion that fails to verify for a benign
reason (a bad clock, a stale roster) looks the same as a lie, and a person could keep adding ideas
to a list nobody receives. Two things bound it. The three causes are told apart in the banner: a
failed fetch ("Cannot reach your space since Dec 3"), a tombstone with a bad signature ("could
not prove it"), and a tombstone dated in the future ("your phone's clock may be wrong", with
the clock notice). And the existing stalled-delivery and end-of-space evidence turns the banner
into an escalation after 24 hours: "Your changes are not reaching Sam. Leave this list, or keep
waiting."

Sync protocol 5.2 is edited to the same rule (owner, 2026-12-13, in the app-runtime pull request):
repeated `not_found` with no tombstone never makes the copy read-only; after 24 hours across at
least 3 launches the phone offers to start a new space, and the list stays editable.

The verification key is the roster's stored signing key, never a key the relay sends. A relay that
returns a real tombstone for an old deleted couple cannot verify for our couple id, because the
couple id is inside the signed bytes.

### 7.3 Joiner start-over reasons

`StartOverReason` is closed: `bad_qr`, `relay_refused`, `aborted`, `expired`, `welcome_rejected`,
`welcome_timeout`, `gave_up`, `restart`. `welcomeCode` names which check failed on a welcome
(`decrypt`, `malformed`, `roster`, `inviter_fp`, `inviter_slot`, `inviter_id`, `welcome_sig`,
`epoch`, `couple_nonce`). Every one shows `p-startover` with one sentence and a single primary
action "Start over".

| Reason | Copy |
|---|---|
| `bad_qr` | "That code could not be read. Ask Alex for a new one." |
| `relay_refused` | "The relay turned this down. Try again in a minute." |
| `aborted` | "Alex stopped the pairing. Nothing was shared." |
| `expired` | "That code ran out. Ask Alex to show a new one." |
| `welcome_rejected` | "Something did not check out, so nothing was shared. Start over, and make sure you scan the code on Alex's phone." |
| `welcome_timeout` | "Alex's phone did not answer. Check that both phones are online." |
| `gave_up` | "You stopped the pairing." |
| `restart` | "Pairing was interrupted. Start over." |

`welcome_rejected` hides the specific `welcomeCode` behind a small "Details" line (for a support
conversation). `inviter_fp` in particular means the welcome did not match the code that was
scanned; that is the sign of a substituted code, so the primary copy is deliberately the same
generic sentence, not a technical one.

## 8. Leave, end and lost phone

Leave this list (paired). A confirmation dialog names the outcome: "Leave and keep a read-only
copy" (primary) and "Cancel". It sends the signed delete (`Transport.deleteSpace`, the
`Transport` signs `SIG_LEAVE` through `Keys`), after which the phone shows `p-readonly`. The
partner's phone learns of it through the tombstone check in 7.2. "Leave and delete everything"
is a second, separate confirmation from the read-only copy's "Delete this copy", which wipes
local data and returns the phone to first launch; it is never offered next to the leave
confirmation.

Reinstall or lost phone (sync protocol 5.2). Keys present XOR database empty means the phone lost
half of its state. The app never resumes a space with a possibly rolled-back counter. The screen
says: "Something is missing on this phone. Your partner's list is safe. Start a new list, or ask
Sam to leave and pair again." If the keys are still present the phone first offers "Leave the old
list, then start a new one" (signs `leave` with the old key); if they are gone, only the partner can
end the old space.

## 9. Secrets and privacy

The QR holds the pairing secret `s`, the inviter fingerprint and the couple id. It is meant to be
read by one phone within two minutes, once.

- Inviter screen: the matrix is built inside `showQr`, held in a ref (never in navigation params,
  state that a dev tool serialises, or logs), and cleared at expiry, on close, when the app
  becomes inactive or backgrounded (the tile is replaced by a blank until the app is active
  again), and when `p-allow` opens.
- The base64url string that `qr` needs as input is an immutable JavaScript string and cannot be
  wiped. It lives for the length of one function call and is not stored. This is a known limit and
  is acceptable because the secret is single use and two minutes old at worst.
- Screenshots and screen recording: the QR screen turns on screen-capture protection where the
  platform allows it. `expo-screen-capture` (58.0.6, MIT, 107 KB) sets `FLAG_SECURE` on Android;
  iOS behaviour for screenshots must be confirmed on a device, not assumed. It is an optional
  dependency listed in section 11 for the owner to decide. Whatever it does, the 2-minute expiry
  and single use remain the real protection.
- Scanner: only the in-app scanner reads codes; the system camera app opening a Buridan code does
  nothing, because the payload is not a URL. The scanned buffer is zeroed after `join()`.
  The screen never writes the scanned text to a log, the clipboard or crash breadcrumbs. Logs from
  these screens carry state names ("scanning", "waiting"), never payloads.
- Permissions: camera only. No microphone (`recordAudioAndroid: false`), no photo library (the
  scanner does not import images).
- The names shown on `p-allow`, `p-confirm` and `p-paired` come from the other phone and are
  untrusted: plain text, clipped, control and bidi characters removed.

## 10. Accessibility and platform notes

- Every state is readable with VoiceOver and TalkBack: the QR tile has a label ("Pairing code,
  expires in 2 minutes") and no description of the pattern; `p-allow` and `p-confirm` read the
  other phone's name and model before the actions; action buttons are named by outcome.
- A blind or low-vision person cannot scan a code the usual way. The camera gives audible and
  haptic feedback on a successful read ("Code found") but there is no typed alternative in v0.1
  (non-goal). Owner decision 6.
- At 200% text each screen scrolls with the primary actions pinned to the bottom; the `p-invite`
  render at 200% hides the headline and instruction so the QR and the expiry stay on screen
  (`p-invite-ios-light-xl.png`).
- Countdowns are text with one polite live-region announcement at the start and at 30 seconds,
  never a per-second announcement. Reduced motion removes the veil's fade. Nothing flashes.
- The scanner screen is dark in both themes (camera content), with white text at 4.5:1 or better
  over the frosted pill.
- Android: back closes the Us sheet, then the pairing stack step by step; on `p-allow` and `p-confirm`
  back means the same as "Don't allow" and "No" (a confirmation is never silently ignored).
  R8: `expo-camera` ships consumer rules for ML Kit; the smoke-style build verifies a scan on a
  release APK before the owner is asked to check phones.
- Bitmap memory: the QR is vector (SVG rects), so no bitmap is held. The camera preview is a
  native surface and is released on screen blur.

## 11. Dependencies for the owner to approve first

Nothing is installed by this design. Facts read from the npm registry on 2026-12-12; recheck at
install time.

| Package | Version | Licence | Size (unpacked) | Maintenance | Permissions and notes |
|---|---|---|---|---|---|
| `expo-camera` | 58.0.15 | MIT | 32.5 MB (install only) | Expo, tracks the SDK, 5.4M weekly downloads | iOS `NSCameraUsageDescription`; Android `CAMERA`, plus `RECORD_AUDIO` unless `recordAudioAndroid: false`; bundles ML Kit barcode scanning and CameraX on Android |
| `qr` | 0.7.2 | MIT OR Apache-2.0 | 539 KB | One maintainer, no dependencies | none |
| `react-native-svg` | 15.16.2 | MIT | 3.8 MB | widely used, also used for icons | none |
| `expo-screen-capture` (optional) | 58.0.6 | MIT | 107 KB | Expo | none; `FLAG_SECURE` on Android |

Considered and not recommended: `react-native-vision-camera` 5.2.5 (needs `react-native-nitro-modules`
and a second native image package, more than a one-shot scan needs), `react-native-camera-kit`
18.0.1 (bundles face detection on Android), `react-native-qrcode-svg` 6.3.59 (extra `qrcode`,
`prop-types`, `text-encoding` dependencies and the code string passes through props).

GrapheneOS and devices without Google Play services: ML Kit's bundled model scanner works offline
without Play services; the Google-provided code scanner module (`play-services-code-scanner`)
does need them. The design uses the bundled one. This is the kind of claim the plan re-checks on
a real device before the owner is asked to approve the final build.

Recommendation: approve `expo-camera`, `qr` and `react-native-svg`. Treat `expo-screen-capture` as
a separate yes or no. The Lucide subset is already vendored as SVG by the ideas design.

## 12. Test plan

- Unit (Jest, in `app/`): each screen state against a fake `PairingSession`: invite with and
  without expiry, Allow and Yes/No (including the stale prompt timer with fake timers), every
  joiner start-over reason, every notice code, permission denied and granted, bad and valid QR
  reads, the 200% layout (snapshot of which elements are hidden), name sanitising (control and
  bidi characters).
- Unit (core, Vitest): the tombstone verification function with positive and negative vectors
  (wrong couple, device not in the roster, bad signature, future `deleted_at`, truncated fields)
  and a property that no input produces "verified" without a valid signature. Vector file updated
  with `UPDATE_VECTORS=1` and the independent Python check extended to cover `leave_sig`.
- Relay two-phone simulation (`relay/test/sim/`): stays where it is. Add a case: a hostile relay
  serves a bad tombstone and then a good one; the client keeps syncing until the good one.
- Device (owner phone checks, section 13) for the camera, the permission prompts and a real scan.
- The screens never import `core/src/sync` internals directly; ESLint's existing rule for `app/`
  keeps that boundary.

## 13. Phone checks for the owner

On both phones, release build, after the smoke build has passed:

1. First launch to paired in under a minute, with a timer. Record the time.
2. Camera denial and recovery from Settings on both platforms.
3. Scan in poor light and at an angle; scan a screenshot of a code (it must fail after expiry).
4. Let a code expire and regenerate; let an Allow prompt expire; answer No on the confirm.
5. Join with 23 ideas already on the joiner's phone; read `p-prescan`; check the read-only copy and
   "Add all" afterwards.
6. A second phone joins while pairing (alarm wording); a garbage scan (plain notice).
7. Leave this list on one phone; read the other phone's `p-readonly`. Turn on airplane mode on one
   phone for a day and read the "cannot reach" wording without any ended-space claim.
8. Large text and dark mode on each screen. VoiceOver or TalkBack through the pairing once.

## Owner decisions, 2026-12-13

Gate D passed. The owner decided these items of section 14, each as recommended:

1. (14.1) Dependencies: `expo-camera` 58.0.15 with `recordAudioAndroid: false`, `qr` 0.7.2 drawn with
   `react-native-svg`, and the optional `expo-screen-capture`. Nothing is installed before the
   build starts.
2. (14.2) The `app-runtime` issue is approved as a v0.1 issue that this one depends on. It owns the
   SQLite `Store`, secure-storage `Keys`, the relay `Transport` and `SyncTransport`, the
   tombstone-verifying transport, `AppSession`, and the core fix `JoinerUi.showConfirming` with a
   re-run of the pairing simulation. So the tombstone check in section 7.2 and the joiner callback
   in 6.3 are built there; this issue builds the screens on them. Its design is
   `2026-12-13-app-runtime-design.md`.
3. (14.3) An unverifiable tombstone keeps the copy read-write and shows "the relay says the space
   was ended but could not prove it". Only a verified `leave_sig` makes it read-only. Sync protocol
   5.3 is updated to say so in this PR. The literal reading of 5.3 was rejected.
4. (14.4) This issue owns the Us sheet, leaving, the ended-space state and both read-only copies.
5. (14.6) No typed fallback for the QR in v0.1; the accessibility gap is a recorded known limit.
6. (14.7) "Add to our list" and "Add all" for the joiner's old ideas ship in v0.1.
7. (14.9) `JoinerUi.showConfirming` is settled by the app-runtime approval (item 2): it is built
   there, not here.

The rest of the design text is approved as part of the design, including the pre-scan wording and
its showing only when the phone holds ideas (14.5), the alarm wording for `equivocation` and
`second_party_alarm` (14.8), and the copy in section 7.1. Item 14.10 is recorded for the protocol
owner and is not part of v0.1.

## 14. Owner decisions and open questions

Each has a recommendation.

1. Dependencies: `expo-camera` 58.0.15, `qr` 0.7.2, `react-native-svg` 15.16.2. Recommend approve.
   `expo-screen-capture` (optional): recommend approve, confirm iOS behaviour on a device.
2. Add an `app-runtime` issue (real ports, tombstone-verifying transport, persisted pairing
   state, the `PairingSession` and `AppSession` facades) before both screens issues, with the
   credential-grade review. Recommend yes, as a hard prerequisite: without it neither screens
   issue can finish, and this issue's recovery behaviour rests on persisted driver state.
3. Unverifiable tombstone: keep both phones read-write and show "the relay says the space was
   ended but could not prove it". Decided by the owner on 2026-12-13; the literal reading of 5.3
   (freeze read-only) was rejected.
4. This issue owns the Us sheet, leaving, the ended-space state and both read-only copies
   (the ideas design leaves them out). Recommend yes.
5. The pre-scan wording and that it appears only when the phone holds ideas. Recommend as written;
   "Not now" is equal in weight to "Scan the code" in everything but colour.
6. No typed fallback to the QR in v0.1, with the accessibility gap recorded as a known limit.
   Recommend accept; revisit after the owner's phone checks.
7. "Add to our list" and "Add all" for the joiner's read-only copy in v0.1. Decided: both, in v0.1
   (owner, 2026-12-13).
8. Alarm wording for `equivocation` and `second_party_alarm` (section 7.1), since it reaches a
   couple in the middle of an evening. The wording leads with the benign cause (a restored backup
   or a new phone reuses counters, sync protocol 5.2) and escalates only if the partner denies it.
9. A core change this issue needs: `JoinerUi.showConfirming` (section 6.3), so the joiner's phone
   shows the check phrase before the inviter is asked. Recommend yes. It touches the pairing
   drivers, so it re-runs the two-phone simulation.
10. For the protocol owner, not this issue: an authentication string derived from the session keys
    would make the Yes/No check stronger than reading a name. Recorded, not proposed for v0.1.

## 15. Stress test

Review: Independent session (a separate `claude -p` process, not an Agent-tool launch, so no
agent id and not labelled "Fresh agent"). An independent `claude -p --model claude-opus-4-8
--effort high` session (tools off: no Bash, Edit, Write or Read) was given this document, the
attack and failure-mode lenses and the relevant protocol facts, and returned its findings as text.
It was not an Agent-tool launch, so there is no agent id; the review output is the evidence. The
findings were checked against the code and specs before acting on them.

The proposal in its strongest form: a native-stack pairing flow where the inviter shows a
single-use 84 byte code, the joiner scans it, the inviter allows and then confirms, with a thin
session facade over the existing drivers and a pure tombstone check that keeps any screen from
reporting a deleted space before a signature verifies.

Challenges and what changed:

1. The Yes/No step compares attacker-settable names, so it is not the security boundary. Held, and
   it improved the text. The step's real defence (Allow made next to the person; a phone cannot show
   the phrase without a valid welcome; the inviter looks at the real partner's phone) is now stated
   in 6.2, the copy says "the phone in their hand", and the stronger authentication string is
   recorded for the protocol owner (decision 10), not added here.
2. Keeping phones read-write on an unverifiable tombstone can hide a real deletion. Held. The
   three unverifiable causes are now told apart and bounded by a 24-hour escalation (7.2), and
   decision 3 states the risk, not only the lying-relay case.
3. The joiner shows "Paired" before the inviter confirms, and a No retracts it. The reviewer's
   proposed fix (a provisional state) is right, but the underlying fact is different from what the
   reviewer assumed, and it is a real finding. Per the protocol the joiner must show "Paired with
   <A>" before the inviter's Yes, because that is the phrase checked; the driver as built shows
   it only at `final`, with no callback in between. The screens now show the phrase with "Alex
   still has to confirm" (new mockup `p-check`) and the plan needs `JoinerUi.showConfirming`
   (6.3, decision 9). This is the most consequential change from the review.
4. `app-runtime` is only recommended and the restart states were unverified. Held and checked: the
   qr-pairing design's restart rule exists, resumes with a lock, and was misdescribed here. 6.6
   now follows that rule. Decision 2 is now a hard prerequisite.
5. A single scan path plus the bundled Android engine may lock people out. Held; the lockout is
   decision 6, and the offline, Play-services-free scan and the app-size cost are to be measured
   on a device before the final build is approved (section 11, section 13).
6. Alarm copy can accuse a partner on a false positive. Held. The `equivocation` copy now leads
   with the benign cause (restored backup, new phone) and escalates only on denial (7.1,
   decision 8).

What holds up: the check lives in `core/src/sync` as a pure, vector-tested function and the sync
client stays ignorant of it; the verification key is the roster's stored key and the couple id is
inside the signed bytes, so an old tombstone cannot replay; the QR is held in a ref, cleared on
expiry and background, drawn as vector, with the unwipeable JS string called out as a known limit;
untrusted names are clipped and sanitised; no dependency is installed.

Revised recommendation: approve, with decisions 1 to 10 settled by the owner. Challenge 3 changes
the plan's scope (a core callback and a simulation re-run), so root should read decision 9 before
scheduling the issue.

## Appendix A. Mockups (in `docs/design/png/stackyard/`)

Naming: `<screen>-<ios|android>-<light|dark>[-xl].png`. All QR patterns are random data and cannot
be scanned.

| Screen | Files |
|---|---|
| Invite (QR) | `p-invite-*`, `p-invite-expired-ios-light`, `p-invite-ios-light-xl` |
| Before the scan (read-only copy) | `p-prescan-*`, `p-prescan-ios-light-xl` |
| Scanner | `p-scan-ios-light`, `p-scan-android-light` |
| Allow prompt | `p-allow-*`, `p-allow-ios-light-xl` |
| Joiner confirming (before the inviter taps Yes) | `p-check-*` |
| Yes/No prompt | `p-confirm-*` |
| Paired | `p-paired-*` |
| Start over | `p-startover-*` |
| Read-only copy | `p-readonly-*` |

Sources are in `docs/design/src/screens/p-*.html` and `pairing-screens.manifest.json`, rendered with
`node docs/design/render.mjs --screens p-invite,p-prescan,p-scan,p-allow,p-check,p-confirm,p-paired,p-startover,p-readonly`
(it needs a Playwright install).

## Implementation notes

The build follows this design. The full list of 14 conflicts between the design and the code
is in the pairing-screens plan, which is not committed to this repository. These five changed
behaviour. The owner or the root session decided each one on 2026-12-21:

- `PairingSession` has the view-stream shape the screens need (subscribe to a `PairingView`,
  then `startInviting`, `startJoining`, `cancel` and the Allow, Yes and No answers). It has no
  `leave`, `peer`, `status`, `restart` or `onInvite`/`onJoin`. Leave and partner state come from
  `AppSession`.
- `Launch.pairing` and `AppSession.notices()` were added to the runtime. Both are additive.
- "Start a new list" on an ended copy archives that copy as this device's solo record ("your
  ideas from before"), removes the pairing record and the sync set, and goes solo. Add all
  offers those ideas after the next pairing. The read-only copy is no longer kept intact in place.
- "Start a new space" is offered on any `cannot_reach` banner. The 24-hour, three-launch timing
  of section 7.2 is superseded; the end-of-space hint still needs that evidence before it
  raises a banner.
- The Us sheet shows the partner's name read-only. Renaming is deferred until after real use,
  and no rename API exists.

v0.1 accessibility and fallback gaps, recorded here so they are not forgotten:

- There is no typed fallback for the QR. A phone that cannot scan the code cannot pair.
- The VoiceOver (iOS) and TalkBack (Android) passes are owed on real devices. The automated
  accessibility tests in `app/test/` cover the screens, but they do not replace a spoken-output
  check.
