/**
 * Punctuation warnings and the prose-mode preview. The port of
 * `PunctuationLintPlugin`
 * (`components/chat/lexical/plugins/PunctuationLintPlugin.tsx`).
 *
 * It paints a warning over marks that will probably confuse the formatting
 * engine (a double quote opened inside dialogue that is already open, an
 * asterisk with no partner, and the rest of the list in
 * `@/lib/punctuation-lint/engine`); hovering a painted mark shows why. In
 * prose mode (a template like Novel, `@/lib/punctuation-lint/prose-mode`) it
 * also tints every narrated run while the draft has no dialogue at all, and
 * previews how the message will be set: narration, and `((out of character))`
 * asides. The preview ignores the warnings setting; it is not a warning.
 *
 * **It never touches the text, and it adds no node to the page.** Like
 * React's, it paints with the CSS Custom Highlight API (`CSS.highlights` and
 * the `::highlight()` rules of the shared stylesheet), through the registry
 * React's plugin uses (`@/lib/punctuation-lint/highlight-paint`). These are
 * deliberately not ProseMirror decorations: a decoration would wrap the text
 * in elements the stylesheet has no rule for. A browser without the API shows
 * nothing.
 *
 * **Every decision is the engine's.** This file turns the document into the
 * engine's input (one string per text block, code masked out, the caret's
 * offset), keeps the engine's answer as document ranges in the plugin's
 * state, and turns those into DOM ranges each time the view has drawn.
 * It reads and paints only, so its place among the plugins does not matter.
 */

import type { Node as PMNode } from "prosemirror-model";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
} from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import {
  classifyProse,
  lintPunctuation,
  PUNCTUATION_RULE_MESSAGES,
  type LintCaret,
} from "@/lib/punctuation-lint/engine";
import {
  caretPointAt,
  clipToSelection,
  EMPTY_PAINTING,
  highlightsSupported,
  NARRATION_HIGHLIGHT_NAME,
  NO_DIALOGUE_HIGHLIGHT_NAME,
  OOC_HIGHLIGHT_NAME,
  publishRanges,
  PUNCTUATION_HIGHLIGHT_NAME,
  type PaintedIssue,
  type Painting,
} from "@/lib/punctuation-lint/highlight-paint";

/** What the host decides. */
export interface PunctuationLintInputs {
  /** Whether warnings are on (the chat setting `smartTypographySettings.punctuationWarnings`, on unless set off). */
  enabled: boolean;
  /**
   * The chat's template leaves narration unmarked and quotes its dialogue
   * (`isProseTemplate`): flag a draft with no dialogue, and preview narration
   * and out-of-character asides.
   */
  proseMode: boolean;
}

/** One stretch of the document to paint. */
export interface PunctuationLintSpan {
  /** The `::highlight()` name it is painted under. */
  name: string;
  from: number;
  to: number;
  /** Why, for a warning; null for the preview, which explains nothing. */
  message: string | null;
}

/** The plugin's state: what to paint, warnings in hover order (specific marks, then the no-dialogue tint), then the preview. */
export interface PunctuationLintState {
  spans: readonly PunctuationLintSpan[];
}

export const punctuationLintKey = new PluginKey<PunctuationLintState>(
  "punctuation-lint",
);

/**
 * The transaction meta that repaints with no edit. The host dispatches
 * `tr.setMeta(punctuationLintKey, PUNCTUATION_LINT_REFRESH)` when its inputs
 * change.
 */
export const PUNCTUATION_LINT_REFRESH = "refresh";

const NOTHING: PunctuationLintState = { spans: [] };

/** A text node's place in its block's linted string. */
interface Segment {
  /** The document position of the text node's first character. */
  pos: number;
  start: number;
  length: number;
}

interface LintBlock {
  /** `null` for a code block: a barrier the engine skips. */
  text: string | null;
  segments: Segment[];
  /** Where the text block's content starts in the document (-1 for a code block). */
  contentStart: number;
}

// ---------------------------------------------------------------------------
// Document → engine
// ---------------------------------------------------------------------------

