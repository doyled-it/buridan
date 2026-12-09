# Owner checklist for the smoke build

Only things the owner (or the partner) can do or provide, in order. Builds happen on the Mac Mini
(Xcode and the Android SDK are installed there), not in the Expo cloud. Facts were checked on 2026-12-09.

## Rules for every step

- Secrets never go in chat and are never committed. The Expo access token goes through the lead's secure
  credential form only. The Firebase service account key, `google-services.json`, the Apple `.p8` push key
  and your Apple ID login stay with you: you type or upload them yourself. Claude never reads or prints them.
- Claude asks before every step that touches your accounts or a phone (the lead relays the question): Apple
  developer portal changes, Expo, Firebase, installing on a phone.
- Claude sends the test pushes from this Mac (the send script needs no credentials). You only read the push
  token off the phone and give it to the lead. A push token is not a key, but do not post it publicly.
- Before each test on a phone, open the app and tap **Reset results**. App-group storage survives reinstalling
  the app, so without a reset an old PASS can show up.

## What is already proven on this Mac (no owner action)

`scripts/ios-sim-proof.sh` (see the README, "Checks run on the Mac Mini"). On the iOS 26.5 simulator the app
and share extension compile, the extension saves a shared Safari page into the App Group container, reads the
shared keychain item, the app imports the item, and a pushed notification reaches the open app. The Android
release APK builds (Kotlin share activity included), and its share, inbox and import path runs on an emulator.
The phones still have to prove what is listed under "What the phones still have to prove".

## At a glance

| # | Step | Who | Needs | Cost |
| --- | --- | --- | --- | --- |
| 1 | Expo account and access token | Owner | Browser | $0 |
| 2 | Create the Expo project, set the project id | Claude | The token | $0 |
| 3 | Firebase project, `google-services.json`, FCM key into Expo | Owner | Browser, Google account | $0 |
| 4 | Build the Android APK on the Mac | Claude | Steps 2 and 3 | $0 |
| 5 | Install and test on the GrapheneOS phone | Owner | The phone | $0 |
| 6 | Sign in to Xcode with your Apple ID (once) | Owner | The Mac Mini | $0 |
| 7 | Create an APNs key, upload it to Expo | Owner | Browser, Mac Mini | $0 |
| 8 | Connect the partner's iPhone to the Mac | Partner and owner | iPhone, USB cable | $0 |
| 9 | Build, sign and install on the iPhone | Claude, owner clicks | Steps 6 to 8 | $0 |
| 10 | Test on the iPhone | Partner | The iPhone, iOS 18 or later | $0 |
| 11 | Report results | Owner and partner | Both phones | $0 |

No Expo cloud builds are used, so the EAS build quota and queue do not matter. Expo is only used for the
project id and the push service (it holds your FCM and APNs keys).

## Irreversible or visible (checked 2026-12-09)

- Step 9 lets Xcode register, in your Apple developer account: the iPhone, the App IDs for the app and the
  extension, the App Group, and a development certificate and profiles. They are visible there. An App Group
  id cannot be renamed, only deleted and recreated. A registered device still counts toward the 100 device
  limit per year after you remove it.
- Step 7 creates an APNs key. Apple lets you download the `.p8` once. Keep it until the cleanup.
- Step 3 creates a Firebase project. Deleting the project reverses it (Google keeps it for a grace period).
- Everything on Expo (project, token, uploaded keys) can be deleted from expo.dev.

## Identifiers (decided, nothing to do)

Defined only in `src/identity.js`: iOS bundle id `com.doyled-it.buridan.smoke`, extension
`com.doyled-it.buridan.smoke.ShareExtension`, App Group `group.com.doyled-it.buridan.smoke`, keychain group
`BT49H68QB4.com.doyled-it.buridan.smoke.shared`, Android package `com.doyledit.buridan.smoke` (Android forbids
hyphens), Team ID `BT49H68QB4`.

