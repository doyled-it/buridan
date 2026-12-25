// Stops the bundled ML Kit barcode scanner (reached through expo-camera) from uploading usage
// telemetry to Google. ML Kit queues events (`FIREBASE_ML_SDK`) through Google's datatransport and
// uploads them to firebaselogging.googleapis.com. Datatransport finds its upload backend (the `cct`
// factory) only through the metadata of `TransportBackendDiscovery`. With that service removed from
// the merged manifest there is no backend, so datatransport has nowhere to send an event and drops it.
//
// The plugin adds `tools:node="remove"` for that service, which the manifest merger applies to the
// copy contributed by the library. `scripts/build-common.sh` (`check_built_manifest`) fails the
// build if the component is still in the built manifest.
//
// Plain CommonJS on purpose: Expo loads config plugins in Node.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const TOOLS_NS = 'http://schemas.android.com/tools';
const REMOVED_SERVICES = [
  'com.google.android.datatransport.runtime.backends.TransportBackendDiscovery',
];

/** @type {(config: import('expo/config').ExpoConfig) => import('expo/config').ExpoConfig} */
function withNoTelemetry(config) {
  return withAndroidManifest(config, (cfg) => {
    cfg.modResults.manifest.$['xmlns:tools'] = TOOLS_NS;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const services = app.service ?? [];
    for (const name of REMOVED_SERVICES) {
      const existing = services.find((s) => s.$['android:name'] === name);
      if (existing) existing.$['tools:node'] = 'remove';
      else services.push({ $: { 'android:name': name, 'tools:node': 'remove' } });
    }
    app.service = services;
    return cfg;
  });
}

module.exports = withNoTelemetry;
