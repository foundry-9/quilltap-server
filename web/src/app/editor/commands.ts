/**
 * The editor's formatting commands: what the formatting toolbar and the
 * keyboard ask of it. The port of `FormattingCommandPlugin`
 * (`components/chat/lexical/plugins/FormattingCommandPlugin.tsx`) and of the
 * Lexical commands it leans on (`$setBlocksType`, `$insertList`, list indent
 * and outdent), on the editor's Lexical-shaped schema (`schema.ts`).
 *
 * Each is a ProseMirror command. A host runs one through the editor's
 * `runCommand`.
 */

import { toggleMark } from "prosemirror-commands";
import {
  Fragment,
  Mark,
  type Attrs,
  type Node as PMNode,
  type NodeType,
  type ResolvedPos,
} from "prosemirror-model";
import {
  AllSelection,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "prosemirror-state";

import { delimiterToPrefixSuffix } from "@/lib/chat/delimiter-affixes";
import {
  insertTagPrefix,
  toggleLinePrefix,
  toggleWrap,
} from "@/lib/chat/text-transforms";
import type { TemplateDelimiter } from "@/lib/schemas/template.types";

import {
  contentItems,
  contentStart,
  indentItem,
  leaveNestedList,
  outdentItem,
  readList,
  writeList,
  type ModelItem,
} from "./list-model";
import { editorSchema, freshLinkId } from "./schema";

const { nodes: N, marks: M } = editorSchema;

export type TextFormat =
  | "bold"
  | "italic"
  | "strikethrough"
  | "underline"
  | "code"
  | "subscript"
  | "superscript"
  | "highlight";

export type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
export type ListType = "bullet" | "number" | "check";

// ---------------------------------------------------------------------------
// Content of one kind of block as the content of another
// ---------------------------------------------------------------------------

/** The text of a block as Lexical reads it: a line break is a newline, a chip its Markdown (the schema's `leafText`). */
export function blockText(node: PMNode): string {
  return node.textContent;
}

/** Text as inline content: each newline a line break. */
export function inlineOfText(
  text: string,
  marks: readonly Mark[] = [],
): PMNode[] {
  const out: PMNode[] = [];
  text.split("\n").forEach((line, index) => {
    if (index > 0) out.push(N["line_break"].create(null, null, marks));
    if (line !== "") out.push(editorSchema.text(line, marks));
  });
  return out;
}

const notBreakForm = (mark: Mark): boolean => mark.type !== M["hard_break"];

/**
 * The content of a block as inline content. A code block's newlines become
 * line breaks, each the hard break it was if it had been one, and its text
 * keeps whatever formats a block button left on it (Lexical's code node
 * keeps its children as they were).
 */
export function inlineOf(node: PMNode): Fragment {
  if (node.type !== N["code_block"]) return node.content;
  const out: PMNode[] = [];
  node.forEach((child) => {
    const marks = child.marks.filter(notBreakForm);
    const form = M["hard_break"].isInSet(child.marks);
    (child.text ?? "").split("\n").forEach((line, index) => {
      if (index > 0)
        out.push(
          N["line_break"].create(
            { hard: form ? (form.attrs["hard"] as string) : null },
            null,
            marks,
          ),
        );
      if (line !== "") out.push(editorSchema.text(line, marks));
    });
  });
  return Fragment.from(out);
}

/** Inline content as the text of a code block: a line break is a newline, a chip its Markdown, formats kept. */
function codeTextOf(node: PMNode): Fragment {
  if (node.type === N["code_block"]) return node.content;
  const out: PMNode[] = [];
  node.forEach((child) => {
    if (child.isText) {
      out.push(child);
    } else if (child.type === N["line_break"]) {
      const hard = child.attrs["hard"] as string | null;
      out.push(
        editorSchema.text(
          "\n",
          hard
            ? M["hard_break"].create({ hard }).addToSet(child.marks)
            : child.marks,
        ),
      );
    } else {
      const text = child.textContent;
      if (text !== "") out.push(editorSchema.text(text, child.marks));
    }
  });
  return Fragment.from(out);
}

function converted(node: PMNode, type: NodeType, attrs: Attrs | null): PMNode {
  return type.create(
    attrs,
    type === N["code_block"] ? codeTextOf(node) : inlineOf(node),
  );
}

// ---------------------------------------------------------------------------
// The format the caret carries
// ---------------------------------------------------------------------------

/**
 * The format what is typed at the caret will have (Lexical's selection
 * format): what a format command stored, or else the format of the text the
 * caret is in. Never a link, and nothing in a code block.
 */
export function formatAtCaret(state: EditorState): readonly Mark[] {
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return [];
  return (state.storedMarks ?? $from.marks()).filter(
    (mark) => mark.type !== M["link"] && notBreakForm(mark),
  );
}

/**
 * `command`, with the caret's format carried across it. Lexical's selection
 * keeps its format when Enter, Tab or a block button moves the caret to a new
 * place, so bold turned on goes on into the next line or the new list item;
 * ProseMirror forgets a stored format whenever the document changes.
 */
export function keepingFormat(command: Command): Command {
  return (state, dispatch, view) => {
    if (!dispatch || !state.selection.empty)
      return command(state, dispatch, view);
    const format = formatAtCaret(state);
    return command(
      state,
      (tr) => {
        const { $from, empty } = tr.selection;
        // Stored only when the caret would not have it anyway: a stored
        // format is never a link, and would take the caret out of one.
        const natural = $from
          .marks()
          .filter((mark) => mark.type !== M["link"] && notBreakForm(mark));
        if (
          empty &&
          !$from.parent.type.spec.code &&
          !Mark.sameSet(natural, format)
        )
          tr.setStoredMarks(format);
        dispatch(tr);
      },
      view,
    );
  };
}

/**
 * One transaction built from several commands in a row, each run on the
 * document the one before it left (with what a plugin appended to it).
 */
export class Staged {
  readonly tr: Transaction;
  current: EditorState;

  constructor(state: EditorState) {
    this.tr = state.tr;
    this.current = state;
  }

  /** Add `stage`, a transaction on `current`. */
  apply(stage: Transaction): void {
    this.current = settle(this.current, stage);
    for (const step of stage.steps) this.tr.step(step);
    this.tr.setSelection(
      Selection.fromJSON(this.tr.doc, this.current.selection.toJSON()),
    );
    this.tr.setStoredMarks(this.current.storedMarks);
  }

  /** Run `command` on `current`; false when it did not apply. */
  run(command: Command): boolean {
    let ran = false;
    command(this.current, (stage) => {
      this.apply(stage);
      ran = true;
    });
    return ran;
  }
}

// ---------------------------------------------------------------------------
// The blocks a selection touches, and the selection across a rewrite of them
// ---------------------------------------------------------------------------

interface Target {
  pos: number;
  node: PMNode;
  parent: PMNode;
}

function selectedTextblocks(state: EditorState): Target[] {
  const { from, to } = state.selection;
  const out: Target[] = [];
  state.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isTextblock) return true;
    if (parent) out.push({ pos, node, parent });
    return false;
  });
  return out;
}

