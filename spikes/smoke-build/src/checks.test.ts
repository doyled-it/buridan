import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  evaluateExtensionKeychain,
  evaluateExtensionWrite,
  isStaleProbe,
  evaluatePushToken,
  evaluateSecretStore,
  evaluateShareImported,
  overall,
  parseProbe,
} from './checks';

const goodProbe = {
  ranAt: '2026-12-09T10:00:00Z',
  sharedCount: 1,
  keychainGroup: 'BT49H68QB4.com.doyled-it.buridan.smoke.shared',
  withGroup: { status: 0, value: 'secret' },
  withoutGroup: { status: 0, value: 'secret' },
};

test('push token states', () => {
  assert.equal(evaluatePushToken(null, null).state, 'pending');
  assert.equal(evaluatePushToken(null, 'denied').state, 'fail');
  assert.equal(evaluatePushToken('ExponentPushToken[abc]', null).state, 'pass');
  assert.equal(evaluatePushToken('garbage', null).state, 'fail');
});

test('secret store compares written and read values', () => {
  assert.equal(evaluateSecretStore('ios', 'a', 'a', null).state, 'pass');
  assert.equal(evaluateSecretStore('ios', 'a', 'b', null).state, 'fail');
  assert.equal(evaluateSecretStore('ios', 'a', null, null).state, 'pending');
  assert.equal(evaluateSecretStore('ios', 'a', null, 'boom').state, 'fail');
});

test('share imported needs a fresh inbox item', () => {
  const item = { id: 'a', savedAt: '2026-12-10T10:00:00Z', name: 'Cafe Lune', kind: 'url', value: 'https://example.com' };
  assert.equal(evaluateShareImported([], null).state, 'pending');
  const c = evaluateShareImported([item], '2026-12-10T09:00:00Z');
  assert.equal(c.state, 'pass');
  assert.match(c.detail, /Cafe Lune/);
  assert.match(c.detail, /2026-12-10T10:00:00Z/);
  const stale = evaluateShareImported([item], '2026-12-11T00:00:00Z');
  assert.equal(stale.state, 'pending');
  assert.match(stale.detail, /Reset results/);
});

test('parseProbe accepts a good file and rejects bad ones', () => {
  assert.deepEqual(parseProbe(JSON.stringify(goodProbe)), goodProbe);
  assert.equal(parseProbe('not json'), null);
  assert.equal(parseProbe('{"ranAt":1}'), null);
  assert.equal(parseProbe('null'), null);
});

test('extension keychain check', () => {
  assert.equal(evaluateExtensionKeychain(null, 'secret').state, 'pending');
  assert.equal(evaluateExtensionKeychain(goodProbe, 'secret').state, 'pass');
  assert.equal(evaluateExtensionKeychain(goodProbe, 'other').state, 'fail');
  const notFound = { ...goodProbe, withGroup: { status: -25300 } };
  const c = evaluateExtensionKeychain(notFound, 'secret');
  assert.equal(c.state, 'fail');
  assert.match(c.detail, /-25300/);
  const unexpanded = { ...goodProbe, keychainGroup: '$(AppIdentifierPrefix)x' };
  assert.match(evaluateExtensionKeychain(unexpanded, 'secret').detail, /not expanded/);
});

test('overall prefers fail over pending over pass', () => {
  const mk = (state: 'pass' | 'fail' | 'pending') => ({ id: state, title: state, state, detail: '' });
  assert.equal(overall([mk('pass'), mk('pending')]), 'pending');
  assert.equal(overall([mk('pass'), mk('pending'), mk('fail')]), 'fail');
  assert.equal(overall([mk('pass')]), 'pass');
});

test('a probe from before this build is stale and never passes', () => {
  const builtAt = '2026-12-10T00:00:00Z';
  assert.equal(isStaleProbe(goodProbe, builtAt), true);
  assert.equal(isStaleProbe(goodProbe, '2026-12-01T00:00:00Z'), false);
  assert.equal(isStaleProbe(goodProbe, null), false);
  const w = evaluateExtensionWrite(goodProbe, builtAt);
  assert.equal(w.state, 'pending');
  assert.match(w.detail, /Reset results/);
  assert.equal(evaluateExtensionKeychain(goodProbe, 'secret', builtAt).state, 'pending');
  assert.equal(evaluateExtensionKeychain(goodProbe, 'secret', '2026-12-01T00:00:00Z').state, 'pass');
});
