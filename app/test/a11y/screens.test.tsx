// Task 30: the accessibility and reduced motion audit over the ideas screens. Every screen state the
// plan names is rendered over the fake session in light and dark, at font scale 1 and 2, with reduced
// motion on and off and on both platforms' touch minimums, and `auditTree` reads the result. The
// helpers and their blind spots are described in ./helpers.ts.

import type { ReactElement } from 'react';
import { AccessibilityInfo, Animated, Platform, Pressable, StyleSheet, View } from 'react-native';
import ReactNative from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { LIMITS, STARTER_IDEAS, opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind, SqlDb, SqlTx } from '@buridan/core';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
import LabelsRoute from '../../src/app/labels';
import Onboarding from '../../src/app/onboarding';
import StarterRoute from '../../src/app/starter';
import { resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { StarterStack } from '../../src/ideas/components/StarterStack';
import { COPY } from '../../src/ideas/copy';
import { clearDraft } from '../../src/ideas/draft-store';
import { labelPick } from '../../src/ideas/label-pick';
import { pendingSaves } from '../../src/ideas/pending-saves';
import type { StarterStackModel } from '../../src/ideas/use-starter-stack';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import type { Launch } from '../../src/runtime/launch';
import { LaunchProvider } from '../../src/runtime/session-context';
import { ICON_NAMES } from '../../src/icons/icon-data';
import { colors } from '../../src/theme/colors.generated';
import { contrastRatio } from '../../src/theme/contrast';
import { ThemeProvider } from '../../src/theme/theme';
import * as tokens from '../../src/theme/tokens';
import { ToastHost, useToast } from '../../src/ui/ToastHost';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';
import { auditTree, iconOnlyButtons } from './helpers';
import type { AuditNode } from './helpers';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ back: mockBack, push: mockPush }),
    useLocalSearchParams: () => mockParams.current,
    usePreventRemove: () => jest.fn(),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

type Scheme = 'light' | 'dark';
type Platform_ = 'ios' | 'android';
type Env = { scheme: Scheme; scale: 1 | 2; reduced: boolean; os: Platform_ };

const realOS = Platform.OS;
const realVersion = Platform.Version;
const realHit = tokens.hit;

/** A 120 code point name of ZWJ emoji sequences: 24 families of 5 code points each. */
const LONG_NAME = '\u{1F468}‍\u{1F469}‍\u{1F467}'.repeat(24);

function setPlatform(os: Platform_): void {
  Platform.OS = os;
  Object.defineProperty(Platform, 'Version', {
    value: os === 'ios' ? '18.0' : '15',
    configurable: true,
  });
  // `hit` is read once when tokens load; the theme copies it, so move it with the platform.
  (tokens as { hit: number }).hit = os === 'ios' ? 44 : 48;
}

function resetStores(): void {
  jest.clearAllMocks();
  mockParams.current = {};
  clearDraft('new');
  labelPick.begin('none', []);
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  resetCardModelCache();
  pendingSaves.snapshot().forEach((p) => pendingSaves.remove(p.ideaId));
}

beforeEach(() => {
  resetStores();
  // Jest's View has measureInWindow as a mock that never answers; make it answer like a device.
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(undefined);
});

afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
  (tokens as { hit: number }).hit = realHit;
  jest.restoreAllMocks();
});

// -- data ----------------------------------------------------------------------------------------

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function label(s: FakeSession, idea: string, name: string): Promise<void> {
  const draft = s.drafts().labelAdd(Number(s.nowMs()), s.model(), idea, name);
  if (draft === null) throw new Error('label already there');
  await s.write(draft);
}

