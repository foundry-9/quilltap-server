/**
 * The editor's formatting commands: what the formatting toolbar and the
 * keyboard ask of it. The port of `FormattingCommandPlugin`
 * (`components/chat/lexical/plugins/FormattingCommandPlugin.tsx`) and of the
 * Lexical commands it leans on (`$setBlocksType`, `$insertList`, list indent
 * and outdent), on the editor's Lexical-shaped schema (`schema.ts`).
 *
 * Each is a ProseMirror command. A host runs one through the editor's
 * `runCommand`.
 */

import { toggleMark } from 'prosemirror-commands'
import { Fragment, type Attrs, type Mark, type Node as PMNode, type NodeType } from 'prosemirror-model'
import { TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state'

import { delimiterToPrefixSuffix } from '@/lib/chat/delimiter-affixes'
import { insertTagPrefix, toggleLinePrefix, toggleWrap } from '@/lib/chat/text-transforms'
import type { TemplateDelimiter } from '@/lib/schemas/template.types'

import {
  contentItems,
  contentStart,
  indentItem,
  leaveNestedList,
  outdentItem,
  readList,
  writeList,
  type ModelItem,
} from './list-model'
import { editorSchema } from './schema'

const { nodes: N, marks: M } = editorSchema

export type TextFormat =
  | 'bold'
  | 'italic'
  | 'strikethrough'
  | 'underline'
  | 'code'
  | 'subscript'
  | 'superscript'
  | 'highlight'

export type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
export type ListType = 'bullet' | 'number' | 'check'

// ---------------------------------------------------------------------------
// Content of one kind of block as the content of another
// ---------------------------------------------------------------------------

/** The text of a block as Lexical reads it: a line break is a newline, a chip its Markdown (the schema's `leafText`). */
export function blockText(node: PMNode): string {
  return node.textContent
}

/** Text as inline content: each newline a line break. */
export function inlineOfText(text: string, marks: readonly Mark[] = []): PMNode[] {
  const out: PMNode[] = []
  text.split('\n').forEach((line, index) => {
    if (index > 0) out.push(N['line_break'].create(null, null, marks))
    if (line !== '') out.push(editorSchema.text(line, marks))
  })
  return out
}

function inlineOf(node: PMNode): Fragment {
  return node.type === N['code_block'] ? Fragment.from(inlineOfText(node.textContent)) : node.content
}

function converted(node: PMNode, type: NodeType, attrs: Attrs | null): PMNode {
  if (type === N['code_block']) {
    const text = blockText(node)
    return type.create(attrs, text === '' ? null : editorSchema.text(text))
  }
  return type.create(attrs, inlineOf(node))
}

// ---------------------------------------------------------------------------
// The blocks a selection touches, and the selection across a rewrite of them
// ---------------------------------------------------------------------------

interface Target {
  pos: number
  node: PMNode
  parent: PMNode
}

function selectedTextblocks(state: EditorState): Target[] {
  const { from, to } = state.selection
  const out: Target[] = []
  state.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isTextblock) return true
    if (parent) out.push({ pos, node, parent })
    return false
  })
  return out
}

/**
 * Keeps the caret in the text it was in while blocks are replaced around it.
 * A replaced block reports where its content now begins; the selection's ends
 * that sat in it are put back at the same offset into that content.
 */
class SelectionKeeper {
  private readonly moved: Array<{ end: 'anchor' | 'head'; pos: number; step: number }> = []

  constructor(private readonly state: EditorState) {}

  /** The block whose content began at `oldStart` (size `oldSize`) now begins at `newStart`. */
  blockMoved(tr: Transaction, oldStart: number, oldSize: number, newStart: number, newSize: number): void {
    for (const end of ['anchor', 'head'] as const) {
      const at = this.state.selection[end]
      if (at < oldStart || at > oldStart + oldSize) continue
      this.moved.push({ end, pos: newStart + Math.min(at - oldStart, newSize), step: tr.steps.length })
    }
  }

