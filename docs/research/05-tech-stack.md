# 05 Tech stack for the couples app

- Date of research: 2026-12-08
- Author: Claude Code research agent, writing as a staff mobile engineer
- Review status: no second person or agent has reviewed this report yet. Treat it as input to the stack decision, not the decision.
- Method: web searches and direct fetches of official docs, changelogs and pricing pages. Each claim says which version or date I saw. Sources fetched directly are marked [F] in the source list. Sources seen only through search snippets are marked [S]. Section 14 lists what I could not verify. The shared web-search budget ran out near the end, so benchmarks for app size and performance were not researched.

## 1. Bottom line

**Recommendation: React Native through Expo (SDK 58, React Native 0.88), TypeScript, development builds from day one, and EAS Build, Update and Submit.**

The deciding reasons:

1. **It has the best loop without a Mac.** No other stack lets a Linux container and a phone handle all of this: cloud iOS builds, installing ad hoc builds on a registered iPhone through a link, over-the-air JavaScript updates to both phones, and a cloud iOS Simulator that streams to a browser and that Claude Code can drive from the CLI. The cloud simulator is Expo Simulators, generally available since 2026-11-12 on paid plans.
2. **It covers the wanted platform features with first-party modules, written mostly in TypeScript.** Those modules are:
   - native tabs that render Liquid Glass on iOS 26+ (stable in SDK 58)
   - Expo UI SwiftUI and Jetpack Compose components (stable since SDK 56)
   - `expo-widgets`, with iOS stable since SDK 56 and Android added in SDK 58
   - receiving shares through `expo-sharing` (iOS share extension and Android share intent, marked experimental)
   - `expo-app-intents` for Siri, Shortcuts and Spotlight (alpha)
   - push, haptics and universal links
3. **It supports the most data-layer candidates.** Every candidate has a JavaScript SDK except CloudKit (Apple only). Automerge runs on Hermes only through immature workarounds.
4. **AI assistants handle it best.** TypeScript became the most used language on GitHub in August 2025 (Octoverse 2025). New Expo projects include AGENTS.md, CLAUDE.md and `.claude/settings.json` (SDK 56). Official Expo agent skills exist, including `eas-simulator`.

**Runner-up: Flutter 3.50 (stable, 2026-11-11) with Codemagic and Shorebird.** It has excellent headless testing (`flutter test`, golden tests, Patrol) and a consistent renderer. Its Android Material 3 look is strong, and it has official SDKs for Firebase, Supabase, PowerSync and Ditto. It loses on the points that matter most for this owner:

- Liquid Glass and Material 3 Expressive are "work already underway" in the new `cupertino_ui` and `material_ui` packages but not shipped (Flutter blog, 2026-09-09). Cupertino satisfaction fell to 61% in Flutter's Q2 2026 survey.
- Widgets, share extensions and App Intents all need hand-written Swift and Kotlin targets.
- There is no first-party cloud simulator and no equivalent of `eas device:create`.
- It supports fewer of the local-first candidates.

**If the owner has a Mac and accepts two codebases,** native SwiftUI plus Jetpack Compose gives the best look and the fullest feature access. It breaks the "one codebase" requirement and is the worst stack without a Mac.

**Unavoidable cost:**

- **Apple Developer Program, USD 99 a year.** Without a Mac it is the only way to get any build onto an iPhone. It is also required for push (APNs), ad hoc builds, TestFlight and the App Store.
- **Android can be USD 0.** Install the APK directly. Google's free limited-distribution account covers up to 50 devices. The USD 25 Play fee applies only for Play Store publishing or a full developer console account.
- **Everything else can stay on free tiers.** That covers the EAS Free plan, Codemagic's free 500 macOS minutes and the data backends. Expo Simulators is the optional exception (Starter plan, USD 19 a month).

## 2. Versions and status I saw (as of 2026-12-08)

| Item | Version or status seen | Where and when |
|---|---|---|
| Expo SDK | 58, published 2026-10-15, "built for iOS 27", React Native 0.86 to 0.88 | expo.dev/changelog/sdk-58 [F] |
| React Native | 0.88 is latest stable. Docs are maintained for 0.77 to 0.87 | reactnative.dev/versions [F] |
| Expo SDK 57 / 56 / 55 | 2026-06-30 (RN 0.86) / 2026-05-21 (RN 0.85, Hermes V1 default, min iOS 16.4, min Xcode 26.4) / 2026-02-25 (RN 0.83) | Expo changelogs [F]/[S] |
| Expo Router native tabs | Stable in SDK 58 (`expo-router/native-tabs`). Liquid Glass on iOS 26+ | SDK 58 changelog, native tabs docs [F] |
| Expo UI (`@expo/ui`) | SwiftUI and Jetpack Compose APIs stable since SDK 56. Web experimental. Included in Expo Go | SDK 56 changelog, Expo UI docs [F] |
| expo-widgets | iOS stable since SDK 56. Android added in SDK 58 (opt-in `enableAndroid`, maturity label not stated) | SDK 56/58 changelogs, widgets docs [F] |
| Receive shares (`expo-sharing`) | "experimental". iOS Share Extension plus Android share intent through a config plugin | expo-sharing docs, SDK 58 [F] |
| expo-app-intents | Alpha. iOS, tvOS and macOS only. Intents declared in Swift | App Intents docs, SDK 58 [F] |
| Expo Simulators | GA 2026-11-12. Paid plans only. USD 0.10 a minute. 60 included minutes a month on Starter and above until 2027. Two-hour session cap | Expo blog [F] |
| Expo Go | Only the latest SDK. SDK 56 Expo Go was not in the stores. The SDK 58 store release was expected "within a few weeks" of 2026-10-15 | Changelogs [F] |
| Flutter | 3.50.0 (blog 2026-11-11). 3.50.1 hotfix 2026-11-20 per a secondary source. Dart 3.14 per a secondary source | flutter.dev blog [F], release notes page [F] |
| Flutter material_ui / cupertino_ui | 1.0 replicas published August 2026. In-framework libraries formally deprecated in 3.50. Liquid Glass and M3 Expressive "underway" | flutter.dev blogs [F] |
| Compose Multiplatform | 1.13.0 is the top row of the compatibility table (page dated 2026-12-01). iOS stable since 1.8.0 (May 2025). Min iOS 14 | kotlinlang.org [F] |
| Jetpack Compose Material3 | 1.4.0 stable. 1.5.0-rc01 dated 2026-11-04 in a page snapshot. Expo SDK 58 bundles 1.5.0-beta01 | Android release page [S], SDK 58 [F] |
| Capacitor | 8.5 (2026-07-31). Capacitor 8 launched 2025-12-08. Capacitor 9 announced as in progress (2026-05-08) | ionic.io blog [S] |
| React Native Testing Library | v14 (rc 2026-05-07). Async render and fireEvent. Drops React 18 | RNTL migration guide [S] |
| Patrol (Flutter) | 4.x. pub.dev docs list 4.12.0 | pub.dev [S] |
| Maestro CLI | 2.13.0 is latest in the changelog. 2.6.0 dated 2026-05-25 | maestro.dev [S] |
| React governance | React and React Native moved to the React Foundation (Linux Foundation) on 2026-02-24 | react.dev blog [S] |