/** One text block's inline content as a linted string. */
function blockOf(node: PMNode, contentStart: number): LintBlock {
  const block: LintBlock = { text: "", segments: [], contentStart };
  let text = "";
  node.forEach((child, offset) => {
    if (child.isText) {
      const content = child.text ?? "";
      if (child.marks.some((mark) => mark.type.name === "code")) {
        // Inline code is opaque: a run of non-space characters the engine
        // can neither flag nor be misled by.
        text += "x".repeat(content.length);
      } else {
        block.segments.push({
          pos: contentStart + offset,
          start: text.length,
          length: content.length,
        });
        text += content;
      }
    } else if (child.type.name === "line_break") {
      text += "\n";
    } else {
      // A chip: one object character for its one position.
      text += "\uFFFC";
    }
  });
  block.text = text;
  return block;
}

/**
 * Flatten the document into text blocks. A text block's inline content is one
 * block (an empty one still counts: it is where the caret may be), a code
 * block is a barrier, and a container (a list, a table) gives its children's.
 */
function collectBlocks(doc: PMNode): LintBlock[] {
  const blocks: LintBlock[] = [];
  const walk = (container: PMNode, contentStart: number) => {
    container.forEach((child, offset) => {
      const pos = contentStart + offset;
      if (child.type.spec.code)
        blocks.push({ text: null, segments: [], contentStart: -1 });
      else if (child.isTextblock) blocks.push(blockOf(child, pos + 1));
      else walk(child, pos + 1);
    });
  };
  walk(doc, 0);
  return blocks;
}

/** Where the caret sits in block coordinates, or null without a collapsed caret. */
function caretFor(state: EditorState, blocks: LintBlock[]): LintCaret | null {
  const selection = state.selection;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const block = blocks.findIndex((b) => b.contentStart === $from.start());
  if (block < 0) return null;
  const pos = $from.pos;
  const segment = blocks[block].segments.find(
    (s) => pos >= s.pos && pos <= s.pos + s.length,
  );
  if (segment) return { block, offset: segment.start + (pos - segment.pos) };
  // In or against inline code: no place in the linted string.
  if (
    $from.textOffset > 0 ||
    $from.nodeBefore?.isText ||
    $from.nodeAfter?.isText
  )
    return null;
  // Between line breaks and chips, or in an empty block. The block's start is
  // its start; anything else is past its inline content.
  return {
    block,
    offset: $from.parentOffset === 0 ? 0 : (blocks[block].text ?? "").length,
  };
}

/** Map a block offset back to a document position. */
function docPoint(
  segments: Segment[],
  offset: number,
  edge: "start" | "end",
): number | null {
  const segment = segments.find((s) =>
    edge === "start"
      ? offset >= s.start && offset < s.start + s.length
      : offset > s.start && offset <= s.start + s.length,
  );
  return segment ? segment.pos + (offset - segment.start) : null;
}

/** The document range of a block's `[start, end)`, or null when it cannot be mapped. */
function rangeFor(
  blocks: LintBlock[],
  span: { block: number; start: number; end: number },
): { from: number; to: number } | null {
  const segments = blocks[span.block]?.segments ?? [];
  const from = docPoint(segments, span.start, "start");
  const to = docPoint(segments, span.end, "end");
  return from === null || to === null ? null : { from, to };
}

/** Ask the engine about `state`. */
function lint(
  state: EditorState,
  inputs: PunctuationLintInputs | null,
): PunctuationLintState {
  const warnings = inputs?.enabled ?? false;
  const proseMode = inputs?.proseMode ?? false;
  // Without the CSS Custom Highlight API there is nothing to paint with.
  if ((!warnings && !proseMode) || !highlightsSupported()) return NOTHING;

  const blocks = collectBlocks(state.doc);
  const caret = caretFor(state, blocks);
  const texts = blocks.map((b) => b.text);

  const specific: PunctuationLintSpan[] = [];
  const general: PunctuationLintSpan[] = [];
  const preview: PunctuationLintSpan[] = [];

  if (warnings) {
    for (const issue of lintPunctuation(texts, { caret, proseMode })) {
      const range = rangeFor(blocks, issue);
      if (!range) continue;
      const message = PUNCTUATION_RULE_MESSAGES[issue.rule];
      if (issue.rule === "no-dialogue")
        general.push({ name: NO_DIALOGUE_HIGHLIGHT_NAME, ...range, message });
      else
        specific.push({ name: PUNCTUATION_HIGHLIGHT_NAME, ...range, message });
    }
  }

  if (proseMode) {
    for (const span of classifyProse(texts)) {
      const range = rangeFor(blocks, span);
      if (range) {
        preview.push({
          name:
            span.kind === "ooc" ? OOC_HIGHLIGHT_NAME : NARRATION_HIGHLIGHT_NAME,
          ...range,
          message: null,
        });
      }
    }
  }

  return { spans: [...specific, ...general, ...preview] };
}