/**
 * The blocks a block button changes (`$setBlocksType`): the ones the
 * selection touches, less the block its moving end only reaches the edge of.
 * A selection drawn down to the start of the next line holds none of that
 * line, so the line is left alone; an empty block has no edge to stop at and
 * is changed.
 */
function blocksToSet(state: EditorState): Target[] {
  const targets = selectedTextblocks(state);
  const { anchor, head, $anchor, $head } = state.selection;
  const block = $head.parent;
  if (
    anchor === head ||
    $head.sameParent($anchor) ||
    !block.isTextblock ||
    block.content.size === 0
  )
    return targets;
  const atEdge =
    head > anchor
      ? $head.parentOffset === 0
      : $head.parentOffset === block.content.size;
  if (!atEdge) return targets;
  const skipped = $head.before();
  return targets.filter((target) => target.pos !== skipped);
}

/** How deep in nested lists the item at `pos` is: 0 in an outermost list. */
function itemDepth(doc: PMNode, pos: number): number {
  return (doc.resolve(pos).depth - 1) / 2;
}

/** Where the content of each text block begins, in document order. */
function textblockStarts(doc: PMNode): number[] {
  const out: number[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    out.push(pos + 1);
    return false;
  });
  return out;
}

/**
 * Keeps the caret in the text it was in while blocks are replaced around it.
 * A replaced block reports where its content now begins; the selection's ends
 * that sat in it are put back at the same offset into that content.
 */
class SelectionKeeper {
  private readonly moved: Array<{
    end: "anchor" | "head";
    pos: number;
    step: number;
  }> = [];

  constructor(private readonly state: EditorState) {}

  /** The block whose content began at `oldStart` (size `oldSize`) now begins at `newStart`. */
  blockMoved(
    tr: Transaction,
    oldStart: number,
    oldSize: number,
    newStart: number,
    newSize: number,
  ): void {
    for (const end of ["anchor", "head"] as const) {
      const at = this.state.selection[end];
      if (at < oldStart || at > oldStart + oldSize) continue;
      this.moved.push({
        end,
        pos: newStart + Math.min(at - oldStart, newSize),
        step: tr.steps.length,
      });
    }
  }

  apply(tr: Transaction): void {
    // An end in a block nobody reported (the block a selection only reaches
    // the start of, which a block button leaves alone) may still sit in a
    // list that was rewritten around it, and a position mapped through that
    // rewrite lands outside any text. The rewrite keeps every text block and
    // their order, so the end goes back to the same offset of the same block.
    const before = textblockStarts(this.state.doc);
    const after = textblockStarts(tr.doc);
    const resolve = (end: "anchor" | "head"): number => {
      const moved = this.moved.find((entry) => entry.end === end);
      if (moved) return tr.mapping.slice(moved.step).map(moved.pos);
      const at = this.state.selection[end];
      if (before.length === after.length) {
        for (let index = before.length - 1; index >= 0; index--) {
          const size = (this.state.doc.nodeAt(before[index] - 1) as PMNode)
            .content.size;
          if (at >= before[index] && at <= before[index] + size) {
            const now = (tr.doc.nodeAt(after[index] - 1) as PMNode).content
              .size;
            return after[index] + Math.min(at - before[index], now);
          }
        }
      }
      return tr.mapping.map(at);
    };
    const anchor = resolve("anchor");
    const head = resolve("head");
    try {
      tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    } catch {
      tr.setSelection(
        TextSelection.near(tr.doc.resolve(Math.min(head, tr.doc.content.size))),
      );
    }
  }
}

/**
 * Apply `tr` to `state` and return the state that results, with whatever a
 * plugin appended to it (the list merge) added to `tr` itself, so a command
 * that builds one transaction in several stages stays in step with the
 * document each stage really leaves.
 */
