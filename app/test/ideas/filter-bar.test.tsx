import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import type { Kind } from '@buridan/core';
import { COPY } from '../../src/ideas/copy';
import { EmptyState } from '../../src/ideas/components/EmptyState';
import { FilterBar } from '../../src/ideas/components/FilterBar';
import { Skeleton } from '../../src/ideas/components/Skeleton';
import { ThemeProvider } from '../../src/theme/theme';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

function themed(ui: ReactElement): ReactElement {
  return <ThemeProvider scheme="light">{ui}</ThemeProvider>;
}

type BarProps = {
  kind?: Kind | null;
  onKind?: (k: Kind | null) => void;
  labelCount?: number;
  anyFilter?: boolean;
  onClear?: () => void;
  onOpenLabels?: () => void;
};

function bar(p: BarProps = {}): ReactElement {
  return themed(
    <FilterBar
      kind={p.kind ?? null}
      onKind={p.onKind ?? jest.fn()}
      labelCount={p.labelCount ?? 0}
      onOpenLabels={p.onOpenLabels ?? jest.fn()}
      anyFilter={p.anyFilter ?? false}
      onClear={p.onClear ?? jest.fn()}
    />,
  );
}

beforeEach(() => mockFontScale(1));
afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

describe('FilterBar', () => {
  it('kind chips form a radio group with one checked', async () => {
    await render(bar({ kind: 'watch' }));
    // The group container is not itself focusable, so it is found by id, not by role query.
    expect(screen.getByTestId('kind-group').props.accessibilityRole).toBe('radiogroup');
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.props.accessibilityLabel)).toEqual([
      'All',
      'Eat',
      'Do',
      'Watch',
      'Chore',
    ]);
    const checked = radios.filter((r) => r.props.accessibilityState?.checked === true);
    expect(checked).toHaveLength(1);
    expect(checked[0]?.props.accessibilityLabel).toBe('Watch');
    // Checked is shown by a check icon, not by colour alone.
    expect(screen.getByTestId('kind-watch-check', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('kind-eat-check', { includeHiddenElements: true })).toBeNull();

    await fireEvent.press(screen.getByRole('radio', { name: 'Eat' }));
  });

  it('checks All when no kind is set', async () => {
    await render(bar({ kind: null }));
    expect(screen.getByRole('radio', { name: 'All', checked: true })).toBeTruthy();
  });

  it('tapping the checked kind keeps it (All is how you clear)', async () => {
    const onKind = jest.fn();
    await render(bar({ kind: 'do', onKind }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Do' }));
    expect(onKind).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('radio', { name: 'Chore' }));
    expect(onKind).toHaveBeenLastCalledWith('chore');
    await fireEvent.press(screen.getByRole('radio', { name: 'All' }));
    expect(onKind).toHaveBeenLastCalledWith(null);
  });

  it('Clear filters shows only when anyFilter', async () => {
    const onClear = jest.fn();
    const view = await render(bar({ anyFilter: false, onClear }));
    expect(screen.queryByText('Clear filters')).toBeNull();
    await view.rerender(bar({ anyFilter: true, onClear }));
    await fireEvent.press(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('Labels chip shows the selected count in its accessible name', async () => {
    const onOpenLabels = jest.fn();
    const view = await render(bar({ labelCount: 2, onOpenLabels }));
    const chip = screen.getByLabelText('Labels, 2 selected');
    await fireEvent.press(chip);
    expect(onOpenLabels).toHaveBeenCalledTimes(1);
    await view.rerender(bar({ labelCount: 0 }));
    expect(screen.getByLabelText('Labels')).toBeTruthy();
    expect(screen.queryByLabelText(/selected/)).toBeNull();
  });

  it('a filter bar at font scale 2 wraps its chips and keeps 48 dp targets', async () => {
    mockFontScale(2);
    await render(bar({ kind: 'eat', labelCount: 3, anyFilter: true }));
    const row = screen.getByTestId('filter-bar-row');
    const rowStyle = StyleSheet.flatten(row.props.style) as { flexWrap?: string };
    expect(rowStyle.flexWrap).toBe('wrap');
    for (const name of ['All', 'Eat', 'Do', 'Watch', 'Chore']) {
      const style = StyleSheet.flatten(screen.getByRole('radio', { name }).props.style) as {
        minHeight?: number;
      };
      expect(style.minHeight).toBeGreaterThanOrEqual(48);
    }
    for (const name of ['Labels, 3 selected', 'Clear filters']) {
      const style = StyleSheet.flatten(screen.getByLabelText(name).props.style) as {
        minHeight?: number;
      };
      expect(style.minHeight).toBeGreaterThanOrEqual(48);
    }
  });
});

describe('EmptyState', () => {
  it('empty state shows both actions when editable and none when read-only', async () => {
    const onAdd = jest.fn();
    const onBrowseStarter = jest.fn();
    const view = await render(
      themed(
        <EmptyState
          variant="empty"
          canAdd
          starterLeft
          onAdd={onAdd}
          onBrowseStarter={onBrowseStarter}
        />,
      ),
    );
    expect(screen.getByText(COPY.empty.title)).toBeTruthy();
    expect(screen.getByText(COPY.empty.body)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add an idea' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Browse starter ideas' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onBrowseStarter).toHaveBeenCalledTimes(1);

    await view.rerender(
      themed(
        <EmptyState
          variant="empty"
          canAdd={false}
          starterLeft
          onAdd={onAdd}
          onBrowseStarter={onBrowseStarter}
        />,
      ),
    );
    expect(screen.getByText(COPY.empty.title)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('no-results shows the passed sentence and Clear filters', async () => {
    const onClear = jest.fn();
    await render(
      themed(
        <EmptyState
          variant="no_results"
          noResultsText="No Watch ideas with the label Just us."
          onClear={onClear}
          canAdd
          starterLeft
        />,
      ),
    );
    expect(screen.getByText('No Watch ideas with the label Just us.')).toBeTruthy();
    expect(screen.queryByText(COPY.empty.title)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add an idea' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

describe('Skeleton', () => {
  it('Skeleton has three outlines and is hidden from screen readers with a loading label on the list', async () => {
    await render(themed(<Skeleton />));
    expect(screen.getAllByTestId('skeleton-card', { includeHiddenElements: true })).toHaveLength(3);
    const root = screen.getByTestId('skeleton', { includeHiddenElements: true });
    expect(root.props.accessibilityElementsHidden).toBe(true);
    expect(root.props.importantForAccessibility).toBe('no-hide-descendants');
    // Nothing for a screen reader to read: the list carries the label.
    expect(screen.queryByText(/./, { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(COPY.extra.loadingIdeas).toBe('Loading your ideas');
  });
});
