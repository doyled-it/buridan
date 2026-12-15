import type { Kind, Reaction } from '@buridan/core';
import type { IconName } from '../icons/icon-data';
import { COPY } from './copy';

// The viewer's own reaction and its menu. Partner reactions never reach this
// module: the only partner signal is the "You both love this" badge.

export interface ReactionItem {
  // null means Clear.
  value: Reaction | null;
  label: string;
  glyph: IconName;
}

export function reactionButton(current: Reaction | null): { label: string; glyph: IconName } {
  switch (current) {
    case 'love':
      return { label: COPY.reactionText.loveIt, glyph: 'heart' };
    case 'fine':
      return { label: COPY.reactionText.fine, glyph: 'thumbs-up' };
    case 'not_for_me':
      return { label: COPY.reactionText.notForMe, glyph: 'ban' };
    case null:
      return { label: COPY.reactionText.react, glyph: 'smile-plus' };
  }
}

// Chores never offer Not for me. A chore that already holds it still shows it
// on the button (reactionButton), but the menu offers Clear instead.
export function reactionItems(kind: Kind, current: Reaction | null): ReactionItem[] {
  const items: ReactionItem[] = [
    { value: 'love', label: COPY.reactionText.loveIt, glyph: 'heart' },
    { value: 'fine', label: COPY.reactionText.fine, glyph: 'thumbs-up' },
  ];
  if (kind !== 'chore') {
    items.push({ value: 'not_for_me', label: COPY.reactionText.notForMe, glyph: 'ban' });
  }
  if (current !== null) {
    items.push({ value: null, label: COPY.reactionText.clear, glyph: 'x' });
  }
  return items;
}

// Optimistic reactions for ideas whose write has not been confirmed yet.
// get returns undefined when the idea has no optimistic entry.
export interface ReactionOverlay {
  get(id: string): Reaction | null | undefined;
  set(id: string, v: Reaction | null): void;
  clear(id: string): void;
  subscribe(l: () => void): () => void;
}

export function createReactionOverlay(): ReactionOverlay {
  const entries = new Map<string, Reaction | null>();
  const listeners = new Set<() => void>();

  const notify = (): void => {
    // Copy first so a listener that unsubscribes or subscribes during the
    // loop does not change which listeners run for this change.
    for (const listener of [...listeners]) listener();
  };

  return {
    get(id) {
      return entries.get(id);
    },
    set(id, v) {
      if (entries.has(id) && entries.get(id) === v) return;
      entries.set(id, v);
      notify();
    },
    clear(id) {
      if (!entries.delete(id)) return;
      notify();
    },
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}
