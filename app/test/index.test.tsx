import { render, screen } from '@testing-library/react-native';
import Index from '../src/app/index';

describe('index route', () => {
  it('shows the app name', async () => {
    await render(<Index />);
    expect(screen.getByText('Buridan')).toBeTruthy();
  });

  it('resolves @buridan/core through the workspace', async () => {
    await render(<Index />);
    // The route clamps 5 into [1, 3] using clamp from @buridan/core.
    expect(screen.getByText('Core check: 3')).toBeTruthy();
  });
});
