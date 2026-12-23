/**
 * What one undo takes back.
 */

import { closeHistory } from "prosemirror-history";
import { Mark, type Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";

/** On a transaction: it is one character typed (or the end of a composition); `'over'` when it replaced a selection. */
export const TYPED = "qtTyped";

/**
 * On a transaction a plugin appends: it is part of the step it follows (a
 * list joined to its neighbour, a pair of format marks made a format), and
 * one undo takes both.
 */
export const FOLLOWS = "qtFollows";

/**
 * On a transaction: it is a Markdown shortcut made of what was just typed,
 * `'format'` for a pair of format marks that Lexical's history takes for a
 * typed character, `'block'` or `'inline'` for any other. It begins a step.
 * What is typed straight after a `'format'` belongs to that step; what is
 * typed after any other begins a new one.
 */
export const SHORTCUT = "qtShortcut";

type EditKind = "typed" | "deleted" | "other";

/** The marks of the first text in the block the caret is in, or null when it has none. */
function firstTextMarks(doc: PMNode, pos: number): readonly Mark[] | null {
  const block = doc.resolve(pos).parent;
  let marks: readonly Mark[] | null = null;
  block.forEach((child) => {
    if (marks === null && child.isText)
      marks = child.marks.filter((mark) => mark.type.name !== "link");
  });
  return marks;
}

/**
 * True when `tr`, one character typed or deleted, changes the format of the
 * first text in its block. Lexical keeps that format on the block and
 * rewrites it in the same update, and its history takes an update that
 * changes a block on purpose for something other than typing: a step of its
 * own, which the typing after it does not join.
 */
function changesFirstFormat(tr: Transaction): boolean {
  const before = firstTextMarks(
    tr.before,
    Math.min(
      tr.before.content.size,
      tr.mapping.invert().map(tr.selection.from),
    ),
  );
  const after = firstTextMarks(tr.doc, tr.selection.from);
  return before !== null && after !== null && !Mark.sameSet(before, after);
}

function editKind(tr: Transaction): EditKind {
  const kind = plainKind(tr);
  return kind !== "other" && changesFirstFormat(tr) ? "other" : kind;
}

function plainKind(tr: Transaction): EditKind {
  // A composition (an input method, a phone's keyboard) is typing too.
  // (A character typed over a selection is not: it is a step of its own.)
  if (tr.getMeta(TYPED) === "over") return "other";
  if (tr.getMeta(SHORTCUT)) return "other";
  if (tr.getMeta(TYPED) || tr.getMeta("composition") !== undefined)
    return "typed";
  const [step] = tr.steps;
  if (
    tr.steps.length === 1 &&
    step instanceof ReplaceStep &&
    step.slice.size === 0 &&
    step.to - step.from === 1
  ) {
    return "deleted";
  }
  return "other";
}

const groupsKey = new PluginKey<EditKind | null>("qtHistoryGroups");

/**
 * What one undo takes back, as in Lexical's history: a run of typing is one
 * step and a run of single deletions is one step, and anything else (Enter, a
 * key that restructures, a button, a paste) is a step of its own, never joined
 * to the typing before or after it. ProseMirror's history would join whatever
 * happens in the same place within half a second.
 */
export function historyGroups(): Plugin {
  return new Plugin<EditKind | null>({
    key: groupsKey,
    state: {
      init: () => null,
      apply: (tr, last) => {
        // The caret put somewhere, even where it was, ends a run of typing.
        if (!tr.docChanged) return tr.selectionSet ? null : last;
        if (tr.getMeta("addToHistory") === false) return last;
        if (tr.getMeta(FOLLOWS)) return last;
        if (tr.getMeta(SHORTCUT) === "format") return "typed";
        return editKind(tr);
      },
    },
    // Before the history plugin sees the transaction, which is the only place
    // a plugin can say where a history step ends.
    filterTransaction(tr, state) {
      if (
        tr.docChanged &&
        tr.getMeta("addToHistory") !== false &&
        !tr.getMeta(FOLLOWS)
      ) {
        const kind = editKind(tr);
        if (kind === "other" || kind !== groupsKey.getState(state))
          closeHistory(tr);
      }
      return true;
    },
  });
}
