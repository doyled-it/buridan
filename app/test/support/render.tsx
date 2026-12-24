import { render } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { adaptSession, IdeasSessionProvider } from '../../src/ideas/session';
import { createFakeSession } from './fake-session';
import type { FakeSession } from './fake-session';

/** Renders `ui` inside the ideas session provider, over a fake session (a fresh solo one by default). */
export async function renderWithSession(ui: ReactElement, fake: FakeSession = createFakeSession()) {
  const session = adaptSession(fake);
  const result = await render(<IdeasSessionProvider session={session}>{ui}</IdeasSessionProvider>);
  return { ...result, fake, session };
}
