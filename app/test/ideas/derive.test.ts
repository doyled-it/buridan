import { listIdeas, opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind, Reaction } from '@buridan/core';
import {
  createQueryStore,
  describeNoResults,
  deriveRows,
  listState,
  listStateFrom,
  normalizeForSearch,
  pruneFilters,
} from '../../src/ideas/derive';
import type { Filters } from '../../src/ideas/derive';
import { PARTNER_DEVICE, SELF_DEVICE, createFakeSession } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';

const NONE: Filters = { kind: null, labelIds: [], query: '' };

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function label(s: FakeSession, idea: string, id: string): Promise<void> {
  const draft = s.drafts().labelAdd(Number(s.nowMs()), s.model(), idea, id);
  if (draft === null) throw new Error('label already there');
  await s.write(draft);
}

async function react(s: FakeSession, idea: string, v: Reaction | null): Promise<void> {
  await s.write(s.drafts().reactionSet(Number(s.nowMs()), idea, v));
}

const names = (s: FakeSession, f: Filters = NONE): string[] =>
  deriveRows(s.model(), s.slot(), f).map((r) => String(r.view.fields['name']));

describe('deriveRows', () => {
  it('newest first: the idea created last is first', async () => {
    const s = createFakeSession();
    await add(s, 'eat', { name: 'one' });
    await add(s, 'do', { name: 'two' });
    await add(s, 'watch', { name: 'three' });
    expect(names(s)).toEqual(['three', 'two', 'one']);
  });

  it('an edit does not move an idea', async () => {
    const s = createFakeSession();
    const first = await add(s, 'eat', { name: 'one' });
    await add(s, 'do', { name: 'two' });
    await s.write(s.drafts().ideaEdit(Number(s.nowMs()), first, { name: 'one edited' }));
    expect(names(s)).toEqual(['two', 'one edited']);
  });

  it('a deleted idea never appears', async () => {
    const s = createFakeSession();
    await add(s, 'eat', { name: 'keep' });
    const gone = await add(s, 'eat', { name: 'gone' });
    await s.write(s.drafts().ideaDelete(Number(s.nowMs()), gone));
    expect(names(s)).toEqual(['keep']);
  });

  it('kind filter keeps only that kind', async () => {
    const s = createFakeSession();
    await add(s, 'eat', { name: 'a' });
    await add(s, 'watch', { name: 'b' });
    await add(s, 'watch', { name: 'c' });
    expect(names(s, { ...NONE, kind: 'watch' })).toEqual(['c', 'b']);
  });

  it('two labels combine with AND', async () => {
    const s = createFakeSession();
    const a = await add(s, 'eat', { name: 'both' });
    const b = await add(s, 'eat', { name: 'only one' });
    await add(s, 'eat', { name: 'neither' });
    await label(s, a, 'std:just-us');
    await label(s, a, 'std:outdoors');
    await label(s, b, 'std:just-us');
    expect(names(s, { ...NONE, labelIds: ['std:just-us'] })).toEqual(['only one', 'both']);
    expect(names(s, { ...NONE, labelIds: ['std:just-us', 'std:outdoors'] })).toEqual(['both']);
  });

  it('search is case and accent insensitive: "cafe" finds "Café crawl"', async () => {
    const s = createFakeSession();
    await add(s, 'do', { name: 'Café crawl' });
    await add(s, 'do', { name: 'Hike' });
    expect(names(s, { ...NONE, query: 'cafe' })).toEqual(['Café crawl']);
    expect(names(s, { ...NONE, query: 'CAFÉ' })).toEqual(['Café crawl']);
  });

  it('search matches cuisine, genre and label names', async () => {
    const s = createFakeSession();
    await add(s, 'eat', { name: 'Dinner', cuisine: 'Thai' });
    await add(s, 'watch', { name: 'Film night', genre: 'Noir' });
    const tagged = await add(s, 'do', { name: 'Stroll' });
    await label(s, tagged, 'std:outdoors');
    expect(names(s, { ...NONE, query: 'thai' })).toEqual(['Dinner']);
    expect(names(s, { ...NONE, query: 'noir' })).toEqual(['Film night']);
    expect(names(s, { ...NONE, query: 'outdoors' })).toEqual(['Stroll']);
  });

  it('search of two words requires both', async () => {
    const s = createFakeSession();
    await add(s, 'eat', { name: 'Thai green curry' });
    await add(s, 'eat', { name: 'Thai noodles' });
    expect(names(s, { ...NONE, query: 'thai curry' })).toEqual(['Thai green curry']);
    expect(names(s, { ...NONE, query: '  curry   THAI ' })).toEqual(['Thai green curry']);
    expect(names(s, { ...NONE, query: 'thai pizza' })).toEqual([]);
  });

  it('derive never exposes the partner\'s single reaction: with the partner at not_for_me the row has mine null and bothLove false, and no field of the row contains "not_for_me"', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const id = await add(s, 'eat', { name: 'Pizza' });
    s.partnerWrites((w) => [w.reactionSet(Number(s.nowMs()), id, 'not_for_me')]);
    const [row] = deriveRows(s.model(), s.slot(), NONE);
    expect(row?.mine).toBeNull();
    expect(row?.bothLove).toBe(false);
    const dump = JSON.stringify(row, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    expect(dump).not.toContain('not_for_me');
  });

  it('bothLove is true only when both love', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const a = await add(s, 'eat', { name: 'a' });
    const b = await add(s, 'eat', { name: 'b' });
    const c = await add(s, 'eat', { name: 'c' });
    await react(s, a, 'love');
    await react(s, b, 'love');
    await react(s, c, 'fine');
    s.partnerWrites((w) => [
      w.reactionSet(Number(s.nowMs()), a, 'love'),
      w.reactionSet(Number(s.nowMs()), b, 'fine'),
      w.reactionSet(Number(s.nowMs()), c, 'love'),
    ]);
    const rows = deriveRows(s.model(), s.slot(), NONE);
    const by = Object.fromEntries(rows.map((r) => [r.view.fields['name'] as string, r]));
    expect(by['a']?.bothLove).toBe(true);
    expect(by['a']?.mine).toBe('love');
    expect(by['b']?.bothLove).toBe(false);
    expect(by['c']?.bothLove).toBe(false);
    expect(by['c']?.mine).toBe('fine');
  });

  it('addedByPartner is true for the other slot', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    await add(s, 'eat', { name: 'mine' });
    s.partnerWrites((w) => [w.ideaCreate(Number(s.nowMs()), 'eat', { name: 'theirs' })]);
    const rows = deriveRows(s.model(), s.slot(), NONE);
    expect(rows.map((r) => [r.view.fields['name'], r.addedByPartner])).toEqual([
      ['theirs', true],
      ['mine', false],
    ]);
    expect(PARTNER_DEVICE).not.toBe(SELF_DEVICE);
  });

  it('carries label names and the last done date for a chore', async () => {
    const s = createFakeSession();
    const id = await add(s, 'chore', { name: 'Dust' });
    await label(s, id, 'std:just-us');
    await s.write(
      s.drafts().historyAdd(Number(s.nowMs()), {
        idea: id,
        name: 'Dust',
        kind: 'chore',
        date: '2026-10-04',
      }),
    );
    const [row] = deriveRows(s.model(), s.slot(), NONE);
    expect(row?.labelNames).toEqual(['Just us']);
    expect(row?.lastDone).toBe('2026-10-04');
  });
});

