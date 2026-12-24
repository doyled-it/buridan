// The add and edit form's fields (Task 25): Name, Kind, and one control per visible field. The
// harness keeps the state in a reducer the way the routes do, so a tap changes what is drawn.

import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { useReducer, type ReactElement } from 'react';
import { StyleSheet, type StyleProp } from 'react-native';
import { FIELD_SPECS, KIND_DEFAULTS, LIMITS } from '@buridan/core';
import type { FieldName, Kind } from '@buridan/core';
import { FormFields } from '../../src/ideas/components/FormFields';
import { COPY } from '../../src/ideas/copy';
import { displayValue } from '../../src/ideas/display';
import {
  formReducer,
  initialCreate,
  validateForm,
  visibleFields,
} from '../../src/ideas/form-model';
import type { FormState } from '../../src/ideas/form-model';
import { ThemeProvider } from '../../src/theme/theme';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const KINDS: Kind[] = ['eat', 'do', 'watch', 'chore'];
const FIELD_LABEL: Partial<Record<FieldName, string>> = {
  how: 'How',
  cost: 'Cost',
  cuisine: 'Cuisine, optional',
  cookTime: 'Cook time',
  cookEffort: 'Cook effort',
  energy: 'Energy',
  timeNeeded: 'Time needed',
  place: 'Place',
  format: 'Format',
  length: 'Length',
  genre: 'Genre, optional',
  choreEffort: 'Effort',
};

function Harness(p: { initial: FormState }): ReactElement {
  const [state, dispatch] = useReducer(formReducer, p.initial);
  const checked = validateForm(state);
  return (
    <ThemeProvider scheme="light">
      <FormFields state={state} dispatch={dispatch} errors={checked.ok ? {} : checked.errors} />
    </ThemeProvider>
  );
}

async function open(filterKind: Kind | null = 'watch'): Promise<void> {
  await render(<Harness initial={initialCreate({ filterKind, lastKind: null })} />);
}

const nameInput = () => screen.getByLabelText('Name');
const radio = (name: string, checked?: boolean) =>
  screen.getByRole('radio', checked === undefined ? { name } : { name, checked });

// A radio group is a plain container (making it `accessible` would hide its chips from a screen
// reader), so it is found by its label and checked for its role.
function group(name: string) {
  const el = screen.getByLabelText(name);
  expect(el.props.accessibilityRole).toBe('radiogroup');
  return el;
}

function codePoints(s: string): number {
  return Array.from(s).length;
}

function flat(style: unknown): Record<string, unknown> {
  return StyleSheet.flatten(style as StyleProp<object>) as Record<string, unknown>;
}

beforeEach(() => mockFontScale(1));
afterEach(restoreFontScale);

