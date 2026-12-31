// The joiner's states after a scan (Task 22): waiting, check, paired and start over, through the real
// join route and a hand-driven pairing port. The inviter's failed wording is checked on the invite route.

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, Alert, AppState, StyleSheet } from 'react-native';
import type { AlertButton } from 'react-native';
import Invite from '../../src/app/pair/invite';
import Join from '../../src/app/pair/join';
import { adaptSession, IdeasSessionProvider } from '../../src/ideas/session';
import { COPY } from '../../src/pairing/copy';
import { failureText } from '../../src/pairing/notice-map';
import { PairingProvider } from '../../src/pairing/pairing-port';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import type { PairingFailure, PairingView } from '../../src/runtime/pairing-session';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakePairing, type FakePairing } from '../support/fake-pairing';
import { createFakeSession, modelWith, type FakeSession } from '../support/fake-session';
import { listIdeas } from '@buridan/core';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

// The module object itself (an `import *` namespace is a copy, so a spy on it would never be called).
const RN = jest.requireActual<typeof import('react-native')>('react-native');

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    CameraView: () => React.createElement(View, { testID: 'camera-view' }),
    useCameraPermissions: () => [
      { status: 'granted', granted: true, canAskAgain: true, expires: 'never' },
      jest.fn(() => Promise.resolve(null)),
      jest.fn(),
    ],
  };
});

const mockBack = jest.fn();
const mockDismissTo = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: mockBack,
    dismissTo: mockDismissTo,
    replace: jest.fn(),
    push: jest.fn(),
    setParams: jest.fn(),
  }),
  useLocalSearchParams: () => ({}),
}));

let fake: FakePairing;
let app: FakeSession;
let focusSpy: jest.SpyInstance;
let announceSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  fake = createFakePairing();
  app = createFakeSession();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({
    remove: () => undefined,
  })) as unknown as typeof AppState.addEventListener);
  const ids = new Map<string, number>();
  jest.spyOn(RN, 'findNodeHandle').mockImplementation(((ref: unknown) => {
    const tid = (ref as { props?: { testID?: string } } | null)?.props?.testID;
    if (typeof tid !== 'string') return undefined;
    if (!ids.has(tid)) ids.set(tid, ids.size + 1);
    return ids.get(tid);
  }) as unknown as typeof RN.findNodeHandle);
  focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
  announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

const handleOf = (id: string): number | undefined =>
  RN.findNodeHandle({ props: { testID: id } } as never) ?? undefined;

function ideas(n: number): void {
  if (n === 0) return;
  app.loadSaved((w) =>
    Array.from({ length: n }, (_, i) => w.ideaCreate(1000 + i, 'eat', { name: `Idea ${i}` })),
  );
}

async function open(route: ReactElement = <Join />): Promise<void> {
  await render(
    <IdeasSessionProvider session={adaptSession(app)}>
      <UsProvider session={adaptUs(app)}>
        <ThemeProvider scheme="light">
          <ToastHost>
            <PairingProvider port={fake}>{route}</PairingProvider>
          </ToastHost>
        </ThemeProvider>
      </UsProvider>
    </IdeasSessionProvider>,
  );
}

async function emit(view: PairingView): Promise<void> {
  await act(async () => {
    fake.emit(view);
  });
}

const count = (name: string): number => fake.calls.filter((c) => c === name).length;
/** Taps the node twice before React re-renders, as a double tap does. */
async function doubleTap(node: { props: { onClick?: unknown } }): Promise<void> {
  const onClick = node.props.onClick as (e: unknown) => void;
  await act(async () => {
    onClick({ stopPropagation: () => undefined, nativeEvent: {} });
    onClick({ stopPropagation: () => undefined, nativeEvent: {} });
  });
}
const press = async (name: string): Promise<void> => {
  await fireEvent.press(screen.getByRole('button', { name }));
};

const REASONS: PairingFailure[] = [
  'bad_qr',
  'relay_refused',
  'aborted',
  'expired',
  'welcome_rejected',
  'welcome_timeout',
  'gave_up',
  'restart',
];

describe('waiting', () => {
  it('shows the calm waiting state, takes focus on its heading and Cancel gives up once', async () => {
    await open();
    await emit({ kind: 'waiting' });
    expect(screen.getByText(COPY.check.waiting)).toBeTruthy();
    expect(screen.getByTestId('waiting-buri')).toBeTruthy();
    expect(focusSpy).toHaveBeenCalledWith(handleOf('waiting-heading'));
    expect(screen.queryByText(COPY.paired.seeList)).toBeNull();
    const cancel = screen.getByRole('button', { name: COPY.check.cancel });
    await doubleTap(cancel);
    await act(async () => undefined);
    expect(count('giveUp')).toBe(1);
  });
});

