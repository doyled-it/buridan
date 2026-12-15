import assert from 'node:assert/strict';
import { test } from 'node:test';

import { importAll, isBefore, isStaleItem, parseInboxItem, singleFlight, sortItems, type InboxFile } from './inbox';

const good = { id: 'abc', savedAt: '2026-12-10T10:00:00Z', name: 'Cafe Lune', kind: 'url', value: 'https://example.com' };

test('parseInboxItem accepts what the Swift and Kotlin writers produce', () => {
  assert.deepEqual(parseInboxItem(JSON.stringify(good)), good);
  // Swift ISO8601DateFormatter and Kotlin Instant.toString (with fractional seconds) both parse.
  // What Kotlin writes: Instant.ofEpochMilli(...).toString() always has 3 fractional digits or none.
  assert.ok(parseInboxItem(JSON.stringify({ ...good, savedAt: new Date(1765360800123).toISOString() })));
  assert.ok(parseInboxItem(JSON.stringify({ ...good, savedAt: '2026-12-10T10:00:00.123Z' })));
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

const file = (name: string, text: string | Error, moves: string[]): InboxFile => ({
  name,
  read: async () => {
    if (text instanceof Error) throw text;
    return text;
  },
  move: async () => {
    moves.push(name);
  },
});

test('importAll skips a file that throws or is malformed and still imports the rest', async () => {
  const moves: string[] = [];
  const result = await importAll([
    file('a.json', JSON.stringify({ ...good, id: 'a' }), moves),
    file('gone.json', new Error('already moved'), moves),
    file('bad.json', 'not json', moves),
    file('b.json', JSON.stringify({ ...good, id: 'b' }), moves),
  ]);
  assert.deepEqual(result.imported.map((i) => i.id), ['a', 'b']);
  assert.equal(result.unreadable, 2);
  assert.deepEqual(moves, ['a.json', 'b.json']);
});

test('importAll counts a failed move as unreadable and does not import it', async () => {
  const failing: InboxFile = { name: 'm.json', read: async () => JSON.stringify(good), move: async () => { throw new Error('busy'); } };
  const result = await importAll([failing]);
  assert.equal(result.imported.length, 0);
  assert.equal(result.unreadable, 1);
});

test('singleFlight runs overlapping calls once and allows a later run', async () => {
  let runs = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  const sync = singleFlight(async (tag: string) => {
    runs += 1;
    await gate;
    return `${tag}${runs}`;
  });
  const first = sync('r');
  const second = sync('r');
  release();
  assert.equal(await first, 'r1');
  assert.equal(await second, 'r1');
  assert.equal(runs, 1);
  assert.equal(await sync('r'), 'r2');
});
