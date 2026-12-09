import { CONDITION_KEYS, matchesConditions, type ConditionKey } from './conditions';
import { deriveDecisions } from './decision';
import { LIMITS, type Conditions, type Kind } from './kinds';
import type { Slot } from './ops';
import { shuffled, type Rng } from './rng';
import type { ModelState } from './state';
import { lastDone, listIdeas, reactionsForDrawing, settingView, type IdeaView } from './views';

/** An idea not done in this many days counts as "not done lately" (design 7.4). */
export const FRESH_AFTER_DAYS = 60;

export interface DrawRequest {
  kind: Kind;
  conditions: Conditions;
  /** How many options to offer, 2 to 10. */
  count: number;
  /** Today's date (YYYY-MM-DD) in the phone's local time. */
  today: string;
  /**
   * The phone's clock in ms. A decision dated more than 24 hours ahead of it (a
   * partner phone with a wrong clock) does not count as one of the last two. Leave
   * it out only when there is no clock; then nothing is judged to be ahead.
   */
  nowMs?: number;
}

export interface DrawResult {
  /** Idea ids, in a shuffled display order. */
  options: string[];
  /** True when fewer ideas matched than were asked for. */
  short: boolean;
  /** When nothing matched: the one condition whose removal would free up the most ideas. */
  relax: ConditionKey | null;
}

function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

type Tier = 0 | 1 | 2;

interface Candidate {
  idea: IdeaView;
  tier: Tier;
  /** Days since last done, or Infinity when never done. */
  age: number;
  recent: boolean;
}

function tierOf(love: number): Tier {
  return love >= 2 ? 0 : love === 1 ? 1 : 2;
}

/** Candidates that fit the kind and conditions and that neither partner ruled out. */
function eligible(model: ModelState, req: DrawRequest, skip: ConditionKey | null): IdeaView[] {
  return listIdeas(model).filter((idea) => {
    if (idea.kind !== req.kind) return false;
    if (!matchesConditions(idea, req.conditions, skip)) return false;
    if (req.kind !== 'chore') {
      const r = reactionsForDrawing(model, idea.id);
      if (r[0] === 'not_for_me' || r[1] === 'not_for_me') return false;
    }
    return true;
  });
}

/**
 * Draws the options for a decision (design 7.4). Pure given the model, the
 * request and the random source. The result is recorded in the decision's start
 * event, so the partner's phone never recomputes it.
 */
export function drawOptions(model: ModelState, req: DrawRequest, rng: Rng): DrawResult {
  const count = Math.min(Math.max(req.count, LIMITS.minOptions), LIMITS.maxOptions);
  const ideas = eligible(model, req, null);

  if (ideas.length === 0) {
    let relax: ConditionKey | null = null;
    let best = 0;
    for (const key of CONDITION_KEYS) {
      if (req.conditions[key] === undefined) continue;
      const freed = eligible(model, req, key).length;
      if (freed > best) {
        best = freed;
        relax = key;
      }
    }
    return { options: [], short: true, relax };
  }

  // Offered in either of the last two decisions of this kind, held back unless too few remain.
  const { states, order } = deriveDecisions(model, req.nowMs ?? 0);
  const recentIds = new Set<string>();
  const sameKind = order
    .map((id) => states.get(id))
    .filter(
      (s) =>
        s &&
        s.kind === req.kind &&
        s.closedReason !== 'superseded' &&
        s.status !== 'unsupported' &&
        s.aheadMs === 0,
    );
  for (const s of sameKind.slice(-2)) for (const id of s?.options ?? []) recentIds.add(id);

  const today = dayNumber(req.today);
  const candidates: Candidate[] = shuffled(rng, ideas).map((idea) => {
    const r = reactionsForDrawing(model, idea.id);
    const done = lastDone(model, idea.id);
    return {
      idea,
      tier: tierOf((r[0] === 'love' ? 1 : 0) + (r[1] === 'love' ? 1 : 0)),
      age: done === null ? Infinity : today - dayNumber(done),
      recent: recentIds.has(idea.id),
    };
  });

  const pool = candidates.filter((c) => !c.recent);
  const reserve = candidates.filter((c) => c.recent);
  const chosen: Candidate[] = [];

  const useFresh = count >= 3 && settingView(model, 'freshSlot').value === true;
  const sources = [pool, reserve];

  // One slot for something new or not done lately; for chores, the most overdue.
  if (useFresh) {
    for (const source of sources) {
      // Held-back ideas come in only when too few others remain, for this slot as for the rest.
      if (source === reserve && pool.length >= count) break;
      const list = req.kind === 'chore' ? source : source.filter((c) => c.age > FRESH_AFTER_DAYS);
      if (list.length === 0) continue;
      const pick =
        req.kind === 'chore'
          ? list.reduce((a, b) => (b.age > a.age ? b : a))
          : list.reduce((a, b) => (b.tier < a.tier ? b : a));
      chosen.push(pick);
      break;
    }
  }

  // Fill the rest by preference, keeping the two partners' ideas in balance.
  const authors = (): Record<Slot, number> => {
    const n: Record<Slot, number> = { 0: 0, 1: 0 };
    for (const c of chosen) n[c.idea.addedBy] += 1;
    return n;
  };
  for (const source of sources) {
    while (chosen.length < count) {
      const left = source.filter((c) => !chosen.includes(c));
      if (left.length === 0) break;
      const have = authors();
      const best = (slot: Slot): Candidate | undefined =>
        left
          .filter((c) => c.idea.addedBy === slot)
          .reduce<Candidate | undefined>(
            (a, b) => (a === undefined || b.tier < a.tier ? b : a),
            undefined,
          );
      const mine = best(0);
      const theirs = best(1);
      let pick: Candidate | undefined;
      if (mine && theirs) {
        if (have[0] !== have[1]) pick = have[0] < have[1] ? mine : theirs;
        else if (theirs.tier !== mine.tier) pick = theirs.tier < mine.tier ? theirs : mine;
        else pick = rng.next() < 0.5 ? mine : theirs;
      } else pick = mine ?? theirs;
      if (!pick) break;
      chosen.push(pick);
    }
    if (chosen.length >= count) break;
  }

  return {
    options: shuffled(
      rng,
      chosen.map((c) => c.idea.id),
    ),
    short: chosen.length < count,
    relax: null,
  };
}