describe('check', () => {
  it('check shows the exact sentence and no See our list', async () => {
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    expect(screen.getByText('Paired with Alex.')).toBeTruthy();
    expect(screen.getByText('Alex still has to confirm.')).toBeTruthy();
    expect(screen.getByText(/Keep it open\./)).toBeTruthy();
    expect(screen.queryByText(COPY.paired.seeList)).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.paired.seeList })).toBeNull();
    expect(focusSpy).toHaveBeenCalledWith(handleOf('check-heading'));
    expect(announceSpy).toHaveBeenCalledWith('Alex still has to confirm.');
  });

  it('draws the pair above the headline, the card and the nothing-shared line (mockup p-check)', async () => {
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    const any = { includeHiddenElements: true } as const;
    expect(screen.getByTestId('avatar-you', any)).toHaveTextContent('S');
    expect(screen.getByTestId('avatar-partner', any)).toHaveTextContent('A');
    expect(screen.getByTestId('pair-avatars', any).props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByText('Paired with Alex.')).toBeTruthy();
    const card = within(screen.getByTestId('check-card'));
    expect(card.getByText('Alex still has to confirm.')).toBeTruthy();
    expect(card.getByText(COPY.extra.checkWillLook('Alex'))).toBeTruthy();
    expect(screen.getByText(COPY.extra.checkNothingShared('Alex'))).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.check.cancel })).toBeTruthy();
    const body = StyleSheet.flatten(screen.getByTestId('check-body').props.style);
    expect(body.justifyContent).toBe('center');
  });

  it('drops the pair at 200 percent text and keeps the headline and the card', async () => {
    mockFontScale(2);
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    expect(screen.queryByTestId('pair-avatars', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByText('Paired with Alex.')).toBeTruthy();
    expect(screen.getByText('Alex still has to confirm.')).toBeTruthy();
  });

  it('shows the inviter name sanitised', async () => {
    await open();
    await emit({ kind: 'check', inviterName: 'Al‮ex\u0007' });
    expect(screen.getByText('Paired with Alex.')).toBeTruthy();
    expect(screen.queryByText(/‮/)).toBeNull();
  });

  it('Cancel on waiting and check calls giveUp once', async () => {
    await open();
    await emit({ kind: 'waiting' });
    await doubleTap(screen.getByRole('button', { name: COPY.check.cancel }));
    expect(count('giveUp')).toBe(1);
    // The same attempt moved on to the check state: its own Cancel works once too.
    await emit({ kind: 'check', inviterName: 'Alex' });
    await doubleTap(screen.getByRole('button', { name: COPY.check.cancel }));
    expect(count('giveUp')).toBe(2);
  });

  it('Cancel on check alone calls giveUp once', async () => {
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    const cancel = screen.getByRole('button', { name: COPY.check.cancel });
    await doubleTap(cancel);
    await act(async () => undefined);
    expect(count('giveUp')).toBe(1);
  });
});

