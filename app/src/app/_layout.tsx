// `../runtime` comes first: its entry installs the crypto polyfill before anything reaches
// `@buridan/core` (see src/runtime/index.ts). The session boots here, once, before any screen.
import { SessionGate, appLauncher } from '../runtime';
import { RootShell } from '../shell/RootShell';

export default function RootLayout() {
  return (
    <SessionGate launcher={appLauncher}>
      <RootShell />
    </SessionGate>
  );
}
