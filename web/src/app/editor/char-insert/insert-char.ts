/**
 * The one place an inserted character enters a document: the port of
 * `components/chat/char-insert/insert-char.ts`.
 *
 * Every surface (the `:` and `\` typeaheads and the Ω pickers) commits through
 * here, so they cannot drift apart in what they insert, how it undoes, or
 * whether the pick is remembered.
 */

import { AllSelection, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import type { CharProfile } from '@/lib/char-insert/types';

import type { CharRecents } from '../../ui/char-recents';
import { dispatchAsOwnHistoryEntry } from '../typeahead/typeahead';

/**
 * Marks a commit's transaction (React's update tag of the same name). A
 * commit is one history entry of its own, so a single undo removes the
 * character and restores the literal `:smi` or `\to` that was typed.
 *
 * One tag for both profiles: it names the kind of edit, and emoji and Unicode
 * insertions behave identically under undo.
 */
export const CHAR_INSERT_TAG = 'char-insert';

/**
 * Insert a character at the caret (over the selection, if there is one), for a
 * picker, which has no trigger text to overwrite, and remember the pick.
 *
 * No trailing space: an inserted character sits against punctuation, and
 * writers often want `word😄`, `😄😄` or `x→y`.
 *
 * `recents` is the app's `CharRecents` (`inject(CharRecents)`).
 */
export function insertCharAtSelection(view: EditorView, profile: CharProfile, char: string, recents: CharRecents): void {
  const { selection } = view.state;
  // A selected chip is not somewhere text goes.
  if (selection instanceof TextSelection || selection instanceof AllSelection) {
    const tr = view.state.tr.insertText(char).setMeta(CHAR_INSERT_TAG, true);
    dispatchAsOwnHistoryEntry(view, tr);
  }
  recents.record(profile, char);
}

/**
 * Replace a trigger (`:smile`, `\to`) with the character it resolved to: the
 * typeahead's commit, for a menu pick and for the menu-free commit key.
 *
 * `from` and `to` span the opener through the last query character; `suffix`
 * is what the commit key leaves behind (the space the writer typed after
 * `\to`), and empty for a menu pick.
 */
export function commitCharOverTrigger(
  view: EditorView,
  profile: CharProfile,
  char: string,
  range: { from: number; to: number },
  suffix: string,
  recents: CharRecents,
): void {
  const tr = view.state.tr.insertText(char + suffix, range.from, range.to).setMeta(CHAR_INSERT_TAG, true);
  dispatchAsOwnHistoryEntry(view, tr);
  recents.record(profile, char);
}
