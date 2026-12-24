// Task 26: Save, discard, errors, delete and Change kind in the add and edit form. The routes run over
// the fake session (a real DraftWriter and the real data model), with expo-router replaced by spies.
// The form is a native sheet in the app; here only what it asks of the router is observable: `back`,
// `push` and `usePreventRemove`.

import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { Alert, BackHandler, Linking, Platform } from 'react-native';
import type { AlertButton } from 'react-native';
import { OP, ideaView, listIdeas, opKey, reactionView } from '@buridan/core';
import type { IdeaView, OpDraft } from '@buridan/core';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
import Ideas from '../../src/app/(tabs)/(ideas)/index';
import { resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { COPY, deletedToast } from '../../src/ideas/copy';
import { clearDraft, getDraft } from '../../src/ideas/draft-store';
import { initialCreate, initialEdit } from '../../src/ideas/form-model';
import { labelPick } from '../../src/ideas/label-pick';
import { pendingSaves } from '../../src/ideas/pending-saves';
import { useEditActions } from '../../src/ideas/use-edit-actions';
import type { EditActions } from '../../src/ideas/use-edit-actions';
import { useIdeaForm } from '../../src/ideas/use-idea-form';
import type { IdeaForm } from '../../src/ideas/use-idea-form';
import { ideasLabelFilter, ideasQuery } from '../../src/ideas/use-ideas-list';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import type { FakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockDisablePrevention = jest.fn();
const mockPreventRemove = jest.fn<() => void, [boolean, (() => void)?]>(
  () => mockDisablePrevention,
);
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ back: mockBack, push: mockPush }),
    useLocalSearchParams: () => mockParams.current,
    usePreventRemove: (prevent: boolean, cb?: () => void) => mockPreventRemove(prevent, cb),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

const realOS = Platform.OS;
const realVersion = Platform.Version;

beforeEach(() => {
  jest.clearAllMocks();
  // Most tests drive the pinned Save button of the Android form; the iOS header Save has its own block.
  Platform.OS = 'android';
  mockFontScale(1);
  mockParams.current = {};
  clearDraft('new');
  labelPick.begin('none', []);
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  resetCardModelCache();
});

afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
  pendingSaves.snapshot().forEach((p) => pendingSaves.remove(p.ideaId));
  pendingSaves.takeRetry();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const wrap = (node: React.ReactElement) => (
  <ThemeProvider scheme="light">
    <ToastHost>{node}</ToastHost>
  </ThemeProvider>
);

const isType =
  (type: number) =>
  (d: OpDraft): boolean =>
    d.type === type;
const types = (fake: FakeSession): number[] => fake.writes.map((d) => d.type);

async function openNew(fake: FakeSession = createFakeSession()) {
  const view = await renderWithSession(wrap(<NewIdea />), fake);
  return { ...view, fake };
}

async function seedIdea(
  fake: FakeSession,
  kind: 'eat' | 'do' | 'watch' | 'chore',
  fields: Record<string, string>,
): Promise<string> {
  const r = await fake.write(fake.drafts().ideaCreate(Number(fake.nowMs()), kind, fields));
  if (!r.ok) throw new Error('seed failed');
  fake.writes.length = 0;
  return opKey(SELF_DEVICE, Number(r.counter));
}

async function openEdit(fake: FakeSession, id: string) {
  mockParams.current = { id };
  const view = await renderWithSession(wrap(<EditIdea />), fake);
  return { ...view, fake };
}

// The hooks without the buttons, to press twice before React re-renders (a button's own loading
// state would otherwise answer for the form's guard).
function SaveProbe(p: { out: { current: IdeaForm | null } }): null {
  const form = useIdeaForm('new', () => initialCreate({ filterKind: null, lastKind: null }));
  p.out.current = form;
  return null;
}

function EditProbe(p: {
  view: IdeaView;
  out: { current: { form: IdeaForm; actions: EditActions } | null };
}): null {
  const form = useIdeaForm(p.view.id, () => initialEdit(p.view));
  const actions = useEditActions(form, p.view);
  p.out.current = { form, actions };
  return null;
}

