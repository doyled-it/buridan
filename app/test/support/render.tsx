import { render } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { adaptSession, IdeasSessionProvider } from '../../src/ideas/session';
import { adaptUs, UsProvider } from '../../src/pairing/us-session';
import { createFakeSession } from './fake-session';
import type { FakeSession } from './fake-session';

/**
 * Renders `ui` inside the ideas and Us session providers, over a fake session (a fresh solo one by
 * default). `session` is the ideas adapter and `us` the Us adapter.
 */
export async function renderWithSession(ui: ReactElement, fake: FakeSession = createFakeSession()) {
  const session = adaptSession(fake);
  // The Us adapter reads the time on every snapshot; it reads the fake's clock without moving it.
  const us = adaptUs(Object.create(fake, { nowMs: { value: fake.peekNowMs } }) as FakeSession);
  const result = await render(
    <IdeasSessionProvider session={session}>
      <UsProvider session={us}>{ui}</UsProvider>
    </IdeasSessionProvider>,
  );
  return { ...result, fake, session, us };
}
