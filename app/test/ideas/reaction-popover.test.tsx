import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { createRef, type ReactElement, type RefObject } from 'react';
import ReactNative from 'react-native';
import { AccessibilityInfo, Dimensions, View, type HostInstance } from 'react-native';
import type { Kind, Reaction } from '@buridan/core';
import { ReactionPopover } from '../../src/ideas/components/ReactionPopover';
import type { Anchor } from '../../src/ideas/components/ReactionButton';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const realWindow = Dimensions.get('window');

type Opts = {
  kind?: Kind;
  current?: Reaction | null;
  anchor?: Anchor | null;
  scheme?: 'light' | 'dark';
  visible?: boolean;
};

function tree(
  o: Opts,
  h: { onChoose: jest.Mock; onClose: jest.Mock },
  ref: RefObject<HostInstance | null>,
): ReactElement {
  return (
    <ThemeProvider scheme={o.scheme ?? 'light'}>
      <View ref={ref} testID="react-button" />
      <ReactionPopover
        visible={o.visible ?? true}
        anchor={o.anchor === undefined ? { x: 250, y: 100, width: 76, height: 58 } : o.anchor}
        kind={o.kind ?? 'eat'}
        current={o.current === undefined ? null : o.current}
        onChoose={h.onChoose}
        onClose={h.onClose}
        restoreFocusTo={ref}
      />
    </ThemeProvider>
  );
}

async function open(o: Opts = {}) {
  const h = { onChoose: jest.fn(), onClose: jest.fn() };
  const ref = createRef<HostInstance>();
  const result = await render(tree(o, h, ref));
  return {
    ...h,
    ref,
    rerender: (next: Opts) => result.rerender(tree(next, h, ref)),
  };
}

function flat(style: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (s: unknown): void => {
    if (Array.isArray(s)) s.forEach(walk);
    else if (s !== null && typeof s === 'object') Object.assign(out, s);
  };
  walk(style);
  return out;
}

