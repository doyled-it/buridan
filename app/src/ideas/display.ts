// Human text for stored enum values. Card chips and form chips both read it, so
// the two always agree. Wording follows design 6.3 and the mockups
// (docs/design/src/screens/d-add.html, e-ideas.html); the values the mockups
// do not show are chosen in the same register.

import { FIELD_SPECS } from '@buridan/core';
import type { FieldName, FieldValue, Kind } from '@buridan/core';

export const KIND_LABEL: Record<Kind, string> = {
  eat: 'Eat',
  do: 'Do',
  watch: 'Watch',
  chore: 'Chore',
};

type EnumText = Readonly<Record<string, string>>;

const ENUM_TEXT: Partial<Record<FieldName, EnumText>> = {
  timeOfDay: { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', any: 'Any time' },
  dayType: { weekday: 'Weekday', weekend: 'Weekend', any: 'Any day' },
  cost: { free: 'Free', $: '$', $$: '$$', $$$: '$$$' },
  how: { cook: 'Cook at home', order_in: 'Order in', go_out: 'Go out' },
  cookTime: { under_30: 'Under 30 min', '30_to_60': '30 to 60 min', over_60: 'Over 60 min' },
  cookEffort: { low: 'Low effort', some: 'Some effort', lots: 'Lots of effort' },
  energy: { low: 'Low energy', some: 'Some energy', lots: 'Lots of energy' },
  timeNeeded: {
    under_1h: 'Under 1 hour',
    '1_to_3h': '1 to 3 hours',
    half_day: 'Half a day',
    all_day: 'All day',
  },
  place: { home: 'Home', out: 'Out' },
  format: { movie: 'Movie', show: 'Show' },
  length: { short: 'Short', regular: 'Regular', long: 'Long' },
  choreEffort: { light: 'Light', medium: 'Medium', heavy: 'Heavy' },
};

/**
 * Display text for a field value. Null stays null. Free-text fields (cuisine, genre and so on)
 * show as stored. An enum value this table does not know shows as stored rather than throwing,
 * so a value from a newer partner build never breaks the list.
 */
export function displayValue(field: FieldName, value: FieldValue): string | null {
  if (value === null) return null;
  if (FIELD_SPECS[field].type !== 'enum') return value;
  return ENUM_TEXT[field]?.[value] ?? value;
}
