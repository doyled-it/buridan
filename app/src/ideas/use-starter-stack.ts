// The starter stack's behaviour as a hook (ideas-screens design 6.6). It owns the skipped set, the
// undo history of this visit and the in-flight guard; the component only draws and forwards presses.
//
// Rules:
//   - Keep writes the idea at once with every field the card sets. While that write runs, any other
//     Keep, Skip or Back is ignored (a ref, so two presses in one frame still make one write).
//   - A write that may have landed (maybe_saved) is treated as kept: its card is hidden so a second
//     Keep cannot make a duplicate. Back then drops that note without a delete (nothing confirmed to
//     delete), and the list screen's own status row settles the rest.
//   - Skip saves the set through the store, in order, and never waits for it or fails on it.
//   - Back undoes the most recent action of this visit: a delete for Keep (only while the model
//     still holds that idea), a removal from the skipped set for Skip.
//
// Privacy: no reaction is read here, and nothing is logged.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { STARTER_IDEAS, ideaView } from '@buridan/core';
import type { StarterIdea } from '@buridan/core';
import { announce } from '../ui/feedback';
import { useToast } from '../ui/ToastHost';
import { COPY } from './copy';
import { capabilities } from './capabilities';
import { useIdeasSession, useSnapshot } from './session';
import { liveIdeasFor } from './live-ideas';
import { remainingCards, starterProgress } from './starter-model';
import type { StarterAction } from './starter-model';
import { useSkippedStore } from './starter-skipped';
import { deleteIdea, saveIdea } from './write-flow';

interface Visit {
  /** Keys the person skipped, ever (loaded from the store, then added to). */
  skipped: ReadonlySet<string>;
  /** Keys kept this visit whose idea is not in the model yet (a write that may have landed). */
  unconfirmed: ReadonlySet<string>;
  /** Actions of this visit, oldest first. */
  history: readonly StarterAction[];
  /** Keeps this visit that are still kept (an undone keep is not counted). */
  keeps: number;
}

const EMPTY: ReadonlySet<string> = new Set<string>();
const START: Visit = { skipped: EMPTY, unconfirmed: EMPTY, history: [], keeps: 0 };

export interface StarterStackModel {
  /** False until the skipped set has been read. */
  ready: boolean;
  /** The card showing, or null at the end of the pack. */
  card: StarterIdea | null;
  progress: { position: number; total: 40; kept: number };
  /** Keeps made on this visit, for the "Added N ideas" toast. */
  keeps: number;
  canUndo: boolean;
  /** True while a Keep or Back write runs. */
  pending: boolean;
  /** `capabilities().canAdd`. False in read-only mode: Keep is off, Skip and Back of a skip still work. */
  canAdd: boolean;
  keep(): void;
  skip(): void;
  back(): void;
}

function nameOf(card: StarterIdea): string {
  return String(card.fields.name ?? '');
}