Hyphens: Apple documents hyphens for bundle ids (CFBundleIdentifier). For App Group ids it documents only the
format `group.<group name>`, and for keychain groups only "reverse DNS", with no character rule (Apple
developer documentation, read 2026-12-09). Public apps ship hyphenated App Groups and Xcode accepts the ids in
a simulator build, but only Apple's portal can confirm. Step 9 is that confirmation: if Xcode reports the App
Group id as invalid, stop and tell the lead. The replacement ids are `group.com.doyledit.buridan.smoke` and
`BT49H68QB4.com.doyledit.buridan.smoke.shared`.

## Step 1. Expo account and access token (owner, browser)

1. Sign up or sign in at https://expo.dev/signup. Note the username.
2. Create a token at https://expo.dev/settings/access-tokens, name it `buridan-smoke`.
3. Give it to the lead through the secure credential form. Never in chat or a file.

## Step 2. Create the Expo project (Claude)

Claude runs `eas init` from `spikes/smoke-build` as one `env -i HOME=<scratch>` command with the token. The
config is dynamic, so eas-cli creates the project, then errors because it cannot write the id back (read from
the eas-cli 28.2.0 source, not yet run). That error is expected. Claude then sets `EAS_PROJECT_ID` for the
builds. The app shows "EAS project id is not set" until it is.

## Step 3. Android push credentials (owner, browser)

Source: docs.expo.dev/push-notifications/fcm-credentials (read 2026-12-09).

1. https://console.firebase.google.com, Add project (analytics off, Spark plan).
2. Add app, Android, package name exactly `com.doyledit.buridan.smoke` (no hyphens). Download
   `google-services.json` and save it on the Mac Mini as `spikes/smoke-build/.scratch/google-services.json`
   (that folder is git-ignored).
3. Project settings, Service accounts, Generate new private key. Keep the JSON file.
4. Upload that key to Expo yourself: expo.dev, the project, Credentials, Android, application identifier
   `com.doyledit.buridan.smoke`, FCM V1 service account key, upload. Then delete the key file from the Mac.

## Step 4. Build the Android APK (Claude)

On the Mac Mini: `expo prebuild`, then `./gradlew assembleRelease` with JDK 17 and the existing Android SDK, in
a scratch copy. It takes about 7 minutes and is already proven. The release APK embeds the JavaScript and is
signed with Expo's debug keystore, which is fine for a sideloaded test.

## Step 5. Install and test on the GrapheneOS phone (owner)

1. In the GrapheneOS App Store install "Google Play services" (sandboxed Google Play), in the same user
   profile as the smoke app. Give it a battery optimization exception (grapheneos.org/usage, read 2026-12-09).
2. Install the APK. The lead will ask which route you prefer. USB: `adb install` from the Mac Mini, which needs
   developer options and USB debugging on the phone (turn them off afterwards). Or a download link served on
   your home network from the Mac Mini, which needs your browser allowed to install unknown apps (turn that off
   afterwards).
3. Open "Buridan Smoke", tap **Reset results**, allow notifications. Push token and Secret store show PASS.
4. Give the token (under "Push token", Copy token) to the lead. Claude sends the push. With the app open, Push
   arrived turns PASS. Then close the app fully, have Claude send another, and tap it: PASS again.
5. From a browser, Share text or a link to "Buridan Smoke". A "Saved to Buridan" toast shows and you stay in the
   browser. Open Buridan Smoke: "Saved from share sheet, imported by app" turns PASS.

## Step 6. Sign in to Xcode (owner, at the Mac Mini, once)

Xcode, Settings, Apple Accounts, +, sign in with the Apple ID of the developer team `BT49H68QB4` (password and
2FA code by hand). If developer.apple.com shows updated agreements, accept them there; Xcode cannot sign until
you do.

## Step 7. Create an APNs key and upload it to Expo (owner)

iPhone push through the Expo push service needs an APNs key in your Expo account.

