import { signal } from '@angular/core';
import { Plugin } from 'prosemirror-state';

import { findTrigger } from '@/lib/char-insert/trigger';
import type { TriggerConfig } from '@/lib/char-insert/types';

import { clearBody } from '../../testing/dom';
import { mountTypeaheadEditor, type TypeaheadHarness } from './spec-harness';
import { createTypeahead, dispatchAsOwnHistoryEntry, type PickedBy, type Typeahead } from './typeahead';

/**
 * The engine on a consumer of its own: `!` and part of a fruit. What each
 * real typeahead does with it is in that typeahead's spec.
 */

const BANG: TriggerConfig = {
  opener: '!',
  queryPattern: /[a-z]/,
  minQueryLength: 0,
  maxQueryLength: 20,
  closer: null,
  lowercaseQuery: false,
};

describe('createTypeahead', () => {
  let h: TypeaheadHarness | undefined;
  let typeahead: Typeahead;
  const fruit = signal(['apple', 'apricot', 'banana']);
  const enabled = signal(true);
  const holding = signal(false);
  let picks: [string, PickedBy][] = [];
  let events: string[] = [];

  beforeEach(() => {
    fruit.set(['apple', 'apricot', 'banana']);
    enabled.set(true);
    holding.set(false);
    picks = [];
    events = [];
  });

  afterEach(() => {
    h?.destroy();
    h = undefined;
    clearBody();
  });

  function mount(): TypeaheadHarness {
    h = mountTypeaheadEditor((injector) => {
      typeahead = createTypeahead<string>({
        injector,
        listboxId: 'fruit-listbox',
        enabled,
        trigger: (context) => findTrigger(context.text, BANG),
        options: (open) => fruit().filter((name) => name.startsWith(open.query)),
        row: (name) => ({ key: name, label: name }),
        emptyLabel: () => 'No such fruit',
        holdCommitKeys: () => holding(),
        select(view, name, open, by) {
          picks.push([name, by]);
          dispatchAsOwnHistoryEntry(view, view.state.tr.insertText(name, open.from, open.to));
        },
        openChanged: (open) => events.push(open ? 'open' : 'close'),
        queryChanged: (query) => events.push(`query:${query}`),
      });
      return [
        new Plugin({
          view: (view) => typeahead.attach(view),
          props: {
            handleKeyDown: (view, event) => typeahead.handleKeyDown(view, event),
            handleDOMEvents: typeahead.domEvents,
          },
        }),
      ];
    });
    return h;
  }

  it('opens on the trigger, follows the query, and closes when the trigger goes', () => {
    const editor = mount();
    editor.seed('eat !');
    expect(editor.menuRows()).toEqual(['apple', 'apricot', 'banana']);
    expect(typeahead.openTrigger(editor.view)).toMatchObject({ query: '', from: 5, to: 6 });

    editor.type('ap');
    expect(editor.menuRows()).toEqual(['apple', 'apricot']);

    editor.seed('eat');
    expect(editor.menuRows()).toBeNull();
    expect(typeahead.openTrigger(editor.view)).toBeNull();
    expect(events).toEqual(['open', 'query:', 'query:a', 'query:ap', 'close', 'query:null']);
  });

  it('wraps the highlight, and starts again from the top when the query changes', () => {
    const editor = mount();
    editor.seed('!');
    editor.press('ArrowUp');
    expect(editor.activeRow()).toBe('banana');
    editor.press('ArrowDown');
    expect(editor.activeRow()).toBe('apple');
    editor.press('ArrowDown');
    expect(editor.activeRow()).toBe('apricot');

    editor.type('a');
    expect(editor.activeRow()).toBe('apple');
  });

  it('leaves Shift+Enter to the editor: a line break, not a pick', () => {
    const editor = mount();
    editor.seed('!a');

    expect(editor.press('Enter', { shiftKey: true }).handled).toBe(false);
    expect(picks).toEqual([]);
  });

  it('says how a row was picked', () => {
    const editor = mount();
    editor.seed('!a');
    editor.press('Enter');
    editor.seed('!a');
    editor.press('ArrowDown');
    editor.press(' ');
    editor.seed('!b');
    document.querySelector('.qt-typeahead-menu [role="option"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

    expect(picks).toEqual([
      ['apple', 'key'],
      ['apricot', 'key'],
      ['banana', 'pointer'],
    ]);
    expect(editor.text()).toBe('banana');
  });

  it('takes its keys so nothing above the editor acts on them, and only while it is open', () => {
    const editor = mount();
    editor.seed('plain');
    for (const key of ['ArrowDown', 'Enter', 'Tab', 'Escape']) expect(editor.press(key).handled).toBe(false);

    editor.seed('!a');
    const { handled, event } = editor.press('Escape');
    expect(handled).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it('holds Enter and Tab on an empty menu only while the consumer says so', () => {
    const editor = mount();
    editor.seed('!zz');
    expect(editor.menuRows()).toEqual([]);
    expect(editor.press('Enter').handled).toBe(false);

    holding.set(true);
    expect(editor.press('Enter').handled).toBe(true);
    expect(editor.press('Tab').handled).toBe(true);
    // The arrows are the menu's even with nothing to move through.
    expect(editor.press('ArrowDown').handled).toBe(true);
  });

  it('remembers an Escape for that trigger, and forgets it once the caret leaves', () => {
    const editor = mount();
    editor.seed('!a');
    editor.press('Escape');
    expect(typeahead.isDismissed(editor.view, 1)).toBe(true);

    editor.type('p');
    expect(editor.menuRows()).toBeNull();

    editor.seed('none');
    editor.seed('!a');
    expect(typeahead.isDismissed(editor.view, 1)).toBe(false);
    expect(editor.menuRows()).toEqual(['apple', 'apricot']);
  });

  it('redraws when what the consumer reads changes, and keeps the highlight in range', async () => {
    const editor = mount();
    editor.seed('!');
    editor.press('ArrowUp');
    expect(editor.activeRow()).toBe('banana');

    fruit.set(['cherry']);
    await editor.settle();
    expect(editor.menuRows()).toEqual(['cherry']);
    expect(editor.activeRow()).toBe('cherry');

    fruit.set([]);
    await editor.settle();
    expect(editor.menuRows()).toEqual([]);
    expect(document.querySelector('.qt-typeahead-empty')!.textContent!.trim()).toBe('No such fruit');
  });

  it('closes when it is turned off, and opens when it is turned on over a trigger', async () => {
    const editor = mount();
    editor.seed('!a');
    enabled.set(false);
    await editor.settle();
    expect(editor.menuRows()).toBeNull();
    expect(editor.press('Enter').handled).toBe(false);

    enabled.set(true);
    typeahead.refresh(editor.view);
    expect(editor.menuRows()).toEqual(['apple', 'apricot']);
  });

  it('stays shut while a composition is in progress', () => {
    const editor = mount();
    editor.setComposing(true);
    editor.seed('!a');

    expect(editor.menuRows()).toBeNull();
  });

  it('closes when the editor loses focus and opens again when it has it back', () => {
    const editor = mount();
    editor.seed('!a');
    typeahead.domEvents.blur(editor.view);
    expect(editor.menuRows()).toBeNull();

    typeahead.domEvents.focus(editor.view);
    expect(editor.menuRows()).toEqual(['apple', 'apricot']);
  });

  it('takes its menu away with the editor', () => {
    const editor = mount();
    editor.seed('!a');
    editor.destroy();
    h = undefined;

    expect(document.querySelector('.qt-typeahead-menu')).toBeNull();
  });

  it('makes a pick one undo of its own', () => {
    const editor = mount();
    editor.seed('');
    editor.type('eat !ap');
    editor.press('Enter');
    editor.type(' now');
    expect(editor.text()).toBe('eat apple now');

    editor.undo();
    expect(editor.text()).toBe('eat apple');
    editor.undo();
    expect(editor.text()).toBe('eat !ap');
  });
});