async function openEditProbe(fake: FakeSession, id: string) {
  const view = ideaView(fake.model(), id);
  if (view === undefined) throw new Error('no idea');
  const probe: { current: { form: IdeaForm; actions: EditActions } | null } = { current: null };
  await renderWithSession(wrap(<EditProbe view={view} out={probe} />), fake);
  return probe;
}

const name = () => screen.getByLabelText('Name');
const typeName = (text: string) => fireEvent.changeText(name(), text);
const saveButton = (disabled?: boolean) =>
  screen.getByRole(
    'button',
    disabled === undefined ? { name: 'Save' } : { name: 'Save', disabled },
  );
const alertButtons = (): AlertButton[] => {
  const spy = Alert.alert as jest.Mock;
  return (spy.mock.calls.at(-1)?.[2] ?? []) as AlertButton[];
};

describe('saving a new idea', () => {
  it('Save is disabled with an empty name and a tap shows "Give it a name"', async () => {
    const { fake } = await openNew();
    expect(screen.queryByText(COPY.form.nameError)).toBeNull();
    await fireEvent.press(saveButton(true));
    expect(screen.getByText(COPY.form.nameError)).toBeTruthy();
    expect(fake.writes).toHaveLength(0);
    expect(mockBack).not.toHaveBeenCalled();
    // Spaces are not a name.
    await typeName('   ');
    expect(saveButton(true)).toBeTruthy();
    await typeName('Thai takeout');
    expect(saveButton(false)).toBeTruthy();
    expect(screen.queryByText(COPY.form.nameError)).toBeNull();
  });

  it('a double tap on Save writes once', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    const real = fake.write.bind(fake);
    let finish: () => Promise<void> = () => Promise.resolve();
    jest.spyOn(fake, 'write').mockImplementationOnce(
      (draft) =>
        new Promise((resolve) => {
          finish = async () => resolve(await real(draft));
        }),
    );
    await fireEvent.press(saveButton(false));
    await fireEvent.press(screen.getByRole('button', { name: 'Save', busy: true }));
    await act(async () => finish());
    // Still ignored after the write answered: the form is closing.
    await fireEvent.press(screen.getByRole('button', { name: 'Save', busy: true }));
    expect(types(fake)).toEqual([OP.IDEA_CREATE]);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('Save called twice before the screen re-renders writes once', async () => {
    const probe: { current: IdeaForm | null } = { current: null };
    const fake = createFakeSession();
    await renderWithSession(wrap(<SaveProbe out={probe} />), fake);
    await act(async () => probe.current?.dispatch({ type: 'name', value: 'Thai takeout' }));
    await act(async () => {
      probe.current?.save();
      probe.current?.save();
    });
    expect(types(fake)).toEqual([OP.IDEA_CREATE]);
  });

  it('Save shows its loading state at once and ignores presses while the write is pending', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    const real = fake.write.bind(fake);
    let finish: () => Promise<void> = () => Promise.resolve();
    jest.spyOn(fake, 'write').mockImplementationOnce(
      (draft) =>
        new Promise((resolve) => {
          finish = async () => resolve(await real(draft));
        }),
    );
    await fireEvent.press(saveButton(false));
    expect(screen.getByRole('button', { name: 'Save', busy: true })).toBeTruthy();
    // Close is ignored while the write runs, so the person cannot leave a write half sent.
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(mockBack).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('save success writes ideaCreate with only the touched fields and closes with the Added toast', async () => {
    const { fake } = await openNew();
    await typeName('  Thai takeout ');
    await fireEvent.press(screen.getByTestId('field-cost-$$$'));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addLinkNotes }));
    await fireEvent.changeText(
      screen.getByLabelText(COPY.extra.linkLabel),
      'https://example.com/m',
    );
    await fireEvent.press(saveButton(false));
    expect(fake.writes).toHaveLength(1);
    const draft = fake.writes[0];
    expect(draft?.type).toBe(OP.IDEA_CREATE);
    // The name is trimmed, the touched cost and the link go; the untouched kind defaults do not.
    expect(draft?.payload).toEqual({
      kind: 'eat',
      fields: { name: 'Thai takeout', cost: '$$$', link: 'https://example.com/m' },
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Added Thai takeout.')).toBeTruthy();
    expect(screen.getByTestId('toast-action')).toBeTruthy();
    expect(getDraft('new')).toBeUndefined();
    expect(pendingSaves.snapshot().size).toBe(0);
  });

  it('Undo on the toast writes ideaDelete', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    const id = opKey(SELF_DEVICE, 1);
    await fireEvent.press(screen.getByTestId('toast-action'));
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.IDEA_DELETE]);
    expect(fake.writes[1]?.payload).toEqual({ idea: id });
    expect(ideaView(fake.model(), id)?.deleted).toBe(true);
  });

  it('not_started keeps the form open with the text and shows the message', async () => {
    const { fake } = await openNew();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'not_started' });
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    expect(screen.getByText(COPY.saveFailed)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(name().props.value).toBe('Thai takeout');
    expect(screen.queryByText(/^Added /)).toBeNull();
    // Save works again, and the retry writes once more and closes.
    expect(saveButton(false)).toBeTruthy();
    await fireEvent.press(saveButton(false));
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.IDEA_CREATE]);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(COPY.saveFailed)).toBeNull();
  });

  it('an invalid draft keeps the form with the generic message', async () => {
    const { fake } = await openNew();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'invalid_draft' });
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    expect(screen.getByText(COPY.saveFailed)).toBeTruthy();
    expect(name().props.value).toBe('Thai takeout');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('payload_too_large names the notes', async () => {
    const { fake } = await openNew();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'payload_too_large' });
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addLinkNotes }));
    await fireEvent.changeText(screen.getByLabelText(COPY.extra.notesLabel), 'Ask for extra lime');
    await fireEvent.press(saveButton(false));
    expect(screen.getByText(COPY.extra.notesTooLong)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(name().props.value).toBe('Thai takeout');
    expect(screen.getByLabelText(COPY.extra.notesLabel).props.value).toBe('Ask for extra lime');
    // Typing in the notes clears the message that named them.
    await fireEvent.changeText(screen.getByLabelText(COPY.extra.notesLabel), 'Extra lime');
    expect(screen.queryByText(COPY.extra.notesTooLong)).toBeNull();
  });

  it('payload_too_large without notes names the name', async () => {
    const { fake } = await openNew();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'payload_too_large' });
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    expect(screen.getByText(COPY.extra.nameTooLong)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('a name the form rejects is not written', async () => {
    const { fake } = await openNew();
    await typeName('x'.repeat(121));
    await fireEvent.press(saveButton(false));
    expect(fake.writes).toHaveLength(0);
    expect(screen.getByText(COPY.extra.nameTooLong)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('the labels row shows the labels as words and Edit labels opens the picker with the form labels', async () => {
    await openNew();
    expect(screen.getByText(COPY.form.sections.labels)).toBeTruthy();
    expect(screen.getByTestId('labels-summary').props.children).toBe(COPY.extra.noLabels);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.editLabels }));
    expect(mockPush).toHaveBeenCalledWith('/labels?mode=attach');
    expect(labelPick.owner()).toBe('new');
    expect(labelPick.get()).toEqual([]);
    // The picker's choices come back into the form, a new label as a placeholder.
    await act(async () => labelPick.set(['std:alcohol', 'new:Rainy day']));
    expect(screen.getByTestId('labels-summary').props.children).toBe('Alcohol, Rainy day');
    expect(getDraft('new')?.labels).toEqual(['std:alcohol', 'new:Rainy day']);
  });

  it('a picker answer for another form does not touch this one', async () => {
    await openNew();
    await act(async () => labelPick.begin('some-other-idea', ['std:alcohol']));
    expect(screen.getByTestId('labels-summary').props.children).toBe(COPY.extra.noLabels);
  });

  it('Edit labels is disabled when the copy is read-only', async () => {
    await openNew(createFakeSession({ mode: 'readonly' }));
    expect(
      screen.getByRole('button', { name: COPY.extra.editLabels, disabled: true }),
    ).toBeTruthy();
  });

  it('a saved idea whose label attach fails closes with the partial toast', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.editLabels }));
    await act(async () => labelPick.set(['std:alcohol']));
    fake.scriptWhere(isType(OP.LABEL_ADD), { ok: false, reason: 'not_started' });
    await fireEvent.press(saveButton(false));
    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.LABEL_ADD]);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText(COPY.extra.labelNotAdded('Alcohol'))).toBeTruthy();
    expect(screen.queryByText(COPY.saveFailed)).toBeNull();
  });

  it('a new label made in the picker is created when the form saves', async () => {
    const { fake } = await openNew();
    await typeName('Board games');
    await act(async () => labelPick.begin('new', ['new:Rainy day']));
    await fireEvent.press(saveButton(false));
    expect(types(fake)).toEqual([OP.LABEL_CREATE, OP.IDEA_CREATE, OP.LABEL_ADD]);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe('Save in the iOS header', () => {
  const headerSave = () => screen.getByTestId('form-save');

  beforeEach(() => {
    Platform.OS = 'ios';
  });

  it('is the only Save, and the pinned footer button is gone', async () => {
    await openNew();
    expect(screen.getAllByTestId('form-save')).toHaveLength(1);
    expect(within(screen.getByTestId('native-header')).getByTestId('form-save')).toBeTruthy();
  });

  it('stays pressable with an empty name, and a press shows "Give it a name" and writes nothing', async () => {
    const { fake } = await openNew();
    expect(headerSave().props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(headerSave());
    expect(screen.getByText(COPY.form.nameError)).toBeTruthy();
    expect(fake.writes).toHaveLength(0);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('writes once however often it is pressed, disables itself while the write runs, then closes', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    const real = fake.write.bind(fake);
    let finish: () => Promise<void> = () => Promise.resolve();
    jest.spyOn(fake, 'write').mockImplementationOnce(
      (draft) =>
        new Promise((resolve) => {
          finish = async () => resolve(await real(draft));
        }),
    );
    await fireEvent.press(headerSave());
    expect(headerSave().props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(headerSave());
    // Close is ignored while the write runs.
    await fireEvent.press(screen.getByTestId('form-close'));
    expect(mockBack).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(types(fake)).toEqual([OP.IDEA_CREATE]);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('is disabled when the copy is read-only, and the failure message shows under the header', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    await act(async () => fake.setMode('readonly'));
    expect(headerSave().props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText(COPY.extra.readOnly)).toBeTruthy();
  });

  it('shows why a save failed in the form body, as the Android footer does', async () => {
    const { fake } = await openNew();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'not_started' });
    await typeName('Thai takeout');
    await fireEvent.press(headerSave());
    expect(screen.getByTestId('form-message')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });
});

describe('a save that may not have landed', () => {
  it('maybe_saved closes and the card shows "Checking that this saved"', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 1n });
    const form = await openNew(fake);
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    expect(fake.writes).toHaveLength(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^Added /)).toBeNull();
    const pending = [...pendingSaves.snapshot().values()];
    expect(pending).toHaveLength(1);
    expect(pending[0]?.ideaId).toBe(opKey(SELF_DEVICE, 1));
    expect(pending[0]?.name).toBe('Thai takeout');
    expect(getDraft('new')).toBeUndefined();
    await act(async () => form.unmount());
    await renderWithSession(wrap(<Ideas />), fake);
    expect(screen.getByText(COPY.unconfirmedTitle)).toBeTruthy();
    expect(screen.getByText('Thai takeout')).toBeTruthy();
  });

  it('maybe_saved with a chosen label tells the person the label was not added', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 1n });
    await openNew(fake);
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.editLabels }));
    await act(async () => labelPick.set(['std:alcohol']));
    await fireEvent.press(saveButton(false));
    expect(types(fake)).toEqual([OP.IDEA_CREATE]);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText(COPY.extra.labelNotAdded('Alcohol'))).toBeTruthy();
  });

  it('maybe_saved with no label chosen shows no label notice', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 1n });
    await openNew(fake);
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    expect(screen.queryByText(/Could not add the label/)).toBeNull();
  });

  it('a maybe_saved that never appears reopens the form with the same text and the Add again message', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'maybe_saved', counter: 1n });
    const form = await openNew(fake);
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addLinkNotes }));
    await fireEvent.changeText(screen.getByLabelText(COPY.extra.notesLabel), 'Extra lime');
    await fireEvent.press(screen.getByTestId('field-cost-$$$'));
    await fireEvent.press(saveButton(false));
    await act(async () => form.unmount());

    jest.useFakeTimers();
    await renderWithSession(wrap(<Ideas />), fake);
    await act(async () => jest.advanceTimersByTime(19_999));
    expect(screen.queryByText(/Could not confirm/)).toBeNull();
    await act(async () => jest.advanceTimersByTime(1));
    expect(
      screen.getByText(
        'Could not confirm that Thai takeout saved. If it is missing, add it again.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addAgain }));
    expect(mockPush).toHaveBeenLastCalledWith('/idea/new');

    // The route the push opens takes the stashed text: the name, the notes and the cost come back.
    jest.useRealTimers();
    await act(async () => screen.unmount());
    await openNew(fake);
    expect(name().props.value).toBe('Thai takeout');
    expect(screen.getByLabelText(COPY.extra.notesLabel).props.value).toBe('Extra lime');
    expect(screen.getByRole('radio', { name: '$$$', checked: true })).toBeTruthy();
    // It is taken once: the next new form starts empty.
    await act(async () => screen.unmount());
    clearDraft('new');
    await openNew(fake);
    expect(name().props.value).toBe('');
  });

  it('Add again with a plain name from the stash fills the name', async () => {
    pendingSaves.stashRetry('Thai takeout, extra spicy');
    await openNew();
    expect(name().props.value).toBe('Thai takeout, extra spicy');
  });

  it('an edit that comes back maybe_saved stays open and can be tried again', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai', cost: '$$' });
    fake.scriptWhere(isType(OP.IDEA_EDIT), { ok: false, reason: 'maybe_saved', counter: 9n });
    await openEdit(fake, id);
    await fireEvent.press(screen.getByTestId('field-cost-$$$'));
    await fireEvent.press(saveButton(false));
    expect(screen.getByText(COPY.extra.editUnconfirmed)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(pendingSaves.snapshot().size).toBe(0);
    await fireEvent.press(saveButton(false));
    expect(types(fake)).toEqual([OP.IDEA_EDIT, OP.IDEA_EDIT]);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe('a session that cannot write', () => {
  it('the session turning read_only while the form is open keeps the text, shows the read-only notice and disables Save', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    expect(screen.queryByText(COPY.extra.readOnly)).toBeNull();
    await act(async () => fake.setMode('readonly'));
    expect(screen.getByText(COPY.extra.readOnly)).toBeTruthy();
    expect(name().props.value).toBe('Thai takeout');
    expect(saveButton(true)).toBeTruthy();
    await fireEvent.press(saveButton(true));
    expect(fake.writes).toHaveLength(0);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('a lost session is treated the same way', async () => {
    const { fake } = await openNew();
    await typeName('Thai takeout');
    await act(async () => fake.setMode('lost'));
    expect(screen.getByText(COPY.extra.readOnly)).toBeTruthy();
    expect(saveButton(true)).toBeTruthy();
  });

  it('a write answered read_only keeps the text, shows the notice and disables Save', async () => {
    const { fake } = await openNew();
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'space_deleted' });
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    expect(screen.getByText(COPY.extra.readOnly)).toBeTruthy();
    expect(name().props.value).toBe('Thai takeout');
    expect(saveButton(true)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('the edit form disables Delete idea and Change kind when read-only', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai' });
    await openEdit(fake, id);
    await act(async () => fake.setMode('readonly'));
    expect(
      screen.getByRole('button', { name: COPY.extra.deleteIdea, disabled: true }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.form.changeKind, disabled: true })).toBeTruthy();
  });
});

describe('leaving the form', () => {
  const lastPrevent = (): boolean | undefined => mockPreventRemove.mock.lastCall?.[0];

  it('a dirty form holds the sheet and shows the discard prompt with the two buttons', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await openNew();
    // Clean: the sheet can be dragged down.
    expect(lastPrevent()).toBe(false);
    await typeName('Thai takeout');
    expect(lastPrevent()).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[0]).toBe(COPY.discard.title);
    const buttons = alertButtons();
    expect(buttons.map((b) => b.text)).toEqual([COPY.discard.keep, COPY.discard.action]);
    expect(buttons[0]?.style).toBe('cancel');
    expect(buttons[1]?.style).toBe('destructive');
    expect(mockBack).not.toHaveBeenCalled();
    // Emptying the name makes it clean again.
    await typeName('');
    expect(lastPrevent()).toBe(false);
  });

  it('a swipe down on a dirty form asks the same discard question, and Discard lets it go', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await openNew();
    await typeName('Thai takeout');
    // The native swipe is cancelled and the navigator reports it through the prevent-remove callback.
    const onPrevented = mockPreventRemove.mock.lastCall?.[1];
    expect(onPrevented).toBeDefined();
    await act(async () => onPrevented?.());
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[0]).toBe(COPY.discard.title);
    expect(mockBack).not.toHaveBeenCalled();
    const discard = alertButtons().find((b) => b.text === COPY.discard.action);
    await act(async () => discard?.onPress?.());
    // Prevention is lifted before the sheet goes, or the navigator would stop it again.
    expect(mockDisablePrevention).toHaveBeenCalledTimes(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockDisablePrevention.mock.invocationCallOrder[0]).toBeLessThan(
      mockBack.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('Keep editing returns to the form with the text intact', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await openNew();
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    const keep = alertButtons().find((b) => b.text === COPY.discard.keep);
    keep?.onPress?.();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockBack).not.toHaveBeenCalled();
    expect(name().props.value).toBe('Thai takeout');
    expect(getDraft('new')?.name).toBe('Thai takeout');
  });

  it('Discard idea closes the form and drops the draft', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { fake } = await openNew();
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    await act(async () =>
      alertButtons()
        .find((b) => b.text === COPY.discard.action)
        ?.onPress?.(),
    );
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(getDraft('new')).toBeUndefined();
    expect(fake.writes).toHaveLength(0);
  });

  it('a clean form closes at once with no prompt', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await openNew();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(alert).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('the Android back button shows the same prompt when dirty and lets a clean form go', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    type BackHandlerFn = Parameters<typeof BackHandler.addEventListener>[1];
    const handlers: BackHandlerFn[] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
    await openNew();
    const back = (): boolean | null | undefined => handlers.at(-1)?.({} as never);
    expect(back()).toBe(false);
    expect(alert).not.toHaveBeenCalled();
    await typeName('Thai takeout');
    expect(back()).toBe(true);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[0]).toBe(COPY.discard.title);
  });

  it('an edit prompt says changes, not the idea', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai' });
    await openEdit(fake, id);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(alert).not.toHaveBeenCalled();
    await typeName('Pad see ew');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(alert.mock.calls[0]?.[0]).toBe(COPY.extra.discardChanges.title);
    expect(alertButtons().map((b) => b.text)).toEqual([
      COPY.extra.discardChanges.keep,
      COPY.extra.discardChanges.action,
    ]);
  });

  it('backgrounding and returning keeps the draft', async () => {
    const first = await openNew();
    await typeName('Thai takeout');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addLinkNotes }));
    await fireEvent.changeText(screen.getByLabelText(COPY.extra.notesLabel), 'Extra lime');
    await fireEvent.press(screen.getByTestId('kind-do'));
    // The route is rebuilt (the app was backgrounded and the sheet remounted).
    await act(async () => first.unmount());
    await openNew(first.fake);
    expect(name().props.value).toBe('Thai takeout');
    expect(screen.getByLabelText(COPY.extra.notesLabel).props.value).toBe('Extra lime');
    expect(screen.getByRole('radio', { name: 'Do', checked: true })).toBeTruthy();
    expect(saveButton(false)).toBeTruthy();
  });

  it('a saved form does not come back as a draft', async () => {
    const first = await openNew();
    await typeName('Thai takeout');
    await fireEvent.press(saveButton(false));
    await act(async () => first.unmount());
    await openNew();
    expect(name().props.value).toBe('');
  });
});

