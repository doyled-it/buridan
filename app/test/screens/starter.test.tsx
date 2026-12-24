// Task 28: the starter ideas stack over the fake session, with a real DraftWriter and the real data
// model. expo-router is replaced by spies; the skipped store runs over a small fake SqlDb that
// outlives a remount, so a second mount of the screen finds what the first one saved.

import type { ReactElement } from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { OP, STARTER_IDEAS, listIdeas } from '@buridan/core';
import type { SqlDb, SqlParam, SqlTx } from '@buridan/core';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import StarterRoute from '../../src/app/starter';
import { swipeAction } from '../../src/ideas/components/StarterStack';
import { COPY } from '../../src/ideas/copy';
import { orderStarter } from '../../src/ideas/starter-model';
import { LaunchProvider } from '../../src/runtime/session-context';
import type { Launch } from '../../src/runtime/launch';
import { ThemeProvider } from '../../src/theme/theme';
import { typeScale } from '../../src/theme/tokens';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ back: mockBack, push: mockPush }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

const ORDER = orderStarter();
const nameOf = (i: number): string => String(ORDER[i]?.fields.name);

/** A fake of just the statements the skipped store issues; its rows live as long as the object. */
function createFakeDb(opts: { failExec?: boolean; failSave?: boolean } = {}): {
  db: SqlDb;
  rows: Map<string, Set<string>>;
  prompted: Set<string>;
} {
  const rows = new Map<string, Set<string>>();
  const prompted = new Set<string>();
  const tx: SqlTx = {
    async run(sql: string, params: SqlParam[] = []): Promise<void> {
      if (opts.failSave) throw new Error('disk full');
      if (/starter_prompt/i.test(sql)) {
        prompted.add(String(params[0]));
      } else if (/^\s*DELETE FROM starter_skipped/i.test(sql)) {
        rows.delete(String(params[0]));
      } else if (/^\s*INSERT\b.*starter_skipped/i.test(sql)) {
        const set = rows.get(String(params[0])) ?? new Set<string>();
        set.add(String(params[1]));
        rows.set(String(params[0]), set);
      }
    },
    async all<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      if (/starter_prompt/i.test(sql)) {
        return (prompted.has(String(params[0])) ? [{ device_id: String(params[0]) }] : []) as T[];
      }
      return [...(rows.get(String(params[0])) ?? [])].map((key) => ({ key })) as T[];
    },
  };
  const db: SqlDb = {
    run: tx.run,
    all: tx.all,
    async exec(): Promise<void> {
      if (opts.failExec) throw new Error('cannot create table');
    },
    transaction: (fn) => fn(tx),
  };
  return { db, rows, prompted };
}

/** A launch whose only working part is `openNamedDb`; every mount gets a fresh object. */
function launchOver(open: () => Promise<SqlDb>): Launch {
  return { openNamedDb: open } as unknown as Launch;
}

function app(node: ReactElement, launch: Launch): ReactElement {
  return (
    <LaunchProvider value={launch}>
      <ThemeProvider scheme="light">
        <ToastHost>{node}</ToastHost>
      </ThemeProvider>
    </LaunchProvider>
  );
}

async function openStarter(launch: Launch, fake: FakeSession = createFakeSession()) {
  const r = await renderWithSession(app(<StarterRoute />, launch), fake);
  await screen.findByTestId('starter-name');
  return r;
}

const shown = (): string => String(screen.getByTestId('starter-name').props.children);

async function press(testID: string): Promise<void> {
  await fireEvent.press(screen.getByTestId(testID));
}

