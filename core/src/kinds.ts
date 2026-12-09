/**
 * Idea kinds, their fields, the allowed values and the defaults (design 7.1).
 * Field names are unique across kinds so a payload can be checked without
 * knowing the idea's kind.
 */

export const KINDS = ['eat', 'do', 'watch', 'chore'] as const;
export type Kind = (typeof KINDS)[number];

export const COSTS = ['free', '$', '$$', '$$$'] as const;
export type Cost = (typeof COSTS)[number];

export const LEVELS = ['low', 'some', 'lots'] as const;
export type Level = (typeof LEVELS)[number];

export const TIME_NEEDED = ['under_1h', '1_to_3h', 'half_day', 'all_day'] as const;
export type TimeNeeded = (typeof TIME_NEEDED)[number];

export const PLACES = ['home', 'out'] as const;
export type Place = (typeof PLACES)[number];

export const REACTIONS = ['love', 'fine', 'not_for_me'] as const;
export type Reaction = (typeof REACTIONS)[number];

export const LIMITS = {
  name: 120,
  link: 2048,
  notes: 2000,
  cuisine: 60,
  genre: 40,
  labelName: 40,
  presetName: 40,
  labelsPerIdea: 20,
  maxOptions: 10,
  minOptions: 2,
  payloadBytes: 16 * 1024,
  observedTags: 32,
  conditionLabels: 20,
} as const;

export type FieldValue = string | null;

interface EnumSpec {
  type: 'enum';
  values: readonly string[];
}
interface TextSpec {
  type: 'text';
  max: number;
  nullable: boolean;
}
export type FieldSpec = EnumSpec | TextSpec;

export const FIELD_SPECS = {
  name: { type: 'text', max: LIMITS.name, nullable: false },
  link: { type: 'text', max: LIMITS.link, nullable: true },
  notes: { type: 'text', max: LIMITS.notes, nullable: true },
  timeOfDay: { type: 'enum', values: ['morning', 'afternoon', 'evening', 'any'] },
  dayType: { type: 'enum', values: ['weekday', 'weekend', 'any'] },
  cost: { type: 'enum', values: COSTS },
  how: { type: 'enum', values: ['cook', 'order_in', 'go_out'] },
  cuisine: { type: 'text', max: LIMITS.cuisine, nullable: true },
  cookTime: { type: 'enum', values: ['under_30', '30_to_60', 'over_60'] },
  cookEffort: { type: 'enum', values: LEVELS },
  energy: { type: 'enum', values: LEVELS },
  timeNeeded: { type: 'enum', values: TIME_NEEDED },
  place: { type: 'enum', values: PLACES },
  format: { type: 'enum', values: ['movie', 'show'] },
  length: { type: 'enum', values: ['short', 'regular', 'long'] },
  genre: { type: 'text', max: LIMITS.genre, nullable: true },
  choreEffort: { type: 'enum', values: ['light', 'medium', 'heavy'] },
} as const satisfies Record<string, FieldSpec>;

export type FieldName = keyof typeof FIELD_SPECS;
export const FIELD_NAMES = Object.keys(FIELD_SPECS) as FieldName[];

export function isFieldName(name: string): name is FieldName {
  return Object.prototype.hasOwnProperty.call(FIELD_SPECS, name);
}

const COMMON_DEFAULTS = {
  link: null,
  notes: null,
  timeOfDay: 'any',
  dayType: 'any',
} as const;

/** Fields each kind uses, with the default for a field that has no value. `name` has no default. */
export const KIND_DEFAULTS: Record<Kind, Partial<Record<FieldName, FieldValue>>> = {
  eat: {
    ...COMMON_DEFAULTS,
    how: 'go_out',
    cost: '$$',
    cuisine: null,
    cookTime: '30_to_60',
    cookEffort: 'some',
  },
  do: {
    ...COMMON_DEFAULTS,
    energy: 'some',
    timeNeeded: '1_to_3h',
    place: 'out',
    cost: '$',
  },
  watch: { ...COMMON_DEFAULTS, format: 'movie', length: 'regular', genre: null },
  chore: { ...COMMON_DEFAULTS, choreEffort: 'medium', timeNeeded: '1_to_3h' },
};

/** Cook time and effort only mean something when the idea is cooked at home. */
export function fieldAppliesTo(
  kind: Kind,
  field: FieldName,
  fields: Record<string, FieldValue>,
): boolean {
  if (field === 'name') return true;
  if (!(field in KIND_DEFAULTS[kind])) return false;
  if (kind === 'eat' && (field === 'cookTime' || field === 'cookEffort')) {
    return fields['how'] === 'cook';
  }
  return true;
}

export function isKind(value: unknown): value is Kind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value);
}

export function isReaction(value: unknown): value is Reaction {
  return typeof value === 'string' && (REACTIONS as readonly string[]).includes(value);
}

/** Starter labels exist from the start with fixed ids; they can be renamed or removed like any label. */
export const STARTER_LABELS: Record<string, string> = {
  'std:just-us': 'Just us',
  'std:with-friends': 'With friends',
  'std:alcohol': 'Alcohol',
  'std:no-alcohol': 'No alcohol',
  'std:outdoors': 'Outdoors',
  'std:date-night': 'Date night',
};

export function isStarterLabel(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(STARTER_LABELS, id);
}

export const METHODS = [
  'blind_cut',
  'cut_and_pick',
  'surprise_me',
  'you_choose',
  'knockout',
  'rate',
  'rank',
] as const;
export type Method = (typeof METHODS)[number];

export const SETTING_DEFAULTS = {
  defaultOptionCount: 3,
  defaultMethod: 'blind_cut',
  ratingMode: 'balanced',
  freshSlot: true,
} as const;
export type SettingKey = keyof typeof SETTING_DEFAULTS;
export type SettingValue = number | string | boolean;

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFAULTS, key);
}

/** Tonight's conditions for drawing options; also what a saved preset holds. */
export interface Conditions {
  kind?: Kind;
  energy?: Level;
  time?: TimeNeeded;
  place?: Place;
  costMax?: Cost;
  require?: string[];
  exclude?: string[];
}
