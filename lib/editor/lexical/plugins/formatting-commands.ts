/**
 * Formatting commands
 *
 * Registers custom Lexical commands for each formatting action that the
 * FormattingToolbar dispatches. Handles bold, italic, headings, lists,
 * and roleplay delimiter insertion.
 *
 * Roleplay delimiters are inserted as literal text (not Lexical formatting)
 * because they must survive the markdown roundtrip as plain text markers.
 *
 * Framework-free: the editor registers through {@link
 * registerFormattingCommands}.
 *
 * @module lib/editor/lexical/plugins/formatting-commands
 */

import {
  FORMAT_TEXT_COMMAND,
  COMMAND_PRIORITY_NORMAL,
  INDENT_CONTENT_COMMAND,
  OUTDENT_CONTENT_COMMAND,
  KEY_TAB_COMMAND,
  $getRoot,
  $getSelection,
  $getPreviousSelection,
  $setSelection,
  $isRangeSelection,
  $isElementNode,
  $isLineBreakNode,
  $isRootNode,
  $isTextNode,
  $createTextNode,
  $createParagraphNode,
  $findMatchingParent,
  createCommand,
  type ElementNode,
  type LexicalCommand,
  type LexicalEditor,
  type LexicalNode,
  type PointType,
  type RangeSelection,
  type TextNode,
} from 'lexical'
import { $setBlocksType } from '@lexical/selection'
import { $createHeadingNode, $createQuoteNode, type HeadingTagType } from '@lexical/rich-text'
import { $insertList, $isListItemNode, $isListNode } from '@lexical/list'
import { $createCodeNode, $isCodeNode } from '@lexical/code'
import { $isTableCellNode, $isTableNode } from '@lexical/table'
import type { TemplateDelimiter } from '@/lib/schemas/template.types'
// From its own file, not through `annotations`: that one pulls the template schemas, and the Angular build with them.
import { delimiterToPrefixSuffix } from '@/lib/chat/delimiter-affixes'
import { toggleWrap } from '@/lib/chat/text-transforms'

/**
 * Command to set the current block to a heading.
 * Payload is the heading tag ('h1', 'h2', 'h3').
 */
export const INSERT_HEADING_COMMAND: LexicalCommand<HeadingTagType> =
  createCommand('INSERT_HEADING_COMMAND')

/**
 * Command to insert an unordered list.
 */
export const INSERT_UNORDERED_LIST_COMMAND: LexicalCommand<void> =
  createCommand('INSERT_UL_COMMAND')

/**
 * Command to insert an ordered list.
 */
export const INSERT_ORDERED_LIST_COMMAND: LexicalCommand<void> =
  createCommand('INSERT_OL_COMMAND')

/**
 * Command to convert the current block(s) to a blockquote.
 */
export const INSERT_BLOCKQUOTE_COMMAND: LexicalCommand<void> =
  createCommand('INSERT_BLOCKQUOTE_COMMAND')

/**
 * Command to apply a roleplay delimiter to the current selection. Payload is the
 * full {@link TemplateDelimiter}; the handler dispatches by `kind`:
 *  - `wrap` → toggle `open`…`close` around the selection (insert + cursor when empty).
 *  - `linePrefix` → toggle a line-start marker on every line the selection
 *    touches: taken off when all of them have it, else added to all.
 *  - `tagPrefix` → insert `open`+`close` at the start of the line the selection
 *    begins in, cursor between.
 * For both prefix kinds a line is a list item inside a list and the top-level
 * block elsewhere, or a part of either between soft breaks (Shift+Enter). The
 * rest of the line stays as it was: its formatting, links and sub-list. Code
 * blocks are left alone, and so are tables, where a marker styles nothing; only
 * a selection that stays inside one cell marks that cell's text.
 *
 * Delimiters are inserted as literal text (not Lexical formatting) so they
 * survive the markdown roundtrip as plain markers. The source-textarea path
 * applies the same rules to a string (`lib/chat/text-transforms`).
 */
export const APPLY_DELIMITER_COMMAND: LexicalCommand<TemplateDelimiter> =
  createCommand('APPLY_DELIMITER_COMMAND')

/**
 * Command to toggle a code block. If the cursor is in a code block,
 * exit it (convert to paragraph). If not, convert the current block
 * to a code block.
 */
export const TOGGLE_CODE_BLOCK_COMMAND: LexicalCommand<void> =
  createCommand('TOGGLE_CODE_BLOCK_COMMAND')

/**
 * Command to nest the selected list item(s) one level deeper — the sub-list
 * that Markdown writes as an indented bullet.
 */
