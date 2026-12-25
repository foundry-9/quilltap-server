import { signal } from '@angular/core';

import { draftOf, jsonEqual } from './draft';

/** The cases of `__tests__/unit/hooks/useDraft.test.ts`, against the linked-signal port. */
describe('draftOf', () => {
  it('adopts a new server value while clean', () => {
    const server = signal({ name: 'a' });
    const draft = draftOf(server);
    expect(draft.value()).toEqual({ name: 'a' });

    server.set({ name: 'b' });
    expect(draft.value()).toEqual({ name: 'b' });
    expect(draft.dirty()).toBe(false);
  });

  it('keeps a dirty draft across a server change, and reset discards it', () => {
    const server = signal('server-1');
    const draft = draftOf(server);

    draft.set('typed');
    expect(draft.dirty()).toBe(true);

    server.set('server-2');
    expect(draft.value()).toBe('typed');
    expect(draft.dirty()).toBe(true);

    draft.reset();
    expect(draft.value()).toBe('server-2');
    expect(draft.dirty()).toBe(false);
  });

  it('becomes clean when the server value lands equal to the draft (a save)', () => {
    const server = signal({ n: 1 });
    const draft = draftOf(server);

    draft.set({ n: 2 });
    expect(draft.dirty()).toBe(true);

    server.set({ n: 2 });
    expect(draft.dirty()).toBe(false);
    expect(draft.value()).toEqual({ n: 2 });
  });

  it('does not adopt for a structurally equal value', () => {
    const first = { list: [1, 2] };
    const server = signal(first);
    const draft = draftOf(server);
    const held = draft.value();

    server.set({ list: [1, 2] });
    expect(draft.value()).toBe(held);
    expect(draft.dirty()).toBe(false);
  });

  it('jsonEqual ignores undefined keys', () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(jsonEqual([1, { x: 'y' }], [1, { x: 'y' }])).toBe(true);
  });

  it('updates the draft from its current value', () => {
    const server = signal({ tags: ['a'] });
    const draft = draftOf(server);

    draft.update((previous) => ({ tags: [...previous.tags, 'b'] }));
    draft.update((previous) => ({ tags: [...previous.tags, 'c'] }));

    expect(draft.value()).toEqual({ tags: ['a', 'b', 'c'] });
    expect(draft.dirty()).toBe(true);
  });

  it('seeds from a value that arrives later, and never writes back the blank it started with', () => {
    // A form opened before its query answers: the draft starts on the
    // placeholder and takes the row when it lands, because nothing was typed.
    const row = signal<{ title: string } | undefined>(undefined);
    const draft = draftOf(() => row()?.title ?? '');
    expect(draft.value()).toBe('');
    expect(draft.dirty()).toBe(false);

    row.set({ title: 'The Clockwork Aviary' });
    expect(draft.value()).toBe('The Clockwork Aviary');
    expect(draft.dirty()).toBe(false);
  });

  it('keeps what was typed while a refetch brings the same row again and again', () => {
    const row = signal({ title: 'Draft one' });
    const draft = draftOf(() => row().title);

    draft.set('Draft one, revised');
    row.set({ title: 'Draft one' });
    row.set({ title: 'Draft one' });

    expect(draft.value()).toBe('Draft one, revised');
    expect(draft.dirty()).toBe(true);
  });

  it('adopts after a reset as it did before one', () => {
    const server = signal('one');
    const draft = draftOf(server);
    draft.set('typed');
    draft.reset();

    server.set('two');
    expect(draft.value()).toBe('two');
  });

  it('takes the caller’s equality', () => {
    const server = signal({ id: 1, stamp: 'early' });
    const sameId = (a: { id: number }, b: { id: number }) => a.id === b.id;
    const draft = draftOf(server, sameId);
    expect(draft.value().stamp).toBe('early');

    server.set({ id: 1, stamp: 'late' });
    // Equal by the caller's rule: nothing to adopt.
    expect(draft.value().stamp).toBe('early');
  });

  it('is seeded on its first read, so a draft nobody has looked at holds nothing stale', () => {
    const server = signal('one');
    const draft = draftOf(server);

    server.set('two');
    expect(draft.value()).toBe('two');
    expect(draft.dirty()).toBe(false);
  });
});
