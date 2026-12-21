// The add and edit routes, fields only (Task 25): what they read from the URL and the session, and
// the Close button. Save, discard and delete arrive with Task 26.

import { fireEvent, screen } from '@testing-library/react-native';
import { opKey } from '@buridan/core';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
import { COPY } from '../../src/ideas/copy';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakeSession, SELF_DEVICE } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const mockBack = jest.fn();
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack }),
  useLocalSearchParams: () => mockParams.current,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockParams.current = {};
});
afterEach(restoreFontScale);

const wrap = (node: React.ReactElement) => <ThemeProvider scheme="light">{node}</ThemeProvider>;

describe('idea routes', () => {
  it('new reads filterKind and initialName and Close goes back', async () => {
    mockParams.current = { filterKind: 'watch', initialName: 'Dune' };
    await renderWithSession(wrap(<NewIdea />));
    expect(screen.getByText(COPY.form.newTitle)).toBeTruthy();
    expect(screen.getByLabelText('Name').props.value).toBe('Dune');
    expect(screen.getByRole('radio', { name: 'Watch', checked: true })).toBeTruthy();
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
