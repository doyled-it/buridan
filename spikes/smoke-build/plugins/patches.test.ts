import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addUnique, patchExtensionDeploymentTarget, patchExtensionSwift } from './patches';

const template = `class ShareIntoViewController {
      if !payload.isEmpty {
        saveToUserDefaults(payload)
        openParentApp()
      }
}
`;
const constants = { keychainService: 'svc', secretKey: 'key' };

test('swift patch inserts the probe call before opening the app and appends the probe', () => {
  const out = patchExtensionSwift(template, constants);
  assert.ok(out.indexOf('BuridanProbe.run') < out.indexOf('openParentApp()'));
  assert.match(out, /static let service = "svc"/);
  assert.match(out, /static let account = "key"/);
  assert.match(out, /buridan-extension-probe\.json/);
});

test('swift patch is idempotent and fails loudly without its anchor', () => {
  const once = patchExtensionSwift(template, constants);
  assert.equal(patchExtensionSwift(once, constants), once);
  assert.throws(() => patchExtensionSwift('class X {}', constants), /anchor not found/);
});

test('deployment target patch replaces every occurrence and fails when absent', () => {
  const pbx = 'a IPHONEOS_DEPLOYMENT_TARGET = "16.4"; b IPHONEOS_DEPLOYMENT_TARGET = "16.4"; c';
  assert.equal(
    patchExtensionDeploymentTarget(pbx, '16.4', '18.0'),
    'a IPHONEOS_DEPLOYMENT_TARGET = "18.0"; b IPHONEOS_DEPLOYMENT_TARGET = "18.0"; c'
  );
  assert.throws(() => patchExtensionDeploymentTarget('nothing', '16.4', '18.0'));
});

test('addUnique appends once', () => {
  assert.deepEqual(addUnique(undefined, 'a'), ['a']);
  assert.deepEqual(addUnique(['a'], 'a'), ['a']);
  assert.deepEqual(addUnique(['a'], 'b'), ['a', 'b']);
});