describe('start over', () => {
  it.each(REASONS)('%s shows its sentence and a single primary action', async (reason) => {
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    await emit({ kind: 'failed', reason });
    const { primary } = failureText(reason, 'Alex', undefined, 'joiner');
    expect(screen.getByText(primary)).toBeTruthy();
    const buttons = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string);
    expect(buttons.filter((n) => n === COPY.startOver.startOver)).toHaveLength(1);
    expect(buttons.filter((n) => n !== COPY.startOver.startOver)).toEqual([
      COPY.extra.close,
      COPY.startOver.cancel,
    ]);
    expect(screen.getByText(COPY.startOver.heading)).toBeTruthy();
    expect(screen.getByTestId('startover-icon-tile')).toBeTruthy();
    expect(focusSpy).toHaveBeenCalledWith(handleOf('startover-message'));
  });

  it('Cancel does what Close does and the generic reason does not double the headline', async () => {
    await open();
    await emit({ kind: 'failed', reason: 'second_party_alarm' });
    expect(screen.getByText(COPY.startOver.body)).toBeTruthy();
    expect(screen.queryByText(/Pairing did not finish\. Nothing/)).toBeNull();
    await press(COPY.startOver.cancel);
    expect(mockBack).toHaveBeenCalled();
  });

  it('the joiner reasons read as the design table says', async () => {
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    await emit({ kind: 'failed', reason: 'expired' });
    expect(screen.getByText('That code ran out. Ask Alex to show a new one.')).toBeTruthy();
  });

  it('welcome_rejected hides the code behind Details and the main sentence is generic', async () => {
    await open();
    await emit({ kind: 'check', inviterName: 'Alex' });
    await emit({ kind: 'failed', reason: 'welcome_rejected', welcomeCode: 'inviter_fp' });
    expect(
      screen.getByText(
        "Something did not check out, so nothing was shared. Start over, and make sure you scan the code on Alex's phone.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/inviter_fp/)).toBeNull();
    const details = screen.getByRole('button', { name: COPY.startOver.details });
    expect(details.props.accessibilityState).toMatchObject({ expanded: false });
    await fireEvent.press(details);
    expect(screen.getByText('inviter_fp')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: COPY.startOver.details }).props.accessibilityState,
    ).toMatchObject({ expanded: true });
  });

  it('other reasons show no Details line', async () => {
    await open();
    await emit({ kind: 'failed', reason: 'gave_up', welcomeCode: 'decrypt' });
    expect(screen.queryByText(COPY.startOver.details)).toBeNull();
    expect(screen.queryByText(/decrypt/)).toBeNull();
    await emit({ kind: 'failed', reason: 'welcome_rejected' });
    expect(screen.queryByText(COPY.startOver.details)).toBeNull();
  });

  it('a failed view with no name known uses the stand-in, never a blank name', async () => {
    await open();
    await emit({ kind: 'failed', reason: 'bad_qr' });
    expect(screen.getByText(failureText('bad_qr', null, undefined, 'joiner').primary)).toBeTruthy();
  });

  it('not_available shows its sentence and no Start over', async () => {
    await open();
    await emit({ kind: 'failed', reason: 'not_available' });
    expect(screen.getByText(COPY.startOver.byInviter.not_available)).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.startOver.startOver })).toBeNull();
  });

  it('Start over returns to the prescan or scan step and resets the gate', async () => {
    ideas(23);
    await open();
    await press(COPY.prescan.scan);
    await emit({ kind: 'failed', reason: 'gave_up' });
    const startOver = screen.getByRole('button', { name: COPY.startOver.startOver });
    await doubleTap(startOver);
    expect(count('cancel')).toBe(1);
    expect(count('startJoining')).toBe(0);
    // The prescan is back (the gate was reset), not the camera.
    expect(screen.getByText(COPY.prescan.lead(23))).toBeTruthy();
    expect(screen.queryByTestId('camera-view')).toBeNull();
    // And a new attempt can follow: pass the prescan, the scanner is there again.
    await press(COPY.prescan.scan);
    expect(screen.getByTestId('camera-view')).toBeTruthy();
  });

  it('Start over with no ideas goes straight to the scanner', async () => {
    await open();
    await emit({ kind: 'failed', reason: 'expired' });
    await press(COPY.startOver.startOver);
    expect(count('cancel')).toBe(1);
    expect(screen.getByTestId('camera-view')).toBeTruthy();
    expect(screen.queryByText(COPY.startOver.startOver)).toBeNull();
  });

  it('a second failure after a start over shows again', async () => {
    await open();
    await emit({ kind: 'failed', reason: 'expired' });
    await press(COPY.startOver.startOver);
    await emit({ kind: 'failed', reason: 'gave_up' });
    expect(
      screen.getByText(failureText('gave_up', null, undefined, 'joiner').primary),
    ).toBeTruthy();
    await press(COPY.startOver.startOver);
    expect(screen.getByTestId('camera-view')).toBeTruthy();
  });
});

