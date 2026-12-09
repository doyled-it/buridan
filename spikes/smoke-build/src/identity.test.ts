import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildIdentity, PLACEHOLDER_BUNDLE_ID } from './identity';

test('defaults to placeholders and flags them', () => {
  const id = buildIdentity({});
  assert.equal(id.bundleId, PLACEHOLDER_BUNDLE_ID);
  assert.deepEqual(id.placeholders, { bundleId: true, appleTeamId: true, easProjectId: true });
  assert.equal(id.easProjectId, undefined, 'no made-up project id: it would break every eas command');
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

test('accepts a real project id', () => {
  const id = buildIdentity({ EAS_PROJECT_ID: '11111111-2222-3333-4444-555555555555' });
  assert.equal(id.easProjectId, '11111111-2222-3333-4444-555555555555');
  assert.equal(id.placeholders.easProjectId, false);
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
