# 03 Mobile UX research: shared idea list and decision app for couples

Research date: 2026-12-08. Scope: iOS and Android from one codebase. Audience: product, design and engineering leads.

## How to read this

Each factual claim carries a status marker:

- **[V]** Verified on a first-party page (Apple, Google, Android Developers, Expo, Flutter, JetBrains) on 2026-12-08. The page and its date are in Sources.
- **[S]** From a secondary source (press, reviews, vendor or community docs). Probably right, but not confirmed first-party.
- **[M]** From my prior knowledge (training data to mid-2026). It fits what I saw, but I did not recheck it in this session.
- **[U]** Unverified or my own inference. Check it before building on it.

Method note: the session hit its web search limit near the end of the research. After that I checked facts only by fetching known first-party URLs directly. Claims I could not recheck are marked [M] or [U].

---

## 0. Executive summary

- **Apple.** iOS 27 shipped on 2026-09-14 [V]. It keeps Liquid Glass and refines it:
  - Glass is more legible.
  - Users get a Settings slider from "ultraclear" to "fully tinted".
  - A uniform toolbar appears at the top when content scrolls under it.
  - Apple's own apps put search back inside the tab bar [V/S].
  - Apps built with the iOS 27 SDK can no longer opt out of the new design. `UIDesignRequiresCompatibility` is ignored [V].
  - New hardware changes layout. iPhone Duo, the first folding iPhone, moves tab bars and toolbars to the side of the screen [V].
  - Siri AI reaches apps through App Intents and the new App Schemas [V].
  - iOS 27.3 is in developer beta [S].
- **Google.** Android 17 (API 37) went stable on Pixel on 2026-06-16 [V].
  - It is "adaptive-first". Apps that target API 37 cannot lock orientation or resizability on large screens. Any app can also become a floating App Bubble [V].
  - Material 3 Expressive (M3E) is the current design language. It launched with Android 16 in 2025 [S], and its Compose components became stable in Compose Material 3 1.5.0 on 2026-11-18 [V].
  - Android 18 Beta 1 arrived on 2026-12-04 [V].
  - Google's direction is Compose-first: View-based UI libraries are now in maintenance mode [V].
- **The two languages are converging on structure and diverging on style.**
  - Shared: floating, rounded, translucent navigation; spring motion; larger targets; adaptive layouts for foldables; assistant-callable app functions.
  - Apple: keeps the chrome quiet and monochrome, so color lives in the content.
  - Google: uses color, shape and size to carry hierarchy.
- **Recommended UI strategy: native shell, brand heart.**
  - Use the system's own components for navigation, bars, sheets, menus, dialogs, pickers, text input, share, notifications and widgets.
  - Put the brand into the content layer: idea cards, the decision "game board", reveals, illustration, tone of voice and celebrations.
  - In late 2026, React Native with Expo (SDK 58) gives the cheapest path to truly native chrome on both platforms. It offers native tabs, native stacks and toolbars, and Expo UI with SwiftUI and Jetpack Compose [V].
  - Flutter has no official Liquid Glass or M3E yet [V]. Compose Multiplatform needs a SwiftUI shell on iOS to get Liquid Glass [V].
- **Pattern priorities for this app:**
  1. Capture by sharing a link, with tags inferred.
  2. Tags that never block saving.
  3. A "Tonight: 3 options" home with one-tap pass or skip.
  4. Sealed ratings with a joint reveal.
  5. A visible turn token and a fairness ledger.
  6. Invite links with a short code and a useful solo mode before the partner joins.
  7. Very few notifications, all of them actionable.
  8. Every gesture has a button, and no status relies on color alone.

---

## 1. Design principles for this app

1. **Capture in seconds, enrich later.** Saving an idea needs one field or one shared link. Tags are suggested and editable, never required. The app enriches ideas in the background and shows an "inferred" state the user can correct.
2. **Fair, visibly.** Every mode shows whose turn it is. Rotate who proposes and who cuts. Keep a gentle ledger, not a scoreboard.
3. **A decision is a small game, not a form.** Keep each round short and give the result a reveal moment.
4. **Make "no" weightless.** Skip and pass are one tap, fully undoable, and silent: no reason required, and the partner is never notified of a single pass. Neutral wording, such as "Not tonight" instead of "Vetoed".
5. **Two phones, one truth.** The same flow works when both partners are live, when they take turns hours apart, or when they pass one phone. Presence is a hint, not a requirement.
6. **Private until revealed.** Ratings and rankings stay sealed until both partners have submitted. This avoids anchoring and social pressure. Paired-style apps use the same mechanic [S].
7. **Native shell, brand heart.** Use platform components for structure and brand expression for content (section 3.5).
8. **Respect two people's attention.** A two-person app has nowhere to hide spam. Notify only when the other person needs to act, or has acted on something you started.
9. **Accessible by construction.**
   - Every swipe has a button.
   - Every color has a label or shape.
   - Every animation has a reduced-motion version.
   - Layouts reflow at 200 percent text size.
10. **Defaults first, settings second.** A good default (3 options, "Three and cut" or "Rate") beats a settings screen. Offer tuning in context, at the moment it is useful.

---

## 2. Platform design languages, December 2026

### 2.1 Timeline

| Date | Event | Status |
|---|---|---|
| 2025-05 | Material 3 Expressive announced (The Android Show: I/O Edition) | [S] |
| 2025-06-09 | Liquid Glass and iOS 26 announced; HIG and UI kits rebuilt | [V] |
| 2025-08-25 | Firebase Dynamic Links shut down | [S] |
| 2025-09 | iOS 26 ships; Pixel gets M3E with Android 16 QPR1 | [V] iOS 26 / [S] Pixel |
| 2025-12-16 | HIG updates color, buttons, toolbars and tab bars for Liquid Glass; adds emphasized Dynamic Type weights | [V] |
| 2026-03-24 | HIG sheets: updated button placement | [V] |
| 2026-05-12 | Android 17 announced | [V] |
| 2026-05-21 | Expo SDK 56: Expo UI SwiftUI and Compose APIs stable; expo-widgets for iOS stable | [V] |
| 2026-06-02 | Apple Design Awards 2026 winners | [V] |
| 2026-06-08 | WWDC26: iOS 27, Siri AI, App Schemas; Icon Composer 2 beta, SF Symbols 8 beta | [V] |
| 2026-06-16 | Android 17 stable on Pixel (API 37) | [V] |
| 2026-08 | Flutter moves Material and Cupertino out of the framework into `material_ui` and `cupertino_ui` | [V] |
| 2026-09-09 | HIG "Designing for iPhone Duo" published | [V] |
| 2026-09-14 | iOS 27 released | [V] |
| 2026-10-15 | Expo SDK 58: React Native 0.88, built for iOS 27, native tabs stable | [V] |
| 2026-10-28 | Android Dev Summit: AppFunctions beta; Compose 1.13 stable "upcoming" | [V] |
| 2026-11-17 | Google Play Best of 2026 | [V] |
| 2026-11-17 | iOS 27.3 beta 2 tests a softer navigation bar fade, behind a flag | [S] |
| 2026-11-18 | Compose Material 3 1.5.0 stable; Expressive APIs graduate | [V] |
| 2026-12-03 | App Store Awards 2026 | [V] |
| 2026-12-04 | Android 18 Beta 1 (API 38); Platform Stability targeted for February 2027 | [V] |

### 2.2 Apple: iOS 26 Liquid Glass and what iOS 27 changed

**Liquid Glass fundamentals (HIG Materials) [V]**

- Liquid Glass is "a distinct functional layer for controls and navigation elements ... that floats above the content layer".
- "Don't use Liquid Glass in the content layer."
- There are two variants:
  - **Regular** is the default. It blurs and adjusts luminosity to keep content legible.
  - **Clear** is "highly translucent" and is only for components over visually rich media. If the content behind clear glass is bright, add a 35 percent dark dimming layer.
- On custom controls, use glass "sparingly". Limit it "to the most important functional elements".
- "By default, Liquid Glass has no inherent color". The system's own prominent buttons are built by tinting glass. Apply color "sparingly" (HIG Color) [V].

**iOS 27 changes (WWDC26 on 2026-06-08, released 2026-09-14)**

- **User-controlled transparency.** A Settings slider runs from "ultraclear to fully tinted" [V Apple Newsroom]. MacStories reports that the new Default is more tinted than iOS 26's Clear setting [S].
  - Design implication: you cannot predict how much content shows through the chrome. Test at both ends of the slider.
- **Rendering.** Better diffusion of complex content, a darkened edge around glass elements and brighter highlights [S MacRumors].
- **Scrolling content.** "A uniform toolbar now appears across the top" when content scrolls under it. This is automatic for standard toolbars [S MacRumors].
- **Apps built for iOS 26 get the new material without changes** [S MacStories].
- **Search placement.**
  - MacStories reports that the search button is back inside the tab bar in Apple's apps, and that the separate floating style is still supported [S].
  - The HIG still says "A tab bar can include a dedicated search tab at the trailing end" [V].
