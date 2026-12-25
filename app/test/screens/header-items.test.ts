// Which header items each screen declares. iOS draws them as native toolbar items (glass on iOS 26);
// Android keeps the in-page headers, so it declares none.

import { COPY } from '../../src/ideas/copy';
import { nativeHeader, type HeaderScreen } from '../../src/shell/header-items';

const ids = (items: { id: string }[]): string[] => items.map((i) => i.id);

describe('nativeHeader on Android', () => {
  it.each<HeaderScreen>(['ideas', 'new', 'edit', 'labels', 'starter'])(
    'declares nothing for %s (the in-page header stays)',
    (screen) => {
      expect(nativeHeader(screen, 'android')).toBeNull();
    },
  );
});

describe('nativeHeader on iOS', () => {
  it('the Ideas list has a large title and a glass plus on the right, only when adding is allowed', () => {
    const spec = nativeHeader('ideas', 'ios', { canAdd: true });
    expect(spec?.title).toBe(COPY.list.title);
    expect(spec?.largeTitle).toBe(true);
    expect(ids(spec?.left ?? [])).toEqual([]);
    expect(spec?.right).toEqual([
      expect.objectContaining({
        id: 'add',
        symbol: 'plus',
        label: COPY.extra.addIdeaShort,
        testID: 'add-idea',
      }),
    ]);
    expect(ids(nativeHeader('ideas', 'ios', { canAdd: false })?.right ?? [])).toEqual([]);
  });

  it('the Ideas list adds a Starter ideas action before the plus, only when asked', () => {
    const both = nativeHeader('ideas', 'ios', { canAdd: true, starter: true });
    expect(ids(both?.right ?? [])).toEqual(['starter', 'add']);
    expect(both?.right[0]).toEqual(
      expect.objectContaining({ symbol: 'sparkles', label: COPY.starter.title }),
    );
    expect(ids(nativeHeader('ideas', 'ios', { canAdd: true })?.right ?? [])).toEqual(['add']);
  });

  it('the add form has a glass X on the left, a centred title and a prominent Save on the right', () => {
    const spec = nativeHeader('new', 'ios', { canSave: true });
    expect(spec?.title).toBe(COPY.form.newTitle);
    expect(spec?.largeTitle).toBe(false);
    expect(spec?.left).toEqual([
      expect.objectContaining({ id: 'close', symbol: 'xmark', label: COPY.extra.closeForm }),
    ]);
    expect(spec?.right).toEqual([
      expect.objectContaining({
        id: 'save',
        label: COPY.form.save,
        prominent: true,
        disabled: false,
        testID: 'form-save',
      }),
    ]);
  });

  it('Save is disabled while a save is running', () => {
    const spec = nativeHeader('new', 'ios', { canSave: true, saveDisabled: true });
    expect(spec?.right[0]).toEqual(expect.objectContaining({ id: 'save', disabled: true }));
  });

  it('the edit form has the same items under the Edit idea title, and no Save when it is view only', () => {
    const spec = nativeHeader('edit', 'ios', { canSave: true });
    expect(spec?.title).toBe(COPY.extra.editTitle);
    expect(ids(spec?.left ?? [])).toEqual(['close']);
    expect(ids(spec?.right ?? [])).toEqual(['save']);
    expect(ids(nativeHeader('edit', 'ios', { canSave: false })?.right ?? [])).toEqual([]);
    expect(ids(nativeHeader('edit', 'ios', { canSave: false })?.left ?? [])).toEqual(['close']);
  });

  it('the Labels sheet has Done on the right and nothing on the left', () => {
    const spec = nativeHeader('labels', 'ios');
    expect(spec?.title).toBe(COPY.labels.title);
    expect(ids(spec?.left ?? [])).toEqual([]);
    expect(spec?.right).toEqual([
      expect.objectContaining({ id: 'done', label: COPY.done, prominent: false }),
    ]);
  });

  it('the starter sheet has Done on the right and nothing on the left', () => {
    const spec = nativeHeader('starter', 'ios');
    expect(spec?.title).toBe(COPY.starter.title);
    expect(ids(spec?.left ?? [])).toEqual([]);
    expect(spec?.right).toEqual([
      expect.objectContaining({ id: 'done', label: COPY.done, testID: 'starter-done' }),
    ]);
  });

  it('the Ideas header adds the Us item before the other actions, named for its state', () => {
    const calm = nativeHeader('ideas', 'ios', {
      canAdd: true,
      starter: true,
      us: { attention: false },
    });
    expect(ids(calm?.right ?? [])).toEqual(['us', 'starter', 'add']);
    const us = calm?.right[0];
    expect(us).toEqual(expect.objectContaining({ label: 'Us', symbol: 'person.2' }));
    const alert = nativeHeader('ideas', 'ios', { us: { attention: true } })?.right[0];
    expect(alert).toEqual(
      expect.objectContaining({ label: 'Us, needs attention', symbol: 'person.2.fill' }),
    );
  });
});