describe('paired', () => {
  it('paired shows no model when it is null', async () => {
    await open();
    await emit({ kind: 'paired', name: 'Alex', model: null });
    expect(screen.getByText('Paired with Alex.')).toBeTruthy();
    expect(screen.getByTestId('peer-card')).toBeTruthy();
    expect(screen.getByTestId('peer-name')).toHaveTextContent('Alex');
    expect(screen.queryByTestId('peer-model')).toBeNull();
    expect(screen.getByText(COPY.extra.onItsWayJoiner('Alex'))).toBeTruthy();
    expect(screen.getByText(COPY.extra.notThisPhone)).toBeTruthy();
    expect(focusSpy).toHaveBeenCalledWith(handleOf('paired-heading'));
    expect(announceSpy).toHaveBeenCalledWith(COPY.extra.onItsWayJoiner('Alex'));
  });

  it('shows the model when one is known', async () => {
    await open();
    await emit({ kind: 'paired', name: 'Alex', model: 'Pixel 9' });
    expect(screen.getByTestId('peer-model')).toHaveTextContent('Pixel 9');
  });

  it('sanitises a hostile name', async () => {
    await open();
    await emit({ kind: 'paired', name: 'Al‮ex\u0007', model: null });
    expect(screen.getByText('Paired with Alex.')).toBeTruthy();
  });

  it('See our list opens the Ideas tab', async () => {
    await open();
    await emit({ kind: 'paired', name: 'Alex', model: null });
    const see = screen.getByRole('button', { name: COPY.paired.seeList });
    await doubleTap(see);
    expect(mockDismissTo).toHaveBeenCalledTimes(1);
    expect(mockDismissTo).toHaveBeenCalledWith('/');
  });
});

describe('the inviter', () => {
  it('a failed view for the inviter shows aborted wording, not a joiner reason', async () => {
    await open(<Invite />);
    await emit({ kind: 'failed', reason: 'aborted' });
    expect(screen.getByText(COPY.extra.inviterAborted)).toBeTruthy();
    expect(screen.queryByText(/stopped the pairing/)).toBeNull();
    expect(screen.getByRole('button', { name: COPY.startOver.startOver })).toBeTruthy();
  });

  it('keeps its Details-free start over for welcome_rejected', async () => {
    await open(<Invite />);
    await emit({ kind: 'failed', reason: 'welcome_rejected', welcomeCode: 'decrypt' });
    expect(screen.queryByText(COPY.startOver.details)).toBeNull();
    expect(screen.queryByText(/decrypt/)).toBeNull();
  });
});

