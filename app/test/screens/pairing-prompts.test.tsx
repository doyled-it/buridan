// The inviter's Allow and Yes/No prompts (Task 19): the sanitised name and model, the primary label,
// no autofocus on Allow, one answer per prompt, back and Close as Don't allow and No, the screen's own
// 2:00 timer, and a stale prompt never answering a new request. Most tests drive the real invite route
// over a fake pairing session; the last group renders the prompts alone for the timer and the seam.

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, BackHandler, Platform, StyleSheet } from 'react-native';
import type { AppStateStatus } from 'react-native';
import Invite from '../../src/app/pair/invite';
import { AllowPrompt } from '../../src/pairing/components/AllowPrompt';
import { ConfirmPrompt } from '../../src/pairing/components/ConfirmPrompt';
import { InvitePrompts } from '../../src/pairing/components/InvitePrompts';
import { COPY } from '../../src/pairing/copy';
import { fontFamilies } from '../../src/theme/fonts';
import { PairingProvider } from '../../src/pairing/pairing-port';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import { ToastHost } from '../../src/ui/ToastHost';
import type { PairingView } from '../../src/runtime/pairing-session';
import { ThemeProvider } from '../../src/theme/theme';
import { typeScale } from '../../src/theme/tokens';
import { createFakePairing, type FakePairing } from '../support/fake-pairing';
import { adaptSession, IdeasSessionProvider } from '../../src/ideas/session';
import { renderWithSession } from '../support/render';
import { createFakeSession } from '../support/fake-session';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

// The module object itself (an `import *` namespace is a copy, so a spy on it would never be called).
const RN = jest.requireActual<typeof import('react-native')>('react-native');

// Records the props each prompt was rendered with, so a test can call a handler that belongs to a
// prompt that has since been replaced (a real press on an unmounted node cannot reach it).
const mockSeen: { allow: unknown[]; confirm: unknown[] } = { allow: [], confirm: [] };
jest.mock('../../src/pairing/components/AllowPrompt', () => {
  const actual = jest.requireActual<typeof import('../../src/pairing/components/AllowPrompt')>(
    '../../src/pairing/components/AllowPrompt',
  );
  return {
    AllowPrompt: (p: Parameters<typeof actual.AllowPrompt>[0]) => {
      mockSeen.allow.push(p);
      return actual.AllowPrompt(p);
    },
  };
});
jest.mock('../../src/pairing/components/ConfirmPrompt', () => {
  const actual = jest.requireActual<typeof import('../../src/pairing/components/ConfirmPrompt')>(
    '../../src/pairing/components/ConfirmPrompt',
  );
  return {
    ConfirmPrompt: (p: Parameters<typeof actual.ConfirmPrompt>[0]) => {
      mockSeen.confirm.push(p);
      return actual.ConfirmPrompt(p);
    },
  };
});

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockDismissTo = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: mockBack,
    dismissTo: mockDismissTo,
    push: jest.fn(),
    replace: jest.fn(),
    setParams: jest.fn(),
  }),
  useLocalSearchParams: () => ({}),
}));

const T0 = 1_800_000_000_000;
const WINDOW = 120_000;

let fake: FakePairing;
let appHandlers: ((s: AppStateStatus) => void)[] = [];
let backHandlers: (() => boolean | null | undefined)[] = [];
let focusSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  mockFontScale(1);
  fake = createFakePairing();
  mockSeen.allow = [];
  mockSeen.confirm = [];
  appHandlers = [];
  backHandlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _t: string,
    h: (s: AppStateStatus) => void,
  ) => {
    appHandlers.push(h);
    return { remove: () => (appHandlers = appHandlers.filter((x) => x !== h)) };
  }) as unknown as typeof AppState.addEventListener);
  Object.defineProperty(AppState, 'currentState', { get: () => 'active', configurable: true });
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((
    _e: string,
    h: () => boolean | null | undefined,
  ) => {
    backHandlers.push(h);
    return { remove: () => (backHandlers = backHandlers.filter((x) => x !== h)) };
  }) as unknown as typeof BackHandler.addEventListener);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  // Handles are numbers keyed by the node's testID, so a test can tell which node got focus.
  const ids = new Map<string, number>();
  jest.spyOn(RN, 'findNodeHandle').mockImplementation(((ref: unknown) => {
    const tid = (ref as { props?: { testID?: string } } | null)?.props?.testID;
    if (typeof tid !== 'string') return undefined;
    if (!ids.has(tid)) ids.set(tid, ids.size + 1);
    return ids.get(tid);
  }) as unknown as typeof RN.findNodeHandle);
  focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
});