describe('ReactionPopover', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFontScale(1);
    // jest has no native tree, so give every host ref a stable fake handle.
    const handles = new WeakMap<object, number>();
    let next = 100;
    jest.spyOn(ReactNative, 'findNodeHandle').mockImplementation((ref) => {
      if (ref === null || ref === undefined || typeof ref !== 'object') return undefined;
      if (!handles.has(ref)) handles.set(ref, next++);
      return handles.get(ref);
    });
  });
  afterEach(async () => {
    restoreFontScale();
    await act(async () => {
      Dimensions.set({ window: realWindow });
    });
    jest.restoreAllMocks();
  });

  it('chore popover has no Not for me', async () => {
    await open({ kind: 'chore', current: null });
    expect(screen.getByRole('menuitem', { name: 'Love it' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Fine' })).toBeTruthy();
    expect(screen.queryByText('Not for me')).toBeNull();
  });

  it('Clear shows only when a reaction is set', async () => {
    const view = await open({ current: null });
    expect(screen.queryByText('Clear')).toBeNull();
    expect(screen.getByText('Not for me')).toBeTruthy();
    await view.rerender({ current: 'fine' });
    expect(screen.getByText('Clear')).toBeTruthy();
  });

  it("choosing Love it calls onChoose('love') and onClose once", async () => {
    const view = await open();
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Love it' }));
    expect(view.onChoose).toHaveBeenCalledTimes(1);
    expect(view.onChoose).toHaveBeenCalledWith('love');
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });

  it('Clear calls onChoose(null)', async () => {
    const view = await open({ current: 'love' });
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Clear' }));
    expect(view.onChoose).toHaveBeenCalledWith(null);
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });

  it('an outside press closes without choosing', async () => {
    const view = await open();
    await fireEvent.press(
      screen.getByTestId('reaction-popover-backdrop', { includeHiddenElements: true }),
    );
    expect(view.onClose).toHaveBeenCalledTimes(1);
    expect(view.onChoose).not.toHaveBeenCalled();
  });

  it('hardware back closes without choosing', async () => {
    const view = await open();
    await fireEvent(screen.getByTestId('reaction-popover-modal'), 'requestClose');
    expect(view.onClose).toHaveBeenCalledTimes(1);
    expect(view.onChoose).not.toHaveBeenCalled();
  });

  it('the popover is clamped inside a 360 by 640 window when the anchor is at the bottom edge', async () => {
    Dimensions.set({ window: { ...realWindow, width: 360, height: 640 } });
    mockFontScale(1);
    await open({ current: 'love', anchor: { x: 284, y: 582, width: 76, height: 58 } });
    const menu = flat(screen.getByTestId('reaction-popover').props.style);
    const left = menu.left as number;
    const top = menu.top as number;
    const width = menu.width as number;
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(360);
    expect(top).toBeGreaterThanOrEqual(0);
    // Four items at 48 high at least.
    expect(top + 4 * 48).toBeLessThanOrEqual(640);
  });

  it('is clamped on the left edge too', async () => {
    Dimensions.set({ window: { ...realWindow, width: 360, height: 640 } });
    mockFontScale(1);
    await open({ anchor: { x: 0, y: 100, width: 76, height: 58 } });
    const menu = flat(screen.getByTestId('reaction-popover').props.style);
    expect(menu.left as number).toBeGreaterThanOrEqual(0);
  });

  it('announces the new state', async () => {
    const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    const view = await open({ current: 'love' });
    focus.mockClear();
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Fine' }));
    // Announcing never moves focus; only open and close do.
    expect(focus).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith('Fine selected');
    expect(view.onChoose).toHaveBeenCalledWith('fine');
    await view.rerender({ visible: false });
    await view.rerender({ current: 'love', visible: true });
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Clear' }));
    expect(announce).toHaveBeenCalledWith('Reaction cleared');
  });

  it('moves screen reader focus to the first item on open', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    await open();
    const first = screen.getAllByRole('menuitem')[0];
    expect(first).toBeTruthy();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('focus returns to the button on close', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation();
    const view = await open();
    const target = ReactNative.findNodeHandle(view.ref.current);
    expect(target).toBeDefined();
    focus.mockClear();
    await act(async () => {
      await view.rerender({ visible: false });
    });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith(target);
  });

  it('dark scheme uses popoverEdge and popoverBg and no elevation', async () => {
    await open({ scheme: 'dark' });
    const menu = flat(screen.getByTestId('reaction-popover').props.style);
    expect(menu.backgroundColor).toBe(colors.dark.popoverBg);
    expect(menu.borderColor).toBe(colors.dark.popoverEdge);
    expect(menu.borderWidth).toBe(1);
    expect(menu.elevation ?? 0).toBe(0);
    expect(menu.shadowOpacity ?? 0).toBe(0);
  });

  it('light scheme uses popoverEdge and a large shadow', async () => {
    await open({ scheme: 'light' });
    const menu = flat(screen.getByTestId('reaction-popover').props.style);
    expect(menu.backgroundColor).toBe(colors.light.popoverBg);
    expect(menu.borderColor).toBe(colors.light.popoverEdge);
    expect(menu.borderWidth).toBe(1);
    expect(menu.shadowOpacity as number).toBeGreaterThan(0);
    expect(menu.shadowRadius as number).toBeGreaterThanOrEqual(16);
  });

  it('items are menuitems with accessibility labels', async () => {
    await open({ current: 'fine' });
    expect(screen.getByTestId('reaction-popover').props.accessibilityRole).toBe('menu');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.props.accessibilityLabel)).toEqual([
      'Love it',
      'Fine',
      'Not for me',
      'Clear',
    ]);
    for (const item of items) {
      expect(flat(item.props.style).minHeight as number).toBeGreaterThanOrEqual(48);
    }
  });

  it('renders nothing while not visible', async () => {
    await open({ visible: false });
    expect(screen.queryByTestId('reaction-popover')).toBeNull();
  });
});
