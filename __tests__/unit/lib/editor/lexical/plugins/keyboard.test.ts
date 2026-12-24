/**
 * @jest-environment jsdom
 */

/**
 * The composer's Enter key, against a real editor: what sends in chat and in
 * composition mode, the established-fact chord, Return on a touch keyboard,
 * and leaving a code block from a blank last line.
 */

import { registerComposerKeyboard, type ComposerKeyboardOptions } from '@/lib/editor/lexical/plugins/keyboard'
import { COARSE_POINTER_QUERY } from '@/lib/keyboard/touch-return'

import { $createCodeNode, $isCodeNode } from '@lexical/code'
import {
  $createTextNode,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $setSelection,
  COMMAND_PRIORITY_LOW,
  KEY_ENTER_COMMAND,
  type LexicalEditor,
  type RangeSelection,
} from 'lexical'

import { mountPluginEditor, flush, seedParagraph, type PluginHarness } from '../../../../../helpers/lexical-plugin-harness'

const originalMatchMedia = window.matchMedia
let coarse = false
let harness: PluginHarness
let onSubmit: jest.Mock

beforeEach(() => {
  coarse = false
  window.matchMedia = ((query: string) => ({
    matches: query === COARSE_POINTER_QUERY && coarse,
    media: query,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  harness?.unmount()
  window.matchMedia = originalMatchMedia
})

function mount(options: Partial<ComposerKeyboardOptions> = {}): LexicalEditor {
  onSubmit = jest.fn()
  harness = mountPluginEditor((editor) =>
    registerComposerKeyboard(editor, { documentEditingMode: false, onSubmit, touchReturn: 'newline', ...options }),
  )
  return harness.editor
}

function pressEnter(editor: LexicalEditor, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true, ...init })
  editor.dispatchCommand(KEY_ENTER_COMMAND, event)
  flush(editor)
  return event
}

const blockCount = (editor: LexicalEditor) => editor.getEditorState().read(() => $getRoot().getChildrenSize())

function seedCode(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const code = $createCodeNode()
      const node = $createTextNode(text)
      code.append(node)
      $getRoot().clear().append(code)
      node.select(text.length, text.length)
    },
    { discrete: true },
  )
}

function withSelection(editor: LexicalEditor, act: (selection: RangeSelection) => void): void {
  editor.update(
    () => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) act(selection)
    },
    { discrete: true },
  )
}
const lineBreak = (editor: LexicalEditor) => withSelection(editor, (s) => void s.insertLineBreak(false))
const type = (editor: LexicalEditor, text: string) => withSelection(editor, (s) => s.insertText(text))

function shape(editor: LexicalEditor) {
  return editor.getEditorState().read(() => {
    const children = $getRoot().getChildren()
    const code = children.find($isCodeNode) ?? null
    const selection = $getSelection()
    const caretBlock = $isRangeSelection(selection) ? selection.anchor.getNode().getTopLevelElement() : null
    return {
      blocks: children.map((node) => node.getType()),
      codeText: code ? code.getTextContent() : null,
      caretAfterCode: caretBlock !== null && $isParagraphNode(caretBlock) && !!code && code.is(caretBlock.getPreviousSibling()),
    }
  })
}

