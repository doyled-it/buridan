import { FIELD_SPECS, listIdeas } from '@buridan/core';
import type { FieldName, FieldValue, IdeaView, Kind } from '@buridan/core';
import { KIND_LABEL, displayValue } from '../../src/ideas/display';
import { cardA11yLabel, cardChips } from '../../src/ideas/card-model';
import { createFakeSession } from '../support/fake-session';

async function makeView(
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<IdeaView> {
  const session = createFakeSession();
  const result = await session.write(
    session.drafts().ideaCreate(Number(session.nowMs()), kind, fields),
  );
  expect(result.ok).toBe(true);
  const [view] = listIdeas(session.model());
  if (view === undefined) throw new Error('idea was not created');
  return view;
}

const texts = (chips: { text: string }[]): string[] => chips.map((c) => c.text);

describe('cardChips, design 6.3', () => {
  it('eat shows how, cost, cuisine in that order and skips a null cuisine', async () => {
    const view = await makeView('eat', {
      name: 'Thai takeout',
      how: 'order_in',
      cost: '$$',
      cuisine: 'Thai',
    });
    expect(texts(cardChips(view, null, []).kind)).toEqual(['Order in', '$$', 'Thai']);
    const plain = await makeView('eat', { name: 'Pho', how: 'go_out', cost: '$', cuisine: null });
    expect(texts(cardChips(plain, null, []).kind)).toEqual(['Go out', '$']);
  });

  it('do shows place, energy and time', async () => {
    const view = await makeView('do', {
      name: 'Walk to the new bakery',
      place: 'out',
      energy: 'low',
      timeNeeded: 'under_1h',
    });
    expect(texts(cardChips(view, null, []).kind)).toEqual(['Out', 'Low energy', 'Under 1 hour']);
  });

  it('watch shows format, length and genre', async () => {
    const view = await makeView('watch', {
      name: 'Dune: Part Two',
      format: 'movie',
      length: 'long',
      genre: 'Sci-fi',
    });
    expect(texts(cardChips(view, null, []).kind)).toEqual(['Movie', 'Long', 'Sci-fi']);
  });

  it('chore shows effort and Last done in October for 2026-10-04', async () => {
    const view = await makeView('chore', { name: 'Clean the oven', choreEffort: 'heavy' });
    expect(texts(cardChips(view, '2026-10-04', []).kind)).toEqual([
      'Heavy',
      'Last done in October',
    ]);
  });

  it('chore without history shows only effort', async () => {
    const view = await makeView('chore', { name: 'Clean the oven', choreEffort: 'heavy' });
    expect(texts(cardChips(view, null, []).kind)).toEqual(['Heavy']);
  });

  it('chore last done uses a fixed month table for every month and ignores bad dates', async () => {
    const view = await makeView('chore', { name: 'Dust', choreEffort: 'light' });
    const months = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    months.forEach((month, i) => {
      const mm = String(i + 1).padStart(2, '0');
      expect(texts(cardChips(view, `2027-${mm}-15`, []).kind)).toEqual([
        'Light',
        `Last done in ${month}`,
      ]);
    });
    expect(texts(cardChips(view, '2027-13-01', []).kind)).toEqual(['Light']);
    expect(texts(cardChips(view, 'yesterday', []).kind)).toEqual(['Light']);
  });

  it('never gives more than three kind chips', async () => {
    const view = await makeView('eat', { name: 'x', how: 'cook', cost: '$', cuisine: 'Thai' });
    expect(cardChips(view, null, []).kind.length).toBeLessThanOrEqual(3);
  });

  it('three labels give two label chips and overflow 1', async () => {
    const view = await makeView('eat', { name: 'Tacos' });
    const chips = cardChips(view, null, ['Just us', 'Date night', 'Outdoors']);
    expect(texts(chips.labels)).toEqual(['Just us', 'Date night']);
    expect(chips.overflow).toBe(1);
    const none = cardChips(view, null, []);
    expect(none.labels).toEqual([]);
    expect(none.overflow).toBe(0);
  });

  it('chip keys are unique within a card', async () => {
    const view = await makeView('eat', { name: 'Tacos', cuisine: 'Mexican' });
    const chips = cardChips(view, null, ['A', 'A', 'B']);
    const keys = [...chips.kind, ...chips.labels].map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('cardA11yLabel, design 9', () => {
  it('reads "Thai takeout, Eat, Order in, $$, Thai. Your reaction: love it. You both love this."', async () => {
    const view = await makeView('eat', {
      name: 'Thai takeout',
      how: 'order_in',
      cost: '$$',
      cuisine: 'Thai',
    });
    const chips = cardChips(view, null, []).kind;
    expect(cardA11yLabel({ view, chips, mine: 'love', bothLove: true, byline: null })).toBe(
      'Thai takeout, Eat, Order in, $$, Thai. Your reaction: love it. You both love this.',
    );
  });

  it('names the other reactions in plain words', async () => {
    const view = await makeView('eat', { name: 'Tacos' });
    const label = (mine: 'fine' | 'not_for_me'): string =>
      cardA11yLabel({ view, chips: [], mine, bothLove: false, byline: null });
    expect(label('fine')).toBe('Tacos, Eat. Your reaction: fine.');
    expect(label('not_for_me')).toBe('Tacos, Eat. Your reaction: not for me.');
  });

  it('for no reaction omits the reaction sentence', async () => {
    const view = await makeView('eat', { name: 'Tacos', how: 'go_out', cost: '$' });
    const chips = cardChips(view, null, []).kind;
    const label = cardA11yLabel({ view, chips, mine: null, bothLove: false, byline: null });
    expect(label).toBe('Tacos, Eat, Go out, $.');
    expect(label).not.toContain('reaction');
    expect(label).not.toContain('both love');
  });

  it('appends the byline when there is one', async () => {
    const view = await makeView('eat', { name: 'Tacos' });
    expect(
      cardA11yLabel({ view, chips: [], mine: null, bothLove: false, byline: 'Sam added this' }),
    ).toBe('Tacos, Eat. Sam added this.');
  });

  it('a 120 code point emoji name appears whole in the label', async () => {
    const name = '\u{1F32E}'.repeat(120);
    expect(Array.from(name)).toHaveLength(120);
    const view = await makeView('eat', { name });
    const label = cardA11yLabel({ view, chips: [], mine: 'love', bothLove: false, byline: null });
    expect(label.startsWith(`${name}, Eat`)).toBe(true);
  });
});

describe('displayValue', () => {
  it('maps the documented examples', () => {
    expect(displayValue('how', 'order_in')).toBe('Order in');
    expect(displayValue('energy', 'low')).toBe('Low energy');
    expect(displayValue('timeNeeded', 'under_1h')).toBe('Under 1 hour');
    expect(displayValue('cost', '$$')).toBe('$$');
    expect(displayValue('cuisine', null)).toBeNull();
    expect(displayValue('cuisine', 'Thai')).toBe('Thai');
  });

  it('covers every enum value of FIELD_SPECS', () => {
    for (const [field, spec] of Object.entries(FIELD_SPECS)) {
      if (spec.type !== 'enum') continue;
      for (const value of spec.values) {
        const text = displayValue(field as FieldName, value);
        expect(text).not.toBeUndefined();
        expect(text).not.toBeNull();
        expect(text).not.toBe('');
        if (value !== '$' && value !== '$$' && value !== '$$$') {
          expect(text).not.toContain('_');
        }
      }
    }
  });

  it('gives each value of a field its own text', () => {
    for (const [field, spec] of Object.entries(FIELD_SPECS)) {
      if (spec.type !== 'enum') continue;
      const seen = spec.values.map((v) => displayValue(field as FieldName, v));
      expect(new Set(seen).size).toBe(seen.length);
    }
  });

  it('labels the four kinds', () => {
    expect(KIND_LABEL).toEqual({ eat: 'Eat', do: 'Do', watch: 'Watch', chore: 'Chore' });
  });
});
