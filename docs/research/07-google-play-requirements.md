# Google Play product requirements (2026-12-09)

Source: a Google Play developer update email the owner received on
2026-12-09. Recheck the Play Console "Product Requirements" documentation for
the exact thresholds before the store build; they are volatile.

## What changes

From **February 15, 2027**, Google Play may reduce visibility, limit updates or
pause new installs for apps that miss two new product requirements:

- **Memory.** Anonymous RSS plus swap, and bitmap memory, must stay below the
  documented 90th percentile (P90) thresholds on phones and tablets. Android
  may also slow or kill apps over its new memory limits. Play Console shows the
  daily P90 figures under Android vitals.
- **DEX code.** Apps with more than 10 MB of DEX code must reach at least 25%
  coverage across optimization, shrinking and obfuscation (R8 or another
  shrinker). Play Console's app bundle explorer shows the DEX size per bundle.

The same email clarifies that the Deceptive Behavior policy now names
government seals among prohibited items. Buridan uses none.

## What it means for Buridan

- The Play store build at `launch-site` comes after February 15, 2027, so both
  requirements apply from the first upload.
- The Java and Kotlin code of React Native, Expo modules and native libraries
  can pass 10 MB of DEX. Turn on R8 minification and resource shrinking for
  Android release builds, check the DEX size in the bundle explorer, and keep
  the ProGuard rules the libraries need.
- Bitmap memory matters for the mascot art and idea images. Free images when a
  screen is hidden and size them to the view.
- Android vitals only report on installs from Play. The GrapheneOS direct
  install during `first-use` gives no vitals, so profile memory locally there
  (Android Studio profiler or `adb shell dumpsys meminfo`) and read vitals
  after an internal testing track.
