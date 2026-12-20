/* eslint-disable @typescript-eslint/no-require-imports -- Metro bundles font assets through require() */
import { useFonts } from 'expo-font';

/** Family names registered with expo-font; the static TTFs live in app/assets/fonts. */
export const fontFamilies = {
  display: 'BricolageGrotesque-Bold',
  body: 'Figtree-Regular',
  bodyMedium: 'Figtree-Medium',
  bodySemi: 'Figtree-SemiBold',
  bodyBold: 'Figtree-Bold',
};

/** Loads the five bundled fonts. True once they are ready; a load error also reports true (system font). */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    [fontFamilies.display]: require('../../assets/fonts/BricolageGrotesque-Bold.ttf'),
    [fontFamilies.body]: require('../../assets/fonts/Figtree-Regular.ttf'),
    [fontFamilies.bodyMedium]: require('../../assets/fonts/Figtree-Medium.ttf'),
    [fontFamilies.bodySemi]: require('../../assets/fonts/Figtree-SemiBold.ttf'),
    [fontFamilies.bodyBold]: require('../../assets/fonts/Figtree-Bold.ttf'),
  });
  return loaded || error != null;
}
