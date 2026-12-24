import type { ReactElement } from 'react';
import { IdeasView } from '../../../ideas/components/IdeasView';
import { usePendingSaveWatcher } from '../../../ideas/use-pending-saves';

// The Ideas tab. The view is shared with the iOS search tab; only this screen settles pending saves,
// so the "could not confirm" message shows once.
export default function Ideas(): ReactElement {
  usePendingSaveWatcher();
  return <IdeasView variant="tab" />;
}