describe('link and notes', () => {
  it('a non-https link is not tappable and https opens the system browser', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openNew();
    // One collapsed row: neither field is drawn until it is opened.
    expect(screen.queryByLabelText(COPY.extra.linkLabel)).toBeNull();
    expect(screen.queryByLabelText(COPY.extra.notesLabel)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addLinkNotes }));
    const link = (): ReturnType<typeof screen.getByLabelText> =>
      screen.getByLabelText(COPY.extra.linkLabel);
    expect(screen.getByLabelText(COPY.extra.notesLabel).props.multiline).toBe(true);

    for (const bad of ['ftp://files.example.com/a', 'javascript:alert(1)', 'example.com/menu']) {
      await fireEvent.changeText(link(), bad);
      expect(screen.queryByRole('button', { name: COPY.extra.openLink })).toBeNull();
      expect(screen.getByText(COPY.extra.linkInvalid)).toBeTruthy();
    }
    expect(open).not.toHaveBeenCalled();

    await fireEvent.changeText(link(), 'https://example.com/menu');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.openLink }));
    expect(open).toHaveBeenCalledWith('https://example.com/menu');
    await fireEvent.changeText(link(), 'http://example.com/menu');
    expect(screen.getByRole('button', { name: COPY.extra.openLink })).toBeTruthy();
  });

  it('a link that will not open says so', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    await openNew();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.addLinkNotes }));
    await fireEvent.changeText(screen.getByLabelText(COPY.extra.linkLabel), 'https://example.com');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.openLink }));
    expect(screen.getByText(COPY.extra.linkOpenFailed)).toBeTruthy();
  });

  it('an edit opens the row when the idea already has a link or notes', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai', notes: 'No peanuts' });
    await openEdit(fake, id);
    expect(screen.getByLabelText(COPY.extra.notesLabel).props.value).toBe('No peanuts');
  });
});

