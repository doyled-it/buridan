# Buridan smoke build (throwaway)

A disposable Expo development build that proves, on the two real phones, the three native features that
the design (docs/superpowers/specs/2026-12-09-buridan-design.md, section 10, stage 0) depends on:

1. A push notification arrives on the GrapheneOS phone and on the iPhone (Expo push service).
2. Share-in saves WITHOUT leaving the source app (owner decision, design 7.2). On iPhone, the Share extension
   shows the item's name and a Save button, writes the item into an app-group inbox, and closes; the main app
   imports the inbox the next time it launches or comes to the foreground. On Android, a UI-less share target
   writes the item into the app's inbox and finishes, with the same import.
3. On iPhone, a keychain item written by the app is readable by the share extension through a keychain
   access group. The same secret-store call also works on Android (`expo-secure-store`).

Nothing here is product code. When stage 0 is done, delete the folder (see "Throwing it away").

Facts about versions, plans and vendor docs below were checked on 2026-12-09 and may drift.

## What is in the folder

| Path | Purpose |
| --- | --- |
| `app.config.ts` | Expo config, driven by `src/identity.js` (env overrides allowed) |
| `src/identity.js` | The ONE place that defines bundle id, team id, app group, keychain group |
| `plugins/withShareExtensionExtras.js`, `plugins/patches.js` | Local config plugin that extends the expo-sharing extension |
| `App.tsx`, `src/*.ts` | The check screen and its pure helpers |
| `scripts/send-push.mjs` | Sends "Your move in Buridan" through the Expo push service (no credentials) |
| `scripts/prebuild-scratch.mjs`, `scripts/verify-prebuild.mjs` | Generate native projects in a scratch copy and inspect them |
| `eas.json` | `development` and `preview` profiles, no credentials (the cloud builds are no longer part of the plan) |
| `scripts/android-build.sh` | Local release APK build (scratch HOME, no SDK auto-download) |
| `../../.github/workflows/android-smoke.yml` | Manual workflow: builds the APK on a GitHub runner and attaches it to a DRAFT release (away-from-home install) |
| `scripts/serve-apk.mjs` | Serves the APK on the home network for a phone browser (one random link, one download) |
| `scripts/ios-device-build.sh` | Device-signed build, install and launch on a connected iPhone (`--compile-only` needs no account) |
| `scripts/ios-sim-proof.sh`, `scripts/sim/` | Simulator proof: prebuild, pods, build, share and push UI tests (throwaway) |
| `OWNER-CHECKLIST.md` | What only the owner or partner can do, in order |

`src/identity.js` and the plugin files are plain CommonJS with JSDoc types on purpose. Expo loads
`app.config.ts` and config plugins in Node, which cannot `require` sibling `.ts` files (found by trying: the
prebuild failed with "Cannot find module './src/identity'"). TypeScript still checks them (`checkJs`).

## Identifiers

The iOS bundle id and the Android package are the same string, `com.doyledit.buridan.smoke`, defined in
`src/identity.js` only (owner decision 2026-12-09: no hyphen anywhere). The App Group
(`group.com.doyledit.buridan.smoke`), extension id (`....ShareExtension`) and keychain group
(`BT49H68QB4.com.doyledit.buridan.smoke.shared`) derive from it. Why no hyphen: Apple documents hyphens only
for bundle ids (CFBundleIdentifier). For App Group ids it documents only `group.<group name>`, and for keychain
groups only "reverse DNS", with no character rule (developer.apple.com, read 2026-12-09), so the safe choice
was to avoid them. Earlier simulator runs with hyphenated ids built fine, which proved nothing about Apple's portal.
The Firebase Android app must use the Android package.

## EAS project id

`extra.eas.projectId` is only set when `EAS_PROJECT_ID` is set. A placeholder id breaks every eas command
(eas-cli looks the project up). With a dynamic `app.config.ts`, `eas init` creates the project and then errors
because it cannot write the id; set `EAS_PROJECT_ID` yourself afterwards. Details in `OWNER-CHECKLIST.md`
step 2. Without it the app shows "EAS project id is not set" instead of a push token.

## How each check works

