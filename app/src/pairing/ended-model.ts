// What the ended-space screen says, from one `UsSnapshot` (pairing-screens plan, Task 28; design 6.5).
// Pure: no React, no clock, no platform. The two wordings live in `copy.ts`. `count` is the live ideas
// in the ended copy (`listIdeas` leaves out deleted ones), and the partner's name is sanitised by the
// banner model's `partnerName` before it goes into a sentence. The ended copy never holds the partner's
// reactions (the session strips them), and nothing here reads them.

import { listIdeas } from '@buridan/core';
import { COPY } from './copy';
import { partnerName } from './space-banner-model';
import { formatDate, readOnlyCopyKind } from './space-model';
import type { ReadOnlyCopyKind } from './space-model';
import type { UsSnapshot } from './us-session';

export type EndedModel = {
  readonly kind: ReadOnlyCopyKind;
  /** The one sentence for the status line. */
  readonly text: string;
  /** Live ideas in the copy: the N in the sentence and in "Delete this copy and its N ideas". */
  readonly count: number;
};

/** The words and the count for a copy with an ended record, or null (the plain read-only line). */
export function endedModel(s: UsSnapshot): EndedModel | null {
  const kind = readOnlyCopyKind(s);
  if (kind === null || s.ended === null) return null;
  const date = formatDate(s.ended.endedAtMs);
  const count = listIdeas(s.ended.model).length;
  return {
    kind,
    text:
      kind === 'left'
        ? COPY.ended.leftSelf(date, count)
        : COPY.ended.partnerEnded(partnerName(s, true), date, count),
    count,
  };
}