## 3. Constraints that drive the decision

1. **One codebase for iOS and Android.** This rules native SwiftUI plus Compose out as the primary path. It stays an option only for a Mac owner willing to double the work.
2. **Building from a cloud Linux container and a phone, maybe without a Mac.** Xcode runs only on macOS, so every iOS compile happens in someone's cloud. What separates the stacks is how much of the loop the agent can verify without a Mac: building, installing on both phones, live reload, seeing the screen and shipping fixes.
3. **Platform extensions** (share extension, widgets, App Intents, push, universal links). These are separate native targets on iOS that need App Groups and entitlements. The question for each stack is whether you can author them without opening Xcode.
4. **Native look on iOS 26+ and Android 16+.** Liquid Glass is drawn by system controls. Only stacks that put real UIKit or SwiftUI controls on screen get it for free.
5. **USD 0 running cost if possible.** Fixed costs are covered in section 12.
6. **The developer's main helper is an AI coding agent.** Typed languages with large training corpora, and fast machine-checkable feedback (types, tests, screenshots), matter more than usual.

## 4. Comparison table

Ratings use Strong, Adequate, Weak or Fails, for this app and this developer.

| Criterion | React Native + Expo | Flutter | Compose Multiplatform | Native SwiftUI + Compose | Capacitor | PWA |
|---|---|---|---|---|---|---|
| Current version seen | SDK 58 / RN 0.88 | 3.50 | 1.13.0 | Xcode 27 (iOS 27 SDK), Compose M3 1.4 stable | 8.5 | n/a |
| Language | TypeScript | Dart | Kotlin (plus Swift for the iOS shell) | Swift and Kotlin | TypeScript (web) plus native plugins | TypeScript |
| UI rendering | Real platform views. SwiftUI and Compose through Expo UI | Own renderer (Impeller) | Own renderer (Skia) on iOS, real Compose on Android | Real platform UI | WebView | Browser |
| iOS 26+ Liquid Glass | Strong: native tabs, native stack, Expo UI (SwiftUI), `expo-glass-effect` | Weak: not shipped officially. Community packages use platform views | Weak: needs a SwiftUI shell for tabs and navigation (JetBrains tutorial) | Strong (automatic) | Fails (CSS imitation only) | Fails |
| Android 16 Material 3 Expressive | Adequate: Expo UI Compose (Material3 1.5.0-beta01 in SDK 58). Expressive components not confirmed stable | Adequate: M3 yes. Expressive "underway" in `material_ui` | Strong on Android (real Compose) | Strong | Weak | Weak |
| Share extension / share target | Adequate: `expo-sharing` receive (experimental) or community `expo-share-intent` / `expo-share-extension` | Adequate: `receive_sharing_intent` / `share_handler` plus a native Xcode target | Weak: native targets by hand | Strong | Weak: community plugins plus native code | iOS Fails (no Web Share Target). Android Adequate |
| Home screen widgets | Strong: `expo-widgets`, written in TSX with Expo UI, no native code. iOS stable, Android new | Adequate: `home_widget`, but widget UI is native Swift and Kotlin | Adequate: Glance on Android. iOS needs SwiftUI | Strong | Weak (native code) | Fails |
| Siri / App Intents, Android App Actions | Adequate on iOS: `expo-app-intents` alpha, intents in Swift. Android App Actions not covered | Weak: native code | Weak | Strong | Weak | Fails |
| Push | Strong: `expo-notifications`. Expo Push Service free, 600 per second per project | Strong: firebase_messaging | Adequate | Strong | Strong (plugin) | iOS only when installed to the Home Screen (iOS 16.4+) |
| Universal links / app links | Strong (config: `associatedDomains`, `intentFilters`) | Strong | Adequate | Strong | Adequate | Natural (plain URLs) |
| Haptics | Strong (`expo-haptics`) | Strong (built in) | Adequate | Strong | Strong (`@capacitor/haptics`) | Weak on iOS (not verified) |
| Accessibility | Strong: native controls carry native semantics | Adequate to Strong: Semantics tree on a custom renderer | Adequate on iOS | Strong | Adequate (WebView ARIA) | Adequate |
| Offline storage | expo-sqlite, MMKV, files | sqflite, drift | SQLDelight, Room KMP | SwiftData / SQLite, Room | SQLite plugin, IndexedDB | IndexedDB / OPFS, eviction risk |
| Data-layer SDK coverage (section 6) | Strong: 9 of 11 candidates | Adequate: 4 official (Firebase, Supabase, PowerSync, Ditto) | Weak to Adequate | Adequate: no JS-only libraries | Strong (all JS libraries, Automerge WASM works) | Strong for JS, weak for push and background |
| iOS build without a Mac | Strong: EAS Build (free 15 iOS builds) | Adequate: Codemagic (500 free M2 minutes) | Weak: generic macOS CI only | Fails for daily work | Adequate: Codemagic or Appflow | Not needed |
| Install on a physical iPhone without a Mac | Strong: `eas device:create` registers the phone by URL. Ad hoc build installs from a link | Adequate: TestFlight or manual UDID plus ad hoc | Adequate: TestFlight via CI | Weak | Adequate | Strong (Safari) |
| Cloud iOS simulator for an agent | Strong: Expo Simulators (paid), browser stream, `eas simulator:exec` | Weak (third-party only) | Weak | Weak | Weak | n/a (desktop browser) |
| Over-the-air updates | Strong: EAS Update, 1,000 MAU free | Adequate: Shorebird Hobby, 5,000 patch installs a month free | Fails | Fails | Adequate (third-party live update, pricing not verified) | Strong (deploy) |
| Linux container: types, lint, unit tests, preview | Strong: tsc, ESLint, Jest, RNTL. Web preview is partial (SwiftUI and Compose components do not render on web) | Strong: `flutter analyze`, `flutter test`, golden tests, `flutter build web` | Adequate: Android and JVM tests only. iOS targets need macOS | Kotlin side only | Strong | Strong |
| E2E tooling | Maestro (EAS Workflows on paid plans, or GitHub Actions), Detox | integration_test, Patrol 4.x, Maestro | Compose UI tests, Maestro | XCUITest, Espresso, Maestro | Playwright on web, Appium or Maestro | Playwright |
| AI-assistant fit | Strong: TypeScript, huge corpus, Expo skills and AGENTS.md | Adequate to Strong: typed Dart, official agent plugins and MCP server (3.50), smaller corpus | Adequate: Kotlin good, iOS interop thin | Adequate: big corpus, but SwiftUI cannot compile on Linux, so no feedback | Strong for the web layer | Strong |
| Ecosystem health / long-term risk | Strong: React Foundation (LF), Meta, Expo, Callstack, Software Mansion. Risk: fast SDK churn and dependence on Expo's commercial services | Adequate: Google-led, with over 70% of open PRs from outside Google. Trust in Google 62% in their own survey | Adequate: JetBrains plus Google backs KMP | Strong | Adequate: OutSystems-owned Ionic | Strong standards. Apple support erratic |
| App size / performance (not benchmarked) | Adequate: Hermes V1 runtime adds MBs. Fine for this app | Adequate: engine adds MBs. Smooth rendering | Adequate | Strong | Adequate. WebView start cost | Strong size. Weak background |
| Verdict | **Recommended** | **Runner-up** | Not recommended for iOS-first polish | Choose only with a Mac and two codebases | Not recommended | Prototype or companion only |