describe('FormFields', () => {
  it('the name field is focused on open', async () => {
    await open();
    expect(nameInput().props.autoFocus).toBe(true);
  });

  it('the name field is not focused when an existing idea is opened (the keyboard would cover Delete)', async () => {
    const created = initialCreate({ filterKind: 'eat', lastKind: null });
    await render(<Harness initial={{ ...created, mode: 'edit' }} />);
    expect(nameInput().props.autoFocus).toBe(false);
  });

  it('typing "Thai takeout" selects Eat and shows the guess hint; tapping Do hides the hint and keeps Do while typing more', async () => {
    await open('watch');
    expect(screen.queryByText(COPY.form.kindHint)).toBeNull();
    expect(radio('Watch', true)).toBeTruthy();

    await fireEvent.changeText(nameInput(), 'Thai takeout');
    expect(radio('Eat', true)).toBeTruthy();
    expect(screen.getByText(COPY.form.kindHint)).toBeTruthy();

    await fireEvent.press(radio('Do'));
    expect(radio('Do', true)).toBeTruthy();
    expect(screen.queryByText(COPY.form.kindHint)).toBeNull();

    await fireEvent.changeText(nameInput(), 'Thai takeout and a long walk');
    expect(radio('Do', true)).toBeTruthy();
    expect(screen.queryByText(COPY.form.kindHint)).toBeNull();
  });

  it('Eat shows How, Cost and Cuisine; Cook at home also shows cook time and effort', async () => {
    await open('eat');
    expect(group('How')).toBeTruthy();
    expect(group('Cost')).toBeTruthy();
    expect(screen.getByLabelText('Cuisine, optional')).toBeTruthy();
    expect(screen.queryByLabelText('Cook time')).toBeNull();
    expect(screen.queryByLabelText('Cook effort')).toBeNull();

    await fireEvent.press(radio('Cook at home'));
    expect(group('Cook time')).toBeTruthy();
    expect(group('Cook effort')).toBeTruthy();
  });

  it('Watch shows format, length and genre and no cost', async () => {
    await open('watch');
    expect(group('Format')).toBeTruthy();
    expect(group('Length')).toBeTruthy();
    expect(screen.getByLabelText('Genre, optional')).toBeTruthy();
    expect(screen.queryByLabelText('Cost')).toBeNull();
  });

  it('time of day and day type are not rendered for any kind', async () => {
    await open('eat');
    const hidden = [
      'Time of day',
      'Day type',
      ...Object.values(FIELD_SPECS.timeOfDay.values).map((v) => displayValue('timeOfDay', v)),
      ...Object.values(FIELD_SPECS.dayType.values).map((v) => displayValue('dayType', v)),
    ].filter((t): t is string => t !== null);
    for (const kind of KINDS) {
      await fireEvent.press(radio(kind === 'eat' ? 'Eat' : kind[0]!.toUpperCase() + kind.slice(1)));
      for (const text of hidden) {
        expect(screen.queryByText(text)).toBeNull();
        expect(screen.queryByLabelText(text)).toBeNull();
      }
    }
  });

  it('every enum field renders one chip per FIELD_SPECS value with exactly one selected (the default)', async () => {
    await open('eat');
    const cases: { kind: Kind; cook: boolean }[] = [
      { kind: 'eat', cook: true },
      { kind: 'do', cook: false },
      { kind: 'watch', cook: false },
      { kind: 'chore', cook: false },
    ];
    for (const c of cases) {
      await fireEvent.press(radio(c.kind[0]!.toUpperCase() + c.kind.slice(1)));
      if (c.cook) await fireEvent.press(radio('Cook at home'));
      let state = initialCreate({ filterKind: c.kind, lastKind: null });
      if (c.cook) state = formReducer(state, { type: 'field', field: 'how', value: 'cook' });
      let groups = 0;
      for (const field of visibleFields(state)) {
        const spec = FIELD_SPECS[field];
        if (spec.type !== 'enum') continue;
        groups += 1;
        const row = group(FIELD_LABEL[field]!);
        const chips = within(row).getAllByRole('radio');
        expect(chips).toHaveLength(spec.values.length);
        const selected = within(row).getAllByRole('radio', { checked: true });
        expect(selected).toHaveLength(1);
        const wanted = c.cook && field === 'how' ? 'cook' : KIND_DEFAULTS[c.kind][field];
        expect(selected[0]!.props.accessibilityLabel).toBe(displayValue(field, wanted as string));
      }
      expect(groups).toBeGreaterThan(0);
    }
  });

  it('a 120 code point name wraps and the count never blocks pasting 121 (it shows the error)', async () => {
    await open('eat');
    const max = LIMITS.name;
    const at120 = '\u{1F642}'.repeat(60) + 'é'.repeat(30);
    expect(codePoints(at120)).toBe(max);
    expect(at120.length).toBeGreaterThan(max);

    await fireEvent.changeText(nameInput(), at120);
    expect(nameInput().props.value).toBe(at120);
    expect(screen.queryByText(COPY.extra.nameTooLong)).toBeNull();
    expect(screen.getByTestId('name-count')).toHaveTextContent(`${max} of ${max}`);
    // The input wraps long text and nothing caps what the person pastes.
    expect(nameInput().props.multiline).toBe(true);
    expect(nameInput().props.maxLength).toBeUndefined();
    expect(nameInput().props.numberOfLines).toBeUndefined();

    const at121 = at120 + 'x';
    await fireEvent.changeText(nameInput(), at121);
    expect(nameInput().props.value).toBe(at121);
    expect(screen.getByText(COPY.extra.nameTooLong)).toBeTruthy();
    expect(screen.getByTestId('name-count')).toHaveTextContent(`${max + 1} of ${max}`);
  });

  it('at font scale 2 the fields stack and chips wrap', async () => {
    mockFontScale(2);
    await open('eat');
    const row = group('How');
    expect(flat(row.props.style).flexDirection).toBe('row');
    expect(flat(row.props.style).flexWrap).toBe('wrap');
    const form = screen.getByTestId('form-fields');
    expect(flat(form.props.style).flexDirection ?? 'column').toBe('column');
    // No chip is narrower than the 48 dp target is tall, and none is pinned to a width.
    for (const chip of within(row).getAllByRole('radio')) {
      const style = flat(chip.props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(48);
      expect(style.width).toBeUndefined();
    }
  });

  it('each field group has an accessibility label naming the field', async () => {
    await open('eat');
    await fireEvent.press(radio('Cook at home'));
    for (const kind of KINDS) {
      await fireEvent.press(radio(kind[0]!.toUpperCase() + kind.slice(1)));
      if (kind === 'eat') await fireEvent.press(radio('Cook at home'));
      expect(group('Kind')).toBeTruthy();
      let state = initialCreate({ filterKind: kind, lastKind: null });
      if (kind === 'eat')
        state = formReducer(state, { type: 'field', field: 'how', value: 'cook' });
      for (const field of visibleFields(state)) {
        const label = FIELD_LABEL[field]!;
        const named = screen.getByLabelText(label);
        expect(named).toBeTruthy();
        if (FIELD_SPECS[field].type === 'enum') {
          expect(group(label)).toBeTruthy();
        }
      }
    }
  });

  it('each field name is a heading a screen reader reaches, not hidden from accessibility', async () => {
    await open('eat');
    await fireEvent.press(radio('Cook at home'));
    for (const label of ['Kind', 'How', 'Cost', 'Cuisine, optional', 'Cook time', 'Cook effort']) {
      const heading = screen.getByRole('header', { name: label });
      expect(heading.props.accessibilityElementsHidden).toBeUndefined();
      expect(heading.props.importantForAccessibility).toBeUndefined();
    }
  });
});
