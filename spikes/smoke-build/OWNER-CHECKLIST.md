# Owner checklist for the smoke build

Only things the owner (or the partner) can do or provide, in order. Builds happen on the Mac Mini
(Xcode and the Android SDK are installed there), not in the Expo cloud. Facts were checked on 2026-12-09.

## Rules for every step

- Secrets never go in chat and are never committed. The Expo access token goes through the lead's secure
  credential form only. The Firebase service account key, `google-services.json`, the Apple `.p8` push key
  and your Apple ID login stay with you: you type or upload them yourself. Claude never reads or prints them.
- Claude does not download or install anything outside the repo and its scratch folder without asking the lead
  first (SDK components, simulator runtimes, tools).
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

| # | Step | Who | Partner's iPhone in hand? | Cost |
| --- | --- | --- | --- | --- |
| 1 | Expo account and access token | Owner | No | $0 |
| 2 | Create the Expo project, set the project id | Claude | No | $0 |
| 3 | Firebase project, `google-services.json`, FCM key into Expo | Owner | No | $0 |
| 4 | Build the Android APK on the Mac | Claude | No | $0 |
| 5 | Install and test on the GrapheneOS phone | Owner | No | $0 |
| 6 | Sign in to Xcode with your Apple ID (once) | Owner, at the Mac Mini | No | $0 |
| 7 | Create an APNs key, upload it to Expo | Owner | No | $0 |
| 8 | Connect the partner's iPhone to the Mac | Partner and owner | **Yes, plugged in** | $0 |
| 9 | Build, sign and install on the iPhone | Claude, owner clicks | **Yes, plugged in** | $0 |
| 10 | Test on the iPhone | Partner | **Yes, in her hands** | $0 |
| 11 | Report results | Owner and partner | No | $0 |

Step 5b is an optional extra way to get the APK onto the phone. Steps 1 to 7 need no iPhone, so they can all
happen before she moves in (end of December). Steps 8 to 10 need her phone physically at the Mac Mini, about 30
minutes. If she cannot be there, use "Fallback: iPhone without
the Mac Mini" near the end instead of steps 8 to 10.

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

Defined only in `src/identity.js`, no hyphen anywhere, iOS and Android the same (owner decision 2026-12-09):
bundle id and Android package `com.doyledit.buridan.smoke`, extension `com.doyledit.buridan.smoke.ShareExtension`,
App Group `group.com.doyledit.buridan.smoke`, keychain group `BT49H68QB4.com.doyledit.buridan.smoke.shared`,
Team ID `BT49H68QB4`. Apple documents no character rule for App Group and keychain group ids (developer
documentation, read 2026-12-09), which is why hyphens were dropped. Step 9 is still the first time Apple's
portal sees these ids: if Xcode reports one as invalid, stop and tell the lead.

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
   The Expo web wizard asks for an upload keystore before it accepts a new Android identifier, and this spike
   has none. Claude creates the Android app credentials record for the identifier first, through the Expo
   GraphQL API (`createAndroidAppCredentials` with an empty input, using the access token from step 2). After
   that the page lists the identifier and the FCM V1 key upload works without a keystore. Ask the lead to do
   this before you open the page. Done 2026-12-12.

## Step 4. Build the Android APK (Claude)

`GOOGLE_SERVICES_JSON=<path> scripts/android-build.sh` on the Mac Mini: expo prebuild and
`./gradlew assembleRelease` with JDK 17 and the Android SDK that is already installed, in a scratch copy, with
Gradle's SDK auto-download switched off (a missing SDK component fails the build, nothing is installed behind
your back). It takes about 7 minutes. The release APK embeds the JavaScript and is signed with Expo's debug
keystore, which is fine for a sideloaded test. The APK has a fresh debug signature per prebuild, so install a
newer build over an older one only after uninstalling the old one.

## Step 5. Install and test on the GrapheneOS phone (owner)

1. In the GrapheneOS App Store install "Google Play services" (sandboxed Google Play), in the same user
   profile as the smoke app. Give it a battery optimization exception (grapheneos.org/usage, read 2026-12-09).
