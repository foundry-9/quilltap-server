/**
 * Painting punctuation warnings with the CSS Custom Highlight API.
 *
 * The half of the composer's punctuation lint that knows the DOM but no
 * editor: the `::highlight()` names the stylesheet paints, the registry that
 * lets several composers share one `Highlight` per name, the clipping that
 * keeps the out-of-character paint off selected text, and the caret lookup a
 * hover explains itself with. One copy for the Lexical plugin
 * (`components/chat/lexical/plugins/PunctuationLintPlugin.tsx`) and the
 * Angular editor's (`web/src/app/editor/punctuation-lint-plugin.ts`); each
 * turns its own editor into the engine's input and the engine's offsets into
 * DOM ranges, then paints through here.
 *
 * @module lib/punctuation-lint/highlight-paint
 */

/** The `::highlight()` name the stylesheet paints. */
export const PUNCTUATION_HIGHLIGHT_NAME = 'qt-punctuation-warning'
/** Prose mode: the whole-draft "no dialogue yet" tint. */
export const NO_DIALOGUE_HIGHLIGHT_NAME = 'qt-punctuation-no-dialogue'
/** Prose mode: the narration preview. */
export const NARRATION_HIGHLIGHT_NAME = 'qt-composer-narration'
/** Prose mode: the out-of-character preview. */
export const OOC_HIGHLIGHT_NAME = 'qt-composer-ooc'

/**
 * Paint order where highlights overlap: a specific warning over the
 * no-dialogue tint over the preview.
 */
const HIGHLIGHT_PRIORITY: Record<string, number> = {
  [PUNCTUATION_HIGHLIGHT_NAME]: 3,
  [NO_DIALOGUE_HIGHLIGHT_NAME]: 2,
  [OOC_HIGHLIGHT_NAME]: 1,
  [NARRATION_HIGHLIGHT_NAME]: 0,
}
const HIGHLIGHT_NAMES = Object.keys(HIGHLIGHT_PRIORITY)

/** A painted warning, kept so a hover can explain itself. */
export interface PaintedIssue {
  range: Range
  message: string
}

/** Everything one paint produces, by highlight name. */
export interface Painting {
  /** Warnings in hover order: specific marks first, the no-dialogue tint last. */
  explained: PaintedIssue[]
  ranges: Record<string, Range[]>
}

export const EMPTY_PAINTING: Painting = { explained: [], ranges: {} }

// ---------------------------------------------------------------------------
// Highlight registry — one shared Highlight, many composers
// ---------------------------------------------------------------------------

/**
 * Several composers can be mounted at once (workspace panes), and a highlight
 * name is global to the document, so each plugin contributes its ranges to one
 * shared set per name rather than replacing it.
 */
const contributions = new Map<string, Map<symbol, Range[]>>()

export function highlightsSupported(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'
}

export function publishRanges(owner: symbol, painting: Painting): void {
  for (const name of HIGHLIGHT_NAMES) {
    const ranges = painting.ranges[name] ?? []
    let byOwner = contributions.get(name)
    if (!byOwner) {
      byOwner = new Map()
      contributions.set(name, byOwner)
    }
    if (ranges.length > 0) byOwner.set(owner, ranges)
    else byOwner.delete(owner)
    if (!highlightsSupported()) continue
    const all = [...byOwner.values()].flat()
    if (all.length === 0) {
      CSS.highlights.delete(name)
    } else {
      const highlight = new Highlight(...all)
      highlight.priority = HIGHLIGHT_PRIORITY[name]
      CSS.highlights.set(name, highlight)
    }
  }
}

// ---------------------------------------------------------------------------
// Selection — the aside steps aside
// ---------------------------------------------------------------------------

/** Order two DOM points: negative when `a` is before `b`, 0 when equal. */
function comparePoints(aNode: Node, aOffset: number, bNode: Node, bOffset: number): number {
  const at = document.createRange()
  at.setStart(aNode, aOffset)
  return -at.comparePoint(bNode, bOffset)
}

/**
 * `range` with `cut` removed: zero, one or two ranges. Used to keep the
 * out-of-character paint off selected text.
 */
export function subtractRange(range: Range, cut: Range): Range[] {
  const cutStartBeforeEnd =
    comparePoints(cut.startContainer, cut.startOffset, range.endContainer, range.endOffset) < 0
  const cutEndAfterStart =
    comparePoints(cut.endContainer, cut.endOffset, range.startContainer, range.startOffset) > 0
  if (!cutStartBeforeEnd || !cutEndAfterStart) return [range]

  const pieces: Range[] = []
  if (comparePoints(range.startContainer, range.startOffset, cut.startContainer, cut.startOffset) < 0) {
    const head = document.createRange()
    head.setStart(range.startContainer, range.startOffset)
    head.setEnd(cut.startContainer, cut.startOffset)
    pieces.push(head)
  }
  if (comparePoints(cut.endContainer, cut.endOffset, range.endContainer, range.endOffset) < 0) {
    const tail = document.createRange()
    tail.setStart(cut.endContainer, cut.endOffset)
    tail.setEnd(range.endContainer, range.endOffset)
    pieces.push(tail)
  }
  return pieces
}

/**
 * The painting as it should show while `selection` is held. `::selection`
 * always sets the text colour over a custom highlight, so a selected aside
 * keeps its dark out-of-character background under the selection's ink — the
 * text vanishes in a light theme. Where the selection covers an aside, the
 * aside's paint is lifted and the text reads as any other selected text.
 */
export function clipToSelection(painting: Painting, selection: Selection | null): Painting {
  const ooc = painting.ranges[OOC_HIGHLIGHT_NAME]
  if (!ooc?.length || !selection || selection.rangeCount === 0 || selection.isCollapsed) return painting
  const cut = selection.getRangeAt(0)
  const clipped = ooc.flatMap((range) => {
    try {
      return subtractRange(range, cut)
    } catch {
      // A range from another root (or a node since removed) cannot be compared.
      return [range]
    }
  })
  return { ...painting, ranges: { ...painting.ranges, [OOC_HIGHLIGHT_NAME]: clipped } }
}

// ---------------------------------------------------------------------------
// Hover explanation
// ---------------------------------------------------------------------------

export function caretPointAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y)
    return position ? { node: position.offsetNode, offset: position.offset } : null
  }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}