| Row on screen | How it is decided |
| --- | --- |
| Push token | `expo-notifications` asks permission, creates the Android channel, then `getExpoPushTokenAsync({ projectId })`. The token is shown with a copy button. |
| Push arrived | A received listener fires for a push while the app is open (the foreground handler shows the banner). A tap on a notification fires the response listener, and a tap that launched the app from a killed state is read once at start-up with `getLastNotificationResponseAsync`. A push that arrives in the background only counts after you tap it. |
| Secret store | `expo-secure-store` writes `buridan-smoke-secret-v1` and reads it back. On iOS it passes `accessGroup`. |
| Saved from share sheet, imported by app | The extension (iOS) or share activity (Android) wrote one JSON file per item (`id`, `savedAt`, `name`, `kind`, `value`) into `buridan-inbox/`: in the app group container on iOS, in the app files folder on Android. At launch and on every return to the foreground the app moves each readable file to `buridan-imported/` and lists them. PASS needs an item saved after this build was made; the row shows the item name and the time it was saved. That the source app stayed open is part of the manual flow, not something the app can measure. |
| Extension wrote to shared container (iOS) | The patched extension writes `buridan-extension-probe.json` into the app group container. The app finds the container with `Paths.appleSharedContainers` (expo-file-system) and reads the file. |
| Extension read shared keychain item (iOS) | The same probe file records the extension's `SecItemCopyMatching` result for the item the app wrote (service `buridan-smoke:no-auth`). PASS needs status 0 and the identical value. The file also records a second query without a group, which helps diagnose a failure. |

Reset results deletes the extension's probe file and both inbox folders, clears the launch tap, and re-writes the secret. This is needed after installing a new build over an old one, because app-group storage survives it. A probe file written before the build was made (`extra.builtAt`) is shown as WAITING, never PASS.

The top banner is ALL CHECKS PASS only when every row is PASS. Rows start as WAITING. The bottom of the screen
lists app version and build, Expo SDK, platform and OS version, device model, application id, team id,
app group, the groups the app can actually reach (from its entitlements), extension id and keychain group.

## Reading the result aloud

Android (owner): open the app and tap Reset results. Expect PASS on Push token and Secret store straight away. Run
`node scripts/send-push.mjs "<token>"` from any computer; the row Push arrived turns PASS. Then share any text
or link from another app to "Buridan Smoke": a "Saved to Buridan" toast appears and you stay in the source app. Open Buridan Smoke; the imported row turns PASS. Read the rows top to bottom.

iPhone (partner, iOS 18 or later): open the app, tap Reset results and allow notifications. Expect PASS on Push token and Secret store.
Receive a push. Then in Safari tap Share, choose "Buridan Smoke" (the extension display name; it may be under "More"),
check the name shown, tap **Save**. You stay in Safari. Then open Buridan Smoke: expect PASS on Saved from share sheet, Extension wrote to
shared container and Extension read shared keychain item. If a row says FAIL, read its detail line; keychain status numbers are Apple OSStatus codes
(-34018 means the entitlement is missing, -25300 means the item was not found).

## Share route comparison (save without leaving the source app)

Verified by reading the installed packages and npm metadata on 2026-12-09. The Swift could not be compiled where the route was chosen (it compiles on the Mac Mini now), so
the route was chosen by how little new native code it adds.

| Option | Version, support | What it would take | Risk | Verdict |
| --- | --- | --- | --- | --- |
| Patch the `expo-sharing` template (`ShareIntoViewController`, a system `SLComposeServiceViewController`) | 58.0.24, same SDK line, MIT, released 2026-12-02 | About 60 lines of Swift added by text patch: stop auto-processing in `viewWillAppear`, let Apple's own compose sheet show the item name with a button titled Save, on Save write the inbox file and the keychain probe, then `completeRequest` | Lowest. The sheet, button, attachment parsing and Xcode target are Apple and Expo code that already builds; only small anchored edits and one extra enum are new. The patch throws if the template changes | CHOSEN |
| `expo-share-extension` | still 5.0.6 (checked today), last release 2026-02-23, README compatibility table ends at SDK 54, `6.0.0-beta` the same day | A second React Native bundle inside the extension, a custom entry and Metro setup; its JS `close()` ends the sheet and it supports app groups | High: a whole extra JS runtime in a memory-limited extension, unstated SDK 58 support, stale for ten months | Rejected for now; revisit if the real share UI needs React |
| `expo-share-intent` 9.0.0 (SDK 58, released 2026-10-21) | | Same open-the-app model as `expo-sharing` | Would need the same Swift patch anyway | Fallback only |
| Hand-written extension target | n/a | A new Xcode target, plist, entitlements and Swift written from scratch | Highest without a compiler | Not needed |

