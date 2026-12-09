# Owner checklist for the smoke build

Only things the owner (or the partner) can do or provide. Ordered cheapest first. Facts were checked against
current docs on 2026-12-09; the date next to each is the date the page was read.

## Rules for every step

- Secrets never go in chat and are never committed. The only secret that ever reaches Claude is the Expo access
  token, and it goes through the lead's secure credential form. The Firebase service account key,
  `google-services.json` and your Apple ID login stay with you: you upload or type them yourself.
- Use the `preview` build profile for this test. It embeds the JavaScript, so the app opens straight to the
  check screen. A `development` build opens the dev launcher and needs a running Metro server, which a
  phone-only test does not have. (If you want to iterate on the screen, use `development` later; its
  environment variables must then be set under the `development` environment too.)

## At a glance

| # | Step | Who | Needs | Cost | Gives back |
| --- | --- | --- | --- | --- | --- |
| 0 | Choose the bundle id and find the Apple Team ID | Owner | Browser | $0 | Two short strings (not secret) |
| 1 | Expo account and access token | Owner | Browser | $0 | Access token (secure form) |
| 2 | Link the project, set variables | Claude | The token | $0 | Nothing |
| 3 | Firebase project, FCM key, `google-services.json` | Owner | Browser, Google account | $0 | Nothing (you upload both) |
| 4 | First Android build | Claude (or owner) | Steps 1 to 3 | $0, 1 of 15 free Android builds | Nothing |
| 5 | Install on the GrapheneOS phone, Android checks | Owner | The phone | $0 | Screen result |
| 6 | Register the partner's iPhone | Partner | iPhone Safari | $0 | Nothing |
| 7 | First iOS build (interactive Apple login) | Owner | Own computer, Node, Apple ID | $0 plus the Apple Developer account you already pay | Nothing |
| 8 | Install on the iPhone, iOS checks | Partner | The iPhone | $0 | Screen result |
| 9 | Report results | Owner and partner | Both phones | $0 | PASS or FAIL rows |

## Costs, limits and irreversibility (checked 2026-12-09)

- Expo (EAS) Free plan: $0 per month; "15 Android and 15 iOS builds", low-priority queue, updates to 1K monthly
  users (expo.dev/pricing). Free accounts cannot incur overage charges (docs.expo.dev billing/plans). Expect
  queue waits of unknown length on the low-priority queue. The earlier research note
  (docs/research/05-tech-stack.md) records a 45-minute build timeout; not re-verified here. Plan for 1 or 2
  builds per platform, so well inside the limits.
- Firebase: no billing needed for Cloud Messaging; the Spark (no-card) plan is enough.
- Apple Developer Program: USD 99 a year, which you already pay (per docs/research/05-tech-stack.md; confirm on
  your account). Ad hoc distribution allows at most 100 iPhones a year per account, and a device you disable
  still counts against that limit (docs.expo.dev build/internal-distribution).
- Outward-facing and hard to undo:
  - Registering the bundle id, the extension id and the App Group with Apple: visible in your developer
    account. An App Group id cannot be renamed, only deleted and recreated.
  - Registering the iPhone UDID: visible in your account, and a removed device still counts toward the 100.
  - Creating a Firebase project and an Android app with the package name: reversible by deleting the project
    (Google keeps it for a grace period).
  - The bundle id itself: choose it once (step 0).
- Everything else (Expo project, token, env variables, builds) can be deleted from expo.dev.

## Step 0. Choose the identifiers (owner, 5 minutes)

1. Pick the bundle id for the smoke build, a reverse domain you control. The placeholder is
   `com.example.buridan.smoke`. It will almost certainly be rejected or collide when registered with Apple (it
   belongs to nobody), so a real one is needed before step 3. Recommendation: use your real final prefix plus
   `.smoke`, for example `<your.reversed.domain>.buridan.smoke`, so the final app id stays unused. Tell the lead.
2. Find your Apple Team ID: developer.apple.com/account, Membership details, "Team ID" (10 characters). Not a
   secret. Tell the lead.

Unblocks: the identifiers are baked into every build and cannot be changed without new App IDs.

## Step 1. Expo account and access token (owner, browser, free)

1. Sign up at https://expo.dev/signup (or sign in). Note the username.
2. Create a personal access token at https://expo.dev/settings/access-tokens ("Create token"). Name it
   `buridan-smoke`.
