/**
 * Markdown typed into the editor becomes what it means: `# ` a heading, `- `
 * a list, `**bold**` bold. The port of Lexical's `registerMarkdownShortcuts`
 * (`@lexical/markdown`, `MarkdownShortcuts.ts`) as React mounts it, over the
 * editor's own transformer set (`composerTransformers`,
 * `lib/editor/lexical/markdown-bridge.ts`).
 *
 * It is a port rule for rule, not a set of patterns of its own, because what
 * a shortcut leaves in the document is what is saved: the action pin
 * (`pin/lexical-actions.spec.ts`) types the same characters into this editor
 * and into React's and asks for the same Markdown.
 *
 * Lexical looks at the run of text the caret is in (one text node: text of
 * one format, inside one link or none), after the character has gone in:
 *
 *  1. a block marker at the start of a block that stands directly in the
 *     document, on the space that ends it (or on Enter, for text that is
 *     nothing but the marker and for a code fence);
 *  2. a document reference or a link, on its closing `)`;
 *  3. a pair of format marks, on the closing one.
 *
 * There is no rule for a single `*`: React leaves `ITALIC_STAR` out, because
 * `*narration*` is roleplay markup and must stay literal text.
 *
 * Known difference, declared in the action pin: in a table cell React makes a
 * heading, quote, list or code block inside the cell, which the saved
 * Markdown cannot hold; a cell here holds paragraphs, so the marker stays
 * text.
 */

import { InputRule, inputRules } from "prosemirror-inputrules";
import type {
  Fragment,
  Mark,
  MarkType,
  Node as PMNode,
} from "prosemirror-model";
import {
  Plugin,
  TextSelection,
  type Command,
  type Transaction,
} from "prosemirror-state";

import {
  DOC_REFERENCE_PATTERN_SOURCE,
  unescapeDocReferenceDisplay,
} from "@/lib/chat/parse-doc-references";
import { MarkdownCodec } from "@/lib/editor/markdown-codec";

import { blockText, typeTextTransaction } from "./commands";
import { SHORTCUT, TYPED } from "./history-groups";
import {
  contentStart,
  indentItem,
  readList,
  retypeNestedItem,
  writeList,
  type ModelItem,
} from "./list-model";
import { editorSchema, freshLinkId } from "./schema";
import { inlineFromCodec } from "./tree";

const { nodes: N, marks: M } = editorSchema;

// ---------------------------------------------------------------------------
// The run of text the caret is in
// ---------------------------------------------------------------------------

/** Lexical's anchor text node, in this document. */
interface Anchor {
  /** The caret. */
  caret: number;
  /** The text node the caret is in or at the end of. */
  node: PMNode;
  /** Its whole text. */
  text: string;
  /** Where it starts in the document. */
  start: number;
  /** The caret's offset into it. */
  offset: number;
  /** Its index among its block's children. */
  index: number;
  /** Its block, and the block's depth. */
  block: PMNode;
  depth: number;
}

/**
 * The text node a typed character went into, when a shortcut may run there:
 * not in a code block, and not in text formatted as code
 * (`canContainTransformableMarkdown`).
 */
function anchorAt(doc: PMNode, caret: number): Anchor | null {
  const $caret = doc.resolve(caret);
  const block = $caret.parent;
  if (!block.isTextblock || block.type === N["code_block"]) return null;
  const inside = $caret.textOffset > 0;
  const index = inside ? $caret.index() : $caret.index() - 1;
  if (index < 0) return null;
  const node = block.child(index);
  if (!node.isText || M["code"].isInSet(node.marks)) return null;
  const offset = inside ? $caret.textOffset : node.nodeSize;
  return {
    caret,
    node,
    text: node.text ?? "",
    start: caret - offset,
    offset,
    index,
    block,
    depth: $caret.depth,
  };
}

function linkOf(node: PMNode): Mark | null {
  return node.marks.find((mark) => mark.type === M["link"]) ?? null;
}

// ---------------------------------------------------------------------------
// Block markers
// ---------------------------------------------------------------------------

/** What a block rule is handed: the block, and what is left of it after the marker. */
interface BlockContext {
  tr: Transaction;
  block: PMNode;
  /** The position before the block. */
  pos: number;
  /** The block's content after the marker. */
  rest: Fragment;
}

interface BlockRule {
  regExp: RegExp;
  /** Rebuild the block; returns where the caret goes, or null when the rule declines. */
  replace(context: BlockContext, match: RegExpMatchArray): number | null;
}

