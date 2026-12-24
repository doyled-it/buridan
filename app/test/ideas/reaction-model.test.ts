import {
  createReactionOverlay,
  reactionButton,
  reactionItems,
} from '../../src/ideas/reaction-model';

const values = (items: { value: string | null }[]): (string | null)[] =>
  items.map((item) => item.value);

const labels = (items: { label: string }[]): string[] => items.map((item) => item.label);

describe('reaction items, design 14.6', () => {
  it('chore items omit Not for me', () => {
    expect(labels(reactionItems('chore', null))).toEqual(['Love it', 'Fine']);
    expect(values(reactionItems('chore', null))).toEqual(['love', 'fine']);
  });

  it('eat items include all three and no Clear when unset', () => {
    const items = reactionItems('eat', null);
    expect(labels(items)).toEqual(['Love it', 'Fine', 'Not for me']);
    expect(values(items)).toEqual(['love', 'fine', 'not_for_me']);
    expect(values(items)).not.toContain(null);
  });

  it('Clear appears when a reaction is set', () => {
    const items = reactionItems('eat', 'fine');
    expect(labels(items)).toEqual(['Love it', 'Fine', 'Not for me', 'Clear']);
    expect(items[items.length - 1]).toEqual({ value: null, label: 'Clear', glyph: 'x' });
  });

  it('a chore holding not_for_me shows it on the button and offers Clear, Love it and Fine', () => {
    expect(reactionButton('not_for_me')).toEqual({ label: 'Not for me', glyph: 'ban' });
    expect(labels(reactionItems('chore', 'not_for_me'))).toEqual(['Love it', 'Fine', 'Clear']);
  });

  it('button label is React when empty', () => {
    expect(reactionButton(null)).toEqual({ label: 'React', glyph: 'smile-plus' });
    expect(reactionButton('love')).toEqual({ label: 'Love it', glyph: 'heart' });
    expect(reactionButton('fine')).toEqual({ label: 'Fine', glyph: 'thumbs-up' });
  });
});

describe('reaction overlay, design 14.6', () => {
  it('overlay set then get returns the optimistic value and clear removes it', () => {
    const overlay = createReactionOverlay();
    expect(overlay.get('idea-1')).toBeUndefined();
    overlay.set('idea-1', 'love');
    expect(overlay.get('idea-1')).toBe('love');
    overlay.set('idea-1', null);
    expect(overlay.get('idea-1')).toBeNull();
    overlay.set('idea-1', 'not_for_me');
    overlay.clear('idea-1');
    expect(overlay.get('idea-1')).toBeUndefined();
  });

  it('overlay notifies subscribers on set and clear', () => {
    const overlay = createReactionOverlay();
    const listener = jest.fn();
    const unsubscribe = overlay.subscribe(listener);

    overlay.set('idea-1', 'fine');
    expect(listener).toHaveBeenCalledTimes(1);

    overlay.set('idea-1', 'fine');
    expect(listener).toHaveBeenCalledTimes(1);

    overlay.clear('idea-1');
    expect(listener).toHaveBeenCalledTimes(2);

    overlay.clear('idea-1');
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    overlay.set('idea-2', 'love');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
