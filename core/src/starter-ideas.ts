/**
 * The 100 starter ideas of the starter-more design (2026-12-23), 25 per kind, in kind blocks (eat,
 * do, watch, chore). Within a kind the order is the authored order: the first five of each kind are
 * the broadest picks, so the first 20 cards of the round robin stack are the crowd pleasers. The
 * owner approved the list as written (2026-12-23); the first 40 are the pack of design Appendix A.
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
  // Eat (25)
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
    key: 'sushi-night',
    kind: 'eat',
    fields: { name: 'Sushi night', how: 'go_out', cost: '$$$', cuisine: 'Japanese' },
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
  { key: 'brunch-out', kind: 'eat', fields: { name: 'Brunch out', how: 'go_out', cost: '$$' } },
  {
    key: 'ramen',
    kind: 'eat',
    fields: { name: 'Ramen', how: 'go_out', cost: '$$', cuisine: 'Japanese' },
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
    key: 'grilled-cheese-and-tomato-soup',
    kind: 'eat',
    fields: {
      name: 'Grilled cheese and tomato soup',
      how: 'cook',
      cost: '$',
      cookTime: 'under_30',
      cookEffort: 'low',
    },
  },
  {
    key: 'dim-sum',
    kind: 'eat',
    fields: { name: 'Dim sum', how: 'go_out', cost: '$$', cuisine: 'Chinese' },
  },
  {
    key: 'falafel-wraps',
    kind: 'eat',
    fields: { name: 'Falafel wraps', how: 'order_in', cost: '$', cuisine: 'Middle Eastern' },
  },
  {
    key: 'sheet-pan-dinner',
    kind: 'eat',
    fields: {
      name: 'Sheet pan dinner',
      how: 'cook',
      cost: '$',
      cookTime: '30_to_60',
      cookEffort: 'low',
    },
  },
  {
    key: 'pho',
    kind: 'eat',
    fields: { name: 'Pho', how: 'go_out', cost: '$', cuisine: 'Vietnamese' },
  },
  {
    key: 'cheese-board-dinner',
    kind: 'eat',
    fields: {
      name: 'Cheese board dinner',
      how: 'cook',
      cost: '$$',
      cookTime: 'under_30',
      cookEffort: 'low',
    },
  },
  {
    key: 'bake-something-sweet-together',
    kind: 'eat',
    fields: {
      name: 'Bake something sweet together',
      how: 'cook',
      cost: '$',
      cookTime: '30_to_60',
      cookEffort: 'some',
    },
  },
  {
    key: 'greek-takeout',
    kind: 'eat',
    fields: { name: 'Greek takeout', how: 'order_in', cost: '$$', cuisine: 'Greek' },
  },
  {
    key: 'korean-barbecue',
    kind: 'eat',
    fields: { name: 'Korean barbecue', how: 'go_out', cost: '$$$', cuisine: 'Korean' },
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
  {
    key: 'slow-cooker-chili',
    kind: 'eat',
    fields: {
      name: 'Slow cooker chili',
      how: 'cook',
      cost: '$',
      cookTime: 'over_60',
      cookEffort: 'low',
    },
  },
  {
    key: 'bakery-run-and-coffee',
    kind: 'eat',
    fields: { name: 'Bakery run and coffee', how: 'go_out', cost: '$' },
  },
  {
    key: 'dumplings-from-scratch',
    kind: 'eat',
    fields: {
      name: 'Dumplings from scratch',
      how: 'cook',
      cost: '$',
      cuisine: 'Chinese',
      cookTime: 'over_60',
      cookEffort: 'lots',
    },
  },
  {
    key: 'fancy-steak-dinner-at-home',
    kind: 'eat',
    fields: {
      name: 'Fancy steak dinner at home',
      how: 'cook',
      cost: '$$$',
      cookTime: '30_to_60',
      cookEffort: 'lots',
    },
  },

  // Do (25)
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
    key: 'mini-golf',
    kind: 'do',
    fields: { name: 'Mini golf', energy: 'some', timeNeeded: '1_to_3h', place: 'out', cost: '$$' },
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
    key: 'bowling',
    kind: 'do',
    fields: { name: 'Bowling', energy: 'some', timeNeeded: '1_to_3h', place: 'out', cost: '$$' },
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
    key: 'browse-a-bookshop',
    kind: 'do',
    fields: {
      name: 'Browse a bookshop',
      energy: 'low',
      timeNeeded: 'under_1h',
      place: 'out',
      cost: 'free',
    },
  },
  {
    key: 'go-for-a-drive-with-no-destination',
    kind: 'do',
    fields: {
      name: 'Go for a drive with no destination',
      energy: 'low',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$',
    },
  },
  {
    key: 'arcade-night',
    kind: 'do',
    fields: {
      name: 'Arcade night',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$$',
    },
  },
  {
    key: 'day-at-the-beach-or-lake',
    kind: 'do',
    fields: {
      name: 'Day at the beach or lake',
      energy: 'some',
      timeNeeded: 'half_day',
      place: 'out',
      cost: '$',
    },
  },
  {
    key: 'plan-a-trip-together',
    kind: 'do',
    fields: {
      name: 'Plan a trip together',
      energy: 'low',
      timeNeeded: 'under_1h',
      place: 'home',
      cost: 'free',
    },
  },
  {
    key: 'live-music-night',
    kind: 'do',
    fields: {
      name: 'Live music night',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$$',
    },
  },
  {
    key: 'karaoke',
    kind: 'do',
    fields: { name: 'Karaoke', energy: 'some', timeNeeded: '1_to_3h', place: 'out', cost: '$$' },
  },
  {
    key: 'play-a-video-game-together',
    kind: 'do',
    fields: {
      name: 'Play a video game together',
      energy: 'low',
      timeNeeded: '1_to_3h',
      place: 'home',
      cost: 'free',
    },
  },
  {
    key: 'thrift-store-trip',
    kind: 'do',
    fields: {
      name: 'Thrift store trip',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$',
    },
  },
  {
    key: 'ice-skating',
    kind: 'do',
    fields: {
      name: 'Ice skating',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$$',
    },
  },
  {
    key: 'pottery-or-painting-class',
    kind: 'do',
    fields: {
      name: 'Pottery or painting class',
      energy: 'some',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$$$',
    },
  },
  {
    key: 'climbing-gym',
    kind: 'do',
    fields: {
      name: 'Climbing gym',
      energy: 'lots',
      timeNeeded: '1_to_3h',
      place: 'out',
      cost: '$$',
    },
  },
  {
    key: 'day-trip-somewhere-new',
    kind: 'do',
    fields: {
      name: 'Day trip somewhere new',
      energy: 'some',
      timeNeeded: 'all_day',
      place: 'out',
      cost: '$$',
    },
  },

  // Watch (25)
  {
    key: 'a-comfort-movie-we-have-both-seen',
    kind: 'watch',
    fields: { name: 'A comfort movie we have both seen', format: 'movie', length: 'regular' },
  },
  {
    key: 'next-episode-of-whatever-we-are-watching',
    kind: 'watch',
    fields: { name: 'Next episode of whatever we are watching', format: 'show', length: 'short' },
  },
  {
    key: 'a-comedy-special',
    kind: 'watch',
    fields: { name: 'A comedy special', format: 'show', length: 'regular' },
  },
  {
    key: 'a-show-neither-of-us-has-tried',
    kind: 'watch',
    fields: { name: 'A show neither of us has tried', format: 'show', length: 'regular' },
  },
  {
    key: 'an-animated-movie',
    kind: 'watch',
    fields: { name: 'An animated movie', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-romantic-comedy',
    kind: 'watch',
    fields: { name: 'A romantic comedy', format: 'movie', length: 'regular', genre: 'Romance' },
  },
  {
    key: 'a-thriller',
    kind: 'watch',
    fields: { name: 'A thriller', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-documentary',
    kind: 'watch',
    fields: { name: 'A documentary', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-cooking-competition-show',
    kind: 'watch',
    fields: {
      name: 'A cooking competition show',
      format: 'show',
      length: 'regular',
      genre: 'Reality',
    },
  },
  {
    key: 'a-heist-movie',
    kind: 'watch',
    fields: { name: 'A heist movie', format: 'movie', length: 'regular', genre: 'Crime' },
  },
  {
    key: 'a-sitcom-marathon',
    kind: 'watch',
    fields: { name: 'A sitcom marathon', format: 'show', length: 'short', genre: 'Comedy' },
  },
  {
    key: 'a-mystery',
    kind: 'watch',
    fields: { name: 'A mystery', format: 'movie', length: 'regular', genre: 'Mystery' },
  },
  {
    key: 'a-musical',
    kind: 'watch',
    fields: { name: 'A musical', format: 'movie', length: 'long', genre: 'Musical' },
  },
  {
    key: 'a-sci-fi-movie',
    kind: 'watch',
    fields: { name: 'A sci fi movie', format: 'movie', length: 'regular', genre: 'Sci fi' },
  },
  {
    key: 'a-nature-series',
    kind: 'watch',
    fields: { name: 'A nature series', format: 'show', length: 'short', genre: 'Documentary' },
  },
  {
    key: 'a-true-crime-series',
    kind: 'watch',
    fields: { name: 'A true crime series', format: 'show', length: 'regular', genre: 'True crime' },
  },
  {
    key: 'a-movie-based-on-a-true-story',
    kind: 'watch',
    fields: { name: 'A movie based on a true story', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-mini-series-we-can-finish-this-week',
    kind: 'watch',
    fields: { name: 'A mini series we can finish this week', format: 'show', length: 'regular' },
  },
  {
    key: 'an-old-classic',
    kind: 'watch',
    fields: { name: 'An old classic', format: 'movie', length: 'long' },
  },
  {
    key: 'a-scary-movie',
    kind: 'watch',
    fields: { name: 'A scary movie', format: 'movie', length: 'regular', genre: 'Horror' },
  },
  {
    key: 'a-movie-from-the-year-we-met',
    kind: 'watch',
    fields: { name: 'A movie from the year we met', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-movie-in-another-language',
    kind: 'watch',
    fields: { name: 'A movie in another language', format: 'movie', length: 'regular' },
  },
  {
    key: 'a-concert-film',
    kind: 'watch',
    fields: { name: 'A concert film', format: 'movie', length: 'regular', genre: 'Music' },
  },
  {
    key: 'a-big-game-or-match',
    kind: 'watch',
    fields: { name: 'A big game or match', format: 'show', length: 'long', genre: 'Sports' },
  },
  {
    key: 'a-fantasy-epic',
    kind: 'watch',
    fields: { name: 'A fantasy epic', format: 'movie', length: 'long', genre: 'Fantasy' },
  },

  // Chore (25)
  {
    key: 'tidy-the-entryway',
    kind: 'chore',
    fields: { name: 'Tidy the entryway', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'change-the-bedsheets',
    kind: 'chore',
    fields: { name: 'Change the bedsheets', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'declutter-one-drawer',
    kind: 'chore',
    fields: { name: 'Declutter one drawer', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'wipe-down-the-kitchen',
    kind: 'chore',
    fields: { name: 'Wipe down the kitchen', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'plan-the-meals-for-the-week-together',
    kind: 'chore',
    fields: {
      name: 'Plan the meals for the week together',
      choreEffort: 'light',
      timeNeeded: 'under_1h',
    },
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
    key: 'fold-and-put-away-the-laundry',
    kind: 'chore',
    fields: { name: 'Fold and put away the laundry', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'water-the-plants',
    kind: 'chore',
    fields: { name: 'Water the plants', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'sort-the-pantry',
    kind: 'chore',
    fields: { name: 'Sort the pantry', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'grocery-run',
    kind: 'chore',
    fields: { name: 'Grocery run', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'tackle-the-dish-pile-together',
    kind: 'chore',
    fields: { name: 'Tackle the dish pile together', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'vacuum-the-whole-place',
    kind: 'chore',
    fields: { name: 'Vacuum the whole place', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'meal-prep-for-the-week',
    kind: 'chore',
    fields: { name: 'Meal prep for the week', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'dust-the-shelves',
    kind: 'chore',
    fields: { name: 'Dust the shelves', choreEffort: 'light', timeNeeded: 'under_1h' },
  },
  {
    key: 'clean-out-the-fridge',
    kind: 'chore',
    fields: { name: 'Clean out the fridge', choreEffort: 'medium', timeNeeded: 'under_1h' },
  },
  {
    key: 'mop-the-floors',
    kind: 'chore',
    fields: { name: 'Mop the floors', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'clean-the-windows',
    kind: 'chore',
    fields: { name: 'Clean the windows', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'sort-the-paperwork-and-bills',
    kind: 'chore',
    fields: { name: 'Sort the paperwork and bills', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'tidy-the-balcony-or-garden',
    kind: 'chore',
    fields: { name: 'Tidy the balcony or garden', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'donate-old-clothes',
    kind: 'chore',
    fields: { name: 'Donate old clothes', choreEffort: 'medium', timeNeeded: '1_to_3h' },
  },
  {
    key: 'organize-the-closet',
    kind: 'chore',
    fields: { name: 'Organize the closet', choreEffort: 'heavy', timeNeeded: 'half_day' },
  },
  {
    key: 'clean-the-oven',
    kind: 'chore',
    fields: { name: 'Clean the oven', choreEffort: 'heavy', timeNeeded: '1_to_3h' },
  },
  {
    key: 'deep-clean-the-kitchen',
    kind: 'chore',
    fields: { name: 'Deep clean the kitchen', choreEffort: 'heavy', timeNeeded: 'half_day' },
  },
  {
    key: 'clear-out-the-garage-or-storage',
    kind: 'chore',
    fields: {
      name: 'Clear out the garage or storage',
      choreEffort: 'heavy',
      timeNeeded: 'half_day',
    },
  },
];