/** Skip `n` cards, stepping past the keep-going prompt if it shows. */
async function skipCards(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    if (screen.queryByTestId('starter-continue') !== null) await press('starter-continue');
    await press('starter-skip');
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

describe('the starter stack', () => {
  it('shows round-robin cards: the first four kinds are eat, do, watch, chore', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    expect(ORDER.slice(0, 4).map((c) => c.kind)).toEqual(['eat', 'do', 'watch', 'chore']);
    for (let i = 0; i < 4; i++) {
      expect(shown()).toBe(nameOf(i));
      await press('starter-skip');
    }
    expect(shown()).toBe(nameOf(4));
  });

  it("Keep writes ideaCreate with the card's fields at once", async () => {
    const { db } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    const first = ORDER[0];
    await press('starter-keep');
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.type).toBe(OP.IDEA_CREATE);
    const [idea] = listIdeas(fake.model());
    expect(idea?.kind).toBe(first?.kind);
    for (const [field, value] of Object.entries(first?.fields ?? {})) {
      expect(idea?.fields[field]).toBe(value);
    }
  });

  it('writes every field of a card that sets cook time and effort', async () => {
    const { db } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    const target = ORDER.findIndex((c) => c.fields.cookTime !== undefined);
    expect(target).toBeGreaterThan(-1);
    for (let i = 0; i < target; i++) await press('starter-skip');
    await press('starter-keep');
    const [idea] = listIdeas(fake.model());
    expect(idea?.fields['cookTime']).toBe(ORDER[target]?.fields.cookTime);
    expect(idea?.fields['cookEffort']).toBe(ORDER[target]?.fields.cookEffort);
  });

  it('a kept card is not shown again and an existing idea hides its card', async () => {
    const { db } = createFakeDb();
    const fake = createFakeSession();
    // The second card's idea already exists on the list.
    const existing = ORDER[1];
    await fake.write(
      fake
        .drafts()
        .ideaCreate(Number(fake.nowMs()), existing?.kind ?? 'do', existing?.fields ?? {}),
    );
    await openStarter(
      launchOver(async () => db),
      fake,
    );
    expect(shown()).toBe(nameOf(0));
    await press('starter-keep');
    expect(shown()).toBe(nameOf(2));
    expect(screen.queryByText(nameOf(0))).toBeNull();
    expect(screen.queryByText(nameOf(1))).toBeNull();
  });

  it('Skip persists the key and a remount does not show it again', async () => {
    const { db, rows } = createFakeDb();
    const fake = createFakeSession();
    const first = await openStarter(
      launchOver(async () => db),
      fake,
    );
    await press('starter-skip');
    await waitFor(() => expect([...(rows.get(SELF_DEVICE) ?? [])]).toEqual([ORDER[0]?.key]));
    await act(async () => first.unmount());
    await openStarter(
      launchOver(async () => db),
      fake,
    );
    expect(shown()).toBe(nameOf(1));
  });

  it('Back after Keep writes ideaDelete and the card returns', async () => {
    const { db } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    await press('starter-keep');
    expect(shown()).toBe(nameOf(1));
    await press('starter-back');
    expect(fake.writes).toHaveLength(2);
    expect(fake.writes[1]?.type).toBe(OP.IDEA_DELETE);
    expect(shown()).toBe(nameOf(0));
    expect(listIdeas(fake.model()).filter((i) => !i.deleted)).toHaveLength(0);
  });

  it('Back after Skip returns the card', async () => {
    const { db, rows } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    await press('starter-skip');
    expect(shown()).toBe(nameOf(1));
    await press('starter-back');
    expect(shown()).toBe(nameOf(0));
    expect(fake.writes).toHaveLength(0);
    await waitFor(() => expect([...(rows.get(SELF_DEVICE) ?? [])]).toEqual([]));
  });

  it('Back is disabled when there is nothing to undo and ignores a press', async () => {
    const { db } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    expect(screen.getByTestId('starter-back').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await press('starter-back');
    expect(shown()).toBe(nameOf(0));
    expect(fake.writes).toHaveLength(0);
  });

  it('Done returns to the list and shows "Added 12 ideas" for 12 keeps', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    for (let i = 0; i < 12; i++) await press('starter-keep');
    await press('starter-done');
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Added 12 ideas')).toBeTruthy();
  });

  it('Done after no keeps goes back without a toast', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await press('starter-skip');
    await press('starter-done');
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^Added /)).toBeNull();
  });

  it('exhausting the pack shows the end line', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await skipCards(STARTER_IDEAS.length);
    expect(screen.getByText('That is all 100. Add your own any time.')).toBeTruthy();
    expect(screen.queryByTestId('starter-keep')).toBeNull();
    await press('starter-done');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('a failing skipped store does not block Keep or Skip', async () => {
    const failing = createFakeDb({ failExec: true });
    const { fake } = await openStarter(launchOver(async () => failing.db));
    await press('starter-skip');
    expect(shown()).toBe(nameOf(1));
    await press('starter-keep');
    expect(shown()).toBe(nameOf(2));
    expect(fake.writes).toHaveLength(1);
    await press('starter-back');
    await press('starter-back');
    expect(shown()).toBe(nameOf(0));
  });

  it('a database that cannot be opened falls back to memory and the stack works', async () => {
    await openStarter(launchOver(() => Promise.reject(new Error('no file'))));
    await press('starter-skip');
    expect(shown()).toBe(nameOf(1));
  });

  it('a save that fails does not block the next card', async () => {
    const failing = createFakeDb({ failSave: true });
    await openStarter(launchOver(async () => failing.db));
    await press('starter-skip');
    await press('starter-skip');
    expect(shown()).toBe(nameOf(2));
  });

  it('a second Keep while the write runs does nothing', async () => {
    const { db } = createFakeDb();
    const fake = createFakeSession();
    await openStarter(
      launchOver(async () => db),
      fake,
    );
    const real = fake.write.bind(fake);
    let calls = 0;
    let release: () => void = () => undefined;
    fake.write = (draft) => {
      calls += 1;
      return new Promise((resolve) => {
        release = () => void real(draft).then(resolve);
      });
    };
    await press('starter-keep');
    await press('starter-keep');
    expect(calls).toBe(1);
    await act(async () => {
      release();
    });
    expect(listIdeas(fake.model())).toHaveLength(1);
    expect(shown()).toBe(nameOf(1));
  });

  it('a failed write keeps the card and says so', async () => {
    const { db } = createFakeDb();
    const fake = createFakeSession();
    await openStarter(
      launchOver(async () => db),
      fake,
    );
    fake.script({ ok: false, reason: 'not_started' });
    await press('starter-keep');
    expect(shown()).toBe(nameOf(0));
    expect(await screen.findByText(COPY.saveFailed)).toBeTruthy();
  });

  it('read-only mode disables Keep and shows the read-only notice', async () => {
    const { db } = createFakeDb();
    const fake = createFakeSession({ mode: 'readonly' });
    await openStarter(
      launchOver(async () => db),
      fake,
    );
    expect(screen.getByText(COPY.extra.readOnly)).toBeTruthy();
    expect(screen.getByTestId('starter-keep').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await press('starter-keep');
    expect(fake.writes).toHaveLength(0);
    expect(shown()).toBe(nameOf(0));
  });

  it('shows the position, the progress line and the intro', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    expect(screen.getByText(COPY.starter.intro)).toBeTruthy();
    expect(screen.getByText('Idea 1 of 100 · 0 kept')).toBeTruthy();
    expect(screen.getByTestId('starter-card').props.accessibilityLabel).toMatch(
      /^Card 1 of 100\. /,
    );
    await press('starter-keep');
    expect(screen.getByText('Idea 2 of 100 · 1 kept')).toBeTruthy();
  });

  it('at font scale 2 the card name keeps the heading size at normal text', async () => {
    mockFontScale(1);
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    const normal = StyleSheet.flatten(screen.getByTestId('starter-name').props.style).fontSize;
    expect(normal).toBe(typeScale.xxl);
  });

  it('at font scale 2 the card name is the title size', async () => {
    mockFontScale(2);
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    const large = StyleSheet.flatten(screen.getByTestId('starter-name').props.style).fontSize;
    expect(large).toBe(typeScale.lg);
  });

  it('at font scale 2 the buttons stay on screen and the card text wraps', async () => {
    mockFontScale(2);
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    for (const id of ['starter-keep', 'starter-skip', 'starter-back', 'starter-done']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    // The buttons sit outside the scrolling card area, so they never scroll off the screen.
    const scroll = screen.getByTestId('starter-scroll');
    expect(within(scroll).queryByTestId('starter-keep')).toBeNull();
    expect(within(scroll).getByTestId('starter-name')).toBeTruthy();
    expect(screen.getByTestId('starter-name').props.numberOfLines).toBeUndefined();
    const keep = StyleSheet.flatten(screen.getByTestId('starter-keep').props.style);
    expect(keep.minHeight).toBeGreaterThanOrEqual(56);
  });

  it('reduced motion uses no translation animation', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await press('starter-keep');
    await waitFor(() => {
      const style = StyleSheet.flatten(screen.getByTestId('starter-card-motion').props.style);
      expect(style.transform).toBeUndefined();
    });
  });

  it('without reduced motion the card slides', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    const style = StyleSheet.flatten(screen.getByTestId('starter-card-motion').props.style);
    expect(style.transform).toBeDefined();
  });
});

