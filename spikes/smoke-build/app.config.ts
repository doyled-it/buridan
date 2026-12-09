import fs from 'node:fs';

import type { ExpoConfig } from 'expo/config';

import { buildIdentity, KEYCHAIN_SERVICE, SECRET_KEY } from './src/identity';
import withAndroidShareActivity from './plugins/withAndroidShareActivity';
import withShareExtensionExtras from './plugins/withShareExtensionExtras';

const id = buildIdentity(process.env);

// Android: google-services.json is delivered as an EAS file environment variable (its value is a path
// on the build machine). The file is never committed. Without it the build still works, but FCM push
// cannot register, and the google-services Gradle plugin is not applied.
const googleServicesPath = process.env.GOOGLE_SERVICES_JSON?.trim();
const googleServicesFile =
  googleServicesPath && fs.existsSync(googleServicesPath) ? googleServicesPath : undefined;

// 'development' or 'production' APNs environment for the aps-environment entitlement.
const apsMode = process.env.APS_ENVIRONMENT === 'production' ? 'production' : 'development';

// Also the name shown for the share extension in the iOS share sheet.
const APP_NAME = 'Buridan Smoke';
// Android share target. 'activity' (default): a UI-less activity saves into the inbox and finishes, so the
// source app stays in front. 'main': expo-sharing's intent filter on the main activity, which brings the
// app to the front. Use 'main' as a fallback if the generated Kotlin ever fails to compile.
const androidShareMode = process.env.ANDROID_SHARE_MODE === 'main' ? 'main' : 'activity';

const IOS_DEPLOYMENT_TARGET = '18.0';
const ANDROID_MIN_SDK = 29;

const config: ExpoConfig = {
  name: APP_NAME,
  slug: 'buridan-smoke',
  version: '0.0.1',
  scheme: id.scheme,
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: id.bundleId,
    appleTeamId: id.appleTeamId,
    supportsTablet: false,
    buildNumber: '1',
    infoPlist: { ITSAppUsesNonExemptEncryption: false },
    entitlements: {
      // Shared keychain group, shared with the share extension (see plugins/withShareExtensionExtras.js).
      // $(AppIdentifierPrefix) is expanded by Xcode to "<TEAMID>." at build time.
      'keychain-access-groups': [id.keychainEntitlement],
    },
  },
  android: {
    package: id.androidPackage,
    versionCode: 1,
    ...(googleServicesFile ? { googleServicesFile } : {}),
  },
  // Expo accepts plugin functions at runtime (withStaticPlugin), but the ExpoConfig type only lists
  // strings, so the array is cast once here.
  plugins: [
    'expo-dev-client',
    [
      'expo-build-properties',
      {
        ios: { deploymentTarget: IOS_DEPLOYMENT_TARGET },
        android: { minSdkVersion: ANDROID_MIN_SDK },
      },
    ],
    ['expo-notifications', { mode: apsMode, defaultChannel: 'default' }],
    'expo-secure-store',
    [
      'expo-sharing',
      {
        ios: {
          enabled: true,
          extensionBundleIdentifier: id.extensionBundleId,
          appGroupId: id.appGroupId,
          activationRule: { supportsText: true, supportsWebUrlWithMaxCount: 1 },
        },
        android: { enabled: androidShareMode === 'main', singleShareMimeTypes: ['text/plain'] },
      },
    ],
    ...(androidShareMode === 'activity' ? [withAndroidShareActivity] : []),
    // Must stay AFTER expo-sharing (the plugin throws otherwise).
    [
      withShareExtensionExtras,
      {
        keychainEntitlement: id.keychainEntitlement,
        keychainService: KEYCHAIN_SERVICE,
        secretKey: SECRET_KEY,
        extensionDeploymentTarget: IOS_DEPLOYMENT_TARGET,
        extensionDisplayName: APP_NAME,
      },
    ],
  ] as unknown as ExpoConfig['plugins'],
  extra: {
    // Only set once the EAS project exists. A placeholder id makes every eas command fail.
    ...(id.easProjectId ? { eas: { projectId: id.easProjectId } } : {}),
    // Lets the app tell results of an older build from this one.
    builtAt: new Date().toISOString(),
    identity: {
      bundleId: id.bundleId,
      androidPackage: id.androidPackage,
      appleTeamId: id.appleTeamId,
      appGroupId: id.appGroupId,
      extensionBundleId: id.extensionBundleId,
      keychainAccessGroup: id.keychainAccessGroup,
      unset: id.unset,
    },
    googleServicesConfigured: Boolean(googleServicesFile),
  },
};

export default config;
