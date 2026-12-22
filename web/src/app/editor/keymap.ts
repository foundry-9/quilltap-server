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
import { TextSelection, type Command } from 'prosemirror-state'

import {
  indentListItem,
  itemToParagraph,
  leaveListFromEmptyItem,
  liftNestedItem,
  outdentListItem,
  selectionInListItem,
  toggleFormat,
} from './commands'
import { editorSchema } from './schema'

const { nodes: N } = editorSchema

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
 * Enter in a code block (`CodeNode.insertNewAfter`): a new line that starts
 * with the tabs the caret's line starts with; or, at the end of a block that
 * already ends in two empty lines, out of the block into a paragraph, the two
 * lines removed.
 */
const enterInCodeBlock: Command = (state, dispatch) => {
  const { $from, empty, from, to } = state.selection
  if ($from.parent.type !== N['code_block']) return false
  const text = $from.parent.textContent

  if (empty && $from.parentOffset === text.length && text.endsWith('\n\n')) {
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

  if (dispatch) {
    const lineStart = text.lastIndexOf('\n', $from.parentOffset - 1) + 1
    const tabs = /^\t*/.exec(text.slice(lineStart))?.[0] ?? ''
    dispatch(state.tr.insertText(`\n${tabs}`, from, to).scrollIntoView())
  }
  return true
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

/** Enter, wherever the caret is. */
export const enter: Command = chainCommands(
  enterInCodeBlock,
  leaveListFromEmptyItem,
  enterInListItem,
  enterInHeadingOrQuote,
  splitBlock,
)

/** Shift+Enter: a line break; in a code block, a new line. */
export const insertLineBreak: Command = (state, dispatch) => {
  const { $from, from, to } = state.selection
  if (dispatch) {
    if ($from.parent.type === N['code_block']) {
      dispatch(state.tr.insertText('\n', from, to).scrollIntoView())
    } else {
      dispatch(state.tr.replaceSelectionWith(N['line_break'].create(), true).scrollIntoView())
    }
  }
  return true
}

/**
 * Backspace with the caret at the start of a block that is not a paragraph
 * (Lexical's `collapseAtStart`): a heading, a quote or a code block becomes a
 * paragraph; an item of a nested list is lifted a level; an item of an
 * outermost list becomes a paragraph.
 */
export const collapseBlockAtStart: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parentOffset !== 0) return false
  const block = $from.parent
  if (block.type === N['list_item']) {
    return liftNestedItem(state, dispatch, view) || itemToParagraph(state, dispatch, view)
  }
  if ($from.depth !== 1) return false
  if (block.type !== N['heading'] && block.type !== N['quote'] && block.type !== N['code_block']) return false
  if (dispatch) {
    const pos = $from.before()
    const content =
      block.type === N['code_block']
        ? block.textContent.split('\n').flatMap((line, index) => [
            ...(index > 0 ? [N['line_break'].create()] : []),
            ...(line === '' ? [] : [editorSchema.text(line)]),
          ])
        : block.content
    const tr = state.tr.replaceWith(pos, pos + block.nodeSize, N['paragraph'].create(null, content))
    tr.setSelection(TextSelection.create(tr.doc, pos + 1))
    dispatch(tr.scrollIntoView())
  }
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