describe('filters and states', () => {
  it('pruneFilters drops a label id the partner removed', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const custom = await s.write(s.drafts().labelCreate(Number(s.nowMs()), 'Rainy day'));
    if (!custom.ok) throw new Error('label create failed');
    const labelId = opKey(SELF_DEVICE, Number(custom.counter));
    const f: Filters = { kind: 'eat', labelIds: [labelId, 'std:outdoors'], query: 'x' };
    expect(pruneFilters(f, [labelId, 'std:outdoors'])).toEqual(f);
    const pruned = pruneFilters(f, ['std:outdoors']);
    expect(pruned).toEqual({ kind: 'eat', labelIds: ['std:outdoors'], query: 'x' });
  });

  it('pruneFilters returns the same object when nothing is dropped', () => {
    const f: Filters = { kind: null, labelIds: ['a'], query: '' };
    expect(pruneFilters(f, ['a', 'b'])).toBe(f);
  });

  it('listState: empty with no ideas, no_results when the filter matches nothing, list otherwise', async () => {
    const s = createFakeSession();
    expect(listState(s.model(), NONE)).toBe('empty');
    expect(listState(s.model(), { ...NONE, query: 'zzz' })).toBe('empty');
    await add(s, 'eat', { name: 'Pizza' });
    expect(listState(s.model(), NONE)).toBe('list');
    expect(listState(s.model(), { ...NONE, kind: 'eat' })).toBe('list');
    expect(listState(s.model(), { ...NONE, kind: 'watch' })).toBe('no_results');
    expect(listState(s.model(), { ...NONE, query: 'zzz' })).toBe('no_results');
  });

  it('listStateFrom and the shared live list agree with listState and the unshared rows', async () => {
    const s = createFakeSession();
    await add(s, 'eat', { name: 'Pizza' });
    await add(s, 'watch', { name: 'Heat' });
    const live = listIdeas(s.model());
    for (const f of [NONE, { ...NONE, kind: 'eat' as const }, { ...NONE, query: 'zzz' }]) {
      const rows = deriveRows(s.model(), 0, f, live);
      expect(rows).toEqual(deriveRows(s.model(), 0, f));
      expect(listStateFrom(live.length, rows.length)).toBe(listState(s.model(), f, live));
      expect(listState(s.model(), f, live)).toBe(listState(s.model(), f));
    }
    expect(listStateFrom(0, 0)).toBe('empty');
    expect(listStateFrom(3, 0)).toBe('no_results');
    expect(listStateFrom(3, 2)).toBe('list');
  });

  it('a deleted-only list is empty', async () => {
    const s = createFakeSession();
    const id = await add(s, 'eat', { name: 'Pizza' });
    await s.write(s.drafts().ideaDelete(Number(s.nowMs()), id));
    expect(listState(s.model(), NONE)).toBe('empty');
  });

  it('describeNoResults names kind and label', () => {
    expect(
      describeNoResults(
        { kind: 'watch', labelIds: ['l1'], query: '' },
        { l1: 'Just us', l2: 'Other' },
      ),
    ).toEqual({ kind: 'Watch', label: 'Just us' });
    expect(describeNoResults(NONE, {})).toEqual({ kind: null, label: null });
    expect(
      describeNoResults({ kind: null, labelIds: ['l1', 'l2'], query: '' }, { l1: 'A', l2: 'B' }),
    ).toEqual({ kind: null, label: 'A, B' });
    expect(describeNoResults({ kind: null, labelIds: ['gone'], query: '' }, {})).toEqual({
      kind: null,
      label: null,
    });
  });
});

