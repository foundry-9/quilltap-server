/**
 * Two lists of one type that come to stand side by side become one list, as
 * Lexical's `ListNode` transform makes them (`mergeNextSiblingListIfSameType`):
 * after the paragraph between them is deleted, say, or an item is typed into
 * the gap. The list that results is the first one, with its bullet and its
 * first number. Where the two meet in nested lists of one type, those join
 * too (`mergeNestedListsAtSeam`).
 *
 * A document never loads with two such lists side by side (the import reads
 * them as one), so this only ever follows an edit.
 */

import type { Node as PMNode } from "prosemirror-model";
import { Plugin, type Transaction } from "prosemirror-state";

import { FOLLOWS } from "./history-groups";
import { editorSchema } from "./schema";

const { nodes: N } = editorSchema;

function sameTypeLists(
  a: PMNode | null | undefined,
  b: PMNode | null | undefined,
): boolean {
  return (
    !!a &&
    !!b &&
    a.type === N["list"] &&
    b.type === N["list"] &&
    a.attrs["listType"] === b.attrs["listType"]
  );
}

/** Join every pair of same-type lists that stand side by side in `tr.doc`. Returns whether any were. */
export function mergeAdjacentLists(tr: Transaction): boolean {
  let merged = false;
  for (let again = true; again; ) {
    again = false;
    let pos = 0;
    for (let index = 0; index < tr.doc.childCount - 1; index++) {
      const first = tr.doc.child(index);
      const second = tr.doc.child(index + 1);
      pos += first.nodeSize;
      if (!sameTypeLists(first, second)) continue;
      const last = first.lastChild;
      const next = second.firstChild;
      const nested =
        !!last &&
        !!next &&
        last.type === N["list_nest"] &&
        next.type === N["list_nest"] &&
        sameTypeLists(last.firstChild, next.firstChild);
      tr.join(pos);
      // The seam is now inside the one list, a level down.
      if (nested) tr.join(pos - 1, 2);
      merged = true;
      again = true;
      break;
    }
  }
  return merged;
}

export function listMergePlugin(): Plugin {
  return new Plugin({
    appendTransaction(transactions, _oldState, newState) {
      if (!transactions.some((transaction) => transaction.docChanged))
        return null;
      const tr = newState.tr;
      return mergeAdjacentLists(tr) ? tr.setMeta(FOLLOWS, true) : null;
    },
  });
}
