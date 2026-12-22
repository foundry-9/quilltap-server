import { NodeSelection, TextSelection } from 'prosemirror-state';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode';

import { clearBody } from '../../testing/dom';
import { CharRecents } from '../../ui/char-recents';
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness';
import { CHAR_INSERT_TAG, commitCharOverTrigger, insertCharAtSelection } from './insert-char';

describe('inserting a character', () => {
  let h: TypeaheadHarness;
  let recents: CharRecents;

  beforeEach(() => {
    window.localStorage.clear();
    // No typeahead at all: a picker inserts whatever the typed triggers' settings say.
    h = mountTypeaheadEditor(() => []);
    recents = h.injector.get(CharRecents);
  });

  afterEach(() => {
    h.destroy();
    clearBody();
  });

  it('inserts at the caret with no trailing space and records a recent', async () => {
    h.seed('hello ');
    insertCharAtSelection(h.view, EMOJI_PROFILE, '😄', recents);

    expect(h.text()).toBe('hello 😄');
    expect(h.caretOffset()).toBe('hello 😄'.length);
    await h.settle();
    expect(JSON.parse(window.localStorage.getItem(EMOJI_PROFILE.recentsStorageKey)!)).toEqual(['😄']);
  });

  it('replaces a selection', () => {
    h.seed('hello there');
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, 7, 12)));
    insertCharAtSelection(h.view, UNICODE_PROFILE, '→', recents);

    expect(h.text()).toBe('hello →');
  });

  it('keeps the two profiles` recents apart', () => {
    h.seed('');
    insertCharAtSelection(h.view, EMOJI_PROFILE, '😄', recents);
    insertCharAtSelection(h.view, UNICODE_PROFILE, '→', recents);

    expect(recents.read(EMOJI_PROFILE)()).toEqual(['😄']);
    expect(recents.read(UNICODE_PROFILE)()).toEqual(['→']);
  });

  it('is one undo step of its own, tagged as a character insert', () => {
    h.seed('');
    h.type('ab');
    const tags: unknown[] = [];
    h.view.setProps({
      dispatchTransaction: (tr) => {
        tags.push(tr.getMeta(CHAR_INSERT_TAG));
        h.view.updateState(h.view.state.apply(tr));
      },
    });
    insertCharAtSelection(h.view, UNICODE_PROFILE, '→', recents);
    h.type('cd');
    expect(tags).toContain(true);

    h.undo();
    expect(h.text()).toBe('ab→');
    h.undo();
    expect(h.text()).toBe('ab');
  });

  it('leaves a selected chip alone, and still remembers the pick', () => {
    h.seedAfterChip(' after');
    h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, 1)));
    const before = h.view.state.doc;
    insertCharAtSelection(h.view, UNICODE_PROFILE, '→', recents);

    expect(h.view.state.doc.eq(before)).toBe(true);
    expect(recents.read(UNICODE_PROFILE)()).toEqual(['→']);
  });

  it('replaces a trigger with its character and what the commit key leaves behind', () => {
    h.seed('go \\to');
    commitCharOverTrigger(h.view, UNICODE_PROFILE, '→', { from: 4, to: 7 }, ' ', recents);

    expect(h.text()).toBe('go → ');
    expect(h.caretOffset()).toBe('go → '.length);
    expect(recents.read(UNICODE_PROFILE)()).toEqual(['→']);
  });
});