export function useStarterStack(): StarterStackModel {
  const session = useIdeasSession();
  const snapshot = useSnapshot();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const store = useSkippedStore();
  const deviceId = snapshot.selfDeviceId;

  const [visit, setVisit] = useState<Visit>(START);
  const visitRef = useRef<Visit>(START);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const saveChain = useRef<Promise<void>>(Promise.resolve());

  const commit = useCallback((next: Visit): void => {
    visitRef.current = next;
    setVisit(next);
  }, []);

  // Read the skipped set once. Keys skipped before the read finished (none can be: the buttons wait)
  // would be kept by the union below.
  useEffect(() => {
    let live = true;
    store.load(deviceId).then(
      (keys) => {
        if (!live) return;
        const cur = visitRef.current;
        commit({ ...cur, skipped: new Set([...keys, ...cur.skipped]) });
        setReady(true);
      },
      () => {
        if (live) setReady(true);
      },
    );
    return () => {
      live = false;
    };
  }, [store, deviceId, commit]);

  const persist = useCallback(
    (skipped: ReadonlySet<string>): void => {
      const keys = [...skipped];
      saveChain.current = saveChain.current
        .then(() => store.save(deviceId, keys))
        .catch(() => undefined);
    },
    [store, deviceId],
  );

  const hidden = useMemo(
    () => new Set([...visit.skipped, ...visit.unconfirmed]),
    [visit.skipped, visit.unconfirmed],
  );
  const { cards, progress } = useMemo(() => {
    const existing = liveIdeasFor(snapshot);
    return {
      cards: remainingCards(existing, hidden),
      progress: starterProgress(existing, hidden),
    };
    // The model is mutated in place by sync; the snapshot version is what changes.
  }, [snapshot.version, hidden]);
  const card = cards[0] ?? null;

  // The card on top right now, read from the live refs so two presses in one frame see one card.
  const cardNow = (): StarterIdea | null => {
    const cur = visitRef.current;
    const gone = new Set([...cur.skipped, ...cur.unconfirmed]);
    return remainingCards(liveIdeasFor(session.snapshot()), gone)[0] ?? null;
  };

  const begin = (): boolean => {
    if (busy.current) return false;
    busy.current = true;
    return true;
  };
  const end = (): void => {
    busy.current = false;
    setPending(false);
  };

  const keep = (): void => {
    const target = cardNow();
    if (!ready || target === null || !capabilities(session.snapshot()).canAdd || !begin()) return;
    setPending(true);
    const plan = {
      create: { kind: target.kind, fields: { ...target.fields } },
      labelAdds: [],
      labelRemoves: [],
      newLabels: [],
    };
    saveIdea(session, plan).then(
      (result) => {
        end();
        if (result.status === 'failed') {
          toastRef.current.show({
            message: result.reason === 'read_only' ? COPY.extra.readOnly : COPY.saveFailed,
          });
          return;
        }
        const cur = visitRef.current;
        const known = ideaView(session.snapshot().model, result.ideaId) !== undefined;
        commit({
          ...cur,
          unconfirmed: known ? cur.unconfirmed : new Set([...cur.unconfirmed, target.key]),
          history: [...cur.history, { key: target.key, action: 'keep', ideaId: result.ideaId }],
          keeps: cur.keeps + 1,
        });
        announce(COPY.extra.starterKept(nameOf(target)));
      },
      () => {
        end();
        toastRef.current.show({ message: COPY.saveFailed });
      },
    );
  };

  const skip = (): void => {
    const target = cardNow();
    if (!ready || target === null || !begin()) return;
    const cur = visitRef.current;
    const skipped = new Set([...cur.skipped, target.key]);
    commit({ ...cur, skipped, history: [...cur.history, { key: target.key, action: 'skip' }] });
    persist(skipped);
    announce(COPY.extra.starterSkipped(nameOf(target)));
    busy.current = false;
  };

  const back = (): void => {
    const cur = visitRef.current;
    const last = cur.history[cur.history.length - 1];
    if (last === undefined || !begin()) return;
    const spoken = (key: string): void => {
      const s = STARTER_IDEAS.find((c) => c.key === key);
      if (s !== undefined) announce(COPY.extra.starterBack(nameOf(s)));
    };
    const rest = cur.history.slice(0, -1);
    if (last.action === 'skip') {
      const skipped = new Set(cur.skipped);
      skipped.delete(last.key);
      commit({ ...cur, skipped, history: rest });
      persist(skipped);
      spoken(last.key);
      busy.current = false;
      return;
    }
    const view = ideaView(session.snapshot().model, last.ideaId);
    const undone = (): void => {
      const now = visitRef.current;
      const unconfirmed = new Set(now.unconfirmed);
      unconfirmed.delete(last.key);
      commit({ ...now, unconfirmed, history: rest, keeps: Math.max(0, now.keeps - 1) });
      spoken(last.key);
    };
    if (view === undefined || view.deleted) {
      undone();
      busy.current = false;
      return;
    }
    setPending(true);
    deleteIdea(session, last.ideaId).then(
      (out) => {
        end();
        if (out.kind === 'ok' || out.kind === 'maybe_saved') undone();
        else toastRef.current.show({ message: COPY.saveFailed });
      },
      () => {
        end();
        toastRef.current.show({ message: COPY.saveFailed });
      },
    );
  };

  return {
    ready,
    card,
    progress,
    keeps: visit.keeps,
    canUndo: visit.history.length > 0,
    pending,
    canAdd: capabilities(snapshot).canAdd,
    keep,
    skip,
    back,
  };
}
