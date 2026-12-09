// The ONE place where owner-specific identifiers are defined.
// Everything else (app config, plugins, runtime screens, tests) derives from here.
//
// This file is plain CommonJS JavaScript with JSDoc types on purpose: Expo loads app.config.ts and its
// config plugins in Node, which cannot require sibling .ts files. TypeScript still checks it (checkJs).

/** Placeholder bundle id / Android package. Registering a real one with Apple and Google is outward-facing. */
const PLACEHOLDER_BUNDLE_ID = 'com.example.buridan.smoke';
/** Placeholder Apple team id. A real one is 10 upper-case letters or digits. */
const PLACEHOLDER_TEAM_ID = 'TEAMID0000';

const URL_SCHEME = 'buridan-smoke';
/** Suffix of the shared keychain group, after the team id prefix. */
const KEYCHAIN_GROUP_SUFFIX_NAME = 'shared';
/** kSecAttrService used by expo-secure-store for the smoke items (the library default is "app"). */
const KEYCHAIN_SERVICE = 'buridan-smoke';
/** The SecureStore key (kSecAttrAccount) of the smoke item. */
const SECRET_KEY = 'smoke.secret';
/** File the iOS share extension writes into the app group container. */
const PROBE_FILE_NAME = 'buridan-extension-probe.json';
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
 * @property {{ bundleId: boolean, appleTeamId: boolean, easProjectId: boolean }} placeholders
 */

const BUNDLE_ID_RE = /^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z][A-Za-z0-9-]*)+$/;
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
  const bundleId = clean(env.BURIDAN_BUNDLE_ID) ?? PLACEHOLDER_BUNDLE_ID;
  const androidPackage = clean(env.BURIDAN_ANDROID_PACKAGE) ?? bundleId;
  const appleTeamId = clean(env.APPLE_TEAM_ID) ?? PLACEHOLDER_TEAM_ID;
  // EAS_BUILD_PROJECT_ID is a built-in variable on the EAS build worker; it is only a fallback.
  const easProjectId = clean(env.EAS_PROJECT_ID) ?? clean(env.EAS_BUILD_PROJECT_ID);

  if (!BUNDLE_ID_RE.test(bundleId)) throw new Error(`Invalid bundle id: ${bundleId}`);
  if (!BUNDLE_ID_RE.test(androidPackage)) throw new Error(`Invalid Android package: ${androidPackage}`);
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
    placeholders: {
      bundleId: bundleId === PLACEHOLDER_BUNDLE_ID,
      appleTeamId: appleTeamId === PLACEHOLDER_TEAM_ID,
      easProjectId: easProjectId === undefined,
    },
  };
}

module.exports = {
  PLACEHOLDER_BUNDLE_ID,
  PLACEHOLDER_TEAM_ID,
  URL_SCHEME,
  KEYCHAIN_SERVICE,
  SECRET_KEY,
  PROBE_FILE_NAME,
  SECRET_VALUE,
  buildIdentity,
};
