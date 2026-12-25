import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shareActivityKotlin, shareActivityManifestEntry } from './androidShare';

test('kotlin activity writes the inbox JSON and finishes without starting the app', () => {
  const src = shareActivityKotlin('com.doyledit.buridan.smoke');
  assert.match(src, /^package com\.doyledit\.buridan\.smoke\n/);
  assert.match(src, /File\(filesDir, "buridan-inbox"\)/);
  assert.match(src, /finish\(\)/);
  assert.doesNotMatch(src, /startActivity/);
  assert.match(src, /Instant\.ofEpochMilli\(System\.currentTimeMillis\(\)\)/, 'millisecond timestamps only');
  assert.doesNotMatch(src, /Instant\.now/);
  for (const key of ['id', 'savedAt', 'name', 'kind', 'value']) assert.match(src, new RegExp(`item\\.put\\("${key}"`));
});

test('manifest entry is a task-less translucent SEND text/plain target', () => {
  const e = shareActivityManifestEntry();
  assert.equal(e.$['android:exported'], 'true');
  assert.equal(e.$['android:taskAffinity'], '');
  assert.equal(e.$['android:excludeFromRecents'], 'true');
  assert.match(e.$['android:theme'], /Translucent/);
  assert.equal(e['intent-filter'][0]?.data[0]?.$['android:mimeType'], 'text/plain');
});
