import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildIdentity, PLACEHOLDER_BUNDLE_ID } from './identity';

test('defaults to placeholders and flags them', () => {
  const id = buildIdentity({});
  assert.equal(id.bundleId, PLACEHOLDER_BUNDLE_ID);
  assert.deepEqual(id.placeholders, { bundleId: true, appleTeamId: true, easProjectId: true });
});

test('derives group ids from the one bundle id', () => {
  const id = buildIdentity({ BURIDAN_BUNDLE_ID: 'app.example.couple', APPLE_TEAM_ID: 'ABCDE12345' });
  assert.equal(id.appGroupId, 'group.app.example.couple');
  assert.equal(id.extensionBundleId, 'app.example.couple.ShareExtension');
  assert.equal(id.keychainEntitlement, '$(AppIdentifierPrefix)app.example.couple.shared');
  assert.equal(id.keychainAccessGroup, 'ABCDE12345.app.example.couple.shared');
  assert.equal(id.androidPackage, 'app.example.couple');
  assert.equal(id.placeholders.bundleId, false);
});

test('android package can differ from the bundle id', () => {
  assert.equal(buildIdentity({ BURIDAN_ANDROID_PACKAGE: 'app.example.android' }).androidPackage, 'app.example.android');
});

test('blank env values fall back to placeholders', () => {
  assert.equal(buildIdentity({ BURIDAN_BUNDLE_ID: '  ' }).bundleId, PLACEHOLDER_BUNDLE_ID);
});

test('rejects malformed ids', () => {
  assert.throws(() => buildIdentity({ BURIDAN_BUNDLE_ID: 'nodots' }));
  assert.throws(() => buildIdentity({ APPLE_TEAM_ID: 'short' }));
  assert.throws(() => buildIdentity({ EAS_PROJECT_ID: 'not-a-uuid' }));
});