// ---------------------------------------------------------------------------
// Document ranges → DOM
// ---------------------------------------------------------------------------

/**
 * The DOM point of a document position, taken down to the text it starts
 * (`edge` `start`) or ends (`end`), so a range hugs its characters.
 */
function domPoint(
  view: EditorView,
  pos: number,
  edge: "start" | "end",
): { node: Node; offset: number } {
  let { node, offset } = view.domAtPos(pos, edge === "start" ? 1 : -1);
  while (node.nodeType === Node.ELEMENT_NODE) {
    const child = node.childNodes[edge === "start" ? offset : offset - 1];
    if (
      !child ||
      (child.nodeType !== Node.ELEMENT_NODE &&
        child.nodeType !== Node.TEXT_NODE)
    )
      break;
    node = child;
    if (edge === "start") offset = 0;
    else
      offset =
        child.nodeType === Node.TEXT_NODE
          ? (child.nodeValue ?? "").length
          : child.childNodes.length;
  }
  return { node, offset };
}

function domRange(view: EditorView, span: PunctuationLintSpan): Range | null {
  const range = document.createRange();
  try {
    const start = domPoint(view, span.from, "start");
    const end = domPoint(view, span.to, "end");
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return null;
  }
  return range;
}

/** The plugin's state as DOM ranges over the view as it is drawn now. */
function paint(view: EditorView): Painting {
  const spans = punctuationLintKey.getState(view.state)?.spans ?? [];
  if (spans.length === 0) return EMPTY_PAINTING;
  const explained: PaintedIssue[] = [];
  const ranges: Record<string, Range[]> = {};
  for (const span of spans) {
    const range = domRange(view, span);
    if (!range) continue;
    (ranges[span.name] ??= []).push(range);
    if (span.message !== null) explained.push({ range, message: span.message });
  }
  return { explained, ranges };
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

/**
 * The plugin. `getInputs` is read on every repaint; null (an editor that
 * takes no punctuation lint) paints nothing. It repaints on an edit, on a move
 * of the caret, and on the refresh meta.
 */
export function punctuationLintPlugin(
  getInputs: () => PunctuationLintInputs | null,
): Plugin<PunctuationLintState> {
  return new Plugin<PunctuationLintState>({
    key: punctuationLintKey,
    state: {
      init: (_config, state) => lint(state, getInputs()),
      apply: (tr, previous, _oldState, state) =>
        tr.docChanged ||
        tr.selectionSet ||
        tr.getMeta(punctuationLintKey) === PUNCTUATION_LINT_REFRESH
          ? lint(state, getInputs())
          : previous,
    },
    view: (view) => {
      const owner = Symbol("punctuation-lint");
      const root = view.dom;
      let painting = EMPTY_PAINTING;
      let shownTitle: string | null = null;

      const publish = () =>
        publishRanges(
          owner,
          clipToSelection(painting, document.getSelection()),
        );
      // The ranges are remade whenever the view has drawn: a redrawn text
      // node takes the ranges that pointed into it with it.
      const repaint = () => {
        painting = paint(view);
        publish();
      };

      // Explain a painted mark on hover through the editable root's `title`.
      const onMove = (event: MouseEvent) => {
        const painted = painting.explained;
        const point =
          painted.length > 0
            ? caretPointAt(event.clientX, event.clientY)
            : null;
        const hit = point
          ? painted.find((p) => {
              try {
                return p.range.comparePoint(point.node, point.offset) === 0;
              } catch {
                return false;
              }
            })
          : undefined;
        const next = hit?.message ?? null;
        if (next === shownTitle) return;
        if (next) root.setAttribute("title", next);
        else root.removeAttribute("title");
        shownTitle = next;
      };

      repaint();
      // A selection can change without a transaction (a drag in progress);
      // only the clipping needs redoing, not the lint.
      document.addEventListener("selectionchange", publish);
      root.addEventListener("mousemove", onMove);

      return {
        update: repaint,
        destroy: () => {
          document.removeEventListener("selectionchange", publish);
          root.removeEventListener("mousemove", onMove);
          if (shownTitle) root.removeAttribute("title");
          painting = EMPTY_PAINTING;
          publishRanges(owner, EMPTY_PAINTING);
        },
      };
    },
  });
}
