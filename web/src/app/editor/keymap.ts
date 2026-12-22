/**
 * What the keys do in the editor's blocks: Enter, Shift+Enter, Backspace at
 * the start of a block, Tab in a list, and the format chords. The port of
 * what Lexical's rich-text, list and code nodes do on those keys in React's
 * editor, on the Lexical-shaped schema (`schema.ts`).
 *
 * Sending (Enter in the composer) is not here: it is the host's, bound ahead
 * of these in `rich-editor.ts`.
 */

import { chainCommands, splitBlock } from 'prosemirror-commands'
import type { Node as PMNode } from 'prosemirror-model'
import { TextSelection, type Command } from 'prosemirror-state'

import {
  blockText,
  indentListItem,
  inlineOfText,
  itemToParagraph,
  leaveListFromEmptyItem,
  liftNestedItem,
  outdentListItem,
  selectionInListItem,
  toggleFormat,
} from './commands'
import { shortcutOnEnter } from './input-rules'
import { editorSchema } from './schema'

const { nodes: N, marks: M } = editorSchema

/**
 * Enter on a blank last line of a code block leaves the block: the blank line
 * goes and a paragraph opens after the block (`KeyboardPlugin`'s code block
 * escape, which the composer runs before it decides whether Enter sends).
 *
 * The conditions are React's: a caret, at the very end of a code block that
 * has at least two lines, the last of them empty or white space. Only the
 * last line's white space and one line break are removed.
 */
export const escapeCodeBlock: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type !== N['code_block']) return false
  if ($from.parentOffset !== $from.parent.content.size) return false
  const text = $from.parent.textContent
  const lines = text.split('\n')
  if (lines.length < 2 || lines[lines.length - 1].trim() !== '') return false

  if (dispatch) {
    const withoutTail = text.replace(/[^\S\n]*$/, '')
    const kept = withoutTail.endsWith('\n') ? withoutTail.slice(0, -1) : withoutTail
    const end = $from.end()
    const tr = state.tr
    if (kept.length < text.length) tr.delete(end - (text.length - kept.length), end)
    const after = tr.mapping.map($from.after())
    tr.insert(after, N['paragraph'].create())
    tr.setSelection(TextSelection.create(tr.doc, after + 1))
    dispatch(tr.scrollIntoView())
  }
  return true
}

/**
 * Enter at the end of a code block that already ends in two empty lines
 * leaves the block for a paragraph, the two lines removed
 * (`$exitCodeNodeOnEnter`).
 */
const leaveCodeBlockAtEnd: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if ($from.parent.type !== N['code_block']) return false
  const text = $from.parent.textContent
  if (!empty || $from.parentOffset !== text.length || !text.endsWith('\n\n')) return false
  if (dispatch) {
    const end = $from.end()
    const tr = state.tr.delete(end - 2, end)
    const after = tr.mapping.map($from.after())
    tr.insert(after, N['paragraph'].create())
    tr.setSelection(TextSelection.create(tr.doc, after + 1))
    dispatch(tr.scrollIntoView())
  }
  return true
}

/**
 * A new line in a code block (`CodeNode.insertNewAfter`). Typed, it starts
 * with the spaces and tabs the caret's line starts with, as far as the
 * caret. Pasted, it starts with nothing: pasted text brings its own.
 */
function newCodeLine(copyIndent: boolean): Command {
  return (state, dispatch) => {
    const { $from, from, to } = state.selection
    if ($from.parent.type !== N['code_block']) return false
    if (dispatch) {
      const text = $from.parent.textContent
      const lineStart = text.lastIndexOf('\n', $from.parentOffset - 1) + 1
      const indent = copyIndent ? (/^[ \t]*/.exec(text.slice(lineStart, $from.parentOffset))?.[0] ?? '') : ''
      dispatch(state.tr.insertText(`\n${indent}`, from, to).scrollIntoView())
    }
    return true
  }
}

/** Enter in a list item: a new item after it, unchecked in a check list. */
const enterInListItem: Command = (state, dispatch) => {
  const { $from, $to } = state.selection
  if ($from.parent.type !== N['list_item'] || !$from.sameParent($to)) return false
  if (dispatch) {
    const checked = $from.parent.attrs['checked'] === null ? null : false
    const tr = state.tr.deleteSelection()
    tr.split(tr.mapping.map($from.pos), 1, [{ type: N['list_item'], attrs: { checked } }])
    dispatch(tr.scrollIntoView())
  }
  return true
}

/**
 * Enter in a heading or a quote. A quote always goes on in a paragraph. A
 * heading does at its end; in its middle the rest stays a heading; at its
 * start a paragraph opens above it.
 */