## 5. Platform features in detail

### 5.1 React Native + Expo (SDK 58)

- **Tabs and navigation:** `expo-router/native-tabs` is stable in SDK 58. "On iOS 26 and later, the system draws the tab bar with Liquid Glass and derives its background from the content behind it." Limits: at most 5 tabs on Android, no dynamic add or remove, no nested native tabs. Stack toolbars and the standard navigation integration are also stable in SDK 58.
- **Native components:** Expo UI ships SwiftUI components (Form, List, Picker, Menu, BottomSheet, TabView, NavigationStack and more) and Material3 Compose components (Card, Chip, SegmentedButton, NavigationBar, TopAppBar and more). Both APIs have been stable since SDK 56 and work in Expo Go. SDK 58 adds virtualized lazy lists on both platforms. `expo-glass-effect` reports `isLiquidGlassAvailable` as true in apps built with the iOS 27 SDK.
- **Widgets:** `expo-widgets` widgets are TSX components marked with a `'widget'` directive and built from `@expo/ui/swift-ui` or `@expo/ui/jetpack-compose`, "without writing native code."
  - iOS covers home screen widgets, timelines, configurable widgets and Live Activities. Android covers home screen widgets only, opt-in with `enableAndroid`, and widgets "run their own JS bundle on a dedicated Hermes runtime."
  - Constraints: no hooks, state or async work inside widget code, and it cannot import other modules. Data comes from the app through `updateSnapshot` or `updateTimeline`, and images go through a shared `widgetsDirectory`.
  - iOS needs an App Group (default `group.<bundle id>`). Interactive and configurable widgets need iOS 17+.
  - This fits a "next idea to decide" or "your turn" widget well.
- **Share extension and share target:** `expo-sharing` has a config plugin with `ios.enabled`, an `activationRule` (for example `supportsWebUrlWithMaxCount` and `supportsText`) and `android.enabled` with MIME types. Content arrives through `useIncomingShare`, routed by Expo Router's `+native-intent.ts`.
  - It is marked experimental. On iOS the extension "opens the main target", which Apple does not officially support.
  - Fallbacks: the community `expo-share-intent`, or `expo-share-extension` for a custom in-sheet UI, which is closer to Apple's model.
  - This matters for "add from Google Maps, Yelp, Safari". Those apps share a URL plus text, which every option handles.
- **Siri and App Intents:** `expo-app-intents` is alpha. Intent types must be declared in Swift, and `npx expo-app-intents init` scaffolds them. JavaScript receives invocations through `useAppIntents` with at-least-once delivery. On-screen association requires Xcode 27. There is no Android App Actions support. On Android, plan static or dynamic launcher shortcuts plus deep links instead. That is "cheap" through a config plugin or a small Kotlin module (not verified as a maintained Expo package).
- **Push:** `expo-notifications` plus Expo Push Service. The service is free ("There is no cost associated with sending notifications"), with a limit of 600 per second per project. You still need your own FCM V1 credentials and an APNs key, and an APNs key needs the paid Apple program. Expo Go has not supported push since SDK 53.
- **Deep links for partner invites:** set `ios.associatedDomains` and Android `intentFilters` with autoVerify, then host `apple-app-site-association` and `assetlinks.json` over HTTPS on a domain you control.
- **Haptics:** `expo-haptics`.
- **Accessibility:** RN accessibility props map to native semantics, and native tabs and Expo UI controls carry platform VoiceOver and TalkBack behavior without extra work.
- **Engine:** Hermes V1 has been the default since SDK 56. SDK 56 and 57 had Hermes V1 regressions, fixed by SDK 57 patch releases. This is a reminder to pin and upgrade deliberately.

### 5.2 Flutter 3.50

- **Look:** Flutter draws every pixel itself.
  - Material and Cupertino moved to `material_ui` and `cupertino_ui` 1.0 in August 2026. New projects import `package:material_ui`, and the bundled libraries are deprecated in 3.50.
  - Liquid Glass issue #170310 is still open (P3). The Flutter blog says official Liquid Glass and Material 3 Expressive work is underway, with no date.
  - Community packages (`cupertino_native_better`, `adaptive_platform_ui`) embed real UIKit or SwiftUI controls as platform views.