  apply(tr: Transaction): void {
    const resolve = (end: 'anchor' | 'head'): number => {
      const moved = this.moved.find((entry) => entry.end === end)
      if (moved) return tr.mapping.slice(moved.step).map(moved.pos)
      return tr.mapping.map(this.state.selection[end])
    }
    const anchor = resolve('anchor')
    const head = resolve('head')
    try {
      tr.setSelection(TextSelection.create(tr.doc, anchor, head))
    } catch {
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(head, tr.doc.content.size))))
    }
  }
}

/**
 * Apply `tr` to `state` and return the state that results, with whatever a
 * plugin appended to it (the list merge) added to `tr` itself, so a command
 * that builds one transaction in several stages stays in step with the
 * document each stage really leaves.
 */
export function settle(state: EditorState, tr: Transaction): EditorState {
  const { state: next, transactions } = state.applyTransaction(tr)
  for (const appended of transactions.slice(1)) {
    for (const step of appended.steps) tr.step(step)
  }
  return next
}

/** True when the item at `pos` is in a list that stands directly in the document. */
function inOutermostList(doc: PMNode, pos: number): boolean {
  return doc.resolve(pos).depth === 1
}

/**
 * Replace the list item at `pos` (in an outermost list) with `block`, standing
 * where the item stood (`ListItemNode.replace`): before the list for its
 * first item, after it for its last, and between two lists for one in the
 * middle. What Lexical does with the items after it depends on who asks:
 *  - `replace` (`ListItemNode.replace`, a block button): after a first item
 *    they stay the list they were; after a middle one they go into a copy;
 *  - `collapse` (`ListItemNode.collapseAtStart`, Backspace): always a copy;
 *  - `enter` (`$handleListInsertParagraph`): a copy numbered from one.
 * A copy keeps the list's type and first number, and is written with `-`.
 * Returns where the block's content begins.
 */
function replaceItemWithBlock(tr: Transaction, pos: number, block: PMNode, mode: 'replace' | 'collapse' | 'enter'): number {
  const $pos = tr.doc.resolve(pos)
  const list = $pos.parent
  const index = $pos.index()
  const listPos = $pos.before()
  const before: PMNode[] = []
  const after: PMNode[] = []
  list.forEach((child, _offset, at) => {
    if (at < index) before.push(child)
    else if (at > index) after.push(child)
  })
  const out: PMNode[] = []
  if (before.length > 0) out.push(list.copy(Fragment.from(before)))
  const start = listPos + (before.length > 0 ? out[0].nodeSize : 0) + 1
  out.push(block)
  if (after.length > 0) {
    const same = mode === 'replace' && before.length === 0
    const start = mode === 'enter' ? 1 : (list.attrs['start'] as number)
    out.push(same ? list.copy(Fragment.from(after)) : N['list'].create({ ...list.attrs, start, marker: null }, after))
  }
  tr.replaceWith(listPos, listPos + list.nodeSize, out)
  return start
}

// ---------------------------------------------------------------------------
// Text formats
// ---------------------------------------------------------------------------

