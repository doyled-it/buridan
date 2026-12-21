// Task 31: contract and privacy tests for the ideas screens (design 13). Real drafts from DraftWriter
// go through the fake session (applyOp) and the tests compare what the screens show with what core
// itself reports (`listIdeas`, `ideaView`, `listLabels`, `reactionView`). The screens must not compute
// their own view of the model.
//
// The privacy tests (Review Focus 1) compare a screen where the partner holds a reaction with the SAME
// screen where the partner holds none, stage by stage: the full rendered JSON, every toast, every
// screen reader announcement. The only difference allowed is the "You both love this" badge, and only
// when both love. Each check has a negative control, a deliberately leaky stand-in rendered through
// the same audit, so a check that cannot fail is caught here.

import { useEffect } from 'react';
import type { ComponentType, ReactElement } from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import ReactNative from 'react-native';
import {
  FIELD_SPECS,
  OP,
  applyOp,
  createState,
  ideaView,
  lastDone,
  listIdeas,
  listLabels,
  opKey,
  parseOp,
  reactionView,
} from '@buridan/core';
import type {
  FieldName,
  FieldValue,
  IdeaView,
  Kind,
  Op,
  Reaction,
  Roster,
  Slot,
} from '@buridan/core';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
import LabelsRoute from '../../src/app/labels';
import Starter from '../../src/app/starter';
import Ideas from '../../src/app/(tabs)/ideas';
import { resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { COPY } from '../../src/ideas/copy';
import { deriveRows } from '../../src/ideas/derive';
import { clearDraft } from '../../src/ideas/draft-store';
import { labelPick } from '../../src/ideas/label-pick';
import { pendingSaves } from '../../src/ideas/pending-saves';
import { adaptSession } from '../../src/ideas/session';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { changeKind } from '../../src/ideas/write-flow';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost, useToast } from '../../src/ui/ToastHost';
import { SELF_DEVICE, createFakeSession } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

declare const __dirname: string;
const path = jest.requireActual<{
  resolve(...p: string[]): string;
  relative(a: string, b: string): string;
  join(...p: string[]): string;
}>('path');
const fs = jest.requireActual<{
  readdirSync(
    p: string,
    o: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(p: string, e: 'utf8'): string;
}>('fs');
const ts = jest.requireActual<typeof import('typescript')>('typescript');
type TsNode = import('typescript').Node;

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockSetOptions = jest.fn();
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack }),
    useLocalSearchParams: () => mockParams.current,
    useNavigation: () => ({ setOptions: mockSetOptions }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

// A module mock that throws if anything in the screens' tree reads it: the screens never read both
// partners' reactions (design 6.5, Review Focus 1).
jest.mock('@buridan/core', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@buridan/core');
  const mocked: Record<string, unknown> = { __esModule: true };
  for (const key of Object.keys(actual)) {
    if (key !== 'reactionsForDrawing') mocked[key] = actual[key];
  }
  Object.defineProperty(mocked, 'reactionsForDrawing', {
    enumerable: false,
    get(): never {
      throw new Error('reactionsForDrawing was read by a screen');
    },
  });
  return mocked;
});

const realOS = Platform.OS;
const realVersion = Platform.Version;
function setPlatform(os: 'ios' | 'android', version: string): void {
  Platform.OS = os;
  Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
}

let announced: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockParams.current = {};
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  resetCardModelCache();
  clearDraft('new');
  labelPick.begin('none', []);
  setPlatform('android', '15');
  // A fixed motion setting keeps the toast's opacity the same in every render.
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  announced = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  const handles = new WeakMap<object, number>();
  let next = 100;
  jest.spyOn(ReactNative, 'findNodeHandle').mockImplementation((ref) => {
    if (ref === null || ref === undefined || typeof ref !== 'object') return undefined;
    if (!handles.has(ref)) handles.set(ref, next++);
    return handles.get(ref);
  });
});

afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
  pendingSaves.snapshot().forEach((p) => pendingSaves.remove(p.ideaId));
  pendingSaves.takeRetry();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// -- helpers ------------------------------------------------------------------------------------

function app(node: ReactElement): ReactElement {
  return (
    <ThemeProvider scheme="light">
      <ToastHost>{node}</ToastHost>
    </ThemeProvider>
  );
}

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

/** The partner adds an idea; its id is the newest one in the model. */
function partnerAdd(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): string {
  s.partnerWrites((w) => [w.ideaCreate(Number(s.nowMs()), kind, fields)]);
  const newest = listIdeas(s.model(), { includeDeleted: true }).at(-1);
  if (newest === undefined) throw new Error('partner create failed');
  return newest.id;
}