const enterInHeadingOrQuote: Command = (state, dispatch) => {
  const { $from, $to } = state.selection
  const block = $from.parent
  if ((block.type !== N['heading'] && block.type !== N['quote']) || !$from.sameParent($to)) return false
  if (!dispatch) return true

  const tr = state.tr
  if (block.type === N['heading'] && state.selection.empty && $from.parentOffset === 0 && block.content.size > 0) {
    tr.insert($from.before(), N['paragraph'].create())
    dispatch(tr.scrollIntoView())
    return true
  }
  tr.deleteSelection()
  const at = tr.mapping.map($from.pos)
  const atEnd = tr.doc.resolve(at).parentOffset === tr.doc.resolve(at).parent.content.size
  const next = block.type === N['quote'] || atEnd ? { type: N['paragraph'] } : { type: block.type, attrs: block.attrs }
  tr.split(at, 1, [next])
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * A new block at the caret (Lexical's `insertParagraph`): what Enter does
 * once nothing has claimed it.
 */
export const insertParagraph: Command = chainCommands(
  leaveCodeBlockAtEnd,
  newCodeLine(true),
  enterInListItem,
  enterInHeadingOrQuote,
  splitBlock,
)

/** The new block a newline in pasted text makes: the same, but for a code block's indentation. */
export const insertPastedParagraph: Command = chainCommands(
  leaveCodeBlockAtEnd,
  newCodeLine(false),
  enterInListItem,
  enterInHeadingOrQuote,
  splitBlock,
)

/**
 * Enter, wherever the caret is. A typed block marker that waits for Enter
 * makes its block first. Then an empty list item ends its list
 * (`@lexical/list`'s handler of the paragraph command), which pasted text
 * does not do.
 */
export const enter: Command = chainCommands(shortcutOnEnter, leaveListFromEmptyItem, insertParagraph)

/** Shift+Enter: a line break; in a code block, a new line. In a link, the link is split around it. */
export const insertLineBreak: Command = (state, dispatch) => {
  const { $from, from, to } = state.selection
  if (dispatch) {
    if ($from.parent.type === N['code_block']) {
      dispatch(state.tr.insertText('\n', from, to).scrollIntoView())
    } else {
      // The break takes the format of the text around it, but never its
      // link: Lexical's link ends before a line break and begins again after.
      const marks = (state.storedMarks ?? $from.marks()).filter((mark) => mark.type !== M['link'])
      dispatch(state.tr.replaceSelectionWith(N['line_break'].create(null, null, marks), false).scrollIntoView())
    }
  }
  return true
}

/** The block a Backspace at the start of the next block joins: the last line of `node`, however deep. */
function lastTextblock(node: PMNode, pos: number): { node: PMNode; pos: number } {
  let at = pos
  let current = node
  while (!current.isTextblock) {
    const last = current.lastChild as PMNode
    at += current.nodeSize - 1 - last.nodeSize
    current = last
  }
  return { node: current, pos: at }
}

/**
 * Backspace with the caret at the start of a block (Lexical's
 * `deleteCharacter` where there is no text to delete).
 *
 * In a list item, the item leaves: an item of a nested list is lifted a
 * level, an item of an outermost list becomes a paragraph (`@lexical/list`'s
 * Backspace handler, which runs first).
 *
 * In any other block that stands directly in the document:
 *  - after an empty block, that empty block goes and this one stays what it is;
 *  - after any other block, this block's content joins the end of that
 *    block's last line (the last item of a list, the text of a code block),
 *    and takes its type;
 *  - after a table, nothing happens;
 *  - first in the document, the block collapses (`collapseAtStart`): a quote
 *    or a code block becomes a paragraph, and so does an empty heading. A
 *    heading with text stays a heading.
 */
export const collapseBlockAtStart: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parentOffset !== 0) return false
  const block = $from.parent
  if (block.type === N['list_item']) {
    return liftNestedItem(state, dispatch, view) || itemToParagraph(state, dispatch, view)
  }
  if ($from.depth !== 1) return false
  const pos = $from.before()
  const index = $from.index(0)

  if (index === 0) {
    if (block.type === N['paragraph']) return false
    if (block.type === N['heading'] && block.content.size > 0) return true
    if (dispatch) {
      const content = block.type === N['code_block'] ? inlineOfText(block.textContent) : block.content
      const tr = state.tr.replaceWith(pos, pos + block.nodeSize, N['paragraph'].create(null, content))
      tr.setSelection(TextSelection.create(tr.doc, pos + 1))
      dispatch(tr.scrollIntoView())
    }
    return true
  }

  const previous = state.doc.child(index - 1)
  if (previous.type === N['table']) return true
  if (!dispatch) return true
  const target = lastTextblock(previous, pos - previous.nodeSize)
  const tr = state.tr
  if (target.node === previous && target.node.content.size === 0 && block.content.size > 0) {
    tr.delete(target.pos, target.pos + target.node.nodeSize)
    tr.setSelection(TextSelection.create(tr.doc, target.pos + 1))
  } else {
    const end = target.pos + 1 + target.node.content.size
    const text = blockText(block)
    const content =
      target.node.type === N['code_block']
        ? text === ''
          ? []
          : [editorSchema.text(text)]
        : block.type === N['code_block']
          ? inlineOfText(block.textContent)
          : block.content
    tr.delete(pos, pos + block.nodeSize)
    tr.insert(end, content)
    tr.setSelection(TextSelection.create(tr.doc, end))
  }
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * Tab nests a list item and Shift+Tab lifts it, in a list only. Anywhere else
 * Tab is the browser's, so it still moves focus out of the editor, which
 * keyboard users depend on.
 */
export const tabInList: Command = (state, dispatch, view) =>
  selectionInListItem(state) ? indentListItem(state, dispatch, view) : false

export const shiftTabInList: Command = (state, dispatch, view) =>
  selectionInListItem(state) ? outdentListItem(state, dispatch, view) : false

/** The format chords Lexical's rich text answers. */
export const formatKeys: Record<string, Command> = {
  'Mod-b': toggleFormat('bold'),
  'Mod-i': toggleFormat('italic'),
  'Mod-u': toggleFormat('underline'),
}
