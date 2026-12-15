import { listIdeas, opKey } from '@buridan/core';
import type { AppWriteResult, BootState, Mode } from '../../src/runtime/app-session';
import { adaptSession, mapWrite, needsOnboarding } from '../../src/ideas/session';
import { createFakeSession } from '../support/fake-session';

describe('mapWrite', () => {
  it('maps ok with a bigint counter to a number', () => {
    expect(mapWrite({ ok: true, counter: 7n })).toEqual({ kind: 'ok', counter: 7 });
  });

  it('folds seal_failed and closed into not_started', () => {
    expect(mapWrite({ ok: false, reason: 'seal_failed' })).toEqual({ kind: 'not_started' });
    expect(mapWrite({ ok: false, reason: 'closed' })).toEqual({ kind: 'not_started' });
  });

  it('folds space_deleted and read_only into read_only', () => {
    expect(mapWrite({ ok: false, reason: 'space_deleted' })).toEqual({ kind: 'read_only' });
    expect(mapWrite({ ok: false, reason: 'read_only' })).toEqual({ kind: 'read_only' });
  });

  it('keeps maybe_saved with its counter', () => {
    expect(mapWrite({ ok: false, reason: 'maybe_saved', counter: 12n })).toEqual({
      kind: 'maybe_saved',
      counter: 12,
    });
  });

  it('passes invalid_draft, payload_too_large and not_started through', () => {
    const cases: [AppWriteResult, string][] = [
      [{ ok: false, reason: 'invalid_draft' }, 'invalid_draft'],
      [{ ok: false, reason: 'payload_too_large' }, 'payload_too_large'],
      [{ ok: false, reason: 'not_started' }, 'not_started'],
    ];
    for (const [input, kind] of cases) expect(mapWrite(input)).toEqual({ kind });
  });
});

describe('adaptSession', () => {
  it('snapshot returns the same object until a subscribe callback fires, then a new one with version + 1', () => {
    const fake = createFakeSession();
    const ideas = adaptSession(fake);
    const calls: number[] = [];
    ideas.subscribe(() => calls.push(ideas.snapshot().version));
    const a = ideas.snapshot();
    expect(ideas.snapshot()).toBe(a);
    fake.setMode('paired');
    const b = ideas.snapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expect(ideas.snapshot()).toBe(b);
    expect(calls).toEqual([b.version]);
  });

  it('editable is true only for solo or paired with boot normal', () => {
    const modes: Mode[] = ['solo', 'paired', 'readonly', 'lost'];
    const boots: BootState[] = [
      'first_launch',
      'normal',
      'keys_present_db_empty',
      'lost_keys',
      'mismatch',
      'keys_unreadable',
      'db_unreadable',
      'update_needed',
    ];
    for (const mode of modes) {
      for (const boot of boots) {
        const ideas = adaptSession(createFakeSession({ mode, boot }));
        const expected = (mode === 'solo' || mode === 'paired') && boot === 'normal';
        expect({ mode, boot, editable: ideas.snapshot().editable }).toEqual({
          mode,
          boot,
          editable: expected,
        });
      }
    }
  });

  it('ideaIdFor(3) equals opKey(deviceId, 3)', () => {
    const fake = createFakeSession();
    const ideas = adaptSession(fake);
    expect(ideas.ideaIdFor(3)).toBe(opKey(ideas.snapshot().selfDeviceId, 3));
  });

  it('nowMs returns a number', () => {
    const ideas = adaptSession(createFakeSession());
    expect(typeof ideas.nowMs()).toBe('number');
  });

  it('a model that is mutated in place still produces a new snapshot version', async () => {
    const fake = createFakeSession();
    const ideas = adaptSession(fake);
    const before = ideas.snapshot();
    const sameModel = before.model;
    await ideas.write(ideas.drafts().ideaCreate(ideas.nowMs(), 'eat', { name: 'Tacos' }));
    const after = ideas.snapshot();
    expect(after.model).toBe(sameModel);
    expect(after).not.toBe(before);
    expect(after.version).toBeGreaterThan(before.version);
  });

  it('exposes names, slot and the partner', () => {
    const ideas = adaptSession(
      createFakeSession({ slot: 1, selfName: 'Sam', partnerName: 'Alex', mode: 'paired' }),
    );
    const s = ideas.snapshot();
    expect(s.slot).toBe(1);
    expect(s.selfName).toBe('Sam');
    expect(s.partnerName).toBe('Alex');
  });

  it('write maps the session result, including a scripted one', async () => {
    const fake = createFakeSession();
    const ideas = adaptSession(fake);
    fake.script({ ok: false, reason: 'maybe_saved', counter: 9n });
    const draft = ideas.drafts().ideaCreate(ideas.nowMs(), 'eat', { name: 'Pho' });
    expect(await ideas.write(draft)).toEqual({ kind: 'maybe_saved', counter: 9 });
    fake.script({ ok: false, reason: 'read_only' });
    expect(await ideas.write(draft)).toEqual({ kind: 'read_only' });
  });
});

describe('needsOnboarding', () => {
  it('is true for first_launch and keys_present_db_empty only', () => {
    const boots: BootState[] = [
      'first_launch',
      'normal',
      'keys_present_db_empty',
      'lost_keys',
      'mismatch',
      'keys_unreadable',
      'db_unreadable',
      'update_needed',
    ];
    const yes = boots.filter(needsOnboarding);
    expect(yes).toEqual(['first_launch', 'keys_present_db_empty']);
  });
});

describe('fake session', () => {
  it('a write applies to model(), notifies once, and a created idea appears in listIdeas', async () => {
    const fake = createFakeSession();
    const ideas = adaptSession(fake);
    const listener = jest.fn();
    fake.subscribe(listener);
    const result = await ideas.write(
      ideas.drafts().ideaCreate(ideas.nowMs(), 'eat', { name: 'Ramen' }),
    );
    expect(result).toEqual({ kind: 'ok', counter: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
    const found = listIdeas(fake.model());
    expect(found).toHaveLength(1);
    expect(found[0]?.id).toBe(ideas.ideaIdFor(1));
    expect(fake.writes).toHaveLength(1);
  });

  it('partnerWrites applies drafts as the other device, with its own counters', async () => {
    const fake = createFakeSession({ mode: 'paired', partnerName: 'Alex' });
    const ideas = adaptSession(fake);
    fake.partnerWrites((w) => [w.ideaCreate(ideas.nowMs(), 'eat', { name: 'Dumplings' })]);
    expect(listIdeas(fake.model()).map((i) => i.fields.name)).toEqual(['Dumplings']);
    expect(fake.writes).toHaveLength(0);
  });
});