/** Lexical's `getIndent`: a tab, or four spaces, to a level. */
function indentOf(whitespace: string): number {
  const tabs = whitespace.match(/\t/g);
  const spaces = whitespace.match(/ /g);
  return (
    (tabs ? tabs.length : 0) + (spaces ? Math.floor(spaces.length / 4) : 0)
  );
}

function isListOf(node: PMNode | null, listType: string): node is PMNode {
  return (
    !!node && node.type === N["list"] && node.attrs["listType"] === listType
  );
}

/**
 * Lexical's `listReplace` for a typed marker. The block becomes an item: the
 * first of a list of its type right after it, else the last of the list
 * right before it (of its type, or of any type when the marker was
 * indented), else a new list. An indented marker then nests the item that
 * many levels. A typed bullet becomes the bullet of the list the item ends
 * in. Not in a heading or a quote.
 */
function listRule(
  regExp: RegExp,
  listType: "bullet" | "number" | "check",
): BlockRule {
  return {
    regExp,
    replace({ tr, block, pos, rest }, match) {
      if (block.type === N["heading"] || block.type === N["quote"]) return null;
      const index = tr.doc.resolve(pos).index();
      const previous = index > 0 ? tr.doc.child(index - 1) : null;
      const next =
        index < tr.doc.childCount - 1 ? tr.doc.child(index + 1) : null;
      const item = N["list_item"].create(
        { checked: listType === "check" ? /^x$/i.test(match[3] || "") : null },
        rest,
      );
      const firstChar = match[0].trim()[0];
      const marker =
        listType !== "number" && /^[-*+]$/.test(firstChar) ? firstChar : null;
      const indent = indentOf(match[1]);
      const typedStart = listType === "number" ? Number(match[2]) : 1;
      const end = pos + block.nodeSize;

      let listPos: number;
      let last: boolean;
      if (isListOf(next, listType)) {
        tr.delete(pos, end);
        tr.insert(pos + 1, item);
        // The item is now the first, so a typed number is where the list starts.
        if (listType === "number" && indent === 0)
          tr.setNodeMarkup(pos, null, { ...next.attrs, start: typedStart });
        listPos = pos;
        last = false;
      } else if (
        previous &&
        previous.type === N["list"] &&
        (previous.attrs["listType"] === listType || indent > 0)
      ) {
        tr.delete(pos, end);
        tr.insert(pos - 1, item);
        listPos = pos - previous.nodeSize;
        last = true;
      } else {
        tr.replaceWith(
          pos,
          end,
          N["list"].create({ listType, start: typedStart, marker: null }, item),
        );
        listPos = pos;
        last = true;
      }

      const list = tr.doc.nodeAt(listPos) as PMNode;
      const model = readList(list, listPos);
      const placed: ModelItem =
        model.children[last ? model.children.length - 1 : 0];
      for (let level = 0; level < indent; level++) indentItem(placed);
      if (indent > 0) retypeNestedItem(placed, listType, typedStart);
      if (marker)
        placed.parent.attrs = {
          ...placed.parent.attrs,
          marker: marker === "-" ? null : marker,
        };
      tr.replaceWith(listPos, listPos + list.nodeSize, writeList(model));
      return contentStart(model, listPos, placed);
    },
  };
}

/** A block of another type with the same content (`createBlockNode`). Not in a quote, but for a quote. */
function blockRule(
  regExp: RegExp,
  build: (match: RegExpMatchArray, rest: Fragment) => PMNode | null,
): BlockRule {
  return {
    regExp,
    replace({ tr, block, pos, rest }, match) {
      const made = build(match, rest);
      if (!made) return null;
      if (block.type === N["quote"] && made.type !== N["quote"]) return null;
      tr.replaceWith(pos, pos + block.nodeSize, made);
      return pos + 1;
    },
  };
}