describe('stamp', () => {
  it('stamp changes for exactly the edited row among 100', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) ids.push(await add(s, 'eat', { name: `idea ${i}` }));
    const before = new Map(deriveRows(s.model(), s.slot(), NONE).map((r) => [r.id, r.stamp]));
    await s.write(s.drafts().ideaEdit(Number(s.nowMs()), ids[42] as string, { name: 'changed' }));
    const after = deriveRows(s.model(), s.slot(), NONE);
    const changed = after.filter((r) => before.get(r.id) !== r.stamp).map((r) => r.id);
    expect(changed).toEqual([ids[42]]);
  });

  it('stamp changes with a label, with my reaction and with both loving, and never with a single partner reaction', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const id = await add(s, 'eat', { name: 'Pizza' });
    const stamp = (): string => deriveRows(s.model(), s.slot(), NONE)[0]?.stamp ?? '';
    const base = stamp();
    s.partnerWrites((w) => [w.reactionSet(Number(s.nowMs()), id, 'not_for_me')]);
    expect(stamp()).toBe(base);
    await label(s, id, 'std:outdoors');
    const withLabel = stamp();
    expect(withLabel).not.toBe(base);
    await react(s, id, 'love');
    const mine = stamp();
    expect(mine).not.toBe(withLabel);
    s.partnerWrites((w) => [w.reactionSet(Number(s.nowMs()), id, 'love')]);
    const both = stamp();
    expect(both).not.toBe(mine);
    expect(both).not.toContain('not_for_me');
  });
});

describe('normalizeForSearch', () => {
  it('lower-cases, strips accents and collapses spaces', () => {
    expect(normalizeForSearch('  Café   CRAWL\t')).toBe('cafe crawl');
    expect(normalizeForSearch('Crème Brûlée')).toBe('creme brulee');
  });

  it('does not throw on emoji, a lone surrogate or 120 code points of ZWJ sequences', () => {
    const zwj = '\u{1F469}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
    const long = Array.from(zwj.repeat(18)).slice(0, 120).join('');
    expect(Array.from(long).length).toBe(120);
    expect(() => normalizeForSearch('Pizza \u{1F355}')).not.toThrow();
    expect(() => normalizeForSearch('lone \uD83D surrogate \uDE00')).not.toThrow();
    expect(() => normalizeForSearch(long)).not.toThrow();
    expect(typeof normalizeForSearch(long)).toBe('string');
    expect(normalizeForSearch('Pizza \u{1F355}')).toContain('\u{1F355}');
  });
});

describe('createQueryStore', () => {
  it('gets, sets, notifies on change only and unsubscribes', () => {
    const store = createQueryStore();
    const seen: string[] = [];
    const off = store.subscribe(() => seen.push(store.get()));
    expect(store.get()).toBe('');
    store.set('cafe');
    store.set('cafe');
    store.set('thai');
    expect(seen).toEqual(['cafe', 'thai']);
    off();
    store.set('x');
    expect(seen).toEqual(['cafe', 'thai']);
    expect(store.get()).toBe('x');
  });
});

describe('performance', () => {
  it('5000 ideas: deriveRows with a kind filter and a query finishes under 300 ms', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const kinds: Kind[] = ['eat', 'do', 'watch', 'chore'];
    const cuisines = ['Thai', 'Italian', 'Mexican', 'Café'];
    for (let i = 0; i < 5000; i++) {
      const kind = kinds[i % 4] as Kind;
      const fields: Partial<Record<FieldName, FieldValue>> =
        kind === 'eat'
          ? { name: `Dinner number ${i}`, cuisine: cuisines[Math.floor(i / 4) % 4] as string }
          : { name: `Plan ${i}` };
      const id = await add(s, kind, fields);
      if (i % 3 === 0) await label(s, id, 'std:outdoors');
      if (i % 5 === 0) await react(s, id, 'love');
    }
    const f: Filters = { kind: 'eat', labelIds: [], query: 'cafe dinner' };
    const t0 = performance.now();
    const rows = deriveRows(s.model(), s.slot(), f);
    const ms = performance.now() - t0;
    expect(rows.length).toBe(312);
    expect(ms).toBeLessThan(300);
  }, 60000);
});
