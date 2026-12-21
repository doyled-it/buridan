import type { ReactElement } from 'react';
import { useRouter } from 'expo-router';
import { EndedPanel } from '../pairing/components/EndedPanel';
import { useEnded } from '../pairing/use-ended';

// The ended-space screen: the read-only copy's two wordings with "Start a new list" and "Delete this
// copy" (design 6.5, p-readonly). The logic is in `useEnded`, the drawing in `EndedPanel`. A full-screen
// modal over the tabs (see RootShell); Close goes back to the read-only list.
export default function EndedRoute(): ReactElement {
  const router = useRouter();
  return <EndedPanel ended={useEnded(() => router.back())} onClose={() => router.back()} />;
}