/** Toggle a text format on the selection, or for what is typed next (`FORMAT_TEXT_COMMAND`). */
export function toggleFormat(format: TextFormat): Command {
  const mark = M[format]
  const caret = toggleMark(mark)
  return (state, dispatch, view) => {
    const { from, to, empty } = state.selection
    if (empty) return caret(state, dispatch, view)
    // Lexical's `$formatText`: the format comes off only when every piece of
    // selected text has it; when some has it and some has not, all of it gets it.
    let any = false
    let all = true
    state.doc.nodesBetween(from, to, (node, _pos, parent) => {
      if (!node.isText) return true
      if (!parent || !parent.type.allowsMarkType(mark)) return false
      any = true
      if (!mark.isInSet(node.marks)) all = false
      return false
    })
    if (!any) return false
    if (dispatch) {
      const tr = state.tr
      if (all) {
        tr.removeMark(from, to, mark)
      } else {
        tr.addMark(from, to, mark.create())
        if (format === 'subscript') tr.removeMark(from, to, M['superscript'])
        if (format === 'superscript') tr.removeMark(from, to, M['subscript'])
      }
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// ---------------------------------------------------------------------------
// Block types
// ---------------------------------------------------------------------------

/**
 * Make every block the selection touches a block of `type` (`$setBlocksType`).
 * A list item leaves its list to become one, a nested item lifted all the way
 * out first (`ListItemNode.replace` sets its indent to nothing). A block
 * inside a table is left as it is: a cell can hold nothing else here.
 */
function setBlocks(type: NodeType, attrs: Attrs | null): Command {
  const convert = setTopBlocks(type, attrs)
  return (state, dispatch) => {
    const nested = selectedTextblocks(state).some(
      (target) => target.node.type === N['list_item'] && !inOutermostList(state.doc, target.pos),
    )
    if (!nested) return convert(state, dispatch)
    // Lift the nested items out, then convert what the selection touches in
    // the document that leaves, all in the one transaction.
    let lifted: Transaction | null = null
    rearrangeLists(
      state,
      (tr) => (lifted = tr),
      (selected) =>
        selected.forEach((item) => {
          while (item.parent.parent) outdentItem(item)
        }),
    )
    if (!lifted) return false
    const tr: Transaction = lifted
    const middle = settle(state, tr)
    let done = false
    convert(middle, (second) => {
      const end = settle(middle, second)
      for (const step of second.steps) tr.step(step)
      tr.setSelection(TextSelection.create(tr.doc, end.selection.anchor, end.selection.head))
      done = true
    })
    if (!done) return false
    if (dispatch) dispatch(tr.scrollIntoView())
    return true
  }
}

function setTopBlocks(type: NodeType, attrs: Attrs | null): Command {
  return (state, dispatch) => {
    const targets = selectedTextblocks(state).filter(
      (target) =>
        target.parent.type === N['doc'] ||
        (target.node.type === N['list_item'] && inOutermostList(state.doc, target.pos)),
    )
    if (targets.length === 0) return false
    if (!dispatch) return true

    const tr = state.tr
    const keeper = new SelectionKeeper(state)
    for (const target of [...targets].reverse()) {
      const block = converted(target.node, type, attrs)
      let start: number
      if (target.parent.type === N['doc']) {
        tr.replaceWith(target.pos, target.pos + target.node.nodeSize, block)
        start = target.pos + 1
      } else {
        start = replaceItemWithBlock(tr, target.pos, block, 'replace')
      }
      keeper.blockMoved(tr, target.pos + 1, target.node.content.size, start, block.content.size)
    }
    keeper.apply(tr)
    dispatch(tr.scrollIntoView())
    return true
  }
}

/** `INSERT_HEADING_COMMAND`. */
export function setHeading(tag: HeadingTag): Command {
  return setBlocks(N['heading'], { tag })
}

/** `INSERT_BLOCKQUOTE_COMMAND`. */
export const setBlockquote: Command = setBlocks(N['quote'], null)

/** A plain paragraph (Lexical's `$setBlocksType` with a paragraph). */
export const setParagraph: Command = setBlocks(N['paragraph'], null)

/** True when the caret's block is a fenced code block. */
export function selectionInCodeBlock(state: EditorState): boolean {
  return state.selection.$from.parent.type === N['code_block']
}

/**
 * `TOGGLE_CODE_BLOCK_COMMAND`: with text selected, toggle inline code; with a
 * caret, leave the code block it is in for a paragraph, or make its block one.
 */
export const toggleCodeBlock: Command = (state, dispatch, view) => {
  if (!state.selection.empty) return toggleFormat('code')(state, dispatch, view)
  const { $from } = state.selection
  if ($from.parent.type === N['code_block']) {
    if (dispatch) {
      const paragraph = N['paragraph'].create(null, inlineOf($from.parent))
      const pos = $from.before()
      const tr = state.tr.replaceWith(pos, pos + $from.parent.nodeSize, paragraph)
      tr.setSelection(TextSelection.create(tr.doc, pos + 1 + paragraph.content.size))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
  return setBlocks(N['code_block'], null)(state, dispatch, view)
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function isListOf(node: PMNode | null | undefined, listType: ListType): node is PMNode {
  return !!node && node.type === N['list'] && node.attrs['listType'] === listType
}

function itemFor(listType: ListType, content: Fragment): PMNode {
  return N['list_item'].create({ checked: listType === 'check' ? false : null }, content)
}

/**
 * Put the block at `pos` (a child of the document) into a list of `listType`:
 * the end of a list of that type before it, the start of one after it, or a
 * new list (`$createListOrMerge`). Returns where the new item's content begins.
 */
function blockIntoList(tr: Transaction, pos: number, node: PMNode, listType: ListType, marker: string | null, start: number): number {
  const $pos = tr.doc.resolve(pos)
  const index = $pos.index()
  const previous = index > 0 ? tr.doc.child(index - 1) : null
  const next = index < tr.doc.childCount - 1 ? tr.doc.child(index + 1) : null
  const item = itemFor(listType, inlineOf(node))
  const end = pos + node.nodeSize

  if (isListOf(previous, listType)) {
    tr.delete(pos, end)
    tr.insert(pos - 1, item)
    if (isListOf(next, listType)) tr.join(pos - 1 + item.nodeSize + 1)
    return pos
  }
  if (isListOf(next, listType)) {
    tr.delete(pos, end)
    tr.insert(pos + 1, item)
    return pos + 2
  }
  tr.replaceWith(pos, end, N['list'].create({ listType, start, marker }, item))
  return pos + 2
}

/**
 * `$insertList`: a block outside any list becomes an item of a list of
 * `listType`, joining a list of that type beside it; a block already in a
 * list changes that list's type.
 */
export function insertList(listType: ListType): Command {
  return (state, dispatch) => {
    const targets = selectedTextblocks(state).filter(
      (target) => target.parent.type === N['doc'] || target.node.type === N['list_item'],
    )
    if (targets.length === 0) return false
    if (!dispatch) return true

    const tr = state.tr
    const keeper = new SelectionKeeper(state)
    const retyped = new Set<number>()
    for (const target of [...targets].reverse()) {
      if (target.node.type === N['list_item']) {
        const listPos = tr.doc.resolve(target.pos).before()
        if (retyped.has(listPos)) continue
        retyped.add(listPos)
        const list = tr.doc.nodeAt(listPos) as PMNode
        // The list keeps its first number and loses its bullet (`$newListFrom`
        // copies it). Markup only, so nothing in the selection moves.
        tr.setNodeMarkup(listPos, null, { ...list.attrs, listType, marker: null })
        list.forEach((child, offset) => {
          if (child.type !== N['list_item']) return
          const checked = listType === 'check' ? child.attrs['checked'] === true : null
          tr.setNodeMarkup(listPos + 1 + offset, null, { checked })
        })
        continue
      }
      const start = blockIntoList(tr, target.pos, target.node, listType, null, 1)
      const size = target.node.type === N['code_block'] ? inlineOf(target.node).size : target.node.content.size
      keeper.blockMoved(tr, target.pos + 1, target.node.content.size, start, size)
    }
    keeper.apply(tr)
    dispatch(tr.scrollIntoView())
    return true
  }
}

/** `INSERT_UNORDERED_LIST_COMMAND`. */
export const insertBulletList: Command = insertList('bullet')
/** `INSERT_ORDERED_LIST_COMMAND`. */
export const insertNumberedList: Command = insertList('number')

/**
 * True when the selection touches a list item (`$selectionIsInListItem`).
 * Indenting is kept to lists: Markdown has no indented paragraph, so one
 * would vanish on the next save.
 */
export function selectionInListItem(state: EditorState): boolean {
  const { $from, $to } = state.selection
  if ($from.parent.type === N['list_item'] || $to.parent.type === N['list_item']) return true
  return selectedTextblocks(state).some((target) => target.node.type === N['list_item'])
}

/**
 * Run `change` over the model of each outermost list the selection touches
 * and write the lists back, keeping the caret in its item.
 */
function rearrangeLists(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  change: (selected: ModelItem[]) => ModelItem | null | void,
): boolean {
  const itemStarts = new Set(
    selectedTextblocks(state)
      .filter((target) => target.node.type === N['list_item'])
      .map((target) => target.pos + 1),
  )
  if (itemStarts.size === 0) return false
  if (!dispatch) return true

  const listPositions = new Set<number>()
  for (const start of itemStarts) listPositions.add(state.doc.resolve(start).before(1))

  const tr = state.tr
  const keeper = new SelectionKeeper(state)
  let caretItem: { pos: number; step: number } | null = null
  for (const listPos of [...listPositions].sort((a, b) => b - a)) {
    const list = state.doc.nodeAt(listPos) as PMNode
    const model = readList(list, listPos)
    const all = contentItems(model)
    const before = all.map((item) => ({ item, from: item.from as number, size: (item.node as PMNode).content.size }))
    const focus = change(all.filter((item) => item.from !== null && itemStarts.has(item.from)))
    tr.replaceWith(listPos, listPos + list.nodeSize, writeList(model))
    for (const entry of before) {
      const start = contentStart(model, listPos, entry.item)
      if (start !== null) keeper.blockMoved(tr, entry.from, entry.size, start, entry.size)
    }
    if (focus) {
      const start = contentStart(model, listPos, focus)
      if (start !== null) caretItem = { pos: start, step: tr.steps.length }
    }
  }
  if (caretItem) {
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.slice(caretItem.step).map(caretItem.pos)))
  } else {
    keeper.apply(tr)
  }
  dispatch(tr.scrollIntoView())
  return true
}

/**
 * `INDENT_LIST_ITEM_COMMAND`: nest the selected list items one level deeper.
 * Outside a list it does nothing, and says it has (so Tab is not handed on).
 */
export const indentListItem: Command = (state, dispatch) => {
  if (!selectionInListItem(state)) return true
  rearrangeLists(state, dispatch, (selected) => selected.forEach(indentItem))
  return true
}

/** `OUTDENT_LIST_ITEM_COMMAND`: lift the selected list items one level out. */
export const outdentListItem: Command = (state, dispatch) => {
  if (!selectionInListItem(state)) return true
  rearrangeLists(state, dispatch, (selected) => selected.forEach(outdentItem))
  return true
}

/** Lift the caret's nested item; false when it is not in a nested list. */
export const liftNestedItem: Command = (state, dispatch) => {
  const { $from } = state.selection
  if ($from.parent.type !== N['list_item'] || $from.depth <= 2) return false
  return rearrangeLists(state, dispatch, (selected) => selected.forEach(outdentItem))
}

/** An item with nothing in it but white space, which Lexical counts as empty. */
function isBlankItem(item: PMNode): boolean {
  let blank = true
  item.forEach((child) => {
    if (!child.isText || (child.text ?? '').trim() !== '') blank = false
  })
  return blank
}

/**
 * Enter in an empty list item ends the list there
 * (`$handleListInsertParagraph`): in an outermost list the item becomes a
 * paragraph after the items before it, and those after it go on in a new
 * list; in a nested list it becomes an item of the list outside.
 */
export const leaveListFromEmptyItem: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type !== N['list_item'] || !isBlankItem($from.parent)) return false
  if ($from.depth > 2) {
    return rearrangeLists(state, dispatch, (selected) => (selected[0] ? leaveNestedList(selected[0]) : null))
  }
  if (dispatch) {
    const tr = state.tr
    const start = replaceItemWithBlock(tr, $from.before(), N['paragraph'].create(), 'enter')
    tr.setSelection(TextSelection.create(tr.doc, start))
    dispatch(tr.scrollIntoView())
  }
  return true
}

/** The block the caret's item becomes when the item leaves an outermost list. */
export const itemToParagraph: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type !== N['list_item'] || $from.depth !== 2) return false
  if (dispatch) {
    const tr = state.tr
    const start = replaceItemWithBlock(tr, $from.before(), N['paragraph'].create(null, $from.parent.content), 'collapse')
    tr.setSelection(TextSelection.create(tr.doc, start + $from.parentOffset))
    dispatch(tr.scrollIntoView())
  }
  return true
}

