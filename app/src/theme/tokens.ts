import { Platform } from 'react-native';

/** Spacing steps in dp (design 6, the Stackyard 4 point grid). */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32, 7: 48 } as const;

export const radius = { chip: 8, field: 12, card: 22, reveal: 26, sheet: 28, full: 999 } as const;

export const typeScale = { xs: 13, sm: 15, md: 17, lg: 20, xl: 24, xxl: 32, xxxl: 44 } as const;

export const lineHeight = { body: 1.45, tight: 1.15 } as const;

/** Durations in ms. Reduced motion replaces them with a cross-fade. */
export const motion = { press: 120, menu: 200, sheet: 300 } as const;

/** Minimum touch target: 44 pt on iOS, 48 dp on Android. */
export const hit: number = Platform.select({ ios: 44, default: 48 });

export const primaryHeight = 56;
