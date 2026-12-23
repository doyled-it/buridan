// The live ideas, oldest first, built once per notification. Every screen that needs the list on a
// notification (the Ideas and Search tabs, the starter check, the starter stack) used to rebuild and
// re-sort it; they now share one array per snapshot. The snapshot object is the adapter's one per
// version (`session.ts`), and the model behind it is mutated in place, so the cache is keyed on the
// snapshot and never on the model. The list is fixed on the first read of a snapshot, so call it with
// the current snapshot (a snapshot kept across a notification may be read for the first time too late).

import { listIdeas } from '@buridan/core';
import type { IdeaView } from '@buridan/core';
import type { Snapshot } from './session';

const cache = new WeakMap<Snapshot, readonly IdeaView[]>();

/** Live (not deleted) ideas, oldest first. Do not mutate the result. */
export function liveIdeasFor(snapshot: Snapshot): readonly IdeaView[] {
  const hit = cache.get(snapshot);
  if (hit !== undefined) return hit;
  const built = listIdeas(snapshot.model);
  cache.set(snapshot, built);
  return built;
}