export function settle(state: EditorState, tr: Transaction): EditorState {
  const { state: next, transactions } = state.applyTransaction(tr);
  for (const appended of transactions.slice(1)) {
    for (const step of appended.steps) tr.step(step);
  }
  return next;
}

/** True when the item at `pos` is in a list that stands directly in the document. */
function inOutermostList(doc: PMNode, pos: number): boolean {
  return doc.resolve(pos).depth === 1;
}

/**
 * Replace the list item at `pos` (in an outermost list) with `block`, standing
 * where the item stood (`ListItemNode.replace`): before the list for its
 * first item, after it for its last, and between two lists for one in the
 * middle. What Lexical does with the items after it depends on who asks:
 *  - `replace` (`ListItemNode.replace`, a block button): after a first item
 *    they stay the list they were; after a middle one they go into a copy;
 *  - `collapse` (`ListItemNode.collapseAtStart`, Backspace): always a copy;
 *  - `enter` (`$handleListInsertParagraph`): a copy numbered from one.
 * A copy keeps the list's type and first number, and is written with `-`.
 * Returns where the block's content begins.
 */
function replaceItemWithBlock(
  tr: Transaction,
  pos: number,
  block: PMNode,
  mode: "replace" | "collapse" | "enter",
): number {
  const $pos = tr.doc.resolve(pos);
  const list = $pos.parent;
  const index = $pos.index();
  const listPos = $pos.before();
  const before: PMNode[] = [];
  const after: PMNode[] = [];
  list.forEach((child, _offset, at) => {
    if (at < index) before.push(child);
    else if (at > index) after.push(child);
  });
  const out: PMNode[] = [];
  if (before.length > 0) out.push(list.copy(Fragment.from(before)));
  const start = listPos + (before.length > 0 ? out[0].nodeSize : 0) + 1;
  out.push(block);
  if (after.length > 0) {
    const same = mode === "replace" && before.length === 0;
    const start = mode === "enter" ? 1 : (list.attrs["start"] as number);
    out.push(
      same
        ? list.copy(Fragment.from(after))
        : N["list"].create({ ...list.attrs, start, marker: null }, after),
    );
  }
  tr.replaceWith(listPos, listPos + list.nodeSize, out);
  return start;
}

// ---------------------------------------------------------------------------
// Text formats
// ---------------------------------------------------------------------------