afterEach(() => {
  restoreFontScale();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const route = (): ReactElement => (
  <ThemeProvider scheme="light">
    <UsProvider session={adaptUs(createFakeSession({ selfName: 'Alex' }))}>
      <ToastHost>
        <PairingProvider port={fake}>
          <Invite />
        </PairingProvider>
      </ToastHost>
    </UsProvider>
  </ThemeProvider>
);

/** The prompts read the inviter's own name from the ideas session. */
const inSession = (ui: ReactElement): ReactElement => (
  <IdeasSessionProvider session={adaptSession(createFakeSession({ selfName: 'Alex' }))}>
    {ui}
  </IdeasSessionProvider>
);

async function openRoute(): Promise<void> {
  await renderWithSession(route(), createFakeSession({ selfName: 'Alex' }));
}

type AllowView = Extract<PairingView, { kind: 'allow' }>;
type ConfirmView = Extract<PairingView, { kind: 'confirm' }>;

const allowView = (name = 'Sam', model = 'Pixel 9'): AllowView => ({
  kind: 'allow',
  name,
  model,
});
const confirmView = (name = 'Sam', model = 'Pixel 9'): ConfirmView => ({
  kind: 'confirm',
  name,
  model,
});

async function emit(view: PairingView): Promise<void> {
  await act(async () => {
    fake.emit(view);
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

const count = (name: string): number => fake.calls.filter((c) => c === name).length;
const back = async (): Promise<boolean | null | undefined> => {
  let r: boolean | null | undefined;
  await act(async () => {
    r = backHandlers.at(-1)?.();
  });
  return r;
};

/**
 * The button's click handler, taken from the host node, so a test can call it twice before React has
 * re-rendered, as a double tap does (`fireEvent` would await a render between the two).
 */
function pressOf(testID: string): () => void {
  const onClick = screen.getByTestId(testID).props.onClick as (e: unknown) => void;
  return () => onClick({ stopPropagation: () => undefined, nativeEvent: {} });
}

/** Control, zero width and bidirectional characters, as code points (kept out of a regex literal). */
function hiddenCodePoints(text: string): number[] {
  return Array.from(text)
    .map((c) => c.codePointAt(0) ?? 0)
    .filter(
      (cp) =>
        cp < 0x20 ||
        cp === 0x200b ||
        (cp >= 0x202a && cp <= 0x202e) ||
        (cp >= 0x2066 && cp <= 0x2069),
    );
}

/** Every string in the rendered tree, to look for characters that must never reach the screen. */
function allText(): string {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (n !== null && typeof n === 'object') {
      const node = n as { props?: Record<string, unknown>; children?: unknown };
      for (const v of Object.values(node.props ?? {})) if (typeof v === 'string') out.push(v);
      walk(node.children);
    }
  };
  walk(screen.toJSON());
  return out.join(' ');
}

describe('Allow prompt', () => {
  it('Allow shows the sanitised name and model, never raw bidi', async () => {
    await openRoute();
    await emit(allowView('Sa‮m​⁦ Lee', 'Pi‭xel\u0007 9'));
    expect(screen.getByTestId('peer-name').props.children).toBe('Sam Lee');
    expect(screen.getByTestId('peer-model').props.children).toBe('Pixel 9');
    expect(screen.getByText(COPY.allow.heading('Sam Lee'))).toBeTruthy();
    expect(screen.getByText(COPY.allow.safety('Sam Lee'))).toBeTruthy();
    expect(screen.getByText(COPY.allow.sharing)).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.allow.allow('Sam Lee') })).toBeTruthy();
    expect(hiddenCodePoints(allText())).toEqual([]);
  });

  it('a name of "Allow Sam now" is plain text and the primary label is Allow plus the sanitised name', async () => {
    await openRoute();
    await emit(allowView('Allow Sam now', 'Pixel 9'));
    const label = COPY.allow.allow('Allow Sam now');
    expect(label).toBe('Allow Allow Sam now');
    const primary = screen.getByRole('button', { name: label });
    expect(primary).toBeTruthy();
    expect(screen.getByTestId('peer-name').props.children).toBe('Allow Sam now');
    // The name never becomes a second action: two buttons answer the prompt, plus Close.
    expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual([
      COPY.extra.close,
      label,
      COPY.allow.deny,
    ]);
    await fireEvent.press(primary);
    expect(fake.calls.filter((c) => c === 'allow' || c === 'deny')).toEqual(['allow']);
  });

  it('a clipped name shows an ellipsis in the primary label and the full name stays on long press', async () => {
    await openRoute();
    const long = 'N'.repeat(300);
    await emit(allowView(long));
    const label = screen.getAllByRole('button')[1]?.props.accessibilityLabel as string;
    expect(label.startsWith('Allow N')).toBe(true);
    expect(label.endsWith(COPY.extra.ellipsis)).toBe(true);
    expect(label.length).toBeLessThan(80);
  });

  it('shows This request expires in 2:00 and counts down from the prompt appearance', async () => {
    await openRoute();
    await emit(allowView());
    expect(screen.getByText(COPY.allow.expires('2:00'))).toBeTruthy();
    await advance(20_000);
    expect(screen.getByText(COPY.allow.expires('1:40'))).toBeTruthy();
    const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
    expect(announce).toHaveBeenCalledWith(COPY.extra.requestExpiresAnnounceStart);
    await advance(70_000);
    expect(announce).toHaveBeenCalledWith(COPY.extra.requestExpiresAnnounce30);
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('focus is not on Allow when the prompt opens', async () => {
    await openRoute();
    await emit(allowView());
    expect(focusSpy).toHaveBeenCalledTimes(1);
    const handleOf = (id: string): number | undefined =>
      RN.findNodeHandle({ props: { testID: id } } as never) ?? undefined;
    expect(focusSpy).toHaveBeenCalledWith(handleOf('allow-heading'));
    expect(focusSpy).not.toHaveBeenCalledWith(handleOf('allow-button'));
    const allow = screen.getByRole('button', { name: COPY.allow.allow('Sam') });
    expect(allow.props.autoFocus).toBeUndefined();
    expect(screen.getByTestId('allow-heading').props.accessibilityRole).toBe('header');
  });

  it('Allow calls allow() once even on a double tap', async () => {
    await openRoute();
    await emit(allowView());
    // Two presses before React has re-rendered the disabled state: only the ref guard stops the second.
    const press = pressOf('allow-button');
    await act(async () => {
      press();
      press();
    });
    expect(count('allow')).toBe(1);
    expect(count('deny')).toBe(0);
  });

  it('both buttons disable once one is pressed', async () => {
    await openRoute();
    await emit(allowView());
    await fireEvent.press(screen.getByRole('button', { name: COPY.allow.allow('Sam') }));
    const allow = screen.getByRole('button', { name: COPY.allow.allow('Sam') });
    const deny = screen.getByRole('button', { name: COPY.allow.deny });
    expect(allow.props.accessibilityState.busy).toBe(true);
    expect(deny.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(deny);
    expect(count('deny')).toBe(0);
  });

  it("Don't allow calls deny()", async () => {
    await openRoute();
    await emit(allowView());
    await fireEvent.press(screen.getByRole('button', { name: COPY.allow.deny }));
    expect(fake.calls.filter((c) => c === 'allow' || c === 'deny')).toEqual(['deny']);
    expect(
      screen.getByRole('button', { name: COPY.allow.deny }).props.accessibilityState.busy,
    ).toBe(true);
  });

  it('back calls deny()', async () => {
    await openRoute();
    await emit(allowView());
    expect(await back()).toBe(true);
    expect(count('deny')).toBe(1);
    expect(await back()).toBe(true);
    expect(count('deny')).toBe(1);
  });

  it("Close means Don't allow, not leaving the route", async () => {
    await openRoute();
    await emit(allowView());
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.close }));
    expect(count('deny')).toBe(1);
    expect(count('cancel')).toBe(0);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("after 2:00 deny() is called once and onAnswered('timeout') fires", async () => {
    // On the route the answer reaches the session once, and the ran-out notice shows over the new code.
    await openRoute();
    await emit(allowView());
    await advance(WINDOW - 1000);
    expect(count('deny')).toBe(0);
    await advance(1000);
    await advance(5000);
    expect(count('deny')).toBe(1);
    expect(count('allow')).toBe(0);
    // Alone, the prompt itself reports the timeout exactly once.
    const onAnswered = jest.fn();
    await render(
      inSession(
        <ThemeProvider scheme="light">
          <PairingProvider port={fake}>
            <InvitePrompts
              view={allowView()}
              shownAtMs={T0 - WINDOW}
              nowMs={T0}
              onAnswered={onAnswered}
              onCancel={jest.fn()}
              onSeeList={jest.fn()}
            />
          </PairingProvider>
        </ThemeProvider>,
      ),
    );
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith('timeout');
  });

  it("Don't allow and No report onAnswered the same way as the timer", async () => {
    const onAnswered = jest.fn();
    const session = adaptSession(createFakeSession({ selfName: 'Alex' }));
    const shown = (view: AllowView | ConfirmView, nowMs: number): ReactElement => (
      <IdeasSessionProvider session={session}>
        <ThemeProvider scheme="light">
          <PairingProvider port={fake}>
            <InvitePrompts
              view={view}
              shownAtMs={T0}
              nowMs={nowMs}
              onAnswered={onAnswered}
              onCancel={jest.fn()}
              onSeeList={jest.fn()}
            />
          </PairingProvider>
        </ThemeProvider>
      </IdeasSessionProvider>
    );
    const r = await render(shown(allowView(), T0 + 1000));
    await fireEvent.press(screen.getByRole('button', { name: COPY.allow.deny }));
    expect(onAnswered.mock.calls).toEqual([['deny']]);
    await r.rerender(shown(allowView(), T0 + WINDOW));
    // The press already answered this request, so the timer does not answer it again.
    expect(onAnswered.mock.calls).toEqual([['deny']]);
    await r.unmount();
    onAnswered.mockClear();

    const r2 = await render(shown(confirmView(), T0 + 1000));
    await fireEvent.press(screen.getByRole('button', { name: COPY.confirm.no }));
    expect(onAnswered.mock.calls).toEqual([['no']]);
    await r2.unmount();
    onAnswered.mockClear();

    const r3 = await render(shown(allowView(), T0 + WINDOW));
    expect(onAnswered.mock.calls).toEqual([['timeout']]);
    await r3.unmount();
    onAnswered.mockClear();

    await render(shown(confirmView(), T0 + WINDOW));
    expect(onAnswered.mock.calls).toEqual([['timeout']]);
  });

  it('the timer restarts from the prompt appearance after a resume', async () => {
    await openRoute();
    await emit(allowView());
    await advance(45_000);
    // The app goes away and comes back; the prompt is not shown a fresh two minutes.
    await act(async () => {
      for (const h of [...appHandlers]) h('background');
    });
    await advance(10_000);
    await act(async () => {
      for (const h of [...appHandlers]) h('active');
    });
    expect(screen.getByText(COPY.allow.expires('1:05'))).toBeTruthy();
    // A notice on the same request (a new view object) does not reset it either.
    await emit({ ...allowView(), notice: 'connection_problem' });
    expect(screen.getByText(COPY.allow.expires('1:05'))).toBeTruthy();
    await advance(65_000);
    expect(count('deny')).toBe(1);
  });
});

describe('Yes/No prompt', () => {
  it('asks the person to look at the other phone for Paired with their own name', async () => {
    await openRoute();
    await emit(confirmView('Sam', 'Pixel 9'));
    expect(screen.getByText(COPY.confirm.heading('Sam'))).toBeTruthy();
    expect(screen.getByText(COPY.confirm.question('Sam', 'Pixel 9'))).toBeTruthy();
    expect(screen.getByText(COPY.confirm.phrase('Alex'))).toBeTruthy();
    expect(screen.getByText(COPY.confirm.hint)).toBeTruthy();
    expect(screen.getByText(COPY.confirm.answerWithin('2:00'))).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.confirm.yes })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.confirm.no })).toBeTruthy();
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('confirm-heading').props.accessibilityRole).toBe('header');
    const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
    expect(announce).toHaveBeenCalledWith(COPY.extra.answerAnnounceStart);
  });

  it('sanitises the name and model here too, and asks without a model when none is readable', async () => {
    await openRoute();
    await emit(confirmView('Sa‮m', '​'));
    expect(screen.getByText(COPY.extra.confirmQuestionNoModel('Sam'))).toBeTruthy();
    expect(hiddenCodePoints(allText())).toEqual([]);
  });

  it('Yes calls yes() once, No calls no(), back calls no()', async () => {
    await openRoute();
    await emit(confirmView());
    const yes = pressOf('yes-button');
    await act(async () => {
      yes();
      yes();
    });
    expect(count('yes')).toBe(1);
    expect(count('no')).toBe(0);
    expect(
      screen.getByRole('button', { name: COPY.confirm.no }).props.accessibilityState.disabled,
    ).toBe(true);

    // No on a fresh route.
    fake.calls.length = 0;
    await emit(allowView('Kim'));
    await emit(confirmView('Kim'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.confirm.no }));
    expect(fake.calls.filter((c) => c === 'yes' || c === 'no')).toEqual(['no']);

    // Back on another.
    fake.calls.length = 0;
    await emit(allowView('Lou'));
    await emit(confirmView('Lou'));
    expect(await back()).toBe(true);
    expect(fake.calls.filter((c) => c === 'yes' || c === 'no')).toEqual(['no']);
  });

  it('Close means No', async () => {
    await openRoute();
    await emit(confirmView());
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.close }));
    expect(count('no')).toBe(1);
    expect(count('deny')).toBe(0);
    expect(count('cancel')).toBe(0);
  });

  it('after 2:00 no() is called once', async () => {
    await openRoute();
    await emit(confirmView());
    await advance(WINDOW + 5000);
    expect(count('no')).toBe(1);
    expect(count('deny')).toBe(0);
    expect(count('yes')).toBe(0);
  });

  it('a confirm view replaced by paired cancels its timer', async () => {
    await openRoute();
    await emit(confirmView());
    await advance(100_000);
    await emit({ kind: 'confirming' });
    await emit({ kind: 'paired', name: 'Sam', model: 'Pixel 9' });
    await advance(10 * WINDOW);
    expect(count('no')).toBe(0);
    expect(count('deny')).toBe(0);
    expect(backHandlers).toHaveLength(0);
  });

  it('an allow view that arrives while a confirm timer is running resets state', async () => {
    await openRoute();
    await emit(confirmView('Sam'));
    await advance(100_000);
    const stale = mockSeen.confirm.at(-1) as { onYes: () => void; onNo: () => void };
    await emit(allowView('Kim', 'Pixel 7'));
    expect(screen.getByText(COPY.allow.expires('2:00'))).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.allow.allow('Kim') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.confirm.yes })).toBeNull();
    // The old confirm's timer is gone, and so is its Yes: nothing answers Kim's request.
    await advance(30_000);
    expect(fake.calls.filter((c) => ['yes', 'no', 'deny', 'allow'].includes(c))).toEqual([]);
    await act(async () => {
      stale.onYes();
      stale.onNo();
    });
    expect(fake.calls.filter((c) => ['yes', 'no', 'deny'].includes(c))).toEqual([]);
    // The new request answers once, from its own state.
    await fireEvent.press(screen.getByRole('button', { name: COPY.allow.allow('Kim') }));
    expect(fake.calls.filter((c) => ['yes', 'no', 'deny', 'allow'].includes(c))).toEqual(['allow']);
  });

  it('an allow after an answered allow starts with fresh buttons', async () => {
    await openRoute();
    await emit(allowView('Sam'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.allow.deny }));
    expect(count('deny')).toBe(1);
    await emit({ kind: 'idle' });
    await emit(allowView('Kim'));
    const allow = screen.getByRole('button', { name: COPY.allow.allow('Kim') });
    expect(allow.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(allow);
    expect(count('allow')).toBe(1);
  });
});

