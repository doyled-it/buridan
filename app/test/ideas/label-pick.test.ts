import { createLabelPickStore } from '../../src/ideas/label-pick';

describe('label pick store', () => {
  it('begin sets the owner and the ids and notifies', () => {
    const store = createLabelPickStore();
    const seen = jest.fn();
    store.subscribe(seen);
    store.begin('new', ['std:alcohol']);
    expect(store.owner()).toBe('new');
    expect(store.get()).toEqual(['std:alcohol']);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('set notifies only when the ids change and keeps its own copy', () => {
    const store = createLabelPickStore();
    const input = ['a'];
    store.begin('x', input);
    const seen = jest.fn();
    const off = store.subscribe(seen);
    store.set(['a']);
    expect(seen).not.toHaveBeenCalled();
    store.set(['a', 'b']);
    expect(seen).toHaveBeenCalledTimes(1);
    input.push('z');
    expect(store.get()).toEqual(['a', 'b']);
    off();
    store.set([]);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
