/**
 * The ProseMirror schema of the Quilltap editor.
 *
 * It mirrors, node for node, the tree today's Lexical editor builds from
 * Markdown (`COMPOSER_NODES`, `components/chat/lexical/nodes.ts`), because
 * that tree is what the Markdown written to a user's files is exported from:
 * `tree.ts` maps one onto the other with nothing lost, and the export itself
 * stays the code React saves with (`@/lib/editor/markdown-codec`).
 *
 * So the shapes here are Lexical's, not CommonMark's:
 *  - every source line is its own block, and a blank line is an empty
 *    paragraph;
 *  - a quote holds inline content, its lines separated by line breaks;
 *  - a list holds items, and a nested list sits in an item of its own
 *    (`list_nest`) after the item it belongs under, never inside that item;
 *  - a table cell holds paragraphs.
 *
 * The DOM each node draws is the DOM Lexical draws under `composerTheme`
 * (`components/chat/lexical/theme.ts`), class for class, so the shared sheets
 * and every theme style this editor as they style React's.
 */

import {
  Schema,
  type DOMOutputSpec,
  type MarkSpec,
  type Node as PMNode,
  type NodeSpec,
} from "prosemirror-model";

import { formatDocReference } from "@/lib/chat/parse-doc-references";
import { drawnLinkAddress } from "@/lib/editor/link-address";

/** Lexical's `TableCellHeaderStates`. */
export const CELL_NO_STATUS = 0;
export const CELL_HEADER_ROW = 1;

// ---------------------------------------------------------------------------
// What each attribute may hold
// ---------------------------------------------------------------------------

export const HEADING_TAGS: readonly string[] = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
];
export const LIST_TYPES: readonly string[] = ["bullet", "number", "check"];
const LIST_MARKERS: readonly string[] = ["-", "*", "+"];

type Check = (value: unknown) => boolean;

const isString: Check = (value) => typeof value === "string";
const isStringOrNull: Check = (value) =>
  value === null || typeof value === "string";
const isCount: Check = (value) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const oneOf =
  (allowed: readonly unknown[]): Check =>
  (value) =>
    allowed.includes(value);
/** A Markdown hard line break as written: two spaces or more, or a backslash. */
const isHardBreak: Check = (value) =>
  typeof value === "string" && /^(?: {2,}|\\)$/.test(value);

/**
 * The values each attribute of each node and mark may hold. An attribute read
 * from outside the editor (a paste) is held to this before it is kept
 * (`attrsAllowed`), and so is every node the editor makes (`Node.check`).
 */