The `expo-sharing` template opened the host app by a responder-chain `UIApplication.open` call that its own
comments call discouraged by Apple. The patch removes that call from the Save path (the method stays in the
file, unused), so no URL scheme is needed for sharing. This also removes the main store-review worry of the
open-the-app route.

Android: Expo's intent filter lives on `MainActivity`, which always comes to the front. The cheapest way to
save without that is a separate UI-less activity, generated by `plugins/withAndroidShareActivity.js` (about 35
lines of Kotlin): a translucent theme, empty task affinity, excluded from recents, it writes the inbox file,
shows a "Saved to Buridan" toast and calls `finish()`. It has no name-and-Save sheet (a possible later
addition). Set `ANDROID_SHARE_MODE=main` to fall back to expo-sharing's main-activity filter (app comes to the
front) if the generated Kotlin ever fails to compile. **That mode cannot pass the share row:** this screen no
longer reads expo-sharing's payload and nothing writes the inbox in that mode, so the row stays WAITING. It
would still prove the intent filter, but only by hand. Using it means either accepting that or adding the
payload-to-inbox copy. The Kotlin compiles in the Mac Mini release build.

Quirks found in the source (so nobody is surprised later): the docs say the default extension bundle id is
`<app>.ShareExtension` but the code default is `<app>.expo-sharing-extension`, so `app.config.ts` sets it
explicitly; the extension deployment target is hardcoded to 16.4 (the local plugin raises it to 18.0); the
extension target is always named `expo-sharing-extension`; the generated `SEND_MULTIPLE` Android filter has no
MIME type (only when `ANDROID_SHARE_MODE=main`). A share with several attachments saves several inbox items
with the same name.

## Shared keychain: how the access group is built

Read from `node_modules/expo-secure-store` 58.0.4:

- The option is `accessGroup` (not `keychainAccessGroup`). `SecureStoreModule.swift` copies it verbatim into
  `kSecAttrAccessGroup`. The library never adds a team id prefix.
- Items are generic passwords. `kSecAttrService` is the `keychainService` option (default `"app"`) PLUS a
  suffix: `query(with:)` appends `:no-auth` or `:auth` depending on `requireAuthentication`, and `set()` removes
  the bare-service item. The app leaves `requireAuthentication` unset, so the stored service is
  `buridan-smoke:no-auth`, and the extension probe queries exactly that (a first version queried the bare
  name and would always have failed with -25300; a reviewer caught it). `kSecAttrAccount` and `kSecAttrGeneric`
  are the key as UTF-8 `Data`; the value is UTF-8 data. `plugins/patches.test.ts` reads the installed
  `SecureStoreModule.swift` and fails if this logic changes.
- So the runtime string must be the full `<TEAMID>.<suffix>`. Entitlements are different:
  `$(AppIdentifierPrefix)<suffix>` is expanded by Xcode at build time. `src/identity.js` builds both from one
  suffix, and the team id is `BT49H68QB4` (`APPLE_TEAM_ID` overrides it). A wrong team id gives status -34018.
- The entitlement `keychain-access-groups` is set on the app (`ios.entitlements` in `app.config.ts`) and on the
  extension (local plugin). The same `$(AppIdentifierPrefix)` is also written to the extension Info.plist key
  `BuridanKeychainGroup`, which the probe reads. Whether Xcode expands it in Info.plist is UNVERIFIED (see
  below); the probe reports an unexpanded value as a distinct FAIL message.
- EAS capability sync does not list Keychain Sharing, so no Apple capability has to be switched on for it
  (docs.expo.dev iOS capabilities, 2026-12-09). App Groups and Push Notifications are synced.

## Checks run in the container (2026-12-09)

```
npm run typecheck      tsc --noEmit                                  exit 0
npm run lint           eslint .                                      exit 0
npm test               node:test, 31 tests                           31 pass, 0 fail
npx expo-doctor        20/20 checks passed
npx expo export --platform ios --platform android    both bundles built (696 modules each)
npm run prebuild:scratch && npm run verify:prebuild  all PASS (default ids, no google-services)
BURIDAN_BUNDLE_ID=app.example.couple BURIDAN_ANDROID_PACKAGE=app.example.couple GOOGLE_SERVICES_JSON=<file> ...
  prebuild and verify:prebuild --expect-google-services      all PASS, google-services plugin applied
```