/** A list with every card variant: chips, label overflow, both love, a partner byline, a long name. */
async function listSession(): Promise<{ fake: FakeSession; pho: string }> {
  const fake = createFakeSession({ partnerName: 'Alex' });
  const pho = await add(fake, 'eat', {
    name: 'Pho',
    cuisine: 'Vietnamese',
    link: 'https://example.com/pho',
    notes: 'Ask for extra herbs',
  });
  for (const l of ['std:just-us', 'std:date-night', 'std:outdoors']) await label(fake, pho, l);
  await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), pho, 'love'));
  fake.partnerWrites((w) => [w.reactionSet(Number(fake.nowMs()), pho, 'love')]);
  await add(fake, 'do', { name: 'Walk to the bakery', place: 'out' });
  await add(fake, 'watch', { name: 'Heat', genre: 'Crime' });
  await add(fake, 'chore', { name: 'Clear the shelf' });
  await add(fake, 'eat', { name: LONG_NAME });
  fake.partnerWrites((w) => [
    w.ideaCreate(Number(fake.nowMs()), 'watch', { name: 'Paddington 2' }),
  ]);
  return { fake, pho };
}

/** Just the statements the skipped store issues, over memory. */
function memoryDb(): SqlDb {
  const rows = new Map<string, Set<string>>();
  const tx: SqlTx = {
    async run(sql, params = []) {
      if (/^\s*DELETE FROM starter_skipped/i.test(sql)) rows.delete(String(params[0]));
      else if (/^\s*INSERT\b.*starter_skipped/i.test(sql)) {
        const set = rows.get(String(params[0])) ?? new Set<string>();
        set.add(String(params[1]));
        rows.set(String(params[0]), set);
      }
    },
    async all<T>(_sql: string, params = []): Promise<T[]> {
      return [...(rows.get(String(params[0])) ?? [])].map((key) => ({ key })) as T[];
    },
  };
  return {
    run: tx.run,
    all: tx.all,
    exec: () => Promise.resolve(),
    transaction: (fn) => fn(tx),
  };
}

// -- scenes --------------------------------------------------------------------------------------

type Visit = (name: string, tree: AuditNode) => void;

function wrap(env: Env, node: ReactElement): ReactElement {
  return (
    <LaunchProvider value={{ openNamedDb: () => Promise.resolve(memoryDb()) } as unknown as Launch}>
      <ThemeProvider scheme={env.scheme}>
        <ToastHost>{node}</ToastHost>
      </ThemeProvider>
    </LaunchProvider>
  );
}

// The toast is raised by a press, as in the app. Raised on mount it would beat the reduced motion
// flag, which the system answers a moment after the first render.
function Shower(): ReactElement {
  const toast = useToast();
  return (
    <Pressable
      testID="show-toast"
      accessibilityRole="button"
      accessibilityLabel="Show the toast"
      style={{ minHeight: 56, minWidth: 56 }}
      onPress={() =>
        toast.show({ message: 'Deleted Pho.', actionLabel: COPY.undo, onAction: () => undefined })
      }
    />
  );
}

type Scene = { name: string; run: (env: Env, visit: Visit) => Promise<void> };

/** Renders `ui`, lets `act` poke it, hands the tree to `visit` and unmounts. */
async function show(
  env: Env,
  name: string,
  visit: Visit,
  ui: ReactElement,
  fake: FakeSession,
  poke?: () => Promise<void>,
): Promise<void> {
  const view = await renderWithSession(wrap(env, ui), fake);
  await act(async () => {});
  visit(name, screen.container);
  if (poke !== undefined) {
    await poke();
    visit(`${name} (after)`, screen.container);
  }
  await view.unmount();
}

