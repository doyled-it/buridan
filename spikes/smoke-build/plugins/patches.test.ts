import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  addUnique,
  patchExtensionDeploymentTarget,
  patchExtensionDeviceFamily,
  patchExtensionSwift,
  SECURE_STORE_NO_AUTH_SUFFIX,
} from './patches';

// These tests read the INSTALLED libraries, so a version bump that changes what the patches depend on
// fails `npm test` instead of silently breaking the phone test.
const modules = path.join(__dirname, '..', 'node_modules');
const templatePath = path.join(modules, 'expo-sharing', 'plugin', 'template-files', 'ios', 'ShareIntoViewController.swift');
const secureStorePath = path.join(modules, 'expo-secure-store', 'ios', 'SecureStoreModule.swift');
const template = fs.readFileSync(templatePath, 'utf8');
const secureStore = fs.readFileSync(secureStorePath, 'utf8');
const constants = { keychainService: 'svc', secretKey: 'key' };

test('swift patch applies to the installed expo-sharing template', () => {
  const out = patchExtensionSwift(template, constants);
  // Save writes the inbox item and the probe, then closes the sheet; it never opens the host app.
  const saveBlock = out.slice(out.indexOf('BuridanInbox.save(payloads'), out.indexOf('} else {', out.indexOf('BuridanInbox.save(payloads')));
  assert.match(saveBlock, /BuridanProbe\.run/);
  assert.match(saveBlock, /completeRequest/);
  assert.doesNotMatch(saveBlock, /openParentApp|saveToUserDefaults/);
  assert.doesNotMatch(out, /\n {4}handleShare\(\)\n {4}super\.viewWillAppear/, 'sheet must wait for Save');
  assert.match(out, /override func presentationAnimationDidFinish/);
  assert.match(out, /enum BuridanInbox/);
  assert.match(out, /options: \[\.atomic, \.completeFileProtection\]/, 'inbox files are file-protected');
  assert.match(out, /isExcludedFromBackup = true/);
  assert.doesNotMatch(out, /should never be reached/);
  assert.match(out, /static let dirName = "buridan-inbox"/);
  assert.ok(out.startsWith('import Security\n'), 'import Security is at the top');
  assert.equal(out.split('import Security').length - 1, 1);
  assert.match(out, /static let service = "svc:no-auth"/);
  assert.match(out, /static let account = "key"/);
  assert.match(out, /buridan-extension-probe\.json/);
  assert.doesNotMatch(out, /kCFBooleanTrue/);
});

test('swift patch is idempotent and fails loudly without its anchor', () => {
  const once = patchExtensionSwift(template, constants);
  assert.equal(patchExtensionSwift(once, constants), once);
  assert.throws(() => patchExtensionSwift('class X {}', constants), /anchor not found/);
});

test('installed expo-sharing template still has what the plugin relies on', () => {
  assert.match(template, /Bundle\.main\.object\(forInfoDictionaryKey: "AppGroupId"\)/);
  assert.match(template, /override func didSelectPost\(\)/);
  assert.match(template, /handleShare\(\)/);
});

test('expo-secure-store builds the service name the probe queries', () => {
  // query(with:) appends ":auth" or ":no-auth" depending on requireAuthentication.
  assert.match(secureStore, /service\.append\(":\\\(requireAuthentication \? "auth" : "no-auth"\)"\)/);
  assert.equal(SECURE_STORE_NO_AUTH_SUFFIX, ':no-auth');
  // set() writes with the caller's requireAuthentication, which the app leaves false.
  assert.match(secureStore, /query\(with: key, options: options, requireAuthentication: options\.requireAuthentication\)/);
  // The account and generic attributes are the key as UTF-8 Data, as the probe assumes.
  assert.match(secureStore, /let encodedKey = Data\(key\.utf8\)/);
  assert.match(secureStore, /kSecAttrAccessGroup as String\] = accessGroup/);
});

test('the app never asks for authentication when it writes the smoke secret', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'secret.ts'), 'utf8');
  assert.doesNotMatch(src, /requireAuthentication/);
});

test('deployment target patch replaces every occurrence and fails when absent', () => {
  const pbx = 'a IPHONEOS_DEPLOYMENT_TARGET = "16.4"; b IPHONEOS_DEPLOYMENT_TARGET = "16.4"; c';
  assert.equal(
    patchExtensionDeploymentTarget(pbx, '16.4', '18.0'),
    'a IPHONEOS_DEPLOYMENT_TARGET = "18.0"; b IPHONEOS_DEPLOYMENT_TARGET = "18.0"; c'
  );
  assert.throws(() => patchExtensionDeploymentTarget('nothing', '16.4', '18.0'));
});

test('device family patch makes the extension iPhone only', () => {
  const pbx = 'x TARGETED_DEVICE_FAMILY = "1,2"; y TARGETED_DEVICE_FAMILY = "1"; z';
  assert.equal(patchExtensionDeviceFamily(pbx), 'x TARGETED_DEVICE_FAMILY = "1"; y TARGETED_DEVICE_FAMILY = "1"; z');
  assert.throws(() => patchExtensionDeviceFamily('nothing'));
});

test('addUnique appends once', () => {
  assert.deepEqual(addUnique(undefined, 'a'), ['a']);
  assert.deepEqual(addUnique(['a'], 'a'), ['a']);
  assert.deepEqual(addUnique(['a'], 'b'), ['a', 'b']);
});
