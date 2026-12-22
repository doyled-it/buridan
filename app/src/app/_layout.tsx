// `../runtime` comes first: its entry installs the crypto polyfill before anything reaches
// `@buridan/core` (see src/runtime/index.ts). The session boots here, once, before any screen.
import { SessionGate, appLauncher } from '../runtime';
import { Stack } from 'expo-router';

export default function RootLayout() {
  return (
    <SessionGate launcher={appLauncher}>
      <Stack />
    </SessionGate>
  );
}
