import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { View } from 'react-native';
import { opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind, Reaction } from '@buridan/core';
import { IdeaCard, resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { measureAnchor, ZERO_ANCHOR } from '../../src/ideas/components/ReactionButton';
import type { Anchor } from '../../src/ideas/components/ReactionButton';
import { deriveRows } from '../../src/ideas/derive';
import type { IdeaRow } from '../../src/ideas/derive';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockChipCalls = { n: 0 };
jest.mock('../../src/ideas/card-model', () => {
  const actual = jest.requireActual<typeof import('../../src/ideas/card-model')>(
    '../../src/ideas/card-model',
  );
  return {
    ...actual,
    cardChips: (...args: Parameters<typeof actual.cardChips>) => {
      mockChipCalls.n += 1;
      return actual.cardChips(...args);
    },
  };
});

const NONE = { kind: null, labelIds: [], query: '' } as const;

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function react(s: FakeSession, id: string, v: Reaction | null): Promise<void> {
  await s.write(s.drafts().reactionSet(Number(s.nowMs()), id, v));
}

function firstRow(s: FakeSession): IdeaRow {
  const [row] = deriveRows(s.model(), s.slot(), NONE);
  if (row === undefined) throw new Error('no row');
  return row;
}

type Handlers = {
  onEdit: jest.Mock;
  onDelete: jest.Mock;
  onReact: jest.Mock;
  onOverflow: jest.Mock;
};

function handlers(): Handlers {
  return { onEdit: jest.fn(), onDelete: jest.fn(), onReact: jest.fn(), onOverflow: jest.fn() };
}

function card(
  row: IdeaRow,
  h: Handlers,
  o: { editable?: boolean; partnerName?: string | null; caption?: string } = {},
): ReactElement {
  return (
    <ThemeProvider scheme="light">
      <IdeaCard
        row={row}
        canEdit={o.editable ?? true}
        canReact={o.editable ?? true}
        canDelete={o.editable ?? true}
        partnerName={o.partnerName === undefined ? 'Alex' : o.partnerName}
        caption={o.caption}
        {...h}
      />
    </ThemeProvider>
  );
}

async function thaiRow(): Promise<{ s: FakeSession; row: IdeaRow }> {
  const s = createFakeSession({ partnerName: 'Alex' });
  await add(s, 'eat', { name: 'Thai takeout', how: 'order_in', cost: '$$', cuisine: 'Thai' });
  return { s, row: firstRow(s) };
}

function nodeText(node: unknown): string {
  return JSON.stringify(node, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
}

beforeEach(() => {
  mockChipCalls.n = 0;
  resetCardModelCache();
  mockFontScale(1);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

// Jest's View has measureInWindow as a mock that never answers; make it answer like a device.
const WINDOW_RECT: Anchor = { x: 12, y: 340, width: 76, height: 58 };
function answerMeasure(): void {
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    const cb = args[0] as (x: number, y: number, width: number, height: number) => void;
    cb(WINDOW_RECT.x, WINDOW_RECT.y, WINDOW_RECT.width, WINDOW_RECT.height);
  });
}

describe('IdeaCard', () => {
  it('renders name, chips and the reaction label', async () => {
    const { s, row: base } = await thaiRow();
    await react(s, base.id, 'love');
    const row = firstRow(s);
    await render(card(row, handlers()));
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    expect(screen.getByText('Order in')).toBeTruthy();
    expect(screen.getByText('$$')).toBeTruthy();
    expect(screen.getByText('Thai')).toBeTruthy();
    expect(screen.getByText('Love it')).toBeTruthy();
    expect(screen.getByTestId('kind-tile')).toBeTruthy();
  });

  it('a caption shows under the chips and is read with the card; no caption shows nothing', async () => {
    const { row } = await thaiRow();
    const view = await render(card(row, handlers()));
    expect(screen.queryByTestId('card-caption')).toBeNull();
    await view.rerender(card(row, handlers(), { caption: 'Checking that this saved' }));
    expect(screen.getByTestId('card-caption')).toBeTruthy();
    expect(screen.getByText('Checking that this saved')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Checking that this saved$/ })).toBeTruthy();
  });

  it('shows label chips and an overflow count', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const id = await add(s, 'eat', { name: 'Pho' });
    for (const label of ['std:outdoors', 'std:just-us', 'std:date-night']) {
      const draft = s.drafts().labelAdd(Number(s.nowMs()), s.model(), id, label);
      if (draft !== null) await s.write(draft);
    }
    const row = firstRow(s);
    expect(row.labelNames.length).toBe(3);
    const h = handlers();
    await render(card(row, h));
    await fireEvent.press(screen.getByText('+1'));
    expect(h.onOverflow).toHaveBeenCalledWith(row.id);
  });

  it('shows You both love this only when bothLove', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    const id = await add(s, 'eat', { name: 'Pizza' });
    await react(s, id, 'love');
    await render(card(firstRow(s), handlers()));
    expect(screen.queryByText('You both love this')).toBeNull();
    s.partnerWrites((w) => [w.reactionSet(Number(s.nowMs()), id, 'love')]);
    await render(card(firstRow(s), handlers()));
    expect(screen.getByText('You both love this')).toBeTruthy();
  });

  it('a row where the partner holds not_for_me looks identical to one with no partner reaction', async () => {
    const plain = createFakeSession({ partnerName: 'Alex' });
    const plainId = await add(plain, 'eat', { name: 'Pizza', how: 'order_in' });
    await react(plain, plainId, 'fine');
    const hostile = createFakeSession({ partnerName: 'Alex' });
    const hostileId = await add(hostile, 'eat', { name: 'Pizza', how: 'order_in' });
    await react(hostile, hostileId, 'fine');
    hostile.partnerWrites((w) => [w.reactionSet(Number(hostile.nowMs()), hostileId, 'not_for_me')]);

    const a = await render(card(firstRow(plain), handlers()));
    const treeA = nodeText(a.toJSON());
    // A second root, so the memo comparator cannot make the comparison trivial.
    const b = await render(card(firstRow(hostile), handlers()));
    const treeB = nodeText(b.toJSON());
    expect(treeB).toBe(treeA);
    expect(treeB).not.toContain('not_for_me');
    expect(treeB.toLowerCase()).not.toContain('not for me');
  });

  it('accessibility label reads the full sentence and actions are Edit, Delete and React', async () => {
    const { s, row: base } = await thaiRow();
    await react(s, base.id, 'love');
    s.partnerWrites((w) => [w.reactionSet(Number(s.nowMs()), base.id, 'love')]);
    const row = firstRow(s);
    await render(card(row, handlers()));
    const el = screen.getByLabelText(
      'Thai takeout, Eat, Order in, $$, Thai. Your reaction: love it. You both love this.',
    );
    expect(el.props.accessibilityActions).toEqual([
      { name: 'edit', label: 'Edit' },
      { name: 'delete', label: 'Delete' },
      { name: 'react', label: 'React' },
    ]);
  });

  it('activating the custom action Delete calls onDelete', async () => {
    answerMeasure();
    const { row } = await thaiRow();
    const h = handlers();
    await render(card(row, h));
    const el = screen.getByLabelText(/^Thai takeout, Eat/);
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
    expect(h.onDelete).toHaveBeenCalledWith(row.id);
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'edit' } });
    expect(h.onEdit).toHaveBeenCalledWith(row.id);
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'react' } });
    expect(h.onReact).toHaveBeenCalledTimes(1);
    expect(h.onReact.mock.calls[0]?.[0]).toBe(row.id);
    expect(h.onReact.mock.calls[0]?.[1]).toEqual(WINDOW_RECT);
  });

  it('editable false hides the reaction button and the actions', async () => {
    const { row } = await thaiRow();
    const h = handlers();
    await render(card(row, h, { editable: false }));
    const el = screen.getByLabelText(/^Thai takeout, Eat/);
    expect(el.props.accessibilityActions ?? []).toEqual([]);
    expect(screen.queryByTestId('reaction-button')).toBeNull();
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
    expect(h.onDelete).not.toHaveBeenCalled();
  });

  it('at font scale 2 the kind tile is absent and the reaction button follows the name in tree order', async () => {
    mockFontScale(2);
    const { row } = await thaiRow();
    const view = await render(card(row, handlers()));
    expect(screen.queryByTestId('kind-tile')).toBeNull();
    const tree = nodeText(view.toJSON());
    const nameAt = tree.indexOf('Thai takeout');
    const buttonAt = tree.indexOf('reaction-button');
    expect(nameAt).toBeGreaterThan(-1);
    expect(buttonAt).toBeGreaterThan(nameAt);
  });

  it('a 120 code point emoji and ZWJ name renders whole with no numberOfLines', async () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
    const name = `${family.repeat(17)}\u{1F600}`;
    expect(Array.from(name).length).toBe(120);
    const s = createFakeSession({ partnerName: 'Alex' });
    await add(s, 'do', { name });
    await render(card(firstRow(s), handlers()));
    const node = screen.getByText(name);
    expect(node.props.numberOfLines).toBeUndefined();
    expect(node.props.children).toBe(name);
  });

  it('right-to-left text renders without throwing', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    await add(s, 'eat', { name: 'מסעדה אוריה مطعم' });
    await expect(render(card(firstRow(s), handlers()))).resolves.toBeTruthy();
  });

  it('reaction button measures at least 44 by 58', async () => {
    const { row } = await thaiRow();
    await render(card(row, handlers()));
    const style = screen.getByTestId('reaction-button').props.style as unknown;
    const flat = Object.assign({}, ...[style].flat(Infinity).filter(Boolean)) as Record<
      string,
      number
    >;
    expect(flat['minWidth']).toBeGreaterThanOrEqual(44);
    expect(flat['minHeight']).toBeGreaterThanOrEqual(58);
  });

  it('pressing the reaction button calls onReact with the id and the measured anchor', async () => {
    answerMeasure();
    const { row } = await thaiRow();
    const h = handlers();
    await render(card(row, h));
    await fireEvent.press(screen.getByTestId('reaction-button'));
    expect(h.onReact).toHaveBeenCalledTimes(1);
    expect(h.onReact.mock.calls[0]?.[0]).toBe(row.id);
    expect(h.onReact.mock.calls[0]?.[1]).toEqual(WINDOW_RECT);
  });

  it('a view that cannot be measured yields a zero anchor', () => {
    const seen: Anchor[] = [];
    measureAnchor(null, (a) => seen.push(a));
    measureAnchor({}, (a) => seen.push(a));
    expect(seen).toEqual([ZERO_ANCHOR, ZERO_ANCHOR]);
  });

  it('re-render with an equal stamp does not call cardModelFor again', async () => {
    const { s, row } = await thaiRow();
    const h = handlers();
    const view = await render(card(row, h));
    expect(mockChipCalls.n).toBe(1);
    const same: IdeaRow = { ...row };
    await view.rerender(card(same, h));
    expect(mockChipCalls.n).toBe(1);
    // A new row object with the same stamp but a different render cause (a changed partner
    // name) still reuses the memoised chips.
    await view.rerender(card(same, h, { partnerName: 'Alexa' }));
    expect(mockChipCalls.n).toBe(1);
    await react(s, row.id, 'fine');
    await view.rerender(card(firstRow(s), h));
    expect(mockChipCalls.n).toBe(2);
  });

  it('byline shows for a partner idea and not for my own', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    await add(s, 'eat', { name: 'mine' });
    s.partnerWrites((w) => [w.ideaCreate(Number(s.nowMs()), 'eat', { name: 'theirs' })]);
    const [theirs, mine] = deriveRows(s.model(), s.slot(), NONE);
    if (theirs === undefined || mine === undefined) throw new Error('rows');
    const a = await render(card(theirs, handlers()));
    expect(screen.getByText('Alex added this')).toBeTruthy();
    expect(screen.getByLabelText(/Alex added this\.$/)).toBeTruthy();
    await a.rerender(card(mine, handlers()));
    expect(screen.queryByText(/added this/)).toBeNull();
  });

  it('shows no byline when the partner has no name', async () => {
    const s = createFakeSession({ partnerName: 'Alex' });
    s.partnerWrites((w) => [w.ideaCreate(Number(s.nowMs()), 'eat', { name: 'theirs' })]);
    await render(card(firstRow(s), handlers(), { partnerName: null }));
    expect(screen.queryByText(/added this/)).toBeNull();
  });
});
