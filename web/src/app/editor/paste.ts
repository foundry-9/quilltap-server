/**
 * Pasting plain text (Lexical's default `text/plain` importer, which React's
 * editor pastes through): the text is typed in, each newline a new block as
 * Enter makes one, each tab a tab. A blank line is therefore an empty block
 * and is saved as a blank line; nothing in the text is read as Markdown.
 *
 * ProseMirror's own plain-text paste makes one paragraph of each run of
 * lines and drops the blank ones, which would change what the user pasted.
 */

import { Selection, type Command, type EditorState, type Transaction } from 'prosemirror-state'

import { settle } from './commands'
import { insertPastedParagraph } from './keymap'

/** The transaction that pastes `text` over the selection, or null when there is nothing to paste. */
export function pasteTextTransaction(state: EditorState, text: string): Transaction | null {
  const parts = text.split(/(\r?\n|\t)/).filter((part) => part !== '')
  if (parts.length === 0) return null
  let current = state
  const tr = state.tr
  const apply = (stage: Transaction): void => {
    current = settle(current, stage)
    for (const step of stage.steps) tr.step(step)
    tr.setSelection(Selection.fromJSON(tr.doc, current.selection.toJSON()))
    tr.setStoredMarks(current.storedMarks)
  }
  for (const part of parts) {
    if (part === '\n' || part === '\r\n') {
      insertPastedParagraph(current, apply)
    } else {
      // A tab is a character of the text here; the tree map makes it Lexical's tab node.
      apply(current.tr.insertText(part))
    }
  }
  return tr.scrollIntoView()
}

/** Paste `text` as plain text. */
export function pastePlainText(text: string): Command {
  return (state, dispatch) => {
    const tr = pasteTextTransaction(state, text)
    if (!tr) return false
    if (dispatch) dispatch(tr)
    return true
  }
}
