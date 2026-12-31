// The space banner (pairing-screens plan, Task 25; design 7.2 and 6.5). One banner kind at a time from
// the Us snapshot: cannot_reach, not_reaching_partner, the two unproven-end kinds (the copy stays
// editable) and the two ended kinds (the copy is read-only). The words are `COPY`'s; the partner's name
// is sanitised. `expo-router` is a fake whose `useRouter` is a spy.

import { act, fireEvent, screen } from '@testing-library/react-native';
import ReactNative, { AccessibilityInfo, Platform, View } from 'react-native';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import NewIdea from '../../src/app/idea/new';
import Starter from '../../src/app/starter';
import { SpaceBanner } from '../../src/pairing/components/SpaceBanner';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { COPY as IDEAS_COPY } from '../../src/ideas/copy';
import { COPY } from '../../src/pairing/copy';
import { fontFamilies } from '../../src/theme/fonts';
import { formatDate } from '../../src/pairing/space-model';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, modelWith } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

declare const __dirname: string;
const fs = jest.requireActual<{ existsSync(p: string): boolean }>('fs');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack }),
    useLocalSearchParams: () => ({}),
    usePreventRemove: () => jest.fn(),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

jest.mock('react-native-svg', () => {
  const { View: V } = jest.requireActual<typeof import('react-native')>('react-native');
  const R = jest.requireActual<typeof import('react')>('react');
  const make = (name: string) => (p: { children?: unknown }) =>
    R.createElement(V, { testID: `svg-${name}` }, p.children as never);
  return {
    __esModule: true,
    default: make('root'),
    Circle: make('circle'),
    ClipPath: make('clip'),
    Defs: make('defs'),
    Ellipse: make('ellipse'),
    G: make('g'),
    Path: make('path'),
    Polyline: make('polyline'),
    Rect: make('rect'),
  };
});

const realOS = Platform.OS;
const realVersion = Platform.Version;

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: '15', configurable: true });
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(undefined);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
});

const themed = (node: React.ReactElement) => (
  <ThemeProvider scheme="light">
    <ToastHost>{node}</ToastHost>
  </ThemeProvider>
);

const DEC_3 = Date.UTC(2026, 11, 3, 12, 0, 0);
const DEC_3_TEXT = formatDate(DEC_3);

function paired(banner: Parameters<FakeSession['setBanner']>[0], name = 'Alex'): FakeSession {
  const fake = createFakeSession({ mode: 'paired', partnerName: name });
  fake.setBanner(banner);
  return fake;
}

const ideasModel = (n: number) =>
  modelWith((w) =>
    Array.from({ length: n }, (_, i) => w.ideaCreate(DEC_3 + i, 'eat', { name: `Idea ${i}` })),
  );

