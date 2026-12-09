#!/usr/bin/env node
// Inspects a generated native project (from scripts/prebuild-scratch.mjs) and fails if anything
// the smoke build depends on is missing. Usage: node scripts/verify-prebuild.mjs [dir] [--expect-google-services]
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const expectGoogle = args.includes('--expect-google-services');
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(here, '..', '.scratch', 'prebuild'));
const ios = path.join(dir, 'ios');
const droid = path.join(dir, 'android');

const bundle = process.env.BURIDAN_BUNDLE_ID ?? 'com.doyled-it.buridan.smoke';
const androidShareMode = process.env.ANDROID_SHARE_MODE === 'main' ? 'main' : 'activity';
const androidPackage = process.env.BURIDAN_ANDROID_PACKAGE ?? 'com.doyledit.buridan.smoke';
const group = `group.${bundle}`;
const keychain = `$(AppIdentifierPrefix)${bundle}.shared`;

const read = (p) => readFileSync(p, 'utf8');
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : detail ? `  (${detail})` : ''}`);
  if (!ok) failures += 1;
}
const has = (text, ...needles) => needles.every((n) => text.includes(n));

const appDir = readdirSync(ios).find((d) => existsSync(path.join(ios, d, `${d}.entitlements`)));
const appEnt = read(path.join(ios, appDir, `${appDir}.entitlements`));
const extDir = path.join(ios, 'expo-sharing-extension');
const extEnt = read(path.join(extDir, 'expo-sharing-extension.entitlements'));
const extInfo = read(path.join(extDir, 'Info.plist'));
const swift = read(path.join(extDir, 'ShareIntoViewController.swift'));
const pbx = read(path.join(ios, readdirSync(ios).find((d) => d.endsWith('.xcodeproj')), 'project.pbxproj'));

check('app entitlement: app group', has(appEnt, 'com.apple.security.application-groups', group));
check('app entitlement: keychain access group', has(appEnt, 'keychain-access-groups', keychain));
check('app entitlement: aps-environment', has(appEnt, 'aps-environment'));
check('extension entitlement: app group', has(extEnt, 'com.apple.security.application-groups', group));
check('extension entitlement: keychain access group', has(extEnt, 'keychain-access-groups', keychain));
check('extension Info.plist: share-services point', has(extInfo, 'com.apple.share-services', 'ShareIntoViewController'));
check('extension Info.plist: activation rule text and URL', has(extInfo, 'NSExtensionActivationSupportsText', 'NSExtensionActivationSupportsWebURLWithMaxCount'));
check('extension Info.plist: keychain group key', has(extInfo, 'BuridanKeychainGroup', keychain));
check('extension Info.plist: app group id', has(extInfo, '<key>AppGroupId</key>', group));
check('extension Info.plist: share sheet name', has(extInfo, '<key>CFBundleDisplayName</key>', '<string>Buridan Smoke</string>'));
check('extension Swift: probe queries the :no-auth service', has(swift, 'static let service = "buridan-smoke:no-auth"'));
check('extension Swift: import Security at top', swift.startsWith('import Security\n'));
check('extension Swift: Save writes inbox item and probe, then completes', has(swift, 'BuridanInbox.save(payloads: payload', 'enum BuridanInbox', 'static let dirName = "buridan-inbox"'));
const saveBlock = swift.slice(swift.indexOf('BuridanInbox.save(payloads'), swift.indexOf('} else {', swift.indexOf('BuridanInbox.save(payloads')));
check('extension Swift: Save closes the sheet and never opens the host app', has(saveBlock, 'BuridanProbe.run', 'completeRequest') && !/openParentApp|saveToUserDefaults/.test(saveBlock));
check('extension Swift: sheet waits for Save (viewWillAppear does not process)', !/handleShare\(\)\n\s*super\.viewWillAppear/.test(swift));
check('extension Swift: inbox is file-protected and excluded from backup', has(swift, 'options: [.atomic, .completeFileProtection]', 'isExcludedFromBackup = true'));
check('extension Swift: stale didSelectPost comment replaced', !swift.includes('should never be reached'));
check('extension Swift: action button titled Save', has(swift, 'override func presentationAnimationDidFinish', 'title = "Save"'));
check('extension Swift: probe patched in', has(swift, 'enum BuridanProbe', 'BuridanProbe.run(appGroupId'));
check('xcode: extension target exists as app-extension', has(pbx, 'name = expo-sharing-extension;', 'com.apple.product-type.app-extension'));
check('xcode: extension bundle id', pbx.includes(`PRODUCT_BUNDLE_IDENTIFIER = "${bundle}.ShareExtension";`));
check('xcode: extension deployment target 18.0', pbx.includes('IPHONEOS_DEPLOYMENT_TARGET = "18.0";') && !pbx.includes('IPHONEOS_DEPLOYMENT_TARGET = "16.4";'));
check('xcode: extension is iPhone only like the app', !pbx.includes('TARGETED_DEVICE_FAMILY = "1,2";'));
check('xcode: app deployment target 18.0', pbx.includes('IPHONEOS_DEPLOYMENT_TARGET = 18.0;'));
check('xcode: extension embedded in app', has(pbx, 'expo-sharing-extension.appex in Embed Foundation Extensions'));
check('xcode: extension has its entitlements file', pbx.includes('CODE_SIGN_ENTITLEMENTS = "expo-sharing-extension/expo-sharing-extension.entitlements"'));

const manifest = read(path.join(droid, 'app/src/main/AndroidManifest.xml'));
const gradleApp = read(path.join(droid, 'app/build.gradle'));
check('android: SEND text/plain intent filter', has(manifest, 'android.intent.action.SEND"', 'android:mimeType="text/plain"'));
check('android: applicationId is the hyphen-free package', gradleApp.includes(`applicationId '${androidPackage}'`));
check('android: default notification channel meta-data', has(manifest, 'default_notification_channel_id'));
if (androidShareMode === 'activity') {
  const kt = path.join(droid, 'app/src/main/java', ...androidPackage.split('.'), 'ShareReceiverActivity.kt');
  check('android: share activity Kotlin file generated', existsSync(kt) && read(kt).startsWith(`package ${androidPackage}\n`));
  check('android: Kotlin writes millisecond timestamps', existsSync(kt) && read(kt).includes('Instant.ofEpochMilli(System.currentTimeMillis())'));
  check('android: share activity is a task-less translucent SEND text/plain target', has(manifest, 'android:name=".ShareReceiverActivity"', 'Theme.Translucent.NoTitleBar', 'android:taskAffinity=""', 'android:excludeFromRecents="true"'));
  const main = manifest.slice(manifest.indexOf('android:name=".MainActivity"'), manifest.indexOf('</activity>', manifest.indexOf('android:name=".MainActivity"')));
  check('android: main activity does not take the share (app stays in the background)', !main.includes('android.intent.action.SEND'));
}
const gsApplied = gradleApp.includes('com.google.gms.google-services');
check(`android: google-services plugin ${expectGoogle ? 'applied' : 'NOT applied'} (file ${expectGoogle ? 'present' : 'absent'})`, gsApplied === expectGoogle);

console.log(failures === 0 ? '\nAll native checks passed.' : `\n${failures} native check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
