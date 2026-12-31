// Local config plugin for the smoke build. It runs AFTER expo-sharing and adds what expo-sharing
// does not do: the keychain-access-groups entitlement and an Info.plist key on the share extension,
// a keychain read probe in the extension's Swift, and an iOS 18 deployment target for the extension.
// Plain CommonJS on purpose: Expo loads config plugins in Node, which cannot require .ts siblings.
const fs = require('node:fs');
const path = require('node:path');

const plist = require('@expo/plist').default;
const { withFinalizedMod } = require('expo/config-plugins');

const {
  INFO_PLIST_KEY,
  addUnique,
  patchExtensionDeploymentTarget,
  patchExtensionDeviceFamily,
  patchExtensionSwift,
} = require('./patches');

const KEYCHAIN_KEY = 'keychain-access-groups';
const EXTENSION_TARGET = 'expo-sharing-extension'; // fixed by expo-sharing (plugin/src/withShareExtension.ts)
const EXPO_SHARING_DEPLOYMENT_TARGET = '16.4'; // hardcoded by expo-sharing

/**
 * @typedef {object} Props
 * @property {string} keychainEntitlement
 * @property {string} keychainService
 * @property {string} secretKey
 * @property {string} extensionDeploymentTarget
 * @property {string} extensionDisplayName Name shown in the iOS share sheet.
 */

/** @type {(config: import('expo/config').ExpoConfig, props: Props) => import('expo/config').ExpoConfig} */
function withShareExtensionExtras(config, props) {
  // 1. Declare the keychain group for EAS credentials (the extension entry is created by expo-sharing).
  /** @type {any} */
  const extra = config.extra;
  /** @type {{ targetName: string, entitlements: Record<string, unknown> }[] | undefined} */
  const extensions = extra?.eas?.build?.experimental?.ios?.appExtensions;
  const entry = extensions?.find((e) => e.targetName === EXTENSION_TARGET);
  if (!entry) {
    throw new Error('withShareExtensionExtras: put this plugin AFTER expo-sharing in the plugins list');
  }
  entry.entitlements[KEYCHAIN_KEY] = addUnique(entry.entitlements[KEYCHAIN_KEY], props.keychainEntitlement);

  // 2. Patch the generated files after every other mod has run.
  return withFinalizedMod(config, [
    'ios',
    async (cfg) => {
      const root = cfg.modRequest.platformProjectRoot;
      const dir = path.join(root, EXTENSION_TARGET);

      const entPath = path.join(dir, `${EXTENSION_TARGET}.entitlements`);
      const ent = plist.parse(fs.readFileSync(entPath, 'utf8'));
      ent[KEYCHAIN_KEY] = addUnique(ent[KEYCHAIN_KEY], props.keychainEntitlement);
      fs.writeFileSync(entPath, plist.build(ent));

      const infoPath = path.join(dir, 'Info.plist');
      const info = plist.parse(fs.readFileSync(infoPath, 'utf8'));
      info[INFO_PLIST_KEY] = props.keychainEntitlement;
      // expo-sharing leaves this as $(PRODUCT_NAME), which is "expo-sharing-extension" in the share sheet.
      info.CFBundleDisplayName = props.extensionDisplayName;
      fs.writeFileSync(infoPath, plist.build(info));

      const swiftPath = path.join(dir, 'ShareIntoViewController.swift');
      fs.writeFileSync(
        swiftPath,
        patchExtensionSwift(fs.readFileSync(swiftPath, 'utf8'), {
          keychainService: props.keychainService,
          secretKey: props.secretKey,
        })
      );

      const xcodeproj = fs.readdirSync(root).find((name) => name.endsWith('.xcodeproj'));
      if (!xcodeproj) throw new Error('withShareExtensionExtras: no .xcodeproj found');
      const pbxPath = path.join(root, xcodeproj, 'project.pbxproj');
      fs.writeFileSync(
        pbxPath,
        patchExtensionDeviceFamily(
          patchExtensionDeploymentTarget(
            fs.readFileSync(pbxPath, 'utf8'),
            EXPO_SHARING_DEPLOYMENT_TARGET,
            props.extensionDeploymentTarget
          )
        )
      );
      return cfg;
    },
  ]);
}

module.exports = withShareExtensionExtras;