describe('editing an idea', () => {
  it('edit sends only changed fields', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai', cost: '$$', cuisine: 'Thai' });
    await openEdit(fake, id);
    await fireEvent.press(screen.getByTestId('field-cost-$$$'));
    await fireEvent.press(saveButton(false));
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.type).toBe(OP.IDEA_EDIT);
    expect(fake.writes[0]?.payload).toEqual({ idea: id, fields: { cost: '$$$' } });
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(getDraft(id)).toBeUndefined();
    expect(ideaView(fake.model(), id)?.fields['cost']).toBe('$$$');
  });

  it('edit with nothing changed closes without a write', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai' });
    await openEdit(fake, id);
    await fireEvent.press(saveButton(false));
    expect(fake.writes).toHaveLength(0);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('Delete idea writes ideaDelete and shows Deleted with Undo', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai' });
    await openEdit(fake, id);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.deleteIdea }));
    expect(types(fake)).toEqual([OP.IDEA_DELETE]);
    expect(fake.writes[0]?.payload).toEqual({ idea: id });
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText(deletedToast('Pad thai'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('toast-action'));
    expect(types(fake)).toEqual([OP.IDEA_DELETE, OP.IDEA_RESTORE]);
    expect(ideaView(fake.model(), id)?.deleted).toBe(false);
  });

  it('Delete idea called twice before the screen re-renders writes once', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai' });
    const probe = await openEditProbe(fake, id);
    await act(async () => {
      probe.current?.actions.remove();
      probe.current?.actions.remove();
    });
    expect(types(fake)).toEqual([OP.IDEA_DELETE]);
  });

  it('a delete that fails keeps the form open', async () => {
    const fake = createFakeSession();
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai' });
    fake.scriptWhere(isType(OP.IDEA_DELETE), { ok: false, reason: 'not_started' });
    await openEdit(fake, id);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.deleteIdea }));
    expect(screen.getByText(COPY.saveFailed)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(name().props.value).toBe('Pad thai');
  });
});