2. Install the APK (it is `.scratch/android/buridan-smoke.apk` after `scripts/android-build.sh`). Pick the
   route that fits where you are:
   - **At the desk (USB):** developer options and USB debugging on the phone (turn them off afterwards), plug it
     in, approve the prompt, then Claude runs `adb install -r` from the Mac Mini.
   - **At home, away from the desk (home network):** Claude runs `node scripts/serve-apk.mjs`. It prints one
     random `http://<Mac Mini address>:<port>/...` link and stops after the first download or 30 minutes.
     Open it in the phone's browser on the same Wi-Fi, download, install. Your browser must be allowed to
     install unknown apps (turn that off afterwards). Only people on your Wi-Fi who get the link in that window
     can fetch the file.
   - **Away from home:** the draft-release APK from GitHub, see "Step 5b" below.
3. Open "Buridan Smoke", tap **Reset results**, allow notifications. Push token and Secret store show PASS.
4. Give the token (under "Push token", Copy token) to the lead. Claude sends the push. With the app open, Push
   arrived turns PASS. Then close the app fully, have Claude send another, and tap it: PASS again.
5. From a browser, Share text or a link to "Buridan Smoke". A "Saved to Buridan" toast shows and you stay in the
   browser. Open Buridan Smoke: "Saved from share sheet, imported by app" turns PASS.

## Step 5b. APK from GitHub when away from home (owner, GitHub site)

The workflow `.github/workflows/android-smoke.yml` builds the same APK on a GitHub runner and attaches it to a
**draft release**. Drafts are visible only to people with write access to the repo, so no one else can fetch
the APK, and nothing is published or tagged. It runs only when you start it. Claude does not create the
secret, the variable or the release, and does not start the workflow.

One-time setup (at the Mac Mini or any computer, GitHub website; the secrets page is not in the mobile app):

1. On the Mac Mini, copy the base64 of the Firebase file straight to the clipboard, without printing it:
   `base64 -i spikes/smoke-build/.scratch/google-services.json | pbcopy`
2. github.com/doyled-it/buridan, Settings, Secrets and variables, Actions, Secrets, New repository secret.
   Name `GOOGLE_SERVICES_JSON_B64`, paste, save. Then clear the clipboard.
3. Same page, Variables, New repository variable. Name `EAS_PROJECT_ID`, value the Expo project id from step 2
   (a UUID, not a secret). If either is missing the workflow stops at its first step and names the missing one;
   it never builds an APK without push credentials.
4. GitHub lists a manually started workflow only once its file is on the default branch (`main`). Until that
   is merged the Actions tab will not show "Android smoke APK"; the lead says when it is.

Each time you want a build:

1. github.com/doyled-it/buridan, Actions, "Android smoke APK", Run workflow, "Use workflow from" `feat/smoke-build`
   (the branch that holds the spike), Run workflow. It takes roughly 10 to 20 minutes (not yet measured).
2. When it is green: Releases, the draft named `Android smoke APK android-smoke-<n>-<m>`, tap
   `buridan-smoke.apk` to download. Its notes carry the commit and the SHA-256.
3. **Uninstall the existing Buridan Smoke app first** (each build has a different debug signature, so Android
   refuses to update over an older one), then open the downloaded file and install. Your browser or file
   manager must be allowed to install unknown apps; turn that off afterwards.
4. Continue at step 5.3.
5. When the smoke build is thrown away, delete the draft releases and the secret and variable.

What the APK contains: the Firebase client config from `google-services.json` (project id, app id and API key).
That is not a private key, but restrict the API key to the Android app in the Google Cloud console. The
service account key (step 3.4) is never used here.

## Step 6. Sign in to Xcode (owner, at the Mac Mini, once)

Xcode, Settings, Apple Accounts, +, sign in with the Apple ID of the developer team `BT49H68QB4` (password and
2FA code by hand). If developer.apple.com shows updated agreements, accept them there; Xcode cannot sign until
you do.

## Step 7. Create an APNs key and upload it to Expo (owner)

iPhone push through the Expo push service needs an APNs key in your Expo account.

1. developer.apple.com/account, Certificates, Identifiers & Profiles, Keys, +, name `buridan-smoke-apns`, tick
   Apple Push Notifications service (APNs), Continue, Register, Download (once). Note the Key ID.
2. Upload the key on expo.dev: the project, Credentials, iOS, application identifier
   `com.doyledit.buridan.smoke`, Push Notifications, upload the `.p8` with its Key ID and Team ID
   `BT49H68QB4`. Then delete the `.p8` from the Mac. The web page demands signing certificates before it
   accepts a new iOS identifier, which this spike does not have yet. Claude therefore creates the Apple team
   record, the app identifier and the iOS app credentials record first, through the Expo GraphQL API (no
   secrets, using the access token from step 2). Ask the lead to do this before you open the page. Done
   2026-12-12, and Expo confirms the push key is attached to `com.doyledit.buridan.smoke` in
   `@buridan/buridan-smoke`. Signing certificates and the provisioning profile come later from Xcode in step 6.

