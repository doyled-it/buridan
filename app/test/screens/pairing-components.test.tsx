import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo } from 'react-native';
import { QR_LEN } from '@buridan/core';
import { Countdown } from '../../src/pairing/components/Countdown';
import { PeerCard } from '../../src/pairing/components/PeerCard';
import { QrTile } from '../../src/pairing/components/QrTile';
import { COPY } from '../../src/pairing/copy';
import { PEER_FALLBACK } from '../../src/pairing/peer-text';
import { QrHolder, qrPath } from '../../src/pairing/qr-render';
import { ThemeProvider } from '../../src/theme/theme';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

let announce: jest.SpyInstance;

beforeEach(() => {
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  announce.mockClear();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

const ANY = { includeHiddenElements: true } as const;
const paths = (): ReturnType<typeof screen.queryAllByTestId> =>
  screen.queryAllByTestId('qr-path', ANY);

const wrap = (node: ReactElement, scheme: 'light' | 'dark' = 'light') => (
  <ThemeProvider scheme={scheme}>{node}</ThemeProvider>
);

function liveHolder(): QrHolder {
  const holder = new QrHolder();
  holder.set(Uint8Array.from({ length: QR_LEN }, (_, i) => (i * 13 + 5) & 0xff));
  return holder;
}

/** Every node of a rendered tree, with its props. */
function nodes(json: unknown): { type: string; props: Record<string, unknown> }[] {
  const out: { type: string; props: Record<string, unknown> }[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n === null || typeof n !== 'object') return;
    const node = n as { type: string; props: Record<string, unknown>; children?: unknown };
    out.push({ type: node.type, props: node.props });
    walk(node.children);
  };
  walk(json);
  return out;
}

describe('QrTile', () => {
  it('draws one path and no Image', async () => {
    const holder = liveHolder();
    const m = holder.matrix();
    if (m === null) throw new Error('no matrix');
    const r = await render(wrap(<QrTile holder={holder} veiled={false} blank={false} />));
    expect(paths()).toHaveLength(1);
    expect(paths()[0]?.props.d).toBe(qrPath(m));
    expect(nodes(r.toJSON()).filter((n) => /image/i.test(n.type))).toHaveLength(0);
  });

  it('is a white square with a quiet zone in light and dark', async () => {
    const holder = liveHolder();
    for (const scheme of ['light', 'dark'] as const) {
      await render(wrap(<QrTile holder={holder} veiled={false} blank={false} />, scheme));
      const tile = screen.getByTestId('qr-tile');
      const style = Object.assign({}, ...[tile.props.style].flat(5));
      expect(style.backgroundColor).toBe('#ffffff');
      expect(style.width).toBe(style.height);
      const svg = screen.getByTestId('qr-svg', ANY);
      const n = holder.matrix()?.size ?? 0;
      // The viewBox reaches four modules past the symbol on every side.
      expect([svg.props.minX, svg.props.minY, svg.props.vbWidth, svg.props.vbHeight]).toEqual([
        -4,
        -4,
        n + 8,
        n + 8,
      ]);
      await screen.unmount();
    }
  });

  it('blank renders no path at all', async () => {
    const holder = liveHolder();
    await render(wrap(<QrTile holder={holder} veiled={false} blank />));
    expect(paths()).toHaveLength(0);
    expect(screen.getByTestId('qr-tile', ANY)).toBeTruthy();
  });

  it('a veiled tile shows the veil text and no path', async () => {
    const holder = liveHolder();
    await render(wrap(<QrTile holder={holder} veiled blank={false} />));
    expect(screen.getByText(COPY.invite.codeExpired)).toBeTruthy();
    expect(paths()).toHaveLength(0);
    expect(screen.getByTestId('qr-tile').props.accessibilityLabel).toBe(COPY.invite.codeExpired);
  });

  it('a cleared holder draws no path', async () => {
    const holder = liveHolder();
    holder.clear();
    await render(wrap(<QrTile holder={holder} veiled={false} blank={false} />));
    expect(paths()).toHaveLength(0);
  });

  it('a re-render after clear draws no path', async () => {
    const holder = liveHolder();
    const tree = wrap(<QrTile holder={holder} veiled={false} blank={false} />);
    const r = await render(tree);
    expect(paths()).toHaveLength(1);
    holder.clear();
    await r.rerender(wrap(<QrTile holder={holder} veiled={false} blank={false} />));
    expect(paths()).toHaveLength(0);
  });

  it('the veil is a cross-fade when motion is reduced', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const holder = liveHolder();
    await render(wrap(<QrTile holder={holder} veiled blank={false} />));
    const veil = screen.getByTestId('qr-veil');
    const style = Object.assign({}, ...[veil.props.style].flat(5));
    expect(style.transform).toBeUndefined();
  });

  it('the veil scales in as well as fades when motion is not reduced', async () => {
    const holder = liveHolder();
    await render(wrap(<QrTile holder={holder} veiled blank={false} />));
    const style = Object.assign({}, ...[screen.getByTestId('qr-veil').props.style].flat(5));
    expect(style.transform).toBeDefined();
  });

  it('the tile has the label and no matrix data in any accessibility prop', async () => {
    const holder = liveHolder();
    const d = qrPath(holder.matrix() ?? { size: 0, dark: () => false });
    const { toJSON } = await render(wrap(<QrTile holder={holder} veiled={false} blank={false} />));
    const tile = screen.getByTestId('qr-tile');
    expect(tile.props.accessibilityLabel).toBe(COPY.invite.qrLabel);
    expect(tile.props.accessibilityLabel).toBe('Pairing code, expires in 2 minutes');
    expect(tile.props.accessibilityHint).toBeUndefined();
    expect(tile.props.accessibilityValue).toBeUndefined();
    for (const { props } of nodes(toJSON())) {
      for (const [key, value] of Object.entries(props)) {
        if (!/^(accessibility|aria|importantForAccessibility|testID|nativeID)/.test(key)) continue;
        expect(JSON.stringify(value) ?? '').not.toContain(d.slice(0, 40));
      }
    }
    // The only place the drawing appears is the path's own `d`.
    expect(JSON.stringify(toJSON()).split(d.slice(0, 40)).length - 1).toBe(1);
  });

  it('the QR size is fixed in dp and does not follow the font scale', async () => {
    const holder = liveHolder();
    await render(wrap(<QrTile holder={holder} veiled={false} blank={false} />));
    const width = (): number =>
      Object.assign({}, ...[screen.getByTestId('qr-tile').props.style].flat(5)).width;
    const normal = width();
    await screen.unmount();
    mockFontScale(2);
    await render(wrap(<QrTile holder={holder} veiled={false} blank={false} />));
    expect(width()).toBe(normal);
    expect(normal).toBeLessThanOrEqual(300);
  });
});