1. developer.apple.com/account, Certificates, Identifiers & Profiles, Keys, +, name `buridan-smoke-apns`, tick
   Apple Push Notifications service (APNs), Continue, Register, Download (once). Note the Key ID.
2. On the Mac Mini in `spikes/smoke-build`: `npx eas-cli login`, then `npx eas-cli credentials`, choose iOS,
   then Push Notifications, then upload your own key (the `.p8`, the Key ID and Team ID `BT49H68QB4`). The lead
   will give the exact prompts when you reach this step.

Open point for the lead: a development-signed build gets sandbox APNs tokens, and whether Expo's service
routes those to the sandbox gateway was not found in its docs. If iPhone push stays silent while Android
works, the fallback is a direct APNs send with the same `.p8` (a small script and a device-token row in the
app, no Expo).

## Step 8. Connect the partner's iPhone (partner and owner, at the Mac Mini)

iOS 18 or later. The phone must be with the Mac Mini for about 30 minutes.

1. Plug the iPhone into the Mac Mini, unlock it, tap Trust, enter the passcode.
2. On the iPhone: Settings, Privacy & Security, Developer Mode, turn on, Restart, then after the restart
   unlock and tap Turn On. The switch only appears once the phone has been connected to a Mac with Xcode.
3. Tell the lead the phone is connected.

## Step 9. Build, sign and install (Claude, with you at the Mac)

After the lead has your go-ahead, Claude runs `expo prebuild` with `EAS_PROJECT_ID`, then `xcodebuild
-allowProvisioningUpdates` for the connected iPhone with development signing for team `BT49H68QB4`, then
`xcrun devicectl device install app` and launch. Your part:

1. A macOS dialog may ask for your Mac login password so `codesign` can use the new certificate. Enter it and
   choose Always Allow.
2. Afterwards check developer.apple.com, Identifiers: the app and the extension App IDs exist with App Groups
   and Push Notifications enabled, and the App Group `group.com.doyled-it.buridan.smoke` exists.
3. If it fails on the App Group or the iPhone registration, send the lead the last lines of the error.

## Step 10. Test on the iPhone (partner)

1. First launch only: Settings, General, VPN & Device Management, tap the developer app, Trust.
2. Open "Buridan Smoke", tap **Reset results**, allow notifications. Push token and Secret store show PASS.
3. Give the token to the lead; Claude sends the push. Push arrived turns PASS (also after tapping it from a
   closed app).
4. In Safari open any page, tap the `...` menu, Share, choose **Buridan Smoke** (under More if it is not in
   the row). A sheet shows the page title and a Save button. Tap Save. The sheet closes and Safari stays in
   front.
5. Open Buridan Smoke: "Saved from share sheet, imported by app", "Extension wrote to shared container" and
   "Extension read shared keychain item" turn PASS. A FAIL row has a detail line; keychain numbers are Apple
   OSStatus codes (-34018 entitlement missing, -25300 item not found).

## What the phones still have to prove

| Check | Why the Mac cannot show it |
| --- | --- |
| Push reaches the iPhone through Expo and APNs | The simulator push skips Apple's servers and your keys |
| Push reaches the GrapheneOS phone through FCM | Needs sandboxed Google Play and your Firebase keys |
| Push while the app is in the background or closed | Only the foreground path was run on the Mac |
| Keychain group and App Group on a signed build | The simulator build is ad hoc signed, so Apple never checked the ids |
| Share sheet on a real iPhone, Android share sheet on GrapheneOS | Different OS builds and share UIs |

## Step 11. Report back

Read the rows aloud top to bottom with the Build information block, or send a screenshot. Tell the lead which
checks passed on which phone. For any FAIL read its detail line.

## Cleanup when the smoke build is thrown away

Delete the Expo project and revoke the token (expo.dev), delete the Firebase project and the service account
key, revoke the APNs key and remove the App IDs, App Group and the iPhone from the Apple account, delete
`.scratch/google-services.json` and the `.p8`, and uninstall the app from both phones.
