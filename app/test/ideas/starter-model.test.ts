import { KINDS, STARTER_IDEAS } from '@buridan/core';
import type { IdeaView, Kind } from '@buridan/core';
import {
  PROMPT_AFTER,
  orderStarter,
  remainingCards,
  shouldPrompt,
  starterProgress,
} from '../../src/ideas/starter-model';

function idea(name: string, opts: { deleted?: boolean; id?: string } = {}): IdeaView {
  return {
    id: opts.id ?? `id-${name}`,
    kind: 'eat',
    addedBy: 0,
    deleted: opts.deleted ?? false,
    fields: { name },
    changed: {},
    labels: [],
  };
}

const NONE = new Set<string>();

function nameOf(key: string): string {
  const found = STARTER_IDEAS.find((s) => s.key === key);
  if (!found) throw new Error(`no starter ${key}`);
  return String(found.fields.name);
}

describe('orderStarter', () => {
  it('orderStarter has 100 cards and the first 4 cover all kinds and the first 10 as well', () => {
    const ordered = orderStarter();
    expect(ordered).toHaveLength(100);
    expect(new Set(ordered.map((c) => c.key)).size).toBe(100);
    const kinds = (n: number): Set<Kind> => new Set(ordered.slice(0, n).map((c) => c.kind));
    expect(kinds(4)).toEqual(new Set(KINDS));
    expect(kinds(10)).toEqual(new Set(KINDS));
    expect(ordered.slice(0, 4).map((c) => c.kind)).toEqual(['eat', 'do', 'watch', 'chore']);
  });

  it('the first 20 cards are the first five of each kind and every kind ends together', () => {
    const ordered = orderStarter();
    const first20 = new Set(ordered.slice(0, 20).map((c) => c.key));
    for (const kind of KINDS) {
      const lead = STARTER_IDEAS.filter((c) => c.kind === kind)
        .slice(0, 5)
        .map((c) => c.key);
      for (const key of lead) expect(first20.has(key)).toBe(true);
    }
    expect(ordered.slice(-4).map((c) => c.kind)).toEqual(['eat', 'do', 'watch', 'chore']);
  });

  it('is stable and keeps each kind in authored order', () => {
    const a = orderStarter();
    expect(orderStarter().map((c) => c.key)).toEqual(a.map((c) => c.key));
    for (const kind of KINDS) {
      expect(a.filter((c) => c.kind === kind).map((c) => c.key)).toEqual(
        STARTER_IDEAS.filter((c) => c.kind === kind).map((c) => c.key),
      );
    }
  });
});

describe('remainingCards', () => {
  it('returns all 100 in order when nothing exists or is skipped', () => {
    expect(remainingCards([], NONE).map((c) => c.key)).toEqual(orderStarter().map((c) => c.key));
  });

  it('a card matching an existing idea ignoring accent and case is not shown', () => {
    const first = orderStarter()[0]!;
    const name = String(first.fields.name);
    const twisted = name.toUpperCase().replace('A', 'Á');
    const rest = remainingCards([idea(twisted)], NONE);
    expect(rest).toHaveLength(99);
    expect(rest.map((c) => c.key)).not.toContain(first.key);
    // A real accent case: "Tidy the entryway" matches "tídy the éntryway".
    const tidy = remainingCards([idea('tídy the éntryway')], NONE);
    expect(tidy.map((c) => c.key)).not.toContain('tidy-the-entryway');
  });

  it('a deleted idea does not hide its card', () => {
    const first = orderStarter()[0]!;
    const rest = remainingCards([idea(String(first.fields.name), { deleted: true })], NONE);
    expect(rest).toHaveLength(100);
    expect(rest.map((c) => c.key)).toContain(first.key);
  });

  it('a skipped key is not shown', () => {
    const rest = remainingCards([], new Set(['ramen', 'bowling']));
    expect(rest).toHaveLength(98);
    expect(rest.map((c) => c.key)).not.toContain('ramen');
    expect(rest.map((c) => c.key)).not.toContain('bowling');
  });
});

describe('starterProgress', () => {
  it('progress position counts decided cards plus one and kept counts starter names present', () => {
    expect(starterProgress([], NONE)).toEqual({ position: 1, decided: 0, total: 100, kept: 0 });

    const existing = [idea(nameOf('ramen')), idea(nameOf('bowling')), idea('My own idea')];
    const skipped = new Set(['taco-night']);
    // Two kept (names present) plus one skipped: three decided, so the fourth card is up.
    expect(starterProgress(existing, skipped)).toEqual({
      position: 4,
      decided: 3,
      total: 100,
      kept: 2,
    });
  });

  it('kept ignores deleted ideas, and a deleted idea is not decided', () => {
    const p = starterProgress([idea(nameOf('ramen'), { deleted: true })], NONE);
    expect(p).toEqual({ position: 1, decided: 0, total: 100, kept: 0 });
  });

  it('position never exceeds the total when every card is decided', () => {
    const allSkipped = new Set(STARTER_IDEAS.map((c) => c.key));
    expect(starterProgress([], allSkipped)).toEqual({
      position: 100,
      decided: 100,
      total: 100,
      kept: 0,
    });
    const allKept = STARTER_IDEAS.map((c) => idea(String(c.fields.name)));
    expect(starterProgress(allKept, NONE)).toEqual({
      position: 100,
      decided: 100,
      total: 100,
      kept: 100,
    });
  });
});

describe('shouldPrompt', () => {
  it('shows once, on exactly the 20th decision of a visit, when cards remain', () => {
    expect(PROMPT_AFTER).toBe(20);
    const ask = (decisions: number, shown = false, remaining = 80): boolean =>
      shouldPrompt({ decisions, shown, remaining });
    expect(ask(0)).toBe(false);
    expect(ask(19)).toBe(false);
    expect(ask(20)).toBe(true);
    expect(ask(21)).toBe(false);
    expect(ask(40)).toBe(false);
  });

  it('never shows after it was shown, and never at the end of the pack', () => {
    expect(shouldPrompt({ decisions: 20, shown: true, remaining: 80 })).toBe(false);
    expect(shouldPrompt({ decisions: 20, shown: false, remaining: 0 })).toBe(false);
  });
});