3. Give the token to the lead through the secure credential form. Never in chat, never in a file.

Unblocks: Claude can link the project, set variables and start builds with `EXPO_TOKEN` (docs/research/05
describes non-interactive auth by `EXPO_TOKEN`).
Cleanup: revoke the token on the same page when done.

## Step 2. Link the project and set variables (Claude, once it has the token)

Claude runs, inside `spikes/smoke-build`:

```
npm install
npx eas-cli init                       # creates the project; prints the project id
npx eas-cli env:set preview --name BURIDAN_BUNDLE_ID --value <id from step 0> --visibility plaintext --non-interactive
npx eas-cli env:set preview --name APPLE_TEAM_ID     --value <team id>       --visibility plaintext --non-interactive
npx eas-cli env:set preview --name EAS_PROJECT_ID    --value <project id>    --visibility plaintext --non-interactive
```

`eas init` cannot edit a dynamic `app.config.ts`, so the project id is passed as `EAS_PROJECT_ID` instead. The
`preview` profile in `eas.json` selects the `preview` environment. The command syntax was read from
`eas --help` (eas-cli 28.2.0, 2026-12-09), not run against an account.

Cost: $0. Unblocks: every build.

## Step 3. Android push credentials (owner, browser, free)

Source: docs.expo.dev/push-notifications/fcm-credentials and push-notifications-setup (read 2026-12-09). Expo
sends Android push through FCM v1, which needs a Google service account key; the app itself needs
`google-services.json`.

1. Go to https://console.firebase.google.com, Add project (analytics can stay off), stay on the Spark plan.
2. In the project, Add app, Android. The Android package name must be exactly the bundle id from step 0
   (the Android package defaults to the same string). Download `google-services.json`.
3. Project settings, Service accounts, "Generate new private key", confirm, keep the JSON file safe.
4. Upload the service account key to Expo yourself: expo.dev, the project, Credentials, Android, the
   application identifier, Service credentials, FCM V1 service account key, Add a service account key, upload.
   (The CLI route is `eas credentials`, Android, Google Service Account, Manage your Google Service Account
   Key for Push Notifications (FCM V1).)
5. Upload `google-services.json` as an EAS file variable: expo.dev, the project, Environment variables, create
   `GOOGLE_SERVICES_JSON`, type File, visibility Sensitive, environment `preview` (and `development` if used).
   The app config reads its path from that variable and only applies the Google Services Gradle plugin when
   the file exists. Do not use visibility Secret: secret values are not readable when the CLI resolves the app
   config (docs.expo.dev eas/environment-variables). Never commit either file; both are git-ignored.
6. If push registration fails with a 403 about the Firebase Installations API, check the API key
   restrictions as described on the FCM credentials page.

Neither file needs to be sent to anyone. Unblocks: Android push and the Android build.

## Step 4. First Android build (Claude, or you)

```
npx eas-cli build --platform android --profile preview --non-interactive
```

`preview` is `distribution: internal` with an APK output, signed with an EAS-generated keystore. Whether a
non-interactive first build may create that keystore is unverified; if it asks, run the same command without
`--non-interactive` on your computer once. Cost: 1 of 15 free Android builds.
The build page on expo.dev gives an install link and a QR code for the APK.

## Step 5. Install and test on the GrapheneOS phone (owner, the phone)

1. Install sandboxed Google Play, which FCM needs: open the GrapheneOS App Store, choose "Google Play
   services", install. It installs Google Play services and the Play Store together. Install it in the SAME
   user profile as the smoke app, because only apps in that profile can use it (grapheneos.org/usage,
   Sandboxed Google Play, read 2026-12-09).
2. Give Google Play services a battery optimization exception so push works in the background (same page).
3. Open the build page link on the phone, download the APK, allow your browser or file manager to install
   unknown apps when asked, install, then turn that permission off again.
4. Open "Buridan Smoke", allow notifications. Expect Push token and Secret store to show PASS.
5. Tap Copy token. On your computer run `node scripts/send-push.mjs "<token>"` (no credentials needed). The
   row Push arrived turns PASS. Repeat once with the app closed to see the notification arrive in the shade.
6. From a browser or any app, Share text or a link to "Buridan Smoke". Share received turns PASS.

Needs your phone; Claude cannot do this. Unblocks: the Android half of stage 0.

