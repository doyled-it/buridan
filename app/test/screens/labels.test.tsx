// Task 27: the labels sheet (filter, attach and manage modes) over the fake session, with a real
// DraftWriter and the real data model. expo-router is replaced by spies for the route tests.

import { useState, type ReactElement } from 'react';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import type { AlertButton } from 'react-native';
import { LIMITS, OP, listLabels, opKey } from '@buridan/core';
import LabelsRoute from '../../src/app/labels';
import { LabelsPanel } from '../../src/ideas/components/LabelsPanel';
import type { LabelsPanelProps } from '../../src/ideas/components/LabelsPanel';
import { COPY, ideasCount } from '../../src/ideas/copy';
import { labelPick } from '../../src/ideas/label-pick';
import { ideasLabelFilter } from '../../src/ideas/use-ideas-list';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
  useLocalSearchParams: () => mockParams.current,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockParams.current = {};
  ideasLabelFilter.set([]);
  labelPick.begin('none', []);
});

afterEach(() => {
  restoreFontScale();
  jest.restoreAllMocks();
});

const wrap = (node: ReactElement) => (
  <ThemeProvider scheme="light">
    <ToastHost>{node}</ToastHost>
  </ThemeProvider>
);

type HarnessProps = Omit<LabelsPanelProps, 'selected' | 'onChange'> & {
  initial?: string[];
  onChange?: (ids: string[]) => void;
};

// Holds the selection the way a screen does, and reports every change.
function Harness({ initial = [], onChange, ...rest }: HarnessProps): ReactElement {
  const [selected, setSelected] = useState<string[]>(initial);
  return (
    <LabelsPanel
      {...rest}
      selected={selected}
      onChange={(ids) => {
        setSelected(ids);
        onChange?.(ids);
      }}
    />
  );
}

async function open(props: HarnessProps, fake: FakeSession = createFakeSession()) {
  const view = await renderWithSession(wrap(<Harness {...props} />), fake);
  return { ...view, fake };
}

async function seed(fake: FakeSession, labels: string[]): Promise<string> {
  const made = await fake.write(
    fake.drafts().ideaCreate(Number(fake.nowMs()), 'eat', { name: 'Pho' }),
  );
  if (!made.ok) throw new Error('seed failed');
  const id = opKey(SELF_DEVICE, Number(made.counter));
  for (const label of labels) {
    const draft = fake.drafts().labelAdd(Number(fake.nowMs()), fake.model(), id, label);
    if (draft === null) throw new Error('label already there');
    await fake.write(draft);
  }
  fake.writes.length = 0;
  return id;
}