- **Widgets:** `home_widget` passes data between Flutter and native widgets, but the widget UI is written in SwiftUI (WidgetKit) and Kotlin (Glance or RemoteViews). A `home_widget_generator` companion can generate native code from a Dart schema (seen in search only).
- **Share:** `receive_sharing_intent` (SPM-only at 1.9.0) or `share_handler`. Both need a Share Extension target added to the Xcode project. Without a Mac that means editing `project.pbxproj` by hand or by agent and finding out at CI time.
- **App Intents, App Actions:** native code only.
- **Push:** `firebase_messaging` (official FlutterFire).
- **Testing and tooling:** best-in-class headless testing. Flutter 3.50 ships official agent plugins with skills, Dart and Flutter MCP configuration and a hot-reload rule.
- **Ecosystem signals** (Flutter's own Q2 2026 survey, 2026-08-06): trust in Flutter is 83% and trust in Google 62%. Cupertino satisfaction is at its lowest, 61%. Top concern is Android upgrade pain (Gradle, Kotlin, JVM) at 44%.

### 5.3 Compose Multiplatform 1.13

- iOS has been stable since 1.8.0 (May 2025). 1.13 makes `ComposeUIView` configuration stable and adds SwiftUI content sizing and password autofill (partial in 1.13.0).
- It renders through Skia on iOS, so it cannot draw Liquid Glass. JetBrains' own guide moves iOS navigation into a native SwiftUI shell (TabView, NavigationStack, toolbars) while Compose renders screen content.
- iOS widgets, the share extension and App Intents are Swift. "To create iOS applications, you need a macOS machine with Xcode installed."
- On Android it is real Jetpack Compose, the best route to Material 3 Expressive.

### 5.4 Native SwiftUI + Jetpack Compose

- Best look, best accessibility and full access to WidgetKit, App Intents, share extensions, Glance and App Actions. This means two codebases, two UI implementations and two test suites.
- Without a Mac, SwiftUI cannot be compiled or previewed in a Linux container, so an agent writes Swift blind. Xcode Cloud includes 25 compute hours a month with the paid program, but workflows are set up from Xcode.

### 5.5 Capacitor 8.5

- The UI runs in a WebView and only imitates iOS 26 and Material 3 Expressive.
- Official plugins cover haptics and push. Share target, widgets and App Intents need community plugins or native Swift and Kotlin.
- iOS builds need Xcode or a cloud Mac. Strength: any web data library works, including Automerge's WASM build, and PowerSync has an official Capacitor SDK.

### 5.6 PWA

- USD 0, no store, no Apple fee, and a dev loop that is all Linux. Invite links are plain URLs.
- On iOS:
  - push works only after the user adds the app to the Home Screen (iOS 16.4+)
  - Web Share Target is unsupported (per firt.dev's compatibility table)
  - there are no home screen widgets and no Siri
  - iOS 26 changed Home Screen web app behavior: sites open as web apps by default, but one forum thread says adding one takes at least five taps
- It fails the share-from-Maps and widget requirements on iPhone. Use it only as a prototype or as a web companion for the partner.

## 6. Data-layer SDK support by stack

"Official" means maintained by the vendor. "Community" means maintained by a third party. The table shows what I saw in 2026 or, where marked, what I know from before but did not re-verify.

| Candidate | Expo / RN | Flutter | Compose Multiplatform | Native Swift / Kotlin | Capacitor / PWA | USD 0 path and maturity notes |
|---|---|---|---|---|---|---|
| Jazz | Official (`jazz-rn`, "always local-first"). Jazz 2 is **beta** with a new API. Classic 0.x had `jazz-tools/expo` (dev build, not Expo Go) | None found | Kotlin client experimental | Swift and Kotlin clients experimental | Official web | Jazz 2 runs inside your own backend. Open-source edition is free on a single server instance. Jazz Scale is USD 200 a month |
| InstantDB | Official `@instantdb/react-native` (works in Expo Go; AsyncStorage, MMKV or expo-sqlite store) | None official found | None | None found | Official web | **Cloud is sunsetting.** Team joined OpenAI. "New signups are closed." All cloud apps shut down 2027-08-31. Open source and self-hostable. Avoid for a new app |
| TinyBase | Official (expo-sqlite persisters, MergeableStore CRDT). Expo's guide says it works in Expo Go | None (JS only) | None | None | Official | Free and open source. You run the sync server. 9.2.0 seen on jsDelivr |
| Automerge | **Problematic.** Hermes has no WebAssembly global. wasm2js or native-binding workarounds are immature | No official Dart SDK found | JVM library (not re-verified) | automerge-swift and Java libraries exist (not re-verified) | Works (WASM in browsers and WKWebView) | Free. Needs a sync server. Avoid on RN unless the team owns the binding risk |
| Yjs | Works (pure JS). Persistence through community `y-op-sqlite` | No mature Dart port verified | Bindings through y-crdt (not verified) | y-crdt bindings (not verified) | Official (y-indexeddb) | Free. Needs a server (y-websocket, Hocuspocus, y-sweet) |
| Evolu | Official `@evolu/react-native` (SQLite plus CRDT, end-to-end encrypted) | None | None | None | Official web | MIT. Relay is self-hostable and serverless-friendly. A free hosted relay is claimed only by third-party listings |
| PowerSync | Official RN SDK | Official Dart / Flutter | Official Kotlin | Official Swift and Kotlin | Official JS web and Capacitor | Free cloud: 2 GB synced a month, 500 MB hosted, 50 peak clients. "Deactivated after 1 week of inactivity" (the page also says 2 weeks). Needs a source database such as Supabase Postgres. Open Edition self-host is free |
| Ditto | Official RN (iOS and Android, CLI and Expo) | Official (Flutter 3.24 to 3.38+) | Not verified | Official Swift and Kotlin (not re-verified) | JS SDK (web not verified) | Free tier: 10 concurrent cloud connections, 2 GB storage, 5 GB transfer, no SLA. Proprietary. Unique Bluetooth and LAN peer-to-peer sync |
| Firebase (Firestore, FCM) | React Native Firebase (community, Invertase). v26 needs the New Architecture and a dev build. Firebase JS SDK also usable | Official FlutterFire | Community GitLive SDK (not re-verified) | Official | Official JS SDK | Spark is free: Firestore 1 GiB, 50K reads and 20K writes a day, FCM no-cost, Auth 50K MAU. **Cloud Functions are not available on Spark.** Mature offline cache with last-write-wins semantics |
| Supabase | Official supabase-js. Offline needs another layer (PowerSync, Legend-State) | Official supabase_flutter | supabase-kt (community, not re-verified) | Official Swift. Kotlin community | Official JS | Free: 2 active projects, 0.5 GB database. **Pauses after 7 days of low database activity**, restorable within a year |
| CloudKit | Native module only, **iOS only** | iOS-only community plugins | Swift interop only | Swift (CKShare for two-person sharing) | CloudKit JS (not re-verified) | Free quota with the paid Apple program. **Excludes an Android partner.** Rule out unless both partners use iPhones for good |

What this means for the stack choice:

- Expo keeps every realistic option open. Flutter narrows the choice to Firebase, Supabase plus PowerSync, or Ditto, which rules out the TypeScript-only local-first engines (Jazz, TinyBase, Evolu).
- InstantDB's shutdown (cloud ends 2027-08-31) and Jazz 2 being beta are the two biggest changes since early 2026. Whoever picks the data layer should re-check both.
- For a two-person app at USD 0, the inactivity rules matter. Supabase and PowerSync free tiers both pause or deactivate a quiet project, so a two-week vacation could break sync.
- Push between partners ("your turn") needs a trigger when the other partner writes. Firebase Spark has no Cloud Functions. Options:
  - the client calls the Expo Push API with the partner's token, which is free but weaker security
  - a Supabase Edge Function or database webhook
  - the sync server you already host

## 7. How well AI coding assistants handle each stack

- **TypeScript (Expo, Capacitor, PWA):**
  - largest training corpus and most used language on GitHub by monthly contributors (Octoverse 2025)
  - strict types give the agent fast feedback from `tsc` in the container
  - Expo projects ship AGENTS.md, CLAUDE.md and `.claude/settings.json`, plus official Expo skills, including `eas-simulator`, so the agent can check its UI work on a cloud simulator
  - risk: a lot of RN training data predates the New Architecture, Expo Router and Expo UI, so agents suggest outdated APIs. Pin the SDK and keep the Expo skills and docs in context.
- **Dart (Flutter):** typed and consistent, with a smaller corpus. Flutter 3.50 ships official agent plugins (skills, MCP server, hot-reload rule). Good, but the native extension code the app needs is Swift and Kotlin anyway.
- **Kotlin (CMP):** good Kotlin and Android corpus. The CMP iOS interop and SwiftUI-shell patterns are thinly represented.
- **Swift and Kotlin (native):** large corpora, but SwiftUI changes every year (iOS 26 and 27), and a Linux container cannot compile SwiftUI. That removes the feedback loop an agent depends on.

## 8. Recommendation and tradeoffs

### 8.1 Recommended: Expo SDK 58 + TypeScript

Use:

- **Navigation:** Expo Router with native tabs and the native stack
- **Native controls:** Expo UI for settings, pickers, sheets and forms, using SwiftUI on iOS and Compose on Android
- **Content:** React Native views for the idea list and the decision-session screens
- **Extensions:** `expo-widgets`, `expo-sharing` (share receive), `expo-notifications`, `expo-haptics` and `expo-sqlite`
- **iOS v1.1:** `expo-app-intents`, once the core app is done

Tradeoffs accepted:

- **New and experimental modules sit on the critical path.** Share-receive is experimental, App Intents is alpha and Android widgets arrived in SDK 58. Fallbacks: community config plugins (`expo-share-intent`, `expo-share-extension`), or a local Expo module in Swift and Kotlin. Without a Mac, debugging such a module means cloud builds and the cloud simulator.
- **Fast churn.** Expo ships about three SDKs a year, and Expo Go supports only the latest. Mitigation: use development builds and upgrade deliberately.
- **Vendor coupling to EAS.** Mitigations: RN itself is under the React Foundation. `eas build --local` and generic CI on macOS runners are escape hatches, and EAS Update can be replaced by a self-hosted expo-updates server (not verified in this session).
- **Custom JS-drawn UI does not get Liquid Glass automatically.** Keep chrome native (tabs, headers, sheets, menus) and draw only content in JS.

### 8.2 Runner-up: Flutter 3.50 + Codemagic + Shorebird

Choose Flutter instead if these hold:

- the data layer is Firebase, Supabase plus PowerSync, or Ditto
- the owner values pixel-identical UI on both platforms and very fast headless widget and golden tests over native chrome
- the owner accepts writing widget, share-extension and App Intents code in Swift and Kotlin

Re-evaluate when `cupertino_ui` ships Liquid Glass and `material_ui` ships M3 Expressive.

### 8.3 When the others win

- **Native SwiftUI + Compose:** the owner has a Mac, wants the most native result, and accepts two codebases.
- **Compose Multiplatform:** the team is Kotlin-first, Android polish matters most, and there is a Mac for iOS.
- **Capacitor:** there is an existing web app to wrap. Not the case here.
- **PWA:** a zero-cost prototype for validating the decision-session concept with your partner before paying Apple, or a web companion.

## 9. Minimal toolchain (Expo path)

In the Linux container (this one has Node 22, Java and 4 CPUs, but no `/dev/kvm`, so no accelerated Android emulator):

- Node.js LTS (22 is present) and npm
- `npx create-expo-app@latest`, which pulls SDK 58. Expo CLI (`npx expo`) and `npx expo-doctor`
- `eas-cli` (`npm i -g eas-cli`), authenticated non-interactively with an `EXPO_TOKEN` access token
- TypeScript (strict), ESLint (`npx expo lint`), Prettier
- Jest with the `jest-expo` preset, `@testing-library/react-native` v14
- Optional: Firebase Emulator Suite (Java) or a local sync server for integration tests
- Optional: Android SDK command-line tools, only for `eas build --local -p android`. Cloud builds make it unnecessary.

Accounts:

- Expo (free)
- Apple Developer Program (USD 99 a year)
- Google: Android Developer Console limited-distribution account (free, up to 50 devices), or Play Console (USD 25) if you publish

On the phones:

- the development build (and later a preview build) installed from EAS links
- iPhone: register through `eas device:create`, then turn on Developer Mode (iOS 16+)
- Android: allow installs from the browser or file manager

Optional paid extras: EAS Starter (USD 19 a month) for Expo Simulators and Maestro jobs on EAS Workflows.

With a Mac: Xcode (26.4+ was the SDK 56 minimum, and SDK 58 targets the iOS 27 SDK and Xcode 27), CocoaPods or SPM as Expo requires, Android Studio, and Maestro CLI.

## 10. Concrete dev loop onto two physical phones

### 10.1 Without a Mac (the default plan)

One-time setup, roughly 1 to 2 hours plus Apple enrollment time:

1. Enroll in the Apple Developer Program (USD 99 a year). Create an Expo account and an access token.
2. In the container:
   - `npx create-expo-app@latest`
   - `npx expo install expo-dev-client expo-updates expo-notifications expo-haptics expo-sqlite expo-sharing expo-widgets @expo/ui expo-glass-effect`
   - `eas init`, `eas update:configure`, `eas build:configure`
3. Add four profiles to `eas.json`:
   - `development` (`developmentClient: true`, `distribution: internal`)
   - `development-simulator` (`ios.simulator: true`)
   - `preview` (`distribution: internal`, channel `preview`, Android `buildType: apk`)
   - `production` (channel `production`)
4. Configure the config plugins in `app.json`:
   - widgets (App Group, `enableAndroid`)
   - sharing (`ios.enabled`, `activationRule` with web URL and text; `android.enabled` with `text/plain`)
   - notifications
   - `ios.associatedDomains` and Android `intentFilters` for invite links
5. Run `eas credentials` and sign in with the Apple ID. EAS generates the distribution certificate, provisioning profiles and APNs key in the cloud. For CI, add an App Store Connect API key. Upload the FCM V1 service-account key for Android push.
6. Run `eas device:create` and open the URL on each iPhone (yours and your partner's, if both use iPhones). Tap Download Profile, then install it in Settings. Ad hoc allows at most 100 iPhones a year.
7. Run `eas build -p all --profile development`. Each run uses 1 of the 15 free iOS builds and 1 of the 15 free Android builds. A newly registered device can fail the first build while Apple processes it, so wait and retry.
8. Install on each phone from the build page's Install link or QR code. On iPhone, turn on Developer Mode when prompted. On Android, allow the install.

Daily loop:

1. The agent edits TypeScript in the container and runs `npx tsc --noEmit`, `npx expo lint` and `npx jest`.
2. **Live reload on your phone:** run `npx expo start --tunnel`. From SDK 58, `--tunnel` uses Expo's own tunnel and you must be signed in. Open the development build, sign in and pick the server, and Fast Refresh applies edits. Two caveats:
   - the tunnel URL is public while it runs
   - this container routes outbound traffic through a proxy, so the tunnel may be blocked (not tested here)
3. **Fallback when the tunnel is blocked, or when working from the phone only:** run `eas update --channel development --message "..."`. In the development build's Extensions panel, load the update. The update needs the same `runtimeVersion` as the build.
4. **Your partner's phone:** install the `preview` build once. Ship JavaScript changes with `eas update --channel preview`. Their app picks the update up on the next launch. The free tier includes 1,000 monthly active updated users.
5. **Native changes** (new plugin, widget layout, share-extension config, App Intent Swift file) need `eas build` again on both profiles, and both phones reinstall from the link. Batch native changes to stay inside 15 iOS builds a month. The free plan has a low-priority queue and a 45-minute timeout.
6. **Seeing iOS without your phone (optional, paid):**
   - run `eas build -p ios --profile development-simulator --non-interactive` (simulator builds are unsigned)
   - start Metro with the tunnel
   - run `eas simulator:start` with the build ID and `--open-url`
   - watch in a desktop or mobile browser, and let Claude Code drive it through `eas simulator:exec`
   - costs: USD 0.10 a minute beyond the 60 included Starter minutes, two hours per session at most
   - Expo Simulators can also run an Android emulator, which is useful because this container has no KVM
7. **Release:**
   - iOS: `eas build -p ios --profile production`, then `eas submit -p ios` to TestFlight. Your partner is an internal tester added as an App Store Connect user.
   - Android: keep sideloading the preview APK, or publish through Play internal testing. A new personal Play account needs a 12-tester, 14-day closed test before production access, but not for internal testing.

### 10.2 With a Mac

- Use `npx expo run:ios --device` and `npx expo run:android` for local native builds and USB or Wi-Fi installs. These are faster than the cloud and do not touch the EAS quota.
- Use the local iOS Simulator (Device Hub on Xcode 27) and Maestro locally. Xcode gives you crash logs and Swift debugging for the widget, share-extension and App Intents code.
- `eas build --local` builds the same profiles on your own machine.
- A free Apple Account (Personal Team) can install on your own iPhone, but with limits: 7-day provisioning, 3 devices, and no push or iCloud ("Personal development teams do not support the Push Notifications and iCloud capabilities"). Plan on USD 99 anyway for your partner's phone, push and TestFlight.
- Keep using EAS Update for your partner's phone so they never need to be near the Mac.

### 10.3 From a phone only (Claude Code in the cloud)

- The agent works in the container and runs checks, `eas build` and `eas update` through the CLI.
- You open the build or update link on the phone itself. The Expo Services app (iOS, 2026-11-18) shows Workflows, Observe and Simulators.
- Expo Simulators streams in a mobile browser too, so you can review a change on a cloud iPhone screen from your Android phone.

### 10.4 Flutter equivalent, for comparison

- **Container:**
  - `flutter analyze`, `flutter test` (unit, widget, golden) and `flutter build web` for previews
  - `flutter build apk` if the Android SDK is installed, then sideload
- **iOS:** a Codemagic workflow with an App Store Connect API key (500 free M2 minutes a month, 120-minute build limit, 1 concurrent build) to TestFlight, or ad hoc with manually collected UDIDs
- **OTA:** Shorebird Hobby, free, with 5,000 patch installs a month
- **Live reload:** none on a physical phone from the cloud. There is no first-party cloud simulator.

## 11. Test strategy (Expo path)

| Layer | Tool | Runs where | What it covers |
|---|---|---|---|
| Static | `tsc --noEmit` (strict), `expo lint`, Prettier, `expo-doctor` | Container, CI | Types across UI, sync payloads and config |
| Domain unit | Jest (`jest-expo`) | Container | Pure TypeScript modules: ranking aggregation per partner, turn-taking state machine, decision-session reducer, history log, tag rules, invite-code validation. Keep these free of RN imports so they test fast |
| Sync and merge | Jest with two in-memory clients against a local sync server or emulator (Firebase Emulator Suite needs Java, which is present) | Container, CI | Concurrent edits, offline queue replay, idempotent push triggers, conflict rules. Add property-style tests that merges commute |
| Component | React Native Testing Library v14 (async `render` and `fireEvent`) | Container, CI | Screens render, role and label queries (`getByRole`) enforce accessibility labels, loading, offline and error states |
| Native extension smoke | EAS build of each profile | EAS | Config plugins compile: widgets, share extension, App Intents Swift |
| End to end | Maestro YAML flows | GitHub Actions Linux runner with an Android emulator, EAS Workflows Maestro jobs (Starter, USD 0.05 per job), or Expo Simulators for iOS | Invite link, add idea, rate, run a decision session, offline toggle |
| Two-phone manual script | Physical phones | You and your partner | Live session on two phones, airplane-mode edits then reconnect, share from Google Maps, Yelp and Safari, widget refresh, push "your turn", haptics, VoiceOver, TalkBack, largest Dynamic Type and font scale, dark mode |

Notes:

- Detox remains an option for gray-box RN E2E. I did not verify its 2026 New Architecture status, and Maestro is simpler for an agent to write.
- The web preview (`npx expo start --web`) is useful for domain logic and RN-view layout. It does not render Expo UI's SwiftUI or Compose components, widgets or extensions, so it does not replace device checks.
- Write the regression test first for each bug, in line with this repo's conventions.

## 12. Costs to ship

| Item | Cost | Required for | Can you avoid it? |
|---|---|---|---|
| Apple Developer Program | USD 99 a year (fee waivers only for eligible nonprofits, education and government) | Any iPhone install without a Mac (ad hoc or TestFlight), APNs push, App Store, Certificates and Profiles, App Store Connect, Xcode Cloud. Personal Teams lack push and iCloud. | Only with a Mac, and only for your own phone, with 7-day re-signing and no push. In practice it is unavoidable for an iPhone couple |
| Google Play Console | USD 25 once | Publishing on Play. New personal accounts face the 12-tester, 14-day closed-test rule for production | Yes. Sideload the APK |
| Android developer verification | Free limited-distribution account (no ID, up to 50 devices), or USD 25 full account | Installing on certified devices in Indonesia, Singapore and Thailand from 2026-09-30, and globally in 2027. ADB installs stay allowed for developers | Register the free account before 2027 |
| EAS Free | USD 0 | 15 iOS and 15 Android builds (period not shown on the page, assumed monthly), low-priority queue, 45-minute timeout. Update: 1,000 MAU, 100 GiB bandwidth. Workflows: 60 CI minutes. Hosting: 100K requests, no custom domain | Yes |
| EAS Starter (optional) | USD 19 a month plus usage | Expo Simulators (60 minutes a month included until 2027, then USD 0.10 a minute), Maestro jobs, high-priority builds, USD 45 build credit | Yes |
| Codemagic Free (Flutter path, or overflow) | USD 0 | 500 macOS M2 minutes a month, 1 concurrent build, 120-minute limit. Then USD 0.095 a minute (M2) | Yes |
| Shorebird Hobby (Flutter path) | USD 0 | 5,000 patch installs a month | Yes |
| GitHub Actions | Free for public repos. Private repos get 2,000 minutes a month on Free, with macOS counted at 10x | CI tests, Maestro on an Android emulator | Yes |
| Domain for universal links | About USD 10 to 15 a year (typical, not verified) | AASA and `assetlinks.json` on a domain you control | Possibly: free HTTPS static hosting on a subdomain you control may work (not verified). A custom URL scheme works as a fallback without verified links |
| Backend | USD 0 on free tiers | See section 6. Watch the inactivity pauses | Yes |

## 13. Risks and mitigations

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| The share-receive (experimental), App Intents (alpha) or Android widget (new in SDK 58) module breaks or changes | Medium / Medium | Isolate each behind a small adapter. Keep community fallbacks ready (`expo-share-intent`, `expo-share-extension`). Ship App Intents after v1 |
| Swift or Kotlin compile errors can only be found in cloud builds without a Mac | High / Medium | Keep native code minimal (config plugins first). Batch native changes. Use Expo Simulators. Consider renting a cloud Mac or borrowing one for widget and extension sprints |
| EAS free build quota or the low-priority queue slows native iteration | Medium / Low | Batch native changes and do JS-only work through EAS Update. Overflow to Codemagic or a GitHub macOS runner with `eas build --local` |
| The Expo tunnel is blocked by the container's egress proxy | Medium / Low | Use EAS Update into the dev client (no live reload). If allowed, add the tunnel host to the environment's allowlist |
| Data vendor risk: InstantDB shutdown, Jazz 2 beta, Automerge on Hermes, Supabase and PowerSync inactivity pauses, Ditto proprietary | Medium / High | Hide sync behind a repository interface. Prefer a mature managed default or an open-source engine you can self-host. Test offline merges in CI |
| Expo SDK churn and Hermes V1 regressions (seen in SDK 56 and 57) | Medium / Medium | Pin the SDK. Upgrade one SDK at a time after the first patch releases. Run `expo-doctor` in CI |
| Liquid Glass and M3 Expressive drift with iOS 27 and Android 17 | Medium / Low | Use native tabs, native headers and Expo UI for chrome. Avoid custom-drawn bars |
| Apple ad hoc and TestFlight friction (device registration, 90-day TestFlight build expiry, which I did not re-verify) | Low / Low | Use internal TestFlight for your partner once the app is stable |
| Android sideloading tightens in 2027 | Medium / Low | Register a free limited-distribution account, or use Play internal testing |
| AI agent suggests outdated RN or Expo APIs | High / Low | Keep Expo skills and AGENTS.md in the project. Make the agent check the SDK 58 docs and run `tsc` and tests on every change |
| One person plus an agent maintaining native extension code | Medium / Medium | Have a fresh review subagent check each native change. Keep extension features small |

## 14. What I could not verify

- **App size and performance benchmarks for 2026:** not researched, because the search budget ran out. The size and performance ratings above are qualitative judgment.
- **Apple's capability matrix by membership type:** the table did not render in fetches. Confirmed only that Personal Teams lack push and iCloud (Apple forum). App Groups and Associated Domains on free teams are unverified.
- **EAS Free build quota period:** the pricing page text says "Up to 15 Android and 15 iOS builds" without a period in my fetch.
- **Expo Go for SDK 58:** whether it is in the App Store as of today.
- **Android `expo-widgets` maturity:** no label stated.
- **Detox:** 2026 New Architecture status.
- **Release dates from secondary sources only:** Flutter 3.50.1 and Dart 3.14, Compose Multiplatform 1.13.0, Jetpack Compose Material3 1.5 rc, React Native Firebase v26 (2026-07-29), RNTL 14.0.1.
- **Jazz hosting:** pricing and hosting for Jazz 2 beyond the landing page. Whether Jazz Cloud (classic) still offers a free tier.
- **Evolu:** availability of a free hosted relay.
- **Hosting for TinyBase and Yjs sync servers:** free tiers of the services you would host them on.
- **SDK status not re-checked:** GitLive Firebase KMP, supabase-kt, Ditto KMP and web, automerge-swift and Java, and the y-crdt bindings.
- **Capacitor:** share-target plugins and live-update pricing.
- **iOS PWA:** haptics and widgets status.
- **Maestro without KVM:** running it on a Linux host that has no KVM.
- **Expo tunnel through this container's proxy:** not tested.
- **Android developer verification device cap:** Google's help page says 50 devices, and the March 2026 Google blog said 20. I used the help page.
- **GitHub Actions 2026 pricing changes:** anything beyond the official docs and the December 2025 changelog.
- **Self-hosted EAS Update alternative and the fingerprint tooling:** not re-checked.
- **Xcode Cloud without a Mac:** whether it can be set up without one.
- **Stack Overflow 2026 survey:** framework usage numbers.

## 15. Sources

[F] = fetched directly. [S] = seen through search results only.

Expo and React Native
- [F] Expo SDK 58 changelog: https://expo.dev/changelog/sdk-58
- [F] Expo SDK 57 changelog: https://expo.dev/changelog/sdk-57
- [F] Expo SDK 56 changelog: https://expo.dev/changelog/sdk-56
- [S] Expo SDK 55 changelog: https://expo.dev/changelog/sdk-55
- [S] Expo SDK 58 beta: https://expo.dev/changelog/sdk-58-beta
- [F] Expo pricing: https://expo.dev/pricing
- [F] Expo Widgets docs: https://docs.expo.dev/versions/latest/sdk/widgets/
- [F] Expo App Intents docs: https://docs.expo.dev/versions/latest/sdk/app-intents/
- [S] Introducing Expo App Intents: https://expo.dev/blog/introducing-expo-app-intents
- [F] expo-sharing docs (receiving shares): https://docs.expo.dev/versions/latest/sdk/sharing/
- [F] Expo UI docs: https://docs.expo.dev/versions/latest/sdk/ui/
- [S] Liquid Glass app with Expo UI and SwiftUI: https://expo.dev/blog/liquid-glass-app-with-expo-ui-and-swiftui
- [F] Expo Router native tabs: https://docs.expo.dev/router/advanced/native-tabs/
- [F] iOS development build for devices: https://docs.expo.dev/tutorial/eas/ios-development-build-for-devices/
- [F] Internal distribution: https://docs.expo.dev/build/internal-distribution/
- [S] Automate iOS device registration in EAS Workflows: https://expo.dev/changelog/eas-internal-ios-ci-workflows
- [F] Local builds: https://docs.expo.dev/build-reference/local-builds/
- [F] Development workflows (load updates in dev builds): https://docs.expo.dev/develop/development-builds/development-workflows/
- [F] Expo CLI (tunnel): https://docs.expo.dev/more/expo-cli/
- [F] Use an iOS Simulator on Linux or Windows: https://docs.expo.dev/eas/simulators/how-to/work-without-a-mac/
- [F] Expo Simulators, iterate on your code: https://docs.expo.dev/eas/simulators/how-to/iterate-on-your-code/
- [F] Introducing Expo Simulators (2026-11-12): https://expo.dev/blog/introducing-expo-simulators-cloud-simulators-built-for-agents
- [S] Expo Services app: https://expo.dev/changelog/expo-services-app
- [F] Push notifications FAQ: https://docs.expo.dev/push-notifications/faq/
- [F] iOS universal links: https://docs.expo.dev/linking/ios-universal-links/
- [F] Expo local-first guide: https://docs.expo.dev/guides/local-first/
- [S] expo-share-intent: https://www.npmjs.com/package/expo-share-intent
- [S] expo-share-extension: https://github.com/MaxAst/expo-share-extension
- [F] React Native versions: https://reactnative.dev/versions
- [S] The React Foundation (2026-02-24): https://react.dev/blog/2026/02/24/the-react-foundation
- [S] React Native Firebase v26 migration: https://rnfirebase.io/migrating-to-v26
- [S] RNTL v14 migration: https://oss.callstack.com/react-native-testing-library/14.x/docs/start/migration-v14
- [S] Jest 30: https://jestjs.io/blog/2025/06/04/jest-30

Flutter
- [F] What's new in Flutter 3.50 (2026-11-11): https://flutter.dev/blog/whats-new-in-flutter-3-50
- [F] Flutter release notes index: https://docs.flutter.dev/release/release-notes
- [S] What's new in Flutter 3.44: https://flutter.dev/blog/whats-new-in-flutter-3-44
- [F] Material and Cupertino decoupling (2026-09-09): https://flutter.dev/blog/decoupling-material-cupertino
- [F] Liquid Glass issue #170310: https://github.com/flutter/flutter/issues/170310
- [F] Flutter Q2 2026 survey (2026-08-06): https://flutter.dev/blog/flutter-q2-2026-survey
- [F] Flutter iOS setup: https://docs.flutter.dev/platform-integration/ios/setup
- [S] home_widget: https://pub.dev/packages/home_widget
- [S] Flutter home screen widgets codelab: https://codelabs.developers.google.com/flutter-home-screen-widgets
- [S] receive_sharing_intent: https://pub.dev/packages/receive_sharing_intent
- [S] cupertino_native_better: https://pub.dev/packages/cupertino_native_better
- [S] Patrol: https://pub.dev/packages/patrol and https://patrol.leancode.co/v4
- [F] Codemagic pricing: https://codemagic.io/pricing/
- [F] Shorebird pricing: https://shorebird.dev/pricing/

Kotlin and Compose Multiplatform
- [F] Compatibility and versioning: https://kotlinlang.org/docs/multiplatform/compose-compatibility-and-versioning.html
- [F] What's new in Compose Multiplatform 1.13: https://kotlinlang.org/docs/multiplatform/whats-new-compose-113.html
- [S] Compose Multiplatform 1.8.0, iOS stable: https://blog.jetbrains.com/kotlin/2025/05/compose-multiplatform-1-8-0-released-compose-multiplatform-for-ios-is-stable-and-production-ready/
- [S] Compose Multiplatform 1.11.0: https://blog.jetbrains.com/kotlin/2026/05/compose-multiplatform-1-11-0
- [S] Liquid Glass in Compose Multiplatform (JetBrains guide): https://kotlinlang.org/docs/multiplatform/ios-liquid-glass.html
- [F] KMP quickstart (macOS required for iOS): https://kotlinlang.org/docs/multiplatform/quickstart.html
- [S] Compose Material 3 releases: https://developer.android.com/jetpack/androidx/releases/compose-material3

Capacitor and PWA
- [S] Announcing Capacitor 8: https://ionic.io/blog/announcing-capacitor-8
- [S] Capacitor 8.5 released: https://ionic.io/blog/capacitor-8-5-released
- [S] Capacitor support policy: https://capacitorjs.com/docs/v8/main/reference/support-policy
- [S] Web Push for web apps on iOS: https://webkit.org/?p=13878
- [S] iOS PWA compatibility notes: https://firt.dev/notes/pwa-ios/
- [S] iOS 26 web app behavior (heise): https://heise.de/-10749652
- [S] Apple forum on iOS 26 PWA install steps: https://developer.apple.com/forums/thread/801602

Data layer
- [F] The Instant team joins OpenAI (shutdown timeline): https://instantdb.com/essays/instant_team_joins_openai
- [F] Instant React Native docs: https://www.instantdb.com/docs/start-rn
- [F] Jazz (Jazz 2 beta, pricing): https://jazz.tools/
- [S] Jazz classic React Native Expo setup: https://classic.jazz.tools/docs/react-native-expo/project-setup
- [S] TinyBase expo-sqlite persister: https://tinybase.org/api/persister-expo-sqlite/
- [S] Synchronizing local-first apps with TinyBase (Expo blog): https://expo.dev/blog/how-to-synchronize-reactive-local-first-apps-with-tinybase
- [S] Automerge library initialization: https://automerge.org/docs/library_initialization
- [S] How to not run Automerge in React Native: https://dev.to/finloop/how-to-not-run-automerge-in-react-native-40gm
- [S] y-op-sqlite: https://github.com/malte-j/y-op-sqlite
- [F] Evolu repository: https://github.com/evoluhq/evolu
- [F] PowerSync pricing: https://powersync.com/pricing
- [S] PowerSync React Native SDK: https://docs.powersync.com/client-sdks/reference/react-native-and-expo
- [F] Ditto pricing: https://ditto.com/pricing
- [S] Ditto React Native install: https://docs.ditto.live/sdk/latest/install-guides/react-native
- [S] Ditto Flutter compatibility: https://docs.ditto.live/sdk/latest/compatibility/flutter
- [F] Firebase pricing: https://firebase.google.com/pricing
- [S] Supabase project pausing: https://supabase.com/docs/guides/platform/free-project-pausing
- [S] Supabase pricing: https://supabase.com/pricing

Platform programs and costs
- [F] Apple Developer Program, what's included: https://developer.apple.com/programs/whats-included/
- [F] Apple membership comparison: https://developer.apple.com/support/compare-memberships/
- [F] Xcode Cloud: https://developer.apple.com/xcode-cloud/
- [S] Apple forum, Personal Team capability limits: https://developer.apple.com/forums/thread/718388
- [F] Understanding Android developer verification: https://support.google.com/android-developer-console/answer/16561738?hl=en
- [S] Android developer verification rollout (March 2026): https://android-developers.googleblog.com/2026/03/android-developer-verification-rolling-out-to-all-developers.html
- [S] Google Play testing requirements for new personal accounts: https://support.google.com/googleplay/android-developer/answer/14151465?hl=en
- [S] GitHub Actions billing: https://docs.github.com/en/billing/managing-billing-for-github-actions/about-billing-for-github-actions
- [S] GitHub Actions pricing update (2025-12-16): https://github.blog/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/

AI assistants and testing
- [S] GitHub Octoverse 2025, TypeScript #1: https://github.blog/news-insights/octoverse/octoverse-a-new-developer-joins-github-every-second-as-ai-leads-typescript-to-1/
- [S] Maestro CLI 2.6.0: https://maestro.dev/blog/maestro-cli-v2-6-0
- [S] Maestro blog and changelog: https://maestro.dev/blog