/** Toggle a text format on the selection, or for what is typed next (`FORMAT_TEXT_COMMAND`). */
export function toggleFormat(format: TextFormat): Command {
  const mark = M[format];
  const caret = toggleMark(mark);
  return (state, dispatch, view) => {
    const { from, to, empty } = state.selection;
    if (empty) return caret(state, dispatch, view);
    // Lexical's `$formatText`: the format comes off only when every piece of
    // selected text has it; when some has it and some has not, all of it gets it.
    let any = false;
    let all = true;
    state.doc.nodesBetween(from, to, (node, _pos, parent) => {
      if (!node.isText) return true;
      if (!parent || !parent.type.allowsMarkType(mark)) return false;
      any = true;
      if (!mark.isInSet(node.marks)) all = false;
      return false;
    });
    if (!any) return false;
    if (dispatch) {
      const tr = state.tr;
      if (all) {
        tr.removeMark(from, to, mark);
      } else {
        tr.addMark(from, to, mark.create());
        if (format === "subscript") tr.removeMark(from, to, M["superscript"]);
        if (format === "superscript") tr.removeMark(from, to, M["subscript"]);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

// ---------------------------------------------------------------------------
// Block types
// ---------------------------------------------------------------------------

/**
 * Make every block the selection touches a block of `type` (`$setBlocksType`).
 * A list item leaves its list to become one, a nested item lifted all the way
 * out first (`ListItemNode.replace` sets its indent to nothing). A block
 * inside a table is left as it is: a cell can hold nothing else here.
 */
function setBlocks(type: NodeType, attrs: Attrs | null): Command {
  return keepingFormat((state, dispatch) => {
    const items = blocksToSet(state).filter(
      (target) => target.node.type === N["list_item"],
    );
    // What Lexical copies to the new block: how deep the item was.
    const depths = items.map((target) => itemDepth(state.doc, target.pos));
    const convert = setTopBlocks(type, attrs, depths);
    if (depths.every((depth) => depth === 0)) return convert(state, dispatch);
    // Lift the nested items out, then convert what the selection touches in
    // the document that leaves, all in the one transaction.
    const staged = new Staged(state);
    rearrangeLists(
      state,
      (tr) => staged.apply(tr),
      (selected) =>
        selected.forEach((item) => {
          while (item.parent.parent) outdentItem(item);
        }),
      new Set(items.map((target) => target.pos + 1)),
    );
    if (!staged.run(convert)) return false;
    if (dispatch) dispatch(staged.tr.scrollIntoView());
    return true;
  });
}

function setTopBlocks(
  type: NodeType,
  attrs: Attrs | null,
  itemDepths: readonly number[],
): Command {
  return (state, dispatch) => {
    const targets = blocksToSet(state).filter(
      (target) =>
        target.parent.type === N["doc"] ||
        (target.node.type === N["list_item"] &&
          inOutermostList(state.doc, target.pos)),
    );
    if (targets.length === 0) return false;
    if (!dispatch) return true;

    const tr = state.tr;
    const keeper = new SelectionKeeper(state);
    let item = targets.filter(
      (target) => target.node.type === N["list_item"],
    ).length;
    for (const target of [...targets].reverse()) {
      const isItem = target.node.type === N["list_item"];
      if (isItem) item -= 1;
      // The block keeps the indent of what it was made from (`$copyBlockFormatIndent`).
      const indent = isItem
        ? (itemDepths[item] ?? 0)
        : (target.node.attrs["indent"] as number);
      const block = converted(target.node, type, { ...attrs, indent });
      let start: number;
      if (target.parent.type === N["doc"]) {
        tr.replaceWith(target.pos, target.pos + target.node.nodeSize, block);
        start = target.pos + 1;
      } else {
        start = replaceItemWithBlock(tr, target.pos, block, "replace");
      }
      keeper.blockMoved(
        tr,
        target.pos + 1,
        target.node.content.size,
        start,
        block.content.size,
      );
    }
    keeper.apply(tr);
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** `INSERT_HEADING_COMMAND`. */
export function setHeading(tag: HeadingTag): Command {
  return setBlocks(N["heading"], { tag });
}

/** `INSERT_BLOCKQUOTE_COMMAND`. */
export const setBlockquote: Command = setBlocks(N["quote"], null);

/** A plain paragraph (Lexical's `$setBlocksType` with a paragraph). */
export const setParagraph: Command = setBlocks(N["paragraph"], null);

/** True when the caret's block is a fenced code block. */
export function selectionInCodeBlock(state: EditorState): boolean {
  return state.selection.$from.parent.type === N["code_block"];
}

/**
 * `TOGGLE_CODE_BLOCK_COMMAND`: with text selected, toggle inline code; with a
 * caret, leave the code block it is in for a paragraph, or make its block one.
 */
export const toggleCodeBlock: Command = (state, dispatch, view) => {
  if (!state.selection.empty)
    return toggleFormat("code")(state, dispatch, view);
  const { $from } = state.selection;
  if ($from.parent.type === N["code_block"]) {
    if (dispatch) {
      // The block's text and nothing else (React builds one text node from it).
      const paragraph = N["paragraph"].create(
        null,
        inlineOfText($from.parent.textContent),
      );
      const pos = $from.before();
      const tr = state.tr.replaceWith(
        pos,
        pos + $from.parent.nodeSize,
        paragraph,
      );
      tr.setSelection(
        TextSelection.create(tr.doc, pos + 1 + paragraph.content.size),
      );
      dispatch(tr.scrollIntoView());
    }
    return true;
  }
  return setBlocks(N["code_block"], null)(state, dispatch, view);
};

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function isListOf(
  node: PMNode | null | undefined,
  listType: ListType,
): node is PMNode {
  return (
    !!node && node.type === N["list"] && node.attrs["listType"] === listType
  );
}

function itemFor(listType: ListType, content: Fragment): PMNode {
  return N["list_item"].create(
    { checked: listType === "check" ? false : null },
    content,
  );
}

/**
 * Put the block at `pos` (a child of the document) into a list of `listType`:
 * the end of a list of that type before it, the start of one after it, or a
 * new list (`$createListOrMerge`). Returns where the new item's content begins.
 */
function blockIntoList(
  tr: Transaction,
  pos: number,
  node: PMNode,
  listType: ListType,
  marker: string | null,
  start: number,
): number {
  const $pos = tr.doc.resolve(pos);
  const index = $pos.index();
  const previous = index > 0 ? tr.doc.child(index - 1) : null;
  const next = index < tr.doc.childCount - 1 ? tr.doc.child(index + 1) : null;
  const item = itemFor(listType, inlineOf(node));
  const end = pos + node.nodeSize;

  if (isListOf(previous, listType)) {
    tr.delete(pos, end);
    tr.insert(pos - 1, item);
    if (isListOf(next, listType)) tr.join(pos - 1 + item.nodeSize + 1);
    return pos;
  }
  if (isListOf(next, listType)) {
    tr.delete(pos, end);
    tr.insert(pos + 1, item);
    return pos + 2;
  }
  tr.replaceWith(pos, end, N["list"].create({ listType, start, marker }, item));
  return pos + 2;
}

/**
 * `$insertList`: a block outside any list becomes an item of a list of
 * `listType`, joining a list of that type beside it; a block already in a
 * list changes that list's type.
 */
export function insertList(listType: ListType): Command {
  return keepingFormat((state, dispatch) => {
    const targets = selectedTextblocks(state).filter(
      (target) =>
        target.parent.type === N["doc"] || target.node.type === N["list_item"],
    );
    if (targets.length === 0) return false;
    if (!dispatch) return true;

    const tr = state.tr;
    const keeper = new SelectionKeeper(state);
    const retyped = new Set<number>();
    const indented: Array<{ pos: number; step: number; indent: number }> = [];
    for (const target of [...targets].reverse()) {
      if (target.node.type === N["list_item"]) {
        const listPos = tr.doc.resolve(target.pos).before();
        if (retyped.has(listPos)) continue;
        retyped.add(listPos);
        const list = tr.doc.nodeAt(listPos) as PMNode;
        // The list keeps its first number and loses its bullet (`$newListFrom`
        // copies it). Markup only, so nothing in the selection moves.
        tr.setNodeMarkup(listPos, null, {
          ...list.attrs,
          listType,
          marker: null,
        });
        list.forEach((child, offset) => {
          if (child.type !== N["list_item"]) return;
          const checked =
            listType === "check" ? child.attrs["checked"] === true : null;
          tr.setNodeMarkup(listPos + 1 + offset, null, { checked });
        });
        continue;
      }
      const start = blockIntoList(
        tr,
        target.pos,
        target.node,
        listType,
        null,
        1,
      );
      const size = inlineOf(target.node).size;
      keeper.blockMoved(
        tr,
        target.pos + 1,
        target.node.content.size,
        start,
        size,
      );
      const indent = target.node.attrs["indent"] as number;
      if (indent > 0)
        indented.push({ pos: start, step: tr.steps.length, indent });
    }
    keeper.apply(tr);
    if (indented.length === 0) {
      dispatch(tr.scrollIntoView());
      return true;
    }
    // A block that remembers a depth goes back to it (`listItem.setIndent`),
    // once it is an item of its list.
    const staged = new Staged(state);
    const steps = tr.steps.length;
    staged.apply(tr);
    const depths = new Map<number, number>();
    for (const entry of indented) {
      const start = staged.tr.mapping.slice(entry.step, steps).map(entry.pos);
      depths.set(staged.tr.mapping.slice(steps).map(start), entry.indent);
    }
    rearrangeLists(
      staged.current,
      (stage) => staged.apply(stage),
      (selected) =>
        selected.forEach((item) => {
          for (
            let level = depths.get(item.from as number) ?? 0;
            level > 0;
            level--
          )
            indentItem(item);
        }),
      new Set(depths.keys()),
    );
    dispatch(staged.tr.scrollIntoView());
    return true;
  });
}

/** `INSERT_UNORDERED_LIST_COMMAND`. */
export const insertBulletList: Command = insertList("bullet");
/** `INSERT_ORDERED_LIST_COMMAND`. */
export const insertNumberedList: Command = insertList("number");

/**
 * True when the selection touches a list item (`$selectionIsInListItem`).
 * Indenting is kept to lists: Markdown has no indented paragraph, so one
 * would vanish on the next save.
 */
export function selectionInListItem(state: EditorState): boolean {
  const { $from, $to } = state.selection;
  if (
    $from.parent.type === N["list_item"] ||
    $to.parent.type === N["list_item"]
  )
    return true;
  return selectedTextblocks(state).some(
    (target) => target.node.type === N["list_item"],
  );
}

/**
 * Run `change` over the model of each outermost list the selection touches
 * (or that holds an item whose content begins at one of `only`) and write the
 * lists back, keeping the caret in its item.
 */
function rearrangeLists(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  change: (selected: ModelItem[]) => ModelItem | null | void,
  only?: ReadonlySet<number>,
): boolean {
  const itemStarts =
    only ??
    new Set(
      selectedTextblocks(state)
        .filter((target) => target.node.type === N["list_item"])
        .map((target) => target.pos + 1),
    );
  if (itemStarts.size === 0) return false;
  if (!dispatch) return true;

  const listPositions = new Set<number>();
  for (const start of itemStarts)
    listPositions.add(state.doc.resolve(start).before(1));

  const tr = state.tr;
  const keeper = new SelectionKeeper(state);
  let caretItem: { pos: number; step: number } | null = null;
  for (const listPos of [...listPositions].sort((a, b) => b - a)) {
    const list = state.doc.nodeAt(listPos) as PMNode;
    const model = readList(list, listPos);
    const all = contentItems(model);
    const before = all.map((item) => ({
      item,
      from: item.from as number,
      size: (item.node as PMNode).content.size,
    }));
    const focus = change(
      all.filter((item) => item.from !== null && itemStarts.has(item.from)),
    );
    tr.replaceWith(listPos, listPos + list.nodeSize, writeList(model));
    for (const entry of before) {
      const start = contentStart(model, listPos, entry.item);
      if (start !== null)
        keeper.blockMoved(tr, entry.from, entry.size, start, entry.size);
    }
    if (focus) {
      const start = contentStart(model, listPos, focus);
      if (start !== null) caretItem = { pos: start, step: tr.steps.length };
    }
  }
  if (caretItem) {
    tr.setSelection(
      TextSelection.create(
        tr.doc,
        tr.mapping.slice(caretItem.step).map(caretItem.pos),
      ),
    );
  } else {
    keeper.apply(tr);
  }
  dispatch(tr.scrollIntoView());
  return true;
}

/**
 * `INDENT_LIST_ITEM_COMMAND`: nest the selected list items one level deeper.
 * Outside a list it does nothing, and says it has (so Tab is not handed on).
 */
export const indentListItem: Command = keepingFormat((state, dispatch) => {
  if (!selectionInListItem(state)) return true;
  rearrangeLists(state, dispatch, (selected) => selected.forEach(indentItem));
  return true;
});

/** `OUTDENT_LIST_ITEM_COMMAND`: lift the selected list items one level out. */
export const outdentListItem: Command = keepingFormat((state, dispatch) => {
  if (!selectionInListItem(state)) return true;
  rearrangeLists(state, dispatch, (selected) => selected.forEach(outdentItem));
  return true;
});

/** Lift the caret's nested item; false when it is not in a nested list. */
export const liftNestedItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type !== N["list_item"] || $from.depth <= 2) return false;
  return rearrangeLists(state, dispatch, (selected) =>
    selected.forEach(outdentItem),
  );
};

/** An item with nothing in it but white space, which Lexical counts as empty. */
function isBlankItem(item: PMNode): boolean {
  let blank = true;
  item.forEach((child) => {
    if (!child.isText || (child.text ?? "").trim() !== "") blank = false;
  });
  return blank;
}

/**
 * Enter in an empty list item ends the list there
 * (`$handleListInsertParagraph`): in an outermost list the item becomes a
 * paragraph after the items before it, and those after it go on in a new
 * list; in a nested list it becomes an item of the list outside.
 */
export const leaveListFromEmptyItem: Command = keepingFormat(
  (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (
      !empty ||
      $from.parent.type !== N["list_item"] ||
      !isBlankItem($from.parent)
    )
      return false;
    if ($from.depth > 2) {
      return rearrangeLists(state, dispatch, (selected) =>
        selected[0] ? leaveNestedList(selected[0]) : null,
      );
    }
    if (dispatch) {
      const tr = state.tr;
      const start = replaceItemWithBlock(
        tr,
        $from.before(),
        N["paragraph"].create(),
        "enter",
      );
      tr.setSelection(TextSelection.create(tr.doc, start));
      dispatch(tr.scrollIntoView());
    }
    return true;
  },
);

/** The block the caret's item becomes when the item leaves an outermost list. */
export const itemToParagraph: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== N["list_item"] || $from.depth !== 2)
    return false;
  if (dispatch) {
    const tr = state.tr;
    const start = replaceItemWithBlock(
      tr,
      $from.before(),
      N["paragraph"].create(null, $from.parent.content),
      "collapse",
    );
    tr.setSelection(TextSelection.create(tr.doc, start + $from.parentOffset));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

// ---------------------------------------------------------------------------
// A selection that runs from one block into another
// ---------------------------------------------------------------------------

function inTable($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type === N["table"]) return true;
  }
  return false;
}

/** `node` without its first line, and without whatever that leaves empty; null when nothing is left. */
function withoutFirstTextblock(node: PMNode): PMNode | null {
  if (node.isTextblock) return null;
  const children: PMNode[] = [];
  node.forEach((child, _offset, index) => {
    const kept = index === 0 ? withoutFirstTextblock(child) : child;
    if (kept) children.push(kept);
  });
  return children.length > 0 ? node.copy(Fragment.from(children)) : null;
}

/** `node` with `tail` added to the end of its last line. */
function withTail(node: PMNode, tail: Fragment): PMNode {
  if (node.isTextblock) return node.copy(node.content.append(tail));
  const children: PMNode[] = [];
  node.forEach((child, _offset, index) =>
    children.push(
      index === node.childCount - 1 ? withTail(child, tail) : child,
    ),
  );
  return node.copy(Fragment.from(children));
}

function childrenOf(
  node: PMNode,
  from: number,
  to: number = node.childCount,
): PMNode[] {
  const out: PMNode[] = [];
  for (let index = from; index < to; index++) out.push(node.child(index));
  return out;
}

/**
 * The ends of the selection as places in text. Select All holds the document
 * from outside its first block to outside its last; Lexical's selection of
 * everything runs from the first text to the last.
 */
export function textEnds(state: EditorState): {
  $from: ResolvedPos;
  $to: ResolvedPos;
} {
  const { selection, doc } = state;
  if (!(selection instanceof AllSelection))
    return { $from: selection.$from, $to: selection.$to };
  return { $from: Selection.atStart(doc).$from, $to: Selection.atEnd(doc).$to };
}

/**
 * Delete from `from` to `to` in `tr`'s document, two places in different text
 * blocks outside any table (Lexical's `removeText`): the block the range
 * starts in stays what it is and takes what is left of the block it ends in;
 * that block goes, with every block between and any list it leaves empty.
 * ProseMirror's own deletion decides the surviving block's type by fitting,
 * and may keep the wrong one.
 */
function joinAcross(tr: Transaction, from: number, to: number): void {
  const doc = tr.doc;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const first = $from.parent;
  const rest = $to.parent.cut($to.parentOffset);
  const tail =
    first.type === N["code_block"] ? codeTextOf(rest) : inlineOf(rest);
  const shared = $from.sharedDepth(to);
  // The two halves of the node at `depth` that holds both ends, joined.
  const join = (left: PMNode, right: PMNode, depth: number): PMNode => {
    const before = childrenOf(left, 0, left.childCount - 1);
    const after = childrenOf(right, 1);
    const middle =
      depth < shared
        ? [
            join(
              left.lastChild as PMNode,
              right.firstChild as PMNode,
              depth + 1,
            ),
          ]
        : [
            left.lastChild as PMNode,
            withoutFirstTextblock(right.firstChild as PMNode),
          ].filter((node): node is PMNode => node !== null);
    return left.copy(Fragment.from([...before, ...middle, ...after]));
  };
  const joined = join(withTail(doc.cut(0, from), tail), doc.cut(to), 0);

  const firstIndex = $from.index(0);
  const after = doc.childCount - 1 - $to.index(0);
  const start = $from.posAtIndex(firstIndex, 0);
  const end = $to.posAtIndex($to.index(0) + 1, 0);
  tr.replaceWith(
    start,
    end,
    childrenOf(joined, firstIndex, joined.childCount - after),
  );
}

/** Delete from `from` to `to`, two places in text outside any table, in one block or across blocks. */
function deleteText(tr: Transaction, from: number, to: number): void {
  if (from >= to) return;
  if (tr.doc.resolve(from).sameParent(tr.doc.resolve(to))) tr.delete(from, to);
  else joinAcross(tr, from, to);
}

/** Empty the part of every text block of the table at `pos` that lies between `from` and `to`. */
function clearCells(
  tr: Transaction,
  pos: number,
  from: number,
  to: number,
): void {
  const table = tr.doc.nodeAt(pos) as PMNode;
  const ranges: Array<[number, number]> = [];
  table.descendants((node, offset) => {
    if (!node.isTextblock) return true;
    const start = pos + 1 + offset + 1;
    const end = start + node.content.size;
    if (Math.max(from, start) < Math.min(to, end))
      ranges.push([Math.max(from, start), Math.min(to, end)]);
    return false;
  });
  for (const [start, end] of ranges.reverse()) tr.delete(start, end);
}

/**
 * Delete a selection that has an end in a table cell and does not lie inside
 * one block. Nothing is joined and no cell goes: the selected part of each
 * cell is emptied, the text selected outside the table is deleted as it
 * would be on its own, and a block that lies wholly between the two ends
 * (another table among them) is removed. A table therefore keeps every cell
 * it had, and stays a rectangle.
 *
 * This is this editor's rule, not React's (declared in the pins as "a
 * selection across table cells"): Lexical turns such a selection into a
 * selection of whole cells and its table plugin decides the rest.
 */
function deleteTouchingTable(tr: Transaction, from: number, to: number): void {
  const doc = tr.doc;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const firstIndex = $from.index(0);
  const lastIndex = $to.index(0);
  const firstPos = $from.posAtIndex(firstIndex, 0);
  const lastPos = $to.posAtIndex(lastIndex, 0);
  if (firstIndex === lastIndex) {
    clearCells(tr, firstPos, from, to);
    return;
  }
  // From the end of the document backwards, so the places before stay put.
  if (doc.child(lastIndex).type === N["table"])
    clearCells(tr, lastPos, from, to);
  else
    deleteText(
      tr,
      Selection.atStart(doc.child(lastIndex)).from + lastPos + 1,
      to,
    );
  tr.delete(firstPos + doc.child(firstIndex).nodeSize, lastPos);
  if (doc.child(firstIndex).type === N["table"])
    clearCells(tr, firstPos, from, to);
  else
    deleteText(
      tr,
      from,
      Selection.atEnd(doc.child(firstIndex)).to + firstPos + 1,
    );
}

/**
 * The transaction that deletes a selection running from one block into
 * another, or null when the selection lies in one block (which is
 * ProseMirror's own to delete). The caret is left where the selection began.
 */
export function deleteAcrossBlocks(state: EditorState): Transaction | null {
  const { $from, $to } = textEnds(state);
  const from = $from.pos;
  const to = $to.pos;
  if (from === to || $from.sameParent($to)) return null;
  if (!$from.parent.isTextblock || !$to.parent.isTextblock) return null;
  const tr = state.tr;
  if (inTable($from) || inTable($to)) deleteTouchingTable(tr, from, to);
  else joinAcross(tr, from, to);
  tr.setSelection(TextSelection.create(tr.doc, from));
  return tr;
}

/**
 * The formats a selection of text has, as Lexical keeps them on the selection
 * (`onSelectionChange`): the ones every piece of selected text shares, and
 * none when it holds no text. What is typed after the selection is deleted
 * has these. (What is typed over it has the format of the text it starts in.)
 */
export function selectedFormats(state: EditorState): readonly Mark[] {
  const { $from, $to } = textEnds(state);
  let shared: readonly Mark[] | null = null;
  state.doc.nodesBetween($from.pos, $to.pos, (node) => {
    if (!node.isText) return true;
    const formats = node.marks.filter(
      (mark) => mark.type !== M["link"] && notBreakForm(mark),
    );
    shared =
      shared === null
        ? formats
        : shared.filter((mark) => mark.isInSet(formats));
    return false;
  });
  return shared ?? [];
}

/**
 * The transaction that removes the selection as Lexical's `removeText` does:
 * across blocks by `deleteAcrossBlocks`, inside one block plainly. What is
 * typed next has the format the selection had (`selectedFormats`), wherever
 * the caret lands.
 */
export function removeSelection(state: EditorState): Transaction {
  const { $from, $to } = textEnds(state);
  const link = ($from.marksAcross($to) ?? []).filter(
    (mark) => mark.type === M["link"],
  );
  const marks = $from.parent.type.spec.code
    ? []
    : [...selectedFormats(state), ...link];
  return (
    deleteAcrossBlocks(state) ?? state.tr.deleteSelection()
  ).setStoredMarks(marks);
}

/**
 * `command`, run after a selection that runs from one block into another has
 * been deleted (Lexical removes the selected text first, then does the rest).
 */
export function afterDeletingAcrossBlocks(command: Command): Command {
  return (state, dispatch, view) => {
    const deletion = deleteAcrossBlocks(state);
    if (!deletion) return command(state, dispatch, view);
    if (!dispatch) return true;
    const staged = new Staged(state);
    staged.apply(deletion);
    staged.run(command);
    dispatch(staged.tr.scrollIntoView());
    return true;
  };
}

/**
 * Give the link that begins at `pos` a number of its own, when the text
 * before `pos` is not part of it: a link cut in two (by Enter, by a pasted
 * tab) is two links from then on, as in Lexical, and joining the halves
 * again does not make them one.
 */
export function separateLinkAt(tr: Transaction, pos: number): void {
  const $pos = tr.doc.resolve(pos);
  const parent = $pos.parent;
  const index = $pos.index();
  if ($pos.textOffset !== 0 || index >= parent.childCount) return;
  const link = M["link"].isInSet(parent.child(index).marks);
  if (!link) return;
  let end = pos;
  for (
    let at = index;
    at < parent.childCount && link.isInSet(parent.child(at).marks);
    at++
  )
    end += parent.child(at).nodeSize;
  tr.addMark(pos, end, M["link"].create({ ...link.attrs, id: freshLinkId() }));
}

/**
 * The transaction that types `text` over `from`..`to`.
 *
 * It takes the format the caret carries; over a selection, the format of the
 * first text selected. In a code block it has no format. A selection that
 * runs into another block is deleted as Lexical deletes it first.
 */
export function typeTextTransaction(
  state: EditorState,
  text: string,
  from: number,
  to: number,
): Transaction {
  const whole = from === state.selection.from && to === state.selection.to;
  if (whole)
    ({ from, to } = {
      from: textEnds(state).$from.pos,
      to: textEnds(state).$to.pos,
    });
  const $from = state.doc.resolve(from);
  const $to = state.doc.resolve(to);
  let marks: readonly Mark[];
  if ($from.parent.type.spec.code) {
    marks = [];
  } else if (state.storedMarks) {
    marks = state.storedMarks;
  } else if (from === to) {
    marks = $from.marks();
  } else if ($from.textOffset === 0 && $from.nodeAfter?.isText) {
    // A link takes the typed text only when the selection ends inside it too.
    const across = $from.marksAcross($to) ?? [];
    marks = $from.nodeAfter.marks.filter(
      (mark) => mark.type !== M["link"] || mark.isInSet(across),
    );
  } else {
    marks = $from.marksAcross($to) ?? [];
  }
  const tr = (whole ? deleteAcrossBlocks(state) : null) ?? state.tr;
  const end = tr.docChanged ? from : to;
  tr.setStoredMarks(marks.filter(notBreakForm));
  tr.insertText(text, from, end);
  return tr;
}

// ---------------------------------------------------------------------------
// Roleplay delimiters
// ---------------------------------------------------------------------------

function marksAtSelection(state: EditorState): readonly Mark[] {
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return [];
  return state.storedMarks ?? $from.marks();
}

/**
 * `APPLY_DELIMITER_COMMAND`. The delimiters are literal text, not formatting,
 * so they are saved as the plain markers the template reads; the strings come
 * from the transforms the source text box uses (`lib/chat/text-transforms`).
 *  - `wrap`: toggle `open`…`close` around the selection, or insert the pair
 *    with the caret between.
 *  - `linePrefix`: toggle a marker at the start of the caret's block.
 *  - `tagPrefix`: insert `open` and `close` at the start of the block, the
 *    caret between.
 */
export function applyDelimiter(delimiter: TemplateDelimiter): Command {
  return (state, dispatch) => {
    const { from, to, $from } = state.selection;

    if (delimiter.kind === "wrap") {
      const { prefix, suffix } = delimiterToPrefixSuffix(delimiter);
      const selected = state.doc.textBetween(from, to, "\n\n");
      const { value, cursor } = toggleWrap(
        { value: selected, start: 0, end: selected.length },
        prefix,
        suffix,
      );
      if (dispatch) {
        const tr = state.tr;
        const inCode = $from.parent.type === N["code_block"];
        const content = inCode
          ? value === ""
            ? []
            : [editorSchema.text(value)]
          : inlineOfText(value, marksAtSelection(state));
        tr.replaceWith(from, to, content);
        const end = tr.mapping.map(to);
        const fromEnd = value.length - cursor;
        tr.setSelection(
          TextSelection.create(tr.doc, fromEnd > 0 ? end - fromEnd : end),
        );
        dispatch(tr.scrollIntoView());
      }
      return true;
    }

    // A line prefix or a tag styles the whole line, so it works on the caret's
    // block, whose content becomes the transformed plain text. Not in code.
    const block = $from.parent;
    if (
      $from.depth !== 1 ||
      !block.isTextblock ||
      block.type === N["code_block"]
    )
      return false;
    const text = blockText(block);
    const result =
      delimiter.kind === "linePrefix"
        ? toggleLinePrefix(
            { value: text, start: 0, end: text.length },
            delimiter.marker,
          )
        : insertTagPrefix(
            { value: text, start: 0, end: 0 },
            delimiter.open,
            delimiter.close,
          );
    if (dispatch) {
      const start = $from.start();
      const tr = state.tr.replaceWith(
        start,
        start + block.content.size,
        inlineOfText(result.value),
      );
      tr.setSelection(
        TextSelection.create(
          tr.doc,
          start + Math.min(result.cursor, result.value.length),
        ),
      );
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

// ---------------------------------------------------------------------------
// Whole-document insertions
// ---------------------------------------------------------------------------

/**
 * Put `text` in a paragraph of its own at the top, an empty paragraph after
 * it (`ExternalControlPlugin`'s `prependText`).
 */
export function prependParagraph(text: string): Command {
  return (state, dispatch) => {
    if (dispatch) {
      dispatch(
        state.tr.insert(0, [
          N["paragraph"].create(null, inlineOfText(text)),
          N["paragraph"].create(),
        ]),
      );
    }
    return true;
  };
}

/** Insert literal text at the selection, in the format typing there would have. */
export function insertText(text: string): Command {
  return (state, dispatch) => {
    if (dispatch) dispatch(state.tr.insertText(text).scrollIntoView());
    return true;
  };
}
