// Pure text patches applied to the files that the expo-sharing config plugin generates.
// They throw when an anchor is missing, so a changed expo-sharing template fails the prebuild loudly
// instead of silently producing an extension without the keychain probe.

const { PROBE_FILE_NAME } = require('../src/identity');

const INFO_PLIST_KEY = 'BuridanKeychainGroup';

/**
 * expo-secure-store appends ":no-auth" (or ":auth") to kSecAttrService, depending on the
 * requireAuthentication option (ios/SecureStoreModule.swift, query(with:)). The app writes with
 * requireAuthentication unset (false), so the stored service is "<keychainService>:no-auth".
 * plugins/patches.test.ts asserts this against the installed library source.
 */
const SECURE_STORE_NO_AUTH_SUFFIX = ':no-auth';

/** @typedef {{ keychainService: string, secretKey: string }} ProbeConstants */

const CALL_ANCHOR = '        saveToUserDefaults(payload)\n';

/**
 * @param {string} source
 * @param {ProbeConstants} constants
 * @returns {string}
 */
function patchExtensionSwift(source, constants) {
  if (source.includes('BuridanProbe')) return source; // idempotent
  if (!source.includes(CALL_ANCHOR)) {
    throw new Error('withShareExtensionExtras: saveToUserDefaults anchor not found in ShareIntoViewController.swift');
  }
  const withCall = source.replace(
    CALL_ANCHOR,
    `${CALL_ANCHOR}        BuridanProbe.run(appGroupId: appGroupId, sharedCount: payload.count)\n`
  );
  // Imports belong at the top of the file.
  return `import Security\n${withCall}\n${probeSwift(constants)}`;
}

/** @param {ProbeConstants} constants */
function probeSwift({ keychainService, secretKey }) {
  return `// Added by plugins/withShareExtensionExtras.js (smoke build only).
// Reads the shared keychain item the main app wrote with expo-secure-store and records the result
// as a JSON file in the app group container, where the main app reads it with expo-file-system.
enum BuridanProbe {
  static let service = "${keychainService}${SECURE_STORE_NO_AUTH_SUFFIX}"
  static let account = "${secretKey}"
  static let fileName = "${PROBE_FILE_NAME}"

  static func run(appGroupId: String, sharedCount: Int) {
    let group = Bundle.main.object(forInfoDictionaryKey: "${INFO_PLIST_KEY}") as? String ?? ""
    let result: [String: Any] = [
      "ranAt": ISO8601DateFormatter().string(from: Date()),
      "sharedCount": sharedCount,
      "keychainGroup": group,
      "withGroup": read(group: group.isEmpty ? nil : group),
      "withoutGroup": read(group: nil),
    ]
    guard
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId),
      let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
    else {
      print("BuridanProbe: could not write probe file")
      return
    }
    try? data.write(to: container.appendingPathComponent(fileName), options: .atomic)
  }

  // Same query as expo-secure-store builds for a no-auth item: service with the ":no-auth" suffix,
  // generic and account as UTF-8 Data, generic password class.
  private static func read(group: String?) -> [String: Any] {
    let key = Data(account.utf8)
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrGeneric as String: key,
      kSecAttrAccount as String: key,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: true,
    ]
    if let group = group {
      query[kSecAttrAccessGroup as String] = group
    }
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    var out: [String: Any] = ["status": Int(status)]
    if status == errSecSuccess, let data = item as? Data, let text = String(data: data, encoding: .utf8) {
      out["value"] = text
    }
    return out
  }
}
`;
}

/** Set IPHONEOS_DEPLOYMENT_TARGET for the share extension target only (expo-sharing hardcodes 16.4). */
/**
 * @param {string} pbxproj
 * @param {string} from
 * @param {string} to
 * @returns {string}
 */
function patchExtensionDeploymentTarget(pbxproj, from, to) {
  const needle = `IPHONEOS_DEPLOYMENT_TARGET = "${from}";`;
  if (!pbxproj.includes(needle)) {
    throw new Error(`withShareExtensionExtras: ${needle} not found in project.pbxproj`);
  }
  return pbxproj.split(needle).join(`IPHONEOS_DEPLOYMENT_TARGET = "${to}";`);
}

/**
 * The extension target is iPhone only, like the app (expo-sharing hardcodes "1,2").
 * @param {string} pbxproj
 * @returns {string}
 */
function patchExtensionDeviceFamily(pbxproj) {
  const needle = 'TARGETED_DEVICE_FAMILY = "1,2";';
  if (!pbxproj.includes(needle)) {
    throw new Error(`withShareExtensionExtras: ${needle} not found in project.pbxproj`);
  }
  return pbxproj.split(needle).join('TARGETED_DEVICE_FAMILY = "1";');
}

/**
 * @param {unknown} list
 * @param {string} value
 * @returns {string[]}
 */
function addUnique(list, value) {
  const arr = Array.isArray(list) ? /** @type {string[]} */ (list) : [];
  return arr.includes(value) ? arr : [...arr, value];
}

module.exports = {
  INFO_PLIST_KEY,
  SECURE_STORE_NO_AUTH_SUFFIX,
  patchExtensionSwift,
  patchExtensionDeploymentTarget,
  patchExtensionDeviceFamily,
  addUnique,
};