describe('the unproven end', () => {
  it('relay_unproven_end shows the exact words and the list stays editable', async () => {
    const fake = paired('relay_unproven_end');
    await renderWithSession(themed(<Ideas />), fake);
    expect(
      screen.getByText('The relay says the space was ended but could not prove it.'),
    ).toBeTruthy();
    expect(screen.getByText(COPY.tombstone.unprovenEnd)).toBeTruthy();
    // Editable: the add control is there, no read-only line, no ended actions.
    expect(screen.getByRole('button', { name: IDEAS_COPY.extra.addIdea })).toBeTruthy();
    expect(screen.queryByTestId('read-only-notice')).toBeNull();
    expect(screen.queryByText(COPY.ended.deleteCopy)).toBeNull();
    expect(screen.queryByText(COPY.extra.startNewSpace)).toBeNull();
  });

  it('relay_unproven_end_clock says the clock may be wrong and stays editable', async () => {
    const fake = paired('relay_unproven_end_clock');
    await renderWithSession(themed(<Ideas />), fake);
    expect(screen.getByText(COPY.extra.unprovenEndClock)).toBeTruthy();
    expect(screen.getByText(/your phone's clock may be wrong/)).toBeTruthy();
    expect(screen.getByRole('button', { name: IDEAS_COPY.extra.addIdea })).toBeTruthy();
  });
});

describe('cannot reach', () => {
  it('cannot_reach shows the date, Try again and no read-only effect', async () => {
    const fake = paired('cannot_reach');
    fake.setUnreachableSince(BigInt(DEC_3));
    await renderWithSession(themed(<Ideas />), fake);
    expect(
      screen.getByText(
        `Cannot reach your space since ${DEC_3_TEXT}. Your changes are saved here and will send when it is back.`,
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    // The list keeps its write controls.
    expect(screen.getByRole('button', { name: IDEAS_COPY.extra.addIdea })).toBeTruthy();
    expect(screen.queryByTestId('read-only-notice')).toBeNull();
  });

  it('without a recorded start, the words carry no invented date', async () => {
    const fake = paired('cannot_reach');
    await renderWithSession(themed(<SpaceBanner />), fake);
    expect(
      screen.getByText(COPY.extra.cannotReachNoDate + ' ' + COPY.unreachable.saved),
    ).toBeTruthy();
  });

  it('Try again calls the session once per tap', async () => {
    const fake = paired('cannot_reach');
    fake.setUnreachableSince(BigInt(DEC_3));
    await renderWithSession(themed(<SpaceBanner />), fake);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(fake.calls.filter((c) => c === 'retrySync')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(fake.calls.filter((c) => c === 'retrySync')).toHaveLength(2);
  });

  it('Start a new space appears whenever the banner is cannot_reach (the runtime rule) and confirms before calling startNewSpace', async () => {
    const fake = paired('cannot_reach');
    // No recorded start and a fresh streak: the runtime still offers it.
    await renderWithSession(themed(<SpaceBanner />), fake);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.startNewSpace }));
    // Nothing is sent until the confirmation, which names the outcome.
    expect(fake.calls).not.toContain('startNewSpace');
    expect(screen.getByTestId('new-space-dialog')).toBeTruthy();
    expect(screen.getByText(COPY.extra.startNewSpaceBody)).toBeTruthy();
    // Cancel changes nothing.
    await fireEvent.press(screen.getByRole('button', { name: COPY.leave.cancel }));
    expect(fake.calls).not.toContain('startNewSpace');
    expect(screen.queryByTestId('new-space-dialog')).toBeNull();
    // Confirm calls it once, and a double tap does not call it twice.
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.startNewSpace }));
    const confirm = screen.getByRole('button', { name: COPY.extra.startNewSpaceConfirm });
    await act(async () => {
      void fireEvent.press(confirm);
      void fireEvent.press(confirm);
    });
    expect(fake.calls.filter((c) => c === 'startNewSpace')).toHaveLength(1);
  });

  it('a failed startNewSpace shows the reason and keeps the list', async () => {
    const fake = paired('cannot_reach');
    fake.setUnreachableSince(BigInt(DEC_3));
    fake.failStartNewSpace('network');
    await renderWithSession(themed(<Ideas />), fake);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.startNewSpace }));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.startNewSpaceConfirm }));
    expect(screen.getByText(COPY.extra.leaveFailed)).toBeTruthy();
    expect(screen.queryByTestId('new-space-dialog')).toBeNull();
    // The list and the banner are still there, with write controls.
    expect(screen.getByRole('button', { name: IDEAS_COPY.extra.addIdea })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.extra.startNewSpace })).toBeTruthy();
    // A refusal has its own sentence.
    fake.failStartNewSpace('refused');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.startNewSpace }));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.startNewSpaceConfirm }));
    expect(screen.getByText(COPY.extra.startNewSpaceRefused)).toBeTruthy();
    expect(screen.queryByText(COPY.extra.leaveFailed)).toBeNull();
  });
});

describe('not reaching the partner', () => {
  it('shows the escalation with the partner name sanitised', async () => {
    const fake = paired('not_reaching_partner', 'Al‮ex\u0007');
    await renderWithSession(themed(<SpaceBanner />), fake);
    expect(screen.getByText(COPY.unreachable.notReaching('Alex'))).toBeTruthy();
    expect(screen.queryByText(/‮/)).toBeNull();
  });
});

