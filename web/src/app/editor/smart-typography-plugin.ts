/**
 * Smart typography as it is typed: `--` becomes an en dash, `---` an em dash
 * and `...` an ellipsis. The port of `SmartTypographyPlugin`
 * (`components/chat/lexical/plugins/SmartTypographyPlugin.tsx`).
 *
 * These substitutions write real characters into the text: a writer typing
 * `--` means a dash, and sees it appear. **Every decision is the engine's**
 * (`@/lib/smart-typography/engine`); this file is keystroke plumbing that
 * knows about ProseMirror. An `if` about dashes below is in the wrong file.
 *
 * Behaviour, as React's:
 *  - It must sit ABOVE `textReplacementPlugin` in the editor's plugin list, so
 *    `.` resolves as typography before it resolves as a word boundary (React
 *    registers this at NORMAL priority and text replacement at LOW). With a
 *    rule `Aris → Aristarchus the Wise` and `Aris...` typed: the first dot is
 *    a replacement, the second matches nothing, and the third, with `..`
 *    behind the caret, is the ellipsis.
 *  - Code is never rewritten: fenced blocks and inline code both bail through
 *    the shared `isInCodeContext` guard (bug 63).
 *  - IME composition skips it. Paste does not trigger it (not a keystroke).
 *  - One substitution is one undo step of its own.
 *  - Backspace straight after a substitution puts the literal characters back.
 *    That is not the undo: the undo returns to the text before the
 *    substitution, where the last key was never inserted.
 */

import { closeHistory } from "prosemirror-history";
import type { Mark } from "prosemirror-model";
import { Plugin, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import {
  smartTypographyStep,
  type SmartTypographyOptions,
} from "@/lib/smart-typography/engine";

import { isInCodeContext, runBeforeCaret } from "./code-context";

/** The only two characters that can start a substitution. Cheapest bail. */
const TRIGGER_CHARS = new Set(["-", "."]);

/**
 * The last substitution, kept only until the very next thing that happens.
 * Backspace with the caret at exactly `to` puts `literal` back.
 */
interface RevertMemo {
  /** Where the inserted text starts. */
  from: number;
  /** Just after it: where the caret must still be. */
  to: number;
  /** What the writer actually typed, e.g. `--`, `–-`, `...`. */
  literal: string;
  /** What replaced it, e.g. `–`, `—`, `…`. */
  inserted: string;
}

/** Replace `from..to` with `text` in the formatting already there, caret after it, as one undo step. */
function replaceInRun(
  view: EditorView,
  from: number,
  to: number,
  text: string,
  marks: readonly Mark[],
): number {
  const { state } = view;
  const tr = state.tr.replaceWith(from, to, state.schema.text(text, marks));
  const caret = from + text.length;
  tr.setSelection(TextSelection.create(tr.doc, caret));
  view.dispatch(closeHistory(tr).scrollIntoView());
  return caret;
}

/**
 * The plugin. `getOptions` is read on each keystroke, so the host changes the
 * settings without rebuilding the editor; null (an editor that takes no
 * smart typography) makes it inert, as does having both rules off.
 */
export function smartTypographyPlugin(
  getOptions: () => SmartTypographyOptions | null,
): Plugin {
  // Not plugin state: the memo is no part of the document, and it is ended by
  // keystrokes, not by transactions.
  let memo: RevertMemo | null = null;

  const revert = (view: EditorView): boolean => {
    const last = memo;
    memo = null;
    if (!last) return false;

    const { selection } = view.state;
    if (!selection.empty || selection.from !== last.to) return false;
    // The characters put there must still be exactly where they were put.
    const run = runBeforeCaret(selection.$from);
    if (!run?.text.endsWith(last.inserted)) return false;

    replaceInRun(view, last.from, last.to, last.literal, run.marks);
    return true;
  };

  return new Plugin({
    props: {
      handleDOMEvents: {
        // A blur ends the revert window.
        blur: () => {
          memo = null;
          return false;
        },
      },

      handleKeyDown(view, event) {
        if (event.key === "Backspace") {
          // Modifier-Backspace deletes a word or a line; never a revert.
          if (event.metaKey || event.ctrlKey || event.altKey) {
            memo = null;
            return false;
          }
          return revert(view);
        }

        // Any key that is not the immediate Backspace ends the revert window.
        // It is ended on the keystroke, not on a transaction, because an
        // editor dispatches transactions for selection upkeep too, and those
        // would end it before the writer's finger reached Backspace. The
        // revert checks the caret and the characters itself; this is the
        // policy, not the safety check.
        memo = null;

        if (!TRIGGER_CHARS.has(event.key)) return false;
        // A modified `-` or `.` is a shortcut, not typing.
        if (event.metaKey || event.ctrlKey || event.altKey) return false;

        const options = getOptions();
        if (!options || (!options.dashes && !options.ellipsis)) return false;
        if (view.composing) return false;

        const { state } = view;
        if (
          !(state.selection instanceof TextSelection) ||
          !state.selection.empty
        )
          return false;
        if (isInCodeContext(state)) return false;

        // Up to two characters before the caret, read within the caret's own
        // run: two hyphens (or dots) typed in a row are never in two runs.
        const run = runBeforeCaret(state.selection.$from);
        if (!run) return false;
        const typed = event.key;
        const before = run.text.slice(-2);

        const result = smartTypographyStep({ before, typed, options });
        if (result === null) return false;

        // What the engine wants removed, and so what Backspace gives back.
        const deleted = before.slice(before.length - result.deleteBefore);
        if (deleted.length !== result.deleteBefore) return false;

        const to = state.selection.from;
        const from = to - result.deleteBefore;
        const caret = replaceInRun(view, from, to, result.insert, run.marks);
        memo = {
          from,
          to: caret,
          literal: deleted + typed,
          inserted: result.insert,
        };
        return true;
      },
    },
  });
}
