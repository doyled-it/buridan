// Pure text patches applied to the files that the expo-sharing config plugin generates.
// They throw when an anchor is missing, so a changed expo-sharing template fails the prebuild loudly
// instead of silently producing an extension without the keychain probe.

const { INBOX_DIR_NAME, PROBE_FILE_NAME } = require('../src/identity');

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
const OPEN_ANCHOR = '        openParentApp()\n';
const VIEW_WILL_APPEAR_ANCHOR = '    // Immediately start processing when view appears\n    handleShare()\n';
const DID_SELECT_COMMENT_ANCHOR =
  '    // This is called if the standard Apple UI "Post" button is pressed.\n' +
  '    // Since we are redirecting immediately in viewWillAppear, should never be reached,\n' +
  '    // but good to have.\n';
const LIFECYCLE_ANCHOR = '  // MARK: - Lifecycle\n';

/**
 * Turns the expo-sharing template from "save, then open the host app" into "show the compose sheet, and on
 * Save write an inbox item plus the keychain probe, then close without opening anything":
 * - viewWillAppear no longer processes the share immediately, so the sheet stays until Save is tapped
 *   (didSelectPost already calls handleShare);
 * - the UserDefaults write and the URL-scheme open are replaced by the inbox write, the probe and
 *   completeRequest.
 * @param {string} source
 * @param {ProbeConstants} constants
 * @returns {string}
 */
function patchExtensionSwift(source, constants) {
  if (source.includes('BuridanProbe')) return source; // idempotent
  for (const anchor of [CALL_ANCHOR, OPEN_ANCHOR, VIEW_WILL_APPEAR_ANCHOR, LIFECYCLE_ANCHOR, DID_SELECT_COMMENT_ANCHOR]) {
    if (!source.includes(anchor)) {
      throw new Error(`withShareExtensionExtras: anchor not found in ShareIntoViewController.swift: ${anchor.trim()}`);
    }
  }
  const patched = source
    .replace(VIEW_WILL_APPEAR_ANCHOR, '')
    .replace(
      DID_SELECT_COMMENT_ANCHOR,
      '    // Called when the sheet action button (Save, or Post) is tapped. This is now the ONLY entry point: the\n' +
        '    // sheet no longer processes the share on its own, and handleShare saves without opening the app.\n'
    )
    .replace(
      LIFECYCLE_ANCHOR,
      `  override func presentationAnimationDidFinish() {
    super.presentationAnimationDidFinish()
    // The compose sheet shows the shared text or page title (editable). Its action button says Save.
    navigationController?.navigationBar.topItem?.rightBarButtonItem?.title = "Save"
  }

${LIFECYCLE_ANCHOR}`
    )
    .replace(
      CALL_ANCHOR,
      `        BuridanInbox.save(payloads: payload, name: self.contentText ?? "", appGroupId: appGroupId)
        BuridanProbe.run(appGroupId: appGroupId, sharedCount: payload.count)
`
    )
    .replace(OPEN_ANCHOR, '        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)\n');
  // Imports belong at the top of the file.
  return `import Security\n${patched}\n${inboxSwift()}\n${probeSwift(constants)}`;
}

function inboxSwift() {
  return `// Added by plugins/withShareExtensionExtras.js (smoke build only).
// Inbox: one small JSON file per saved item in the app group container. The main app imports and removes
// them the next time it launches or comes to the foreground. No keys are needed to write an item.
enum BuridanInbox {
  static let dirName = "${INBOX_DIR_NAME}"

  static func save(payloads: [SharePayload], name: String, appGroupId: String) {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else {
      print("BuridanInbox: no app group container")
      return
    }
    var dir = container.appendingPathComponent(dirName, isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    // Spike hygiene for the plaintext queue: keep it out of device backups.
    var resourceValues = URLResourceValues()
    resourceValues.isExcludedFromBackup = true
    try? dir.setResourceValues(resourceValues)
    let savedAt = ISO8601DateFormatter().string(from: Date())
    for payload in payloads {
      let id = UUID().uuidString
      let item: [String: Any] = [
        "id": id,
        "savedAt": savedAt,
        "name": name.isEmpty ? payload.value : name,
        "kind": payload.type.rawValue,
        "value": payload.value,
      ]
      guard let data = try? JSONSerialization.data(withJSONObject: item, options: [.sortedKeys]) else { continue }
      try? data.write(to: dir.appendingPathComponent("\\(id).json"), options: [.atomic, .completeFileProtection])
    }
  }
}
`;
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