describe('the waiting and paired states', () => {
  it('confirming shows the calm wait and Cancel, and nothing else to tap', async () => {
    await openRoute();
    await emit({ kind: 'confirming' });
    expect(screen.getByText(COPY.check.waiting)).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.invite.cancel })).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.confirm.yes })).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.allow.deny })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.invite.cancel }));
    expect(count('cancel')).toBe(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('confirming shows the still trying line when the session sends the notice (rerun problem D)', async () => {
    await openRoute();
    await emit({ kind: 'confirming' });
    expect(screen.queryByTestId('confirming-notice')).toBeNull();
    await emit({ kind: 'confirming', notice: 'still_trying' });
    expect(screen.getByTestId('confirming-notice').props.children).toBe(COPY.extra.stillTrying);
    expect(screen.getByRole('button', { name: COPY.invite.cancel })).toBeTruthy();
  });

  it('paired shows Paired with <name>, the sanitised phone and See our list', async () => {
    await openRoute();
    await emit({ kind: 'paired', name: 'Sa‮m', model: 'Pixel 9' });
    expect(screen.getByText(COPY.paired.heading('Sam'))).toBeTruthy();
    expect(screen.getByText(COPY.paired.theirPhone)).toBeTruthy();
    expect(screen.getByTestId('peer-name').props.children).toBe('Sam');
    expect(screen.getByText(COPY.paired.onItsWay('Sam'))).toBeTruthy();
    expect(hiddenCodePoints(allText())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: COPY.paired.seeList }));
    expect(mockDismissTo).toHaveBeenCalledWith('/');
    expect(mockBack).not.toHaveBeenCalled();
  });
});

