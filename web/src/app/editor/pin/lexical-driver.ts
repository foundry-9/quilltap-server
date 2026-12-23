/**
 * A mounted Lexical editor, driven for the editor's pins: the actions a
 * keyboard and a toolbar perform on it, each through the command a browser
 * would dispatch. No framework is imported, so the same code drives React's
 * editor under Jest (`__tests__/unit/editor-pin/react-driver.tsx`, which
 * records the pins) and the editor `qt-rich-editor` mounts
 * (`lexical-actions.spec.ts` here, and the differential test under
 * `__tests__/unit/editor-pin/fuzz/`).
 *
 * Deleted at cutover (C3) with the recorders.
 */

import type { Transformer } from '@lexical/markdown'
import {
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  FORMAT_TEXT_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  PASTE_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  type RangeSelection,
} from 'lexical'

import { $exportMarkdownWith, $importMarkdownWith } from '@/lib/editor/lexical/markdown-bridge'
import {
  INDENT_LIST_ITEM_COMMAND,
  INSERT_BLOCKQUOTE_COMMAND,
  INSERT_HEADING_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  OUTDENT_LIST_ITEM_COMMAND,
  TOGGLE_CODE_BLOCK_COMMAND,
} from '@/lib/editor/lexical/plugins/formatting-commands'

/** Where a scenario's caret is written (`PIN_CARET` of `__tests__/unit/editor-pin/actions.ts`). */
export const PIN_CARET = '‸'

export type PinKey = 'Enter' | 'Shift-Enter' | 'Backspace' | 'Delete' | 'Tab' | 'Shift-Tab'

export type PinCommand =
  | 'bold'
  | 'italic'
  | 'code'
  | 'strikethrough'
  | 'bullet'
  | 'number'
  | 'quote'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'codeBlock'
  | 'indent'
  | 'outdent'

export type PinAction = { type: string } | { key: PinKey } | { command: PinCommand } | { paste: string } | { undo: true }

/** `DEFAULT_PRESERVED_MARKDOWN_CHARS`: what every React host saves with. */
export const PRESERVED = ['*', '_', '`', '~']

/**
 * What a step is run inside: React's `act` under Jest, so that its plugins'
 * effects settle; nothing where there is no React.
 */
export type Settle = (work: () => Promise<void>) => Promise<void>

const unsettled: Settle = (work) => work()

interface Point {
  key: string
  offset: number
  type: 'text' | 'element'
}

/** Every text node, in document order. */
function $texts(node: LexicalNode, into: LexicalNode[] = []): LexicalNode[] {
  if ($isTextNode(node)) into.push(node)
  else if ($isElementNode(node)) for (const child of node.getChildren()) $texts(child, into)
  return into
}

/** Take the caret marks out of the document and make them the selection. */
export function $placeCaret(): void {
  const points: Point[] = []
  for (const node of $texts($getRoot())) {
    if (!$isTextNode(node)) continue
    let text = node.getTextContent()
    const offsets: number[] = []
    for (let at = text.indexOf(PIN_CARET); at !== -1; at = text.indexOf(PIN_CARET)) {
      text = text.slice(0, at) + text.slice(at + PIN_CARET.length)
      offsets.push(at)
    }
    if (offsets.length === 0) continue
    if (text === '') {
      const parent = node.getParentOrThrow()
      const index = node.getIndexWithinParent()
      node.remove()
      for (const _ of offsets) points.push({ key: parent.getKey(), offset: index, type: 'element' })
    } else {
      node.setTextContent(text)
      for (const offset of offsets) points.push({ key: node.getKey(), offset, type: 'text' })
    }
  }
  if (points.length === 0) throw new Error('a scenario needs a caret')
  const anchor = points[0]
  const focus = points[1] ?? anchor
  const selection = $createRangeSelection()
  selection.anchor.set(anchor.key, anchor.offset, anchor.type)
  selection.focus.set(focus.key, focus.offset, focus.type)
  $setSelection(selection)
  $takeFormatFromText(selection)
}

/**
 * The format a selection has once the user has put it there: Lexical sets it
 * on `selectionchange` (`LexicalEvents.ts`), which no one fires here. A caret
 * takes the format of the text it is in; a range has the formats every piece
 * of selected text shares, a piece it only touches at its edge left out.
 */
export function $takeFormatFromText(selection: RangeSelection): void {
  const [start, end] = selection.isBackward() ? [selection.focus, selection.anchor] : [selection.anchor, selection.focus]
  if (selection.isCollapsed()) {
    const node = start.getNode()
    selection.format = start.type === 'text' && $isTextNode(node) ? node.getFormat() : 0
    return
  }
  const nodes = selection.getNodes()
  let combined = -1
  let any = false
  nodes.forEach((node, index) => {
    if (!$isTextNode(node)) return
    const size = node.getTextContentSize()
    if (size === 0) return
    if (index === 0 && node.getKey() === start.key && start.offset === size) return
    if (index === nodes.length - 1 && node.getKey() === end.key && end.offset === 0) return
    any = true
    combined &= node.getFormat()
  })
  selection.format = any ? combined : 0
}