describe('the ended banners', () => {
  it('readonly renders the real read-only banner with the ended date and who ended it', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Al‮ex' });
    fake.setMode('readonly');
    fake.setEnded({ model: ideasModel(2), endedAtMs: BigInt(DEC_3), by: 'partner' });
    await renderWithSession(themed(<Ideas />), fake);
    const headline = screen.getByText(COPY.ended.partnerEndedHeadline('Alex', DEC_3_TEXT));
    expect(headline).toBeTruthy();
    expect(headline.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ fontFamily: fontFamilies.bodySemi })]),
    );
    expect(screen.getByText(COPY.ended.partnerEndedDetail(2))).toBeTruthy();
    expect(COPY.ended.partnerEnded('Alex', DEC_3_TEXT, 2)).toBe(
      `${COPY.ended.partnerEndedHeadline('Alex', DEC_3_TEXT)} ${COPY.ended.partnerEndedDetail(2)}`,
    );
    expect(screen.queryByText(IDEAS_COPY.extra.readOnly)).toBeNull();
    expect(screen.getByRole('button', { name: COPY.ended.startNewList })).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.ended.deleteCopy })).toBeTruthy();
    // Read-only: no add control.
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByRole('button', { name: IDEAS_COPY.extra.addIdea })).toBeNull();
  });

  it('a copy the person left names the date and says they left', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setMode('readonly');
    fake.setEnded({ model: ideasModel(1), endedAtMs: BigInt(DEC_3), by: 'self' });
    await renderWithSession(themed(<SpaceBanner />), fake);
    expect(screen.getByText(COPY.extra.leftBannerHeadline(DEC_3_TEXT))).toBeTruthy();
    expect(screen.getByText(COPY.extra.leftBannerDetail(1))).toBeTruthy();
    expect(COPY.extra.leftBanner(DEC_3_TEXT, 1)).toBe(
      `${COPY.extra.leftBannerHeadline(DEC_3_TEXT)} ${COPY.extra.leftBannerDetail(1)}`,
    );
  });

  it('on the list the banner sits above the search and filter chips and the buttons share one wrapping row', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setMode('readonly');
    fake.setEnded({ model: ideasModel(2), endedAtMs: BigInt(DEC_3), by: 'partner' });
    await renderWithSession(themed(<Ideas />), fake);
    const ids: string[] = [];
    const walk = (n: unknown): void => {
      if (n === null || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as { props?: { testID?: string }; children?: unknown };
      if (node.props?.testID !== undefined) ids.push(node.props.testID);
      walk(node.children);
    };
    walk(screen.toJSON());
    expect(ids).toContain('space-banner');
    expect(ids.indexOf('space-banner')).toBeLessThan(ids.indexOf('search-input'));
    const row = [screen.getByTestId('space-banner-actions').props.style]
      .flat(3)
      .reduce((a, s) => ({ ...a, ...(s ?? {}) }), {});
    expect(row.flexDirection).toBe('row');
    expect(row.flexWrap).toBe('wrap');
    const start = screen.getByRole('button', { name: COPY.ended.startNewList });
    const style = [start.props.style].flat(3).reduce((a, s) => ({ ...a, ...(s ?? {}) }), {});
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
  });

  it('Start a new list and Delete this copy go to the reserved ended route (Tasks 28 and 29)', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setMode('readonly');
    fake.setEnded({ model: ideasModel(1), endedAtMs: BigInt(DEC_3), by: 'partner' });
    await renderWithSession(themed(<SpaceBanner />), fake);
    // Each button names its question, so the sheet opens straight at it (finding 5).
    await fireEvent.press(screen.getByRole('button', { name: COPY.ended.startNewList }));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ended', params: { ask: 'start' } });
    await fireEvent.press(screen.getByRole('button', { name: COPY.ended.deleteCopy }));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ended', params: { ask: 'delete' } });
    // Nothing is deleted or started from the banner itself.
    expect(fake.calls).toEqual([]);
  });

  it('a read-only copy with no ended record keeps the plain read-only line', async () => {
    const fake = createFakeSession();
    fake.setMode('lost');
    await renderWithSession(themed(<SpaceBanner />), fake);
    expect(screen.getByTestId('read-only-notice')).toBeTruthy();
    expect(screen.getByText(IDEAS_COPY.extra.readOnly)).toBeTruthy();
  });

  it('readOnly on a quiet copy (a boot that is not normal) shows the plain line', async () => {
    const fake = createFakeSession();
    await renderWithSession(themed(<SpaceBanner readOnly />), fake);
    expect(screen.getByText(IDEAS_COPY.extra.readOnly)).toBeTruthy();
  });
});