// The transformers of `composerTransformers`, in its order, with Lexical's patterns.
const HEADING = blockRule(/^(#{1,6})\s/, (match, rest) =>
  N["heading"].create({ tag: `h${match[1].length}` }, rest),
);
// `>` alone is not a quote while typing: it waits for its space.
const QUOTE = blockRule(/^>(\s|$)/, (match, rest) =>
  match[0] === ">" ? null : N["quote"].create(null, rest),
);
const CHECK_LIST = listRule(/^(\s*)(?:[-*+]\s)?\s?(\[(\s|x)?\])\s/i, "check");
const UNORDERED_LIST = listRule(/^(\s*)[-*+]\s/, "bullet");
const ORDERED_LIST = listRule(/^(\s*)(\d{1,})\.\s/, "number");
const CODE = blockRule(/^([ \t]*`{3,})([\w-]+)?[ \t]?/, (match, rest) => {
  const text = blockText(N["paragraph"].create(null, rest));
  return N["code_block"].create(
    { language: match[2] ?? null },
    text === "" ? null : editorSchema.text(text),
  );
});

const ELEMENT_RULES: readonly BlockRule[] = [
  HEADING,
  QUOTE,
  CHECK_LIST,
  UNORDERED_LIST,
  ORDERED_LIST,
];

/**
 * `runElementTransformers` and `runMultilineElementTransformers`: the caret's
 * run is the first thing in a block that stands directly in the document, and
 * the text up to the caret is exactly a marker.
 */
function blockShortcut(
  tr: Transaction,
  anchor: Anchor,
  onEnter: boolean,
): boolean {
  if (anchor.depth !== 1 || anchor.index !== 0) return false;
  const { text, offset } = anchor;
  if (!onEnter && text[offset - 1] !== " ") return false;
  // Typing tries the one-line blocks first; Enter tries the code fence first.
  const rules = onEnter ? [CODE, ...ELEMENT_RULES] : [...ELEMENT_RULES, CODE];
  for (const rule of rules) {
    const match = text.match(rule.regExp);
    if (!match) continue;
    const expected = onEnter || match[0].endsWith(" ") ? offset : offset - 1;
    if (match[0].length !== expected) continue;
    const pos = anchor.start - 1;
    const rest = anchor.block.content.cut(offset);
    const caret = rule.replace({ tr, block: anchor.block, pos, rest }, match);
    if (caret === null) continue;
    tr.setSelection(TextSelection.create(tr.doc, caret));
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Document references and links
// ---------------------------------------------------------------------------

const DOC_REFERENCE_AT_END = new RegExp(`${DOC_REFERENCE_PATTERN_SOURCE}$`);

let codec: MarkdownCodec | null = null;

/**
 * `runTextMatchTransformers`, on a typed `)`. Returns whether the character
 * was claimed: a rule that matches claims it even when it then leaves the
 * text as typed, and the format rules are not tried.
 */
function textMatchShortcut(
  tr: Transaction,
  anchor: Anchor,
): "changed" | "claimed" | "none" {
  const upToCaret = anchor.text.slice(0, anchor.offset);
  if (upToCaret[upToCaret.length - 1] !== ")") return "none";
  const link = linkOf(anchor.node);

  const reference = upToCaret.match(DOC_REFERENCE_AT_END);
  if (reference) {
    const chip = N["doc_ref"].create(
      {
        uri: reference[2],
        displayName: unescapeDocReferenceDisplay(reference[1]),
        mountPointId: "",
        path: "",
      },
      null,
      link ? [link] : [],
    );
    const from = anchor.start + (reference.index ?? 0);
    tr.replaceWith(from, anchor.caret, chip);
    tr.setSelection(TextSelection.create(tr.doc, from + chip.nodeSize));
    // What is typed next has the format the reference was typed in.
    tr.setStoredMarks(anchor.node.marks);
    return "changed";
  }

  codec ??= new MarkdownCodec();
  const made = codec.typedLink(upToCaret);
  if (made === null) return "none";
  // Inside a link already: the text stays as typed.
  if (link) return "claimed";
  const format = anchor.node.marks;
  const nodes = inlineFromCodec(made, freshLinkId()).map((node) =>
    node.mark(node.marks.reduce((set, mark) => mark.addToSet(set), format)),
  );
  // Declined by Lexical (an escaped bracket): the text stays as typed too. A
  // link with no text is not that: Lexical makes it and it is gone at once,
  // and the characters typed for it with it.
  if (
    nodes.map((node) => node.textContent).join("") === upToCaret &&
    !made.some((node) => node.type === "link")
  ) {
    return "claimed";
  }
  tr.replaceWith(anchor.start, anchor.caret, nodes);
  // The caret follows the link (Lexical selects the start of what comes next).
  const size = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  tr.setSelection(TextSelection.create(tr.doc, anchor.start + size));
  tr.setStoredMarks(format);
  return "changed";
}

// ---------------------------------------------------------------------------
// Format marks
// ---------------------------------------------------------------------------

interface FormatRule {
  tag: string;
  mark: MarkType;
  /** False when the marks must not sit inside a word (`_` and `__`). */
  intraword?: false;
}

/** The text formats of `composerTransformers`, by the character that closes them. */
const FORMAT_RULES: Readonly<Record<string, readonly FormatRule[]>> = {
  "*": [{ tag: "**", mark: M["bold"] }],
  _: [
    { tag: "__", mark: M["bold"], intraword: false },
    { tag: "_", mark: M["italic"], intraword: false },
  ],
  "~": [{ tag: "~~", mark: M["strikethrough"] }],
  "`": [{ tag: "`", mark: M["code"] }],
  "=": [{ tag: "==", mark: M["highlight"] }],
};

const WHITESPACE = /[\p{Zs}\t\n\v\f\r]/u;
const PUNCTUATION = /[\0\p{P}\p{S}]/u;

/** Lexical's `isPunctuationOrSpace`. */
function isPunctuationOrSpace(character: string): boolean {
  return WHITESPACE.test(character) || PUNCTUATION.test(character);
}

function characterAt(text: string, index: number): string | undefined {
  const code = text.codePointAt(index);
  return code === undefined ? undefined : String.fromCodePoint(code);
}

function characterBefore(text: string, index: number): string | undefined {
  const pair = characterAt(text, index - 2);
  return pair !== undefined && pair.length === 2 ? pair : text[index - 1];
}

/** `getOpenTagStartIndex`: the last `tag` before `maxIndex` that no space follows, or -1. */
function openTagStart(text: string, maxIndex: number, tag: string): number {
  for (let index = maxIndex; index >= tag.length; index--) {
    const start = index - tag.length;
    if (text.startsWith(tag, start) && text[start + tag.length] !== " ")
      return start;
  }
  return -1;
}

/**
 * `$runTextFormatTransformers`, on a typed closing mark. The opening mark is
 * looked for back through the caret's run and then through the text runs
 * before it in the same line (and the same link), skipping code. The marks
 * are deleted and everything between them takes the format; what is typed
 * next does not.
 */
function textFormatShortcut(
  tr: Transaction,
  anchor: Anchor,
): "joined" | "alone" | false {
  const { text, offset, block, index } = anchor;
  const closeEnd = offset - 1;
  const closeChar = text[closeEnd];
  const rules = FORMAT_RULES[closeChar];
  if (!rules) return false;
  const anchorLink = linkOf(anchor.node);
  const anchorStart = anchor.start;

  for (const rule of rules) {
    const { tag, mark } = rule;
    const closeStart = closeEnd - tag.length + 1;
    if (tag.length > 1 && !text.startsWith(tag, closeStart)) continue;
    if (text[closeStart - 1] === " ") continue;
    const after = characterAt(text, closeEnd + 1);
    if (rule.intraword === false && after && !isPunctuationOrSpace(after))
      continue;

    let openText = text;
    let openPos = anchor.start;
    let open = openTagStart(text, closeStart, tag);
    let siblingPos = anchor.start;
    for (let at = index - 1; open < 0 && at >= 0; at--) {
      const sibling = block.child(at);
      siblingPos -= sibling.nodeSize;
      const siblingLink = linkOf(sibling);
      if (anchorLink) {
        // Inside a link, the line is the link's own content.
        if (!siblingLink || !siblingLink.eq(anchorLink)) break;
      } else if (siblingLink) {
        // A link before the caret is one node to step over.
        continue;
      }
      if (sibling.type === N["line_break"]) break;
      if (!sibling.isText || M["code"].isInSet(sibling.marks)) continue;
      openText = sibling.text ?? "";
      openPos = siblingPos;
      open = openTagStart(openText, openText.length, tag);
    }
    if (open < 0) continue;
    const sameNode = openPos === anchor.start;
    if (sameNode && open + tag.length === closeStart) continue;
    if (open > 0 && openText[open - 1] === closeChar) continue;
    const before = characterBefore(openText, open);
    if (rule.intraword === false && before && !isPunctuationOrSpace(before))
      continue;
    // Not from inside a code span that has been opened and not closed.
    if (
      mark !== M["code"] &&
      (openText.slice(0, open).split("`").length - 1) % 2 !== 0
    )
      continue;

    const typedWith = anchor.node.marks;
    const from = openPos + open;
    const to = anchor.start + closeStart - tag.length;
    // The closing marks go last: the history joins what is typed next to this
    // step only where it touches the step's last change, which is at the caret.
    tr.delete(from, from + tag.length);
    tr.delete(to, to + tag.length);
    if (to > from) tr.addMark(from, to, mark.create());
    tr.setSelection(TextSelection.create(tr.doc, to));
    // What is typed next has the format the closing mark was typed in (and
    // its link, inside one), whatever the text between the marks has.
    tr.setStoredMarks(typedWith);
    // Lexical's history takes the shortcut for one more typed character, and
    // joins what is typed next to it, when it leaves the caret after a new
    // piece of text one character long: one character between the marks,
    // which were typed in one piece of text with something before them.
    return openPos === anchorStart && open > 0 && to - from === 1
      ? "joined"
      : "alone";
  }
  return false;
}

