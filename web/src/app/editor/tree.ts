/**
 * The map between the editor's ProseMirror document and the Lexical tree the
 * Markdown codec reads and writes (`@/lib/editor/markdown-codec`).
 *
 * `docFromTree` and `treeFromDoc` are inverses over every tree the codec's
 * import builds: a document loaded and saved with nothing typed hands the
 * export the tree the import made, so it writes what React writes. The pin
 * (`pin/lexical-pin.spec.ts`) holds that over the whole corpus.
 *
 * What the map does not carry, because the export never reads it: a
 * paragraph's remembered text format, an element's direction, alignment and
 * indent, a text node's style, mode and detail, and the item numbers of a
 * list, which are rebuilt here from the list's start.
 */

import type { Mark, Node as PMNode } from "prosemirror-model";

import type {
  CodecElement,
  CodecNode,
  CodecTree,
} from "@/lib/editor/markdown-codec";

import { CELL_NO_STATUS, editorSchema, FORMAT_BITS } from "./schema";

const { nodes: N, marks: M } = editorSchema;

// ---------------------------------------------------------------------------
// Lexical tree → ProseMirror document
// ---------------------------------------------------------------------------

interface LinkCounter {
  next: number;
}

function isElement(node: CodecNode): node is CodecElement {
  return Array.isArray((node as CodecElement).children);
}

