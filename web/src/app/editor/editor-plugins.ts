/**
 * The plugins every Quilltap editor runs with, in their one order: the
 * Markdown shortcuts, the list merge, what the host adds (typeaheads, typing
 * aids, its send keys), history, the editor's own keys, and ProseMirror's
 * base keys under them.
 *
 * `rich-editor.ts` builds its state from this and so do the specs
 * (`spec-harness.ts`), so what the pins test is the keymap that ships.
 */

import { baseKeymap } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Command, Plugin } from "prosemirror-state";

import { historyGroups } from "./history-groups";
import { markdownInputRules } from "./input-rules";
import {
  backspace,
  deleteForward,
  enter,
  formatKeys,
  insertLineBreak,
  shiftTab,
  tab,
} from "./keymap";
import { listMergePlugin } from "./list-merge";

/**
 * Undo. After a Markdown shortcut the first one takes back the shortcut and
 * leaves what was typed; the shortcut is a history step of its own
 * (`input-rules.ts`).
 */
export const undoKey: Command = undo;

export function editorPlugins(host: readonly Plugin[] = []): Plugin[] {
  return [
    markdownInputRules(),
    listMergePlugin(),
    ...host,
    historyGroups(),
    history(),
    keymap({
      "Mod-z": undoKey,
      "Mod-y": redo,
      "Shift-Mod-z": redo,
      Backspace: backspace,
      "Mod-Backspace": backspace,
      Delete: deleteForward,
      "Mod-Delete": deleteForward,
      Enter: enter,
      "Shift-Enter": insertLineBreak,
      Tab: tab,
      "Shift-Tab": shiftTab,
      ...formatKeys,
    }),
    keymap(baseKeymap),
  ];
}
