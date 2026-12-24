import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, Alert, Animated, Text } from 'react-native';
import { opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind } from '@buridan/core';
import { resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { ideaKey, IdeaList, LIST_TUNING } from '../../src/ideas/components/IdeaList';
import { SwipeRow, swipeDecision } from '../../src/ideas/components/SwipeRow';
import { COPY } from '../../src/ideas/copy';
import { deriveRows } from '../../src/ideas/derive';
import type { IdeaRow } from '../../src/ideas/derive';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockLabelCalls = { n: 0 };
jest.mock('../../src/ideas/card-model', () => {
  const actual = jest.requireActual<typeof import('../../src/ideas/card-model')>(
    '../../src/ideas/card-model',
  );
  return {
    ...actual,
    cardA11yLabel: (...args: Parameters<typeof actual.cardA11yLabel>) => {
      mockLabelCalls.n += 1;
      return actual.cardA11yLabel(...args);
    },
  };
});

const NONE = { kind: null, labelIds: [], query: '' } as const;
const WIDTH = 400;

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function realRows(names: string[]): Promise<IdeaRow[]> {
  const s = createFakeSession({ partnerName: 'Alex' });
  for (const name of names) await add(s, 'eat', { name });
  return deriveRows(s.model(), s.slot(), NONE);
}

/** Clones one real row n times: cheap rows with distinct ids, names and stamps. */
async function manyRows(n: number): Promise<IdeaRow[]> {
  const [base] = await realRows(['Base']);
  if (base === undefined) throw new Error('no base row');
  const rows: IdeaRow[] = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      ...base,
      id: `idea-${i}`,
      stamp: `s${i}`,
      view: { ...base.view, id: `idea-${i}`, fields: { ...base.view.fields, name: `Idea ${i}` } },
    });
  }
  return rows;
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

type ListOpts = {
  loading?: boolean;
  editable?: boolean;
  header?: ReactElement;
  banner?: ReactElement;
  empty?: ReactElement;
  captions?: ReadonlyMap<string, string>;
};

function list(rows: IdeaRow[], h: Handlers, o: ListOpts = {}): ReactElement {
  return (
    <ThemeProvider scheme="light">
      <IdeaList
        rows={rows}
        loading={o.loading ?? false}
        canEdit={o.editable ?? true}
        canReact={o.editable ?? true}
        canDelete={o.editable ?? true}
        partnerName="Alex"
        captions={o.captions}
        header={o.header}
        banner={o.banner}
        empty={o.empty ?? <Text>nothing here</Text>}
        {...h}
      />
    </ThemeProvider>
  );
}

// Text and test ids of the rendered tree, in document order.
function flatten(node: unknown): string[] {
  if (node === null || node === undefined) return [];
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(flatten);
  const n = node as { props?: { testID?: unknown }; children?: unknown };
  const own = typeof n.props?.testID === 'string' ? [n.props.testID] : [];
  return [...own, ...flatten(n.children)];
}

function cardCount(): number {
  return screen.queryAllByTestId(/^idea-card-/).length;
}

// A single-finger touch history, enough for PanResponder's maths.
function history(startX: number, prevX: number, curX: number, prevT: number, curT: number) {
  return {
    numberActiveTouches: 1,
    indexOfSingleActiveTouch: 0,
    mostRecentTimeStamp: curT,
    touchBank: [
      {
        touchActive: true,
        startPageX: startX,
        startPageY: 50,
        startTimeStamp: 0,
        currentPageX: curX,
        currentPageY: 50,
        currentTimeStamp: curT,
        previousPageX: prevX,
        previousPageY: 50,
        previousTimeStamp: prevT,
      },
    ],
  };
}

function ev(touchHistory: ReturnType<typeof history>) {
  return { nativeEvent: { touches: [{}] }, touchHistory };
}

async function layout(node: Parameters<typeof fireEvent>[0], width = WIDTH): Promise<void> {
  await fireEvent.layout(node, { x: 0, y: 0, width, height: 96 });
}

/** Drags a swipe row by `dx` (negative is leftward) over `ms` and releases. */
async function drag(node: Parameters<typeof fireEvent>[0], dx: number, ms: number): Promise<void> {
  const start = 300;
  const mid = start + dx / 10;
  const end = start + dx;
  const props = (node as { props: Record<string, (e: unknown) => unknown> }).props;
  props['onStartShouldSetResponderCapture']?.(ev(history(start, start, start, 0, 1)));
  props['onMoveShouldSetResponderCapture']?.(ev(history(start, start, mid, 1, 2)));
  // Called directly: fireEvent only delivers responder events to a view that would accept the touch.
  await act(async () => {
    props['onResponderGrant']?.(ev(history(start, start, mid, 1, 2)));
    props['onResponderMove']?.(ev(history(start, mid, end, 2, ms)));
    props['onResponderRelease']?.(ev(history(start, mid, end, 2, ms)));
  });
}