const SCENES: Scene[] = [
  {
    name: 'onboarding',
    run: async (env, visit) =>
      show(
        env,
        'onboarding',
        visit,
        <Onboarding />,
        createFakeSession({ boot: 'first_launch' }),
        async () => {
          // Start with no name shows the error beside the field.
          await fireEvent.press(screen.getByRole('button', { name: COPY.firstLaunch.startList }));
        },
      ),
  },
  {
    name: 'ideas empty',
    run: async (env, visit) => show(env, 'ideas empty', visit, <Ideas />, createFakeSession()),
  },
  {
    name: 'ideas list',
    run: async (env, visit) => {
      const { fake } = await listSession();
      await show(env, 'ideas list', visit, <Ideas />, fake);
    },
  },
  {
    name: 'ideas no results',
    run: async (env, visit) => {
      const { fake } = await listSession();
      ideasQuery.set('zzz');
      await show(env, 'ideas no results', visit, <Ideas />, fake);
    },
  },
  {
    name: 'ideas read-only',
    run: async (env, visit) => {
      const { fake } = await listSession();
      fake.setMode('readonly');
      await show(env, 'ideas read-only', visit, <Ideas />, fake);
    },
  },
  {
    name: 'form create',
    run: async (env, visit) =>
      show(env, 'form create', visit, <NewIdea />, createFakeSession(), async () => {
        // Save with no name says what is missing next to the field.
        await fireEvent.press(screen.getByTestId('form-save'));
      }),
  },
  {
    name: 'form edit',
    run: async (env, visit) => {
      const fake = createFakeSession();
      const id = await add(fake, 'eat', {
        name: 'Pho',
        cuisine: 'Vietnamese',
        link: 'https://example.com/pho',
        notes: 'Ask for extra herbs',
      });
      await label(fake, id, 'std:just-us');
      mockParams.current = { id };
      await show(env, 'form edit', visit, <EditIdea />, fake, async () => {
        await fireEvent.press(screen.getByTestId('change-kind'));
      });
    },
  },
  {
    name: 'labels',
    run: async (env, visit) => {
      const fake = createFakeSession();
      const id = await add(fake, 'eat', { name: 'Pho' });
      await label(fake, id, 'std:just-us');
      await fake.write(fake.drafts().labelCreate(Number(fake.nowMs()), 'Rainy day'));
      ideasLabelFilter.set(['std:just-us']);
      await show(env, 'labels filter', visit, <LabelsRoute />, fake);
      mockParams.current = { mode: 'attach' };
      labelPick.begin('new', ['std:just-us']);
      await show(env, 'labels attach', visit, <LabelsRoute />, fake);
    },
  },
  {
    name: 'starter',
    run: async (env, visit) => {
      const view = await renderWithSession(wrap(env, <StarterRoute />), createFakeSession());
      await screen.findByTestId('starter-name');
      visit('starter', screen.container);
      await view.unmount();
    },
  },
  {
    name: 'ideas filtered',
    run: async (env, visit) => {
      const { fake } = await listSession();
      await show(env, 'ideas filtered', visit, <Ideas />, fake, async () => {
        await fireEvent.press(screen.getByTestId('kind-watch'));
        await act(async () => ideasLabelFilter.toggle('std:just-us'));
      });
    },
  },
  {
    name: 'ideas swipe open',
    run: async (env, visit) => {
      const { fake } = await listSession();
      await show(env, 'ideas swipe open', visit, <Ideas />, fake, async () => {
        const row = screen.getAllByTestId(/^swipe-row-/)[0];
        if (row === undefined) throw new Error('no swipe row');
        await fireEvent.layout(row, { x: 0, y: 0, width: 360, height: 96 });
        await drag(row, -200, 400);
        expect(screen.getAllByText(COPY.extra.delete).length).toBeGreaterThan(0);
      });
    },
  },
  {
    name: 'ideas checking a save',
    run: async (env, visit) => {
      const { fake, pho } = await listSession();
      pendingSaves.add(pho, 'Pho', '');
      await show(env, 'ideas checking a save', visit, <Ideas />, fake);
    },
  },
  {
    name: 'form create failed save',
    run: async (env, visit) => {
      const fake = createFakeSession();
      await show(env, 'form create failed save', visit, <NewIdea />, fake, async () => {
        fake.script({ ok: false, reason: 'not_started' });
        await fireEvent.changeText(screen.getByTestId('name-input'), 'Bowling');
        await fireEvent.press(screen.getByTestId('form-save'));
        await act(async () => {});
      });
    },
  },
  {
    name: 'form edit read-only',
    run: async (env, visit) => {
      const fake = createFakeSession();
      const id = await add(fake, 'watch', { name: 'Heat', link: 'https://example.com/heat' });
      fake.setMode('readonly');
      mockParams.current = { id };
      await show(env, 'form edit read-only', visit, <EditIdea />, fake);
    },
  },
  {
    name: 'labels manage',
    run: async (env, visit) => {
      const fake = createFakeSession();
      const id = await add(fake, 'eat', { name: 'Pho' });
      await label(fake, id, 'std:just-us');
      await show(env, 'labels manage', visit, <LabelsRoute />, fake, async () => {
        await fireEvent.press(screen.getByTestId('label-new'));
      });
      await show(env, 'labels rename', visit, <LabelsRoute />, fake, async () => {
        await fireEvent.press(screen.getByTestId('label-rename-std:just-us'));
      });
    },
  },
  {
    name: 'starter read-only',
    run: async (env, visit) => {
      const fake = createFakeSession();
      fake.setMode('readonly');
      const view = await renderWithSession(wrap(env, <StarterRoute />), fake);
      await screen.findByTestId('starter-name');
      visit('starter read-only', screen.container);
      await view.unmount();
    },
  },
  {
    name: 'reaction popover',
    run: async (env, visit) => {
      const { fake } = await listSession();
      await show(env, 'reaction popover', visit, <Ideas />, fake, async () => {
        await fireEvent.press(screen.getAllByTestId('reaction-button')[0] as never);
        expect(screen.getByTestId('reaction-popover')).toBeTruthy();
        visit('reaction popover (open)', screen.container);
      });
    },
  },
  {
    name: 'toast',
    run: async (env, visit) =>
      show(env, 'toast', visit, <Shower />, createFakeSession(), async () => {
        await fireEvent.press(screen.getByTestId('show-toast'));
        expect(screen.getByTestId('toast')).toBeTruthy();
      }),
  },
];

