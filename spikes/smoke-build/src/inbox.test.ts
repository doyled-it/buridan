import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isBefore, isStaleItem, parseInboxItem, sortItems } from './inbox';

const good = { id: 'abc', savedAt: '2026-12-10T10:00:00Z', name: 'Cafe Lune', kind: 'url', value: 'https://example.com' };

test('parseInboxItem accepts what the Swift and Kotlin writers produce', () => {
  assert.deepEqual(parseInboxItem(JSON.stringify(good)), good);
  // Swift ISO8601DateFormatter and Kotlin Instant.toString (with fractional seconds) both parse.
  assert.ok(parseInboxItem(JSON.stringify({ ...good, savedAt: '2026-12-10T10:00:00.123456Z' })));
});

test('parseInboxItem rejects malformed files', () => {
  assert.equal(parseInboxItem('not json'), null);
  assert.equal(parseInboxItem('null'), null);
  assert.equal(parseInboxItem('[]'), null);
  assert.equal(parseInboxItem(JSON.stringify({ ...good, id: '' })), null);
  assert.equal(parseInboxItem(JSON.stringify({ ...good, savedAt: 'yesterday' })), null);
  assert.equal(parseInboxItem(JSON.stringify({ ...good, value: 5 })), null);
});

test('staleness compares the save time with the build time', () => {
  assert.equal(isBefore('2026-12-10T10:00:00Z', '2026-12-11T00:00:00Z'), true);
  assert.equal(isBefore('2026-12-10T10:00:00Z', '2026-12-10T09:00:00Z'), false);
  assert.equal(isBefore('2026-12-10T10:00:00Z', null), false);
  assert.equal(isBefore('garbage', '2026-12-10T09:00:00Z'), false);
  assert.equal(isStaleItem(good, '2026-12-11T00:00:00Z'), true);
  assert.equal(isStaleItem(good, '2026-12-01T00:00:00Z'), false);
});

test('sortItems is newest first and stable', () => {
  const older = { ...good, id: 'a', savedAt: '2026-12-10T09:00:00Z' };
  const newer = { ...good, id: 'b', savedAt: '2026-12-10T11:00:00Z' };
  assert.deepEqual(sortItems([older, newer]).map((i) => i.id), ['b', 'a']);
});
