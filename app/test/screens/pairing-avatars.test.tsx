import { render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import { PairAvatar, PairAvatars } from '../../src/pairing/components/PairAvatars';
import { colors } from '../../src/theme/colors.generated';
import { ThemeProvider } from '../../src/theme/theme';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const wrap = (node: ReactElement, scheme: 'light' | 'dark' = 'light') => (
  <ThemeProvider scheme={scheme}>{node}</ThemeProvider>
);
const ANY = { includeHiddenElements: true } as const;

describe('PairAvatars', () => {
  it('draws the first letter of each name, uppercased', async () => {
    await render(wrap(<PairAvatars selfName="alex" partnerName="sam" />));
    expect(screen.getByTestId('avatar-you', ANY)).toHaveTextContent('A');
    expect(screen.getByTestId('avatar-partner', ANY)).toHaveTextContent('S');
  });

  it('takes the initial from the sanitised name, never from control or bidi characters', async () => {
    await render(wrap(<PairAvatar who="partner" name={'\u202e\u0007  zed'} />));
    expect(screen.getByTestId('avatar-partner', ANY)).toHaveTextContent('Z');
  });

  it('falls back to a stand-in word when nothing is readable', async () => {
    await render(wrap(<PairAvatars selfName={null} partnerName={'\u202e'} />));
    expect(screen.getByTestId('avatar-you', ANY)).toHaveTextContent('Y');
    expect(screen.getByTestId('avatar-partner', ANY)).toHaveTextContent('Y');
  });

  it('is a circle for you and a rounded square for the partner, 96 pt by default', async () => {
    await render(wrap(<PairAvatars selfName="Alex" partnerName="Sam" />));
    const you = StyleSheet.flatten(screen.getByTestId('avatar-you', ANY).props.style);
    const them = StyleSheet.flatten(screen.getByTestId('avatar-partner', ANY).props.style);
    expect(you.width).toBe(96);
    expect(you.borderRadius).toBe(48);
    expect(them.width).toBe(96);
    expect(them.borderRadius).toBeLessThan(48);
    expect(them.marginLeft).toBe(-18);
  });

  it('is hidden from screen readers', async () => {
    await render(wrap(<PairAvatars selfName="Alex" partnerName="Sam" />));
    const pair = screen.getByTestId('pair-avatars', ANY);
    expect(pair.props.accessibilityElementsHidden).toBe(true);
    expect(pair.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(screen.queryByRole('image')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('uses the p1 and p2 tokens in %s', async (scheme) => {
    await render(wrap(<PairAvatars selfName="Alex" partnerName="Sam" />, scheme));
    const you = StyleSheet.flatten(screen.getByTestId('avatar-you', ANY).props.style);
    const them = StyleSheet.flatten(screen.getByTestId('avatar-partner', ANY).props.style);
    expect(you.backgroundColor).toBe(colors[scheme].p1Bg);
    expect(them.backgroundColor).toBe(colors[scheme].p2Bg);
    const letter = StyleSheet.flatten(screen.getByText('A', ANY).props.style);
    expect(letter.color).toBe(colors[scheme].p1Fg);
  });
});
