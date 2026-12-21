// The add and edit routes (Task 25): what they read from the URL and the session, and the Close
// button. Save, discard, delete and Change kind are in idea-form-save.test.tsx (Task 26).

import { fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { opKey } from '@buridan/core';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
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
    useNavigation: () => ({ setOptions: jest.fn() }),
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
afterEach(restoreFontScale);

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