Expo first (owner decision). A development-signed build gets a sandbox APNs token, and whether Expo's service
routes it to the sandbox gateway is not documented. Only if the Expo push never arrives on the iPhone while
Android works, Claude builds a direct APNs sandbox sender that uses the same `.p8` (a small script and a
device-token row in the app, no Expo).

## Step 8. Connect the partner's iPhone (partner and owner, at the Mac Mini)

iOS 18 or later. **Her phone must be physically at the Mac Mini, plugged in, for about 30 minutes** (steps 8 to
10). She moves in by the end of December; until then use the fallback below.

1. Plug the iPhone into the Mac Mini, unlock it, tap Trust, enter the passcode.
2. On the iPhone: Settings, Privacy & Security, Developer Mode, turn on, Restart, then after the restart
   unlock and tap Turn On. The switch only appears once the phone has been connected to a Mac with Xcode.
3. Tell the lead the phone is connected.

## Step 9. Build, sign and install (Claude, with you at the Mac)

The device build is approved and runs once you have signed in to Xcode (step 6). Claude runs
`EAS_PROJECT_ID=<id> scripts/ios-device-build.sh`: expo prebuild, then `xcodebuild -allowProvisioningUpdates`
for the connected iPhone with development signing for team `BT49H68QB4`, then `xcrun devicectl device install
app` and launch. Xcode may also prepare the iPhone for development the first time it is connected, which can
download device support files; if Xcode asks to, tell the lead before agreeing. Your part:

1. A macOS dialog may ask for your Mac login password so `codesign` can use the new certificate. Enter it and
   choose Always Allow.
2. Afterwards check developer.apple.com, Identifiers: the app and the extension App IDs exist with App Groups
   and Push Notifications enabled, and the App Group `group.com.doyledit.buridan.smoke` exists.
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

## Fallback: iPhone without the Mac Mini (EAS ad hoc build)

Use this when her phone cannot be plugged into the Mac Mini. It uses an Expo cloud build (1 of 15 free iOS
builds per month, low-priority queue) and installs from a link in Safari, so her phone is only needed for the
two short steps marked below. Steps 1 to 3 and 7 still apply; steps 6, 8 and 9 are replaced by these.
Source: docs.expo.dev build/internal-distribution and app-signing/managed-credentials (read 2026-12-09).

1. Owner, at the Mac Mini: `npx eas-cli login`, then `npx eas-cli device:create` and choose the website option.
   It prints a URL and a QR code.
2. **Her phone needed:** she opens the URL in Safari on the iPhone, taps Download Profile, allows it, and
   installs it in Settings (Profile Downloaded). That sends the iPhone's UDID to your Expo account. Then
   `npx eas-cli device:list` on the Mac Mini shows the phone.
3. Owner, at the Mac Mini, once (an interactive Apple ID and 2FA login that Claude cannot do):
   `EAS_PROJECT_ID=<id> npx eas-cli build --platform ios --profile preview`. Pick the team, accept the
   distribution certificate, the ad hoc profiles for the app and the share extension, the push key (use the
   one from step 7), choose her iPhone, and accept enabling App Groups and Push for the app and App Groups
   for the extension. Afterwards check developer.apple.com, Identifiers, for the three ids.
4. **Her phone needed:** from the finished build page on expo.dev, open the install link in Safari on her
   iPhone and confirm. Enable Developer Mode (Settings, Privacy & Security, Developer Mode, turn on, Restart,
   Turn On; it appears only after the install). Then run step 10.

A device registered here also counts toward the 100 devices per year. A newly registered device may not
install until a rebuild includes it.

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

Delete the draft releases, the `GOOGLE_SERVICES_JSON_B64` secret and the `EAS_PROJECT_ID` variable in the GitHub repo
settings. Delete the Expo project and revoke the token (expo.dev), delete the Firebase project and the service
account key, revoke the APNs key and remove the App IDs, App Group and the iPhone from the Apple account, delete
`.scratch/google-services.json` and the `.p8`, and uninstall the app from both phones.