describe('layout and announcements', () => {
  it('a banner of none renders nothing and no layout gap', async () => {
    const fake = paired('none');
    const { toJSON } = await renderWithSession(themed(<SpaceBanner />), fake);
    expect(screen.queryByTestId('space-banner')).toBeNull();
    expect(screen.queryByTestId('read-only-notice')).toBeNull();
    // The providers and the toast host render, the banner adds no node of its own.
    expect(JSON.stringify(toJSON())).not.toContain('"testID":"space-banner');
    expect(JSON.stringify(toJSON())).not.toContain('read-only');
  });

  it('the words are one polite live region, announced once per change, and take no focus', async () => {
    Platform.OS = 'ios';
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus');
    const fake = paired('relay_unproven_end');
    await renderWithSession(themed(<SpaceBanner />), fake);
    const region = screen.getByTestId('space-banner-text');
    expect(region.props.accessibilityLiveRegion).toBe('polite');
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(COPY.tombstone.unprovenEnd);
    // The same words again (an unrelated notification) announce nothing.
    await act(async () => fake.setStatus('live'));
    expect(announce).toHaveBeenCalledTimes(1);
    await act(async () => fake.setBanner('relay_unproven_end_clock'));
    expect(announce).toHaveBeenCalledTimes(2);
    expect(focus).not.toHaveBeenCalled();
  });

  it('the actions meet the 44 point target and stay reachable at 200 percent text', async () => {
    mockFontScale(2);
    const fake = paired('cannot_reach');
    fake.setUnreachableSince(BigInt(DEC_3));
    await renderWithSession(themed(<SpaceBanner />), fake);
    for (const name of ['Try again', COPY.extra.startNewSpace]) {
      const button = screen.getByRole('button', { name });
      const style = [button.props.style].flat(3).reduce((a, s) => ({ ...a, ...(s ?? {}) }), {});
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
    }
  });
});

describe('the form notice slots', () => {
  it.each(['self', 'partner'] as const)(
    'an ended copy in the form notice slot shows the plain line, not the ended action buttons (%s)',
    async (by) => {
      const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
      fake.setMode('readonly');
      fake.setEnded({ model: ideasModel(1), endedAtMs: BigInt(DEC_3), by });
      await renderWithSession(themed(<NewIdea />), fake);
      expect(screen.getByTestId('read-only-notice')).toBeTruthy();
      expect(screen.getByText(IDEAS_COPY.extra.readOnly)).toBeTruthy();
      expect(screen.queryByText(COPY.ended.deleteCopy)).toBeNull();
      expect(screen.queryByText(COPY.ended.startNewList)).toBeNull();
    },
  );

  it('an ended copy in the starter slot shows the plain line too', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.setMode('readonly');
    fake.setEnded({ model: ideasModel(1), endedAtMs: BigInt(DEC_3), by: 'partner' });
    await renderWithSession(themed(<Starter />), fake);
    expect(screen.getByTestId('read-only-notice')).toBeTruthy();
    expect(screen.queryByText(COPY.ended.deleteCopy)).toBeNull();
  });
});

describe('the placeholder is gone', () => {
  it('the old ReadOnlyNotice export is gone', () => {
    expect(
      fs.existsSync(path.join(__dirname, '../../src/ideas/components/ReadOnlyNotice.tsx')),
    ).toBe(false);
  });
});
