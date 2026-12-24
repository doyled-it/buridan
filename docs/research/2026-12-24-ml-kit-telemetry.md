# ML Kit barcode telemetry (finding 10)

Date: 2026-12-24. Status: fix built, phone check pending.

## What happens

The scanner screen uses `CameraView` from `expo-camera` 58.0.15. Its Android build pulls in the bundled
`com.google.mlkit:barcode-scanning:17.3.0`, `androidx.camera:camera-mlkit-vision` and (for the system
scanner activity, unused here) `play-services-code-scanner:16.1.0`
(`app/node_modules/expo-camera/android/build.gradle`, read 2026-12-24). ML Kit common code records usage
and diagnostic events through Google's datatransport (`TransportRuntime`, destination `cct`), which uploads
them to `firebaselogging.googleapis.com`. On the owner's phone logcat shows
`SQLiteEventStore: Storing event ... name=FIREBASE_ML_SDK for destination cct`.

Google documents the collection (device information for diagnostics and usage analytics) on the ML Kit
Android data disclosure page (developers.google.com/ml-kit/android-data-disclosure, last modified 14 May
2025, read 2026-12-24). It documents no opt-out switch for the bundled library, and the expo-camera
docs have no option either. A 2022 Stack Overflow answer disables it with reflection, which is fragile.

## Merged release manifest before the fix

Read from `processReleaseMainManifest` output of a scratch prebuild, 2026-12-24. Components in the merged
manifest that belong to the upload path:

- `com.google.android.datatransport.runtime.backends.TransportBackendDiscovery` (service, with meta-data
  `backend:com.google.android.datatransport.cct.CctBackendFactory`)
- `...scheduling.jobscheduling.JobInfoSchedulerService` (service)
- `...scheduling.jobscheduling.AlarmManagerSchedulerBroadcastReceiver` (receiver)

Also present and kept: `MlKitComponentDiscoveryService` with the barcode, vision-common and common
registrars, `MlKitInitProvider`, and the `com.google.mlkit.vision.DEPENDENCIES=barcode_ui` meta-data. The
scanner needs these; removing registrars risks a crash at start.

## Chosen fix

`app/plugins/with-no-telemetry.js` adds `tools:node="remove"` for `TransportBackendDiscovery`. Datatransport
looks up backends only through that service's meta-data, so with it gone there is no `cct` backend and no
upload target. The scheduler service and receiver are left alone: they only schedule retries, and removing
them could make the scheduling call throw at run time. `check_built_manifest` in
`app/scripts/build-common.sh` fails the build if `TransportBackendDiscovery` is in the built APK manifest.
No new dependency and no scanner swap.

## Not covered

- Events may still be written to datatransport's local SQLite store (the "Storing event" log can remain).
  Nothing is uploaded without a backend. This is the part to confirm on the phone.
- Behaviour with the backend missing is from reading datatransport's design, not a device run. The merged
  manifest after the fix (scratch prebuild, `processReleaseMainManifest`) no longer has
  `TransportBackendDiscovery`; the job service and alarm receiver remain.
- `play-services-code-scanner` (Google Play services scanner activity) is never launched by the app. It is
  absent from the screen path, and GrapheneOS has no Play services by default.
- ML Kit's Firebase Installations and Remote Config use were not observed in the merged manifest.
- `play-services-mlkit-document-scanner` 16.0.0-beta1 is also bundled by expo-camera by default. The app never
  calls it, and its events would go through the same `cct` backend that is now removed (review, 2026-12-24).
- Phone check to confirm: with the scanner open for a minute, logcat has no `CctTransportBackend` line and no
  upload to `firebaselogging.googleapis.com`. A local "Storing event" line may remain.
