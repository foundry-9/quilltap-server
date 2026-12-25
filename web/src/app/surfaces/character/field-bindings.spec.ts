import { signal } from '@angular/core';

import type { AutosaveFieldState } from './character-autosave';
import { heldValue } from './field-bindings';

const settled: AutosaveFieldState = { hasDraft: false, draft: undefined, failed: false, invalid: null };
const drafted = (draft: unknown): AutosaveFieldState => ({ ...settled, hasDraft: true, draft });

describe('heldValue', () => {
  it('holds the last draft until the stored value moves', () => {
    const state = signal(settled);
    const stored = signal('old');
    const shown = heldValue(state, stored);
    expect(shown()).toBe('old');
    state.set(drafted('new'));
    expect(shown()).toBe('new');
    // The save resolved and its draft is gone; the row has not reached the page yet.
    state.set({ ...settled });
    expect(shown()).toBe('new');
    stored.set('new');
    expect(shown()).toBe('new');
    // Someone else wrote it.
    stored.set('elsewhere');
    expect(shown()).toBe('elsewhere');
  });

  it('shows the stored value when there was never a draft', () => {
    const stored = signal({ subject: 'she' });
    const shown = heldValue(() => settled, stored);
    stored.set({ subject: 'they' });
    expect(shown()).toEqual({ subject: 'they' });
  });

  it('does not hold a draft that was typed back to what is stored', () => {
    const state = signal(settled);
    const discarded = signal(0);
    const shown = heldValue(state, () => 'Ada', discarded);
    state.set(drafted('Adam'));
    expect(shown()).toBe('Adam');
    discarded.set(1);
    state.set({ ...settled });
    expect(shown()).toBe('Ada');
  });
});