async function addLabel(s: FakeSession, name: string): Promise<string> {
  const r = await s.write(s.drafts().labelCreate(Number(s.nowMs()), name));
  if (!r.ok) throw new Error('label create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function attach(s: FakeSession, idea: string, label: string): Promise<void> {
  const draft = s.drafts().labelAdd(Number(s.nowMs()), s.model(), idea, label);
  if (draft === null) throw new Error('label already there');
  await s.write(draft);
}

async function myReaction(s: FakeSession, idea: string, v: Reaction | null): Promise<void> {
  const r = await s.write(s.drafts().reactionSet(Number(s.nowMs()), idea, v));
  if (!r.ok) throw new Error('reaction failed');
}

/**
 * The partner's own clock time. A fixed value, so a partner write never moves the fake's shared
 * clock: the same screen with and without it then differs by the reaction alone.
 */
const PARTNER_AT = 1_700_000_000_500;

function partnerReaction(s: FakeSession, idea: string, v: Reaction | null): void {
  s.partnerWrites((w) => [w.reactionSet(PARTNER_AT, idea, v)]);
}

async function openIdeas(fake: FakeSession) {
  return renderWithSession(app(<Ideas />), fake);
}

async function flush(): Promise<void> {
  await act(async () => {});
}

// -- reading the rendered tree --------------------------------------------------------------------

type TreeNode = {
  type: string;
  props: Record<string, unknown>;
  children: (TreeNode | string)[] | null;
};

function treeNow(): TreeNode[] {
  const json = screen.toJSON() as unknown;
  if (json === null) return [];
  return (Array.isArray(json) ? json : [json]) as TreeNode[];
}

/**
 * The tree as text, for comparing two renders. A list's `data` prop carries the rows (bigint clocks
 * included), so those print as digits and stay in the text: a field added to a row shows up. Functions
 * and React elements (a list's header, its empty state) print as markers: what they render is already
 * in the tree. A cycle prints as a marker.
 *
 * With `forgetBadge` the text is what the same screen would print had the partner not loved the
 * idea: the badge node, its sentence in every label, and `bothLove` in the row data (with its digit in
 * the row's stamp) are left out. Nothing else is touched, so any other difference still shows.
 */
function toJson(nodes: unknown, forgetBadge = false): string {
  const sentence = ` ${COPY.bothLove}.`;
  const path: unknown[] = [];
  const plain = (v: unknown): unknown => {
    if (typeof v === 'bigint') return `${v}n`;
    if (typeof v === 'function') return '[function]';
    if (typeof v === 'symbol') return '[symbol]';
    if (typeof v === 'string') return forgetBadge ? v.split(sentence).join('') : v;
    if (v === null || typeof v !== 'object') return v;
    // A React element (not a rendered test node, which carries its own marker) is a marker.
    const marker = (v as { $$typeof?: unknown }).$$typeof;
    if (typeof marker === 'symbol' && String(marker).includes('element')) return '[element]';
    if (path.includes(v)) return '[cycle]';
    if (
      forgetBadge &&
      (v as { props?: { testID?: unknown } }).props?.testID === 'both-love-badge'
    ) {
      return undefined;
    }
    path.push(v);
    let out: unknown;
    if (Array.isArray(v)) {
      out = v.map(plain).filter((x) => x !== undefined);
    } else {
      const entries = Object.entries(v).map(([k, x]) => [k, plain(x)] as const);
      const row = Object.fromEntries(entries) as Record<string, unknown>;
      if (forgetBadge && row['bothLove'] === true) {
        row['bothLove'] = false;
        if (typeof row['stamp'] === 'string') {
          row['stamp'] = row['stamp'].replace(/\|1\|([^|]*)$/, '|0|$1');
        }
      }
      out = row;
    }
    path.pop();
    return out;
  };
  return JSON.stringify(plain(nodes));
}

function walk(nodes: readonly (TreeNode | string)[], visit: (n: TreeNode) => void): void {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    visit(n);
    if (n.children !== null) walk(n.children, visit);
  }
}

/** Every string a person or a screen reader could meet: text, labels, hints, values, placeholders. */
function stringsIn(nodes: readonly TreeNode[]): string[] {
  const out: string[] = [];
  walk(nodes, (n) => {
    for (const [key, value] of Object.entries(n.props)) {
      if (key === 'style') continue;
      if (typeof value === 'string') out.push(value);
      else if (key === 'accessibilityValue' && value !== null && typeof value === 'object') {
        const text = (value as { text?: unknown }).text;
        if (typeof text === 'string') out.push(text);
      }
    }
    for (const c of n.children ?? []) if (typeof c === 'string') out.push(c);
  });
  return out;
}

function textChildren(nodes: readonly (TreeNode | string)[]): string[] {
  const out: string[] = [];
  const visit = (list: readonly (TreeNode | string)[]): void => {
    for (const n of list) {
      if (typeof n === 'string') out.push(n);
      else if (n.children !== null) visit(n.children);
    }
  };
  visit(nodes);
  return out;
}

/** The idea cards in screen order: id and the texts inside each. */
function cardsNow(): { id: string; texts: string[] }[] {
  const out: { id: string; texts: string[] }[] = [];
  walk(treeNow(), (n) => {
    const id = n.props['testID'];
    if (typeof id === 'string' && id.startsWith('idea-card-')) {
      out.push({ id: id.slice('idea-card-'.length), texts: textChildren(n.children ?? []) });
    }
  });
  return out;
}

// -- 1. the list shows what core lists ------------------------------------------------------------

