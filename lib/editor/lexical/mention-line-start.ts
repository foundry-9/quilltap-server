/**
 * The line-start half of the `@` mention typeahead: where a completed
 * `@Name` starts a line a Carina query can live on, and how the `@` is taken
 * off again once the verdict is `strip`.
 *
 * Moved here from `components/chat/lexical/plugins/MentionTypeaheadPlugin.tsx`
 * (5.0 port, A7), which keeps the React plugin. The Angular editor's `@`
 * typeahead calls the same functions.
 *
 * @module lib/editor/lexical/mention-line-start
 */

import {
  $getSelection,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  type LexicalNode,
  type ParagraphNode,
  type TextNode,
} from 'lexical'

/** A line-start `@Name` whose `@` is still awaiting its verdict. */
export interface PendingLineStart {
  paragraphKey: string
  /** Which `\n`-separated line of the paragraph (soft line breaks count). */
  lineIndex: number
  name: string
}

/**
 * The paragraph and line a node starts, when it starts a line of a top-level
 * paragraph — the only place a Carina query can live. Lists, quotes, headings
 * and table cells all put markdown before the `@`, so they never qualify.
 */
export function $lineStartOf(node: LexicalNode): { paragraph: ParagraphNode; lineIndex: number } | null {
  const parent = node.getParent()
  if (!$isParagraphNode(parent) || !$isRootNode(parent.getParent())) return null

  const previous = node.getPreviousSibling()
  if (previous !== null && !$isLineBreakNode(previous)) return null

  let lineIndex = 0
  for (let sibling: LexicalNode | null = previous; sibling !== null; sibling = sibling.getPreviousSibling()) {
    if ($isLineBreakNode(sibling)) lineIndex += 1
  }
  return { paragraph: parent, lineIndex }
}

/** The first node of line `lineIndex` in `paragraph`, or null if the line is empty. */
export function $firstNodeOfLine(paragraph: ParagraphNode, lineIndex: number): LexicalNode | null {
  let line = 0
  let atLineStart = lineIndex === 0
  for (const child of paragraph.getChildren()) {
    if (atLineStart) return $isLineBreakNode(child) ? null : child
    if ($isLineBreakNode(child)) {
      line += 1
      atLineStart = line === lineIndex
    }
  }
  return null
}

/** Remove the first character of `node`, keeping a caret inside it in place. */
export function $dropLeadingCharacter(node: TextNode): void {
  const selection = $getSelection()
  const key = node.getKey()
  const shift = (point: { key: string; offset: number }) =>
    point.key === key && point.offset > 0 ? point.offset - 1 : null

  const anchorOffset = $isRangeSelection(selection) ? shift(selection.anchor) : null
  const focusOffset = $isRangeSelection(selection) ? shift(selection.focus) : null

  node.spliceText(0, 1, '')

  if ($isRangeSelection(selection)) {
    if (anchorOffset !== null) selection.anchor.set(key, anchorOffset, 'text')
    if (focusOffset !== null) selection.focus.set(key, focusOffset, 'text')
  }
}
