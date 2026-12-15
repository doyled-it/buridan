// Plaintext local networking for the development relay, and nowhere else (app-runtime design 9).
//
// Only when `BURIDAN_DEV_RELAY=1` is set at prebuild:
//   - iOS: `NSAppTransportSecurity.NSAllowsLocalNetworking = true`. This is the narrowest ATS
//     exception: plain http and ws to IP addresses, unqualified names and `.local` hosts only. It is
//     never `NSAllowsArbitraryLoads`.
//   - Android: `android:usesCleartextTraffic="true"` on the application element.
//
// Without the variable the plugin does nothing to a fresh prebuild, and it removes exactly these two
// entries from an existing native project, so a release prebuild that reuses a directory left by a
// dev prebuild cannot ship them. The release and smoke variants never set the variable;
// `scripts/verify-backup.mjs` checks the prebuilt output for them.
//
// Plain CommonJS on purpose: Expo loads config plugins in Node.
const { AndroidConfig, withAndroidManifest, withInfoPlist } = require('expo/config-plugins');

const ATS_KEY = 'NSAppTransportSecurity';
const LOCAL_KEY = 'NSAllowsLocalNetworking';
const CLEARTEXT_ATTR = 'android:usesCleartextTraffic';

/** @type {(config: import('expo/config').ExpoConfig) => import('expo/config').ExpoConfig} */
function withDevNetwork(config) {
  // Read once, when the plugin is applied (not when its mods run).
  const enabled = process.env.BURIDAN_DEV_RELAY === '1';

  config = withInfoPlist(config, (cfg) => {
    const plist = cfg.modResults;
    if (enabled) {
      const ats = plist[ATS_KEY] && typeof plist[ATS_KEY] === 'object' ? plist[ATS_KEY] : {};
      ats[LOCAL_KEY] = true;
      plist[ATS_KEY] = ats;
    } else if (plist[ATS_KEY] && typeof plist[ATS_KEY] === 'object') {
      delete plist[ATS_KEY][LOCAL_KEY];
      if (Object.keys(plist[ATS_KEY]).length === 0) delete plist[ATS_KEY];
    }
    return cfg;
  });

  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    if (enabled) app.$[CLEARTEXT_ATTR] = 'true';
    else delete app.$[CLEARTEXT_ATTR];
    return cfg;
  });
}

module.exports = withDevNetwork;