describe('changing the kind', () => {
  async function seedWithReaction(fake: FakeSession): Promise<string> {
    const id = await seedIdea(fake, 'eat', { name: 'Pad thai', cost: '$$' });
    await fake.write(fake.drafts().reactionSet(Number(fake.nowMs()), id, 'love'));
    fake.writes.length = 0;
    return id;
  }

  async function startChange(fake: FakeSession, id: string, to: string) {
    await openEdit(fake, id);
    await fireEvent.press(screen.getByRole('button', { name: COPY.form.changeKind }));
    await fireEvent.press(screen.getByRole('radio', { name: to }));
  }

  it('Change kind shows the reaction-reset line, creates the new idea, deletes the old and Undo restores', async () => {
    const fake = createFakeSession();
    const id = await seedWithReaction(fake);
    await openEdit(fake, id);
    expect(screen.queryByText(COPY.form.changeKindHint)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.form.changeKind }));
    // The line is on screen before the confirm button is pressed.
    expect(screen.getByText(COPY.form.changeKindHint)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Eat' })).toBeNull();
    expect(screen.getByRole('button', { name: COPY.form.changeKind, disabled: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Watch' }));
    await fireEvent.press(
      screen.getByRole('button', { name: COPY.extra.changeKindConfirm('Watch') }),
    );

    expect(types(fake)).toEqual([OP.IDEA_CREATE, OP.REACTION_SET, OP.IDEA_DELETE]);
    expect(fake.writes[0]?.payload).toMatchObject({ kind: 'watch', fields: { name: 'Pad thai' } });
    const newId = opKey(SELF_DEVICE, 3);
    expect(fake.writes[2]?.payload).toEqual({ idea: id });
    expect(ideaView(fake.model(), id)?.deleted).toBe(true);
    expect(ideaView(fake.model(), newId)?.kind).toBe('watch');
    expect(reactionView(fake.model(), newId, 0).mine).toBe('love');
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText(COPY.extra.kindChanged('Pad thai', 'Watch'))).toBeTruthy();

    await fireEvent.press(screen.getByTestId('toast-action'));
    expect(types(fake).slice(3)).toEqual([OP.IDEA_RESTORE, OP.IDEA_DELETE]);
    expect(ideaView(fake.model(), id)?.deleted).toBe(false);
    expect(ideaView(fake.model(), newId)?.deleted).toBe(true);
    expect(listIdeas(fake.model()).map((v) => v.id)).toEqual([id]);
  });

  it('Change kind carries what the person typed but has not saved', async () => {
    const fake = createFakeSession();
    const id = await seedWithReaction(fake);
    await startChange(fake, id, 'Do');
    await typeName('Pad see ew');
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.changeKindConfirm('Do') }));
    expect(fake.writes[0]?.payload).toMatchObject({ kind: 'do', fields: { name: 'Pad see ew' } });
  });

  it('Change kind confirmed twice before the screen re-renders writes once', async () => {
    const fake = createFakeSession();
    const id = await seedWithReaction(fake);
    const probe = await openEditProbe(fake, id);
    await act(async () => probe.current?.actions.choose('watch'));
    await act(async () => {
      probe.current?.actions.confirm();
      probe.current?.actions.confirm();
    });
    expect(types(fake).filter((t) => t === OP.IDEA_CREATE)).toHaveLength(1);
  });

  it('a create that did not start keeps the old idea and lets the person try again', async () => {
    const fake = createFakeSession();
    const id = await seedWithReaction(fake);
    fake.scriptWhere(isType(OP.IDEA_CREATE), { ok: false, reason: 'not_started' });
    await startChange(fake, id, 'Watch');
    await fireEvent.press(
      screen.getByRole('button', { name: COPY.extra.changeKindConfirm('Watch') }),
    );
    expect(screen.getByText(COPY.saveFailed)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(listIdeas(fake.model()).map((v) => v.id)).toEqual([id]);
    await fireEvent.press(
      screen.getByRole('button', { name: COPY.extra.changeKindConfirm('Watch') }),
    );
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'maybe_saved on the create',
      OP.IDEA_CREATE,
      { ok: false, reason: 'maybe_saved', counter: 7n },
    ],
    ['a reaction that did not copy', OP.REACTION_SET, { ok: false, reason: 'not_started' }],
    ['a delete that did not start', OP.IDEA_DELETE, { ok: false, reason: 'not_started' }],
  ] as const)(
    'with %s the form stays open, says a second copy may exist and offers no silent retry',
    async (_label, op, outcome) => {
      const fake = createFakeSession();
      const id = await seedWithReaction(fake);
      fake.scriptWhere(isType(op), outcome);
      await startChange(fake, id, 'Watch');
      await fireEvent.press(
        screen.getByRole('button', { name: COPY.extra.changeKindConfirm('Watch') }),
      );
      expect(screen.getByText(COPY.extra.secondCopy)).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
      expect(name().props.value).toBe('Pad thai');
      // No confirm button is left to press a second time.
      expect(
        screen.queryByRole('button', { name: COPY.extra.changeKindConfirm('Watch') }),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: COPY.form.changeKind })).toBeNull();
      if (op === OP.IDEA_CREATE) {
        // An unconfirmed create is never followed by a delete of the old idea.
        expect(types(fake)).not.toContain(OP.IDEA_DELETE);
      }
      expect(ideaView(fake.model(), id)?.deleted).toBe(false);
    },
  );
});
