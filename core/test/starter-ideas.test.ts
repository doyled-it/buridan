import { describe, expect, it } from 'vitest';
import { HlcClock } from '../src/hlc';
import type { Kind } from '../src/kinds';
import { STARTER_IDEAS, type StarterIdea } from '../src/starter-ideas';
import { DraftWriter } from '../src/writer';

const byName = (name: string): StarterIdea => {
  const found = STARTER_IDEAS.find((idea) => idea.fields.name === name);
  if (!found) throw new Error(`no starter named ${name}`);
  return found;
};

describe('STARTER_IDEAS', () => {
  it('has 100 entries, 25 of each kind', () => {
    const counts: Record<Kind, number> = { eat: 0, do: 0, watch: 0, chore: 0 };
    for (const idea of STARTER_IDEAS) counts[idea.kind] += 1;
    expect(STARTER_IDEAS).toHaveLength(100);
    expect(counts).toEqual({ eat: 25, do: 25, watch: 25, chore: 25 });
  });

  it('lists the eat entries first, then do, watch and chore, in the authored order', () => {
    const kinds = STARTER_IDEAS.map((idea) => idea.kind);
    expect(kinds).toEqual([
      ...Array<Kind>(25).fill('eat'),
      ...Array<Kind>(25).fill('do'),
      ...Array<Kind>(25).fill('watch'),
      ...Array<Kind>(25).fill('chore'),
    ]);
    expect(STARTER_IDEAS[0]?.fields.name).toBe('Thai takeout');
    expect(STARTER_IDEAS[99]?.fields.name).toBe('Clear out the garage or storage');
  });

  it('keys are unique', () => {
    const keys = STARTER_IDEAS.map((idea) => idea.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('leads each kind with the broadest picks, so the first 20 of the stack are the crowd pleasers', () => {
    const lead = (kind: Kind): string[] =>
      STARTER_IDEAS.filter((i) => i.kind === kind)
        .slice(0, 5)
        .map((i) => String(i.fields.name));
    expect(lead('eat')).toEqual([
      'Thai takeout',
      'Homemade pizza',
      'Sushi night',
      'Taco night',
      'Burgers and fries',
    ]);
    expect(lead('do')[0]).toBe('Walk around the neighbourhood');
    expect(lead('watch')[1]).toBe('Next episode of whatever we are watching');
    expect(lead('chore')[4]).toBe('Plan the meals for the week together');
  });

  it('uses only plain letters and spaces in names', () => {
    for (const idea of STARTER_IDEAS) expect(String(idea.fields.name)).toMatch(/^[A-Za-z ]+$/);
  });

  it('names are unique ignoring case', () => {
    const names = STARTER_IDEAS.map((idea) => String(idea.fields.name).toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it('every entry builds a valid create draft', () => {
    const writer = new DraftWriter(new HlcClock(0n));
    for (const idea of STARTER_IDEAS) {
      expect(() => writer.ideaCreate(0, idea.kind, idea.fields)).not.toThrow();
    }
  });

  it('only cooked eat entries carry cookTime and cookEffort', () => {
    for (const idea of STARTER_IDEAS) {
      const hasCookFields = 'cookTime' in idea.fields || 'cookEffort' in idea.fields;
      const isCooked = idea.kind === 'eat' && idea.fields.how === 'cook';
      expect(hasCookFields).toBe(isCooked);
    }
  });

  it('always holds a name and omits a cuisine of none', () => {
    for (const idea of STARTER_IDEAS) {
      expect(typeof idea.fields.name).toBe('string');
      expect(idea.fields.cuisine).not.toBe('none');
    }
  });

  it('matches the rows of Appendix A', () => {
    expect(byName('Thai takeout')).toEqual({
      key: 'thai-takeout',
      kind: 'eat',
      fields: { name: 'Thai takeout', how: 'order_in', cost: '$$', cuisine: 'Thai' },
    });
    expect(byName('Homemade pizza')).toEqual({
      key: 'homemade-pizza',
      kind: 'eat',
      fields: {
        name: 'Homemade pizza',
        how: 'cook',
        cost: '$',
        cuisine: 'Italian',
        cookTime: '30_to_60',
        cookEffort: 'some',
      },
    });
    expect(byName('Stargazing')).toEqual({
      key: 'stargazing',
      kind: 'do',
      fields: {
        name: 'Stargazing',
        energy: 'low',
        timeNeeded: 'under_1h',
        place: 'out',
        cost: 'free',
      },
    });
    expect(byName('Clean the oven')).toEqual({
      key: 'clean-the-oven',
      kind: 'chore',
      fields: { name: 'Clean the oven', choreEffort: 'heavy', timeNeeded: '1_to_3h' },
    });
    expect(byName('A comedy special')).toEqual({
      key: 'a-comedy-special',
      kind: 'watch',
      fields: { name: 'A comedy special', format: 'show', length: 'regular' },
    });
  });

  it('has no em dash and no emoji in any name', () => {
    const emDash = /\u2014/u;
    const pictographic = /\p{Extended_Pictographic}/u;
    for (const idea of STARTER_IDEAS) {
      const name = String(idea.fields.name);
      expect(emDash.test(name)).toBe(false);
      expect(pictographic.test(name)).toBe(false);
    }
  });
});
