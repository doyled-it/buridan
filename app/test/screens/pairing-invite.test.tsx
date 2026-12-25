// The inviter's route (Task 18): the code, its countdown, the veil, the app going inactive, Cancel and
// close, the notices, and the ran-out notice after Don't allow, No or a timeout. The Allow and Yes/No
// prompts are Task 19; here a stub stands in for them and reports `onAnswered` through the seam.

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, StyleSheet } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { QR_LEN } from '@buridan/core';
import Invite from '../../src/app/pair/invite';
import { COPY } from '../../src/pairing/copy';
import { fontFamilies } from '../../src/theme/fonts';
import { PairingProvider } from '../../src/pairing/pairing-port';
import { QrHolder, qrPath, qrToText } from '../../src/pairing/qr-render';
import type { PairingView } from '../../src/runtime/pairing-session';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakePairing, type FakePairing } from '../support/fake-pairing';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockSetParams = jest.fn();
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: mockBack,
    push: mockPush,
    replace: mockReplace,
    setParams: mockSetParams,
  }),
  useLocalSearchParams: () => mockParams.current,
}));

// The Task 19 seam: a stub that lets a test answer the prompt the way the real components will.
jest.mock('../../src/pairing/components/InvitePrompts', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    InvitePrompts: (p: { onAnswered: (a: 'deny' | 'no' | 'timeout') => void }) =>
      R.createElement(
        RN.View,
        { testID: 'prompt-stub' },
        (['deny', 'no', 'timeout'] as const).map((a) =>
          R.createElement(
            RN.Pressable,
            { key: a, testID: `stub-${a}`, onPress: () => p.onAnswered(a) },
            R.createElement(RN.Text, null, a),
          ),
        ),
      ),
  };
});

const T0 = 1_800_000_000_000;
const ANY = { includeHiddenElements: true } as const;

let fake: FakePairing;
let handlers: ((s: AppStateStatus) => void)[] = [];
let appState: AppStateStatus = 'active';

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  mockFontScale(1);
  mockParams.current = {};
  fake = createFakePairing();
  handlers = [];
  appState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    h: (s: AppStateStatus) => void,
  ) => {
    handlers.push(h);
    return {
      remove: () => {
        handlers = handlers.filter((x) => x !== h);
      },
    };
  }) as unknown as typeof AppState.addEventListener);
  Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true });
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  restoreFontScale();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const wrap = (): ReactElement => (
  <ThemeProvider scheme="light">
    <PairingProvider port={fake}>
      <Invite />
    </PairingProvider>
  </ThemeProvider>
);

function qrBytes(seed: number): Uint8Array {
  return Uint8Array.from({ length: QR_LEN }, (_, i) => (i * 7 + seed * 31 + 3) & 0xff);
}

function qrView(
  seed: number,
  expiresInMs = 120000,
  notice?: 'join_attempt_failed' | 'connection_problem',
): PairingView {
  const v: PairingView = {
    kind: 'qr',
    qr: qrBytes(seed),
    expiresAtMs: BigInt(Date.now() + expiresInMs),
  };
  if (notice !== undefined) v.notice = notice;
  return v;
}

function pathFor(seed: number): string {
  const holder = new QrHolder();
  holder.set(qrBytes(seed));
  const m = holder.matrix();
  if (m === null) throw new Error('no matrix');
  return qrPath(m);
}

const paths = (): ReturnType<typeof screen.queryAllByTestId> =>
  screen.queryAllByTestId('qr-path', ANY);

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

async function setApp(s: AppStateStatus): Promise<void> {
  appState = s;
  await act(async () => {
    for (const h of [...handlers]) h(s);
  });
}

const count = (name: string): number => fake.calls.filter((c) => c === name).length;

