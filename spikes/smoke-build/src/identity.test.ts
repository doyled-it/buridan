import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildIdentity, DEFAULT_IOS_BUNDLE_ID } from './identity';

test('defaults are the real ids and nothing is a placeholder', () => {
  const id = buildIdentity({});
  assert.equal(id.bundleId, DEFAULT_IOS_BUNDLE_ID);
  assert.equal(id.bundleId, 'com.doyledit.buridan.smoke');
  assert.equal(id.androidPackage, 'com.doyledit.buridan.smoke');
  assert.equal(id.appleTeamId, 'BT49H68QB4');
  assert.equal(id.easProjectId, undefined, 'no made-up project id: it would break every eas command');
  assert.deepEqual(id.unset, { easProjectId: true });
});

test('derives group ids from the iOS bundle id only', () => {
  const id = buildIdentity({});
  assert.equal(id.appGroupId, 'group.com.doyledit.buridan.smoke');
  assert.equal(id.extensionBundleId, 'com.doyledit.buridan.smoke.ShareExtension');
  assert.equal(id.keychainEntitlement, '$(AppIdentifierPrefix)com.doyledit.buridan.smoke.shared');
  assert.equal(id.keychainAccessGroup, 'BT49H68QB4.com.doyledit.buridan.smoke.shared');
});

test('the iOS and Android ids are the same hyphen-free string', () => {
  const id = buildIdentity({});
  assert.doesNotMatch(id.androidPackage, /-/);
  assert.doesNotMatch(id.bundleId, /-/);
  assert.equal(id.androidPackage, id.bundleId);
  assert.throws(() => buildIdentity({ BURIDAN_ANDROID_PACKAGE: 'com.doyled-it.x' }));
});

test('env overrides work and blank values fall back to the defaults', () => {
  const id = buildIdentity({ BURIDAN_BUNDLE_ID: 'app.example.couple', BURIDAN_ANDROID_PACKAGE: 'app.example.android', APPLE_TEAM_ID: 'ABCDE12345' });
  assert.equal(id.appGroupId, 'group.app.example.couple');
  assert.equal(id.androidPackage, 'app.example.android');
  assert.equal(id.keychainAccessGroup, 'ABCDE12345.app.example.couple.shared');
  assert.equal(buildIdentity({ BURIDAN_BUNDLE_ID: '  ' }).bundleId, DEFAULT_IOS_BUNDLE_ID);
});

test('accepts a real project id', () => {
  const id = buildIdentity({ EAS_PROJECT_ID: '11111111-2222-3333-4444-555555555555' });
  assert.equal(id.easProjectId, '11111111-2222-3333-4444-555555555555');
  assert.deepEqual(id.unset, { easProjectId: false });
});

test('rejects malformed ids', () => {
  assert.throws(() => buildIdentity({ BURIDAN_BUNDLE_ID: 'nodots' }));
  assert.throws(() => buildIdentity({ APPLE_TEAM_ID: 'short' }));
  assert.throws(() => buildIdentity({ EAS_PROJECT_ID: 'not-a-uuid' }));
});

test('EAS_BUILD_PROJECT_ID is a fallback and EAS_PROJECT_ID wins', () => {
  const a = '11111111-2222-3333-4444-555555555555';
  const b = '99999999-2222-3333-4444-555555555555';
  assert.equal(buildIdentity({ EAS_BUILD_PROJECT_ID: a }).easProjectId, a);
  assert.equal(buildIdentity({ EAS_PROJECT_ID: b, EAS_BUILD_PROJECT_ID: a }).easProjectId, b);
});