describe('the Ideas screen against core', () => {
  it('the Ideas screen shows exactly the names listIdeas returns, newest first', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    // Eight live ideas from two phones, interleaved, two with the same name, one deleted.
    const created: string[] = [];
    created.push(await add(fake, 'eat', { name: 'Thai takeout' }));
    created.push(partnerAdd(fake, 'do', { name: 'Walk to the bakery' }));
    const gone = await add(fake, 'watch', { name: 'Gone before the list opens' });
    created.push(await add(fake, 'eat', { name: 'Pho' }));
    created.push(partnerAdd(fake, 'eat', { name: 'Pho' }));
    created.push(await add(fake, 'chore', { name: 'Clean the oven' }));
    created.push(partnerAdd(fake, 'watch', { name: 'Caf\u00e9 Society' }));
    created.push(await add(fake, 'do', { name: 'Board games' }));
    created.push(await add(fake, 'watch', { name: 'Heat' }));
    await fake.write(fake.drafts().ideaDelete(Number(fake.nowMs()), gone));

    const model = fake.model();
    const oldestFirst = listIdeas(model);
    // The model is what the test thinks it is: creation order, the deleted idea left out.
    expect(oldestFirst.map((v) => v.id)).toEqual(created);
    expect(oldestFirst.length).toBeGreaterThanOrEqual(6);
    expect(new Set(oldestFirst.map((v) => v.id)).size).toBe(oldestFirst.length);

    await openIdeas(fake);
    const expectedIds = [...oldestFirst].reverse().map((v) => v.id);
    const expectedNames = [...oldestFirst].reverse().map((v) => String(v.fields['name']));
    const shown = cardsNow();
    expect(shown.map((c) => c.id)).toEqual(expectedIds);
    // The first text in a card is the idea's name.
    expect(shown.map((c) => c.texts[0])).toEqual(expectedNames);
    expect(screen.queryByText('Gone before the list opens')).toBeNull();

    // A newer idea from the partner arrives and goes to the top; a delete by the partner drops one.
    let newer = '';
    await act(async () => {
      newer = partnerAdd(fake, 'do', { name: 'Picnic' });
    });
    expect(cardsNow().map((c) => c.id)).toEqual(
      [...listIdeas(fake.model())].reverse().map((v) => v.id),
    );
    expect(cardsNow()[0]?.id).toBe(newer);
    await act(async () =>
      fake.partnerWrites((w) => [w.ideaDelete(Number(fake.nowMs()), created[2] as string)]),
    );
    const after = [...listIdeas(fake.model())].reverse();
    expect(after).toHaveLength(oldestFirst.length);
    expect(cardsNow().map((c) => c.id)).toEqual(after.map((v) => v.id));
    expect(cardsNow().map((c) => c.texts[0])).toEqual(after.map((v) => String(v.fields['name'])));
  });

  // The chip fields per kind come from design 6.3, written out here on purpose: the test must not
  // read them from the module it checks.
  const CHIP_FIELDS: Record<Kind, readonly FieldName[]> = {
    eat: ['how', 'cost', 'cuisine'],
    do: ['place', 'energy', 'timeNeeded'],
    watch: ['format', 'length', 'genre'],
    chore: ['choreEffort'],
  };
  const SHOWN: Partial<Record<FieldName, Record<string, string>>> = {
    how: { cook: 'Cook at home', order_in: 'Order in', go_out: 'Go out' },
    cost: { $: '$', $$: '$$', $$$: '$$$' },
    place: { out: 'Out', home: 'Home' },
    energy: { low: 'Low energy', lots: 'Lots of energy' },
    timeNeeded: { under_1h: 'Under 1 hour' },
    format: { movie: 'Movie' },
    length: { long: 'Long' },
    choreEffort: { heavy: 'Heavy' },
  };
  const MONTHS = [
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

  /** What a card must show for an idea, read from core's own views. */
  function expectedChips(fake: FakeSession, id: string): string[] {
    const model = fake.model();
    const view = ideaView(model, id) as IdeaView;
    const out: string[] = [];
    for (const field of CHIP_FIELDS[view.kind]) {
      const raw = view.fields[field];
      if (raw === undefined || raw === null || raw === '') continue;
      const mapped = SHOWN[field]?.[raw];
      if (mapped === undefined && FIELD_SPECS[field].type === 'enum') {
        throw new Error(`the test has no display text for ${field}=${raw}`);
      }
      out.push(mapped ?? raw);
    }
    if (view.kind === 'chore') {
      const done = lastDone(model, id);
      if (done !== null) out.push(`Last done in ${MONTHS[Number(done.slice(5, 7)) - 1]}`);
    }
    const names = new Map(listLabels(model).map((l) => [l.id, l.name]));
    const labels = view.labels.map((l) => names.get(l) as string);
    out.push(...labels.slice(0, 2));
    if (labels.length > 2) out.push(`+${labels.length - 2}`);
    return out;
  }

  const REACT_WORD = COPY.reactionText.react;

  /** Each card's texts must be: the name, then exactly the chips core's views give, then the react label. */
  function expectCards(fake: FakeSession): void {
    const shown = cardsNow();
    const live = [...listIdeas(fake.model())].reverse();
    expect(shown.map((c) => c.id)).toEqual(live.map((v) => v.id));
    for (const card of shown) {
      const view = ideaView(fake.model(), card.id) as IdeaView;
      expect(card.texts).toEqual([
        String(view.fields['name']),
        ...expectedChips(fake, card.id),
        REACT_WORD,
      ]);
    }
  }

  it('chips and labels shown equal ideaView fields and listLabels names', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    const rainy = await addLabel(fake, 'Rainy day');
    const thai = await add(fake, 'eat', {
      name: 'Thai takeout',
      how: 'order_in',
      cost: '$$',
      cuisine: 'Thai',
    });
    const walk = await add(fake, 'do', {
      name: 'Walk to the bakery',
      place: 'out',
      energy: 'low',
      timeNeeded: 'under_1h',
    });
    const heat = await add(fake, 'watch', {
      name: 'Heat',
      format: 'movie',
      length: 'long',
      genre: 'Thriller',
    });
    const oven = await add(fake, 'chore', { name: 'Clean the oven', choreEffort: 'heavy' });
    const toast = await add(fake, 'eat', { name: 'Plain toast', how: 'cook', cost: '$' });
    await attach(fake, thai, 'std:just-us');
    await attach(fake, thai, rainy);
    await attach(fake, thai, 'std:alcohol');
    await attach(fake, walk, 'std:outdoors');
    await attach(fake, heat, rainy);
    await fake.write(
      fake.drafts().historyAdd(Number(fake.nowMs()), {
        idea: oven,
        name: 'Clean the oven',
        kind: 'chore',
        date: '2026-10-14',
      }),
    );
    await openIdeas(fake);

    // Sanity on the fixtures: the model holds what the test wrote, and the card has real content.
    expect(ideaView(fake.model(), thai)?.labels).toHaveLength(3);
    expect(expectedChips(fake, thai)).toEqual([
      'Order in',
      '$$',
      'Thai',
      expect.any(String),
      expect.any(String),
      '+1',
    ]);
    expect(expectedChips(fake, oven)).toEqual(['Heavy', 'Last done in October']);
    expect(ideaView(fake.model(), toast)?.fields['cuisine']).toBeNull();
    expectCards(fake);

    // The partner edits a field, renames a label and removes another: the cards follow core's views.
    await act(async () =>
      fake.partnerWrites((w) => [
        w.ideaEdit(Number(fake.nowMs()), thai, { cost: '$$$', cuisine: 'Isaan' }),
        w.labelEdit(Number(fake.nowMs()), rainy, { name: 'Wet day' }),
        w.labelEdit(Number(fake.nowMs()), 'std:alcohol', { removed: true }),
      ]),
    );
    expect(listLabels(fake.model()).map((l) => l.name)).toContain('Wet day');
    expect(listLabels(fake.model()).map((l) => l.name)).not.toContain('Alcohol');
    expect(ideaView(fake.model(), thai)?.labels).toHaveLength(2);
    expectCards(fake);
    const thaiTexts = cardsNow().find((c) => c.id === thai)?.texts ?? [];
    expect(thaiTexts).toContain('Wet day');
    expect(thaiTexts).toContain('$$$');
    expect(thaiTexts).toContain('Isaan');
    expect(thaiTexts).not.toContain('Alcohol');
    expect(thaiTexts.some((t) => t.startsWith('+'))).toBe(false);
    expect(screen.queryByText('Rainy day')).toBeNull();
  });
});

// -- 3. privacy: the partner's reaction ----------------------------------------------------------------

type PartnerValue = Reaction | 'none';
type ScreenUnderTest = ComponentType<{ partner: PartnerValue }>;

const RealIdeas: ScreenUnderTest = () => <Ideas />;

const REACTIONS: readonly Reaction[] = ['love', 'fine', 'not_for_me'];
const MINE_VALUES: readonly (Reaction | null)[] = [null, 'love', 'fine', 'not_for_me'];
const PARTNER_NAME = 'Alex';

