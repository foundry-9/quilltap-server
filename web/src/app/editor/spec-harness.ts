/**
 * For the editor's specs: Markdown in, a command or keys, Markdown out.
 *
 * A document is written as Markdown with `‸` where the caret is (two of them
 * for a selection). It is loaded and saved through the codec, so a spec reads
 * as "this Markdown, this key, that Markdown", which is the terms the editor
 * is held to.
 */

import { history } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { baseKeymap } from 'prosemirror-commands'
import type { Node as PMNode } from 'prosemirror-model'
import { EditorState, TextSelection, type Command, type Plugin } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'

import { MarkdownCodec } from '@/lib/editor/markdown-codec'

import { clipboardProps } from './clipboard'
import { markdownInputRules } from './input-rules'
import { listMergePlugin } from './list-merge'
import { collapseBlockAtStart, enter, formatKeys, insertLineBreak, shiftTabInList, tabInList } from './keymap'
import { docFromTree, treeFromDoc } from './tree'

export const CARET = '‸'

const codec = new MarkdownCodec()

// jsdom has no layout for a Range, which ProseMirror asks for when a
// transaction scrolls the caret into view. A real browser always answers.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (): DOMRectList {
    return { length: 0, item: () => null, [Symbol.iterator]: () => [][Symbol.iterator]() } as unknown as DOMRectList
  }
  Range.prototype.getBoundingClientRect = function (): DOMRect {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => '' } as DOMRect
  }
}

/** The editor's own keys, as `rich-editor.ts` binds them. */
export function editorPlugins(extra: readonly Plugin[] = []): Plugin[] {
  return [
    markdownInputRules(),
    listMergePlugin(),
    ...extra,
    history(),
    keymap({
      Backspace: collapseBlockAtStart,
      Enter: enter,
      'Shift-Enter': insertLineBreak,
      Tab: tabInList,
      'Shift-Tab': shiftTabInList,
      ...formatKeys,
    }),
    keymap(baseKeymap),
  ]
}

/** The state for `markdown`, its `‸` marks taken out and made the selection. */
export function stateOf(markdown: string, plugins: readonly Plugin[] = editorPlugins()): EditorState {
  const doc = docFromTree(codec.load(markdown))
  let state = EditorState.create({ doc, plugins: [...plugins] })
  const marks: number[] = []
  for (;;) {
    let found = -1
    state.doc.descendants((node, pos) => {
      if (found !== -1 || !node.isText) return
      const index = (node.text ?? '').indexOf(CARET)
      if (index !== -1) found = pos + index
    })
    if (found === -1) break
    // Setting the document up is not an edit to undo.
    state = state.apply(state.tr.delete(found, found + 1).setMeta('addToHistory', false))
    marks.push(found)
  }
  if (marks.length > 0) {
    const anchor = marks[0]
    const head = marks[1] ?? anchor
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)))
  }
  return state
}

/** The Markdown `doc` saves as. */
export function markdownOf(doc: PMNode): string {
  return codec.save(treeFromDoc(doc))
}

/** The Markdown of `state`, with `‸` where the selection is. */
export function shown(state: EditorState): string {
  const { from, to } = state.selection
  let tr = state.tr.insertText(CARET, to)
  if (from !== to) tr = tr.insertText(CARET, from)
  return markdownOf(tr.doc)
}

/** Run `command` on `markdown`; the Markdown after, caret shown, or null when it did not apply. */
export function run(markdown: string, command: Command): string | null {
  let state = stateOf(markdown)
  const applied = command(state, (tr) => {
    state = state.apply(tr)
  })
  return applied ? shown(state) : null
}

/** A live view on `markdown`, on an element of its own. */
export function viewOf(markdown: string, plugins: readonly Plugin[] = editorPlugins()): EditorView {
  return new EditorView(document.createElement('div'), { state: stateOf(markdown, plugins), ...clipboardProps() })
}

/** Type `text` a character at a time, as the keyboard would. */
export function type(view: EditorView, text: string): void {
  for (const char of text) {
    const { from, to } = view.state.selection
    const handled = view.someProp('handleTextInput', (handle) => handle(view, from, to, char, () => view.state.tr.insertText(char, from, to)))
    if (!handled) view.dispatch(view.state.tr.insertText(char, from, to))
  }
}

/** Press a key. Returns whether the editor took it. */
export function press(view: EditorView, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  return view.someProp('handleKeyDown', (handle) => handle(view, event)) === true
}
