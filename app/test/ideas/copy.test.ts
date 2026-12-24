import { COPY, added, deleted, ideasCount, noResults, unconfirmed } from '../../src/ideas/copy';

describe('copy table, design section 7', () => {
  it('first launch', () => {
    expect(COPY.firstLaunch.title).toBe('Never argue about what to do again.');
    expect(COPY.firstLaunch.nameLabel).toBe('What should your partner call you?');
    expect(COPY.firstLaunch.nameHelp).toBe('Only your partner sees this. There is no account.');
    expect(COPY.firstLaunch.startList).toBe('Start our list');
    expect(COPY.firstLaunch.alreadyStarted).toBe('My partner already started one');
  });

  it('empty list', () => {
    expect(COPY.empty.title).toBe('Nothing on the list yet.');
    expect(COPY.empty.body).toBe(
      'Add the first thing you could do tonight, or flip through some starter ideas and keep the ones you like.',
    );
  });

  it('no results', () => {
    expect(noResults('Watch', 'Just us')).toBe('No Watch ideas with the label Just us.');
    expect(noResults('Watch', null)).toBe('No Watch ideas.');
    expect(noResults(null, 'Just us')).toBe('No ideas with the label Just us.');
    expect(noResults(null, null)).toBe('No ideas.');
    expect(COPY.clearFilters).toBe('Clear filters');
  });

  it('add and save', () => {
    expect(COPY.form.newTitle).toBe('New idea');
    expect(COPY.form.save).toBe('Save');
    expect(COPY.form.nameError).toBe('Give it a name');
    expect(COPY.form.kindHint).toBe('Guessed from the name. Tap to change.');
  });

  it('change kind', () => {
    expect(COPY.form.changeKind).toBe('Change kind');
    expect(COPY.form.changeKindHint).toBe(
      "Your partner's reaction does not carry over. They can react again.",
    );
  });

  it('unconfirmed save', () => {
    expect(COPY.unconfirmedTitle).toBe('Checking that this saved');
    expect(unconfirmed('Thai takeout')).toBe(
      'Could not confirm that Thai takeout saved. If it is missing, add it again.',
    );
  });

  it('added and deleted', () => {
    expect(added('Thai takeout')).toBe('Added Thai takeout. Undo');
    expect(deleted('Thai takeout')).toBe('Deleted Thai takeout. Undo');
  });

  it('save failed', () => {
    expect(COPY.saveFailed).toBe('Could not save. Nothing was lost. Try again.');
  });

  it('discard', () => {
    expect(COPY.discard.title).toBe('Discard this idea?');
    expect(COPY.discard.action).toBe('Discard idea');
    expect(COPY.discard.keep).toBe('Keep editing');
  });

  it('both love', () => {
    expect(COPY.bothLove).toBe('You both love this');
  });

  it('reactions', () => {
    expect(COPY.reactionText.loveIt).toBe('Love it');
    expect(COPY.reactionText.fine).toBe('Fine');
    expect(COPY.reactionText.notForMe).toBe('Not for me');
    expect(COPY.reactionText.react).toBe('React');
    expect(COPY.reactionText.clear).toBe('Clear');
  });

  it('remove label', () => {
    expect(COPY.removeLabel.body).toBe(
      'Removing a label takes it off every idea, for both of you.',
    );
    expect(COPY.removeLabel.remove).toBe('Remove label');
    expect(COPY.removeLabel.keep).toBe('Keep label');
  });

  it('starter', () => {
    expect(COPY.starter.intro).toBe(
      'Keep what sounds good. Skip the rest. Nothing here is a commitment, and you can change any detail after you keep one.',
    );
    expect(COPY.starter.end(100)).toBe('That is all 100. Add your own any time.');
    expect(COPY.extra.starterProgress(7, 100, 12)).toBe('Idea 7 of 100 · 12 kept');
    expect(COPY.extra.starterPaused(20, 100, 3)).toBe('20 of 100 done · 3 kept');
    expect(COPY.extra.starterPrompt).toEqual({
      title: 'Keep going?',
      body: 'You can come back to starter ideas any time from the Ideas screen.',
      keepGoing: 'Keep going',
      doneForNow: 'Done for now',
    });
    expect(COPY.extra.noMatches('zzz')).toBe('No ideas match zzz.');
  });
});

describe('copy from the mockups', () => {
  it('labels sheet, form sections and the starter and list controls', () => {
    expect(COPY.labels.intro).toBe(
      "Labels are shared with your partner. Use them to filter the list, and in tonight's conditions to require or leave out ideas, such as Alcohol.",
    );
    expect(COPY.labels.footer).toBe(
      'Swipe a label left to remove it, or open it and tap Remove. Removing a label takes it off every idea, for both of you.',
    );
    expect(COPY.labels.newLabel).toBe('New label');
    expect(COPY.labels.title).toBe('Labels');
    expect(COPY.form.sections.name).toBe('Name');
    expect(COPY.form.sections.kind).toBe('Kind');
    expect(COPY.form.sections.how).toBe('How');
    expect(COPY.form.sections.cost).toBe('Cost');
    expect(COPY.form.sections.cuisine).toBe('Cuisine, optional');
    expect(COPY.form.sections.labels).toBe('Labels');
    expect(COPY.form.sections.timeOfDay).toBe('Time of day, day type');
    expect(COPY.form.addCuisine).toBe('Add cuisine');
    expect(COPY.done).toBe('Done');
    expect(COPY.skip).toBe('Skip');
    expect(COPY.keep).toBe('Keep');
    expect(COPY.backToLast).toBe('Back to the last one');
    expect(COPY.starter.title).toBe('Starter ideas');
    expect(COPY.list.searchPlaceholder).toBe('Search ideas');
    expect(COPY.empty.browseStarter).toBe('Browse starter ideas');
  });
});

describe('templates', () => {
  it('ideasCount', () => {
    expect(ideasCount(0)).toBe('0 ideas');
    expect(ideasCount(1)).toBe('1 idea');
    expect(ideasCount(9)).toBe('9 ideas');
  });
});

describe('extra strings the design does not specify', () => {
  it('lists them under COPY.extra', () => {
    expect(COPY.extra.pickingLater).toBe('Picking arrives in a later update');
    expect(COPY.extra.reactionFailed).toBe('Could not save that reaction. Try again.');
    expect(COPY.extra.nameTooLong).toBe('Use a shorter name');
    expect(COPY.extra.joiningLater).toBe('Joining arrives in a later update');
    expect(COPY.extra.startFailed).toBe('Could not start the list. Try again.');
    expect(COPY.extra.labelExists('Just us')).toBe('A label called Just us already exists');
    expect(COPY.extra.readOnly).toBe('This copy is read-only.');
    expect(COPY.extra.labelNotAdded('Just us')).toBe(
      'Could not add the label Just us. Add it from the edit screen.',
    );
    expect(COPY.extra.notesTooLong).toBe('Shorten the notes.');
  });
});
