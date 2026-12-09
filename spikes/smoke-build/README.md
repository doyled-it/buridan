# Buridan smoke build (throwaway)

A disposable Expo development build that proves, on the two real phones, the three native features that
the design (docs/superpowers/specs/2026-12-09-buridan-design.md, section 10, stage 0) depends on:

1. A push notification arrives on the GrapheneOS phone and on the iPhone (Expo push service).
2. On iPhone, a Share extension writes shared text or a link into shared app-group storage, and the main
   app reads it back. On Android, the same app is a share target for text.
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
| `eas.json` | `development` and `preview` profiles, no credentials |
| `OWNER-CHECKLIST.md` | What only the owner or partner can do, in order |

`src/identity.js` and the plugin files are plain CommonJS with JSDoc types on purpose. Expo loads
`app.config.ts` and config plugins in Node, which cannot `require` sibling `.ts` files (found by trying: the
prebuild failed with "Cannot find module './src/identity'"). TypeScript still checks them (`checkJs`).

## Identifiers

The iOS bundle id `com.doyled-it.buridan.smoke` and the Android package `com.doyledit.buridan.smoke` are
defined in `src/identity.js` only. They differ because Android forbids hyphens. The App Group
(`group.com.doyled-it.buridan.smoke`), extension id and keychain group derive from the iOS id. Apple documents
hyphens in bundle ids; for App Group ids and keychain group suffixes I found no written rule (UNVERIFIED until
the first iOS build). The Firebase Android app must use the Android package.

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
| Share received by app | `useIncomingShare()` from `expo-sharing` returns the payload. On iOS the extension stored it in `UserDefaults(suiteName: appGroup)` and the library reads it from there. On Android it comes from the `ACTION_SEND` intent (an in-process hand-off, not storage). |
| Extension wrote to shared container (iOS) | The patched extension writes `buridan-extension-probe.json` into the app group container. The app finds the container with `Paths.appleSharedContainers` (expo-file-system) and reads the file. |
| Extension read shared keychain item (iOS) | The same probe file records the extension's `SecItemCopyMatching` result for the item the app wrote (service `buridan-smoke:no-auth`). PASS needs status 0 and the identical value. The file also records a second query without a group, which helps diagnose a failure. |

Reset results deletes the extension's probe file, clears shared payloads and the launch tap, and re-writes the secret. This is needed after installing a new build over an old one, because app-group storage survives it. A probe file written before the build was made (`extra.builtAt`) is shown as WAITING, never PASS.

The top banner is ALL CHECKS PASS only when every row is PASS. Rows start as WAITING. The bottom of the screen
lists app version and build, Expo SDK, platform and OS version, device model, application id, team id,
app group, the groups the app can actually reach (from its entitlements), extension id and keychain group.

## Reading the result aloud

Android (owner): open the app and tap Reset results. Expect PASS on Push token and Secret store straight away. Run
`node scripts/send-push.mjs "<token>"` from any computer; the row Push arrived turns PASS. Then share any text
or link from another app to "Buridan Smoke"; Share received turns PASS. Read the rows top to bottom.

iPhone (partner, iOS 18 or later): open the app, tap Reset results and allow notifications. Expect PASS on Push token and Secret store.
Receive a push. Then in Safari tap Share, choose "Buridan Smoke" (the extension display name; it may be under "More"); the app opens by
itself. Expect PASS on Share received, Extension wrote to shared container and Extension read shared keychain
item. If a row says FAIL, read its detail line; keychain status numbers are Apple OSStatus codes
(-34018 means the entitlement is missing, -25300 means the item was not found).

## Share route comparison

Verified by reading the installed packages and npm metadata on 2026-12-09.

| Option | Version, support | Maintenance | What it does | Verdict |
| --- | --- | --- | --- | --- |
| `expo-sharing` plugin (first party) | 58.0.24, same SDK line, MIT | Released 2026-12-02 with the SDK | Adds a Swift `SLComposeServiceViewController` extension target, app group entitlement, `activationRule`, Android intent filters. The extension saves the payload to app-group `UserDefaults`, then opens the main app through the URL scheme. JS reads with `getSharedPayloads()` / `useIncomingShare()`. | CHOSEN: least risk, no extra dependency, same vendor as the SDK |
| `expo-share-intent` | 9.0.0, `expo: ^58`, MIT | Released 2026-10-21 | Community plugin with the same open-the-app model | Fallback if expo-sharing fails |
| `expo-share-extension` | 5.0.6, README lists SDK 54 as the newest | Last release 2026-02-23 (beta 6.0.0 the same day) | Extension with its own React Native UI, can save without opening the app | Rejected: ten months old and not stated for SDK 58. Revisit only if the final UX needs an in-extension UI |
| Hand-written native extension through a config plugin | n/a | Ours | Full control | Not needed unless the above fail |