interface Stage {
  name: string;
  /** My reaction to the target idea at this stage, checked against the reaction button. */
  mine: Reaction | null;
  popoverOpen: boolean;
  /** False once the target idea is deleted. */
  cardPresent: boolean;
  tree: TreeNode[];
  json: string;
  /** Screen reader announcements made since the previous stage. */
  announcements: string[];
}

const YOUR_REACTION: Record<Reaction, string> = {
  love: 'Your reaction: love it',
  fine: 'Your reaction: fine',
  not_for_me: 'Your reaction: not for me',
};

/**
 * Plays one session on the Ideas screen and records the screen after every step: the target idea
 * (mine, the oldest, so a ranking leak would move it), one neutral idea of mine, and one idea the
 * partner added. The partner holds `partner` on the target and on their own idea, set before the
 * screen opens or live while it is open.
 */
async function runSession(o: {
  Screen: ScreenUnderTest;
  partner: PartnerValue;
  mine: Reaction | null;
  timing: 'before' | 'live';
  os: 'ios' | 'android';
}): Promise<Stage[]> {
  resetCardModelCache();
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  setPlatform(o.os, o.os === 'ios' ? '18.4' : '15');
  announced.mockClear();

  const fake = createFakeSession({ mode: 'paired', partnerName: PARTNER_NAME });
  const target = await add(fake, 'eat', { name: 'Thai takeout', cuisine: 'Thai' });
  await add(fake, 'do', { name: 'Walk to the bakery' });
  const theirs = partnerAdd(fake, 'watch', { name: 'Heat' });
  if (o.mine !== null) await myReaction(fake, target, o.mine);
  const partnerActs = (): void => {
    if (o.partner === 'none') return;
    const value = o.partner;
    fake.partnerWrites((w) => [
      w.reactionSet(PARTNER_AT, target, value),
      w.reactionSet(PARTNER_AT, theirs, value),
    ]);
  };
  if (o.timing === 'before') partnerActs();

  await renderWithSession(app(<o.Screen partner={o.partner} />), fake);
  if (o.timing === 'live') await act(async () => partnerActs());

  const stages: Stage[] = [];
  let seen = 0;
  const card = (): ReturnType<typeof screen.getByTestId> =>
    screen.getByTestId(`idea-card-${target}`);
  const record = async (
    name: string,
    mine: Reaction | null,
    popoverOpen: boolean,
    cardPresent: boolean,
  ): Promise<void> => {
    await flush();
    // The harness's own claims are checked against the screen, so the stages mean what they say.
    if (cardPresent) {
      const label = within(card()).getByTestId('reaction-button').props.accessibilityLabel;
      expect(label).toBe(mine === null ? COPY.extra.reactToIdea : YOUR_REACTION[mine]);
    } else {
      expect(screen.queryByTestId(`idea-card-${target}`)).toBeNull();
    }
    expect(screen.queryByTestId('reaction-popover') !== null).toBe(popoverOpen);
    const tree = treeNow();
    const calls = announced.mock.calls.map((c) => String(c[0]));
    stages.push({
      name,
      mine,
      popoverOpen,
      cardPresent,
      tree,
      json: toJson(tree),
      announcements: calls.slice(seen),
    });
    seen = calls.length;
  };
  const open = async (): Promise<void> => {
    await fireEvent.press(within(card()).getByTestId('reaction-button'));
  };
  const pick = async (label: string): Promise<void> => {
    await fireEvent.press(screen.getByRole('menuitem', { name: label }));
  };

  await record('opened', o.mine, false, true);
  await open();
  await record('menu open', o.mine, true, true);
  await pick(COPY.reactionText.fine);
  await record('chose fine', 'fine', false, true);
  await open();
  await pick(COPY.reactionText.loveIt);
  await record('chose love', 'love', false, true);
  const pressable = within(card()).getByRole('button', { name: /^Thai takeout/ });
  await fireEvent(pressable, 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
  await record('deleted', 'love', false, false);
  await fireEvent.press(screen.getByTestId('toast-action'));
  await record('undone', 'love', false, true);

  await act(async () => screen.unmount());
  return stages;
}

type Category =
  'enum' | 'own-word' | 'partner-wording' | 'badge' | 'identity' | 'announce' | 'order';

/**
 * What a session shows that it must not. `control` is the same session with the partner holding no
 * reaction. Every finding is `category|stage|detail`.
 */
function privacyFindings(
  run: readonly Stage[],
  control: readonly Stage[],
  partner: PartnerValue,
): string[] {
  const found: string[] = [];
  const flag = (category: Category, stage: string, detail: string): number =>
    found.push(`${category}|${stage}|${detail}`);
  if (run.length !== control.length) flag('identity', 'all', 'a different number of stages');
  run.forEach((s, i) => {
    const c = control[i];
    if (c === undefined) return;
    const strings = stringsIn(s.tree);

    // Never the raw reaction names, anywhere in the tree.
    // (My own reaction may hold the name, in the list's row data, while I hold it.)
    if (s.mine !== 'not_for_me' && s.json.includes('not_for_me')) {
      flag('enum', s.name, 'not_for_me in the tree');
    }

    // The words of a reaction appear only as my own (my button, my menu), never otherwise.
    const mineWords = (word: RegExp, own: boolean): void => {
      if (own) return;
      if (strings.some((t) => word.test(t))) flag('own-word', s.name, word.source);
    };
    mineWords(/not for me/i, s.mine === 'not_for_me' || s.popoverOpen);
    mineWords(/\bfine\b/i, s.mine === 'fine' || s.popoverOpen);

    // The partner is never named next to a reaction, and never described as reacting.
    for (const t of strings) {
      if (t.includes(PARTNER_NAME) && /love|like|fine|not for me|react|hate/i.test(t)) {
        flag('partner-wording', s.name, t);
      }
      if (/partner'?s?\W+(react|love|fine|not|like|hate)/i.test(t))
        flag('partner-wording', s.name, t);
    }
    for (const a of s.announcements) {
      if (/not for me|not_for_me/i.test(a)) flag('announce', s.name, a);
      if (a.includes(PARTNER_NAME)) flag('announce', s.name, a);
    }

    // The badge, exactly when both love: as text, as a node and as a sentence of the card's label.
    const expectBadge = partner === 'love' && s.mine === 'love' && s.cardPresent;
    const want = expectBadge ? 1 : 0;
    let nodes = 0;
    walk(s.tree, (n) => {
      if (n.props['testID'] === 'both-love-badge') {
        nodes += 1;
        if (textChildren(n.children ?? []).join('') !== COPY.bothLove) {
          flag('badge', s.name, 'the badge holds more than its text');
        }
      }
    });
    const texts = strings.filter((t) => t === COPY.bothLove).length;
    // Once as the badge's text, and the same sentence once inside the card's label.
    const sentences = strings.filter((t) => t.includes(`${COPY.bothLove}.`)).length;
    if (nodes !== want) flag('badge', s.name, `${nodes} badge nodes, expected ${want}`);
    if (texts !== want) flag('badge', s.name, `${texts} badge texts, expected ${want}`);
    if (sentences !== want) flag('badge', s.name, `${sentences} label sentences, expected ${want}`);

    // The order of the cards, then the whole tree, then what was spoken.
    const idsOf = (st: Stage): string => {
      const ids: string[] = [];
      walk(st.tree, (n) => {
        const id = n.props['testID'];
        if (typeof id === 'string' && id.startsWith('idea-card-')) ids.push(id);
      });
      return ids.join(',');
    };
    if (idsOf(s) !== idsOf(c)) flag('order', s.name, `${idsOf(s)} against ${idsOf(c)}`);
    const comparable = expectBadge ? toJson(s.tree, true) : s.json;
    if (comparable !== c.json)
      flag(
        'identity',
        s.name,
        `differs from the screen with no partner reaction: ${firstDifference(comparable, c.json)}`,
      );
    if (JSON.stringify(s.announcements) !== JSON.stringify(c.announcements)) {
      flag(
        'announce',
        s.name,
        `${JSON.stringify(s.announcements)} against ${JSON.stringify(c.announcements)}`,
      );
    }
  });
  return found;
}

/** Where two texts first differ, with some text around the spot. */
function firstDifference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return `...${a.slice(Math.max(0, i - 60), i + 80)} <> ${b.slice(Math.max(0, i - 60), i + 80)}`;
}

const categoriesOf = (findings: string[]): string[] => [
  ...new Set(findings.map((f) => f.split('|')[0] as string)),
];

describe('privacy: the partner reaction', () => {
  it('rendered tree never contains a partner not_for_me: for each of love, fine, not_for_me held by the partner, the full rendered JSON, every accessibilityLabel and every toast on the Ideas screen contains the badge only when both love', async () => {
    const findings: string[] = [];
    let badgeStages = 0;
    for (const os of ['ios', 'android'] as const) {
      const timings = os === 'ios' ? (['before', 'live'] as const) : (['before'] as const);
      for (const mine of MINE_VALUES) {
        const control = await runSession({
          Screen: RealIdeas,
          partner: 'none',
          mine,
          timing: 'before',
          os,
        });
        // The control itself is clean: no badge, no raw reaction names, nothing about the partner.
        expect(privacyFindings(control, control, 'none')).toEqual([]);
        for (const partner of REACTIONS) {
          for (const timing of timings) {
            const run = await runSession({ Screen: RealIdeas, partner, mine, timing, os });
            for (const f of privacyFindings(run, control, partner)) {
              findings.push(`${os} partner=${partner} mine=${String(mine)} ${timing}: ${f}`);
            }
            badgeStages += run.filter(
              (s) => s.tree.length > 0 && toJson(s.tree).includes('both-love-badge'),
            ).length;
          }
        }
      }
    }
    expect(findings).toEqual([]);
    // The audit did see the badge where both love (love/love on 3 stages, plus love/love after the
    // actions), so "no findings" is not an empty run.
    expect(badgeStages).toBeGreaterThan(0);
  }, 300_000);

  // Negative controls: each stand-in leaks in one way, and the audit must name that way. A check that
  // cannot fail would let a real leak through.
  const WORD: Record<Reaction, string> = {
    love: 'loves it',
    fine: 'is fine with it',
    not_for_me: 'says not for me',
  };

  const leakyText: ScreenUnderTest = ({ partner }) => (
    <>
      <Ideas />
      {partner === 'none' ? null : <Text>{`${PARTNER_NAME} ${WORD[partner]}`}</Text>}
    </>
  );
  // No word a person would read, only a code: only the full JSON comparison can see it.
  const leakyCode: ScreenUnderTest = ({ partner }) => (
    <View accessibilityHint={partner === 'none' ? undefined : `r${partner.length}`}>
      <Ideas />
    </View>
  );
  // A visual leak: the card area dims when the partner is not for it.
  const leakyStyle: ScreenUnderTest = ({ partner }) => (
    <View style={{ flex: 1, opacity: partner === 'not_for_me' ? 0.4 : 1 }}>
      <Ideas />
    </View>
  );
  // Spoken only: the tree is untouched.
  function SpeakPartner({ partner }: { partner: PartnerValue }): null {
    useEffect(() => {
      if (partner !== 'none') AccessibilityInfo.announceForAccessibility(`reaction ${partner}`);
    }, [partner]);
    return null;
  }
  const leakySpeech: ScreenUnderTest = ({ partner }) => (
    <>
      <Ideas />
      <SpeakPartner partner={partner} />
    </>
  );
  // A toast that tells the partner's reaction.
  function ToastPartner({ partner }: { partner: PartnerValue }): null {
    const toast = useToast();
    useEffect(() => {
      if (partner !== 'none') toast.show({ message: `Partner marked it ${partner}` });
    }, [partner, toast]);
    return null;
  }
  const leakyToast: ScreenUnderTest = ({ partner }) => (
    <>
      <Ideas />
      <ToastPartner partner={partner} />
    </>
  );
  // A badge that shows for the wrong partner reaction.
  const leakyBadgeOnFine: ScreenUnderTest = ({ partner }) => (
    <>
      <Ideas />
      {partner === 'fine' ? <Text>{COPY.bothLove}</Text> : null}
    </>
  );

  const cases: {
    name: string;
    Screen: ScreenUnderTest;
    partner: Reaction;
    mine: Reaction | null;
    only?: Category[];
    includes?: Category[];
  }[] = [
    {
      name: 'visible text',
      Screen: leakyText,
      partner: 'not_for_me',
      mine: null,
      includes: ['identity', 'own-word', 'partner-wording'],
    },
    {
      name: 'a hint with only a code',
      Screen: leakyCode,
      partner: 'fine',
      mine: 'love',
      only: ['identity'],
    },
    {
      name: 'a dimmed card',
      Screen: leakyStyle,
      partner: 'not_for_me',
      mine: 'fine',
      only: ['identity'],
    },
    { name: 'speech only', Screen: leakySpeech, partner: 'fine', mine: null, only: ['announce'] },
    {
      name: 'a toast',
      Screen: leakyToast,
      partner: 'not_for_me',
      mine: null,
      includes: ['identity'],
    },
    {
      name: 'a badge on fine',
      Screen: leakyBadgeOnFine,
      partner: 'fine',
      mine: 'love',
      includes: ['badge', 'identity'],
    },
  ];

  it.each(cases)('the audit catches a stand-in that leaks through $name', async (c) => {
    const control = await runSession({
      Screen: c.Screen,
      partner: 'none',
      mine: c.mine,
      timing: 'before',
      os: 'ios',
    });
    const run = await runSession({
      Screen: c.Screen,
      partner: c.partner,
      mine: c.mine,
      timing: 'before',
      os: 'ios',
    });
    const findings = privacyFindings(run, control, c.partner);
    expect(findings.length).toBeGreaterThan(0);
    if (c.only !== undefined) expect(categoriesOf(findings).sort()).toEqual([...c.only].sort());
    for (const category of c.includes ?? []) expect(categoriesOf(findings)).toContain(category);
  });

  it('the audit catches a badge that shows when only the partner loves', async () => {
    const onlyPartner: ScreenUnderTest = ({ partner }) => (
      <>
        <Ideas />
        {partner === 'love' ? <Text>{COPY.bothLove}</Text> : null}
      </>
    );
    const control = await runSession({
      Screen: onlyPartner,
      partner: 'none',
      mine: null,
      timing: 'before',
      os: 'android',
    });
    const run = await runSession({
      Screen: onlyPartner,
      partner: 'love',
      mine: null,
      timing: 'before',
      os: 'android',
    });
    expect(categoriesOf(privacyFindings(run, control, 'love'))).toContain('badge');
  });
});

// -- 4 and 5 --------------------------------------------------------------------------------------------

describe('what the partner does not change', () => {
  it('with the partner at fine, my row equals the row with no partner reaction', async () => {
    const filters = { kind: null, labelIds: [], query: '' } as const;
    for (const mine of MINE_VALUES) {
      for (const partner of ['fine', 'not_for_me'] as const) {
        const build = async (p: PartnerValue) => {
          resetCardModelCache();
          const fake = createFakeSession({ mode: 'paired', partnerName: PARTNER_NAME });
          const id = await add(fake, 'eat', { name: 'Thai takeout', cuisine: 'Thai' });
          await add(fake, 'do', { name: 'Walk to the bakery' });
          if (mine !== null) await myReaction(fake, id, mine);
          if (p !== 'none') partnerReaction(fake, id, p);
          const rows = deriveRows(fake.model(), 0, filters);
          await openIdeas(fake);
          const json = toJson(treeNow());
          await act(async () => screen.unmount());
          return { rows, json, id };
        };
        const control = await build('none');
        const run = await build(partner);
        // The row core-derived for the screen, and then the whole screen, are the same.
        expect(run.rows).toEqual(control.rows);
        expect(run.rows.find((r) => r.id === run.id)).toMatchObject({ mine, bothLove: false });
        expect(run.json).toBe(control.json);
      }
    }
    // The control is not a tautology: the partner at love changes the row, and only with mine at love.
    const withLove = async (mine: Reaction | null) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: PARTNER_NAME });
      const id = await add(fake, 'eat', { name: 'Thai takeout' });
      if (mine !== null) await myReaction(fake, id, mine);
      partnerReaction(fake, id, 'love');
      return deriveRows(fake.model(), 0, filters).find((r) => r.id === id);
    };
    expect((await withLove('love'))?.bothLove).toBe(true);
    expect((await withLove('fine'))?.bothLove).toBe(false);
    expect((await withLove(null))?.bothLove).toBe(false);
  });

  it('the partner clearing their love removes the badge on the next snapshot', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: PARTNER_NAME });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await myReaction(fake, id, 'love');
    const { session } = await openIdeas(fake);
    const badge = (): number => screen.queryAllByText(COPY.bothLove).length;
    const label = (): string =>
      String(
        within(screen.getByTestId(`idea-card-${id}`)).getByRole('button', { name: /^Thai takeout/ })
          .props.accessibilityLabel,
      );
    const before = toJson(treeNow());
    expect(badge()).toBe(0);

    let version = session.snapshot().version;
    await act(async () => partnerReaction(fake, id, 'love'));
    expect(session.snapshot().version).toBeGreaterThan(version);
    expect(reactionView(fake.model(), id, 0).bothLove).toBe(true);
    expect(badge()).toBe(1);
    expect(label()).toContain(`${COPY.bothLove}.`);

    version = session.snapshot().version;
    await act(async () => partnerReaction(fake, id, null));
    expect(session.snapshot().version).toBeGreaterThan(version);
    expect(reactionView(fake.model(), id, 0).bothLove).toBe(false);
    expect(badge()).toBe(0);
    expect(label()).not.toContain(COPY.bothLove);
    // Nothing of the partner's love is left: the screen is the one from before they reacted.
    expect(toJson(treeNow())).toBe(before);

    // They love it again and the badge returns; my own clearing removes it just as fast.
    await act(async () => partnerReaction(fake, id, 'love'));
    expect(badge()).toBe(1);
    await act(async () => {
      await myReaction(fake, id, null);
    });
    expect(badge()).toBe(0);
    expect(label()).not.toContain(COPY.bothLove);
  });
});