## Step 6. Register the partner's iPhone (partner, iPhone Safari)

Source: docs.expo.dev build/internal-distribution and tutorial/eas/internal-distribution-builds (read
2026-12-09). Cheapest iPhone route is ad hoc: no App Store Connect record, no review, no TestFlight wait.
TestFlight internal testing (spec 8.10) is the route for stage 1 and later, not for this test.

1. On the owner's computer: `npx eas-cli device:create`, choose the website/QR option. It prints a URL and a QR.
2. The partner opens it in Safari on the iPhone, taps Download Profile, allows it, then installs it in
   Settings (Profile Downloaded). That sends the iPhone's UDID to your Expo account. It does not yet touch Apple.
3. Check on the owner's computer: `npx eas-cli device:list` should list the iPhone.

A new or recently renewed Apple Developer membership may not be able to install on a just registered device
until the first build includes it; if so wait and rebuild (docs, 2026-12-09). Cost: $0.

## Step 7. First iOS build (owner's computer, interactive, once)

Generating iOS credentials needs a login to your Apple Developer account, and registering the App Group needs
Apple's cookie login too, because the App Store Connect API key cannot do those operations (docs.expo.dev
build-reference/ios-capabilities and app-signing/managed-credentials, read 2026-12-09). So this one run cannot
be done by Claude from a container. An App Store Connect API key is only needed later, to automate repeat
builds, and is not part of this checklist.

On your computer (any OS, Node 20 or newer):

```
cd spikes/smoke-build
npm install
export BURIDAN_BUNDLE_ID=<id from step 0> APPLE_TEAM_ID=<team id> EAS_PROJECT_ID=<project id>
npx eas-cli login                      # or use the Expo token
npx eas-cli build --platform ios --profile preview
```

Answer the prompts: sign in with your Apple ID (and 2FA code), pick the team, accept generation of the
distribution certificate, the ad hoc provisioning profile for the app and the share extension, and the Push
Notifications key (an APNs key managed by EAS), choose the registered iPhone, and accept enabling the App
Group and Push capabilities for the app and App Group for the extension. Keychain Sharing is not on EAS's
capability list and needs no switch. Afterwards, open developer.apple.com/account, Identifiers, and check that
both IDs exist with App Groups enabled. If capability sync fails, create the App Group `group.<bundle id>`
manually under Identifiers, App Groups, enable it on both App IDs, and re-run the build (EXPO_DEBUG=1 gives
detail; EXPO_NO_CAPABILITY_SYNC=1 turns sync off).

Cost: 1 of 15 free iOS builds, $0 beyond your Apple account. Likely retries: the first build after registering a
device, and capability sync. Unblocks: everything iOS.

## Step 8. Install and test on the iPhone (partner)

1. On the build page (expo.dev, the build, Install), open the link in Safari on the iPhone and confirm the
   install prompt.
2. Settings, Privacy & Security, Developer Mode, turn it on and restart when asked (iOS 16 and later asks for this
   for development-signed apps; Apple's article read 2026-12-09, exact menu names from memory of the iOS
   release, adjust if different).
3. Open "Buridan Smoke", allow notifications. Expect Push token and Secret store PASS.
4. The owner runs `node scripts/send-push.mjs "<token>"` with the iPhone's token (Copy token, then paste it in
   a message to the owner; a push token is not a credential but should not be posted publicly).
   Push arrived turns PASS.
5. In Safari open any page, Share, scroll to "More" or the app row, choose "Buridan Smoke". The app opens.
   Expect PASS on Share received, Extension wrote to shared container and Extension read shared keychain item.

## Step 9. Report back

Each person reads the rows aloud, top to bottom, with the Build information block (app version, SDK, platform,
group ids), or sends a screenshot. For any FAIL, read its detail line. Report to the lead which of the
checks passed on which phone. Claude can then diagnose from the detail text, change the plugin, and ask for a
rebuild (each costs one free build).

## Who needs which device

| Step | Owner's computer | Owner's phone | Partner's iPhone | Claude (with token) |
| --- | --- | --- | --- | --- |
| 0, 1, 3 | browser | | | |
| 2, 4 | | | | yes |
| 5 | runs send-push | yes | | |
| 6 | `eas device:create` | | Safari | |
| 7 | yes (Apple login) | | | |
| 8 | runs send-push | | yes | |
