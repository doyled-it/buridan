// The add and edit routes (Task 25): what they read from the URL and the session, and the Close
// button. Save, discard, delete and Change kind are in idea-form-save.test.tsx (Task 26).

import { fireEvent, screen, within } from '@testing-library/react-native';
import { Alert, Platform } from 'react-native';
import { opKey } from '@buridan/core';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
import LabelsRoute from '../../src/app/labels';
import StarterRoute from '../../src/app/starter';
import { COPY } from '../../src/ideas/copy';
import { clearDraft } from '../../src/ideas/draft-store';
import { ThemeProvider } from '../../src/theme/theme';
import { ToastHost } from '../../src/ui/ToastHost';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ back: mockBack }),
    useLocalSearchParams: () => mockParams.current,
    usePreventRemove: () => jest.fn(),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockParams.current = {};
  clearDraft('new');
});
const realOS = Platform.OS;
afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
});

const wrap = (node: React.ReactElement) => (
  <ThemeProvider scheme="light">
    <ToastHost>{node}</ToastHost>
  </ThemeProvider>
);

describe('idea routes', () => {
  it('new reads filterKind and initialName, and a form with a name asks before Close', async () => {
    mockParams.current = { filterKind: 'watch', initialName: 'Dune' };
    await renderWithSession(wrap(<NewIdea />));
    expect(screen.getByText(COPY.form.newTitle)).toBeTruthy();
    expect(screen.getByLabelText('Name').props.value).toBe('Dune');
    expect(screen.getByRole('radio', { name: 'Watch', checked: true })).toBeTruthy();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('new Close goes back at once when nothing was typed', async () => {
    await renderWithSession(wrap(<NewIdea />));
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('new ignores an unknown filterKind', async () => {
    mockParams.current = { filterKind: 'sleep' };
    await renderWithSession(wrap(<NewIdea />));
    expect(screen.getByRole('radio', { name: 'Eat', checked: true })).toBeTruthy();
  });

  it('edit shows the saved idea with its kind fixed', async () => {
    const fake = createFakeSession();
    const r = await fake.write(fake.drafts().ideaCreate(1, 'do', { name: 'Hike', place: 'home' }));
    if (!r.ok) throw new Error('create failed');
    mockParams.current = { id: opKey(SELF_DEVICE, Number(r.counter)) };
    await renderWithSession(wrap(<EditIdea />), fake);
    expect(screen.getByText(COPY.extra.editTitle)).toBeTruthy();
    expect(screen.getByLabelText('Name').props.value).toBe('Hike');
    expect(screen.queryByRole('radio', { name: 'Eat' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Home', checked: true })).toBeTruthy();
  });

  it('edit of an unknown or deleted id shows the not-found state with Close', async () => {
    mockParams.current = { id: opKey(SELF_DEVICE, 99) };
    await renderWithSession(wrap(<EditIdea />));
    expect(screen.getByText(COPY.extra.ideaNotFound)).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.closeForm }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

// What each sheet declares as its header. iOS: system header items (the mock shows them as buttons inside
// `native-header`), no in-page header row and no pinned Save. Android: the in-page header, no native one.
describe('sheet headers', () => {
  const header = () => within(screen.getByTestId('native-header'));

  it('iOS add form: a centred title, Close and Save in the header, and no footer Save', async () => {
    Platform.OS = 'ios';
    await renderWithSession(wrap(<NewIdea />));
    expect(screen.getByTestId('native-header').props.accessibilityHint).toBe(COPY.form.newTitle);
    expect(header().getByTestId('form-close')).toBeTruthy();
    expect(header().getByTestId('form-save')).toBeTruthy();
    expect(screen.getAllByTestId('form-save')).toHaveLength(1);
    expect(screen.getAllByTestId('form-close')).toHaveLength(1);
  });

  it('Android add form: the in-page header and the pinned Save, no native header', async () => {
    Platform.OS = 'android';
    await renderWithSession(wrap(<NewIdea />));
    expect(screen.queryByTestId('native-header')).toBeNull();
    expect(screen.getByText(COPY.form.newTitle)).toBeTruthy();
    expect(screen.getByTestId('form-close')).toBeTruthy();
    expect(screen.getByTestId('form-save')).toBeTruthy();
  });

  it('iOS edit form: Close and Save in the header; an unknown idea has Close only', async () => {
    Platform.OS = 'ios';
    const fake = createFakeSession();
    const r = await fake.write(fake.drafts().ideaCreate(1, 'do', { name: 'Hike', place: 'home' }));
    if (!r.ok) throw new Error('create failed');
    mockParams.current = { id: opKey(SELF_DEVICE, Number(r.counter)) };
    await renderWithSession(wrap(<EditIdea />), fake);
    expect(header().getByTestId('form-close')).toBeTruthy();
    expect(header().getByTestId('form-save')).toBeTruthy();
  });

  it('iOS edit of an idea that is not there has Close and no Save', async () => {
    Platform.OS = 'ios';
    mockParams.current = { id: 'nope' };
    await renderWithSession(wrap(<EditIdea />));
    expect(header().getByTestId('form-close')).toBeTruthy();
    expect(screen.queryByTestId('form-save')).toBeNull();
  });

  it('iOS edit of a read-only copy opens as a view with Close and no Save', async () => {
    Platform.OS = 'ios';
    const fake = createFakeSession();
    const r = await fake.write(fake.drafts().ideaCreate(1, 'do', { name: 'Hike', place: 'home' }));
    if (!r.ok) throw new Error('create failed');
    fake.setMode('readonly');
    mockParams.current = { id: opKey(SELF_DEVICE, Number(r.counter)) };
    await renderWithSession(wrap(<EditIdea />), fake);
    expect(header().getByTestId('form-close')).toBeTruthy();
    expect(screen.queryByTestId('form-save')).toBeNull();
  });

  it('iOS labels sheet: Done in the header, no in-page Done', async () => {
    Platform.OS = 'ios';
    await renderWithSession(wrap(<LabelsRoute />));
    expect(screen.getByTestId('native-header').props.accessibilityHint).toBe(COPY.labels.title);
    expect(header().getByRole('button', { name: COPY.done })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: COPY.done })).toHaveLength(1);
    await fireEvent.press(header().getByRole('button', { name: COPY.done }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('Android labels sheet: the in-page Done, no native header', async () => {
    Platform.OS = 'android';
    await renderWithSession(wrap(<LabelsRoute />));
    expect(screen.queryByTestId('native-header')).toBeNull();
    expect(screen.getByRole('button', { name: COPY.done })).toBeTruthy();
  });

  it('iOS starter sheet: Done in the header, and Keep, Skip and Back stay in the footer', async () => {
    Platform.OS = 'ios';
    await renderWithSession(wrap(<StarterRoute />));
    expect(header().getByTestId('starter-done')).toBeTruthy();
    expect(screen.getAllByTestId('starter-done')).toHaveLength(1);
    expect(await screen.findByTestId('starter-keep')).toBeTruthy();
    expect(screen.getByTestId('starter-skip')).toBeTruthy();
    expect(screen.getByTestId('starter-back')).toBeTruthy();
  });

  it('Android starter sheet: Done in the footer, no native header', async () => {
    Platform.OS = 'android';
    await renderWithSession(wrap(<StarterRoute />));
    expect(screen.queryByTestId('native-header')).toBeNull();
    expect(await screen.findByTestId('starter-keep')).toBeTruthy();
    expect(screen.getByTestId('starter-done')).toBeTruthy();
  });
});