export function keyEvent(shiftKey: boolean): KeyboardEvent {
  return {
    shiftKey,
    target: null,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  } as unknown as KeyboardEvent
}

export function plainText(text: string): DataTransfer {
  return {
    types: ['text/plain'],
    files: [],
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  } as unknown as DataTransfer
}

export function dispatchCommandFor(editor: LexicalEditor, command: PinCommand): void {
  switch (command) {
    case 'bold':
    case 'italic':
    case 'code':
    case 'strikethrough':
      editor.dispatchCommand(FORMAT_TEXT_COMMAND, command)
      break
    case 'bullet':
      editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
      break
    case 'number':
      editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
      break
    case 'quote':
      editor.dispatchCommand(INSERT_BLOCKQUOTE_COMMAND, undefined)
      break
    case 'h1':
    case 'h2':
    case 'h3':
      editor.dispatchCommand(INSERT_HEADING_COMMAND, command)
      break
    case 'codeBlock':
      editor.dispatchCommand(TOGGLE_CODE_BLOCK_COMMAND, undefined)
      break
    case 'indent':
      editor.dispatchCommand(INDENT_LIST_ITEM_COMMAND, undefined)
      break
    case 'outdent':
      editor.dispatchCommand(OUTDENT_LIST_ITEM_COMMAND, undefined)
      break
  }
}

/** One step, committed, with whatever it set off (a Markdown shortcut) committed after it. */
export async function step(editor: LexicalEditor, work: () => void, settle: Settle = unsettled): Promise<void> {
  await settle(async () => {
    editor.update(work, { discrete: true })
    await Promise.resolve()
  })
  await settle(async () => {
    editor.update(() => {}, { discrete: true })
  })
}

export async function perform(editor: LexicalEditor, action: PinAction, settle: Settle = unsettled): Promise<void> {
  if ('type' in action) {
    for (const char of action.type) {
      await step(editor, () => {
        const selection = $getSelection()
        if ($isRangeSelection(selection)) selection.insertText(char)
      }, settle)
    }
    return
  }
  if ('key' in action) {
    const { key } = action
    await step(editor, () => {
      if (key === 'Enter' || key === 'Shift-Enter') editor.dispatchCommand(KEY_ENTER_COMMAND, keyEvent(key === 'Shift-Enter'))
      else if (key === 'Backspace') editor.dispatchCommand(KEY_BACKSPACE_COMMAND, keyEvent(false))
      else if (key === 'Delete') editor.dispatchCommand(KEY_DELETE_COMMAND, keyEvent(false))
      else editor.dispatchCommand(KEY_TAB_COMMAND, keyEvent(key === 'Shift-Tab'))
    }, settle)
    return
  }
  if ('command' in action) {
    await step(editor, () => dispatchCommandFor(editor, action.command), settle)
    return
  }
  if ('undo' in action) {
    await settle(async () => {
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      await Promise.resolve()
    })
    return
  }
  // The real paste command, so the paste is tagged as one, as in a browser
  // (a code block copies no indentation into pasted lines, for one).
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: plainText(action.paste) })
  await settle(async () => {
    editor.dispatchCommand(PASTE_COMMAND, event as ClipboardEvent)
    await Promise.resolve()
  })
  await settle(async () => {
    editor.update(() => {}, { discrete: true })
  })
}

/** What stands in for the browser while a pin runs (see `__tests__/unit/editor-pin/lexical-actions.test.tsx`). */
export function standInForTheBrowser(): void {
  Object.defineProperty(window, 'event', { configurable: true, value: { type: 'keydown' } })
  document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), true)
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => '' } as DOMRect
  Range.prototype.getBoundingClientRect = () => rect
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  // jsdom has no DragEvent or ClipboardEvent; Lexical's paste handler asks
  // whether its event is one.
  const scope = globalThis as unknown as Record<string, unknown>
  scope['DragEvent'] ??= class DragEvent extends Event {}
  scope['ClipboardEvent'] ??= class ClipboardEvent extends Event {}
}

/** The Markdown React saves for the editor's document. */
export function savedMarkdown(editor: LexicalEditor, transformers: Transformer[]): string {
  let saved = ''
  editor.getEditorState().read(() => {
    saved = $exportMarkdownWith(editor, PRESERVED, transformers)
  })
  return saved
}

/** Load `markdown` (with its caret marks) into a mounted editor. */
export async function load(editor: LexicalEditor, markdown: string, transformers: Transformer[], settle: Settle = unsettled): Promise<void> {
  await step(
    editor,
    () => {
      $importMarkdownWith(editor, markdown, transformers)
      $placeCaret()
    },
    settle,
  )
}
