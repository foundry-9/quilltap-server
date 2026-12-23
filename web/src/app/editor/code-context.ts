/**
 * The one "is the caret in code?" guard of the editor's typing aids: the port
 * of `$isInCodeContext` (`components/chat/lexical/utils/code-context.ts`).
 *
 * Every plugin that rewrites text as it is typed stays out of code, and asks
 * here, so their bail lists cannot drift apart (bug 63 is what happens when
 * two plugins keep their own).
 *
 * Code has two shapes and both are checked:
 *  1. a fenced block: the caret's parent is a `code_block`. It is a textblock
 *     like any other, so "is this a text block?" is no help;
 *  2. inline code: the text the caret belongs to carries the `code` mark.
 *
 * "The text the caret belongs to" is the text before it where two runs meet,
 * which is where typing leaves the caret (`ResolvedPos.marks`). As in React,
 * a format that is armed for the next character but not yet on any text is
 * not consulted.
 */

import type { Mark, ResolvedPos } from "prosemirror-model";
import type { EditorState } from "prosemirror-state";

export function isInCodeContext(state: EditorState): boolean {
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return true;
  return $from.marks().some((mark) => mark.type.name === "code");
}

/** The caret's own run of text, as far as the caret. */
export interface CaretRun {
  /** The run's text up to the caret. */
  text: string;
  /** The run's formatting. */
  marks: readonly Mark[];
  /** Whether the caret is at the run's end. */
  atEnd: boolean;
}

/**
 * The caret's own run up to the caret, or null when the caret is not in or
 * after text. A run is one text node: a stretch of one formatting, ended by a
 * line break, a chip or a change of marks, which is the text node Lexical's
 * typing aids read. Where two runs meet, the caret belongs to the one before
 * it.
 */
export function runBeforeCaret($caret: ResolvedPos): CaretRun | null {
  if ($caret.textOffset > 0) {
    const node = $caret.parent.child($caret.index());
    return {
      text: (node.text ?? "").slice(0, $caret.textOffset),
      marks: node.marks,
      atEnd: false,
    };
  }
  const before = $caret.nodeBefore;
  return before?.isText
    ? { text: before.text ?? "", marks: before.marks, atEnd: true }
    : null;
}