const row = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}, `) });
const pencil = (name: string) => screen.getByLabelText(COPY.extra.renameLabel(name));
const typeInto = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const lastAlertButtons = (): AlertButton[] =>
  ((Alert.alert as jest.Mock).mock.calls.at(-1)?.[2] ?? []) as AlertButton[];

describe('the labels panel', () => {
  it('lists every label with its idea count and "1 idea" singular', async () => {
    const fake = createFakeSession();
    await seed(fake, ['std:just-us', 'std:alcohol']);
    await seed(fake, ['std:just-us']);
    await open({ mode: 'manage' }, fake);
    expect(screen.getByLabelText('Just us, 2 ideas')).toBeTruthy();
    expect(screen.getByLabelText('Alcohol, 1 idea')).toBeTruthy();
    expect(screen.getByLabelText('Outdoors, 0 ideas')).toBeTruthy();
    expect(screen.getByText(ideasCount(2))).toBeTruthy();
    expect(screen.getByText('1 idea')).toBeTruthy();
    expect(screen.getByText(COPY.labels.intro)).toBeTruthy();
    expect(screen.getByText(COPY.labels.footer)).toBeTruthy();
    expect(screen.getAllByLabelText(/^Rename /)).toHaveLength(listLabels(fake.model()).length);
  });

  it('filter mode toggles check marks and reports ids', async () => {
    const onChange = jest.fn();
    await open({ mode: 'filter', onChange });
    expect(row('Just us').props.accessibilityState).toMatchObject({ checked: false });
    expect(
      screen.queryByTestId('label-row-std:just-us-check', { includeHiddenElements: true }),
    ).toBeNull();
    await fireEvent.press(row('Just us'));
    expect(onChange).toHaveBeenLastCalledWith(['std:just-us']);
    expect(row('Just us').props.accessibilityState).toMatchObject({ checked: true });
    expect(
      screen.getByTestId('label-row-std:just-us-check', { includeHiddenElements: true }),
    ).toBeTruthy();
    await fireEvent.press(row('Alcohol'));
    expect(onChange).toHaveBeenLastCalledWith(['std:just-us', 'std:alcohol']);
    await fireEvent.press(row('Just us'));
    expect(onChange).toHaveBeenLastCalledWith(['std:alcohol']);
    expect(
      screen.queryByTestId('label-row-std:just-us-check', { includeHiddenElements: true }),
    ).toBeNull();
  });

  it('New label "just us" selects the existing label and writes nothing', async () => {
    const onChange = jest.fn();
    const { fake } = await open({ mode: 'filter', onChange });
    await fireEvent.press(screen.getByTestId('label-new'));
    await typeInto(COPY.extra.newLabelField, ' just us ');
    await fireEvent.press(screen.getByTestId('label-add'));
    expect(fake.writes).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith(['std:just-us']);
    expect(row('Just us').props.accessibilityState).toMatchObject({ checked: true });
  });

  it('New label "Rainy day" writes labelCreate then selects it', async () => {
    const onChange = jest.fn();
    const { fake } = await open({ mode: 'filter', onChange });
    await fireEvent.press(screen.getByTestId('label-new'));
    await typeInto(COPY.extra.newLabelField, 'Rainy day');
    await fireEvent.press(screen.getByTestId('label-add'));
    expect(fake.writes.map((d) => d.type)).toEqual([OP.LABEL_CREATE]);
    const made = listLabels(fake.model()).find((l) => l.name === 'Rainy day');
    expect(made).toBeDefined();
    expect(onChange).toHaveBeenLastCalledWith([made?.id]);
    expect(screen.getByRole('checkbox', { name: /^Rainy day, / })).toBeTruthy();
  });

  it('attach mode New label does not write: it adds a new: placeholder', async () => {
    const onChange = jest.fn();
    const { fake } = await open({ mode: 'attach', initial: ['std:alcohol'], onChange });
    await fireEvent.press(screen.getByTestId('label-new'));
    await typeInto(COPY.extra.newLabelField, 'Rainy day');
    await fireEvent.press(screen.getByTestId('label-add'));
    expect(fake.writes).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith(['std:alcohol', 'new:Rainy day']);
    expect(screen.getByText('Rainy day')).toBeTruthy();
    expect(screen.getByText(COPY.extra.labelPending)).toBeTruthy();
  });

  it('attach mode New label with an existing name selects the existing label', async () => {
    const onChange = jest.fn();
    const { fake } = await open({ mode: 'attach', onChange });
    await fireEvent.press(screen.getByTestId('label-new'));
    await typeInto(COPY.extra.newLabelField, 'date NIGHT');
    await fireEvent.press(screen.getByTestId('label-add'));
    expect(fake.writes).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith(['std:date-night']);
  });

  it('rename writes labelEdit name', async () => {
    const { fake } = await open({ mode: 'manage' });
    await fireEvent.press(pencil('Alcohol'));
    await typeInto(COPY.extra.labelNameField, '  Booze ');
    await fireEvent.press(screen.getByTestId('label-save'));
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.type).toBe(OP.LABEL_EDIT);
    expect(fake.writes[0]?.payload).toEqual({ label: 'std:alcohol', name: 'Booze' });
    expect(screen.getByLabelText(/^Booze, /)).toBeTruthy();
    expect(screen.queryByTestId('label-save')).toBeNull();
  });

  it("rename to another label's name shows the duplicate message and writes nothing", async () => {
    const { fake } = await open({ mode: 'manage' });
    await fireEvent.press(pencil('Alcohol'));
    await typeInto(COPY.extra.labelNameField, 'just US');
    await fireEvent.press(screen.getByTestId('label-save'));
    expect(fake.writes).toHaveLength(0);
    expect(screen.getByText(COPY.extra.labelExists('just US'))).toBeTruthy();
    expect(screen.getByTestId('label-save')).toBeTruthy();
  });

  it('Remove shows the copy, Keep label writes nothing, Remove label writes labelEdit removed true', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { fake } = await open({ mode: 'manage' });
    await fireEvent.press(pencil('Alcohol'));
    await fireEvent.press(screen.getByTestId('label-remove'));
    expect(alert).toHaveBeenCalledTimes(1);
    const args = alert.mock.calls[0];
    expect(args?.[0]).toBe(COPY.extra.removeLabelTitle('Alcohol'));
    expect(args?.[1]).toBe('Removing a label takes it off every idea, for both of you.');
    const buttons = lastAlertButtons();
    expect(buttons.map((b) => b.text)).toEqual(['Keep label', 'Remove label']);
    expect(buttons[0]?.style).toBe('cancel');
    expect(buttons[1]?.style).toBe('destructive');
    await act(async () => buttons[0]?.onPress?.());
    expect(fake.writes).toHaveLength(0);

    await act(async () => buttons[1]?.onPress?.());
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.type).toBe(OP.LABEL_EDIT);
    expect(fake.writes[0]?.payload).toEqual({ label: 'std:alcohol', removed: true });
    expect(screen.queryByLabelText(/^Alcohol, /)).toBeNull();
  });

  it('removing a label twice before the sheet updates writes once, and drops it from the selection', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const onChange = jest.fn();
    const { fake } = await open({
      mode: 'filter',
      initial: ['std:alcohol', 'std:just-us'],
      onChange,
    });
    await fireEvent.press(pencil('Alcohol'));
    await fireEvent.press(screen.getByTestId('label-remove'));
    const remove = lastAlertButtons()[1];
    await act(async () => {
      remove?.onPress?.();
      remove?.onPress?.();
    });
    expect(fake.writes).toHaveLength(1);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(['std:just-us']);
  });

  it('a starter label can be renamed and removed', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { fake } = await open({ mode: 'manage' });
    await fireEvent.press(pencil('Outdoors'));
    await typeInto(COPY.extra.labelNameField, 'Out and about');
    await fireEvent.press(screen.getByTestId('label-save'));
    expect(fake.writes[0]?.payload).toEqual({ label: 'std:outdoors', name: 'Out and about' });
    await fireEvent.press(pencil('Out and about'));
    await fireEvent.press(screen.getByTestId('label-remove'));
    await act(async () => lastAlertButtons()[1]?.onPress?.());
    expect(fake.writes[1]?.payload).toEqual({ label: 'std:outdoors', removed: true });
    expect(listLabels(fake.model()).some((l) => l.id === 'std:outdoors')).toBe(false);
  });

  it('attach mode at 20 selected disables the others and shows the message', async () => {
    const fake = createFakeSession();
    const ids: string[] = [];
    for (let i = 0; i < LIMITS.labelsPerIdea; i += 1) {
      const made = await fake.write(fake.drafts().labelCreate(Number(fake.nowMs()), `Label ${i}`));
      if (!made.ok) throw new Error('seed failed');
      ids.push(opKey(SELF_DEVICE, Number(made.counter)));
    }
    const onChange = jest.fn();
    await open({ mode: 'attach', initial: ids, onChange }, fake);
    expect(screen.getByText(COPY.extra.labelLimit)).toBeTruthy();
    expect(row('Just us').props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(row('Just us'));
    expect(onChange).not.toHaveBeenCalled();
    // A selected label can still be taken off.
    expect(row('Label 0').props.accessibilityState).toMatchObject({
      checked: true,
      disabled: false,
    });
    await fireEvent.press(row('Label 0'));
    expect(onChange).toHaveBeenLastCalledWith(ids.slice(1));
    expect(screen.queryByText(COPY.extra.labelLimit)).toBeNull();
    expect(row('Just us').props.accessibilityState).toMatchObject({ disabled: false });
  });

  it('the partner removing a selected filter label drops it from the selection', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const onChange = jest.fn();
    await open({ mode: 'filter', initial: ['std:alcohol', 'std:just-us'], onChange }, fake);
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      fake.partnerWrites((w) => [
        w.labelEdit(Number(fake.nowMs()), 'std:alcohol', { removed: true }),
      ]);
    });
    expect(onChange).toHaveBeenLastCalledWith(['std:just-us']);
    expect(screen.queryByLabelText(/^Alcohol, /)).toBeNull();
  });

  it('read-only mode hides rename, remove and New label', async () => {
    const fake = createFakeSession({ mode: 'readonly' });
    const onChange = jest.fn();
    await open({ mode: 'filter', onChange }, fake);
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
    expect(screen.queryByTestId('label-new')).toBeNull();
    expect(screen.queryByTestId('label-remove')).toBeNull();
    // Choosing a filter still works: it writes nothing.
    await fireEvent.press(row('Just us'));
    expect(onChange).toHaveBeenLastCalledWith(['std:just-us']);
    expect(fake.writes).toHaveLength(0);
  });

  it('a write that fails keeps the editor open with the typed name and says so', async () => {
    const fake = createFakeSession();
    await open({ mode: 'manage' }, fake);
    await fireEvent.press(pencil('Alcohol'));
    await typeInto(COPY.extra.labelNameField, 'Booze');
    fake.script({ ok: false, reason: 'not_started' });
    await fireEvent.press(screen.getByTestId('label-save'));
    expect(screen.getByText(COPY.saveFailed)).toBeTruthy();
    expect(screen.getByLabelText(COPY.extra.labelNameField).props.value).toBe('Booze');
  });

  it('works at 200 percent text', async () => {
    mockFontScale(2);
    await open({ mode: 'manage' });
    expect(screen.getByText(COPY.labels.intro)).toBeTruthy();
  });
});

describe('the labels route', () => {
  it('filter mode reads and writes the Ideas tab filter and Done goes back', async () => {
    ideasLabelFilter.set(['std:alcohol']);
    await renderWithSession(wrap(<LabelsRoute />));
    expect(row('Alcohol').props.accessibilityState).toMatchObject({ checked: true });
    await fireEvent.press(row('Just us'));
    expect(ideasLabelFilter.get()).toEqual(['std:alcohol', 'std:just-us']);
    await fireEvent.press(screen.getByRole('button', { name: COPY.done }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('attach mode reads the selection from labelPick and writes changes back', async () => {
    mockParams.current = { mode: 'attach' };
    labelPick.begin('new', ['std:alcohol']);
    const { fake } = await renderWithSession(wrap(<LabelsRoute />));
    expect(row('Alcohol').props.accessibilityState).toMatchObject({ checked: true });
    await fireEvent.press(row('Just us'));
    expect(labelPick.get()).toEqual(['std:alcohol', 'std:just-us']);
    expect(ideasLabelFilter.get()).toEqual([]);
    expect(fake.writes).toHaveLength(0);
  });
});
