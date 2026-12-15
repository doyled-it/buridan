/**
 * The 40 starter ideas of design Appendix A, in the authored order (eat 12,
 * do 12, watch 8, chore 8). The owner approved the list as written (14.2).
 * Every entry is a create draft's kind and fields; `key` is a stable slug of
 * the name. Cook time and effort appear only on cooked eat entries, and a
 * cuisine of "none" is left out.
 */
import type { FieldName, FieldValue, Kind } from './kinds';

export interface StarterIdea {
  key: string;
  kind: Kind;
  fields: Partial<Record<FieldName, FieldValue>>;
}

export const STARTER_IDEAS: readonly StarterIdea[] = [
  // Eat (12)
  {
    key: 'thai-takeout',
    kind: 'eat',
    fields: { name: 'Thai takeout', how: 'order_in', cost: '$$', cuisine: 'Thai' },
  },
  {
    key: 'homemade-pizza',
    kind: 'eat',
    fields: {
      name: 'Homemade pizza',
      how: 'cook',
      cost: '$',
      cuisine: 'Italian',
      cookTime: '30_to_60',
      cookEffort: 'some',
    },
  },
  {
    key: 'taco-night',
    kind: 'eat',
    fields: {
      name: 'Taco night',
      how: 'cook',
      cost: '$',
      cuisine: 'Mexican',
      cookTime: 'under_30',
      cookEffort: 'low',
    },
  },
  {
    key: 'sushi-night',
    kind: 'eat',
    fields: { name: 'Sushi night', how: 'go_out', cost: '$$$', cuisine: 'Japanese' },
  },
  {
    key: 'burgers-and-fries',
    kind: 'eat',
    fields: { name: 'Burgers and fries', how: 'go_out', cost: '$$', cuisine: 'American' },
  },
  {
    key: 'pasta-and-a-bottle-of-wine',
    kind: 'eat',
    fields: {
      name: 'Pasta and a bottle of wine',
      how: 'cook',
      cost: '$$',
      cuisine: 'Italian',
      cookTime: '30_to_60',
      cookEffort: 'some',
    },
  },
  {
    key: 'breakfast-for-dinner',
    kind: 'eat',
    fields: {
      name: 'Breakfast for dinner',
      how: 'cook',
      cost: '$',
      cookTime: 'under_30',
      cookEffort: 'low',
    },
  },
  {
    key: 'ramen',
    kind: 'eat',
    fields: { name: 'Ramen', how: 'go_out', cost: '$$', cuisine: 'Japanese' },
  },
  {
    key: 'curry-takeout',
    kind: 'eat',
    fields: { name: 'Curry takeout', how: 'order_in', cost: '$$', cuisine: 'Indian' },
  },
  {
    key: 'picnic-lunch',
    kind: 'eat',
    fields: {
      name: 'Picnic lunch',
      how: 'cook',
      cost: '$',
      cookTime: 'under_30',
      cookEffort: 'low',
    },
  },
  {
    key: 'brunch-out',
    kind: 'eat',
    fields: { name: 'Brunch out', how: 'go_out', cost: '$$' },
  },
  {
    key: 'stir-fry-from-what-is-in-the-fridge',
    kind: 'eat',
    fields: {
      name: 'Stir fry from what is in the fridge',
      how: 'cook',
      cost: '$',
      cookTime: 'under_30',
      cookEffort: 'low',
    },
  },

  // Do (12)
  {
    key: 'walk-around-the-neighbourhood',
    kind: 'do',
    fields: {
      name: 'Walk around the neighbourhood',
      energy: 'low',
      timeNeeded: 'under_1h',
      place: 'out',
      cost: 'free',
    },
  },
  {
    key: 'hike-a-local-trail',
    kind: 'do',
    fields: {
      name: 'Hike a local trail',
      energy: 'lots',
      timeNeeded: 'half_day',
      place: 'out',
      cost: 'free',
    },
  },
  {
    key: 'mini-golf',
    kind: 'do',
    fields: { name: 'Mini golf', energy: 'some', timeNeeded: '1_to_3h', place: 'out', cost: '$$' },
  },
  {
    key: 'board-game-night',
    kind: 'do',
    fields: {
      name: 'Board game night',
      energy: 'low',
      timeNeeded: '1_to_3h',
      place: 'home',
      cost: 'free',
    },
  },
  {
    key: 'bowling',
    kind: 'do',
    fields: { name: 'Bowling', energy: 'some', timeNeeded: '1_to_3h', place: 'out', cost: '$$' },
  },
  {
    key: 'visit-a-museum',
    kind: 'do',
    fields: {
      name: 'Visit a museum',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$$',
    },
  },
  {
    key: 'farmers-market',
    kind: 'do',
    fields: {
      name: 'Farmers market',
      energy: 'low',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$',
    },
  },
  {
    key: 'bike-ride',
    kind: 'do',
    fields: {
      name: 'Bike ride',
      energy: 'lots',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: 'free',
    },
  },
  {
    key: 'puzzle-together',
    kind: 'do',
    fields: {
      name: 'Puzzle together',
      energy: 'low',
      timeNeeded: '1_to_3h',
      place: 'home',
      cost: 'free',
    },
  },
  {
    key: 'coffee-and-a-long-talk',
    kind: 'do',
    fields: {
      name: 'Coffee and a long talk',
      energy: 'low',
      timeNeeded: 'under_1h',
      place: 'out',
      cost: '$',
    },
  },
  {
    key: 'stargazing',
    kind: 'do',
    fields: {
      name: 'Stargazing',
      energy: 'low',
      timeNeeded: 'under_1h',
      place: 'out',
      cost: 'free',
    },
  },
  {
    key: 'dance-in-the-living-room',
    kind: 'do',
    fields: {
      name: 'Dance in the living room',
      energy: 'some',
      timeNeeded: 'under_1h',
      place: 'home',
      cost: 'free',
    },
  },

  // Watch (8)
  {
    key: 'a-comfort-movie-we-have-both-seen',
    kind: 'watch',
    fields: { name: 'A comfort movie we have both seen', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-documentary',
    kind: 'watch',
    fields: { name: 'A documentary', format: 'movie', length: 'regular' },
  },
  {
    key: 'next-episode-of-whatever-we-are-watching',
    kind: 'watch',
    fields: {
      name: 'Next episode of whatever we are watching',
      format: 'show',
      length: 'short',
    },
  },
  {
    key: 'an-old-classic',
    kind: 'watch',
    fields: { name: 'An old classic', format: 'movie', length: 'long' },
  },
  {
    key: 'a-comedy-special',
    kind: 'watch',
    fields: { name: 'A comedy special', format: 'show', length: 'regular' },
  },
  {
    key: 'an-animated-movie',
    kind: 'watch',
    fields: { name: 'An animated movie', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-thriller',
    kind: 'watch',
    fields: { name: 'A thriller', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-show-neither-of-us-has-tried',
    kind: 'watch',
    fields: { name: 'A show neither of us has tried', format: 'show', length: 'regular' },
  },

  // Chore (8)
  {
    key: 'tidy-the-entryway',
    kind: 'chore',
    fields: { name: 'Tidy the entryway', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'declutter-one-drawer',
    kind: 'chore',
    fields: { name: 'Declutter one drawer', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'change-the-bedsheets',
    kind: 'chore',
    fields: { name: 'Change the bedsheets', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'wash-the-car',
    kind: 'chore',
    fields: { name: 'Wash the car', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'clean-the-bathroom',
    kind: 'chore',
    fields: { name: 'Clean the bathroom', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'sort-the-pantry',
    kind: 'chore',
    fields: { name: 'Sort the pantry', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'vacuum-the-whole-place',
    kind: 'chore',
    fields: { name: 'Vacuum the whole place', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'clean-the-oven',
    kind: 'chore',
    fields: { name: 'Clean the oven', choreEffort: 'heavy', timeNeeded: '1_to_3h' },
  },
];