The docs call the expo-sharing receive feature experimental. Its extension opens the main app with a
responder-chain `UIApplication.open` call, which the template itself describes as discouraged by Apple that
others have shipped. This is a store-review risk for later, not a risk for this spike.

Quirks found in the source (so nobody is surprised later): the docs say the default extension bundle id is
`<app>.ShareExtension` but the code default is `<app>.expo-sharing-extension`, so `app.config.ts` sets it
explicitly; the extension deployment target is hardcoded to 16.4 (the local plugin raises it to 18.0); the
extension target is always named `expo-sharing-extension`; the generated `SEND_MULTIPLE` Android filter has no
MIME type.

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
npm test               node:test, 15 tests                           15 pass, 0 fail
npx expo-doctor        20/20 checks passed
npx expo export --platform ios --platform android    both bundles built (696 modules each)
npm run prebuild:scratch && npm run verify:prebuild  all PASS (default ids, no google-services)
BURIDAN_BUNDLE_ID=app.example.couple BURIDAN_ANDROID_PACKAGE=app.example.couple GOOGLE_SERVICES_JSON=<file> ...
  prebuild and verify:prebuild --expect-google-services      all PASS, google-services plugin applied
```

`verify:prebuild` asserts: app and extension both carry the app group and keychain group entitlements; the
extension Info.plist has the share-services point, text and URL activation rule, app group id and keychain
group key; the Swift probe is patched in; the Xcode project has an `app-extension` target with bundle id
`<app>.ShareExtension`, deployment target 18.0 on app and extension, the extension embedded in the app and its
own entitlements file; the Android manifest has the `SEND` `text/plain` intent filter and the default
notification channel meta-data; the google-services Gradle plugin is applied only when the file exists.

## Unverified (needs a real EAS build or a phone)

- Any EAS cloud build. Swift was never compiled (no Xcode here), including the patched probe and the
  expo-sharing template under `SWIFT_VERSION 5.0`.
- That `$(AppIdentifierPrefix)` expands inside the extension Info.plist.
- That the eas-cli init flow behaves as read from its source (the project is created, then the dynamic-config
  warning and error appear). It was not run against an account.
- That EAS credential setup accepts the extension's entitlements declaration, including the keychain entry,
  and registers the App Group (needs an interactive Apple ID login, see the checklist).
- That `aps-environment: development` is right for an ad hoc signed build. The plugin default is used; set
  `APS_ENVIRONMENT=production` if iPhone push is silent, then rebuild.
- That the share sheet shows the extension, that the app opens after sharing, and that the keychain read works.
- That FCM push reaches the GrapheneOS phone (sandboxed Google Play, see checklist).
- That an EAS file variable path is visible when `app.config.ts` is evaluated (the `existsSync` guard is the
  reason the config never fails without the file).
- Local-only: the app UI was never run on a device or simulator; only type checks and a Metro bundle ran.

## What the build proves and what it does not

A full PASS proves, for this plugin route (`expo-sharing` on Expo SDK 58, EAS Build, ad hoc signing):

- push through the Expo push service reaches both phones, including FCM on GrapheneOS with sandboxed Google Play;
- a Share extension can hand text and URLs to the app through app-group storage;
- an item in a keychain access group is readable from both the app and a share extension target;
- the same secret-store API works on Android.

It does NOT prove:

- the final share UX. This extension has no UI of its own and opens the app; spec 7.2 wants an idea to be
  saved immediately. An in-extension save (sealing and writing an idea without opening the app) is a
  different design and might need `expo-share-extension` or a native extension;
- that the route survives App Store review, TestFlight or iOS point releases (the open-the-app call is
  discouraged by Apple);
- anything about real-world sources (Google Maps, Instagram and others share different payload shapes);
- reliability of push over days (Doze, battery limits, iOS delivery delays), quiet hours, or push budgets;
- crypto, sync, relay or widget behaviour (the widget has its own spike);
- store builds (this uses ad hoc and APK signing), 90-day TestFlight expiry, or release signing;
- that the keychain survives device restore or backup, or what happens when the access group changes.

## Throwing it away

1. Delete the folder: `git rm -r spikes/smoke-build` in a commit.
2. Delete the Expo project at expo.dev (Project settings, Delete project), which also removes the uploaded
   credentials. Revoke the access token at expo.dev/settings/access-tokens.
3. Delete the Firebase project (Firebase console, Project settings, Delete project) and its service account key.
4. In the Apple Developer account, remove the App IDs for the smoke bundle id and extension, the App Group
   and the registered devices if they are no longer wanted. Revoke the push key if it is unused.
5. Uninstall the app from both phones.