export const INDENT_LIST_ITEM_COMMAND: LexicalCommand<void> =
  createCommand('INDENT_LIST_ITEM_COMMAND')

/** Command to lift the selected list item(s) out one nesting level. */
export const OUTDENT_LIST_ITEM_COMMAND: LexicalCommand<void> =
  createCommand('OUTDENT_LIST_ITEM_COMMAND')

/**
 * True when the selection sits anywhere inside a list item — mid-word, inside a
 * bold run, on an empty item, or spanning several items.
 *
 * The caret's own anchor/focus are checked alongside `getNodes()` because a
 * collapsed selection expressed as an *element* point (which is what clicking
 * into a line can produce, rather than a text point) makes `getNodes()` return
 * an empty array. Relying on it alone left the indent controls dead for a caret
 * that was plainly sitting in a list.
 *
 * Indenting is deliberately confined to lists: Markdown has no notion of an
 * indented paragraph, so indenting one would produce editor state that vanishes
 * silently on the next save.
 */
export function $selectionIsInListItem(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return false
  const nodes = [selection.anchor.getNode(), selection.focus.getNode(), ...selection.getNodes()]
  return nodes.some((node) => $findMatchingParent(node, $isListItemNode) !== null)
}

/**
 * Put the caret back where it was if the editor has no live selection.
 *
 * Toolbar buttons suppress focus loss on mousedown, but a click that arrives
 * after the editor has been blurred some other way would otherwise act on a
 * null selection and appear to do nothing at all.
 */
function $restoreSelection(): void {
  if ($getSelection() !== null) return
  const previous = $getPreviousSelection()
  if (previous !== null) $setSelection(previous.clone())
}

/** The nodes at the bottom of `node`'s tree, in document order; an empty element counts. */
function $leavesOf(node: LexicalNode): LexicalNode[] {
  if (!$isElementNode(node) || node.isEmpty()) return [node]
  return node.getChildren().flatMap($leavesOf)
}

/**
 * The leaf a selection point stands at. A point may name an element (even the
 * document) and a child offset; `closing` says it ends a range, so it stands
 * after the child before that offset rather than in front of the next one.
 */
function $leafAt(point: PointType, closing: boolean): LexicalNode {
  const node = point.getNode()
  if (!$isElementNode(node) || node.isEmpty()) return node
  const leaves = (index: number) => $leavesOf(node.getChildAtIndex(index) ?? node)
  if (closing && point.offset > 0) return leaves(point.offset - 1).at(-1) ?? node
  const size = node.getChildrenSize()
  return (point.offset < size ? leaves(point.offset)[0] : leaves(size - 1).at(-1)) ?? node
}

/** One line of a block: the whole block, or a part of it between soft breaks. */
interface BlockLine {
  block: ElementNode
  /** Where the line starts among the block's children. */
  index: number
  /** The line's own nodes; none when the line is empty. */
  nodes: LexicalNode[]
  /** The child a marker goes in front of, or null at the end of the block. */
  before: LexicalNode | null
}

function $linesOf(block: ElementNode): BlockLine[] {
  const children = block.getChildren()
  const lineFrom = (index: number): BlockLine => ({ block, index, nodes: [], before: children[index] ?? null })
  const lines = [lineFrom(0)]
  for (const [index, child] of children.entries()) {
    // A sub-list's items are blocks of their own.
    if ($isListNode(child)) break
    if ($isLineBreakNode(child)) lines.push(lineFrom(index + 1))
    else lines[lines.length - 1].nodes.push(child)
  }
  return lines
}

/** The selection in document order: its end points, and the leaves they stand at. */
interface SelectedRange {
  first: PointType
  last: PointType
  from: LexicalNode
  to: LexicalNode
}

function $selectedRange(selection: RangeSelection): SelectedRange {
  const [first, last] = selection.isBackward()
    ? [selection.focus, selection.anchor]
    : [selection.anchor, selection.focus]
  const from = $leafAt(first, false)
  return { first, last, from, to: selection.isCollapsed() ? from : $leafAt(last, true) }
}

/** The block whose lines a prefix may mark for `leaf`: its list item, else its top-level block. */
function $prefixBlockOf(leaf: LexicalNode, { from, to }: SelectedRange): ElementNode | null {
  if ($findMatchingParent(leaf, $isCodeNode)) return null
  if ($findMatchingParent(leaf, $isTableNode)) {
    const cell = $findMatchingParent(leaf, $isTableCellNode)
    if (!cell?.isParentOf(from) || !cell.isParentOf(to)) return null
  }
  // Inside a cell, the top-level element is the cell's own paragraph.
  const block = $findMatchingParent(leaf, $isListItemNode) ?? leaf.getTopLevelElement()
  return $isElementNode(block) && !$isListNode(block) ? block : null
}