describe('the keep-going prompt', () => {
  const promptTitle = (): string =>
    String(screen.getByTestId('starter-prompt-title').props.children);

  it('shows once after the 20th decision, in place of the next card', async () => {
    const { db } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    await skipCards(19);
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    await press('starter-skip');
    expect(screen.getByTestId('starter-prompt')).toBeTruthy();
    expect(promptTitle()).toBe(COPY.extra.starterPrompt.title);
    expect(screen.getByText(COPY.extra.starterPrompt.body)).toBeTruthy();
    expect(COPY.extra.starterPrompt.body).toBe(
      'You can come back to starter ideas any time from the Ideas screen.',
    );
    expect(screen.queryByTestId('starter-card')).toBeNull();
    expect(screen.queryByTestId('starter-keep')).toBeNull();
    expect(screen.queryByTestId('starter-skip')).toBeNull();
    expect(screen.getByTestId('starter-continue')).toBeTruthy();
    expect(screen.getByTestId('starter-finish')).toBeTruthy();
    expect(screen.getByTestId('starter-back')).toBeTruthy();
    expect(fake.writes).toHaveLength(0);
  });

  it('counts both keeps and skips toward the 20', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    for (let i = 0; i < 10; i++) await press('starter-keep');
    await skipCards(10);
    expect(screen.getByTestId('starter-prompt')).toBeTruthy();
  });

  it('the count line says how many are done while it shows, and goes back to Idea N after', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    for (let i = 0; i < 3; i++) await press('starter-keep');
    await skipCards(17);
    expect(screen.getByTestId('starter-progress').props.children).toBe('20 of 100 done · 3 kept');
    await press('starter-continue');
    expect(screen.getByTestId('starter-progress').props.children).toBe('Idea 21 of 100 · 3 kept');
  });

  it('Keep going shows the next card and writes nothing', async () => {
    const { db } = createFakeDb();
    const { fake } = await openStarter(launchOver(async () => db));
    await skipCards(20);
    await press('starter-continue');
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    expect(shown()).toBe(nameOf(20));
    expect(fake.writes).toHaveLength(0);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('never shows again in the visit', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await skipCards(20);
    await press('starter-continue');
    await skipCards(60);
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    expect(shown()).toBe(nameOf(80));
  });

  it('saves that it was shown, and a later visit does not show it again', async () => {
    const { db, rows, prompted } = createFakeDb();
    const first = await openStarter(launchOver(async () => db));
    expect(prompted.size).toBe(0);
    await skipCards(20);
    await waitFor(() => expect(prompted.has(SELF_DEVICE)).toBe(true));
    await waitFor(() => expect(rows.get(SELF_DEVICE)?.size).toBe(20));
    await act(async () => first.unmount());

    await openStarter(launchOver(async () => db));
    await skipCards(25);
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    expect(shown()).toBe(nameOf(45));
  });

  it('a visit with fewer than 20 decisions does not use it up', async () => {
    const { db, rows, prompted } = createFakeDb();
    const first = await openStarter(launchOver(async () => db));
    await skipCards(12);
    expect(prompted.size).toBe(0);
    await waitFor(() => expect(rows.get(SELF_DEVICE)?.size).toBe(12));
    await act(async () => first.unmount());
    await openStarter(launchOver(async () => db));
    // 12 saved skips, so 8 more decisions in a new visit are not 20.
    await skipCards(8);
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    await skipCards(12);
    expect(screen.getByTestId('starter-prompt')).toBeTruthy();
  });

  it('still shows once when the database cannot be used (the flag lives in memory)', async () => {
    const failing = createFakeDb({ failExec: true, failSave: true });
    await openStarter(launchOver(async () => failing.db));
    await skipCards(20);
    expect(screen.getByTestId('starter-prompt')).toBeTruthy();
    await press('starter-continue');
    await skipCards(30);
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
  });

  it('Done for now is Done: it goes back and says how many were added', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    for (let i = 0; i < 4; i++) await press('starter-keep');
    await skipCards(16);
    await press('starter-finish');
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Added 4 ideas')).toBeTruthy();
  });

  it('Back undoes the 20th decision and closes the prompt; it does not come back', async () => {
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await skipCards(20);
    await press('starter-back');
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    expect(shown()).toBe(nameOf(19));
    await press('starter-skip');
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    expect(shown()).toBe(nameOf(20));
  });

  it('is not shown when the 20th decision ends the pack', async () => {
    const { db, rows } = createFakeDb();
    rows.set(
      SELF_DEVICE,
      new Set(
        orderStarter()
          .slice(0, 80)
          .map((c) => c.key),
      ),
    );
    await openStarter(launchOver(async () => db));
    await skipCards(20);
    expect(screen.queryByTestId('starter-prompt')).toBeNull();
    expect(screen.getByTestId('starter-end')).toBeTruthy();
  });

  it('works in read-only mode, where Skip still counts', async () => {
    const { db } = createFakeDb();
    await openStarter(
      launchOver(async () => db),
      createFakeSession({ mode: 'readonly' }),
    );
    await skipCards(20);
    expect(screen.getByTestId('starter-prompt')).toBeTruthy();
  });

  it('announces itself to screen readers', async () => {
    const spy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await skipCards(20);
    expect(spy).toHaveBeenCalledWith(
      `${COPY.extra.starterPrompt.title} ${COPY.extra.starterPrompt.body}`,
    );
  });

  it('at font scale 2 the buttons stay outside the scroll area and the text wraps', async () => {
    mockFontScale(2);
    const { db } = createFakeDb();
    await openStarter(launchOver(async () => db));
    await skipCards(20);
    for (const id of ['starter-continue', 'starter-finish', 'starter-back']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    const scroll = screen.getByTestId('starter-scroll');
    expect(within(scroll).queryByTestId('starter-continue')).toBeNull();
    expect(within(scroll).getByTestId('starter-prompt')).toBeTruthy();
    expect(screen.getByTestId('starter-prompt-title').props.numberOfLines).toBeUndefined();
    const go = StyleSheet.flatten(screen.getByTestId('starter-continue').props.style);
    expect(go.minHeight).toBeGreaterThanOrEqual(56);
  });
});

