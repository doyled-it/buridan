// The ONE place where owner-specific identifiers are defined.
// Everything else (app config, plugins, runtime screens, tests) derives from here.
//
// This file is plain CommonJS JavaScript with JSDoc types on purpose: Expo loads app.config.ts and its
// config plugins in Node, which cannot require sibling .ts files. TypeScript still checks it (checkJs).

// The iOS bundle id and the Android package are the same hyphen-free string (owner decision 2026-12-09:
// Apple documents no character rule for App Group and keychain group ids, so no hyphen anywhere). Both are
// defined here and nowhere else. The env overrides can still make them differ.
/** iOS bundle id (the app group, extension id and keychain group are derived from it). */
const DEFAULT_IOS_BUNDLE_ID = 'com.doyledit.buridan.smoke';
/** Android package (no hyphens allowed). Use this one for the Firebase Android app. */
const DEFAULT_ANDROID_PACKAGE = 'com.doyledit.buridan.smoke';
/** Apple Developer Team ID (10 characters, not a secret). */
const DEFAULT_TEAM_ID = 'BT49H68QB4';

const URL_SCHEME = 'buridan-smoke';
/** Suffix of the shared keychain group, after the team id prefix. */
const KEYCHAIN_GROUP_SUFFIX_NAME = 'shared';
/** kSecAttrService used by expo-secure-store for the smoke items (the library default is "app"). */
const KEYCHAIN_SERVICE = 'buridan-smoke';
/** The SecureStore key (kSecAttrAccount) of the smoke item. */
const SECRET_KEY = 'smoke.secret';
/** File the iOS share extension writes into the app group container. */
const PROBE_FILE_NAME = 'buridan-extension-probe.json';
/** Folder (in the app group container on iOS, in the app files folder on Android) where shares are queued. */
const INBOX_DIR_NAME = 'buridan-inbox';
/** Where the app moves items after importing them. */
const IMPORTED_DIR_NAME = 'buridan-imported';
/** The value the app writes and the share extension must read back. */
const SECRET_VALUE = 'buridan-smoke-secret-v1';

/**
 * @typedef {Readonly<Record<string, string | undefined>>} EnvLike
 *
 * @typedef {object} Identity
 * @property {string} bundleId
 * @property {string} androidPackage
 * @property {string} appleTeamId
 * @property {string | undefined} easProjectId Undefined until the EAS project exists: a made-up id breaks every eas command.
 * @property {string} appGroupId
 * @property {string} extensionBundleId
 * @property {string} keychainEntitlement Entitlement value, expanded by Xcode at build time.
 * @property {string} keychainAccessGroup Runtime access group for expo-secure-store (team id prefix is literal).
 * @property {string} scheme
 * @property {{ easProjectId: boolean }} unset Values that are not known yet.
 */

// Apple bundle ids: alphanumerics, hyphens and periods (CFBundleIdentifier docs). Android: letters, digits,
// underscores. The defaults use no hyphen at all.
const BUNDLE_ID_RE = /^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z][A-Za-z0-9-]*)+$/;
const ANDROID_PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const TEAM_ID_RE = /^[A-Z0-9]{10}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** @param {string | undefined} value */
function clean(value) {
  const trimmed = value ? value.trim() : '';
  return trimmed ? trimmed : undefined;
}

/**
 * @param {EnvLike} env
 * @returns {Identity}
 */
function buildIdentity(env) {
  const bundleId = clean(env.BURIDAN_BUNDLE_ID) ?? DEFAULT_IOS_BUNDLE_ID;
  const androidPackage = clean(env.BURIDAN_ANDROID_PACKAGE) ?? DEFAULT_ANDROID_PACKAGE;
  const appleTeamId = clean(env.APPLE_TEAM_ID) ?? DEFAULT_TEAM_ID;
  // EAS_BUILD_PROJECT_ID is a built-in variable on the EAS build worker; it is only a fallback.
  const easProjectId = clean(env.EAS_PROJECT_ID) ?? clean(env.EAS_BUILD_PROJECT_ID);

  if (!BUNDLE_ID_RE.test(bundleId)) throw new Error(`Invalid bundle id: ${bundleId}`);
  if (!ANDROID_PACKAGE_RE.test(androidPackage)) throw new Error(`Invalid Android package: ${androidPackage}`);
  if (!TEAM_ID_RE.test(appleTeamId)) throw new Error(`Invalid Apple team id: ${appleTeamId}`);
  if (easProjectId !== undefined && !UUID_RE.test(easProjectId)) throw new Error(`Invalid EAS project id: ${easProjectId}`);

  const suffix = `${bundleId}.${KEYCHAIN_GROUP_SUFFIX_NAME}`;
  return {
    bundleId,
    androidPackage,
    appleTeamId,
    easProjectId,
    appGroupId: `group.${bundleId}`,
    extensionBundleId: `${bundleId}.ShareExtension`,
    keychainEntitlement: `$(AppIdentifierPrefix)${suffix}`,
    keychainAccessGroup: `${appleTeamId}.${suffix}`,
    scheme: URL_SCHEME,
    unset: { easProjectId: easProjectId === undefined },
  };
}

module.exports = {
  DEFAULT_IOS_BUNDLE_ID,
  DEFAULT_ANDROID_PACKAGE,
  DEFAULT_TEAM_ID,
  URL_SCHEME,
  KEYCHAIN_SERVICE,
  SECRET_KEY,
  PROBE_FILE_NAME,
  INBOX_DIR_NAME,
  IMPORTED_DIR_NAME,
  SECRET_VALUE,
  buildIdentity,
};