/** testIDs in tree order, to check what sits above what. */
function order(): string[] {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n === null || typeof n !== 'object') return;
    const node = n as { props?: Record<string, unknown>; children?: unknown };
    const id = node.props?.testID;
    if (typeof id === 'string') out.push(id);
    walk(node.children);
  };
  walk(screen.toJSON());
  return out;
}

describe('invite route', () => {
  it('starts inviting on mount and shows a starting state before the first view', async () => {
    await render(wrap());
    expect(count('startInviting')).toBe(1);
    expect(screen.getByText(COPY.extra.starting)).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.invite.cancel })).toBeTruthy();
    expect(screen.queryByTestId('qr-tile')).toBeNull();
  });

  it('shows the tile and Expires in 2:00 for a qr view', async () => {
    await render(wrap());
    await emit(qrView(1));
    expect(screen.getByTestId('qr-tile')).toBeTruthy();
    expect(paths()).toHaveLength(1);
    expect(paths()[0]?.props.d).toBe(pathFor(1));
    expect(screen.getByText('Expires in 2:00')).toBeTruthy();
    expect(screen.getByLabelText(COPY.invite.qrLabel)).toBeTruthy();
    expect(screen.getByText(COPY.extra.askToScan)).toBeTruthy();
    expect(screen.getByText(COPY.extra.onTheirPhone)).toBeTruthy();
    await advance(12000);
    expect(screen.getByText('Expires in 1:48')).toBeTruthy();
  });

  it('draws the expiry line semibold, as the mockup does', async () => {
    await render(wrap());
    await emit(qrView(1));
    const style = StyleSheet.flatten(screen.getByText('Expires in 2:00').props.style);
    expect(style.fontFamily).toBe(fontFamilies.bodySemi);
  });

  it('speaks the start and 30 second moments with the invite wording', async () => {
    await render(wrap());
    await emit(qrView(1));
    const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
    expect(announce).toHaveBeenCalledWith(COPY.invite.expiresAnnounceStart);
    await advance(91000);
    expect(announce).toHaveBeenCalledWith(COPY.extra.expiresAnnounce30);
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('at expiry the tile is veiled and the primary action is Show a new code', async () => {
    await render(wrap());
    await emit(qrView(1));
    await emit({ kind: 'expired' });
    expect(screen.getByTestId('qr-veil')).toBeTruthy();
    expect(paths()).toHaveLength(0);
    expect(screen.getByRole('button', { name: COPY.invite.showNewCode })).toBeTruthy();
  });

  it('veils the tile by its own clock when the session is late with the expired view', async () => {
    await render(wrap());
    await emit(qrView(1, 5000));
    expect(paths()).toHaveLength(1);
    await advance(6000);
    expect(paths()).toHaveLength(0);
    expect(screen.getByTestId('qr-veil')).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.invite.showNewCode })).toBeTruthy();
  });

  it('shows the new code when a fresh qr follows the veil', async () => {
    await render(wrap());
    await emit(qrView(1));
    await emit({ kind: 'expired' });
    await emit(qrView(2));
    expect(screen.queryByTestId('qr-veil')).toBeNull();
    expect(paths()[0]?.props.d).toBe(pathFor(2));
    expect(screen.getByText('Expires in 2:00')).toBeTruthy();
  });

  it('the QR is gone from the tree after the app goes inactive and back with no flash of the old code', async () => {
    await render(wrap());
    await emit(qrView(1));
    expect(paths()).toHaveLength(1);

    await setApp('inactive');
    expect(paths()).toHaveLength(0);
    expect(screen.queryByText(/^Expires in/)).toBeNull();
    // The session has not shown anything yet; the old view is still the qr one, and still no code.
    await setApp('active');
    expect(paths()).toHaveLength(0);
    // Back in the foreground the session shows a new code: that one is drawn, not the old one.
    await emit(qrView(2));
    expect(paths()).toHaveLength(1);
    expect(paths()[0]?.props.d).toBe(pathFor(2));
    expect(paths()[0]?.props.d).not.toBe(pathFor(1));
  });

  it('draws no path in any commit once the app is inactive', async () => {
    const { Profiler } = jest.requireActual<typeof import('react')>('react');
    const samples: number[] = [];
    let watching = false;
    await render(
      <Profiler
        id="invite"
        onRender={() => {
          if (watching) samples.push(paths().length);
        }}
      >
        {wrap()}
      </Profiler>,
    );
    await emit(qrView(1));
    expect(paths()).toHaveLength(1);
    watching = true;
    await setApp('background');
    await emit({ kind: 'expired' });
    await setApp('active');
    await emit(qrView(3));
    // The last commit shows the new code; every earlier one shows none.
    expect(samples.length).toBeGreaterThan(0);
    const last = samples.length - 1;
    expect(samples.slice(0, last).every((n) => n === 0)).toBe(true);
    expect(paths()[0]?.props.d).toBe(pathFor(3));
  });

  it('while the app is not active the tile is blank and has no countdown or accessible label', async () => {
    await render(wrap());
    await emit(qrView(1));
    await setApp('inactive');
    expect(screen.queryByTestId('countdown')).toBeNull();
    expect(screen.queryByLabelText(COPY.invite.qrLabel)).toBeNull();
    expect(screen.getByTestId('qr-tile', ANY)).toBeTruthy();
  });

  it('Cancel and close call cancel exactly once', async () => {
    const first = await render(wrap());
    await emit(qrView(1));
    await fireEvent.press(screen.getByRole('button', { name: COPY.invite.cancel }));
    expect(count('cancel')).toBe(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.unmount();
    });
    expect(count('cancel')).toBe(1);

    fake = createFakePairing();
    mockBack.mockClear();
    await render(wrap());
    await emit(qrView(1));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.close }));
    expect(count('cancel')).toBe(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('unmount calls cancel', async () => {
    const r = await render(wrap());
    await emit(qrView(1));
    expect(count('cancel')).toBe(0);
    await act(async () => {
      r.unmount();
    });
    expect(count('cancel')).toBe(1);
  });

  it('the route params are empty', async () => {
    const bytes = qrBytes(1);
    await render(wrap());
    await emit({ kind: 'qr', qr: bytes, expiresAtMs: BigInt(Date.now() + 120000) });
    expect(mockParams.current).toEqual({});
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockSetParams).not.toHaveBeenCalled();
    // The text of the code is nowhere in the rendered tree either.
    expect(JSON.stringify(screen.toJSON())).not.toContain(qrToText(bytes));
  });

  it('a connection_problem notice shows No connection. Both phones need to be online. with Try again', async () => {
    await render(wrap());
    await emit(qrView(1, 120000, 'connection_problem'));
    expect(screen.getByText('No connection. Both phones need to be online.')).toBeTruthy();
    const before = count('startInviting');
    await fireEvent.press(screen.getByRole('button', { name: COPY.pairingNotices.tryAgain }));
    expect(count('startInviting')).toBe(before + 1);
  });

  it('a join_attempt_failed notice shows exactly the sentence above a still-live tile and the countdown keeps running', async () => {
    await render(wrap());
    await emit(qrView(1, 120000, 'join_attempt_failed'));
    const sentence =
      'Someone tried to join and it did not work. Nothing was shared. Your code still works.';
    expect(screen.getByText(sentence)).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.pairingNotices.tryAgain })).toBeNull();
    const ids = order();
    expect(ids.indexOf('invite-notice')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('invite-notice')).toBeLessThan(ids.indexOf('qr-tile'));
    expect(paths()).toHaveLength(1);
    expect(screen.getByText('Expires in 2:00')).toBeTruthy();
    await advance(10000);
    expect(screen.getByText('Expires in 1:50')).toBeTruthy();
    expect(paths()).toHaveLength(1);
  });

  it('a notice is announced politely and does not take focus', async () => {
    await render(wrap());
    await emit(qrView(1, 120000, 'join_attempt_failed'));
    expect(screen.getByTestId('invite-notice').props.accessibilityLiveRegion).toBe('polite');
  });

  it.each([
    ['deny', { kind: 'allow', name: 'Sam', model: 'Pixel 8' } as PairingView, 'deny'],
    ['no', { kind: 'confirm', name: 'Sam', model: 'Pixel 8' } as PairingView, 'no'],
    ['timeout', { kind: 'allow', name: 'Sam', model: 'Pixel 8' } as PairingView, 'deny'],
    ['timeout', { kind: 'confirm', name: 'Sam', model: 'Pixel 8' } as PairingView, 'no'],
  ])(
    'after %s a prompt swaps the view to a fresh qr, the ran-out notice shows above the new tile and the tile is the new code',
    async (answer, prompt, method) => {
      await render(wrap());
      await emit(qrView(1));
      await emit(prompt);
      expect(screen.getByTestId('prompt-stub')).toBeTruthy();
      expect(paths()).toHaveLength(0);
      await fireEvent.press(screen.getByTestId(`stub-${answer}`));
      expect(count(method)).toBe(1);
      await emit(qrView(2));
      expect(screen.getByText(COPY.invite.didNotFinish)).toBeTruthy();
      expect(screen.getByTestId('ran-out-notice').props.accessibilityLiveRegion).toBe('polite');
      const ids = order();
      expect(ids.indexOf('ran-out-notice')).toBeLessThan(ids.indexOf('qr-tile'));
      expect(paths()[0]?.props.d).toBe(pathFor(2));
    },
  );

  it('answers the prompt only once however many times it is reported', async () => {
    await render(wrap());
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 8' });
    await fireEvent.press(screen.getByTestId('stub-deny'));
    await fireEvent.press(screen.getByTestId('stub-timeout'));
    expect(count('deny')).toBe(1);
    expect(count('no')).toBe(0);
  });

  it('answers a prompt that outlived its window on the next tick', async () => {
    await render(wrap());
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 8' });
    await advance(119000);
    expect(count('deny')).toBe(0);
    await advance(2000);
    expect(count('deny')).toBe(1);
    await advance(5000);
    expect(count('deny')).toBe(1);
    await emit(qrView(2));
    expect(screen.getByText(COPY.invite.didNotFinish)).toBeTruthy();
  });

  it('the ran-out notice clears when dismissed and when the next prompt opens', async () => {
    await render(wrap());
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 8' });
    await fireEvent.press(screen.getByTestId('stub-deny'));
    await emit(qrView(2));
    expect(screen.getByText(COPY.invite.didNotFinish)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.dismiss }));
    expect(screen.queryByText(COPY.invite.didNotFinish)).toBeNull();

    // Again, and this time the next prompt opening clears it.
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 8' });
    await fireEvent.press(screen.getByTestId('stub-deny'));
    await emit(qrView(3));
    expect(screen.getByText(COPY.invite.didNotFinish)).toBeTruthy();
    await emit({ kind: 'allow', name: 'Alex', model: 'Pixel 7' });
    await emit(qrView(4));
    expect(screen.queryByText(COPY.invite.didNotFinish)).toBeNull();
  });

  it('the ran-out notice is gone after Cancel', async () => {
    await render(wrap());
    await emit({ kind: 'confirm', name: 'Sam', model: 'Pixel 8' });
    await fireEvent.press(screen.getByTestId('stub-no'));
    await emit(qrView(2));
    expect(screen.getByText(COPY.invite.didNotFinish)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: COPY.invite.cancel }));
    expect(screen.queryByText(COPY.invite.didNotFinish)).toBeNull();
  });

  it('not_available shows Pairing is not available in this build and no tile', async () => {
    await render(wrap());
    await emit({
      kind: 'failed',
      reason: 'not_available',
      text: 'Pairing is not available in this build',
    });
    expect(screen.getByText('Pairing is not available in this build')).toBeTruthy();
    expect(screen.queryByTestId('qr-tile', ANY)).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.startOver.startOver })).toBeNull();
    expect(screen.getByRole('button', { name: COPY.extra.close })).toBeTruthy();
  });

  it('a failed attempt shows the start over state, and Start over asks for a new invite', async () => {
    await render(wrap());
    await emit({ kind: 'failed', reason: 'pairing_did_not_finish' });
    expect(screen.getByText(COPY.startOver.heading)).toBeTruthy();
    expect(screen.getByText(COPY.startOver.body)).toBeTruthy();
    expect(screen.queryByText(COPY.startOver.byInviter.pairing_did_not_finish)).toBeNull();
    expect(screen.getByTestId('startover-icon-tile')).toBeTruthy();
    expect(screen.queryByTestId('qr-tile', ANY)).toBeNull();
    const before = count('startInviting');
    await fireEvent.press(screen.getByRole('button', { name: COPY.startOver.startOver }));
    expect(count('startInviting')).toBe(before + 1);
    expect(screen.getByRole('button', { name: COPY.startOver.cancel })).toBeTruthy();
  });

  it('a code that could not be made says why and offers Start over (rerun problem F)', async () => {
    await render(wrap());
    await emit({ kind: 'failed', reason: 'cannot_reach' });
    expect(screen.getByText(COPY.extra.cannotReachServer)).toBeTruthy();
    expect(screen.queryByTestId('qr-tile', ANY)).toBeNull();
    const before = count('startInviting');
    await fireEvent.press(screen.getByRole('button', { name: COPY.startOver.startOver }));
    expect(count('startInviting')).toBe(before + 1);

    await emit({ kind: 'failed', reason: 'rate_limited', retryAfterMs: 600_000 });
    expect(screen.getByText(COPY.extra.createRateLimited(600_000))).toBeTruthy();
  });

  it('at font scale 2 the headline is hidden and the tile and Cancel remain', async () => {
    mockFontScale(2);
    await render(wrap());
    await emit(qrView(1));
    expect(screen.queryByText(COPY.extra.askToScan)).toBeNull();
    expect(screen.queryByText(COPY.extra.onTheirPhone)).toBeNull();
    expect(screen.getByTestId('qr-tile')).toBeTruthy();
    expect(screen.getByText('Expires in 2:00')).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.invite.cancel })).toBeTruthy();
  });

  it('a double tap on Show a new code calls startInviting once', async () => {
    await render(wrap());
    await emit(qrView(1));
    await emit({ kind: 'expired' });
    const before = count('startInviting');
    const button = screen.getByRole('button', { name: COPY.invite.showNewCode });
    await fireEvent.press(button);
    await fireEvent.press(screen.getByRole('button', { name: COPY.invite.showNewCode }));
    expect(count('startInviting')).toBe(before + 1);
    // The button comes back if nothing follows.
    await advance(5000);
    await fireEvent.press(screen.getByRole('button', { name: COPY.invite.showNewCode }));
    expect(count('startInviting')).toBe(before + 2);
  });

  it('hands the prompt states to the prompts, which draw their own frame and actions', async () => {
    await render(wrap());
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 8' });
    expect(screen.getByTestId('prompt-stub')).toBeTruthy();
    expect(screen.queryByTestId('qr-tile', ANY)).toBeNull();
    // The route adds no Cancel of its own here: Allow and Don't allow (Task 19) are the actions.
    expect(screen.queryByRole('button', { name: COPY.invite.cancel })).toBeNull();
  });

  it('after a prompt the holder never carries the old code back', async () => {
    await render(wrap());
    await emit(qrView(1));
    await emit({ kind: 'allow', name: 'Sam', model: 'Pixel 8' });
    expect(paths()).toHaveLength(0);
    await emit(qrView(2));
    expect(paths()[0]?.props.d).toBe(pathFor(2));
  });
});
