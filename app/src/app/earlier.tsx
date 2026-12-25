import type { ReactElement } from 'react';
import { useRouter } from 'expo-router';
import { AddAllPanel } from '../pairing/components/AddAllPanel';
import { useEarlier } from '../pairing/use-earlier';

// "Your ideas from before": the joiner's earlier ideas, read-only, with Add all (design 6.5). The logic is
// in `useEarlier`, the drawing in `AddAllPanel`. A full-screen modal over the tabs (see RootShell); Close
// goes back to the Us sheet.
export default function EarlierRoute(): ReactElement {
  const router = useRouter();
  return <AddAllPanel earlier={useEarlier()} onClose={() => router.back()} />;
}