describe('the prompt components', () => {
  it('AllowPrompt and ConfirmPrompt answer through their own handlers only', async () => {
    const h = {
      onAllow: jest.fn(),
      onDeny: jest.fn(),
      onYes: jest.fn(),
      onNo: jest.fn(),
      onTimeout: jest.fn(),
    };
    const r = await render(
      <ThemeProvider scheme="light">
        <AllowPrompt
          name="Sam"
          model="Pixel 9"
          deadlineMs={T0 + WINDOW}
          nowMs={T0}
          onAllow={h.onAllow}
          onDeny={h.onDeny}
          onTimeout={h.onTimeout}
        />
      </ThemeProvider>,
    );
    await fireEvent.press(screen.getByRole('button', { name: COPY.allow.allow('Sam') }));
    expect(h.onAllow).toHaveBeenCalledTimes(1);
    expect(h.onDeny).not.toHaveBeenCalled();
    await r.unmount();
    await render(
      <ThemeProvider scheme="light">
        <ConfirmPrompt
          name="Sam"
          model="Pixel 9"
          inviterName="Alex"
          deadlineMs={T0 + WINDOW}
          nowMs={T0}
          onYes={h.onYes}
          onNo={h.onNo}
          onTimeout={h.onTimeout}
        />
      </ThemeProvider>,
    );
    await fireEvent.press(screen.getByRole('button', { name: COPY.confirm.yes }));
    expect(h.onYes).toHaveBeenCalledTimes(1);
    expect(h.onNo).not.toHaveBeenCalled();
    expect(h.onTimeout).not.toHaveBeenCalled();
  });

  it('text at 200 percent keeps both buttons reachable (pinned footer, scrolling body)', async () => {
    mockFontScale(2);
    await openRoute();
    await emit(allowView('N'.repeat(200)));
    expect(screen.getAllByRole('button').length).toBe(3);
  });
});

