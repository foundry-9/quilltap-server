/**
 * Copy, cut, paste and drop.
 *
 * What is copied out of this editor and pasted back must come back the same
 * document: the fence and language of a code block, the type, first number
 * and bullet of a list, a ticked item, a hard line break, a link's title.
 * The DOM the editor draws does not show all of that, so the clipboard has a
 * serializer and a parser of its own: each node and mark is written as the
 * element the editor draws, plus its name and its attributes
 * (`data-qt-node` / `data-qt-mark`, `data-qt-attrs`), and read back from
 * those. HTML from anywhere else has none of them and is read by the
 * schema's ordinary rules.
 *
 * Plain text is pasted the way Lexical's rich text pastes it (`paste.ts`):
 * typed in, a new block at each newline, so blank lines stay blank lines.
 * ProseMirror's own plain-text paste drops them.
 */

import {
  DOMParser,
  DOMSerializer,
  Fragment,
  Slice,
  type Attrs,
  type DOMOutputSpec,
  type Mark,
  type Node as PMNode,
  type ParseRule,
} from "prosemirror-model";
import { AllSelection, TextSelection } from "prosemirror-state";
import type { EditorProps, EditorView } from "prosemirror-view";

import { removeSelection } from "./commands";
import { pasteTextTransaction } from "./paste";
import { attrsAllowed, editorSchema, freshLinkId } from "./schema";

const NODE = "data-qt-node";
const MARK = "data-qt-mark";
const ATTRS = "data-qt-attrs";

/** `spec` with the name and attributes of what it draws on its outer element. */
function labelled(
  spec: DOMOutputSpec,
  kind: typeof NODE | typeof MARK,
  name: string,
  attrs: Attrs,
): DOMOutputSpec {
  if (!Array.isArray(spec)) return spec;
  const [tag, second, ...rest] = spec as [string, ...unknown[]];
  const label = { [kind]: name, [ATTRS]: JSON.stringify(attrs) };
  const hasAttrs =
    second !== null && typeof second === "object" && !Array.isArray(second);
  return (hasAttrs
    ? [tag, { ...(second as Record<string, unknown>), ...label }, ...rest]
    : second === undefined
      ? [tag, label]
      : [tag, label, second, ...rest]) as unknown as DOMOutputSpec;
}

function buildSerializer(): DOMSerializer {
  const nodes = DOMSerializer.nodesFromSchema(editorSchema);
  const marks = DOMSerializer.marksFromSchema(editorSchema);
  const nodeSpecs: Record<string, (node: PMNode) => DOMOutputSpec> = {
    text: nodes["text"],
  };
  for (const [name, toDOM] of Object.entries(nodes)) {
    if (name === "text") continue;
    nodeSpecs[name] =
      name === "line_break"
        ? // In a wrapper, because ProseMirror drops a bare `<br>` that ends a block when it reads a paste.
          (node) => [
            "span",
            { [NODE]: name, [ATTRS]: JSON.stringify(node.attrs) },
            ["br"],
          ]
        : (node) => labelled(toDOM(node), NODE, name, node.attrs);
  }
  const markSpecs: Record<
    string,
    (mark: Mark, inline: boolean) => DOMOutputSpec
  > = {};
  for (const [name, toDOM] of Object.entries(marks)) {
    markSpecs[name] = (mark, inline) =>
      labelled(toDOM(mark, inline), MARK, name, mark.attrs);
  }
  return new DOMSerializer(nodeSpecs, markSpecs);
}

/**
 * The attributes an element carries for the node or mark called `name`:
 * only the ones the type has, and only values they may hold (`attrsAllowed`).
 * Anything else takes the type's default.
 */