const ALLOWED: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
  paragraph: { indent: isCount },
  heading: { tag: oneOf(HEADING_TAGS), indent: isCount },
  quote: { indent: isCount },
  code_block: {
    language: (value) =>
      value === null || (typeof value === "string" && !/\s/.test(value)),
    fence: (value) =>
      value === null ||
      (typeof value === "string" && /^(?:`{3,}|~{3,})$/.test(value)),
    meta: (value) =>
      value === null || (typeof value === "string" && !/[\r\n]/.test(value)),
    indent: isCount,
  },
  list: {
    listType: oneOf(LIST_TYPES),
    start: isCount,
    marker: oneOf([null, ...LIST_MARKERS]),
  },
  list_item: { checked: oneOf([null, true, false]) },
  table_cell: { headerState: oneOf([0, 1, 2, 3]) },
  line_break: { hard: (value) => value === null || isHardBreak(value) },
  doc_ref: {
    uri: isString,
    displayName: isString,
    mountPointId: isString,
    path: isString,
  },
  link: {
    url: isString,
    title: isStringOrNull,
    rel: isStringOrNull,
    target: isStringOrNull,
    id: isCount,
  },
  hard_break: { hard: isHardBreak },
};

/** `attrs` for the node or mark called `name`, less any value its attribute may not hold. */
export function attrsAllowed(
  name: string,
  attrs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const checks = ALLOWED[name] ?? {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (checks[key]?.(value)) out[key] = value;
  }
  return out;
}

/** An attribute's spec: its default, and the check `Node.check` and JSON loading run. */
function attr(
  owner: string,
  name: string,
  fallback: unknown,
): { default: unknown; validate: (value: unknown) => void } {
  const allowed = ALLOWED[owner][name];
  return {
    default: fallback,
    validate: (value) => {
      if (!allowed(value))
        throw new RangeError(`Invalid value for ${owner}.${name}`);
    },
  };
}

/**
 * A block lifted out of a nested list by a block button remembers how deep it
 * was (Lexical's element `indent`), so a list button puts it back there and
 * Backspace at its start takes a level off before it joins anything. It is
 * drawn as Lexical draws it and is never saved: Markdown has no such thing.
 */
function indentStyle(node: PMNode): Record<string, string> {
  const indent = node.attrs["indent"] as number;
  return indent > 0
    ? {
        style: `padding-inline-start: calc(${indent} * var(--lexical-indent-base-value, 40px))`,
      }
    : {};
}

const nodes: Record<string, NodeSpec> = {
  doc: { content: "block+" },

  paragraph: {
    group: "block",
    content: "inline*",
    attrs: { indent: attr("paragraph", "indent", 0) },
    parseDOM: [{ tag: "p" }],
    toDOM: (node) => [
      "p",
      { class: "qt-lexical-paragraph", ...indentStyle(node) },
      0,
    ],
  },

  heading: {
    group: "block",
    content: "inline*",
    attrs: {
      tag: attr("heading", "tag", "h1"),
      indent: attr("heading", "indent", 0),
    },
    defining: true,
    parseDOM: HEADING_TAGS.map((tag) => ({ tag, attrs: { tag } })),
    toDOM: (node) => {
      const tag = HEADING_TAGS.includes(node.attrs["tag"] as string)
        ? (node.attrs["tag"] as string)
        : "h1";
      return [tag, { class: `qt-lexical-${tag}`, ...indentStyle(node) }, 0];
    },
  },

  quote: {
    group: "block",
    content: "inline*",
    attrs: { indent: attr("quote", "indent", 0) },
    defining: true,
    parseDOM: [{ tag: "blockquote" }],
    toDOM: (node) => [
      "blockquote",
      { class: "qt-lexical-blockquote", ...indentStyle(node) },
      0,
    ],
  },

  code_block: {
    group: "block",
    content: "text*",
    // Text typed or loaded into a code block has no format. A block made a
    // code block by its button keeps the formats its text had, as Lexical's
    // code node keeps its children, so that making it a heading or a quote
    // again gives them back; they are never saved from here.
    marks: "_",
    code: true,
    defining: true,
    attrs: {
      /** The fence's language, or null. */
      language: attr("code_block", "language", null),
      /** The fence as written when it is not three backticks (Lexical's `mdCodeFence`). */
      fence: attr("code_block", "fence", null),
      /** The rest of the fence's info string (Lexical's `mdCodeMeta`). */
      meta: attr("code_block", "meta", null),
      indent: attr("code_block", "indent", 0),
    },
    parseDOM: [
      { tag: "pre", preserveWhitespace: "full" },
      // Ahead of the inline `code` format, which is drawn with the same tag.
      {
        tag: "code.qt-lexical-code-block",
        preserveWhitespace: "full",
        priority: 60,
        getAttrs: (dom) => ({ language: dom.getAttribute("data-language") }),
      },
    ],
    toDOM: (node) => {
      const language = node.attrs["language"] as string | null;
      return [
        "code",
        {
          class: "qt-lexical-code-block",
          spellcheck: "false",
          ...(language
            ? { "data-language": language, "data-highlight-language": language }
            : {}),
          ...indentStyle(node),
        },
        0,
      ];
    },
  },

  list: {
    group: "block",
    content: "(list_item | list_nest)+",
    attrs: {
      /** `bullet`, `number` or `check`. */
      listType: attr("list", "listType", "bullet"),
      /** The first number of a numbered list. */
      start: attr("list", "start", 1),
      /** The bullet as written when it is not `-` (Lexical's `mdListMarker`). */
      marker: attr("list", "marker", null),
    },
    parseDOM: [
      {
        tag: "ul.qt-lexical-checklist",
        attrs: { listType: "check" },
        priority: 60,
      },
      { tag: "ul", attrs: { listType: "bullet" } },
      {
        tag: "ol",
        getAttrs: (dom) => {
          const start = Number(dom.getAttribute("start") ?? "1");
          return {
            listType: "number",
            start: Number.isInteger(start) && start >= 0 ? start : 1,
          };
        },
      },
    ],
    toDOM: (node) => listDOM(node),
  },

  list_item: {
    content: "inline*",
    attrs: {
      /** `true` or `false` in a check list; null in any other. */
      checked: attr("list_item", "checked", null),
    },
    defining: true,
    parseDOM: [
      {
        tag: "li",
        getAttrs: (dom) => ({
          checked:
            dom.getAttribute("role") === "checkbox"
              ? dom.getAttribute("aria-checked") === "true"
              : null,
        }),
      },
    ],
    toDOM: (node) => {
      const checked = node.attrs["checked"] as boolean | null;
      if (checked === null) return ["li", { class: "qt-lexical-li" }, 0];
      return [
        "li",
        {
          class: `qt-lexical-li ${checked ? "qt-lexical-li-checked" : "qt-lexical-li-unchecked"}`,
          role: "checkbox",
          tabindex: "-1",
          "aria-checked": checked ? "true" : "false",
        },
        0,
      ];
    },
  },

  /** The item Lexical wraps a nested list in. It holds that list and nothing else. */
  list_nest: {
    content: "list",
    parseDOM: [{ tag: "li.qt-lexical-li-nested", priority: 60 }],
    toDOM: () => ["li", { class: "qt-lexical-li qt-lexical-li-nested" }, 0],
  },

  table: {
    group: "block",
    content: "table_row+",
    isolating: true,
    parseDOM: [{ tag: "table" }],
    toDOM: () => ["table", ["tbody", 0]],
  },

  table_row: {
    content: "table_cell+",
    parseDOM: [{ tag: "tr" }],
    toDOM: () => ["tr", 0],
  },

  table_cell: {
    content: "paragraph+",
    isolating: true,
    attrs: { headerState: attr("table_cell", "headerState", CELL_NO_STATUS) },
    parseDOM: [
      { tag: "td", attrs: { headerState: CELL_NO_STATUS } },
      { tag: "th", attrs: { headerState: CELL_HEADER_ROW } },
    ],
    toDOM: (node) => [
      (node.attrs["headerState"] as number) !== CELL_NO_STATUS ? "th" : "td",
      0,
    ],
  },

  text: { group: "inline" },

  line_break: {
    group: "inline",
    inline: true,
    selectable: false,
    linebreakReplacement: true,
    attrs: {
      /** The Markdown hard break it was written as (Lexical's `mdHardLineBreak`): spaces or a backslash, or null. */
      hard: attr("line_break", "hard", null),
    },
    leafText: () => "\n",
    parseDOM: [
      {
        tag: "br",
        getAttrs: (dom) =>
          attrsAllowed("line_break", {
            hard: dom.getAttribute("data-md-break"),
          }),
      },
    ],
    toDOM: (node) => {
      const hard = node.attrs["hard"] as string | null;
      return hard ? ["br", { "data-md-break": hard }] : ["br"];
    },
  },

  /**
   * A `#` document reference: `#[name](qtap://…)` in Markdown, a chip in the
   * editor (`DocumentReferenceNode`). The store id and path are known only to
   * a chip made from the menu; Markdown carries the address and the name.
   */
  doc_ref: {
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    draggable: false,
    // As plain text a chip is its Markdown, as React's node says of itself.
    leafText: (node) =>
      formatDocReference({
        uri: node.attrs["uri"] as string,
        displayName: node.attrs["displayName"] as string,
      }),
    attrs: {
      uri: attr("doc_ref", "uri", ""),
      displayName: attr("doc_ref", "displayName", ""),
      mountPointId: attr("doc_ref", "mountPointId", ""),
      path: attr("doc_ref", "path", ""),
    },
    parseDOM: [
      {
        tag: "span[data-doc-ref-uri]",
        getAttrs: (dom) => ({
          uri: dom.getAttribute("data-doc-ref-uri") ?? "",
          displayName: dom.getAttribute("data-doc-ref-name") ?? "",
          mountPointId: dom.getAttribute("data-doc-ref-mount") ?? "",
          path: dom.getAttribute("data-doc-ref-path") ?? "",
        }),
      },
    ],
    toDOM: (node) => docRefDOM(node),
  },
};

function listDOM(node: PMNode): DOMOutputSpec {
  const listType = node.attrs["listType"] as string;
  if (listType === "number") {
    const start = isCount(node.attrs["start"])
      ? (node.attrs["start"] as number)
      : 1;
    return [
      "ol",
      {
        class: "qt-lexical-ol",
        ...(start !== 1 ? { start: String(start) } : {}),
      },
      0,
    ];
  }
  return [
    "ul",
    {
      class:
        listType === "check"
          ? "qt-lexical-ul qt-lexical-checklist"
          : "qt-lexical-ul",
    },
    0,
  ];
}

function docRefDOM(node: PMNode): DOMOutputSpec {
  const name = node.attrs["displayName"] as string;
  return [
    "span",
    {
      class: "qt-doc-ref-chip",
      "data-doc-ref-uri": node.attrs["uri"] as string,
      "data-doc-ref-name": name,
      "data-doc-ref-mount": node.attrs["mountPointId"] as string,
      "data-doc-ref-path": node.attrs["path"] as string,
      title: node.attrs["uri"] as string,
      contenteditable: "false",
    },
    `#${name}`,
  ];
}

/** A format the theme gives no class: Lexical draws its bare tag. */
const bare = (tag: string): MarkSpec => ({
  parseDOM: [{ tag }],
  toDOM: () => [tag, 0],
});

/**
 * Lexical's text formats, in the order of their bits. The tag and class of
 * each are what Lexical's `TextNode` draws under `composerTheme`; a format the
 * theme gives no class draws a bare tag.
 */
const marks: Record<string, MarkSpec> = {
  bold: {
    parseDOM: [{ tag: "strong" }, { tag: "b" }],
    toDOM: () => ["strong", { class: "qt-lexical-bold" }, 0],
  },
  italic: {
    parseDOM: [{ tag: "em" }, { tag: "i" }],
    toDOM: () => ["em", { class: "qt-lexical-italic" }, 0],
  },
  strikethrough: {
    parseDOM: [
      { tag: "s" },
      { tag: "del" },
      { tag: "span.qt-lexical-strikethrough" },
    ],
    toDOM: () => ["span", { class: "qt-lexical-strikethrough" }, 0],
  },
  underline: {
    parseDOM: [{ tag: "u" }, { tag: "span.qt-lexical-underline" }],
    toDOM: () => ["span", { class: "qt-lexical-underline" }, 0],
  },
  code: {
    excludes: "",
    parseDOM: [{ tag: "code" }],
    toDOM: () => ["code", { class: "qt-lexical-code", spellcheck: "false" }, 0],
  },
  subscript: bare("sub"),
  superscript: bare("sup"),
  highlight: {
    parseDOM: [{ tag: "mark" }],
    toDOM: () => ["mark", 0],
  },
  /**
   * Lexical's `LinkNode`, an element there and a mark here. `id` tells two
   * links apart that sit side by side with the same address, which a mark
   * would otherwise fuse into one; it is never written anywhere.
   */
  link: {
    attrs: {
      url: attr("link", "url", ""),
      title: attr("link", "title", null),
      rel: attr("link", "rel", null),
      target: attr("link", "target", null),
      id: attr("link", "id", 0),
    },
    inclusive: false,
    parseDOM: [
      {
        tag: "a[href]",
        getAttrs: (dom) => ({
          url: dom.getAttribute("href") ?? "",
          title: dom.getAttribute("title"),
          rel: null,
          target: null,
          id: freshLinkId(),
        }),
      },
    ],
    toDOM: (mark) => {
      const title = mark.attrs["title"];
      const url = mark.attrs["url"];
      return [
        "a",
        {
          class: "qt-lexical-link",
          // Drawn as Lexical draws it; the Markdown keeps the address as written.
          href: drawnLinkAddress(typeof url === "string" ? url : ""),
          ...(typeof title === "string" && title ? { title } : {}),
        },
        0,
      ];
    },
  },
  /**
   * On a newline of a code block only: the Markdown hard break that line
   * break was before a block button made its block a code block, kept so
   * that it is one again when the block is made something else.
   */
  hard_break: {
    attrs: { hard: attr("hard_break", "hard", "  ") },
    inclusive: false,
    parseDOM: [
      {
        tag: "span[data-md-code-break]",
        getAttrs: (dom) => {
          const allowed = attrsAllowed("hard_break", {
            hard: dom.getAttribute("data-md-code-break"),
          });
          return "hard" in allowed ? allowed : false;
        },
      },
    ],
    toDOM: (mark) => [
      "span",
      { "data-md-code-break": mark.attrs["hard"] as string },
      0,
    ],
  },
};

let lastLinkId = 1_000_000;

/**
 * A number for a link made after the document was loaded (typed, pasted),
 * above every number the load gives out.
 */
export function freshLinkId(): number {
  lastLinkId += 1;
  return lastLinkId;
}

export const editorSchema = new Schema({ nodes, marks });

/** Lexical's format bit of each mark (`TEXT_TYPE_TO_FORMAT`). */
export const FORMAT_BITS: ReadonlyArray<readonly [name: string, bit: number]> =
  [
    ["bold", 1],
    ["italic", 2],
    ["strikethrough", 4],
    ["underline", 8],
    ["code", 16],
    ["subscript", 32],
    ["superscript", 64],
    ["highlight", 128],
  ];
