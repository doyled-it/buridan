import type { ReactElement } from 'react';
import { UsSheet } from '../pairing/components/UsSheet';
import { useUsSheet } from '../pairing/use-us-sheet';

// The Us sheet: who is on the list, how it is connected and the ways in and out. The logic is in
// `useUsSheet`, the drawing in `UsSheet`. A sheet on iOS and a card on Android (see RootShell).
export default function UsRoute(): ReactElement {
  return <UsSheet sheet={useUsSheet()} />;
}
