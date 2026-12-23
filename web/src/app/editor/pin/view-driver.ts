/**
 * The ProseMirror editor, driven for the pins: each action goes in the way a
 * browser would hand it to the view (text through `handleTextInput`, a key
 * through `handleKeyDown`, a paste through `view.pasteText`, a cut through a
 * `cut` event on the editor's element), with the plugins and keys that ship
 * (`editor-plugins.ts`, by way of `spec-harness.ts`). A toolbar button is its
 * command from `commands.ts`, run on the view.
 *
 * Deleted at cutover (C3) with the recorders.
 */

import type { Node as PMNode } from "prosemirror-model";
import { TextSelection, type Command } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import {
  indentListItem,
  insertBulletList,
  insertNumberedList,
  outdentListItem,
  setBlockquote,
  setHeading,
  toggleCodeBlock,
  toggleFormat,
} from "../commands";
import { press, type } from "../spec-harness";

import {
  departure,
  LEAF,
  leftOut,
  resolveSelect,
  selectedText,
  type BlockShape,
  type DepartureRule,
  type FuzzAction,
  type Place,
  type PlacedSelection,
} from "./fuzz-model";

/** The toolbar's buttons, by the names the pins use. */
export const COMMANDS: Record<string, Command> = {
  bold: toggleFormat("bold"),
  italic: toggleFormat("italic"),
  code: toggleFormat("code"),
  strikethrough: toggleFormat("strikethrough"),
  bullet: insertBulletList,
  number: insertNumberedList,
  quote: setBlockquote,
  h1: setHeading("h1"),
  h2: setHeading("h2"),
  h3: setHeading("h3"),
  codeBlock: toggleCodeBlock,
  indent: indentListItem,
  outdent: outdentListItem,
};

interface Located {
  shape: BlockShape;
  /** The position of the block's offset 0. */
  start: number;
}

/** The document's text blocks in order, as `fuzz-model.ts` describes them. */
function located(doc: PMNode): Located[] {
  const out: Located[] = [];
  let table = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "table") table += 1;
    if (!node.isTextblock) return true;
    let text = "";
    let at = 0;
    const links: Array<readonly [number, number]> = [];
    const formats: Array<readonly [number, number]> = [];
    const extend = (
      runs: Array<readonly [number, number]>,
      from: number,
      to: number,
    ): void => {
      const last = runs[runs.length - 1];
      if (last && last[1] === from) runs[runs.length - 1] = [last[0], to];
      else runs.push([from, to]);
    };
    node.forEach((child) => {
      const size = child.nodeSize;
      text += child.isText ? (child.text ?? "").replace(/\n/g, LEAF) : LEAF;
      if (child.marks.some((mark) => mark.type.name === "link"))
        extend(links, at, at + size);
      if (
        child.isText &&
        child.marks.some(
          (mark) =>
            mark.type.name !== "link" && mark.type.name !== "hard_break",
        )
      ) {
        extend(formats, at, at + size);
      }
      at += size;
    });
    const inTable =
      doc.resolve(pos).depth > 0 &&
      doc.resolve(pos).node(1).type.name === "table";
    out.push({
      shape: {
        size: node.content.size,
        text,
        table: inTable ? table : -1,
        links,
        formats,
      },
      start: pos + 1,
    });
    return false;
  });
  return out;
}

export function shapesOf(doc: PMNode): BlockShape[] {
  return located(doc).map((block) => block.shape);
}

/** The selection as places in the text blocks. */
export function placedSelection(view: EditorView): PlacedSelection {
  const blocks = located(view.state.doc);
  const place = (pos: number): Place => {
    for (let block = blocks.length - 1; block >= 0; block--) {
      if (pos >= blocks[block].start) {
        return {
          block,
          offset: Math.min(blocks[block].shape.size, pos - blocks[block].start),
        };
      }
    }
    return { block: 0, offset: 0 };
  };
  const { anchor, head } = view.state.selection;
  return { anchor: place(anchor), focus: place(head) };
}

function clipboardEvent(kind: "cut"): ClipboardEvent {
  const event = new Event(kind, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { clearData: () => {}, setData: () => {}, getData: () => "" },
  });
  return event as ClipboardEvent;
}

/** Perform `action` on the view. Returns why it was left out, or null when it was performed. */
export function performOnView(
  view: EditorView,
  action: FuzzAction,
): string | null {
  const blocks = located(view.state.doc);
  const shapes = blocks.map((block) => block.shape);
  if ("select" in action) {
    const { anchor, focus } = resolveSelect(shapes, action.select);
    const pos = (place: Place): number =>
      blocks[place.block].start + place.offset;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, pos(anchor), pos(focus)),
      ),
    );
    return null;
  }
  const selection = placedSelection(view);
  const skipped = leftOut(action, shapes, selection);
  if (skipped) return skipped;
  if ("type" in action) {
    type(view, action.type);
  } else if ("echo" in action) {
    type(view, `${selectedText(shapes, selection)}ox`);
  } else if ("key" in action) {
    const [name, shifted] = action.key.startsWith("Shift-")
      ? [action.key.slice(6), true]
      : [action.key, false];
    press(view, name, { shiftKey: shifted });
  } else if ("command" in action) {
    COMMANDS[action.command](view.state, view.dispatch, view);
  } else if ("paste" in action) {
    // The view's own paste path, as a browser's paste event takes it.
    view.pasteText(action.paste, new Event("paste") as ClipboardEvent);
  } else if ("cut" in action) {
    view.dom.dispatchEvent(clipboardEvent("cut"));
  } else if ("undo" in action) {
    press(view, "z", { ctrlKey: true });
  } else {
    press(view, "y", { ctrlKey: true });
  }
  return null;
}

/** The rule by which `action`, performed now, departs from React on purpose; null when it is compared. */
export function departureOnView(
  view: EditorView,
  action: FuzzAction,
): DepartureRule | null {
  return departure(action, shapesOf(view.state.doc), placedSelection(view));
}

/**
 * What must hold of this editor's document after any action, whether or not
 * React is there to compare with: the document is one the schema allows, and
 * every table is a rectangle. Returns what is broken, or null.
 */
export function invariantBroken(doc: PMNode): string | null {
  try {
    doc.check();
  } catch (error) {
    return `the document is not valid: ${error instanceof Error ? error.message : String(error)}`;
  }
  let broken: string | null = null;
  doc.descendants((node) => {
    if (node.type.name !== "table") return true;
    const widths = new Set<number>();
    node.forEach((row) => widths.add(row.childCount));
    if (widths.size > 1)
      broken = `a table has rows of ${[...widths].join(" and ")} cells`;
    return false;
  });
  return broken;
}
