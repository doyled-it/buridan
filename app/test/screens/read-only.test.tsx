// Task 29: read-only rendering across the ideas screens, over the fake session. A read-only copy, a
// lost session and a session that turns read-only under an open screen all lose every write control
// and show the one notice, while the list keeps rendering the model.

import { act, fireEvent, screen } from '@testing-library/react-native';
import { Platform, View } from 'react-native';
import ReactNative from 'react-native';
import { opKey } from '@buridan/core';
import type { FieldName, FieldValue, Kind } from '@buridan/core';
import EditIdea from '../../src/app/idea/[id]';
import NewIdea from '../../src/app/idea/new';
import Ideas from '../../src/app/(tabs)/ideas';
import { resetCardModelCache } from '../../src/ideas/components/IdeaCard';
import { LabelsPanel } from '../../src/ideas/components/LabelsPanel';
import { COPY } from '../../src/ideas/copy';
import { clearDraft } from '../../src/ideas/draft-store';
import { labelPick } from '../../src/ideas/label-pick';
import { pendingSaves } from '../../src/ideas/pending-saves';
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
const mockParams: { current: Record<string, string | string[]> } = { current: {} };
jest.mock('expo-router', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ back: mockBack, push: mockPush }),
    useLocalSearchParams: () => mockParams.current,
    useNavigation: () => ({ setOptions: jest.fn() }),
    useFocusEffect: (cb: () => void) => {
      R.useEffect(() => cb(), [cb]);
    },
  };
});

const realOS = Platform.OS;
const realVersion = Platform.Version;

beforeEach(() => {
  jest.clearAllMocks();
  mockFontScale(1);
  mockParams.current = {};
  clearDraft('new');
  labelPick.begin('none', []);
  ideasQuery.set('');
  ideasLabelFilter.set([]);
  resetCardModelCache();
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: '15', configurable: true });
  jest.spyOn(View.prototype, 'measureInWindow').mockImplementation((...args: unknown[]) => {
    (args[0] as (x: number, y: number, w: number, h: number) => void)(250, 300, 76, 58);
  });
  jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(undefined);
});

afterEach(() => {
  restoreFontScale();
  Platform.OS = realOS;
  Object.defineProperty(Platform, 'Version', { value: realVersion, configurable: true });
  pendingSaves.snapshot().forEach((p) => pendingSaves.remove(p.ideaId));
  jest.restoreAllMocks();
});

const wrap = (node: React.ReactElement) => (
  <ThemeProvider scheme="light">
    <ToastHost>{node}</ToastHost>
  </ThemeProvider>
);

async function add(
  s: FakeSession,
  kind: Kind,
  fields: Partial<Record<FieldName, FieldValue>>,
): Promise<string> {
  const r = await s.write(s.drafts().ideaCreate(Number(s.nowMs()), kind, fields));
  if (!r.ok) throw new Error('create failed');
  return opKey(SELF_DEVICE, Number(r.counter));
}