function state(node: CodecNode): Record<string, unknown> {
  const bag = node["$"];
  return bag && typeof bag === "object" ? (bag as Record<string, unknown>) : {};
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function marksOfFormat(format: unknown): Mark[] {
  const bits = typeof format === "number" ? format : 0;
  const out: Mark[] = [];
  for (const [name, bit] of FORMAT_BITS) {
    if (bits & bit) out.push(M[name].create());
  }
  return out;
}

function plainText(node: CodecNode): string {
  if (node.type === "linebreak") return "\n";
  if (typeof node["text"] === "string") return node["text"];
  if (isElement(node)) return node.children.map(plainText).join("");
  return "";
}

function inlineFromTree(
  children: readonly CodecNode[],
  counter: LinkCounter,
  link: Mark | null,
): PMNode[] {
  const out: PMNode[] = [];
  for (const child of children) {
    switch (child.type) {
      case "linebreak":
        out.push(
          N["line_break"].create(
            { hard: stringOrNull(state(child)["mdHardLineBreak"]) },
            null,
            link ? [link] : [],
          ),
        );
        break;
      case "link":
      case "autolink": {
        const mark = M["link"].create({
          url: typeof child["url"] === "string" ? child["url"] : "",
          title: stringOrNull(child["title"]),
          rel: stringOrNull(child["rel"]),
          target: stringOrNull(child["target"]),
          id: ++counter.next,
        });
        out.push(
          ...inlineFromTree(
            isElement(child) ? child.children : [],
            counter,
            mark,
          ),
        );
        break;
      }
      case "doc-ref":
        out.push(
          N["doc_ref"].create(
            {
              uri: String(child["uri"] ?? ""),
              displayName: String(child["displayName"] ?? ""),
              mountPointId: String(child["mountPointId"] ?? ""),
              path: String(child["path"] ?? ""),
            },
            null,
            link ? [link] : [],
          ),
        );
        break;
      default: {
        // Text, a tab, a highlighted code token, or a node this editor does
        // not know: its text, with its format.
        const text = plainText(child);
        if (text === "") break;
        const marks = marksOfFormat(child["format"]);
        out.push(editorSchema.text(text, link ? link.addToSet(marks) : marks));
      }
    }
  }
  return out;
}

function paragraphFromTree(node: CodecNode, counter: LinkCounter): PMNode {
  return N["paragraph"].create(
    null,
    inlineFromTree(isElement(node) ? node.children : [], counter, null),
  );
}

function listFromTree(node: CodecElement, counter: LinkCounter): PMNode {
  const items: PMNode[] = [];
  for (const child of node.children) {
    const kids = isElement(child) ? child.children : [];
    const inline = kids.filter((kid) => kid.type !== "list");
    const lists = kids.filter(
      (kid): kid is CodecElement => kid.type === "list" && isElement(kid),
    );
    if (lists.length === 0 || inline.length > 0) {
      const checked =
        typeof child["checked"] === "boolean" ? child["checked"] : null;
      items.push(
        N["list_item"].create(
          { checked },
          inlineFromTree(inline, counter, null),
        ),
      );
    }
    for (const nested of lists) {
      items.push(N["list_nest"].create(null, listFromTree(nested, counter)));
    }
  }
  if (items.length === 0) items.push(N["list_item"].create());
  return N["list"].create(
    {
      listType:
        typeof node["listType"] === "string" ? node["listType"] : "bullet",
      start: typeof node["start"] === "number" ? node["start"] : 1,
      marker: stringOrNull(state(node)["mdListMarker"]),
    },
    items,
  );
}

function tableFromTree(node: CodecElement, counter: LinkCounter): PMNode {
  const rows = node.children.filter(isElement).map((row) => {
    const cells = row.children.filter(isElement).map((cell) => {
      const paragraphs = cell.children.map((child) =>
        paragraphFromTree(child, counter),
      );
      return N["table_cell"].create(
        {
          headerState:
            typeof cell["headerState"] === "number"
              ? cell["headerState"]
              : CELL_NO_STATUS,
        },
        paragraphs.length > 0 ? paragraphs : [N["paragraph"].create()],
      );
    });
    return N["table_row"].create(
      null,
      cells.length > 0
        ? cells
        : [N["table_cell"].create(null, N["paragraph"].create())],
    );
  });
  return rows.length > 0
    ? N["table"].create(null, rows)
    : N["paragraph"].create();
}

function blockFromTree(node: CodecNode, counter: LinkCounter): PMNode {
  const children = isElement(node) ? node.children : [];
  switch (node.type) {
    case "heading":
      return N["heading"].create(
        { tag: typeof node["tag"] === "string" ? node["tag"] : "h1" },
        inlineFromTree(children, counter, null),
      );
    case "quote":
      return N["quote"].create(null, inlineFromTree(children, counter, null));
    case "code": {
      const text = children.map(plainText).join("");
      const bag = state(node);
      return N["code_block"].create(
        {
          language: stringOrNull(node["language"]),
          fence: stringOrNull(bag["mdCodeFence"]),
          meta: stringOrNull(bag["mdCodeMeta"]),
        },
        text === "" ? null : editorSchema.text(text),
      );
    }
    case "list":
      return listFromTree(node as CodecElement, counter);
    case "table":
      return tableFromTree(node as CodecElement, counter);
    default:
      return paragraphFromTree(node, counter);
  }
}

/**
 * Inline content for inline nodes of the codec's tree. Links in it are
 * numbered from `firstLinkId`, which must be above every link's in the
 * document they go into.
 */
export function inlineFromCodec(
  children: readonly CodecNode[],
  firstLinkId: number,
): PMNode[] {
  return inlineFromTree(children, { next: firstLinkId - 1 }, null);
}

/** The ProseMirror document for a tree the codec imported. */
export function docFromTree(tree: CodecTree): PMNode {
  const counter: LinkCounter = { next: 0 };
  const blocks = tree.root.children.map((child) =>
    blockFromTree(child, counter),
  );
  return N["doc"].create(
    null,
    blocks.length > 0 ? blocks : [N["paragraph"].create()],
  );
}

// ---------------------------------------------------------------------------
// ProseMirror document → Lexical tree
// ---------------------------------------------------------------------------

const ELEMENT = { direction: null, format: "", indent: 0, version: 1 } as const;

function formatOfMarks(marks: readonly Mark[]): number {
  let bits = 0;
  for (const [name, bit] of FORMAT_BITS) {
    if (marks.some((mark) => mark.type.name === name)) bits |= bit;
  }
  return bits;
}

function textNode(text: string, format: number): CodecNode {
  return {
    detail: 0,
    format,
    mode: "normal",
    style: "",
    text,
    type: "text",
    version: 1,
  };
}

function tabNode(format: number): CodecNode {
  return {
    detail: 2,
    format,
    mode: "normal",
    style: "",
    text: "\t",
    type: "tab",
    version: 1,
  };
}

const LINE_BREAK: CodecNode = { type: "linebreak", version: 1 };
/** A line break, with the Markdown hard break it was written as, if it was one (two spaces or more, or a backslash). */
function lineBreakNode(hard: string | null): CodecNode {
  return hard
    ? { type: "linebreak", version: 1, $: { mdHardLineBreak: hard } }
    : LINE_BREAK;
}

/** One run of text as Lexical holds it: a tab is a node of its own. */
function textRun(text: string, format: number, out: CodecNode[]): void {
  let start = 0;
  for (
    let index = text.indexOf("\t");
    index !== -1;
    index = text.indexOf("\t", index + 1)
  ) {
    if (index > start) out.push(textNode(text.slice(start, index), format));
    out.push(tabNode(format));
    start = index + 1;
  }
  if (start < text.length) out.push(textNode(text.slice(start), format));
}

function linkOf(node: PMNode): Mark | null {
  return node.marks.find((mark) => mark.type === M["link"]) ?? null;
}

function inlineLeaf(node: PMNode, out: CodecNode[]): void {
  if (node.isText) {
    textRun(node.text ?? "", formatOfMarks(node.marks), out);
  } else if (node.type === N["line_break"]) {
    out.push(lineBreakNode(node.attrs["hard"] as string | null));
  } else if (node.type === N["doc_ref"]) {
    out.push({
      type: "doc-ref",
      version: 1,
      mountPointId: node.attrs["mountPointId"] as string,
      path: node.attrs["path"] as string,
      uri: node.attrs["uri"] as string,
      displayName: node.attrs["displayName"] as string,
    });
  }
}

function inlineToTree(parent: PMNode): CodecNode[] {
  const out: CodecNode[] = [];
  let open: { mark: Mark; children: CodecNode[] } | null = null;
  parent.forEach((node) => {
    const link = linkOf(node);
    if (open && (!link || !link.eq(open.mark))) open = null;
    if (!link) {
      inlineLeaf(node, out);
      return;
    }
    if (!open) {
      open = { mark: link, children: [] };
      out.push({
        ...ELEMENT,
        children: open.children,
        type: "link",
        rel: link.attrs["rel"] as string | null,
        target: link.attrs["target"] as string | null,
        title: link.attrs["title"] as string | null,
        url: link.attrs["url"] as string,
      });
    }
    inlineLeaf(node, open.children);
  });
  return out;
}

function paragraphToTree(node: PMNode): CodecElement {
  return {
    ...ELEMENT,
    children: inlineToTree(node),
    textFormat: 0,
    textStyle: "",
    type: "paragraph",
  };
}

function codeChildren(text: string): CodecNode[] {
  const out: CodecNode[] = [];
  text.split("\n").forEach((line, index) => {
    if (index > 0) out.push(LINE_BREAK);
    textRun(line, 0, out);
  });
  return out;
}

function listToTree(node: PMNode, depth: number): CodecElement {
  const listType = node.attrs["listType"] as string;
  const start = node.attrs["start"] as number;
  const marker = node.attrs["marker"] as string | null;
  const children: CodecNode[] = [];
  let value = start;
  node.forEach((item) => {
    if (item.type === N["list_nest"]) {
      children.push({
        children: [listToTree(item.firstChild as PMNode, depth + 1)],
        direction: null,
        format: "",
        indent: depth,
        type: "listitem",
        value,
        version: 1,
      });
      return;
    }
    const checked = item.attrs["checked"] as boolean | null;
    children.push({
      children: inlineToTree(item),
      direction: null,
      format: "",
      indent: depth,
      type: "listitem",
      value,
      version: 1,
      ...(checked === null ? {} : { checked }),
    });
    value += 1;
  });
  return {
    ...ELEMENT,
    children,
    listType,
    start,
    tag: listType === "number" ? "ol" : "ul",
    type: "list",
    ...(marker ? { $: { mdListMarker: marker } } : {}),
  };
}

function blockToTree(node: PMNode): CodecElement {
  switch (node.type) {
    case N["heading"]:
      return {
        ...ELEMENT,
        children: inlineToTree(node),
        tag: node.attrs["tag"] as string,
        type: "heading",
      };
    case N["quote"]:
      return { ...ELEMENT, children: inlineToTree(node), type: "quote" };
    case N["code_block"]: {
      const fence = node.attrs["fence"] as string | null;
      const meta = node.attrs["meta"] as string | null;
      const bag = {
        ...(fence ? { mdCodeFence: fence } : {}),
        ...(meta ? { mdCodeMeta: meta } : {}),
      };
      const language = node.attrs["language"] as string | null;
      return {
        ...ELEMENT,
        children: codeChildren(node.textContent),
        type: "code",
        ...(language ? { language } : {}),
        ...(fence || meta ? { $: bag } : {}),
      };
    }
    case N["list"]:
      return listToTree(node, 0);
    case N["table"]: {
      const rows: CodecNode[] = [];
      node.forEach((row) => {
        const cells: CodecNode[] = [];
        row.forEach((cell) => {
          const paragraphs: CodecNode[] = [];
          cell.forEach((paragraph) =>
            paragraphs.push(paragraphToTree(paragraph)),
          );
          cells.push({
            ...ELEMENT,
            backgroundColor: null,
            children: paragraphs,
            colSpan: 1,
            headerState: cell.attrs["headerState"] as number,
            rowSpan: 1,
            type: "tablecell",
          });
        });
        rows.push({ ...ELEMENT, children: cells, type: "tablerow" });
      });
      return { ...ELEMENT, children: rows, type: "table" };
    }
    default:
      return paragraphToTree(node);
  }
}

/** The tree the codec exports, for a ProseMirror document. */
export function treeFromDoc(doc: PMNode): CodecTree {
  const children: CodecNode[] = [];
  doc.forEach((block) => children.push(blockToTree(block)));
  return { root: { ...ELEMENT, children, type: "root" } };
}