// ---------------------------------------------------------------------------
// The plugin and the Enter command
// ---------------------------------------------------------------------------

/** Run the shortcuts for a character just typed, the caret after it. */
function shortcutAfterTyping(
  tr: Transaction,
  caret: number,
): "block" | "inline" | "format" | null {
  const anchor = anchorAt(tr.doc, caret);
  if (!anchor) return null;
  if (blockShortcut(tr, anchor, false)) {
    // What is typed next has the format the marker was typed in.
    if (!tr.selection.$from.parent.type.spec.code) {
      tr.setStoredMarks(
        anchor.node.marks.filter((mark) => mark.type !== M["link"]),
      );
    }
    return "block";
  }
  const matched = textMatchShortcut(tr, anchor);
  if (matched !== "none") return matched === "changed" ? "inline" : null;
  const formatted = textFormatShortcut(tr, anchor);
  return formatted === false
    ? null
    : formatted === "joined"
      ? "format"
      : "inline";
}

/**
 * The Markdown shortcuts, as one plugin.
 *
 * Every typed character goes in through its one rule (`typeTextTransaction`),
 * marked as typing. Lexical's shortcuts then run over the result in a
 * transaction of their own, dispatched after it, which begins a step in the
 * history, as it does in Lexical: undo takes the shortcut back and leaves
 * what was typed, marks and all, and the next undo takes the typing. What is
 * typed after a shortcut begins a new step, but for one kind of format
 * shortcut (`textFormatShortcut`), whose step it joins. Backspace does not undo a shortcut, as it does not in React.
 */