function readAttrs(
  dom: HTMLElement,
  name: string,
  known: Readonly<Record<string, unknown>>,
): Attrs | false {
  let parsed: unknown;
  try {
    parsed = JSON.parse(dom.getAttribute(ATTRS) ?? "{}");
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return false;
  const named: Record<string, unknown> = {};
  for (const key of Object.keys(known)) {
    if (Object.prototype.hasOwnProperty.call(parsed, key))
      named[key] = (parsed as Record<string, unknown>)[key];
  }
  return attrsAllowed(name, named);
}

function buildParser(): DOMParser {
  const rules: ParseRule[] = [];
  for (const [name, type] of Object.entries(editorSchema.nodes)) {
    if (name === "text" || name === "doc") continue;
    rules.push({
      tag: `[${NODE}="${name}"]`,
      node: name,
      getAttrs: (dom) => readAttrs(dom, name, type.spec.attrs ?? {}),
      ...(type.spec.code ? { preserveWhitespace: "full" as const } : {}),
    });
  }
  for (const [name, type] of Object.entries(editorSchema.marks)) {
    rules.push({
      tag: `[${MARK}="${name}"]`,
      mark: name,
      getAttrs: (dom) => readAttrs(dom, name, type.spec.attrs ?? {}),
    });
  }
  return new DOMParser(editorSchema, [
    ...rules,
    ...DOMParser.fromSchema(editorSchema).rules,
  ]);
}

export const clipboardSerializer = buildSerializer();
export const clipboardParser = buildParser();

/**
 * Pasted links get numbers of their own, so a link pasted beside the one it
 * was copied from stays a second link, as it is in Lexical, and the parts of
 * one copied link stay one link. A link pasted into a link to the same place
 * (`into`: a piece cut from a link and put back) is that link.
 */
export function renumberLinks(slice: Slice, into: Mark | null = null): Slice {
  const linkType = editorSchema.marks["link"];
  const fresh = new Map<number, number>();
  const sameLink = (mark: Mark): boolean =>
    !!into &&
    ["url", "title", "rel", "target"].every(
      (key) => mark.attrs[key] === into.attrs[key],
    );
  const mapMarks = (marks: readonly Mark[]): readonly Mark[] =>
    marks.map((mark) => {
      if (mark.type !== linkType) return mark;
      if (into && sameLink(mark)) return into;
      const old = mark.attrs["id"] as number;
      let id = fresh.get(old);
      if (id === undefined) {
        id = freshLinkId();
        fresh.set(old, id);
      }
      return linkType.create({ ...mark.attrs, id });
    });
  const mapFragment = (fragment: Fragment): Fragment => {
    const out: PMNode[] = [];
    fragment.forEach((node) => {
      const marks = node.marks.some((mark) => mark.type === linkType)
        ? mapMarks(node.marks)
        : node.marks;
      out.push(
        node.isText
          ? node.mark(marks)
          : node.copy(mapFragment(node.content)).mark(marks),
      );
    });
    return Fragment.fromArray(out);
  };
  let any = false;
  slice.content.descendants((node) => {
    if (node.marks.some((mark) => mark.type === linkType)) any = true;
    return !any;
  });
  return any
    ? new Slice(mapFragment(slice.content), slice.openStart, slice.openEnd)
    : slice;
}

type ClipboardProps = Pick<
  EditorProps,
  | "clipboardSerializer"
  | "clipboardParser"
  | "transformPasted"
  | "clipboardTextParser"
  | "handlePaste"
  | "handleDrop"
  | "handleDOMEvents"
>;

/**
 * The editor's clipboard, as view props. `first` sees a paste before anything
 * else does (the host's image paste) and says whether it took it.
 */
export function clipboardProps(
  first?: (event: ClipboardEvent) => boolean,
): ClipboardProps {
  // The text of a paste or drop that ProseMirror is reading as plain text.
  // Its parser is asked first and may only return a slice; what Lexical does
  // with plain text depends on where the caret is, so the text is kept and
  // put in by `handlePaste` or `handleDrop`, which run next.
  let plain: string | null = null;
  const takePlain = (): string | null => {
    const text = plain;
    plain = null;
    return text;
  };
  const insert = (view: EditorView, text: string): boolean => {
    const tr = pasteTextTransaction(view.state, text);
    if (tr)
      view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste"));
    return true;
  };
  return {
    clipboardSerializer,
    clipboardParser,
    transformPasted: (slice, view) => {
      const { $from, $to } = view.state.selection;
      const linkType = editorSchema.marks["link"];
      const before = $from.nodeBefore
        ? linkType.isInSet($from.nodeBefore.marks)
        : undefined;
      const after = $to.nodeAfter
        ? linkType.isInSet($to.nodeAfter.marks)
        : undefined;
      // Inside a link only when the same link is on both sides of the selection.
      return renumberLinks(
        slice,
        before && after && before.eq(after) ? before : null,
      );
    },
    clipboardTextParser: (text) => {
      plain = text;
      return Slice.empty;
    },
    handlePaste: (view, event) => {
      const text = takePlain();
      if (first?.(event)) return true;
      return text === null ? false : insert(view, text);
    },
    handleDOMEvents: {
      // A cut copies as ProseMirror copies and removes the selection as
      // every other deletion here does (`removeSelection`), so the block the
      // selection starts in is the one that stays.
      cut: (view, event) => {
        const { selection } = view.state;
        const data = event.clipboardData;
        if (
          selection.empty ||
          !data ||
          !(
            selection instanceof TextSelection ||
            selection instanceof AllSelection
          )
        ) {
          return false;
        }
        const { dom, text } = view.serializeForClipboard(selection.content());
        event.preventDefault();
        data.clearData();
        data.setData("text/html", dom.innerHTML);
        data.setData("text/plain", text);
        view.dispatch(
          removeSelection(view.state)
            .scrollIntoView()
            .setMeta("uiEvent", "cut"),
        );
        return true;
      },
    },
    handleDrop: (view, event, slice, moved) => {
      const text = takePlain();
      // A selection dragged to another place in this editor: taken out as a
      // cut takes it, then put in where it was dropped.
      const { selection } = view.state;
      if (
        text === null &&
        moved &&
        selection instanceof TextSelection &&
        !selection.empty
      ) {
        const at = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        if (!at) return false;
        const tr = removeSelection(view.state);
        const pos = tr.mapping.map(at.pos);
        tr.replaceRange(pos, pos, slice);
        view.dispatch(tr.scrollIntoView().setMeta("uiEvent", "drop"));
        return true;
      }
      if (text === null) return false;
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!at) return true;
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.near(view.state.doc.resolve(at.pos)),
        ),
      );
      return insert(view, text);
    },
  };
}