/** Which of a block's `lines` a selection point is on, or -1 when it is outside the block. */
function $lineIndexAt(lines: BlockLine[], point: PointType): number {
  const { block } = lines[0]
  const node = point.getNode()
  const child = block.is(node)
    ? point.offset
    : block.getChildren().findIndex((candidate) => candidate.is(node) || ($isElementNode(candidate) && candidate.isParentOf(node)))
  return lines.filter((line) => line.index <= child).length - 1
}

/** Every line the selection touches that a prefix may mark, in document order. */
function $selectedPrefixLines(range: SelectedRange): BlockLine[] {
  const leaves = $leavesOf($getRoot())
  const start = leaves.findIndex((leaf) => leaf.is(range.from))
  const end = leaves.findIndex((leaf) => leaf.is(range.to))
  const blocks = new Map<string, ElementNode>()
  for (const leaf of leaves.slice(start, end + 1)) {
    const block = $prefixBlockOf(leaf, range)
    if (block) blocks.set(block.getKey(), block)
  }
  return [...blocks.values()].flatMap((block) => {
    const lines = $linesOf(block)
    const firstLine = $lineIndexAt(lines, range.first)
    const lastLine = $lineIndexAt(lines, range.last)
    return lines.slice(Math.max(firstLine, 0), lastLine === -1 ? lines.length : lastLine + 1)
  })
}

/** The run of text a line opens with, inside a link or not, up to its first chip or other non-text node. */
function $openingText(line: BlockLine): TextNode[] {
  const leaves = line.nodes.flatMap($leavesOf)
  const stop = leaves.findIndex((leaf) => !$isTextNode(leaf))
  return (stop === -1 ? leaves : leaves.slice(0, stop)).filter($isTextNode)
}

/**
 * Put `text` at the start of a line as a plain text node of its own, so it never
 * takes on the formatting or the link the line opens with.
 */
function $insertAtLineStart(line: BlockLine, text: string): TextNode {
  const node = $createTextNode(text)
  if (line.before) line.before.insertBefore(node)
  else line.block.append(node)
  return node
}

/** Take `count` characters off the start of a line, across as many text nodes as hold them. */
function $removeFromLineStart(selection: RangeSelection, line: BlockLine, count: number): void {
  let left = count
  for (const node of $openingText(line)) {
    if (left === 0) return
    const size = node.getTextContentSize()
    if (size <= left) {
      // Takes a link with it when this was all the link held.
      node.remove()
      left -= size
      continue
    }
    node.spliceText(0, left, '')
    for (const point of [selection.anchor, selection.focus]) {
      if (point.key === node.getKey()) point.set(point.key, Math.max(0, point.offset - left), 'text')
    }
    return
  }
}

/** Toggle `marker` on every one of `lines`, by the source view's rule: off only when all have it. */
function $toggleLinePrefix(selection: RangeSelection, lines: BlockLine[], marker: string): void {
  const marked = lines.every((line) =>
    $openingText(line).map((node) => node.getTextContent()).join('').startsWith(marker),
  )
  if (marked) {
    for (const line of lines) $removeFromLineStart(selection, line, marker.length)
    return
  }

  // A caret on an empty line has no text to stay with, so it is put after the marker.
  const { anchor } = selection
  const caretLine = selection.isCollapsed() && anchor.type === 'element'
    ? lines.find((line) => line.nodes.length === 0 && line.block.is(anchor.getNode()) && line.index === anchor.offset)
    : undefined
  for (const line of lines) {
    const node = $insertAtLineStart(line, marker)
    if (line === caretLine) node.selectEnd()
  }
}