- **New tab bar features in iOS 27** [S, from Expo's native tabs docs]:
  - A **prominent tab** stays visible when the tab bar minimizes.
  - A tab bar can adapt to a sidebar.
- **No opt-out.** `UIDesignRequiresCompatibility` "is ignored when you build for iOS 27 or later" [V].
- **App icons.** Icons are sharper and are built as layered Liquid Glass in Icon Composer 2 [V].
  - Icons appear in light, dark, clear and tinted appearances [V, introduced in 2025].
- **Siri AI and App Schemas.**
  - HIG App Shortcuts now says "consider adopting app schemas" for common functionality. App Schemas let Siri "surface app features contextually" [V].
  - App Shortcuts remain for "unique features or custom content ... not covered by app schemas" [V].
  - Which schema domains exist, and whether a generic "list item" domain fits this app: [U].
- **iPhone Duo** (announced 2026-09) [V]:
  - Two displays and a hinge. "The system places toolbars and tab bars on the side to maximize the vertical space for content", except on the inner display in portrait.
  - Design with size classes: compact for the outer display, regular for the inner.
  - "In general, don't override the default bar placement."
  - Prefer even column counts in grids. Use `ArrangementView` for split layouts.
- **Still in beta.** iOS 27.3 beta tests a softer navigation bar fade, only at low tint and behind a flag [S]. Do not design around it.

**iOS component guidance**

| Component | Current guidance (quoted or summarized) | Status | Implication for this app |
|---|---|---|---|
| Tab bar | Floats over content on glass. Labels are single words. Prefer filled SF Symbols. Optional search tab at the trailing end. Can minimize on scroll, with an inline accessory (like Music's MiniPlayer). "Use a tab bar to support navigation, not to provide actions." Don't hide or disable tabs. Reserve badges for critical information. | [V] | 3 tabs plus search. No "+" tab. Consider the bottom accessory for "Decision in progress". |
| Toolbars / navigation bars | Group items by function and use at most 3 groups. Prefer symbols over text. "Only specify one primary action, and put it on the trailing side", in the `.prominent` style. Use the standard Back and Close buttons. Keep titles under 15 characters. | [V] | The "+" add action sits at the trailing edge in the prominent style on the Ideas tab. |
| Sheets | Medium and large detents. Include a grabber. Cancel goes leading and Done goes trailing. In multi-step sheets, Back replaces Cancel and Done becomes active on the last step. Never show all three. Confirm before a swipe-dismiss discards unsaved changes. | [V] (2026-03 update) | Quick add uses a medium-detent sheet. Filters use a medium-to-large sheet. |
| Sheets (look) | Partial-height sheets are inset on glass. At full height they become opaque and edge-attached. | [M] | Do not paint custom sheet backgrounds. |
| Buttons | One or two prominent buttons per view. "Use style, not size" to show the preferred choice. Hit region at least 44x44 pt. Destructive actions are never primary. SwiftUI offers `.glass` and `.glassProminent` button styles. | [V], [M] for style names | One prominent CTA per screen, such as "Decide". |
| Color | Monochrome bars over colorful content. Color the background of the primary action, not its symbol. Supply light, dark and increased-contrast variants, "even if your app ships in a single appearance mode". | [V] | Keep brand color in cards and CTAs, not in bar labels. |
| Typography | Dynamic Type. Support enlarging text by at least 200 percent. Default 17 pt, minimum 11 pt. Emphasized weights were added in December 2025. | [V] | Use system text styles. A brand display face is fine for large headings if it scales. |
| Motion | "Add motion purposefully". Keep it brief and precise. "Let people cancel motion". Glass reacts to touch. | [V] | Reveals must be skippable. |
| Haptics | Complement other feedback. Use system patterns "according to their documented meanings". "Make haptics optional." | [V] | See the haptics map in 5.10. |

### 2.3 Google: Android 16, Android 17 and Material 3 Expressive

**Material 3 Expressive (M3E)**

- **Research base.** Google ran 46 studies with more than 18,000 participants [V design.google].
  - Users spotted key elements "up to four times faster".
  - Users aged 45 and over performed on par with younger users.
  - Google also warns that it is "not a one-size-fits-all solution": "No amount of emotion can compensate for a lack of clarity". Removing labels and breaking list structure hurt usability [V].
- **Ingredients.** Color, shape, size, motion and containment [V].
  - A larger shape library with shape morphing [M].
  - A spring-based motion scheme [V: `MaterialTheme.motionScheme` in Compose].
  - Emphasized type styles [M].
- **Components.** Button groups, split buttons, toggle buttons, a FAB menu, docked and floating toolbars, loading indicators and wavy progress indicators [V: Compose 1.5 notes; M for the full list].
  - The navigation bar is shorter, about 64 dp versus 80 dp for the baseline [S].
  - Navigation rails have been updated [M].
- **Toolbar and navigation rules** [S 9to5Google]:
  - The bottom app bar is deprecated in favor of the docked toolbar.
  - Docked toolbars are for global actions; floating toolbars are for contextual ones.
  - "Show the navigation bar on primary pages, and toolbars on subsequent pages with actions." Do not show both at once.
- **Compose status.** Compose Material 3 1.5.0 became stable on 2026-11-18 [V].
  - It graduates Expressive theming and makes `ButtonGroup`, `SplitButton` and `FloatingToolbar` stable.
  - `LoadingIndicator` remains experimental.
  - Material 2 is heading for deprecation [S].

**Android 17 (API 37, stable 2026-06-16) [V]**

- **Adaptive-first.** For apps that target API 37, the system ignores `screenOrientation`, `resizeableActivity=false` and aspect-ratio limits on large screens (sw > 600 dp). Games are exempt.
- **New window modes.**
  - **App Bubbles:** any app can float as a bubble.
  - **Bubble Bar:** holds bubbles on large screens.
  - **Interactive desktop PiP.**
  - Design implication: layouts must work in very small windows as well as large ones.
- **Compose-first.** "All new Android APIs, libraries, tools, and developer guidance will be built exclusively for Jetpack Compose". View-based libraries are in maintenance mode.
- **Assistants.**
  - AppFunctions expose app capabilities as tools for Android MCP and Gemini. The Gemini integration was in private preview at launch, and AppFunctions reached beta on 2026-10-28 [V].
  - Legacy App Actions (`shortcuts.xml`) are still documented [S].
- **Other APIs:** Handoff / Continue On, a system contact picker, and Live Update semantic colors (green safe, orange caution, red danger, blue info).
- **System look.** Broader blur and translucency in system UI on other OEMs [S]. M3E reaches OEM devices with Android 17 [S].

**Android 18 (Beta 1, 2026-12-04, API 38) [V]**

- Platform Stability is targeted for February 2027.
- OEMs can now change the default system typeface: "Avoid hardcoding fixed container heights, strict line counts, or layout calculations tailored to Roboto glyph metrics."

**Earlier Android rules still in force [M]**

- Apps that target API 35 or higher run edge-to-edge. API 36 removed the opt-out.
- Predictive back animations are on by default for apps that target API 36.
- Apps need the `POST_NOTIFICATIONS` runtime permission on Android 13 and later.
- Text can scale nonlinearly up to 200 percent on Android 14 and later.

**Android component guidance**

| Component | Current guidance | Status | Implication for this app |
|---|---|---|---|
| Navigation bar | 3 to 5 destinations. M3E flexible bar is shorter. `NavigationSuiteScaffold` switches between bar and rail by window size. | [V] scaffold / [S] height | 3 destinations. Use a rail on tablets, foldables and Googlebook. |
| FAB / FAB menu | The FAB is the screen's primary create action. A FAB menu holds a few related create actions. | [M] | "Add idea" FAB on Ideas. A FAB menu could offer Paste link / Type / Voice. |
| Toolbars | Docked for global actions, floating for contextual ones. Don't stack a toolbar on the navigation bar. | [S] | In decision screens (no nav bar), a floating toolbar can hold Pass / Skip / Pick. |
| Buttons | Size range, shape morph on press, toggle buttons, button groups, split buttons. | [V] Compose 1.5 / [M] sizes | Button group for "Pass / Skip / Pick". |
| Color | Dynamic color on Android 12 and later. Tonal palettes and color roles. Material Theme Builder generates a scheme from a brand seed. | [V] | Default to a brand seed scheme. Optionally offer "Match wallpaper". |
| Typography | M3 type scale (display, headline, title, body, label). Emphasized styles in M3E. Expect OEM fonts on Android 18. | [V] scale / [M] emphasized / [V] OEM | Use sp units and no fixed text heights. |
| Motion | Spring motion scheme with standard and expressive variants. | [V] partial | Use expressive springs only on decision and reveal surfaces. |
| Haptics | Prefer `HapticFeedbackConstants`. "Given the choice of buzzy haptics or no haptics for touch feedback, choose no haptics." Match strength to importance and frequency. | [V] | See 5.10. |
| Widgets | Canonical layouts: toolbar, checklist, action list. Every tappable button is at least 48 dp. Glance generated previews. | [V] | A "Tonight" action-list widget and a toolbar widget. |

### 2.4 What this means for a cross-platform app in late 2026

1. **Custom-drawn navigation chrome is now a liability.** It fails three ways:
   - It cannot keep up with a design language that changes yearly. iOS 27 changed glass behavior, added a transparency slider and moved search.
   - New hardware moves bars. iPhone Duo puts them on the side, and Android 17 removes resizability opt-outs and adds App Bubbles.
   - Fake glass drawn by a framework will not match the system's adaptive material or the user's transparency setting.
2. **Native chrome is no longer expensive** in React Native with Expo (section 3.1).
3. **Brand expression should live in content.** Both languages expect it: Apple says color belongs in content [V], and M3E puts personality in containment, shape and size [V]. A single brand system for cards, decision surfaces and reveals keeps the app recognizable on both platforms.
4. **Treat assistants as a capture channel.** Siri AI (App Intents and App Schemas) and Gemini (AppFunctions, in beta) both want to call "add idea" and "decide" [V]. Model these as clean, parameterized actions from day one.
5. **Design for three window classes, not one phone.**
   - Compact: phone, iPhone Duo outer display, App Bubble.
   - Medium: foldable, iPhone Duo inner display.
   - Expanded: tablet, Googlebook.

---

## 3. Cross-platform frameworks: native feel today

### 3.1 React Native and Expo

Expo SDK 58 (2026-10-15) [V]:

- **Base.** React Native 0.88, "built for iOS 27", which requires the scene-based life cycle.
- **Expo Router native tabs (stable in SDK 58).** They use the system tab bar [V].
  - iOS 26 and later: minimize on scroll, a search role tab and a bottom accessory.
  - iOS 27: a prominent tab and sidebar placement.
  - On iOS 26 and later, custom tab bar backgrounds are ignored, because the system derives the background from the content.
  - Limits: on Android, at most 5 tabs; no adding or removing tabs at runtime; all tab screens render eagerly; FlatList does not support minimize-on-scroll.
  - **[U]** Expo's docs say the Android tab bar comes from a "Material Tabs component". Whether it renders the M3E flexible navigation bar is unconfirmed. SDK 58 Expo UI also ships Compose `NavigationBar` and `NavigationBarItem` [V], an option if M3E fidelity on Android matters.
- **Expo Router toolbars and standard stack integration: stable** [V].
- **Expo UI (`@expo/ui`).** Its SwiftUI and Jetpack Compose APIs have been stable since SDK 56 [V]. "It brings Jetpack Compose and SwiftUI primitives to React Native." Each native subtree sits inside a `Host` [V].
  - SwiftUI components include `BottomSheet`, `ContextMenu`, `Picker`, `Slider`, `SwipeActions`, `Toggle`, `Toolbar`, `NavigationStack`, `TabView` and `ArrangementView` (for iPhone Duo).
  - Compose components include `ModalBottomSheet`, `Chip`, `SegmentedButton`, `ToggleButton`, `HorizontalFloatingToolbar`, `LoadingIndicator`, `NavigationBar`, `Carousel`, `Slider` and `Snackbar`.
  - SDK 58 linked Compose Material 3 1.5.0-beta01. Version 1.5.0 is now stable [V].
- **`expo-glass-effect`.** Reports `isLiquidGlassAvailable`, for custom glass surfaces on iOS 26 and later [V].
- **`expo-widgets`.** Stable for iOS widgets and Live Activities since SDK 56. SDK 58 added Android, with widgets running on their own Hermes runtime [V].
- **`expo-app-intents` (alpha).** Exposes app actions to Siri, Shortcuts, Spotlight and Apple Intelligence [V].
- **Share extensions.**
  - The `expo-sharing` config plugin can add a share extension target. Per its docs, the iOS extension opens the main app, a pattern Apple does not officially support [S].
  - Community options include `expo-share-intent` and `expo-share-extension` [S].
  - Recommendation: build a small native share extension (Swift / Kotlin) that writes to a shared App Group or app storage [U].

### 3.2 Flutter

- **Package split.** In August 2026, Material and Cupertino moved out of the framework into `material_ui` and `cupertino_ui` on pub.dev. Both were opened to all contributors on 2026-08-13 [V].
- **No official support yet.** "Work is already underway on official implementations of Liquid Glass and Material 3 Expressive", with no dates [V].
  - Tracking issue flutter/flutter#170310 is still open. Contributor PRs adding Liquid Glass widgets to `cupertino_ui` were pending as of October 2026 [V].
- **Community packages fill the gap.**
  - `adaptive_platform_ui` and `cupertino_native_better` render native iOS 26 views [S].
  - Several M3E ports exist [S].
- **Implication.** Flutter paints its own pixels, so platform chrome lags each OS redesign. iPhone Duo side bars, the iOS 27 transparency slider and the M3E navigation bar all need custom work or platform views [U].

### 3.3 Compose Multiplatform (Kotlin)

- **Status.** Compose on iOS has been stable since 1.8.0 (May 2025) [S]. 1.13.0 is in beta (December 2026) [V].
- **JetBrains' Liquid Glass recipe** [V, page dated 2026-07-21]: use a native SwiftUI shell, because "Liquid Glass effects are rendered by the system through native TabView, NavigationStack, and toolbar APIs". Compose renders each screen's content.
- **Implication.** Android gets real Compose M3E. iOS content rendered in Compose will look like Material unless you restyle it [U].

### 3.4 Comparison for this app

| Need | React Native + Expo | Flutter | Compose Multiplatform |
|---|---|---|---|
| Native tab bar and navigation on both OSes | Yes, stable native tabs and stack [V] | Custom-drawn; official glass pending [V] | iOS via SwiftUI shell [V]; Android native |
| iOS 27 glass and slider behavior for free | Yes, through system components [V] | No, emulated [U] | Yes, if the shell is SwiftUI [V] |
| M3E on Android | Via Expo UI Compose components [V]; tab bar fidelity [U] | Community packages; official pending [V] | Native [V] |
| iPhone Duo and Android 17 adaptivity | System bars adapt; layout is up to you [U] | Mostly manual [U] | Android strong; iOS through the shell |
| Widgets, share extension, App Intents | expo-widgets (both); App Intents alpha; share extension partly native [V/S] | Native code per platform [M] | Native code on iOS [M] |
| Custom brand "game board" animations | Reanimated / Skia [M] | Excellent (own renderer) [M] | Excellent on Android, good on iOS [M] |

Framework choice belongs in the architecture research. From a UI-fidelity view, **Expo (SDK 58 or later) is the lowest-risk path to "native shell, brand heart"** in December 2026 [U, recommendation].

### 3.5 Recommendation: where to draw the line

| Layer | Platform-native (looks different per OS) | Shared brand (same on both) |
|---|---|---|
| Navigation | Tab bar or navigation bar, sidebar or rail, stacks, back gestures, predictive back, search | Tab names, icon metaphors (SF Symbols and Material Symbols equivalents) |
| Bars and actions | Toolbars and app bars, the primary "+" (toolbar button on iOS, FAB on Android), menus, context menus | Action names and copy |
| Modals | Sheets, alerts and dialogs, confirmation dialogs, snackbars and toasts | Sheet content layout |
| Controls in forms and settings | Switches, steppers, sliders, pickers, segmented controls, text fields, keyboard toolbars | None |
| System surfaces | Share sheet and extension, notifications, widgets, Live Activities and Live Updates, App Shortcuts and app shortcuts, permission prompts | Widget content design and copy |
| Content layer | None | Idea cards, tag chips (follow platform sizing), decision screens, rating control, reveal moments, empty states, illustration, celebration motion |
| Type | System UI font for body and UI (SF Pro, Roboto or the OEM font) with Dynamic Type or sp | Optional brand display face for large headings only, scaling with text size |
| Color | iOS: monochrome chrome, brand color on the prominent CTA background. Android: Material color scheme generated from the brand seed (dynamic color optional) | Brand palette in content, partner identity colors (always paired with avatar and label) |
| Motion and haptics | System transitions; system haptic vocabulary | Signature reveal and celebration motion (reduced-motion versions required) |

Rules of thumb:

- **Navigation and system controls:** if users have muscle memory for it, go native.
- **Content and play:** if it is the product's personality, own it.
- **Never put brand glass in the content layer** [V]. Never put a toolbar on top of the M3 navigation bar [S].

---

## 4. Information architecture and home

Destinations:

- **Tonight** (default): decide now. Holds the active decision and the "3 options".
- **Ideas:** the shared list with filters and saved filters.
- **History:** a timeline of what you did and who picked.
- **Search:** a trailing search tab on iOS [V]. On Android, a search bar at the top of Ideas.
- **Us** (couple avatar in the top toolbar): partner link, settings, tag sets, notifications.

iOS (compact) wireframe:

```
+-----------------------------------------+
| Tonight                    (A+S) [ + ]  |   toolbar: couple avatar, prominent +
|                                         |
|  Weeknight in   v   (filter preset)     |
|  -------------------------------------  |
|  [Card] Ramen at Nakamura               |
|         Out . $$ . 1h . low effort      |
|         [Not tonight]   [Pick]          |
|  [Card] Board game: Cascadia            |
|         Home . free . 45m               |
|         [Not tonight]   [Pick]          |
|  [Card] Movie: Past Lives   NEW         |
|         Home . 1h46 . low effort        |
|         [Not tonight]   [Pick]          |
|                                         |
|  [ Decide together ]   Sam's turn ->    |
|                                         |
| ( Your turn: cut one of Sam's 3   > )   |   bottom accessory (iOS 26+), only when active
| ( Tonight | Ideas | History )  ( Q )    |   glass tab bar + search tab
+-----------------------------------------+
```

Android (compact) wireframe:

```
+-----------------------------------------+
| Tonight                         (A+S)   |   top app bar
| [Weeknight in v] [Home] [Low effort] +  |   filter chips
|  [Card] Ramen at Nakamura               |
|         [Not tonight] [Pick]            |
|  [Card] Cascadia                        |
|  [Card] Past Lives        NEW           |
|                                         |
|  [ Decide together ]  Sam's turn        |
|                                         |
|  [Your turn: cut one of Sam's 3   >]    |   inline status card
|  Tonight    Ideas    History            |   M3E navigation bar (3 items)
+-----------------------------------------+
```

Notes:

- On iOS, the bottom accessory as a "decision in progress" status is my own idea modeled on Music's MiniPlayer. HIG documents the accessory with the MiniPlayer example [V]. Using it for a status like this is [U]: validate it with users.
- On Ideas, the iOS "+" is a prominent trailing toolbar item [V]. On Android it is a FAB [M].
- On large windows (iPhone Duo inner display, tablets, foldables, Googlebook), use list and detail side by side: Ideas list on the left, idea or decision on the right. Use the system sidebar or rail [V].

---

## 5. Pattern recommendations by feature

### 5.1 Fast capture ("add in seconds")

Goal: under 5 seconds from intent to saved, from anywhere. Every surface writes to the same "quick add" pipeline:

1. Save raw input immediately, offline-first.
2. Resolve metadata asynchronously.
3. Infer tags.
4. Show the item to the partner in real time with a small "new" marker.

**Capture surfaces, ranked by value for this app**

| Surface | iOS | Android | Notes and status |
|---|---|---|---|
| Share from Maps, Yelp, Instagram, TikTok, browsers | Share extension with a compact custom UI | `ACTION_SEND` receiver as a bottom-sheet activity over the source app | Highest value: it captures intent at the moment of discovery. [U] for exact link formats per app (below). |
| In-app quick add | Prominent "+" in toolbar opens a medium-detent sheet with the keyboard up | FAB opens a modal bottom sheet with the keyboard up | Typing a title and pressing Return saves. Tags are suggested chips below. |
| Paste a link | Use the system Paste button (`UIPasteControl`), which avoids the paste permission prompt; don't silently read the clipboard | Paste chip in quick add; Android shows a toast when apps read the clipboard | [M] for both platform behaviors. Never read the clipboard on launch. |
| Home Screen widget | Small: "Add idea" + Tonight count. Medium: the 3 options with interactive Pass / Pick buttons (App Intents) | Glance toolbar layout (Add / Surprise / Decide) and action-list layout (3 options) | Widgets "don't show real-time information" [V]. Show "updated at" if stale [V]. |
| Lock Screen | Circular accessory "Add idea" and rectangular "Your turn: cut one" | Not applicable on phones [M] | HIG: Lock Screen widgets should give useful information, "don't treat it as an additional way ... to launch into your app" [V]. So the rectangular status widget is the better fit; a launch-only circle is weak. |
| Control Center / Action button | Control "Add idea" (iOS 18 and later) [M]; App Shortcut on the Action button [V] | Quick Settings tile [M] | Low cost once App Intents exist. |
| App icon quick actions | Home Screen quick actions: Add idea, Surprise me, Decide tonight [M] | Static and dynamic app shortcuts (long press): same three [M] | Also pin "Weeknight in" as a dynamic shortcut. |
| Voice / assistant | App Shortcut "Add an idea to [App]" with a spoken title; adopt App Schemas if a domain fits [V/U] | AppFunctions `addIdea(title, url?, tags?)` (beta) [V]; legacy App Actions still documented [S] | Keep dialogue short. "Include all critical information in the full dialogue text" [V]. |
| Spotlight / search | Index ideas as App Entities so "ramen" finds the saved idea [M] | AppSearch [M] | Nice to have. |
| Dictation | System keyboard dictation in quick add | Same | Free; don't build custom voice capture in v1. |

**Share extension design (both platforms)**

```
+-----------------------------------------+
| Cancel        Add to Us          [Add]  |   iOS: Cancel leading, Add trailing (prominent)
|-----------------------------------------|
| [thumb] Nakamura Ramen                  |   title editable; prefilled from metadata
|         maps.app.goo.gl/...             |
|-----------------------------------------|
| Suggested:  (x) Restaurant  (x) Out     |   inferred chips, preselected, tap to remove
|             (x) $$          ( ) Weekend |   unselected suggestions, tap to add
|             + Add tag                   |
|-----------------------------------------|
| Note (optional) ....................... |
|                                         |
| Saved to Alex & Sam's list              |   after Add: inline success, auto-close ~1s
+-----------------------------------------+
```

- If metadata is still loading, save anyway: "Saving... we'll fill in details." Never block on the network.
- Inferred chips start selected. Users only act when the inference is wrong.
- The extension should finish in under 2 seconds and not require opening the app [U target].
- Android: show the activity as a bottom sheet over the source app, not a full-screen launch [U]. Consider a **Sharing Shortcut** for "Alex & Sam's list" in the Direct Share row. Google's guidance expects Direct Share targets to be people or conversations [V]. A couple's shared space is arguably one, but treat this as [U].

**Link resolution and metadata**

| Source | What arrives (typical) | Resolve with | Status |
|---|---|---|---|
| Google Maps | Text plus a `maps.app.goo.gl` short link | Expand the link, then Google Places API (name, type, price level, hours) | [M] link format. [U] Places terms likely limit caching place data except IDs, so store the place ID and refresh. |
| Apple Maps | `maps.apple.com` link | MapKit or Apple Maps Server API place lookup | [M] / [U] |
| Yelp | `yelp.to` short link | Open Graph tags on the expanded page | [M] / [U] |
| Instagram, TikTok | Post or reel URL | Open Graph or oEmbed where allowed; often login-walled | [U]. Fall back to "From TikTok" plus thumbnail, and ask for a title. |
| Browsers / articles | URL plus page title | Open Graph and `schema.org` (Restaurant, Event, Movie) | [M] |
| Movies and shows | IMDb, Letterboxd or streaming URLs, or typed title | A movie database API (for example TMDB, with attribution) | [U] licensing |
| Games | BoardGameGeek URL or typed title | BGG or a game database | [U] licensing |

**Tag inference (smart defaults)**

| Signal | Inferred tag | Confidence handling |
|---|---|---|
| Place types: restaurant, bar, cafe | Type = Restaurant / Drinks. At home/out = Out | High: preselect |
| Price level | Cost ($ to $$$$) | High: preselect |
| Opening hours (dinner only, brunch) | Time of day; weekday or weekend fit | Medium: suggest, not selected |
| Bar or brewery type | Alcohol = yes | Medium: suggest |
| Movie or show runtime | Duration; At home; Low effort | High |
| Board or video game with player count 2 | Type = Game; At home | High |
| Free text ("try that pottery class") | On-device classification | Low: suggest only |
| Who added it, and when (weekday evening) | None (do not infer the couple's habits into tags) | Do not tag |

On-device classification options, with device support varying: Apple's Foundation Models framework (iOS 26 and later on supported devices) [M], and ML Kit GenAI with Gemini Nano on supported Android devices [V that ML Kit agentic APIs are in alpha; M for the details]. Always allow manual override. Never block saving on inference.

### 5.2 Tagging and filtering

**At capture: progressive disclosure**

- Show 3 to 5 suggested chips only. "+ Add tag" opens the full tag sheet.
- Tag groups such as Type, Where, When, Cost, Effort, Alcohol and Duration only appear in the full editor, never in the capture path.
- Custom tags: allow creating one inline while typing. Show "Create 'pottery'" as the last suggestion.

**Filtering**

- A chip row under the title (iOS) or under the top app bar (Android). It starts with **saved filters** (presets), then the most used single tags.
- Presets are named combinations: "Weeknight in" = weekday + home + low effort; "Date night out" = out + weekend + evening; "Cheap and cheerful" = cost $ + any.
- Ship 3 or 4 starter presets. Let the couple edit them. Presets are shared between partners.
- A "Filters" sheet holds all groups as multi-select chips, with a **live result count** on the apply button ("Show 12").
- Use AND across groups and OR within a group. Show this in plain words: "Home, and low or medium effort".
- **Never show zero results without help.** Suggest the one filter whose removal adds the most results: "Remove 'weekday' to see 6 more".
- Decision modes always run on the current filter. The filter summary sits at the top of every decision screen and is tappable to change.

Filter sheet wireframe:

```
+-----------------------------------------+
| Cancel          Filters          [Done] |
| Saved: [Weeknight in] [Date out] [+Save]|
| Where     (Home) (Out)                  |
| When      (Weekday) (Weekend) (Morning) |
|           (Afternoon) (Evening)         |
| Effort    (Low) (Medium) (High)         |
| Cost      ($) ($$) ($$$)                |
| More      > Type, Alcohol, Duration,    |
|             Custom tags                 |
|                                         |
| [ Reset ]               [ Show 12 ]     |
+-----------------------------------------+
```

- Platform: on iOS, a sheet with medium and large detents [V]. On Android, a modal bottom sheet with filter chips (M3 filter chips use the secondary container color [V]).
- Selected chips show a checkmark as well as fill, so selection never relies on color alone [V principle].

### 5.3 Decision flows

**Session model (applies to every mode)**

| Mode of play | When | Design |
|---|---|---|
| **Live together** (both phones) | Both have the app open | Presence row ("Sam is here, rating 2 of 3"). Submissions are sealed. Reveal triggers on both phones at once when the last person submits, with an optional "Ready? Reveal" so both can watch. |
| **Asynchronous** | Default when the partner is away | The turn passes with a single "your turn" notification. The decision card waits on Tonight and in the iOS accessory or Android status card. An optional soft deadline ("decide by 6pm") is off by default. |
| **One phone** | On the couch, one device | Explicit "Pass the phone" toggle. A handoff screen ("Hand to Sam") hides the previous person's choices. Large targets. Reveal on the shared screen. |

The same state machine powers all three. A session can start async and become live when both open it.

**Default experience: show 3, quick pass or skip**

- Tonight shows 3 options from the current filter. Picks favor mutually well-rated items, then novelty.
- One slot in three is a **fresh pick** (never done, or not done in a long time), labelled "New" or "Been a while". This is the novelty nudge. It is optional in settings.
- Per card:
  - **Pick:** starts the default mode, or picks directly on your turn in Whose pick.
  - **Not tonight:** replaces the card. The idea is not hidden in future.
- Long-press or the overflow menu offers "Not for us" (archive) and "Edit".
- Every removal shows an undo snackbar (Android) or toast-style banner (iOS) for about 5 seconds. No confirmation dialogs.

**Turn-taking, made visible**

- A **turn token** appears on Tonight: "Sam's pick next", with an avatar, a name and a shape badge.
- Who proposes and who cuts in Three and cut alternates automatically.
- The fairness ledger lives in History: "This month: Alex 5 picks, Sam 6". It is shown as a balance bar with numbers, never as a winner or loser.

**Rate mode** (each rates 1 to 10; top 2 or 3 by combined score)

```
+-----------------------------------------+
| Rate tonight's 5        Weeknight in v  |
|                                         |
|  Ramen at Nakamura                      |
|  [1][2][3][4][5][6][7][8][9][10]        |   one segmented control, 44pt tall
|                         ^ 7             |
|  Cascadia                               |
|  [1][2][3][4][5][6][7][8][9][10]        |
|  ...                                    |
|  Sealed until Sam finishes  (lock)      |
|                       [ Submit 5/5 ]    |
+-----------------------------------------+
```

- **Input: one detented rating bar.**
  - Tap a cell or drag across it, with a selection haptic at each step.
  - The value shows as a number.
  - Each cell is about 30 pt wide on a 390 pt screen. That is above Apple's 28 pt minimum [V] and WCAG 2.2's 24 px minimum [M]. Dragging corrects mis-taps.
  - For VoiceOver and TalkBack, expose it as an adjustable control: swipe up or down changes the value by 1.
- **Why not stars or a free slider?**
  - MeasuringU studies find format rarely changes mean scores [S].
  - A detented bar shows the exact 1 to 10 value. It is faster than tapping through stars and more precise than a free slider.
  - Letterboxd's half-star scale is effectively 10 levels [M] and is a good visual alternative if the brand prefers stars.
- **Optional quick triage scoring setting:** "Love it / Fine / Nah" maps to 9 / 6 / 2, for couples who find 10 levels tiring. This is a configurable scoring option.
- **Reveal:**
  - Both partners' scores appear side by side per item, sorted by combined score.
  - The top 2 or 3 are highlighted.
  - Ties break by novelty, then randomly, with the reason shown ("Tied on 15. Picked the newer one").
- Show at most 5 to 7 items per round to avoid rating fatigue [U heuristic].

**Rank mode** (each orders; merged)

- Default input is **pairwise "this or that"**, not drag-to-reorder. Beli uses head-to-head comparisons to build a ranked list [S].
  - 3 items need at most 3 comparisons.
  - 5 items need about 7.
- Always offer **"Too close"** (a tie) and **"Skip"**. Beli offers "skip" and "Too Tough" [S].
- Beli reviewers complain about comparing unlike things and about tedium [S]. So only compare items within the current filter, and cap a round at 6 items.
- Offer "Edit order" as a drag list with accessible "Move up / Move down" actions, for people who prefer to see the whole list.
- Merge with a simple rank sum (Borda) and show how each partner ranked each item at reveal.

```
+-----------------------------------------+
|  Which sounds better tonight?    2 of 7 |
|                                         |
|   +---------------+ +---------------+   |
|   | Ramen at      | | Cascadia      |   |
|   | Nakamura      | | (board game)  |   |
|   | Out . $$      | | Home . free   |   |
|   +---------------+ +---------------+   |
|                                         |
|        [ Too close ]   [ Skip ]         |
+-----------------------------------------+
```

**Three and cut** (A shows 3, B cuts one, A picks from the remaining 2)

```
Step 1 (Alex proposes)        Step 2 (Sam cuts)              Step 3 (Alex picks)
+------------------------+    +------------------------+    +------------------------+
| Your 3 for Sam         |    | Cut one of Alex's 3    |    | Pick from these 2      |
| [x] Ramen              |    | Ramen        [ Cut ]   |    | Ramen       [ Pick ]   |
| [x] Cascadia           |    | Cascadia     [ Cut ]   |    | Past Lives  [ Pick ]   |
| [x] Past Lives         |    | Past Lives   [ Cut ]   |    |                        |
| (suggested, swap any)  |    |                        |    | Sam cut: Cascadia      |
| [ Send to Sam ]        |    | Sam's turn (avatar S)  |    | Next time: Sam proposes|
+------------------------+    +------------------------+    +------------------------+
```

- The 3 are prefilled from Tonight, and the proposer can swap any.
- The cut is one tap, with a short "cut" motion (card slides away). Reduced motion uses a fade.
- In async play, each step is one notification to the other partner (section 5.6).
- The roles swap next time, and this is shown on the final screen.

**Whose pick** (alternating decider)

- Tonight shows "Sam's pick". Sam chooses from the 3 suggestions or the filtered list.
- The partner has an optional **one "Not tonight" per round**. It is configurable and off by default for couples who don't want vetoes.
- After the pick, the token passes, and History records it.

**Surprise me** (random among mutually well-rated)

- Eligible items: both rated at or above the threshold (default 7) [U default].
- Reveal is a card flip or a shuffle that lands. Under Reduce Motion it is a crossfade [V practice].
- Show why: "You both rated this 8 or higher".
- **Re-rolls are limited** (default 2) so it never becomes a slot machine. Then: "Still not feeling it? Try Three and cut".
- Empty state: "Rate a few ideas together to unlock Surprise me", with a button to start Rate.

**Reveal moments: rules**

1. Sealed until all inputs are in. Show a lock icon and the text "Sealed".
2. Notifications never spoil the result ("Results are in", not the winner's name).
3. The reveal is brief, under 1.5 s [U target], skippable by tap, and announced to screen readers.
4. A celebration is reserved for matches: both put the same item first, or a combined score of 18 or more. Do not celebrate every round.

**Make "no" feel light**

- Words: "Not tonight" (skip this round), "Pass" (remove from this decision), "Not for us" (archive with undo). Avoid "veto", "reject" and "lose".
- No reasons asked. No partner notification for a single pass. Keep counts private unless the couple opts into stats.
- Use the same gesture and button everywhere: on cards, a swipe left plus a visible button.
- Undo is always available for about 5 seconds, and the archive is recoverable in Ideas > Archived.

**Swipe decks?**

- Swipe-to-match apps (WeDo, DateMatch, Cobble) use mutual-like decks [S]. They are fine for browsing a large catalog, but weak for "decide tonight" from your own list. They also invite endless swiping.
- If you add a swipe browse mode:
  - Every swipe needs on-screen buttons and VoiceOver and TalkBack custom actions [V principle].
  - The deck should end. A finite filtered list should end with "You've seen them all".

### 5.4 Partner linking

**Methods (offer all three, in this order)**

1. **Invite link** via the system share sheet: Messages, WhatsApp and others.
   - Use a universal link (iOS) and a verified App Link (Android) on your own domain.
   - Android App Links need `assetlinks.json` on every host. Dynamic App Links (Android 15 and later) allow server-side rule updates [S, Android docs].
2. **Short code**, 6 characters, with ambiguous characters removed (no 0/O, 1/I/L). Shown in large type with a copy button. Good for reading aloud.
3. **QR code** for in-person setup. Partner B scans it with the system camera, which opens the link.

**Deferred deep linking** (the partner does not have the app yet)

- Firebase Dynamic Links shut down on 2025-08-25 [S]. Universal links and App Links alone do not survive an install [S].
- Options:
  - Android: the Play Install Referrer carries the invite code through install [M].
  - iOS: no native deferred link [M]. Use the code as the fallback. Show it prominently on the link's landing page ("Your code: 7KQ-2MX"). After install, prompt "Got an invite code?" with a system Paste button.
  - A third-party link service (Branch, AppsFlyer, Adjust) adds deferred links at a cost [S].
- **Web fallback (idea to validate) [U].** The invite link opens a lightweight web page where the partner can already see "Alex sent 3 ideas: cut one". Partiful shows that letting guests act without installing drives adoption [S]. Weigh this against privacy, since ideas are visible to anyone with the link. Use expiring, single-use tokens.

**Before the partner joins**

- Solo mode is fully useful: capture, tags, presets, personal ratings and "Surprise me" on your own ratings.
- Decision modes that need two people show a pending state: "Invite Sam to play Three and cut". Or they run as "send to Sam" through the link.
- A persistent but dismissible pending card: "Waiting for Sam to join. [Copy code] [Resend]". Invites expire after 7 days with a one-tap renew [U default].
- On join, ask for consent explicitly: "Alex has 23 ideas. Join and share one list?" Show who added each idea afterwards.

```
+-----------------------------------------+
| Invite your person                      |
|                                         |
|   [ Share invite link ]   (primary)     |
|                                         |
|   Or tell them this code                |
|        7KQ - 2MX     [Copy]             |
|                                         |
|   [ Show QR code ]                      |
|                                         |
| You can keep adding ideas meanwhile.    |
| They'll see everything when they join.  |
+-----------------------------------------+
```

**Unlinking and safety [U, needs policy design]**

- Provide "Unlink" in Us > Partner. Each person keeps a copy of the shared list and history. Do not hard-delete the other person's contributions.
- Do not add location sharing, activity snooping ("last seen") or read receipts. These turn a fun app into a surveillance tool in controlling relationships.
- Presence shows only inside an active decision.

### 5.5 Onboarding (2025 to 2026 practice)

Evidence:

- Android guidance: "Typically you will need to show the value of the app before asking for device permissions or to create an account" [V].
  - Prefer previews of real content over static slides.
  - Always offer skip.
  - Ask for permissions at the moment of need.
  - Use passkeys and SSO [V].
- NN/g: avoid onboarding tutorials when you can. Deck-of-cards tutorials did not improve task performance. Prefer contextual tips [V, article from 2020 and still the reference].

Recommended flow:

1. **Welcome (no sign-up).** One screen that shows the product working: a live "Tonight: 3 options" built from starter ideas. CTA: "Start our list".
2. **Starter content.**
   - "Tap a few you'd both enjoy": starter packs such as "Cozy nights in", "Cheap eats", "Rainy weekend", "Movies everyone loves".
   - Each idea is a tappable chip-card. After 3 taps, the list exists.
   - Optional: "Add one of your own" with quick add.
3. **First decision, immediately.** "Show me 3" runs on the starter list, solo, so the payoff comes within 30 seconds.
4. **Account at the moment it is needed:** when they invite a partner or after the first decision ("Save your list").
   - Use Sign in with Apple, Sign in with Google through Android Credential Manager, or a passkey [V].
   - Android Restore Credentials can sign users in again on a new device [V]. A Play requirement for it is reported but [S/U].
5. **Invite partner** (section 5.4). Skippable: "Later".
6. **Notifications permission** only when the user first sends something async: "Want a nudge when Sam cuts one?" iOS asks once. Android 13 and later needs `POST_NOTIFICATIONS` [M].

Contextual teaching instead of tours:

- The first time a Pass happens, an inline tip: "Passed for tonight. It stays in your list."
- The first reveal, a tip: "Ratings stay sealed until you both finish."

**Empty states**

| Screen | Empty state |
|---|---|
| Ideas | Starter packs plus "Add your first idea" plus "Tip: share from Google Maps" (with a platform-correct share icon) |
| Tonight with filter and no results | "Nothing matches Weeknight in" plus the single best filter to relax |
| Surprise me | "Rate a few together to unlock" plus "Start Rate" |
| History | "Your first night out will show up here" plus "Log something you already did" |
| Partner not linked | Pending card with code and share |

### 5.6 Notifications etiquette for two people

Principles:

- Notify only when (a) the partner needs to act, or (b) the partner acted on something you started.
- "Avoid sending multiple notifications for the same thing" [V]. "Avoid providing an action that merely opens your app" [V].
- No re-engagement nags, no streaks and no "Sam is waiting!!".

| Event | Recipient | Default | iOS | Android channel | Copy example |
|---|---|---|---|---|---|
| Your turn (cut, pick, rate) | Partner | On | Active interruption level [M]; actions "Open" plus, for Three and cut, nothing destructive | "Your turn" (default importance) | "Alex picked 3 for tonight. Cut one?" |
| Results are in | Both | On | Active | "Your turn" | "Results are in. Tap to reveal." (no spoiler) |
| Partner added ideas | Partner | Digest (daily, evening) | Passive [M] | "Partner activity" (low) | "Sam added 3 ideas today" |
| Gentle nudge (manual) | Partner | User-initiated, once per decision | Active | "Your turn" | "Alex nudged you about tonight" |
| How was it? | Both | Off by default; in-app card next open | None | None | In-app card only |
| Deadline reminder (if a deadline is set) | Whoever has not acted | Only if a deadline exists | Time Sensitive only if the user set the deadline [M] | "Your turn" (high) | "Decide by 6pm: one cut left" |

- **Quiet hours** default to 22:00 to 08:00, local to the recipient, with a setting [U default].
- **Privacy option:** "Hide idea names in notifications" for shared devices and lock screens. HIG: "Avoid including sensitive, personal, or confidential information in a notification" [V].
- **Badges** only for "your turn" counts. "Make sure badging isn't the only method" [V].
- **Rate limits:** at most one "your turn" notification per decision step. Nudges are rate-limited and say who sent them.

### 5.7 History and timeline

```
+-----------------------------------------+
| History                       [Stats]   |
| This month: Alex 5 picks . Sam 6 picks  |   balance bar with numbers
| ---------- December 2026 -------------- |
| Sat 6  Ramen at Nakamura                |
|        Three and cut . Alex picked      |
|        A 8   S 9        [Do again]      |
| Wed 3  Cascadia (game)                  |
|        Surprise me                      |
|        A 7   S --  [Rate]               |
| ---------- November 2026 -------------- |
| ...                                     |
| [ + Log something we did ]              |
+-----------------------------------------+
```

- **Entry anatomy:** what, when, mode, who decided, both partners' after-ratings, an optional photo or note, and "Do again".
- **Quick logging** without a decision: "We did this" on any idea card. Capture of things done outside the app matters for fairness and novelty.
- **After-rating:**
  - An in-app card the next time the app opens: "How was Ramen? [1..10]". One tap, dismissible.
  - No push by default.
  - Feeds Surprise me and novelty.
- **Stats** (opt-in screen, not on the main timeline): new versus repeat, categories, balance of picks, most-loved.
- Avoid competitive leaderboards between partners.
- **Year in review** (opt-in, December): a shareable recap in the style of Letterboxd [M]. Default to private. Exclude sensitive tags.

### 5.8 Settings without clutter

- **Defaults first.**
  - 3 options. Default mode: Three and cut [U choice].
  - Rate scale 1 to 10. Surprise threshold 7. Re-rolls 2. Novelty slot on. Quiet hours on.
- **In-context tuning.**
  - On Tonight, a small "3 options" stepper chip and a mode chip.
  - On Surprise me, "Only 8+?" on the eligibility line.
  - Settings mirror these, so nothing is buried.
- **Shared versus personal is explicit.**
  - Shared settings (mode, count, scoring, thresholds, tag sets, presets) carry a "Shared with Sam" label.
  - Changing one shows a confirmation toast to both: "Alex changed options to 4".
  - Personal settings (notifications, haptics, appearance, quiet hours) are labelled "Just you".
- **Structure:**
  - Deciding: default mode; options count (2 to 5); scoring (1 to 10, or Love / Fine / Nah); Surprise threshold; re-rolls; novelty slot.
  - Tags and presets: manage tag sets, custom tags, saved filters.
  - Partner: linked status, invite, unlink.
  - Notifications (personal): per-type toggles mapped to channels on Android; quiet hours; hide names.
  - Appearance and feedback (personal): theme (System / Light / Dark); haptics on or off; sounds off by default; optional "Match wallpaper colors" on Android.
  - Advanced, collapsed: tie-break rules, rank merge method, data export.
- **Components:** iOS grouped `Form` / `List` (Expo UI SwiftUI). Android Material list items with switches and sliders (Expo UI Compose) [V that the components exist].

### 5.9 Accessibility

Concrete requirements:

| Area | Requirement | Source |
|---|---|---|
| Text size | Support Dynamic Type (iOS) and font scale (Android) to at least 200 percent. Body defaults to 17 pt (iOS) and 16 sp (M3 bodyLarge); nothing below 11 pt. Layouts reflow: the three cards stack, chips wrap, and rating cells become a 2x5 grid or a slider at accessibility sizes. Test at iOS AX5 and Android 200 percent. | [V] Apple 200 percent and sizes; [V] M3 type scale; [M] Android nonlinear scaling |
| No fixed text heights | Android 18 lets OEMs change the system font; avoid Roboto-tuned metrics | [V] |
| Targets | iOS: 44x44 pt default, 28x28 pt minimum. Android: 48x48 dp. WCAG 2.2 AA: 24x24 CSS px minimum. Widget buttons are at least 48 dp. | [V] Apple, [S/V] Android, [M] WCAG |
| Contrast | 4.5:1 for text up to 17 pt; 3:1 for 18 pt and larger or bold; 3:1 for UI component boundaries. Check light, dark and Increase Contrast. Check text on glass at both ends of the iOS 27 transparency slider and with Reduce Transparency. | [V] Apple table; [M] WCAG 1.4.11; [S] slider legibility warning |
| Color independence | Partner identity uses avatar initial, name and shape, not color alone. Passed or cut states get an icon and a label. Selected chips get a checkmark. Sealed state gets a lock icon and the word "Sealed". | [V] "Convey information with more than color alone" |
| Screen readers | Each idea card is one element with a full label (title, type, where, cost, effort) plus custom actions: Pick, Not tonight, Rate, Edit. The rating bar is adjustable. Pairwise screens announce "Option 1 of 2". Reveals and turn changes are announced (iOS announcement, Android polite live region). Drag reorder has Move up and Move down actions. | [V] principle; [S] custom actions guidance |
| Gestures | Every swipe has a visible button. No action is reachable by gesture alone. | [V] HIG principle |
| Motion | Honor Reduce Motion and Prefer Cross-Fade (iOS) and Remove animations (Android). Replace flips and fly-outs with fades. Tighten springs. No auto-playing confetti. Animations are skippable. | [V] Apple practices; [M] Android setting |
| Haptics | An in-app toggle; haptics are never the only feedback | [V] |
| Dark mode | Full support. Supply light, dark and increased-contrast variants for every brand color. | [V] |
| Voice Control / Voice Access | Visible button text matches accessibility labels | [V] HIG mobility note |
| Cognitive load | Each decision step has one instruction line and a clear "what happens next". No countdown timers by default. | [U] best practice |
| App Store disclosure | Plan for Accessibility Nutrition Labels (VoiceOver, Voice Control, Larger Text, Dark Interface, Differentiate Without Color, Sufficient Contrast, Reduced Motion). Apple says they will become required for submissions over time; no date found. | [S] App Store Connect Help |
| EU | The European Accessibility Act has applied since 2025-06-28 to in-scope consumer services, including some mobile apps (for example e-commerce). Whether a subscription couples app is in scope needs legal review. | [S], [U] scope |

The 2026 Apple Design Award for Inclusivity went to Guitar Wiz, cited for Dynamic Type, Increased Contrast and color-independent design [V]. That is the bar to aim for.

### 5.10 Delight without dark patterns

**Haptics map**

| Moment | iOS | Android | Notes |
|---|---|---|---|
| Idea saved (share extension, quick add) | Notification success [V] | `CONFIRM` [M] | Once, with the visual check |
| Not tonight / Pass | Light impact [V] | `GESTURE_END` or none [M] | Subtle; frequent action |
| Cut (Three and cut) | Medium impact [V] | `CONFIRM` [M] | Paired with the card leaving |
| Rating bar step | Selection [V] | `SEGMENT_TICK` or `CLOCK_TICK` [M] | Very subtle; frequent |
| Reveal | Custom short pattern synced with the animation [V capability] | `VibrationEffect.Composition` primitives with fallback [V] | "Choose no haptics" over buzzy [V] |
| Match celebration | Notification success plus a soft custom tail | Rich primitives if supported | Rare by design |
| Error (offline save failed) | Notification error [V] | `REJECT` [M] | Pair with text |

**Micro-interactions**

- Cards lift slightly on press.
- A chip toggles with a shape change (M3E shape morph) [M] or a fill plus check (iOS).
- The turn token slides between avatars when the turn passes.
- Under reduced motion, everything becomes a crossfade.

**Celebrations**

- Only for meaningful firsts and matches: first decision, first night logged, both picked the same, the 10th night out.
- One celebration per session at most.
- Never block the UI. Tap to dismiss.

**Tone of voice**

- Warm, brief and playful, never cutesy at the cost of clarity.
- Gender-neutral and relationship-neutral ("your person", "partner", the partner's name).
- Never shame: "Not tonight", not "Rejected".
- Credit both partners in results: "You both liked this".

**Avoid these dark patterns**

- Streaks with loss aversion, and "don't break your streak" pushes.
- Confirmshaming ("No, I don't care about my relationship").
- Guilt notifications about the partner ("Sam has been waiting 2 days").
- Fake urgency.
- Spinning slot-machine loops (cap re-rolls).
- Charging both partners separately. Paired's model, where "one subscription will unlock premium for both partners", is the one to copy [S].
- Hiding cancel or unlink.

---

## 6. Reference apps: borrow and avoid

| App | Relevance | Borrow | Avoid | Status |
|---|---|---|---|---|
| **Paired** (and Twine, Unseal, Vibly) | Couples app | Answers sealed until both respond, then revealed. Invite by code or link. One subscription covers both partners. | Gating everything behind pairing. Heavy daily-habit pressure. | [S] |
| **Honeydue** | Couples finance | Per-item control of what the partner sees: a shared space with private corners. | Dense dashboards. | [M] |
| **Splitwise** | Shared ledger | You can add a person before they join. A clear balance view, adapted here as the fairness ledger ("you're even"). | Ads and upsell walls in core flows. | [M] |
| **Partiful** | Social invites | Links that work without installing. Personality and humor in templates. Clear RSVP-style choices with emoji plus text labels. A conflict warning. | Ambiguous icons. Inconsistent "More" menus (Pratt critique, 2026-09). | [S] |
| **Apple Invites** | Invites (launched February 2025) | Web RSVP for non-app users. | iOS-only creation, if copying the model. | [S] |
| **Beli** | Pairwise ranking of restaurants | Head-to-head comparisons build a ranked list with scores. "Too tough" and skip. | Comparing unlike categories. Tedium (reviewers ask to turn ranking off). Limit to the current filter and cap rounds. | [S] |
| **Letterboxd** (Apple TV App of the Year 2026) | Logging and rating films | Diary as history. Half-star ratings (10 levels). Lists. Year in review. Social proof without pressure. | Public-by-default social surfaces (keep ours private to two). | [V] award, [M] features |
| **WeDo, DateMatch, Cobble, DateNight** | Swipe-to-match date ideas | Mutual-like matching. Simultaneous swiping. | Infinite decks of generic ideas, and swipe-only input. Our list is the couple's own. | [S] |
| **Things 3** (Mac App of the Year 2026) | Calm, fast capture | Quick Entry speed. Restraint. Delightful but quiet motion. | None for us. | [V] award, [M] features |
| **(Not Boring) Camera** (iPhone App of the Year 2026) | Playful utility with Siri AI | Bold personality inside a tool. Siri AI actions. | Personality that hurts legibility. | [V] |
| **Moonlitt** (ADA 2026 Interaction) | Easy onboarding, strong Liquid Glass integration | Proof that native glass plus a custom content identity works. | None for us. | [V] |
| **grug** (ADA 2026 Delight and Fun) | Playful prompts | Humor in micro-copy. | Novelty that wears off; keep jokes rotating and sparse. | [V] |
| **setlog** (App Store Cultural Impact 2026) | Closed, small-circle social | Small circles, no public feed: same spirit as a two-person app. | None for us. | [V] |
| **Strava** (Play Best Cross-device 2026), **Riley** (Play Best Under the Radar 2026) | Cross-device craft; gentle mood tracking | Widgets and watch surfaces; gentle check-ins without guilt. | Social pressure mechanics (Strava kudos culture) in a couple context. | [V] awards, [U] lessons |

---

## 7. Pitfalls

1. **Custom tab bars and fake glass.** They look like iOS 18 on iOS 27. They ignore the user's transparency slider and do not move to the side on iPhone Duo [V].
2. **Glass in the content layer**, such as glass idea cards. Apple says no [V], and it hurts legibility.
3. **A toolbar stacked on the M3 navigation bar**, or a bottom app bar in new designs (deprecated) [S].
4. **Ignoring window classes.** Android 17 forces resizability on large screens for apps that target API 37 [V]. App Bubbles create tiny windows [V]. iPhone Duo has two size classes [V].
5. **Swipe-only actions.** They fail screen readers, Voice Control and discoverability [V/S].
6. **Tags in the capture path.** Required tags kill "add in seconds". Inferred chips must be optional.
7. **Clipboard snooping on launch.** It triggers iOS paste prompts and Android toasts [M]. Use paste buttons.
8. **Blocking capture on the network.** Save locally first and enrich later.
9. **Punitive "no".** Veto counts, "Sam rejected your idea" notifications and reasons-required dialogs.
10. **Async stalemates.** A decision waiting forever. Provide "Cancel decision", soft deadlines and a "nudge once" control.
11. **Spoilers.** Results in notification text or widget snapshots before the partner reveals.
12. **Silent shared-setting changes.** They erode trust. Always show who changed what.
13. **Rating fatigue.** More than 7 items per round, or forced 1 to 10 granularity for every item. Offer triage scoring.
14. **Notification overreach.** Each partner's "added an idea" sent individually.
15. **Over-expressive M3E.** Google's own research shows unstructured, label-free layouts hurt usability [V]. Keep lists as lists.
16. **Hard-coded font metrics on Android** (Android 18 OEM fonts) [V], and fixed-height cells that clip at 200 percent text.
17. **Deep links that break on install.** Firebase Dynamic Links are gone [S]. Test the code fallback first.
18. **Treating assistant integrations as an afterthought.** Siri AI favors App Schemas and Gemini uses AppFunctions [V]. Retrofitting parameterized actions later is costly.
19. **Building on beta behavior.** For example the iOS 27.3 nav bar fade, which is behind a flag [S].
20. **Surveillance creep.** Location, last-seen and read receipts in a couples app.

---

## 8. Open questions and items to verify

- Which App Schema domains exist in iOS 27, and does any fit "add an idea to a shared list"? [U] (WWDC26 session 240; App Intents docs.)
- Whether Expo Router native tabs on Android render the M3E flexible navigation bar, or older Material Components [U].
- WidgetKit push updates for refreshing widgets when the partner acts (I believe they exist since iOS 26) [M/U].
- Places and maps data terms: caching limits and attribution for Google Places, Apple Maps Server API, and movie or game databases [U].
- Open Graph and oEmbed availability for Instagram and TikTok links without login [U].
- Google Play target API deadline for 2027, and the reported Restore Credentials requirement [S/U].
- Apple's date for mandatory Accessibility Nutrition Labels [S: "over time"; no date found].
- Whether the EAA applies to this app's subscription purchase flow in the EU [U].
- Minimum OS versions for Expo SDK 58 and for the chosen feature set (native tabs features need iOS 26 or later) [U].
- Usability test: does the iOS bottom accessory work as "decision in progress" status? [U]

---

## 9. Sources

All pages seen on 2026-12-08 unless noted. "Supported" lists the claims each source backs.

**Apple (first-party)**

- Apple Developer, Design "What's new" (entries 2025-01 to 2026-11-06): https://developer.apple.com/design/whats-new/ Supported: the HIG change timeline, iPhone Duo guidance, iOS 27 UI kits, App Shortcuts and app schemas, Snippets, sheets update, emphasized Dynamic Type weights.
- HIG Tab bars (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/tab-bars.json Supported: floating glass, search tab, minimize, accessory, badges, navigation versus actions.
- HIG Designing for iPhone Duo (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/designing-for-iphone-duo.json Supported: side bars, size classes, reserved regions, layout advice.
- HIG Sheets (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/sheets.json
- HIG Toolbars (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/toolbars.json
- HIG Buttons (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/buttons.json
- HIG Materials (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/materials.json
- HIG Color (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/color.json
- HIG Motion (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/motion.json
- HIG Playing haptics (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/playing-haptics.json
- HIG Accessibility (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json
- HIG App Shortcuts (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/app-shortcuts.json
- HIG Widgets (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/widgets.json
- HIG Notifications (JSON): https://developer.apple.com/tutorials/data/design/human-interface-guidelines/notifications.json
- `UIDesignRequiresCompatibility` documentation: https://developer.apple.com/tutorials/data/documentation/bundleresources/information-property-list/uidesignrequirescompatibility.json
- Apple Newsroom, "Major updates for Apple's software platforms are now available" (2026-09-14): https://www.apple.com/newsroom/2026/09/major-updates-for-apples-software-platforms-are-now-available/
- Apple Newsroom, WWDC26 announcements (2026-06): https://www.apple.com/newsroom/2026/06/apple-unveils-next-generation-of-apple-intelligence-siri-ai-and-more/ (seen in search results only)
- Apple Newsroom, iPhone Duo (2026-09): https://www.apple.com/newsroom/2026/09/apple-unveils-iphone-duo/ (seen in search results only)
- Apple Newsroom, 2026 Apple Design Award winners (2026-06-02): https://www.apple.com/newsroom/2026/06/apple-reveals-winners-of-the-2026-apple-design-awards/
- Apple Newsroom, 2026 App Store Award winners (2026-12-03): https://www.apple.com/newsroom/2026/12/apple-reveals-the-winners-of-the-2026-app-store-awards/
- WWDC26 session 240, App Schemas and Siri (seen in search results; not watched): https://developer.apple.com/videos/play/wwdc2026/240/
- App Store Connect Help, Accessibility Nutrition Labels: https://developer.apple.com/help/app-store-connect/manage-app-accessibility/overview-of-accessibility-nutrition-labels (via search summary)

**Google and Android (first-party)**

- Android Developers Blog, "Android 17 is Here" (2026-06-16): https://developer.android.com/blog/posts/android-17-is-here
- Android 17 overview: https://developer.android.com/about/versions/17 and features: https://developer.android.com/about/versions/17/features
- Android Developers Blog, "The first beta of Android 18" (2026-12-04): https://developer.android.com/blog/posts/the-first-beta-of-android-18
- Android Developers Blog, "Agentic and Flexible" (2026-10-28): https://developer.android.com/blog/posts/build-it-your-way-a-next-era-of-android-development
- Compose Material 3 release notes (1.5.0 stable 2026-11-18): https://developer.android.com/jetpack/androidx/releases/compose-material3
- Material Design 3 in Compose: https://developer.android.com/develop/ui/compose/designsystems/material3
- Google Design, "Better, Easier, Emotional UX" (M3E research, 2025): https://design.google/library/expressive-material-design-google-research
- Android haptics design principles: https://developer.android.com/develop/ui/views/haptics/haptics-principles
- Android canonical widget layouts: https://developer.android.com/design/ui/mobile/guides/widgets/layouts
- Android Authentication and Onboarding design guidance: https://developer.android.com/design/ui/mobile/guides/patterns/onboarding
- Android Direct Share targets: https://developer.android.com/training/sharing/direct-share-targets (via search summary)
- Android App Links verification: https://developer.android.com/training/app-links/verify-applinks (via search summary)
- Restore Credentials: https://developer.android.com/identity/sign-in/restore-credentials (via search summary)
- AppFunctions overview: https://developer.android.com/ai/appfunctions (via search summary)
- Google Play Best of 2026 (2026-11-17): https://blog.google/products-and-platforms/platforms/google-play/best-of-play-awards-2026

**Frameworks (first-party)**

- Expo SDK 58 changelog (2026-10-15): https://expo.dev/changelog/sdk-58
- Expo SDK 56 changelog (2026-05-21): https://expo.dev/changelog/sdk-56
- Expo Router native tabs: https://docs.expo.dev/router/advanced/native-tabs/
- Expo UI: https://docs.expo.dev/versions/latest/sdk/ui/
- Expo Sharing (share extension option): https://docs.expo.dev/versions/latest/sdk/sharing/ (via search summary)
- Flutter blog, "Material and Cupertino decoupling are here" (2026-09-09): https://flutter.dev/blog/decoupling-material-cupertino
- flutter/flutter issue 170310 (Liquid Glass in Cupertino): https://github.com/flutter/flutter/issues/170310
- Kotlin docs, Liquid Glass with Compose Multiplatform (2026-07-21): https://kotlinlang.org/docs/multiplatform/ios-liquid-glass.html
- Kotlin docs, What's new in Compose Multiplatform 1.13: https://kotlinlang.org/docs/multiplatform/whats-new-compose-113.html

**Secondary**

- MacRumors, "Here's How Liquid Glass Is Changing in iOS 27" (2026-06-10): https://www.macrumors.com/2026/06/10/how-liquid-glass-is-changing-in-ios-27/
- MacRumors, "Apple Tests Bringing Back a Softer Side of Liquid Glass" (2026-11-17): https://macrumors.com/2026/11/17/apple-tests-softer-side-of-liquid-glass
- MacStories, iOS and iPadOS 27 review, page 2: https://www.macstories.net/stories/ios-and-ipados-27-review/2/
- 9to5Google, Material 3 Expressive toolbars (2025-05-18): https://9to5google.com/2025/05/18/material-3-expressive-toolbars/
- Android Headlines, Compose Material 3 Expressive stable (2026-12-02): https://www.androidheadlines.com/2026/12/compose-material-3-expressive-stable-material-2-deprecated.html
- Android Authority, Android 17 (release timing): https://www.androidauthority.com/android-17-3561251/ (via search summary)
- Nielsen Norman Group, "Mobile-App Onboarding" (2020-06-21): https://www.nngroup.com/articles/mobile-app-onboarding/
- IXD@Pratt, Design Critique: Partiful iOS app (2026-09-09): https://ixd.prattsi.org/2026/09/design-critique-partiful-ios-app/
- Long Beach Post and IXD@Pratt coverage of Beli ranking (via search summary): https://lbpost.com/esd/?p=74448 and https://ixd.prattsi.org/?p=23856
- Paired App Store listing (sealed answers, shared subscription; via search summary): https://apps.apple.com/gb/app/id1469609343
- Swipe-to-match apps, App Store listings (via search summary): WeDo https://apps.apple.com/us/app/-/id6757436887 ; DateMatch https://apps.apple.com/us/app/-/id6759534445
- MeasuringU, rating scale best practices (via search summary): https://measuringu.com/rating-scale-best-practices-8-topics-examined/
- Firebase Dynamic Links FAQ (shutdown): https://firebase.google.com/support/dynamic-links-faq (via search summary)
- European Accessibility Act overviews (via search summary): https://www.twobirds.com/en/insights/2025/eu-accessibility-deadline--the-european-accessibility-act-comes-into-force and https://nda.ie/eaa
