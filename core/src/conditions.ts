import {
  COSTS,
  LEVELS,
  PLACES,
  TIME_NEEDED,
  type Conditions,
  type Cost,
  type Level,
  type Place,
  type TimeNeeded,
} from './kinds';
import type { IdeaView } from './views';

/**
 * How an idea reads against tonight's conditions (design 7.4). One table, in
 * one place, so the mapping can be reviewed and tuned without touching the
 * drawing code. Every kind is reduced to the same four axes.
 *
 * | Kind  | energy                              | time needed                                   | place                       | cost          |
 * | ----- | ----------------------------------- | --------------------------------------------- | --------------------------- | ------------- |
 * | Eat   | cook: cook effort; order in: low;   | cook: under 60 min is under 1 h, over 60 is   | cook or order in: home;     | its cost      |
 * |       | go out: some                        | 1 to 3 h; order in: under 1 h; go out: 1-3 h  | go out: out                 |               |
 * | Do    | its energy                          | its time needed                               | its place                   | its cost      |
 * | Watch | low                                 | short: under 1 h; regular and long: 1 to 3 h  | home                        | free          |
 * | Chore | light: low; medium: some; heavy:lots| its time needed                               | home                        | free          |
 */
export interface Profile {
  energy: Level;
  time: TimeNeeded;
  place: Place;
  cost: Cost;
}

export function profileOf(idea: IdeaView): Profile {
  const f = idea.fields;
  switch (idea.kind) {
    case 'eat': {
      const how = f['how'];
      if (how === 'cook') {
        return {
          energy: (f['cookEffort'] as Level | null) ?? 'some',
          time: f['cookTime'] === 'over_60' ? '1_to_3h' : 'under_1h',
          place: 'home',
          cost: (f['cost'] as Cost | null) ?? '$$',
        };
      }
      return {
        energy: how === 'order_in' ? 'low' : 'some',
        time: how === 'order_in' ? 'under_1h' : '1_to_3h',
        place: how === 'order_in' ? 'home' : 'out',
        cost: (f['cost'] as Cost | null) ?? '$$',
      };
    }
    case 'do':
      return {
        energy: (f['energy'] as Level | null) ?? 'some',
        time: (f['timeNeeded'] as TimeNeeded | null) ?? '1_to_3h',
        place: (f['place'] as Place | null) ?? 'out',
        cost: (f['cost'] as Cost | null) ?? '$',
      };
    case 'watch':
      return {
        energy: 'low',
        time: f['length'] === 'short' ? 'under_1h' : '1_to_3h',
        place: 'home',
        cost: 'free',
      };
    case 'chore': {
      const effort = f['choreEffort'];
      return {
        energy: effort === 'light' ? 'low' : effort === 'heavy' ? 'lots' : 'some',
        time: (f['timeNeeded'] as TimeNeeded | null) ?? '1_to_3h',
        place: 'home',
        cost: 'free',
      };
    }
  }
}

const rank = <T extends string>(list: readonly T[], value: T): number => list.indexOf(value);

export type ConditionKey = 'energy' | 'time' | 'place' | 'costMax' | 'require' | 'exclude';
export const CONDITION_KEYS: readonly ConditionKey[] = [
  'energy',
  'time',
  'place',
  'costMax',
  'require',
  'exclude',
];

/** True when the idea fits every condition except the ones listed in `skip`. */
export function matchesConditions(
  idea: IdeaView,
  conditions: Conditions,
  skip: ConditionKey | null = null,
): boolean {
  const profile = profileOf(idea);
  if (skip !== 'energy' && conditions.energy !== undefined) {
    if (rank(LEVELS, profile.energy) > rank(LEVELS, conditions.energy)) return false;
  }
  if (skip !== 'time' && conditions.time !== undefined) {
    if (rank(TIME_NEEDED, profile.time) > rank(TIME_NEEDED, conditions.time)) return false;
  }
  if (skip !== 'place' && conditions.place !== undefined && profile.place !== conditions.place) {
    return false;
  }
  if (skip !== 'costMax' && conditions.costMax !== undefined) {
    if (rank(COSTS, profile.cost) > rank(COSTS, conditions.costMax)) return false;
  }
  if (skip !== 'require' && conditions.require?.some((label) => !idea.labels.includes(label))) {
    return false;
  }
  if (skip !== 'exclude' && conditions.exclude?.some((label) => idea.labels.includes(label))) {
    return false;
  }
  return true;
}

export { PLACES };