// ---------------------------------------------------------------------------
// Roleplay delimiters
// ---------------------------------------------------------------------------

function marksAtSelection(state: EditorState): readonly Mark[] {
  const { $from } = state.selection
  if ($from.parent.type.spec.code) return []
  return state.storedMarks ?? $from.marks()
}

/**
 * `APPLY_DELIMITER_COMMAND`. The delimiters are literal text, not formatting,
 * so they are saved as the plain markers the template reads; the strings come
 * from the transforms the source text box uses (`lib/chat/text-transforms`).
 *  - `wrap`: toggle `open`…`close` around the selection, or insert the pair
 *    with the caret between.
 *  - `linePrefix`: toggle a marker at the start of the caret's block.
 *  - `tagPrefix`: insert `open` and `close` at the start of the block, the
 *    caret between.
 */
export function applyDelimiter(delimiter: TemplateDelimiter): Command {
  return (state, dispatch) => {
    const { from, to, $from } = state.selection

    if (delimiter.kind === 'wrap') {
      const { prefix, suffix } = delimiterToPrefixSuffix(delimiter)
      const selected = state.doc.textBetween(from, to, '\n\n')
      const { value, cursor } = toggleWrap({ value: selected, start: 0, end: selected.length }, prefix, suffix)
      if (dispatch) {
        const tr = state.tr
        const inCode = $from.parent.type === N['code_block']
        const content = inCode ? (value === '' ? [] : [editorSchema.text(value)]) : inlineOfText(value, marksAtSelection(state))
        tr.replaceWith(from, to, content)
        const end = tr.mapping.map(to)
        const fromEnd = value.length - cursor
        tr.setSelection(TextSelection.create(tr.doc, fromEnd > 0 ? end - fromEnd : end))
        dispatch(tr.scrollIntoView())
      }
      return true
    }

    // A line prefix or a tag styles the whole line, so it works on the caret's
    // block, whose content becomes the transformed plain text. Not in code.
    const block = $from.parent
    if ($from.depth !== 1 || !block.isTextblock || block.type === N['code_block']) return false
    const text = blockText(block)
    const result =
      delimiter.kind === 'linePrefix'
        ? toggleLinePrefix({ value: text, start: 0, end: text.length }, delimiter.marker)
        : insertTagPrefix({ value: text, start: 0, end: 0 }, delimiter.open, delimiter.close)
    if (dispatch) {
      const start = $from.start()
      const tr = state.tr.replaceWith(start, start + block.content.size, inlineOfText(result.value))
      tr.setSelection(TextSelection.create(tr.doc, start + Math.min(result.cursor, result.value.length)))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// ---------------------------------------------------------------------------
// Whole-document insertions
// ---------------------------------------------------------------------------

/**
 * Put `text` in a paragraph of its own at the top, an empty paragraph after
 * it (`ExternalControlPlugin`'s `prependText`).
 */
export function prependParagraph(text: string): Command {
  return (state, dispatch) => {
    if (dispatch) {
      dispatch(state.tr.insert(0, [N['paragraph'].create(null, inlineOfText(text)), N['paragraph'].create()]))
    }
    return true
  }
}

/** Insert literal text at the selection, in the format typing there would have. */
export function insertText(text: string): Command {
  return (state, dispatch) => {
    if (dispatch) dispatch(state.tr.insertText(text).scrollIntoView())
    return true
  }
}