/** Register every formatting command on `editor`; returns the unregister. */
export function registerFormattingCommands(editor: LexicalEditor): () => void {
  const unregisterHeading = editor.registerCommand(
    INSERT_HEADING_COMMAND,
    (tag: HeadingTagType) => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        $setBlocksType(selection, () => $createHeadingNode(tag))
      }
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterUL = editor.registerCommand(
    INSERT_UNORDERED_LIST_COMMAND,
    () => {
      $insertList('bullet')
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterOL = editor.registerCommand(
    INSERT_ORDERED_LIST_COMMAND,
    () => {
      $insertList('number')
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterBlockquote = editor.registerCommand(
    INSERT_BLOCKQUOTE_COMMAND,
    () => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) {
        $setBlocksType(selection, () => $createQuoteNode())
      }
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterDelimiter = editor.registerCommand(
    APPLY_DELIMITER_COMMAND,
    (delimiter: TemplateDelimiter) => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return false

      if (delimiter.kind === 'wrap') {
        // Wrap toggles around the SELECTION (preserving the rest of the block's
        // nodes/formatting). The string + cursor are computed by the shared
        // transform over a mini flat model of just the selected text.
        const { prefix, suffix } = delimiterToPrefixSuffix(delimiter)
        const selectedText = selection.getTextContent()
        const { value: newText, cursor } = toggleWrap(
          { value: selectedText, start: 0, end: selectedText.length },
          prefix,
          suffix,
        )
        selection.insertRawText(newText)

        // Only the insert-into-empty-selection case needs the cursor pulled
        // back from the end (to sit between the delimiters). For wrap/unwrap,
        // `cursor` is at the end of the inserted run, so insertRawText's
        // default placement is already correct.
        const fromEnd = newText.length - cursor
        if (fromEnd > 0) {
          const updated = $getSelection()
          if ($isRangeSelection(updated)) {
            const nodes = updated.getNodes()
            const lastNode = nodes[nodes.length - 1]
            if (lastNode && lastNode.getType() === 'text') {
              const pos = (lastNode as TextNode).getTextContentSize() - fromEnd
              updated.setTextNodeRange(lastNode as TextNode, pos, lastNode as TextNode, pos)
            }
          }
        }
        return true
      }

      // linePrefix / tagPrefix style the WHOLE line. Only the start of a line is
      // edited, so the rest of the block keeps its formatting and links.
      const root = $getRoot()
      if (root.isEmpty() && $isRootNode(selection.anchor.getNode())) {
        // The composer clears to a document with no block at all.
        const paragraph = $createParagraphNode()
        root.append(paragraph)
        paragraph.select()
      }
      const current = $getSelection()
      if (!$isRangeSelection(current)) return false

      const range = $selectedRange(current)
      if (delimiter.kind === 'linePrefix') {
        const lines = $selectedPrefixLines(range)
        if (lines.length === 0) return false
        $toggleLinePrefix(current, lines, delimiter.marker)
        return true
      }

      const block = $prefixBlockOf(range.from, range)
      if (!block) return false
      const lines = $linesOf(block)
      const line = lines[Math.max($lineIndexAt(lines, range.first), 0)]
      const tag = $insertAtLineStart(line, delimiter.open + delimiter.close)
      tag.select(delimiter.open.length, delimiter.open.length)
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterCodeBlock = editor.registerCommand(
    TOGGLE_CODE_BLOCK_COMMAND,
    () => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return false

      // With a non-collapsed selection, toggle inline code formatting
      if (!selection.isCollapsed()) {
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'code')
        return true
      }

      // Collapsed cursor: toggle code block
      const anchorNode = selection.anchor.getNode()
      const codeBlock = anchorNode.getParent()

      if (codeBlock && $isCodeNode(codeBlock)) {
        // Exit the code block: convert its text content to a paragraph
        const text = codeBlock.getTextContent()
        const paragraph = $createParagraphNode()
        if (text) {
          paragraph.append($createTextNode(text))
        }
        codeBlock.replace(paragraph)
        paragraph.selectEnd()
      } else {
        // Enter a code block: convert current block to CodeNode
        $setBlocksType(selection, () => $createCodeNode())
      }
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterIndent = editor.registerCommand(
    INDENT_LIST_ITEM_COMMAND,
    () => {
      $restoreSelection()
      if (!$selectionIsInListItem()) return true
      editor.dispatchCommand(INDENT_CONTENT_COMMAND, undefined)
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  const unregisterOutdent = editor.registerCommand(
    OUTDENT_LIST_ITEM_COMMAND,
    () => {
      $restoreSelection()
      if (!$selectionIsInListItem()) return true
      editor.dispatchCommand(OUTDENT_CONTENT_COMMAND, undefined)
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  // Tab nests a list item, Shift+Tab lifts it — but only inside a list.
  // Everywhere else Tab is left to the browser so it still moves focus out
  // of the editor, which keyboard users depend on.
  const unregisterTab = editor.registerCommand(
    KEY_TAB_COMMAND,
    (event: KeyboardEvent) => {
      if (!$selectionIsInListItem()) return false
      event.preventDefault()
      editor.dispatchCommand(
        event.shiftKey ? OUTDENT_CONTENT_COMMAND : INDENT_CONTENT_COMMAND,
        undefined,
      )
      return true
    },
    COMMAND_PRIORITY_NORMAL,
  )

  return () => {
    unregisterHeading()
    unregisterUL()
    unregisterOL()
    unregisterBlockquote()
    unregisterDelimiter()
    unregisterCodeBlock()
    unregisterIndent()
    unregisterOutdent()
    unregisterTab()
  }
}