export function markdownInputRules(): Plugin {
  const typed = new InputRule(
    /[\s\S]$/,
    (state, match, start, end) => {
      // More than one character at once (an astral character, a composed word)
      // is not typing as Lexical's shortcuts mean it.
      if (start > end) return null;
      // At the end of a composition the character is already in the document.
      // (A one-character selection of that same character looks the same from
      // here, and is typing: at the end of a composition the selection is a caret.)
      const composed =
        state.selection.empty &&
        start + match[0].length === end &&
        state.doc.textBetween(start, end) === match[0];
      const tr = composed
        ? state.tr
        : typeTextTransaction(state, match[0], start, end);
      // A character that replaces a selection is typing to the shortcuts and a
      // step of its own to the history.
      return tr.setMeta(TYPED, state.selection.empty ? true : "over");
      // In a code block too: text typed there is typing to the history like any other.
    },
    { inCode: true },
  );
  // Whether the last transaction was a typed character that left a caret,
  // and how many have been, so the view below runs the shortcuts once for each.
  interface Typed {
    count: number;
    pending: boolean;
  }
  const plugin: Plugin<Typed> = new Plugin<Typed>({
    // The rule's handlers, with this plugin's own state in place of the rule plugin's.
    props: inputRules({ rules: [typed] }).spec
      .props as unknown as Plugin<Typed>["props"],
    state: {
      init: () => ({ count: 0, pending: false }),
      apply: (tr, value, _old, state) => {
        if (tr.getMeta(TYPED))
          return { count: value.count + 1, pending: state.selection.empty };
        return value.pending && (tr.docChanged || tr.selectionSet)
          ? { count: value.count, pending: false }
          : value;
      },
    },
    view: () => {
      let seen = 0;
      return {
        update: (view) => {
          const { count, pending } = plugin.getState(view.state) as Typed;
          if (count === seen) return;
          seen = count;
          if (!pending) return;
          const tr = view.state.tr;
          const made = shortcutAfterTyping(tr, view.state.selection.from);
          if (made !== null) view.dispatch(tr.setMeta(SHORTCUT, made));
        },
      };
    },
  });
  return plugin;
}

/**
 * Enter at the end of text that is nothing but a block marker makes the
 * block (`registerMarkdownShortcuts`'s Enter handler): a code fence with its
 * language, which has no space to end it, and a marker that came in by a
 * paste. It runs ahead of every other meaning of Enter.
 */
export const shortcutOnEnter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty) return false;
  const anchor = anchorAt(state.doc, $from.pos);
  if (!anchor || anchor.offset !== anchor.text.length) return false;
  const tr = state.tr;
  if (!blockShortcut(tr, anchor, true)) return false;
  if (dispatch) dispatch(tr.scrollIntoView());
  return true;
};