describe('Not this phone? Start over (rerun problem G1)', () => {
  const asked = (): AlertButton[] => {
    const spy = Alert.alert as unknown as jest.Mock;
    return spy.mock.calls.at(-1)?.[2] as AlertButton[];
  };
  const names = (): string[] =>
    listIdeas(app.model())
      .map((i) => String(i.fields['name']))
      .sort();

  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    app = createFakeSession();
  });
  // The app is paired by the time the paired view shows, but the route opens before the join.
  const goPaired = async (view: PairingView): Promise<void> => {
    await emit(view);
    await act(async () => {
      app.setMode('paired');
    });
  };

  it('asks first and does nothing on Cancel', async () => {
    await open();
    await goPaired({ kind: 'paired', name: 'Alex', model: null });
    await press(COPY.extra.notThisPhone);
    const call = (Alert.alert as unknown as jest.Mock).mock.calls[0] as unknown[];
    expect(call[0]).toBe(COPY.extra.startOverPaired.title);
    expect(call[1]).toBe(COPY.extra.startOverPaired.body);
    const buttons = asked();
    expect(buttons.map((b) => b.text)).toEqual([
      COPY.extra.startOverPaired.cancel,
      COPY.extra.startOverPaired.confirm,
    ]);
    expect(app.calls).not.toContain('startOverAfterPairing');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('a joiner goes back to its ideas from before and closes to the list', async () => {
    app.setSoloCopy(modelWith((w) => [w.ideaCreate(1000, 'eat', { name: 'Mine before' })]));
    app.partnerWrites((w) => [w.ideaCreate(2000, 'eat', { name: 'From Alex' })]);
    await open();
    await goPaired({ kind: 'paired', name: 'Alex', model: null });
    await press(COPY.extra.notThisPhone);
    await act(async () => {
      asked()[1]?.onPress?.();
    });
    expect(app.calls.filter((c) => c === 'startOverAfterPairing')).toHaveLength(1);
    expect(names()).toEqual(['Mine before']);
    expect(mockDismissTo).toHaveBeenCalledWith('/');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('an inviter keeps only the ideas this phone wrote', async () => {
    app.loadSaved((w) => [w.ideaCreate(1000, 'eat', { name: 'Mine' })]);
    app.partnerWrites((w) => [w.ideaCreate(2000, 'eat', { name: 'From Alex' })]);
    expect(names()).toEqual(['From Alex', 'Mine']);
    await open(<Invite />);
    await goPaired({ kind: 'paired', name: 'Alex', model: null });
    await press(COPY.extra.notThisPhone);
    await act(async () => {
      asked()[1]?.onPress?.();
    });
    expect(names()).toEqual(['Mine']);
    expect(mockDismissTo).toHaveBeenCalledWith('/');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('a failed leave stays on the screen, still paired, and says why', async () => {
    app.startOverResult({ ok: false, reason: 'network' });
    app.loadSaved((w) => [w.ideaCreate(1000, 'eat', { name: 'Mine' })]);
    await open(<Invite />);
    await goPaired({ kind: 'paired', name: 'Alex', model: null });
    await press(COPY.extra.notThisPhone);
    await act(async () => {
      asked()[1]?.onPress?.();
    });
    expect(screen.getByText(COPY.extra.startOverFailed.network)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(app.mode).toBe('paired');
    // The link works again.
    expect(screen.getByRole('button', { name: COPY.extra.notThisPhone })).toBeTruthy();
  });

  // The real session wipes, and `notifyWiped` returns the pairing view to idle, before the promise
  // resolves. The paired prompt is gone by then, so the close must not depend on it being mounted.
  describe('the pairing view leaves paired before the leave answers', () => {
    const confirmed = async (): Promise<void> => {
      await press(COPY.extra.notThisPhone);
      await act(async () => {
        asked()[1]?.onPress?.();
      });
    };
    beforeEach(() => {
      app.onStartOverWiped(() => fake.emit({ kind: 'idle' }));
    });

    it('an inviter closes once, onto the list, and does not show the starting state', async () => {
      app.loadSaved((w) => [w.ideaCreate(1000, 'eat', { name: 'Mine' })]);
      await open(<Invite />);
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await confirmed();
      expect(mockDismissTo).toHaveBeenCalledTimes(1);
      expect(mockDismissTo).toHaveBeenCalledWith('/');
      expect(mockBack).not.toHaveBeenCalled();
      expect(announceSpy).toHaveBeenCalledWith(COPY.extra.startOverDone);
    });

    it('a joiner closes once, onto the list', async () => {
      app.setSoloCopy(modelWith((w) => [w.ideaCreate(1000, 'eat', { name: 'Mine before' })]));
      await open();
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await confirmed();
      expect(mockDismissTo).toHaveBeenCalledTimes(1);
      expect(mockDismissTo).toHaveBeenCalledWith('/');
      expect(mockBack).not.toHaveBeenCalled();
      expect(announceSpy).toHaveBeenCalledWith(COPY.extra.startOverDone);
    });

    it.each([
      ['an inviter', <Invite key="i" />],
      ['a joiner', <Join key="j" />],
    ])('%s whose new list cannot be written still sees why', async (_n, route) => {
      app.startOverResult({ ok: false, reason: 'failed' });
      await open(route);
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await confirmed();
      expect(screen.getByText(COPY.extra.startOverFailed.failed)).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('a joiner pressing See our list while the leave is out navigates once, not again on the answer', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      app.holdStartOver(gate);
      await open();
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await confirmed();
      await press(COPY.paired.seeList);
      expect(mockDismissTo).toHaveBeenCalledTimes(1);
      await act(async () => {
        release();
      });
      expect(mockDismissTo).toHaveBeenCalledTimes(1);
      expect(mockBack).not.toHaveBeenCalled();
    });

    describe('the route is left while the leave is out (Android back)', () => {
      const hold = (): (() => void) => {
        let release: () => void = () => undefined;
        app.holdStartOver(
          new Promise<void>((r) => {
            release = r;
          }),
        );
        return () => release();
      };

      // The tree `open` renders, with the route optional so a test can remove only the route and keep
      // `ToastHost` (which sits in RootShell, above every route) mounted.
      const tree = (route: ReactElement | null): ReactElement => (
        <IdeasSessionProvider session={adaptSession(app)}>
          <UsProvider session={adaptUs(app)}>
            <ThemeProvider scheme="light">
              <ToastHost>
                <PairingProvider port={fake}>{route}</PairingProvider>
              </ToastHost>
            </ThemeProvider>
          </UsProvider>
        </IdeasSessionProvider>
      );
      const leaveRoute = async (): Promise<void> => {
        await screen.rerender(tree(null));
      };
      const ROUTES: [string, ReactElement][] = [
        ['an inviter', <Invite key="i" />],
        ['a joiner', <Join key="j" />],
      ];

      it.each(ROUTES)(
        '%s: a success after the route was left is silent and does not navigate',
        async (_n, route) => {
          const release = hold();
          await render(tree(route));
          await goPaired({ kind: 'paired', name: 'Alex', model: null });
          await confirmed();
          await leaveRoute();
          announceSpy.mockClear();
          await act(async () => {
            release();
          });
          expect(mockBack).not.toHaveBeenCalled();
          expect(mockDismissTo).not.toHaveBeenCalled();
          expect(announceSpy).not.toHaveBeenCalledWith(COPY.extra.startOverDone);
          expect(screen.queryByText(COPY.extra.startOverFailed.network)).toBeNull();
          expect(screen.queryByText(COPY.extra.startOverFailed.failed)).toBeNull();
        },
      );

      describe.each(ROUTES)('%s: a failure after the route was left', (_n, route) => {
        it.each(['network', 'failed'] as const)(
          'still shows the %s toast, with no back and no announcement',
          async (reason) => {
            app.startOverResult({ ok: false, reason });
            const release = hold();
            await render(tree(route));
            await goPaired({ kind: 'paired', name: 'Alex', model: null });
            await confirmed();
            await leaveRoute();
            announceSpy.mockClear();
            await act(async () => {
              release();
            });
            expect(screen.getByText(COPY.extra.startOverFailed[reason])).toBeTruthy();
            expect(mockBack).not.toHaveBeenCalled();
            expect(mockDismissTo).not.toHaveBeenCalled();
            expect(announceSpy).not.toHaveBeenCalledWith(COPY.extra.startOverDone);
          },
        );
      });

      it('Close pressed while the leave is out, then a failure: the toast shows, back stays at one call', async () => {
        app.startOverResult({ ok: false, reason: 'network' });
        const release = hold();
        await open(<Invite />);
        await goPaired({ kind: 'paired', name: 'Alex', model: null });
        await confirmed();
        await press(COPY.extra.close);
        expect(mockBack).toHaveBeenCalledTimes(1);
        await act(async () => {
          release();
        });
        expect(screen.getByText(COPY.extra.startOverFailed.network)).toBeTruthy();
        expect(mockBack).toHaveBeenCalledTimes(1);
      });

      it('the prompt unmounting alone (the wipe) still closes and announces', async () => {
        const release = hold();
        await open(<Invite />);
        await goPaired({ kind: 'paired', name: 'Alex', model: null });
        await confirmed();
        await emit({ kind: 'idle' });
        await act(async () => {
          release();
        });
        expect(mockDismissTo).toHaveBeenCalledWith('/');
        expect(mockBack).not.toHaveBeenCalled();
        expect(announceSpy).toHaveBeenCalledWith(COPY.extra.startOverDone);
      });

      it('ask does nothing once the screen is closed', async () => {
        await open(<Invite />);
        await goPaired({ kind: 'paired', name: 'Alex', model: null });
        const link = screen.getByRole('button', { name: COPY.extra.notThisPhone });
        await press(COPY.extra.close);
        (Alert.alert as unknown as jest.Mock).mockClear();
        await fireEvent.press(link);
        expect(Alert.alert).not.toHaveBeenCalled();
      });
    });

    it('the inviter pressing See our list goes to the list once, with no back', async () => {
      await open(<Invite />);
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await press(COPY.paired.seeList);
      expect(mockDismissTo).toHaveBeenCalledTimes(1);
      expect(mockDismissTo).toHaveBeenCalledWith('/');
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('Close on the paired screen keeps router.back', async () => {
      await open(<Invite />);
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await press(COPY.extra.close);
      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockDismissTo).not.toHaveBeenCalled();
    });

    it('the inviter pressing See our list while the leave is out navigates once, not again on the answer', async () => {
      let release: () => void = () => undefined;
      app.holdStartOver(
        new Promise<void>((r) => {
          release = r;
        }),
      );
      await open(<Invite />);
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await confirmed();
      await press(COPY.paired.seeList);
      await act(async () => {
        release();
      });
      expect(mockDismissTo).toHaveBeenCalledTimes(1);
      expect(mockBack).not.toHaveBeenCalled();
    });

    it('Close pressed while the leave is out closes once, not twice', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      app.onStartOverWiped(() => fake.emit({ kind: 'idle' }));
      app.holdStartOver(gate);
      await open(<Invite />);
      await goPaired({ kind: 'paired', name: 'Alex', model: null });
      await confirmed();
      await press(COPY.extra.close);
      expect(mockBack).toHaveBeenCalledTimes(1);
      await act(async () => {
        release();
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
    });
  });
});
