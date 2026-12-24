// Every string the ideas screens show, in one place. Source: design section 7
// of docs/superpowers/specs/2026-12-12-ideas-screens-design.md, plus the
// mockups in docs/design/src/screens/. Strings the design does not specify
// live under `extra` until the owner approves them.

import { LIMITS } from '@buridan/core';

export const COPY = {
  firstLaunch: {
    title: 'Never argue about what to do again.',
    intro:
      'Keep one list of things you both might want to do. Buridan picks fairly when neither of you can.',
    nameLabel: 'What should your partner call you?',
    nameHelp: 'Only your partner sees this. There is no account.',
    startList: 'Start our list',
    alreadyStarted: 'My partner already started one',
  },
  empty: {
    title: 'Nothing on the list yet.',
    body: 'Add the first thing you could do tonight, or flip through some starter ideas and keep the ones you like.',
    browseStarter: 'Browse starter ideas',
  },
  list: {
    title: 'Ideas',
    searchPlaceholder: 'Search ideas',
  },
  tabs: { tonight: 'Tonight', ideas: 'Ideas', history: 'History' },
  clearFilters: 'Clear filters',
  undo: 'Undo',
  bothLove: 'You both love this',
  reactionText: {
    loveIt: 'Love it',
    fine: 'Fine',
    notForMe: 'Not for me',
    react: 'React',
    clear: 'Clear',
  },
  form: {
    newTitle: 'New idea',
    save: 'Save',
    nameError: 'Give it a name',
    kindHint: 'Guessed from the name. Tap to change.',
    changeKind: 'Change kind',
    changeKindHint: "Your partner's reaction does not carry over. They can react again.",
    addCuisine: 'Add cuisine',
    sections: {
      name: 'Name',
      kind: 'Kind',
      how: 'How',
      cost: 'Cost',
      cuisine: 'Cuisine, optional',
      labels: 'Labels',
      timeOfDay: 'Time of day, day type',
    },
  },
  unconfirmedTitle: 'Checking that this saved',
  saveFailed: 'Could not save. Nothing was lost. Try again.',
  discard: {
    title: 'Discard this idea?',
    action: 'Discard idea',
    keep: 'Keep editing',
  },
  removeLabel: {
    body: 'Removing a label takes it off every idea, for both of you.',
    remove: 'Remove label',
    keep: 'Keep label',
  },
  labels: {
    title: 'Labels',
    intro:
      "Labels are shared with your partner. Use them to filter the list, and in tonight's conditions to require or leave out ideas, such as Alcohol.",
    footer:
      'Swipe a label left to remove it, or open it and tap Remove. Removing a label takes it off every idea, for both of you.',
    newLabel: 'New label',
  },
  starter: {
    title: 'Starter ideas',
    intro:
      'Keep what sounds good. Skip the rest. Nothing here is a commitment, and you can change any detail after you keep one.',
    end: (total: number) => `That is all ${total}. Add your own any time.`,
  },
  done: 'Done',
  skip: 'Skip',
  keep: 'Keep',
  backToLast: 'Back to the last one',
  extra: {
    pickingLater: 'Picking arrives in a later update',
    reactionFailed: 'Could not save that reaction. Try again.',
    nameTooLong: 'Use a shorter name',
    joiningLater: 'Joining arrives in a later update',
    startFailed: 'Could not start the list. Try again.',
    edit: 'Edit',
    delete: 'Delete',
    reactToIdea: 'React to this idea',
    reactionCleared: 'Reaction cleared',
    reactionMenu: 'Reactions',
    labelExists: (name: string) => `A label called ${name} already exists`,
    readOnly: 'This copy is read-only.',
    // The no-results line when only a search text narrows the list.
    noMatches: (query: string) => `No ideas match ${query}.`,
    starterProgress: (position: number, total: number, kept: number) =>
      `Idea ${position} of ${total} · ${kept} kept`,
    // The count line while the keep-going prompt shows: there is no card N then.
    starterPaused: (decided: number, total: number, kept: number) =>
      `${decided} of ${total} done · ${kept} kept`,
    // The keep-going prompt, shown once after the first 20 decisions.
    starterPrompt: {
      title: 'Keep going?',
      body: 'You can come back to starter ideas any time from the Ideas screen.',
      keepGoing: 'Keep going',
      doneForNow: 'Done for now',
    },
    labelNotAdded: (name: string) =>
      `Could not add the label ${name}. Add it from the edit screen.`,
    notesTooLong: 'Shorten the notes.',
    nameOneLine: 'Keep the name on one line',
    badCharacters: 'Remove the unusual characters',
    linkInvalid: 'Use a web link that starts with http or https',
    linkTooLong: 'Use a shorter link',
    fieldTooLong: 'Use something shorter',
    labelLimit: `An idea can have ${LIMITS.labelsPerIdea} labels`,
    renameLabel: (name: string) => `Rename ${name}`,
    labelNameField: 'Label name',
    newLabelField: 'New label name',
    addLabel: 'Add',
    saveLabel: 'Save',
    cancelLabel: 'Cancel',
    removeLabelTitle: (name: string) => `Remove ${name}?`,
    labelPending: 'Created when you save',
    noLabels: 'No labels',
    editLabels: 'Edit labels',
    removeLabelAction: 'Remove',
    swipeRemove: 'Remove',
    addIdea: 'Add an idea',
    allKinds: 'All',
    kindFilter: 'Kind',
    labelsFilter: 'Labels',
    labelsFilterSelected: (n: number) => `Labels, ${n} selected`,
    loadingIdeas: 'Loading your ideas',
    closeRow: 'Hide the delete button',
    addIdeaShort: 'Add idea',
    addLinkNotes: 'Add a link or notes',
    linkLabel: 'Link',
    notesLabel: 'Notes',
    openLink: 'Open link',
    linkOpenFailed: 'Could not open the link.',
    deleteIdea: 'Delete idea',
    discardChanges: {
      title: 'Discard your changes?',
      action: 'Discard changes',
      keep: 'Keep editing',
    },
    editUnconfirmed: 'Could not confirm that your changes saved. Try again.',
    changeKindChoose: 'Change this idea to',
    changeKindConfirm: (kindLabel: string) => `Change to ${kindLabel}`,
    changeKindCancel: 'Cancel',
    kindChanged: (name: string, kindLabel: string) => `Changed ${name} to ${kindLabel}.`,
    fixFields: 'Check the fields marked above, then try again.',
    secondCopy: 'A second copy of this idea may exist. Check your list.',
    addAgain: 'Add again',
    clearSearch: 'Clear search',
    editTitle: 'Edit idea',
    closeForm: 'Close',
    ideaNotFound: 'That idea is not here any more.',
    addGenre: 'Add genre',
    nameCount: (n: number, max: number) => `${n} of ${max}`,
    addedIdeas: (n: number) => `Added ${n === 1 ? '1 idea' : `${n} ideas`}`,
    starterCard: (position: number, total: number) => `Card ${position} of ${total}`,
    starterKept: (name: string) => `Kept ${name}`,
    starterSkipped: (name: string) => `Skipped ${name}`,
    starterBack: (name: string) => `Back to ${name}`,
    starterLoading: 'Loading the starter ideas',
    fieldLabel: {
      cookTime: 'Cook time',
      cookEffort: 'Cook effort',
      energy: 'Energy',
      timeNeeded: 'Time needed',
      place: 'Place',
      format: 'Format',
      length: 'Length',
      genre: 'Genre, optional',
      choreEffort: 'Effort',
    },
  },
} as const;

export function addedBy(partner: string): string {
  return `${partner} added this`;
}

export function reactionSelected(label: string): string {
  return `${label} selected`;
}

export function yourReaction(label: string): string {
  return `Your reaction: ${label.toLowerCase()}`;
}

export function added(name: string): string {
  return `Added ${name}. Undo`;
}

export function deleted(name: string): string {
  return `Deleted ${name}. Undo`;
}

// The toast text: its Undo is a button of its own, so the word is not repeated here.
export function deletedToast(name: string): string {
  return `Deleted ${name}.`;
}

// The toast text: its Undo is a button of its own, so the word is not repeated here.
export function addedToast(name: string): string {
  return `Added ${name}.`;
}

export function unconfirmed(name: string): string {
  return `Could not confirm that ${name} saved. If it is missing, add it again.`;
}

// Builds "No {kind} ideas{ with the label {label}}." with no stray spaces.
export function noResults(kindLabel: string | null, labelName: string | null): string {
  const kind = kindLabel === null ? '' : `${kindLabel} `;
  const label = labelName === null ? '' : ` with the label ${labelName}`;
  return `No ${kind}ideas${label}.`;
}

export function ideasCount(n: number): string {
  return n === 1 ? '1 idea' : `${n} ideas`;
}
