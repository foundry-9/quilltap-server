/**
 * Pasting plain text (Lexical's default `text/plain` importer, which React's
 * editor pastes through): the text is typed in, each newline a new block as
 * Enter makes one, each tab a tab of its own. A blank line is therefore an empty block
 * and is saved as a blank line; nothing in the text is read as Markdown.
 *
 * ProseMirror's own plain-text paste makes one paragraph of each run of
 * lines and drops the blank ones, which would change what the user pasted.
 */

import type { Command, EditorState, Transaction } from "prosemirror-state";

import {
  afterDeletingAcrossBlocks,
  formatAtCaret,
  separateLinkAt,
  Staged,
  typeTextTransaction,
} from "./commands";
import { insertPastedParagraph } from "./keymap";
import { editorSchema } from "./schema";

/**
 * A pasted tab (Lexical's tab node, put in as a node of its own): it has no
 * format and is in no link, and what follows it keeps the format but not the
 * link. In a code block it is a character like any other.
 */
const insertTab: Command = afterDeletingAcrossBlocks((state, dispatch) => {
  const { from, to, $from } = state.selection;
  if (!dispatch) return true;
  if ($from.parent.type.spec.code) {
    dispatch(typeTextTransaction(state, "\t", from, to));
    return true;
  }
  const format = formatAtCaret(state);
  const tr = state.tr.replaceSelectionWith(editorSchema.text("\t"), false);
  separateLinkAt(tr, tr.selection.from);
  dispatch(tr.setStoredMarks(format));
  return true;
});

/** The transaction that pastes `text` over the selection, or null when there is nothing to paste. */
export function pasteTextTransaction(
  state: EditorState,
  text: string,
): Transaction | null {
  const parts = text.split(/(\r?\n|\t)/).filter((part) => part !== "");
  if (parts.length === 0) return null;
  const staged = new Staged(state);
  for (const part of parts) {
    if (part === "\n" || part === "\r\n") {
      staged.run(insertPastedParagraph);
    } else if (part === "\t") {
      staged.run(insertTab);
    } else {
      const { from, to } = staged.current.selection;
      staged.apply(typeTextTransaction(staged.current, part, from, to));
    }
  }
  return staged.tr.scrollIntoView();
}

/** Paste `text` as plain text. */
export function pastePlainText(text: string): Command {
  return (state, dispatch) => {
    const tr = pasteTextTransaction(state, text);
    if (!tr) return false;
    if (dispatch) dispatch(tr);
    return true;
  };
}
