// Adds a UI-less share target activity so sharing text to the app saves it without opening the app.
// Plain CommonJS on purpose (Expo loads config plugins in Node).
const fs = require('node:fs');
const path = require('node:path');

const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const { ACTIVITY_NAME, shareActivityKotlin, shareActivityManifestEntry } = require('./androidShare');

/** @type {(config: import('expo/config').ExpoConfig) => import('expo/config').ExpoConfig} */
function withAndroidShareActivity(config) {
  const packageName = config.android?.package;
  if (!packageName) throw new Error('withAndroidShareActivity: android.package is required');

  config = withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const activities = app.activity ?? [];
    if (!activities.some((a) => a.$['android:name'] === ACTIVITY_NAME)) {
      activities.push(/** @type {any} */ (shareActivityManifestEntry()));
    }
    app.activity = activities;
    return cfg;
  });

  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/java', ...packageName.split('.'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ShareReceiverActivity.kt'), shareActivityKotlin(packageName));
      return cfg;
    },
  ]);
}

module.exports = withAndroidShareActivity;
