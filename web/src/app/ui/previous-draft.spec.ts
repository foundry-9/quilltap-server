import { signal } from '@angular/core';

import { PreviousDraft } from './previous-draft';

/** `<qt-previous-draft-notice>` is tested in the dialogs that draw it. */
describe('PreviousDraft', () => {
  const draft = signal<string | null>(null);
  let previous: PreviousDraft<string>;
  beforeEach(() => {
    draft.set(null);
    previous = new PreviousDraft(draft);
  });

  it('keeps nothing for a first draft or a whole revision', () => {
    previous.take('first, cut', true);
    expect(draft()).toBe('first, cut');
    expect(previous.offered()).toBe(false);
    previous.take('second', false);
    expect(draft()).toBe('second');
    expect(previous.offered()).toBe(false);
  });

  it('goes between a cut-off revision and the draft before it, and loses neither', () => {
    previous.take('first', false);
    previous.take('second, cut', true);
    draft.set('second, finished by hand');
    previous.step();
    expect([draft(), previous.showing()]).toEqual(['first', true]);
    previous.step();
    expect([draft(), previous.showing()]).toEqual(['second, finished by hand', false]);
  });

  it('keeps a hand-edited cut-off revision when its own revision is cut off, and the draft before both', () => {
    previous.take('first', false);
    previous.take('second, cut', true);
    draft.set('second, finished by hand');
    previous.take('third, cut', true);
    expect([draft(), previous.showing(), previous.hasEarlier()]).toEqual(['third, cut', false, true]);
    expect(previous.kept()).toEqual(['first', 'second, finished by hand']);
    previous.step();
    expect([draft(), previous.showing(), previous.hasEarlier()]).toEqual(['second, finished by hand', true, true]);
    draft.set('second, polished');
    previous.step();
    expect([draft(), previous.showing(), previous.hasEarlier()]).toEqual(['first', true, false]);
    previous.step();
    expect([draft(), previous.showing()]).toEqual(['third, cut', false]);
    previous.step();
    expect(draft()).toBe('second, polished');
  });

  it('steps back first to the draft that was revised, when that was an earlier one', () => {
    previous.take('first', false);
    previous.take('second, cut', true);
    previous.step();
    previous.take('first again, cut', true);
    previous.step();
    expect(draft()).toBe('first');
    previous.step();
    expect(draft()).toBe('second, cut');
  });

  it('lets the kept drafts go when a revision arrives whole', () => {
    previous.take('first', false);
    previous.take('second, cut', true);
    previous.take('third', false);
    expect([draft(), previous.offered(), previous.kept()]).toEqual(['third', false, []]);
  });

  it('does not offer the draft of a run that was started over', () => {
    previous.take('first', false);
    previous.take('second, cut', true);
    draft.set(null);
    previous.take('another subject, cut', true);
    expect(previous.offered()).toBe(false);
  });
});