`verify:prebuild` asserts: app and extension both carry the app group and keychain group entitlements; the
extension Info.plist has the share-services point, text and URL activation rule, app group id and keychain
group key; the Swift patch is in (Save writes the inbox item and the probe, closes the sheet and never opens the host app; the sheet waits for Save; the button is titled Save); the Xcode project has an `app-extension` target with bundle id
`<app>.ShareExtension`, deployment target 18.0 on app and extension, the extension embedded in the app and its
own entitlements file; the Android manifest has the share activity (task-less, translucent, `SEND` `text/plain`) and the generated Kotlin file, and the main activity has no `SEND` filter and the default
notification channel meta-data; the google-services Gradle plugin is applied only when the file exists.

## Checks run on the Mac Mini (2026-12-09)

Xcode 26.6, iOS 26.5 simulator runtime, CocoaPods 1.17.0, JDK 17, Android SDK 35 to 37. `npm` and `pod` ran
with a scratch HOME (`env -i`); Xcode, the simulator and the emulator used the real one. Gradle's first run
auto-installed Android SDK components into the real SDK folder, which was not wanted: `scripts/android-build.sh`
now passes `-Pandroid.builder.sdkDownload=false`, so a missing component fails the build instead. Nothing was
signed with an Apple account.

```
npm ci && npm run check                          31 tests pass, typecheck and lint exit 0
scripts/ios-sim-proof.sh (ids without hyphens)   iOS simulator, ad hoc signed with team BT49H68QB4:
  build-for-testing                              app and share extension compile (Release, SDK 26.5)
  testShareFromSafariWritesInboxAndProbe         Safari, Share, "Buridan Smoke", Save: Safari stays in front;
                                                 the app then shows PASS on Saved from share sheet, Extension
                                                 wrote to shared container, Extension read shared keychain
                                                 item (group BT49H68QB4.com.doyledit.buridan.smoke.shared)
  testPushArrivesWhileOpen                       xcrun simctl push; the Push arrived row turns PASS
scripts/android-build.sh                         release APK, arm64-v8a, BUILD SUCCESSFUL in 5m41s, 24 MB, SDK auto-download
                                                 off (SDK folder unchanged), share activity in manifest
node scripts/serve-apk.mjs                       served over the LAN address, a download returned the identical
                                                 APK (HTTP 200, same SHA-256) and the server then stopped
scripts/ios-device-build.sh --compile-only       app and extension compile for the iOS device SDK, unsigned: PASS
adb install + am start on an Android 35 emulator Secret store PASS; a SEND text/plain intent to the share
                                                 activity saves and imports (PASS) while Settings stays in front
```

What these runs found:

- `$(AppIdentifierPrefix)` does expand inside the extension Info.plist (it read `BT49H68QB4.` with the team set,
  `FAKETEAMID.` without). Without `DEVELOPMENT_TEAM` the entitlements and the runtime group disagree, so the
  proof script sets it.
- The simulator build embeds both entitlements on app and extension: `com.apple.security.application-groups`
  `group.com.doyledit.buridan.smoke` and `keychain-access-groups`
  `BT49H68QB4.com.doyledit.buridan.smoke.shared`.
- The patched share sheet shows the page title with a button titled **Save** on iOS 26.5.
- The Push token row FAILS on both platforms here, as designed, because no `EAS_PROJECT_ID` is set.
- The first Gradle run auto-installed platform 37.0, build-tools 36.0.0 and 37.0.0, NDK 27.1 and CMake into the real
  Android SDK folder (see above; now disabled).

The simulator build is ad hoc signed, so Apple never validated the App Group or keychain ids, and the push
never touched APNs or FCM. Those, and background or closed-app push, need the real phones.

## Unverified (needs a phone, or Apple's portal)

- Apple's portal accepting the App Group and keychain group ids (see Identifiers), and a development-signed
  device build (steps 6 to 9 of the checklist). The Swift and Kotlin DO compile and run on the simulator and
  emulator now (see above).
- That the eas-cli init flow behaves as read from its source (the project is created, then the dynamic-config
  warning and error appear). It was not run against an account.
- That Xcode automatic signing registers the App Group and accepts the extension's entitlements, including the
  keychain entry (needs your Apple ID in Xcode, see the checklist).
- That the Expo push service delivers to a development-signed iPhone build (`aps-environment: development`, a
  sandbox APNs token). If it is silent, fall back to a direct APNs send.
