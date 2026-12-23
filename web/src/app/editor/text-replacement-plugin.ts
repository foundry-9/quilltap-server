/**
 * The writer's own text replacements, applied at a word boundary as they
 * type. The port of `TextReplacementPlugin`
 * (`components/chat/lexical/plugins/TextReplacementPlugin.tsx`).
 *
 * The rules are compiled and looked up by `@/lib/text-replacement/rules`, and
 * what ends a word is `@/lib/text-replacement/boundary`'s to say; this file
 * only reads the word before the caret and writes the replacement.
 *
 * Behaviour, as React's:
 *  - It sits BELOW `smartTypographyPlugin` in the editor's plugin list and
 *    above the keymaps (see that file for why the order matters).
 *  - It fires only with the caret at the end of its run of text, and reads the
 *    word within that run: a line break, a chip or a change of formatting
 *    starts a new word. Typing mid-word does nothing.
 *  - The replacement and the key that triggered it go in as one undo step, so
 *    one undo gives back the text as typed.
 *  - IME composition skips it. Code is never rewritten (`isInCodeContext`,
 *    bug 63). Paste does not trigger it. Return is not a trigger.
 */

import { closeHistory } from "prosemirror-history";
import { Plugin, TextSelection } from "prosemirror-state";

import {
  TEXT_REPLACEMENT_TRIGGER_CHARS,
  isTextReplacementBoundary,
} from "@/lib/text-replacement/boundary";
import {
  findReplacement,
  type CompiledRules,
} from "@/lib/text-replacement/rules";

import { isInCodeContext, runBeforeCaret } from "./code-context";

/**
 * The plugin. `getRules` is read on each keystroke, so the host swaps the
 * compiled rules, or turns the feature off, without rebuilding the editor;
 * null or empty rules make it inert.
 */
export function textReplacementPlugin(
  getRules: () => CompiledRules | null,
): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        const rules = getRules();
        if (!rules || rules.empty) return false;
        if (view.composing) return false;
        if (!TEXT_REPLACEMENT_TRIGGER_CHARS.has(event.key)) return false;

        const { state } = view;
        if (
          !(state.selection instanceof TextSelection) ||
          !state.selection.empty
        )
          return false;
        if (isInCodeContext(state)) return false;

        // Only at the very end of the run: the writer is typing at its end.
        const $caret = state.selection.$from;
        const run = runBeforeCaret($caret);
        if (!run?.atEnd) return false;

        // Walk back across non-boundary characters to the start of the word.
        const { text } = run;
        let start = text.length;
        while (start > 0 && !isTextReplacementBoundary(text[start - 1]))
          start--;
        if (start === text.length) return false; // the caret sits on a boundary

        const replacement = findReplacement(text.slice(start), rules);
        if (replacement === undefined) return false;

        const to = $caret.pos;
        const from = to - (text.length - start);
        const inserted = replacement + event.key;
        const tr = state.tr.replaceWith(
          from,
          to,
          state.schema.text(inserted, run.marks),
        );
        tr.setSelection(TextSelection.create(tr.doc, from + inserted.length));
        view.dispatch(closeHistory(tr).scrollIntoView());
        return true;
      },
    },
  });
}