describe('the Ideas tab', () => {
  it('mode readonly renders the full list with no add, FAB, reaction button, swipe, edit route or label rename', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    const id = await add(fake, 'eat', { name: 'Thai takeout' });
    await add(fake, 'do', { name: 'Bowling' });
    fake.setMode('readonly');
    await renderWithSession(wrap(<Ideas />), fake);
    // The whole model is there.
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    expect(screen.getByText('Bowling')).toBeTruthy();
    // The notice sits in the banner slot, announced as a polite status region.
    const notice = screen.getByTestId('read-only-notice');
    expect(notice.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByText(COPY.extra.readOnly)).toBeTruthy();
    // No way to write from the list.
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByTestId('add-idea')).toBeNull();
    expect(screen.queryByTestId('reaction-button')).toBeNull();
    expect(screen.queryByTestId(`swipe-row-${id}`)).toBeNull();
    expect(screen.queryByTestId('starter-link')).toBeNull();
    // A tap on a card does not open the edit route.
    await fireEvent.press(screen.getByLabelText(/Thai takeout/));
    expect(mockPush).not.toHaveBeenCalled();
    // The label sheet shows no rename (a read-only list still filters by label).
    await renderWithSession(
      wrap(<LabelsPanel mode="manage" selected={[]} onChange={jest.fn()} />),
      fake,
    );
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
    expect(screen.queryByTestId('label-new')).toBeNull();
  });

  it('the list keeps rendering the model from a lost session', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await add(fake, 'watch', { name: 'Heat' });
    await renderWithSession(wrap(<Ideas />), fake);
    expect(screen.queryByTestId('read-only-notice')).toBeNull();
    await act(async () => fake.setMode('lost'));
    expect(screen.getByText('Thai takeout')).toBeTruthy();
    expect(screen.getByText('Heat')).toBeTruthy();
    expect(screen.getByTestId('read-only-notice')).toBeTruthy();
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByTestId('reaction-button')).toBeNull();
  });

  it('a non-normal boot shows no write control and the notice', async () => {
    const fake = createFakeSession({ partnerName: 'Alex' });
    await add(fake, 'eat', { name: 'Thai takeout' });
    await renderWithSession(wrap(<Ideas />), fake);
    await act(async () => fake.setMode('solo', 'mismatch'));
    expect(screen.getByTestId('read-only-notice')).toBeTruthy();
    expect(screen.queryByTestId('add-idea-fab')).toBeNull();
    expect(screen.queryByTestId('reaction-button')).toBeNull();
  });
});

describe('the form routes', () => {
  it('an open form turns read-only when setMode(readonly) is called and Save is disabled', async () => {
    const fake = createFakeSession();
    await renderWithSession(wrap(<NewIdea />), fake);
    await fireEvent.changeText(screen.getByLabelText(COPY.form.sections.name), 'Thai takeout');
    expect(screen.queryByTestId('read-only-notice')).toBeNull();
    expect(screen.getByRole('button', { name: COPY.form.save, disabled: false })).toBeTruthy();
    await act(async () => fake.setMode('readonly'));
    const notice = screen.getByTestId('read-only-notice');
    expect(notice.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByRole('button', { name: COPY.form.save, disabled: true })).toBeTruthy();
    expect(screen.getByLabelText(COPY.form.sections.name).props.value).toBe('Thai takeout');
    expect(screen.getByLabelText(COPY.form.sections.name).props.editable).toBe(false);
    expect(fake.writes).toHaveLength(0);
  });

  it('the edit route opened on a read-only copy is a read-only view of the idea, not an error', async () => {
    const fake = createFakeSession();
    const id = await add(fake, 'eat', { name: 'Pad thai', notes: 'No peanuts' });
    fake.setMode('readonly');
    mockParams.current = { id };
    await renderWithSession(wrap(<EditIdea />), fake);
    expect(screen.queryByTestId('idea-not-found')).toBeNull();
    expect(screen.getByTestId('read-only-notice')).toBeTruthy();
    const name = screen.getByLabelText(COPY.form.sections.name);
    expect(name.props.value).toBe('Pad thai');
    expect(name.props.editable).toBe(false);
    expect(screen.queryByTestId('form-save')).toBeNull();
    expect(screen.queryByTestId('delete-idea')).toBeNull();
    expect(screen.queryByTestId('change-kind')).toBeNull();
    expect(screen.getByTestId('form-close')).toBeTruthy();
  });
});

describe('the labels sheet', () => {
  it('an open labels sheet hides rename and remove when the session goes read-only', async () => {
    const fake = createFakeSession();
    await renderWithSession(
      wrap(<LabelsPanel mode="manage" selected={[]} onChange={jest.fn()} />),
      fake,
    );
    expect(screen.queryAllByLabelText(/^Rename /).length).toBeGreaterThan(0);
    expect(screen.getByTestId('label-new')).toBeTruthy();
    await act(async () => fake.setMode('readonly'));
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
    expect(screen.queryByTestId('label-new')).toBeNull();
    expect(screen.queryByTestId('label-remove')).toBeNull();
  });
});