// -- 6. the source scan -----------------------------------------------------------------------------------

interface Hit {
  file: string;
  line: number;
  what: string;
}

/**
 * Finds what no screen may do: reach for `reactionsForDrawing` (an import, an identifier or a string
 * naming it) or read the raw `reactions` map (a member access, an element access or a destructuring).
 * Comments and types are ignored. The one exception is pinned by file and function: the session strips
 * the partner's side of the map, so it must read it.
 */
function scanSource(file: string, text: string): { violations: Hit[]; allowed: Hit[] } {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const violations: Hit[] = [];
  const allowed: Hit[] = [];
  const normalised = file.split('\\').join('/');
  const enclosingFunction = (n: TsNode): string | null => {
    for (let p: TsNode | undefined = n.parent; p !== undefined; p = p.parent) {
      if (ts.isFunctionDeclaration(p)) return p.name?.text ?? null;
    }
    return null;
  };
  const record = (n: TsNode, what: string): void => {
    const hit = { file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, what };
    const exempt =
      what === '.reactions' &&
      normalised.endsWith('src/runtime/app-session.ts') &&
      enclosingFunction(n) === 'stripOtherReactions';
    (exempt ? allowed : violations).push(hit);
  };
  const isName = (n: TsNode | undefined, name: string): boolean =>
    n !== undefined &&
    (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
    n.text === name;
  const visit = (n: TsNode): void => {
    if (ts.isIdentifier(n) && n.text === 'reactionsForDrawing') record(n, 'reactionsForDrawing');
    else if (
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
      n.text === 'reactionsForDrawing'
    ) {
      record(n, 'reactionsForDrawing');
    } else if (ts.isPropertyAccessExpression(n) && n.name.text === 'reactions') {
      record(n, '.reactions');
    } else if (ts.isElementAccessExpression(n) && isName(n.argumentExpression, 'reactions')) {
      record(n, "['reactions']");
    } else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      if (isName(n.propertyName ?? n.name, 'reactions')) record(n, 'destructured reactions');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { violations, allowed };
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('source scan', () => {
  const APP_SRC = path.resolve(__dirname, '../../src');
  const APP = path.resolve(__dirname, '../..');

  it('source scan: no file under app/src imports reactionsForDrawing or reads .reactions', () => {
    // Under app/src only: this test file and app/test are not scanned, because they must name both.
    const files = sourceFiles(APP_SRC);
    expect(files.length).toBeGreaterThan(50);
    expect(files.map((f) => path.relative(APP, f))).toContain('src/ideas/derive.ts');
    const violations: string[] = [];
    const allowed: string[] = [];
    for (const file of files) {
      const rel = path.relative(APP, file);
      const found = scanSource(rel, fs.readFileSync(file, 'utf8'));
      for (const hit of found.violations) violations.push(`${hit.file}:${hit.line} ${hit.what}`);
      for (const hit of found.allowed) allowed.push(`${hit.file}:${hit.line} ${hit.what}`);
    }
    expect(violations).toEqual([]);
    // The one pinned exception is still the only one: the session's stripOtherReactions.
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toContain('src/runtime/app-session.ts');
  });

  it('the scanner reports each way of reading a partner reaction', () => {
    const cases: [string, string, string][] = [
      [
        'an import',
        "import { reactionsForDrawing } from '@buridan/core';\n",
        'reactionsForDrawing',
      ],
      [
        'a namespace read',
        'const r = core.reactionsForDrawing(model, id);\n',
        'reactionsForDrawing',
      ],
      ['a string name', "const f = core['reactionsForDrawing'];\n", 'reactionsForDrawing'],
      ['a member access', 'const r = model.reactions.get(key);\n', '.reactions'],
      ['an optional access', 'const r = model?.reactions;\n', '.reactions'],
      ['an element access', "const r = model['reactions'];\n", "['reactions']"],
      ['a destructuring', 'const { reactions } = model;\n', 'destructured reactions'],
      ['a renamed destructuring', 'const { reactions: raw } = model;\n', 'destructured reactions'],
    ];
    for (const [label, code, what] of cases) {
      const found = scanSource('src/ideas/leaky.tsx', code);
      expect({ label, hits: found.violations.map((h) => h.what) }).toEqual({ label, hits: [what] });
      expect(found.violations[0]?.file).toBe('src/ideas/leaky.tsx');
      expect(found.violations[0]?.line).toBe(1);
    }
    // The report carries the line.
    const second = scanSource('src/a.ts', 'const a = 1;\nconst b = state.reactions;\n');
    expect(second.violations).toEqual([{ file: 'src/a.ts', line: 2, what: '.reactions' }]);
  });

  it('the scanner leaves alone what is not a read of the map', () => {
    const clean = [
      '// the raw .reactions map holds the partner answer; use reactionView, never reactionsForDrawing',
      '/** model.reactions */',
      "const text = 'reactions are private';",
      'const reactions = new Map();',
      'const view = { reactions };',
      'type R = ModelState["reactions"];',
      'const [reactions2] = list;',
      'const mine = reactionView(model, id, slot).mine;',
    ].join('\n');
    expect(scanSource('src/ideas/ok.ts', clean).violations).toEqual([]);
  });

  it('the one exception is pinned to the session function and cannot be borrowed', () => {
    const strip =
      'export function stripOtherReactions(model: ModelState) {\n  for (const e of model.reactions) use(e);\n}\n';
    const session = scanSource('src/runtime/app-session.ts', strip);
    expect(session.violations).toEqual([]);
    expect(session.allowed).toHaveLength(1);
    // The same code anywhere else, or another function in the session file, is a violation.
    expect(scanSource('src/ideas/derive.ts', strip).violations).toHaveLength(1);
    const other = 'export function peek(model: ModelState) {\n  return model.reactions;\n}\n';
    expect(scanSource('src/runtime/app-session.ts', other).violations).toHaveLength(1);
    // reactionsForDrawing has no exception anywhere.
    const draw = 'function stripOtherReactions() { return reactionsForDrawing(m, id); }';
    expect(scanSource('src/runtime/app-session.ts', draw).violations).toHaveLength(1);
  });
});

// -- 7. a kind change ----------------------------------------------------------------------------------

describe('changing the kind', () => {
  it("a kind change leaves the old idea deleted and the new one visible with my reaction and without the partner's", async () => {
    for (const partner of REACTIONS) {
      const build = async (withPartner: boolean) => {
        resetCardModelCache();
        const fake = createFakeSession({ mode: 'paired', partnerName: PARTNER_NAME });
        const old = await add(fake, 'eat', { name: 'Pad thai', cost: '$$' });
        await myReaction(fake, old, 'love');
        if (withPartner) partnerReaction(fake, old, partner);
        const view = ideaView(fake.model(), old) as IdeaView;
        const mine = reactionView(fake.model(), old, 0).mine;
        const result = await changeKind(adaptSession(fake), view, 'watch', mine);
        if (result.status !== 'changed')
          throw new Error(`change kind failed: ${JSON.stringify(result)}`);
        return { fake, old, newId: result.newId };
      };
      const control = await build(false);
      const run = await build(true);
      expect(run.newId).toBe(control.newId);

      const model = run.fake.model();
      expect(ideaView(model, run.old)?.deleted).toBe(true);
      expect(ideaView(model, run.newId)).toMatchObject({ kind: 'watch', deleted: false });
      expect(listIdeas(model).map((v) => v.id)).toEqual([run.newId]);
      // My reaction travelled; the partner's did not, and nobody sees a both-love on the new idea.
      expect(reactionView(model, run.newId, 0)).toEqual({ mine: 'love', bothLove: false });
      expect(reactionView(model, run.newId, 1)).toEqual({ mine: null, bothLove: false });

      await openIdeas(run.fake);
      const cards = cardsNow();
      expect(cards.map((c) => c.id)).toEqual([run.newId]);
      expect(screen.queryByTestId(`idea-card-${run.old}`)).toBeNull();
      const card = within(screen.getByTestId(`idea-card-${run.newId}`));
      expect(card.getByTestId('reaction-button').props.accessibilityLabel).toBe(
        'Your reaction: love it',
      );
      expect(screen.queryAllByText(COPY.bothLove)).toHaveLength(0);
      const shownJson = toJson(treeNow());
      await act(async () => screen.unmount());

      // The screen is the same as one where the partner never reacted to the old idea.
      await openIdeas(control.fake);
      expect(shownJson).toBe(toJson(treeNow()));
      await act(async () => screen.unmount());
    }
  });
});

// -- 8. every draft the screens write parses --------------------------------------------------------------

describe('what the screens write', () => {
  it('starter names, labels and reactions written by the screens pass the real parseOp', async () => {
    const fake = createFakeSession({ mode: 'solo' });
    const typeInto = (label: string, text: string) =>
      fireEvent.changeText(screen.getByLabelText(label), text);

    // Starter: two keeps and a skip, through the stack.
    await renderWithSession(app(<Starter />), fake);
    await screen.findByTestId('starter-name');
    const kept = [String(screen.getByTestId('starter-name').props.children)];
    await fireEvent.press(screen.getByTestId('starter-keep'));
    await fireEvent.press(screen.getByTestId('starter-skip'));
    kept.push(String(screen.getByTestId('starter-name').props.children));
    await fireEvent.press(screen.getByTestId('starter-keep'));
    await act(async () => screen.unmount());
    expect(fake.writes.filter((d) => d.type === OP.IDEA_CREATE)).toHaveLength(2);

    // Labels sheet: a new label.
    await renderWithSession(app(<LabelsRoute />), fake);
    await fireEvent.press(screen.getByTestId('label-new'));
    await typeInto(COPY.extra.newLabelField, 'Rainy day');
    await fireEvent.press(screen.getByTestId('label-add'));
    await act(async () => screen.unmount());

    // The add form: a name, a cost, and two labels, one of them new (created on save).
    await renderWithSession(app(<NewIdea />), fake);
    await typeInto('Name', 'Thai takeout');
    await fireEvent.press(screen.getByTestId('field-cost-$$$'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.editLabels }));
    await act(async () => labelPick.set(['std:alcohol', 'new:Wet day']));
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await act(async () => screen.unmount());
    const thai = listIdeas(fake.model()).find((v) => v.fields['name'] === 'Thai takeout');
    expect(thai).toBeDefined();

    // The Ideas tab: a reaction, then delete and Undo. The labels sheet left a label filter on.
    ideasLabelFilter.set([]);
    await openIdeas(fake);
    await fireEvent.press(
      within(screen.getByTestId(`idea-card-${thai?.id}`)).getByTestId('reaction-button'),
    );
    await fireEvent.press(screen.getByRole('menuitem', { name: COPY.reactionText.loveIt }));
    await fireEvent(
      within(screen.getByTestId(`idea-card-${thai?.id}`)).getByRole('button', {
        name: /^Thai takeout/,
      }),
      'accessibilityAction',
      { nativeEvent: { actionName: 'delete' } },
    );
    await fireEvent.press(screen.getByTestId('toast-action'));
    await act(async () => screen.unmount());

    // The edit form: a rename, then Change kind.
    mockParams.current = { id: thai?.id as string };
    await renderWithSession(app(<EditIdea />), fake);
    await typeInto('Name', 'Thai takeout, extra spicy');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await act(async () => screen.unmount());
    await renderWithSession(app(<EditIdea />), fake);
    await fireEvent.press(screen.getByRole('button', { name: COPY.form.changeKind }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Watch' }));
    await fireEvent.press(
      screen.getByRole('button', { name: COPY.extra.changeKindConfirm('Watch') }),
    );
    await act(async () => screen.unmount());

    // Every kind of write the screens make was exercised.
    const types = new Set(fake.writes.map((d) => d.type));
    for (const type of [
      OP.IDEA_CREATE,
      OP.IDEA_EDIT,
      OP.IDEA_DELETE,
      OP.IDEA_RESTORE,
      OP.LABEL_CREATE,
      OP.LABEL_ADD,
      OP.REACTION_SET,
    ]) {
      expect(types).toContain(type);
    }

    // The check can fail: a draft the validator refuses is reported as not ok.
    expect(parseOp(OP.IDEA_CREATE, { kind: 'eat' }).ok).toBe(false);
    expect(parseOp(OP.REACTION_SET, { idea: 'x', value: 'adore' }).ok).toBe(false);

    // Each draft the fake session saw passes `parseOp`, the validator every receiving phone runs
    // (there is no separate draft-to-op helper in core: `applyOp` calls `parseOp(type, payload)`).
    const refused = fake.writes.flatMap((d, i) => {
      const parsed = parseOp(d.type, d.payload);
      return parsed.ok ? [] : [`#${i} type ${d.type}: ${JSON.stringify(parsed)}`];
    });
    expect(refused).toEqual([]);

    // And an independent reader that applies the same drafts, as op keys in order, ends in the same
    // state the screens saw.
    const roster: Roster = (device) => (device === SELF_DEVICE ? (0 as Slot) : undefined);
    const replay = createState();
    fake.writes.forEach((d, i) => {
      const op: Op = {
        device: SELF_DEVICE,
        counter: i + 1,
        hlc: d.hlc,
        type: d.type,
        payload: d.payload,
      };
      expect(applyOp(replay, op, roster).status).toBe('applied');
    });
    const summary = (m: ReturnType<typeof createState>): unknown =>
      listIdeas(m, { includeDeleted: true }).map((v) => [
        v.id,
        v.kind,
        v.fields['name'],
        v.deleted,
        v.labels,
      ]);
    expect(summary(replay)).toEqual(summary(fake.model()));
    expect(listLabels(replay)).toEqual(listLabels(fake.model()));
    expect(summary(fake.model())).toContainEqual(expect.arrayContaining([kept[0]]));
  }, 60_000);
});
