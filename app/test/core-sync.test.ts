import { z } from '@buridan/core';

describe('core sync seam', () => {
  it('app can load core sync primitives', () => {
    // Loading z pulls in @noble/hashes (pure ESM) through core/src/sync.
    const label = z('x');
    expect(label).toHaveLength('buridan/v1/x'.length + 1);
    expect(label[label.length - 1]).toBe(0);
  });
});
