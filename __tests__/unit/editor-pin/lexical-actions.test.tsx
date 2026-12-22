/**
 * The recorder of the editor's second pin (5.0 spec 2 §5.7): what React's
 * editor saves after an action.
 *
 * The first pin (`lexical-pin.test.ts`) holds the Markdown conversion and a
 * typed letter. This one holds the commands. It mounts a real Lexical editor
 * with the plugins Document Mode mounts (rich text, lists, check lists,
 * tables, the Markdown shortcuts with the composer's transformers, and the
 * formatting commands), puts the caret where each scenario of `./actions.ts`
 * says, performs its actions through the commands the keyboard and the
 * toolbar dispatch, and records the Markdown the bridge then saves.
 *
 * Two things stand in for the browser. While a step runs, `window.event` is a
 * key event, as it is whenever a real key is handled: without it Lexical takes
 * each update's selection from the DOM, and jsdom's DOM selection, which
 * follows no layout, jumps to the start of the document when a node is
 * redrawn. For the same reason `selectionchange` is kept from the editor: a
 * browser's follows the caret the editor just set, jsdom's does not, and the
 * editor would take the typing format from wherever it landed. And a Range
 * answers where it is, with nothing.
 *
 * The record is `web/src/app/editor/pin/lexical-actions.json`. The Angular
 * editor's spec performs the same actions and must save the same bytes, or
 * name the scenario in its table of departures. This test fails when the
 * record is stale; `UPDATE_EDITOR_PIN=1 npx jest editor-pin` rewrites it.
 *
 * Deleted at cutover (C3) with the first recorder.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import React from 'react'
import { act, render } from '@testing-library/react'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ListPlugin } from '@lexical/react/LexicalListPlugin'
import { CheckListPlugin } from '@lexical/react/LexicalCheckListPlugin'
import { TablePlugin } from '@lexical/react/LexicalTablePlugin'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin'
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

import {
  $exportComposerMarkdown,
  $importComposerMarkdown,
  COMPOSER_TRANSFORMERS,
} from '@/components/chat/lexical/plugins/MarkdownBridgePlugin'
import {
  FormattingCommandPlugin,
  INDENT_LIST_ITEM_COMMAND,
  INSERT_BLOCKQUOTE_COMMAND,
  INSERT_HEADING_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  OUTDENT_LIST_ITEM_COMMAND,
  TOGGLE_CODE_BLOCK_COMMAND,
} from '@/components/chat/lexical/plugins/FormattingCommandPlugin'

import { COMPOSER_NODES } from '@/components/chat/lexical/nodes'

import { PIN_CARET, PIN_SCENARIOS, type PinAction, type PinCommand, type PinScenario } from './actions'

/** `DEFAULT_PRESERVED_MARKDOWN_CHARS`: what every React host saves with. */
const PRESERVED = ['*', '_', '`', '~']

const RECORD_PATH = join(process.cwd(), 'web/src/app/editor/pin/lexical-actions.json')

interface ActionRecord extends PinScenario {
  saved: string
}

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
function $placeCaret(): void {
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
function $takeFormatFromText(selection: RangeSelection): void {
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

function keyEvent(shiftKey: boolean): KeyboardEvent {
  return {
    shiftKey,
    target: null,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  } as unknown as KeyboardEvent
}

function plainText(text: string): DataTransfer {
  return {
    types: ['text/plain'],
    files: [],
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  } as unknown as DataTransfer
}

function dispatchCommandFor(editor: LexicalEditor, command: PinCommand): void {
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
async function step(editor: LexicalEditor, work: () => void): Promise<void> {
  await act(async () => {
    editor.update(work, { discrete: true })
    await Promise.resolve()
  })
  await act(async () => {
    editor.update(() => {}, { discrete: true })
  })
}

async function perform(editor: LexicalEditor, action: PinAction): Promise<void> {
  if ('type' in action) {
    for (const char of action.type) {
      await step(editor, () => {
        const selection = $getSelection()
        if ($isRangeSelection(selection)) selection.insertText(char)
      })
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
    })
    return
  }
  if ('command' in action) {
    await step(editor, () => dispatchCommandFor(editor, action.command))
    return
  }
  if ('undo' in action) {
    await act(async () => {
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      await Promise.resolve()
    })
    return
  }
  // The real paste command, so the paste is tagged as one, as in a browser
  // (a code block copies no indentation into pasted lines, for one).
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: plainText(action.paste) })
  await act(async () => {
    editor.dispatchCommand(PASTE_COMMAND, event as ClipboardEvent)
    await Promise.resolve()
  })
  await act(async () => {
    editor.update(() => {}, { discrete: true })
  })
}

/** A real editor with the plugins Document Mode mounts. */
function mount(): { editor: LexicalEditor; unmount: () => void } {
  let captured: LexicalEditor | null = null
  function Capture(): null {
    const [editor] = useLexicalComposerContext()
    captured = editor
    return null
  }
  const { unmount } = render(
    <LexicalComposer
      initialConfig={{
        namespace: 'action-pin',
        nodes: COMPOSER_NODES,
        onError: (error: Error) => {
          throw error
        },
      }}
    >
      <RichTextPlugin contentEditable={<ContentEditable />} ErrorBoundary={LexicalErrorBoundary} />
      <ListPlugin />
      <CheckListPlugin />
      <TablePlugin />
      <HistoryPlugin />
      <MarkdownShortcutPlugin transformers={COMPOSER_TRANSFORMERS} />
      <FormattingCommandPlugin />
      <Capture />
    </LexicalComposer>,
  )
  if (!captured) throw new Error('the editor was not captured')
  return { editor: captured, unmount }
}

async function record(scenario: PinScenario): Promise<ActionRecord> {
  const { editor, unmount } = mount()
  try {
    await step(editor, () => {
      $importComposerMarkdown(editor, scenario.md)
      $placeCaret()
    })
    for (const action of scenario.actions) await perform(editor, action)
    let saved = ''
    editor.getEditorState().read(() => {
      saved = $exportComposerMarkdown(editor, PRESERVED)
    })
    return { ...scenario, saved }
  } finally {
    unmount()
  }
}

describe('the action pin (recorded from the Lexical editor)', () => {
  beforeAll(() => {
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
  })

  it('has a unique name for every scenario', () => {
    const names = PIN_SCENARIOS.map((scenario) => scenario.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('matches the record the Angular editor is held to', async () => {
    const records: ActionRecord[] = []
    for (const scenario of PIN_SCENARIOS) {
      try {
        records.push(await record(scenario))
      } catch (error) {
        throw new Error(`${scenario.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const fresh = `${JSON.stringify(records, null, 2)}\n`
    if (process.env.UPDATE_EDITOR_PIN === '1') writeFileSync(RECORD_PATH, fresh)
    expect(readFileSync(RECORD_PATH, 'utf8')).toBe(fresh)
  }, 120_000)
})
