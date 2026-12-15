import { colors, type ColorName } from '../../src/theme/colors.generated';
import { contrastRatio } from '../../src/theme/contrast';

const modes = ['light', 'dark'] as const;
const pair = (mode: (typeof modes)[number], a: ColorName, b: ColorName) =>
  contrastRatio(colors[mode][a], colors[mode][b]);

describe('theme tokens', () => {
  it('every light token also exists in dark', () => {
    expect(Object.keys(colors.dark).sort()).toEqual(Object.keys(colors.light).sort());
    expect(Object.keys(colors.light).length).toBeGreaterThan(20);
  });

  it('all values are 7-char hex', () => {
    for (const mode of modes) {
      for (const [name, value] of Object.entries(colors[mode])) {
        expect([name, value]).toEqual([name, expect.stringMatching(/^#[0-9a-f]{6}$/)]);
      }
    }
  });

  it('contrastRatio of black on white is 21', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
  });

  it('ink on bg, surface, surface2 and chip-sel is at least 4.5 in light and dark', () => {
    for (const mode of modes) {
      for (const bg of ['bg', 'surface', 'surface2', 'chipSel'] as const) {
        expect(pair(mode, 'ink', bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('ink2 on bg is at least 4.5 in both', () => {
    for (const mode of modes) expect(pair(mode, 'ink2', 'bg')).toBeGreaterThanOrEqual(4.5);
  });

  it('popover-edge on popover-bg is at least 3 in both', () => {
    for (const mode of modes)
      expect(pair(mode, 'popoverEdge', 'popoverBg')).toBeGreaterThanOrEqual(3);
  });

  it('popover-bg differs from surface in both modes', () => {
    for (const mode of modes) expect(colors[mode].popoverBg).not.toBe(colors[mode].surface);
  });

  it('edge on surface is at least 3', () => {
    for (const mode of modes) expect(pair(mode, 'edge', 'surface')).toBeGreaterThanOrEqual(3);
  });
});