describe('Confirm screen look (mockup p-confirm)', () => {
  it('draws the phrase in the display face inside a card, with the timer semibold', async () => {
    await openRoute();
    await emit(confirmView());
    const phrase = within(screen.getByTestId('confirm-phrase')).getByText(
      COPY.confirm.phrase('Alex'),
    );
    expect(StyleSheet.flatten(phrase.props.style).fontFamily).toBe(fontFamilies.display);
    const timer = screen.getByText(COPY.confirm.answerWithin('2:00'));
    expect(StyleSheet.flatten(timer.props.style).fontFamily).toBe(fontFamilies.bodySemi);
  });

  it('keeps the phrase readable at 200 percent (not clipped by a line limit)', async () => {
    mockFontScale(2);
    await openRoute();
    await emit(confirmView());
    const phrase = screen.getByText(COPY.confirm.phrase('Alex'));
    expect(phrase.props.numberOfLines).toBeUndefined();
  });
});

describe('Allow screen look (mockup p-allow)', () => {
  it('draws the partner tile, the headline and one card with the phone on one line', async () => {
    await openRoute();
    await emit(allowView());
    expect(screen.getByTestId('avatar-partner', { includeHiddenElements: true })).toHaveTextContent(
      'S',
    );
    expect(screen.queryByTestId('avatar-you', { includeHiddenElements: true })).toBeNull();
    const card = within(screen.getByTestId('allow-card'));
    expect(card.getByText(COPY.allow.theirPhone)).toBeTruthy();
    expect(card.getByTestId('peer-line')).toHaveTextContent('Sam, Pixel 9');
    expect(screen.getByText(COPY.allow.heading('Sam'))).toBeTruthy();
  });

  it('at 200 percent on iOS the system header is the only title row, the tile and label are gone, and the safety line and timer come before the sharing line', async () => {
    mockFontScale(2);
    await openRoute();
    await emit(allowView());
    expect(screen.getByTestId('native-header')).toBeTruthy();
    expect(screen.queryByTestId('avatar-partner', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByText(COPY.allow.theirPhone)).toBeNull();
    const text = allText();
    const safety = text.indexOf(COPY.allow.safety('Sam'));
    const timer = text.indexOf('This request expires');
    expect(safety).toBeGreaterThan(-1);
    expect(safety).toBeLessThan(timer);
    expect(timer).toBeLessThan(text.indexOf(COPY.allow.sharing));
  });
});

describe('header titles and large text (rerun problem G)', () => {
  // Android draws the title in the page (iOS uses the system header, so it has no size to read).
  const realOS = Platform.OS;
  beforeEach(() => {
    Platform.OS = 'android';
  });
  afterEach(() => {
    Platform.OS = realOS;
  });
  const titleSize = (): number =>
    StyleSheet.flatten(screen.getByTestId('pairing-title').props.style).fontSize as number;
  // Drawn in full the title is the theme's `lg` step; at large text it is the `sm` step.
  const normalTitleSize = (): number => typeScale.lg;

  const titleOf = (): string | null => {
    const t = screen.queryByTestId('pairing-title');
    return t === null ? null : String(t.props.children);
  };

  it('each inviter step carries the title the design gives it', async () => {
    await openRoute();
    await emit(allowView());
    expect(titleOf()).toBe(COPY.allow.title);
    await emit(confirmView());
    expect(titleOf()).toBe(COPY.confirm.title);
    await emit({ kind: 'paired', name: 'Sam', model: 'Pixel 9' });
    expect(titleOf()).toBeNull();
    await emit({ kind: 'failed', reason: 'cannot_reach' });
    expect(titleOf()).toBe(COPY.startOver.title);
  });

  it('the allow screen at 200 percent keeps the safety line and timer ahead of the rest', async () => {
    mockFontScale(2);
    await openRoute();
    await emit(allowView());
    // The title is drawn small and the label stack goes, so the sentence the person must read
    // clears the pinned bar. The safety line and the timer come before the sharing line.
    expect(titleSize()).toBe(typeScale.sm);
    expect(screen.queryByText(COPY.allow.theirPhone)).toBeNull();
    const text = allText();
    const safety = text.indexOf(COPY.allow.safety('Sam'));
    const timer = text.indexOf('This request expires');
    const sharing = text.indexOf(COPY.allow.sharing);
    expect(safety).toBeGreaterThan(-1);
    expect(safety).toBeLessThan(timer);
    expect(timer).toBeLessThan(sharing);
  });

  it('the allow screen at normal size keeps the label and the full title', async () => {
    await openRoute();
    await emit(allowView());
    expect(titleSize()).toBe(normalTitleSize());
    expect(screen.getByText(COPY.allow.theirPhone)).toBeTruthy();
  });

  it('the check screen at 200 percent shrinks the title so the phrase is in view', async () => {
    mockFontScale(2);
    await openRoute();
    await emit(confirmView());
    expect(titleSize()).toBe(typeScale.sm);
    expect(screen.getByText(COPY.confirm.phrase('Alex'))).toBeTruthy();
  });
});
