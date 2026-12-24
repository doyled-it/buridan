import { Dimensions, PixelRatio } from 'react-native';

const spies: jest.SpyInstance[] = [];

/**
 * Makes the system font scale `scale` for PixelRatio.getFontScale and the Dimensions fontScale.
 * Returns nothing; call `restoreFontScale()` in `afterEach`.
 */
export function mockFontScale(scale: number): void {
  restoreFontScale();
  spies.push(jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(scale));
  const real = Dimensions.get.bind(Dimensions);
  spies.push(
    jest.spyOn(Dimensions, 'get').mockImplementation(((dim: 'window' | 'screen') => ({
      ...real(dim),
      fontScale: scale,
    })) as typeof Dimensions.get),
  );
}

export function restoreFontScale(): void {
  while (spies.length > 0) spies.pop()?.mockRestore();
}
