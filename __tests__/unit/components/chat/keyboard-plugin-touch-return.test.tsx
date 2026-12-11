/**
 * Return on a touch keyboard (workspace-navigation spec §5.5, #473).
 *
 * On a phone or tablet keyboard there is no Shift+Enter to reach for, so a
 * plain Return in chat mode adds a new line and only the Send button (or
 * Primary+Enter) sends. The rule applies while `(pointer: coarse)` matches and
 * the per-browser setting is `'newline'` (the default); `'send'` keeps the old
 * behaviour. The pointer is asked at key time, not once at mount, because a
 * tablet can gain or lose a keyboard and trackpad while the chat is open.
 */

import KeyboardPlugin from '@/components/chat/lexical/plugins/KeyboardPlugin'
import { COARSE_POINTER_QUERY } from '@/lib/keyboard/touch-return'

import React from 'react'
import { $getRoot, KEY_ENTER_COMMAND, type LexicalEditor } from 'lexical'

import { renderPluginEditor, flush, seedParagraph, type PluginHarness } from '../../../helpers/lexicalPluginHarness'

/** matchMedia whose `(pointer: coarse)` answer the test controls; every other query is false. */
function installPointer(initialCoarse: boolean) {
  let coarse = initialCoarse
  const matchMedia = jest.fn((query: string) => ({
    get matches() {
      return query === COARSE_POINTER_QUERY ? coarse : false
    },
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList)
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: matchMedia })
  return {
    setCoarse(next: boolean) {
      coarse = next
    },
  }
}

function pressEnter(editor: LexicalEditor, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true, ...init })
  editor.dispatchCommand(KEY_ENTER_COMMAND, event)
  flush(editor)
  return event
}

function paragraphCount(editor: LexicalEditor): number {
  let count = 0
  editor.getEditorState().read(() => {
    count = $getRoot().getChildrenSize()
  })
  return count
}

describe('KeyboardPlugin — Return on a touch keyboard', () => {
  let harness: PluginHarness
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    harness?.unmount()
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  })

  function mount(element: React.ReactElement) {
    harness = renderPluginEditor(element)
    seedParagraph(harness.editor, 'hello')
    return harness.editor
  }

  it('adds a new line and does not send on a coarse pointer, by default', () => {
    installPointer(true)
    const onSubmit = jest.fn()
    const editor = mount(<KeyboardPlugin documentEditingMode={false} onSubmit={onSubmit} />)

    pressEnter(editor)

    expect(onSubmit).not.toHaveBeenCalled()
    expect(paragraphCount(editor)).toBe(2)
  })

  it('sends on Return when the setting is "send"', () => {
    installPointer(true)
    const onSubmit = jest.fn()
    const editor = mount(<KeyboardPlugin documentEditingMode={false} onSubmit={onSubmit} touchReturn="send" />)

    pressEnter(editor)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(paragraphCount(editor)).toBe(1)
  })

  it('leaves a fine pointer as it was: Return sends, Shift+Return adds a line', () => {
    installPointer(false)
    const onSubmit = jest.fn()
    const editor = mount(<KeyboardPlugin documentEditingMode={false} onSubmit={onSubmit} touchReturn="newline" />)

    pressEnter(editor, { shiftKey: true })
    expect(onSubmit).not.toHaveBeenCalled()

    pressEnter(editor)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('asks the pointer at key time, so a keyboard attached mid-chat takes effect', () => {
    const pointer = installPointer(false)
    const onSubmit = jest.fn()
    const editor = mount(<KeyboardPlugin documentEditingMode={false} onSubmit={onSubmit} />)

    pointer.setCoarse(true)
    pressEnter(editor)
    expect(onSubmit).not.toHaveBeenCalled()

    pointer.setCoarse(false)
    pressEnter(editor)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('still sends on Primary+Enter, and as established fact on Primary+Shift+Enter, in chat mode on a coarse pointer', () => {
    installPointer(true)
    const onSubmit = jest.fn()
    const editor = mount(<KeyboardPlugin documentEditingMode={false} onSubmit={onSubmit} />)

    pressEnter(editor, { ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenLastCalledWith()

    pressEnter(editor, { ctrlKey: true, shiftKey: true })
    expect(onSubmit).toHaveBeenLastCalledWith({ establishedFact: true })
  })

  it('does not change composition mode on a coarse pointer: Return adds a line, Primary+Enter sends', () => {
    installPointer(true)
    const onSubmit = jest.fn()
    const editor = mount(<KeyboardPlugin documentEditingMode={true} onSubmit={onSubmit} touchReturn="send" />)

    pressEnter(editor)
    expect(onSubmit).not.toHaveBeenCalled()

    pressEnter(editor, { ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})