async function eachEnv(
  envs: Env[],
  body: (env: Env, scenes: (visit: Visit) => Promise<void>) => Promise<void>,
): Promise<void> {
  for (const env of envs) {
    resetStores();
    setPlatform(env.os);
    mockFontScale(env.scale);
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(env.reduced);
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
    await body(env, async (visit) => {
      for (const scene of SCENES) {
        resetStores();
        await scene.run(env, visit);
      }
    });
  }
}

const ALL_ENVS: Env[] = [];
for (const os of ['ios', 'android'] as const)
  for (const scheme of ['light', 'dark'] as const)
    for (const scale of [1, 2] as const)
      for (const reduced of [false, true]) ALL_ENVS.push({ os, scheme, scale, reduced });

const tag = (e: Env): string =>
  `${e.os} ${e.scheme} scale ${e.scale} reduced motion ${e.reduced ? 'on' : 'off'}`;

// -- tests ---------------------------------------------------------------------------------------

describe('ideas screens accessibility', () => {
  it('no screen has an audit violation', async () => {
    const found: string[] = [];
    await eachEnv(ALL_ENVS, async (env, scenes) => {
      await scenes((name, tree) => {
        for (const v of auditTree(tree)) found.push(`[${tag(env)}] ${name}: ${v}`);
      });
    });
    // De-duplicated across environments so one defect reads once, with the first environment it hit.
    const seen = new Set<string>();
    const unique = found.filter((line) => {
      const key = line.replace(/^\[[^\]]*\] /, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    expect(unique).toEqual([]);
  }, 600_000);

  it('at scale 2 the Ideas card has no kind tile and the primary Save and Keep buttons stay in the fixed footer', async () => {
    const env: Env = { os: 'android', scheme: 'light', scale: 2, reduced: false };
    await eachEnv([env], async (e) => {
      const { fake } = await listSession();
      const list = await renderWithSession(wrap(e, <Ideas />), fake);
      await act(async () => {});
      expect(screen.getAllByTestId(/^idea-card-/).length).toBeGreaterThan(0);
      expect(screen.queryAllByTestId('kind-tile')).toHaveLength(0);
      await list.unmount();

      const inScroll = (el: { parent: unknown }): boolean => {
        for (let p = el.parent as { type?: unknown; parent: unknown } | null; p;) {
          if (p.type === 'RCTScrollView') return true;
          p = p.parent as typeof p | null;
        }
        return false;
      };

      const form = await renderWithSession(wrap(e, <NewIdea />), createFakeSession());
      const save = screen.getByTestId('form-save');
      expect(inScroll(save)).toBe(false);
      expect(inScroll(screen.getByTestId('name-input'))).toBe(true);
      expect(auditMinHeight(save)).toBeGreaterThanOrEqual(56);
      await form.unmount();

      const starter = await renderWithSession(wrap(e, <StarterRoute />), createFakeSession());
      await screen.findByTestId('starter-name');
      const keep = screen.getByTestId('starter-keep');
      expect(inScroll(keep)).toBe(false);
      expect(inScroll(screen.getByTestId('starter-name'))).toBe(true);
      expect(auditMinHeight(keep)).toBeGreaterThanOrEqual(56);
      expect(screen.queryAllByTestId('kind-tile')).toHaveLength(0);
      await starter.unmount();
    });
  });

  it('a 120 code point emoji name wraps in the card, the form and the starter card at scale 2', async () => {
    expect(Array.from(LONG_NAME)).toHaveLength(LIMITS.name);
    const env: Env = { os: 'android', scheme: 'light', scale: 2, reduced: false };
    await eachEnv([env], async (e) => {
      // The card.
      const fake = createFakeSession();
      await add(fake, 'eat', { name: LONG_NAME });
      const card = await renderWithSession(wrap(e, <Ideas />), fake);
      await act(async () => {});
      const cardName = screen.getByText(LONG_NAME);
      expectWraps(cardName);
      await card.unmount();

      // The form: the name field is a growing multiline input holding all of it.
      const form = await renderWithSession(wrap(e, <NewIdea />), createFakeSession());
      await fireEvent.changeText(screen.getByTestId('name-input'), LONG_NAME);
      const input = screen.getByTestId('name-input');
      expect(input.props.value).toBe(LONG_NAME);
      expect(input.props.multiline).toBe(true);
      expect(input.props.numberOfLines).toBeUndefined();
      expect(auditTree(screen.container)).toEqual([]);
      await form.unmount();

      // The starter card, from a model holding a card with that name.
      const stack: StarterStackModel = {
        ready: true,
        card: {
          ...(STARTER_IDEAS[0] as NonNullable<StarterStackModel['card']>),
          fields: { ...(STARTER_IDEAS[0]?.fields ?? {}), name: LONG_NAME },
        },
        progress: { position: 1, decided: 0, total: 100, kept: 0 },
        prompt: false,
        keeps: 0,
        canUndo: false,
        pending: false,
        canAdd: true,
        keep: () => undefined,
        skip: () => undefined,
        back: () => undefined,
        continueStarter: () => undefined,
      };
      const starter = await renderWithSession(
        wrap(e, <StarterStack stack={stack} />),
        createFakeSession(),
      );
      await act(async () => {});
      expectWraps(screen.getByTestId('starter-name'));
      expect(String(screen.getByTestId('starter-name').props.children)).toBe(LONG_NAME);
      await starter.unmount();
    });
  });

  it('with reduced motion on no component starts an Animated timing or spring', async () => {
    // Recorded here, not read from `mock.calls`: the scene loop clears mocks between scenes.
    const started: string[] = [];
    const realTiming = Animated.timing;
    const realSpring = Animated.spring;
    jest.spyOn(Animated, 'timing').mockImplementation((...a) => {
      started.push('timing');
      return realTiming(...a);
    });
    jest.spyOn(Animated, 'spring').mockImplementation((...a) => {
      started.push('spring');
      return realSpring(...a);
    });
    const envs = ALL_ENVS.filter((e) => e.reduced);
    let seen = 0;
    await eachEnv(envs, async (_env, scenes) => {
      await scenes(() => {
        seen += 1;
      });
    });
    expect(seen).toBeGreaterThan(0);
    // A toast and a swipe row that opens are the two motions on these screens that run on a press.
    await eachEnv([envs[0] as Env], async (e) => {
      const { fake } = await listSession();
      const view = await renderWithSession(wrap(e, <Ideas />), fake);
      await act(async () => {});
      const row = screen.getAllByTestId(/^swipe-row-/)[0];
      if (row === undefined) throw new Error('no swipe row');
      await fireEvent.layout(row, { x: 0, y: 0, width: 360, height: 96 });
      await drag(row, -200, 400);
      expect(screen.getAllByText(COPY.extra.delete).length).toBeGreaterThan(0);
      await view.unmount();
    });
    expect(started).toEqual([]);
  }, 600_000);

  // The starter card change is the one motion that stays under reduced motion, by design (6.6): the
  // slide becomes a cross-fade. It must be opacity only: no transform on the card, one timing that
  // drives the fade value (and nothing else), and no spring.
  it('with reduced motion on a starter card change is an opacity-only cross-fade', async () => {
    const timings: Array<{ value: { __getValue: () => number }; config: { toValue: number } }> = [];
    const springs: unknown[] = [];
    jest.spyOn(Animated, 'timing').mockImplementation((value, config) => {
      timings.push({
        value: value as unknown as { __getValue: () => number },
        config: config as { toValue: number },
      });
      // Held still: no frame runs, so the fade stays at the value the card entered with.
      return { start: () => undefined, stop: () => undefined, reset: () => undefined } as never;
    });
    jest.spyOn(Animated, 'spring').mockImplementation((...a) => {
      springs.push(a);
      return { start: () => undefined, stop: () => undefined, reset: () => undefined } as never;
    });
    await eachEnv([{ os: 'ios', scheme: 'light', scale: 1, reduced: true }], async (e) => {
      const view = await renderWithSession(wrap(e, <StarterRoute />), createFakeSession());
      await screen.findByTestId('starter-name');
      const motion = (): Record<string, unknown> =>
        StyleSheet.flatten(
          screen.getByTestId('starter-card-motion').props.style as never,
        ) as Record<string, unknown>;
      const first = String(screen.getByTestId('starter-name').props.children);
      expect(motion()).toMatchObject({ opacity: 1 });
      expect(motion()['transform']).toBeUndefined();
      // Opening the screen is not a card change.
      expect(timings).toHaveLength(0);

      await fireEvent.press(screen.getByTestId('starter-skip'));
      await act(async () => {});
      expect(String(screen.getByTestId('starter-name').props.children)).not.toBe(first);

      // The new card enters at opacity 0 and the one timing fades the same value up to 1.
      expect(motion()).toMatchObject({ opacity: 0 });
      expect(motion()['transform']).toBeUndefined();
      expect(timings).toHaveLength(1);
      expect(timings[0]?.config.toValue).toBe(1);
      expect(timings[0]?.value.__getValue()).toBe(0);
      expect(springs).toEqual([]);
      await view.unmount();
    });
  });

  it('every IconName used for an icon-only button has an accessibilityLabel', async () => {
    const used = new Map<string, Set<string>>();
    const unlabelled: string[] = [];
    await eachEnv(
      [
        { os: 'ios', scheme: 'light', scale: 1, reduced: false },
        { os: 'android', scheme: 'light', scale: 1, reduced: false },
        { os: 'android', scheme: 'light', scale: 2, reduced: false },
      ],
      async (env, scenes) => {
        await scenes((name, tree) => {
          for (const b of iconOnlyButtons(tree)) {
            const given = b.node.props['accessibilityLabel'];
            if (typeof given !== 'string' || given.trim() === '') {
              unlabelled.push(
                `[${tag(env)}] ${name}: ${b.icons.join('+')} has no accessibilityLabel`,
              );
            }
            for (const icon of b.icons) {
              const labels = used.get(icon) ?? new Set<string>();
              labels.add(typeof given === 'string' ? given : '');
              used.set(icon, labels);
            }
          }
        });
      },
    );
    expect(unlabelled).toEqual([]);
    // Something was found, every drawing was recognised, and each icon has one name or more.
    expect(used.size).toBeGreaterThan(0);
    expect([...used.keys()].filter((k) => !(ICON_NAMES as readonly string[]).includes(k))).toEqual(
      [],
    );
    for (const [icon, labels] of used) {
      expect([icon, [...labels].every((l) => l.trim() !== '')]).toEqual([icon, true]);
    }
  }, 600_000);

  it('contrast pairs used by chips, badge and popover pass 4.5 and 3 in both schemes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = colors[scheme];
      // [foreground, background, minimum, where it is used]
      const pairs: [string, string, number, string][] = [
        // Chip (src/ui/Chip.tsx): label ink on the surface, selected fill, pressed and tag fills.
        [c.ink, c.surface, 4.5, 'chip label'],
        [c.ink, c.chipSel, 4.5, 'selected chip label'],
        [c.ink, c.surface2, 4.5, 'pressed chip and tag label'],
        [c.accentText, c.surface, 4.5, 'dashed add chip label'],
        [c.ink, c.chipSel, 3, 'check icon on the selected chip'],
        [c.accentText, c.chipSel, 3, 'selected chip border'],
        [c.edge, c.surface, 3, 'chip border'],
        // Badge (IdeaCard "You both love this").
        [c.onHay, c.hay, 4.5, 'badge text'],
        [c.onHay, c.hay, 3, 'badge heart icon'],
        // Reaction button (ReactionButton.tsx): the card is `cardBg`.
        [c.ink2, c.cardBg, 4.5, 'reaction button label with no reaction'],
        [c.ink, c.chipSel, 4.5, 'reaction button label when loved'],
        [c.ink, c.surface2, 4.5, 'reaction button label pressed'],
        [c.edge, c.cardBg, 3, 'reaction button border'],
        [c.accentText, c.chipSel, 3, 'loved reaction button border'],
        // Reaction popover (ReactionPopover.tsx).
        [c.ink, c.popoverBg, 4.5, 'popover row label'],
        [c.ink, c.popoverBg, 3, 'popover glyph'],
        [c.ink, c.surface2, 4.5, 'popover row pressed'],
        [c.popoverEdge, c.bg, 3, 'popover edge against the screen'],
        [c.popoverEdge, c.popoverBg, 3, 'popover edge against its fill'],
        // The words around them.
        [c.ink2, c.bg, 4.5, 'secondary text on the screen'],
        [c.ink2, c.cardBg, 4.5, 'secondary text on a card'],
        [c.cut, c.bg, 4.5, 'error text on the screen'],
        [c.onAccent, c.accent, 4.5, 'primary button label'],
        [c.accentText, c.bg, 4.5, 'quiet button label'],
        [c.onAccent, c.ink, 4.5, 'toast text'],
      ];
      const failing = pairs
        .map(([fg, bg, min, where]) => ({ where, min, ratio: contrastRatio(fg, bg) }))
        .filter((p) => p.ratio < p.min)
        .map((p) => `${scheme} ${p.where}: ${p.ratio.toFixed(2)} < ${p.min}`);
      expect(failing).toEqual([]);
    }
  });
});