describe('Countdown', () => {
  const label = COPY.invite.expiresIn;

  it('shows the clock and sets no live region on the ticking text', async () => {
    await render(wrap(<Countdown deadlineMs={120000} nowMs={12000} label={label} />));
    const text = screen.getByText('Expires in 1:48');
    expect(text.props.accessibilityLiveRegion ?? 'none').toBe('none');
  });

  it('announces twice at most', async () => {
    const deadline = 120000;
    const tree = (nowMs: number) =>
      wrap(
        <Countdown
          deadlineMs={deadline}
          nowMs={nowMs}
          label={label}
          announceStart={COPY.invite.expiresAnnounceStart}
          announceThirty={COPY.extra.expiresAnnounce30}
        />,
      );
    const r = await render(tree(0));
    for (let now = 1000; now <= 140000; now += 1000) await r.rerender(tree(now));
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenNthCalledWith(1, COPY.invite.expiresAnnounceStart);
    expect(announce).toHaveBeenNthCalledWith(2, COPY.extra.expiresAnnounce30);
  });

  it('never announces for a deadline that has passed', async () => {
    await render(wrap(<Countdown deadlineMs={1000} nowMs={5000} label={label} />));
    expect(screen.getByText('Expires in 0:00')).toBeTruthy();
    expect(announce).not.toHaveBeenCalled();
  });

  it('a new deadline starts a new pair of announcements', async () => {
    const tree = (deadlineMs: number, nowMs: number) =>
      wrap(<Countdown deadlineMs={deadlineMs} nowMs={nowMs} label={label} />);
    const r = await render(tree(120000, 0));
    await r.rerender(tree(120000, 95000));
    expect(announce).toHaveBeenCalledTimes(2);
    await r.rerender(tree(300000, 100000));
    await r.rerender(tree(300000, 280000));
    expect(announce).toHaveBeenCalledTimes(4);
  });

  it('sets no timer of its own and only moves with nowMs', async () => {
    jest.useFakeTimers();
    try {
      await render(wrap(<Countdown deadlineMs={120000} nowMs={0} label={label} />));
      await act(async () => {
        jest.advanceTimersByTime(200000);
      });
      // Time passing moves nothing: only the parent's `nowMs` does.
      expect(screen.getByText('Expires in 2:00')).toBeTruthy();
      expect(announce).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('PeerCard', () => {
  it('shows a clipped name and the full text on long press', async () => {
    const long = 'A'.repeat(300);
    const onLongPress = jest.fn();
    mockFontScale(1);
    await render(wrap(<PeerCard name={long} model="Pixel 9" onLongPress={onLongPress} />));
    const shown = screen.getByTestId('peer-name');
    // Clipped by the sanitiser with an ellipsis, never by a line limit (the a11y audit forbids one).
    expect(shown.props.numberOfLines).toBeUndefined();
    expect(String(shown.props.children).length).toBeLessThan(long.length);
    expect(screen.getByText('Pixel 9')).toBeTruthy();
    expect(screen.queryByTestId('peer-dialog')).toBeNull();
    await fireEvent(screen.getByTestId('peer-card'), 'longPress');
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('peer-dialog')).toBeTruthy();
    expect(screen.getByTestId('peer-dialog-name').props.children).toBe(long);
    await fireEvent.press(screen.getByTestId('peer-dialog-close'));
    expect(screen.queryByTestId('peer-dialog')).toBeNull();
  });

  it('never renders raw bidi characters', async () => {
    const name = 'Sam\u202eEVIL\u2066x\u200f\u0007';
    const model = '\u202dPixel\u200b 9';
    const { toJSON } = await render(wrap(<PeerCard name={name} model={model} />));
    await fireEvent(screen.getByTestId('peer-card'), 'longPress');
    const dump = JSON.stringify(toJSON());
    expect(dump).not.toMatch(/\\u202[a-e]|\\u206[6-9]|\\u200[b-f]|\\u0007/);
    // eslint-disable-next-line no-control-regex
    expect(dump).not.toMatch(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u0000-\u0008]/);
    expect(screen.getByTestId('peer-name').props.children).toBe('SamEVILx');
    expect(screen.getByTestId('peer-dialog-name').props.children).toBe('SamEVILx');
    expect(screen.getByTestId('peer-model').props.children).toBe('Pixel 9');
  });

  it('falls back when nothing visible is left and omits an unknown model', async () => {
    await render(wrap(<PeerCard name={'\u202e\u200b'} model={null} />));
    expect(screen.getByText(PEER_FALLBACK)).toBeTruthy();
    expect(screen.queryByTestId('peer-model')).toBeNull();
  });

  it('omits a model that is only invisible characters, in the line and the label', async () => {
    await render(wrap(<PeerCard name="Sam" model={'\u202e\u200b\u0007'} />));
    expect(screen.queryByTestId('peer-model')).toBeNull();
    expect(screen.getByTestId('peer-card').props.accessibilityLabel).toBe('Sam');
    await fireEvent(screen.getByTestId('peer-card'), 'longPress');
    expect(screen.queryByTestId('peer-dialog-model')).toBeNull();
    expect(screen.queryByText(PEER_FALLBACK)).toBeNull();
  });

  it('the card is one named element with a long press hint', async () => {
    await render(wrap(<PeerCard name="Sam" model="Pixel 9" />));
    const card = screen.getByTestId('peer-card');
    expect(card.props.accessibilityHint).toBe(COPY.extra.peerLongPressHint);
    expect(card.props.accessibilityLabel).toBe('Sam, Pixel 9');
  });

  it('at font scale 2 the PeerCard wraps and the QR size is unchanged', async () => {
    const holder = liveHolder();
    mockFontScale(1);
    const tree = (
      <>
        <QrTile holder={holder} veiled={false} blank={false} />
        <PeerCard name="Alexandria Montgomery-Smythe" model="Pixel 9 Pro Fold" />
      </>
    );
    await render(wrap(tree));
    const width = (): number =>
      Object.assign({}, ...[screen.getByTestId('qr-tile').props.style].flat(5)).width;
    const before = width();
    expect(screen.getByTestId('peer-name').props.numberOfLines).toBeUndefined();
    await screen.unmount();
    mockFontScale(2);
    await render(wrap(tree));
    expect(width()).toBe(before);
    expect(screen.getByTestId('peer-name').props.numberOfLines).toBeUndefined();
    expect(screen.getByTestId('peer-model').props.numberOfLines).toBeUndefined();
  });
});
