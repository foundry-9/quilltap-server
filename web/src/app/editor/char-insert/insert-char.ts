/**
 * The one place a picker's character enters a document: React's
 * `components/chat/char-insert/insert-char.ts`, with the pick remembered in
 * the app's `CharRecents` instead of React's storage module.
 */

import { $getSelection, $isRangeSelection, type LexicalEditor } from 'lexical'

import type { CharProfile } from '@/lib/char-insert/types'

import type { CharRecents } from '../../ui/char-recents'

/**
 * Lexical update tag marking a character-insertion commit. A commit is one
 * history entry, so a single undo removes the character and restores the
 * literal `:smi` or `\to` that was typed.
 *
 * One tag for both profiles: it names the kind of edit, and emoji and Unicode
 * insertions behave identically under undo.
 */
export const CHAR_INSERT_TAG = 'char-insert'

/**
 * Insert a character at the caret (over the selection, if there is one), for a
 * picker, which has no trigger text to overwrite, and remember the pick.
 *
 * No trailing space: an inserted character sits against punctuation, and
 * writers often want `word😄`, `😄😄` or `x→y`.
 *
 * `recents` is the app's `CharRecents` (`inject(CharRecents)`).
 */
export function insertCharAtSelection(editor: LexicalEditor, profile: CharProfile, char: string, recents: CharRecents): void {
  editor.update(
    () => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return
      selection.insertText(char)
    },
    { tag: CHAR_INSERT_TAG },
  )
  recents.record(profile, char)
}
