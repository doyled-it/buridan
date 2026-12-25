// The paired screen (mockup p-paired): the avatar pair, the headline, one card with "Their phone" and a
// one-line "name, model", the sentence, a link to start over. Shared by the inviter and the joiner.

import { fireEvent, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { PairedBody } from '../../src/pairing/components/PairedBody';
import { COPY } from '../../src/pairing/copy';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';
import { createFakeSession } from '../support/fake-session';
import { renderWithSession } from '../support/render';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

beforeEach(() => mockFontScale(1));
afterEach(() => restoreFontScale());

const ANY = { includeHiddenElements: true } as const;

async function open(
  o: { model?: string | null; name?: string; ask?: () => void; running?: boolean } = {},
  scheme: 'light' | 'dark' = 'light',
) {
  await renderWithSession(
    <ThemeProvider scheme={scheme}>
      <PairedBody
        heading="Paired with Sam."
        name={o.name ?? 'Sam'}
        model={o.model === undefined ? 'Pixel 9' : o.model}
        line="Your list is on its way to Sam."
        onStartOver={{ ask: o.ask ?? jest.fn(), running: o.running ?? false }}
      />
    </ThemeProvider>,
    createFakeSession({ selfName: 'Alex' }),
  );
}

describe('PairedBody', () => {
  it('draws the pair: your initial in the circle, the partner in the square', async () => {
    await open();
    expect(screen.getByTestId('avatar-you', ANY)).toHaveTextContent('A');
    expect(screen.getByTestId('avatar-partner', ANY)).toHaveTextContent('S');
  });

  it('holds "Their phone" and one "name, model" line in one card', async () => {
    await open();
    const card = screen.getByTestId('paired-card');
    expect(within(card).getByText(COPY.paired.theirPhone)).toBeTruthy();
    const line = within(card).getByTestId('peer-line');
    expect(line).toHaveTextContent('Sam, Pixel 9');
    expect(within(card).getByTestId('peer-card').props.accessibilityLabel).toBe('Sam, Pixel 9');
  });

  it('leaves the model out, and the comma, when it is not known', async () => {
    await open({ model: null });
    expect(screen.getByTestId('peer-line')).toHaveTextContent(/^Sam$/);
    expect(screen.queryByTestId('peer-model')).toBeNull();
  });

  it('sanitises the name in the line and the avatar', async () => {
    await open({ name: '\u202e\u0007zed' });
    expect(screen.getByTestId('peer-line')).toHaveTextContent('zed, Pixel 9');
    expect(screen.getByTestId('avatar-partner', ANY)).toHaveTextContent('Z');
  });

  it('draws the start over link as a blue link and presses it once', async () => {
    const ask = jest.fn();
    await open({ ask });
    const link = screen.getByRole('button', { name: COPY.extra.notThisPhone });
    await fireEvent.press(link);
    expect(ask).toHaveBeenCalledTimes(1);
    const text = StyleSheet.flatten(within(link).getByText(COPY.extra.notThisPhone).props.style);
    expect(text.color).toBe(colors.light.accentText);
  });

  it('ignores the link while a start over runs', async () => {
    const ask = jest.fn();
    await open({ ask, running: true });
    await fireEvent.press(screen.getByRole('button', { name: COPY.extra.notThisPhone }));
    expect(ask).not.toHaveBeenCalled();
  });

  it('centres its content in the room it has', async () => {
    await open();
    const body = StyleSheet.flatten(screen.getByTestId('paired-body').props.style);
    expect(body.flexGrow).toBe(1);
    expect(body.justifyContent).toBe('center');
  });

  it('uses the dark tokens for the card and the link', async () => {
    await open({}, 'dark');
    const card = StyleSheet.flatten(screen.getByTestId('paired-card').props.style);
    expect(card.backgroundColor).toBe(colors.dark.cardBg);
    const link = screen.getByRole('button', { name: COPY.extra.notThisPhone });
    const text = StyleSheet.flatten(within(link).getByText(COPY.extra.notThisPhone).props.style);
    expect(text.color).toBe(colors.dark.accentText);
  });

  it('drops the avatars at 200 percent text so the sentence keeps its room', async () => {
    mockFontScale(2);
    await open();
    expect(screen.queryByTestId('pair-avatars', ANY)).toBeNull();
    expect(screen.getByTestId('peer-line')).toHaveTextContent('Sam, Pixel 9');
  });
});