- On a real iPhone: that the extension is listed in the share sheet and Save works on iOS 18 as it does on the
  26.5 simulator, and that the keychain read and the inbox write work in a device-signed build.
- That the Android share sheet on GrapheneOS lists the share activity (the intent path runs on the emulator).
- That FCM push reaches the GrapheneOS phone (sandboxed Google Play, see checklist).
- That `GOOGLE_SERVICES_JSON` pointing at a local file is picked up by `app.config.ts` in the Android build
  (the `existsSync` guard is why the config never fails without the file). The build without the file ran.

## What the build proves and what it does not

A full PASS proves, for this plugin route (`expo-sharing` on Expo SDK 58, local Xcode and Gradle builds,
development signing on iOS):

- push through the Expo push service reaches both phones, including FCM on GrapheneOS with sandboxed Google Play;
- an iOS Share extension can SAVE a shared item (name, text or link) into an app-group inbox without opening or
  leaving the source app, and the main app imports it on its next foreground; an Android share target can do
  the same into the app files folder;
- an item in a keychain access group is readable from both the app and a share extension target;
- the same secret-store API works on Android.

It does NOT prove:

- the final share UX. The sheet is Apple's plain compose sheet (item name, Save or Post), not Buridan's
  design, and Android has no sheet at all;
- idea creation. A real save has to turn the shared item into an idea. Ideas are sealed with the couple key
  (design 8.4), but this inbox item is PLAINTEXT and writing it needs no key. See "Notes for stage 1b";
- that the route survives App Store review and iOS point releases: the patched sheet uses only documented
  extension APIs except the button retitle (see above);
- anything about real-world sources (Google Maps, Instagram and others share different payload shapes);
- reliability of push over days (Doze, battery limits, iOS delivery delays), quiet hours, or push budgets;
- crypto, sync, relay or widget behaviour (the widget has its own spike);
- store builds (this uses ad hoc and APK signing), 90-day TestFlight expiry, or release signing;
- that the keychain survives device restore or backup, or what happens when the access group changes.

## Notes for stage 1b (share-in)

Rulings from the lead for the real feature (the spike's plaintext inbox is not the design):

1. **Security (decision recorded, the lead escalates it):** the real extension writes only to a queue sealed to
   a PUBLIC key that the app holds (CryptoKit HPKE on iOS). The extension holds no secret. The couple key
   never goes into a shared keychain group, because that would let the extension decrypt everything. On
   Android the app itself seals (the share activity hands the item to the app). A plaintext queue is
   acceptable only for the spike (or, at most, v1) and then needs `completeFileProtection`, backup exclusion
   and delete-not-move after sealing. The plaintext inbox exists in this smoke build only and must not ship.
   - In this spike, on iOS the inbox files are written with `.completeFileProtection` and the inbox folder is
     excluded from backup (a few lines in the patched Swift, asserted by `verify:prebuild`). The folder the app
     moves imported items to (`buridan-imported/`) and the Android inbox are NOT protected or excluded, and
     items stay there, moved not deleted, until Reset results. Do not treat any of it as a design.
   - The keychain probe JSON (`buridan-extension-probe.json`) records the secret value it read, in plaintext,
     in the app group. Fine for the spike; the real extension must never copy a key or secret.
2. **One share makes one idea.** Use the first usable title, and keep extra links or images on that idea. (This
   spike saves one inbox item per attachment; fixing that is later work.)
3. **Android gets a small Save sheet matching iOS in 1b.** A toast is fine for the spike.
4. **The Save button:** the spike retitles the system compose sheet's button with an unofficial trick, so it may
   still read Post. The only reliable way to get "Save" and a design-matching sheet is a custom
   `UIViewController` principal class (instead of `SLComposeServiceViewController`). That is a 1b follow-up.

## Throwing it away

1. Delete the folder: `git rm -r spikes/smoke-build` in a commit.
2. Delete the Expo project at expo.dev (Project settings, Delete project), which also removes the uploaded
   credentials. Revoke the access token at expo.dev/settings/access-tokens.
3. Delete the Firebase project (Firebase console, Project settings, Delete project) and its service account key.
4. In the Apple Developer account, remove the App IDs for the smoke bundle id and extension, the App Group
   and the registered devices if they are no longer wanted. Revoke the push key if it is unused.
5. Uninstall the app from both phones.