// -- helpers local to the tests ------------------------------------------------------------------

/** The text sits in a column that can shrink and grow, with no clamp and no clipped ancestor. */
function expectWraps(text: { props: Record<string, unknown>; parent: unknown }): void {
  expect(text.props['numberOfLines']).toBeUndefined();
  for (let p = text.parent as { props: Record<string, unknown>; parent: unknown } | null; p;) {
    const style = flat(p.props['style']);
    expect(style['height']).toBeUndefined();
    expect(style['maxHeight']).toBeUndefined();
    expect(style['overflow']).not.toBe('hidden');
    p = p.parent as typeof p | null;
  }
}

function flat(style: unknown): Record<string, unknown> {
  return (ReactNative.StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;
}

function auditMinHeight(el: { props: Record<string, unknown> }): number {
  const h = flat(el.props['style'])['minHeight'];
  return typeof h === 'number' ? h : 0;
}

// A single-finger touch history, enough for PanResponder's maths (as test/ideas/idea-list.test.tsx).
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

/** Drags a swipe row by `dx` (negative is leftward) over `ms` and releases. */
async function drag(
  node: { props: Record<string, unknown> },
  dx: number,
  ms: number,
): Promise<void> {
  const start = 300;
  const mid = start + dx / 10;
  const end = start + dx;
  const props = node.props as Record<string, (e: unknown) => unknown>;
  props['onStartShouldSetResponderCapture']?.(ev(history(start, start, start, 0, 1)));
  props['onMoveShouldSetResponderCapture']?.(ev(history(start, start, mid, 1, 2)));
  await act(async () => {
    props['onResponderGrant']?.(ev(history(start, start, mid, 1, 2)));
    props['onResponderMove']?.(ev(history(start, mid, end, 2, ms)));
    props['onResponderRelease']?.(ev(history(start, mid, end, 2, ms)));
  });
}
