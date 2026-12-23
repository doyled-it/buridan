import { starterSheetDetents } from '../../src/shell/sheet-options';

describe('the starter sheet detents', () => {
  it('opens at three quarters at normal text size', () => {
    expect(starterSheetDetents(false)).toEqual([0.75, 1]);
  });

  it('opens at full height at large text, where the card needs the room above the pinned buttons', () => {
    expect(starterSheetDetents(true)).toEqual([1]);
  });
});