describe('submit keys', () => {
  it('sends on a plain Enter in chat mode and leaves Shift+Enter to the editor', () => {
    const editor = mount()
    seedParagraph(editor, 'hello')

    pressEnter(editor, { shiftKey: true })
    expect(onSubmit).not.toHaveBeenCalled()

    const event = pressEnter(editor)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenLastCalledWith()
    expect(event.defaultPrevented).toBe(true)
  })

  it('sends only on Primary+Enter in composition mode', () => {
    const editor = mount({ documentEditingMode: true, touchReturn: 'send' })
    seedParagraph(editor, 'hello')

    pressEnter(editor)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(blockCount(editor)).toBe(2)

    const event = pressEnter(editor, { ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it.each([false, true])('sends an established fact on Primary+Shift+Enter (composition mode %s)', (documentEditingMode) => {
    const editor = mount({ documentEditingMode })
    seedParagraph(editor, 'hello')
    const event = pressEnter(editor, { ctrlKey: true, shiftKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenLastCalledWith({ establishedFact: true })
    expect(event.defaultPrevented).toBe(true)
  })

  it('does not send on the Enter that ends an input-method composition', () => {
    const editor = mount()
    seedParagraph(editor, 'hello')
    pressEnter(editor, { isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('leaves a command with no event alone', () => {
    const editor = mount()
    seedParagraph(editor, 'hello')
    const next = jest.fn(() => true)
    editor.registerCommand(KEY_ENTER_COMMAND, next, COMMAND_PRIORITY_LOW)
    editor.dispatchCommand(KEY_ENTER_COMMAND, null)
    flush(editor)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('keeps an Enter it sent from the listeners after it', () => {
    const editor = mount()
    seedParagraph(editor, 'hello')
    const next = jest.fn(() => true)
    editor.registerCommand(KEY_ENTER_COMMAND, next, COMMAND_PRIORITY_LOW)
    pressEnter(editor)
    pressEnter(editor, { ctrlKey: true, shiftKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(next).not.toHaveBeenCalled()
  })

  it('stops listening once unregistered', () => {
    const sent = jest.fn()
    harness = mountPluginEditor()
    const stop = registerComposerKeyboard(harness.editor, { documentEditingMode: false, onSubmit: sent, touchReturn: 'send' })
    stop()
    seedParagraph(harness.editor, 'hello')
    pressEnter(harness.editor)
    expect(sent).not.toHaveBeenCalled()
  })
})

describe('Return on a touch keyboard', () => {
  it('adds a line and does not send; Primary+Enter still sends', () => {
    coarse = true
    const editor = mount()
    seedParagraph(editor, 'hello')

    pressEnter(editor)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(blockCount(editor)).toBe(2)

    pressEnter(editor, { ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('sends when the setting says Return sends', () => {
    coarse = true
    const editor = mount({ touchReturn: 'send' })
    seedParagraph(editor, 'hello')
    pressEnter(editor)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('asks the pointer at key time', () => {
    const editor = mount()
    seedParagraph(editor, 'hello')
    coarse = true
    pressEnter(editor)
    expect(onSubmit).not.toHaveBeenCalled()
    coarse = false
    pressEnter(editor)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})

describe('leaving a code block', () => {
  it.each([false, true])('Enter after a trailing line break leaves the block (composition mode %s)', (documentEditingMode) => {
    const editor = mount({ documentEditingMode })
    seedCode(editor, 'let x = 1')
    lineBreak(editor)

    const event = pressEnter(editor)

    expect(onSubmit).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(true)
    expect(shape(editor)).toEqual({ blocks: ['code', 'paragraph'], codeText: 'let x = 1', caretAfterCode: true })
  })

  it('leaves from a blank line that holds only spaces, keeping the earlier lines', () => {
    const editor = mount()
    seedCode(editor, 'one')
    lineBreak(editor)
    type(editor, 'two')
    lineBreak(editor)
    type(editor, '  ')

    pressEnter(editor)

    expect(onSubmit).not.toHaveBeenCalled()
    expect(shape(editor)).toEqual({ blocks: ['code', 'paragraph'], codeText: 'one\ntwo', caretAfterCode: true })
  })

  function expectSent(editor: LexicalEditor, codeText: string) {
    pressEnter(editor)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(shape(editor)).toMatchObject({ blocks: ['code'], codeText })
  }

  it('stays when the last line has words', () => {
    const editor = mount()
    seedCode(editor, 'one')
    lineBreak(editor)
    type(editor, 'two')
    expectSent(editor, 'one\ntwo')
  })

  it('stays when the block is a single blank line', () => {
    const editor = mount()
    seedCode(editor, '  ')
    expectSent(editor, '  ')
  })

  it('stays when the caret is at the start of the block', () => {
    const editor = mount()
    seedCode(editor, 'ab')
    lineBreak(editor)
    editor.update(
      () => {
        const code = $getRoot().getFirstChildOrThrow()
        if ($isCodeNode(code)) code.select(0, 0)
      },
      { discrete: true },
    )
    expectSent(editor, 'ab\n')
  })

  it('stays when the caret is inside an earlier line', () => {
    const editor = mount()
    seedCode(editor, 'ab')
    lineBreak(editor)
    editor.update(
      () => {
        const code = $getRoot().getFirstChildOrThrow()
        if ($isCodeNode(code)) {
          const first = code.getFirstChildOrThrow()
          first.selectEnd()
        }
      },
      { discrete: true },
    )
    expectSent(editor, 'ab\n')
  })

  it('stays when the caret is short of the end of the blank line', () => {
    const editor = mount()
    seedCode(editor, 'ab')
    lineBreak(editor)
    type(editor, '  ')
    withSelection(editor, (s) => {
      s.anchor.offset -= 1
      s.focus.offset -= 1
    })
    expectSent(editor, 'ab\n  ')
  })

  it('stays when text is selected', () => {
    const editor = mount()
    seedCode(editor, 'ab')
    lineBreak(editor)
    type(editor, '  ')
    // The anchor stays at the end of the blank line; the selection reaches back.
    withSelection(editor, (s) => {
      s.focus.offset = 0
    })
    expectSent(editor, 'ab\n  ')
  })

  it('has nothing to leave with no selection', () => {
    const editor = mount()
    seedCode(editor, 'ab')
    lineBreak(editor)
    editor.update(() => $setSelection(null), { discrete: true })
    expectSent(editor, 'ab\n')
  })
})