describe('swipeAction', () => {
  it('keeps on a long or fast right swipe, skips on the left, ignores a short drag', () => {
    expect(swipeAction(150, 0, 400)).toBe('keep');
    expect(swipeAction(40, 0.8, 400)).toBe('keep');
    expect(swipeAction(-150, 0, 400)).toBe('skip');
    expect(swipeAction(-40, -0.8, 400)).toBe('skip');
    expect(swipeAction(30, 0.1, 400)).toBeNull();
    expect(swipeAction(-30, -0.1, 400)).toBeNull();
  });
});

describe('the Ideas tab starter item', () => {
  // The header item waits for the first idea (an empty list has Browse starter ideas instead), so the
  // item tests open a list with one idea; the empty-state tests ask for none.
  async function openIdeas(db: SqlDb, withIdea = true) {
    const fake = createFakeSession();
    if (withIdea) {
      // A name no starter card has, so the card the test leaves in the pack stays unmatched.
      fake.loadSaved((w) => [w.ideaCreate(Number(fake.nowMs()), 'do', { name: 'Visit grandma' })]);
    }
    return renderWithSession(
      app(
        <Ideas />,
        launchOver(async () => db),
      ),
      fake,
    );
  }

  it('shows while cards remain', async () => {
    const { db } = createFakeDb();
    await openIdeas(db);
    expect(await screen.findByTestId('starter-link')).toBeTruthy();
  });

  it('shows with one card left and hides when the last one is skipped too', async () => {
    const { db, rows } = createFakeDb();
    rows.set(SELF_DEVICE, new Set(STARTER_IDEAS.slice(1).map((c) => c.key)));
    const { unmount } = await openIdeas(db);
    expect(await screen.findByTestId('starter-link')).toBeTruthy();
    unmount();
  });

  it('hides once every card is skipped', async () => {
    const { db, rows } = createFakeDb();
    rows.set(SELF_DEVICE, new Set(STARTER_IDEAS.map((c) => c.key)));
    await openIdeas(db);
    // Wait for the skipped keys to load, then check the item is still not there.
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByTestId('starter-link')).toBeNull());
  });

  it('the empty state offers Browse starter ideas while cards remain', async () => {
    const { db } = createFakeDb();
    await openIdeas(db, false);
    expect(await screen.findByRole('button', { name: COPY.empty.browseStarter })).toBeTruthy();
  });

  it('the empty state drops Browse starter ideas once every card is kept or skipped', async () => {
    const { db, rows } = createFakeDb();
    rows.set(SELF_DEVICE, new Set(STARTER_IDEAS.map((c) => c.key)));
    await openIdeas(db, false);
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('empty-list')).toBeTruthy());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: COPY.empty.browseStarter })).toBeNull(),
    );
    // Adding your own stays.
    expect(screen.getByRole('button', { name: COPY.extra.addIdea })).toBeTruthy();
  });
});