beforeEach(() => {
  mockLabelCalls.n = 0;
  resetCardModelCache();
  mockFontScale(1);
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

describe('IdeaList', () => {
  it('renders 5000 rows without mounting them all', async () => {
    const rows = await manyRows(5000);
    await render(list(rows, handlers()));
    expect(cardCount()).toBeGreaterThan(0);
    expect(cardCount()).toBeLessThan(60);
  });

  it('keyExtractor is the idea id and the list has no getItemLayout', async () => {
    const [row] = await realRows(['Pho']);
    if (row === undefined) throw new Error('no row');
    await render(list([row], handlers()));
    expect(ideaKey(row)).toBe(row.id);
    expect(LIST_TUNING).toEqual({ initialNumToRender: 12, windowSize: 7 });
    expect(screen.getByTestId(`idea-card-${row.id}`)).toBeTruthy();
  });

  it('a caption goes on the matching card only', async () => {
    const rows = await realRows(['One', 'Two']);
    const target = rows[0]?.id ?? '';
    await render(
      list(rows, handlers(), { captions: new Map([[target, 'Checking that this saved']]) }),
    );
    expect(screen.getAllByTestId('card-caption')).toHaveLength(1);
    expect(screen.getByText('Checking that this saved')).toBeTruthy();
  });

  it('loading shows the skeleton, not the empty element', async () => {
    await render(list([], handlers(), { loading: true }));
    expect(screen.getByTestId('skeleton', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByText('nothing here')).toBeNull();
  });

  it('loading carries the list loading label and a busy state', async () => {
    const view = await render(list([], handlers(), { loading: true }));
    const region = screen.getByLabelText(COPY.extra.loadingIdeas);
    expect(region.props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));
    await view.rerender(list([], handlers(), { loading: false }));
    expect(screen.queryByLabelText(COPY.extra.loadingIdeas)).toBeNull();
    expect(screen.queryByTestId('skeleton', { includeHiddenElements: true })).toBeNull();
  });

  it('no rows and not loading shows the empty element', async () => {
    await render(list([], handlers()));
    expect(screen.getByText('nothing here')).toBeTruthy();
    expect(screen.queryByTestId('skeleton', { includeHiddenElements: true })).toBeNull();
  });

  it('editable false: no swipe responder, no reaction buttons, same card text', async () => {
    const rows = await realRows(['Thai takeout']);
    const view = await render(list(rows, handlers(), { editable: true }));
    expect(screen.getByTestId(`swipe-row-${rows[0]?.id}`)).toBeTruthy();
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    expect(screen.queryAllByText('React').length).toBeGreaterThan(0);
    await view.rerender(list(rows, handlers(), { editable: false }));
    expect(screen.queryByTestId(`swipe-row-${rows[0]?.id}`)).toBeNull();
    expect(screen.queryByText('React')).toBeNull();
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    const card = screen.getByLabelText(/^Thai takeout/);
    expect(card.props.accessibilityActions).toBeUndefined();
  });

  it('one edited row re-renders one card', async () => {
    const rows = await manyRows(50);
    const h = handlers();
    const view = await render(list(rows, h));
    const first = cardCount();
    expect(first).toBeGreaterThan(1);
    mockLabelCalls.n = 0;
    const edited = rows.slice();
    const old = edited[3] as IdeaRow;
    edited[3] = { ...old, stamp: 'edited', view: { ...old.view, fields: { name: 'Edited' } } };
    await view.rerender(list(edited, h));
    expect(mockLabelCalls.n).toBe(1);
    expect(screen.getByText('Edited')).toBeTruthy();
  });

  it('the banner slot renders above the first card, below the header', async () => {
    const rows = await realRows(['Pho']);
    await render(
      list(rows, handlers(), {
        header: <Text>HEADER</Text>,
        banner: <Text>BANNER</Text>,
      }),
    );
    const seen = flatten(screen.toJSON());
    const h = seen.indexOf('HEADER');
    const b = seen.indexOf('BANNER');
    const c = seen.findIndex((t) => t.startsWith('idea-card-'));
    expect(h).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(h);
    expect(c).toBeGreaterThan(b);
  });

  it('passes stable handlers: a card from an earlier render reaches the latest handler', async () => {
    const rows = await realRows(['Pho']);
    const first = handlers();
    const view = await render(list(rows, first));
    const second = handlers();
    // Same rows, same stamps: the memoised card does not re-render, so it still holds what it was given.
    await view.rerender(list(rows, second));
    const card = screen.getByLabelText(/^Pho/);
    await fireEvent(card, 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
    await fireEvent(card, 'accessibilityAction', { nativeEvent: { actionName: 'edit' } });
    expect(second.onDelete).toHaveBeenCalledWith(rows[0]?.id);
    expect(second.onEdit).toHaveBeenCalledWith(rows[0]?.id);
    expect(first.onDelete).not.toHaveBeenCalled();
    expect(first.onEdit).not.toHaveBeenCalled();
  });

  it('swipe left opens a visible Delete; deleting calls onDelete with the id and no dialog opens', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation();
    const rows = await realRows(['Pho']);
    const h = handlers();
    await render(list(rows, h));
    const row = screen.getByTestId(`swipe-row-${rows[0]?.id}`);
    await layout(row);
    expect(screen.queryByText('Delete')).toBeNull();
    await drag(row, -200, 400);
    const del = screen.getByText('Delete');
    await fireEvent.press(del);
    expect(h.onDelete).toHaveBeenCalledTimes(1);
    expect(h.onDelete).toHaveBeenCalledWith(rows[0]?.id);
    expect(alert).not.toHaveBeenCalled();
  });

  it('a short slow swipe stays closed', async () => {
    const rows = await realRows(['Pho']);
    await render(list(rows, handlers()));
    const row = screen.getByTestId(`swipe-row-${rows[0]?.id}`);
    await layout(row);
    await drag(row, -40, 2000);
    expect(screen.queryByText('Delete')).toBeNull();
  });

  it('a tap on the row while open closes it', async () => {
    const rows = await realRows(['Pho']);
    const h = handlers();
    await render(list(rows, h));
    const row = screen.getByTestId(`swipe-row-${rows[0]?.id}`);
    await layout(row);
    await drag(row, -200, 400);
    await fireEvent.press(screen.getByTestId('swipe-close'));
    expect(screen.queryByText('Delete')).toBeNull();
    expect(h.onEdit).not.toHaveBeenCalled();
  });

  it('reduced motion: opening the swipe sets no running Animated timing', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const timing = jest.spyOn(Animated, 'timing');
    const rows = await realRows(['Pho']);
    await render(list(rows, handlers()));
    await act(async () => {});
    const row = screen.getByTestId(`swipe-row-${rows[0]?.id}`);
    await layout(row);
    await drag(row, -200, 400);
    expect(screen.getByText('Delete')).toBeTruthy();
    expect(timing).not.toHaveBeenCalled();
  });

  it('without reduced motion the swipe animates with one timing', async () => {
    const timing = jest.spyOn(Animated, 'timing');
    const rows = await realRows(['Pho']);
    await render(list(rows, handlers()));
    const row = screen.getByTestId(`swipe-row-${rows[0]?.id}`);
    await layout(row);
    await drag(row, -200, 400);
    expect(timing).toHaveBeenCalledTimes(1);
  });
});

describe('SwipeRow', () => {
  it('does not capture vertical or tiny moves, so the list keeps scrolling', async () => {
    await render(
      <ThemeProvider scheme="light">
        <SwipeRow enabled onDelete={jest.fn()} testID="sr">
          <Text>child</Text>
        </SwipeRow>
      </ThemeProvider>,
    );
    const row = screen.getByTestId('sr');
    const capture = row.props.onMoveShouldSetResponderCapture as (e: unknown) => boolean;
    const start = row.props.onStartShouldSetResponderCapture as (e: unknown) => boolean;
    const vertical = (dy: number, dx: number) => ({
      nativeEvent: { touches: [{}] },
      touchHistory: {
        ...history(300, 300, 300 + dx, 0, 16),
        touchBank: [
          {
            ...history(300, 300, 300 + dx, 0, 16).touchBank[0],
            startPageY: 50,
            previousPageY: 50,
            currentPageY: 50 + dy,
          },
        ],
      },
    });
    start(vertical(0, 0));
    expect(capture(vertical(30, -10))).toBe(false);
    start(vertical(0, 0));
    expect(capture(vertical(0, -6))).toBe(false);
    start(vertical(0, 0));
    expect(capture(vertical(2, -30))).toBe(true);
  });

  it('enabled false renders children only', async () => {
    await render(
      <ThemeProvider scheme="light">
        <SwipeRow enabled={false} onDelete={jest.fn()} testID="sr">
          <Text>child</Text>
        </SwipeRow>
      </ThemeProvider>,
    );
    expect(screen.getByText('child')).toBeTruthy();
    expect(screen.queryByTestId('sr')).toBeNull();
  });
});

describe('swipeDecision', () => {
  it('opens past 40 percent of the width or at a fast leftward velocity and closes otherwise', () => {
    expect(swipeDecision(-161, 0, 400)).toBe('open');
    expect(swipeDecision(-160, 0, 400)).toBe('close');
    expect(swipeDecision(-40, 0, 400)).toBe('close');
    expect(swipeDecision(-40, -0.5, 400)).toBe('open');
    expect(swipeDecision(-40, -0.49, 400)).toBe('close');
    expect(swipeDecision(200, 0, 400)).toBe('close');
    expect(swipeDecision(200, 2, 400)).toBe('close');
    expect(swipeDecision(-200, 0, 0)).toBe('close');
  });
});
