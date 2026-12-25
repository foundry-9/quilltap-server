/**
 * Harness for the composer's Lexical typing-aid plugins
 * (`lib/editor/lexical/plugins/`).
 *
 * Mounts a REAL Lexical editor on a contenteditable, with the editor's own node
 * set, rich text and history, and registers the plugin under test on it, so a
 * test can seed content, place a selection, and dispatch the commands the
 * plugin registers. Nothing here is mocked: a passing test means the registered
 * handler ran against actual editor state.
 *
 * Commands are dispatched directly rather than through synthetic DOM key events:
 * `KEY_DOWN_COMMAND` is exactly the seam these plugins register on, and going
 * through it avoids testing jsdom's keyboard plumbing instead of our code.
 */

import { $createCodeNode } from '@lexical/code'
import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { registerRichText } from '@lexical/rich-text'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  createEditor,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
} from 'lexical'

import { CODEC_NODES } from '@/lib/editor/lexical/nodes'

export interface PluginHarness {
  editor: LexicalEditor
  unmount: () => void
}

/** An editor with each of `plugins` registered on it, in order, as the app's editor registers them. */
export function mountPluginEditor(...plugins: Array<(editor: LexicalEditor) => (() => void) | undefined>): PluginHarness {
  const root = document.createElement('div')
  root.contentEditable = 'true'
  document.body.appendChild(root)
  const editor = createEditor({
    namespace: 'plugin-harness',
    nodes: CODEC_NODES,
    onError: (error) => {
      throw error
    },
  })
  editor.setRootElement(root)
  const unregister = [registerRichText(editor), registerHistory(editor, createEmptyHistoryState(), 1000), ...plugins.map((plugin) => plugin(editor))]
  return {
    editor,
    unmount: () => {
      for (const stop of unregister.reverse()) stop?.()
      editor.setRootElement(null)
      root.remove()
    },
  }
}

/** Replace the document with one paragraph and put the caret at the end of it. */
export function seedParagraph(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const root = $getRoot()
      root.clear()
      const paragraph = $createParagraphNode()
      const textNode = $createTextNode(text)
      paragraph.append(textNode)
      root.append(paragraph)
      textNode.select(text.length, text.length)
    },
    { discrete: true },
  )
}

/** Same, but the text sits inside a fenced code block. */
export function seedCodeBlock(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const root = $getRoot()
      root.clear()
      const code = $createCodeNode()
      const textNode = $createTextNode(text)
      code.append(textNode)
      root.append(code)
      textNode.select(text.length, text.length)
    },
    { discrete: true },
  )
}

/** Same, but the text carries the inline `code` format. */
export function seedInlineCode(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const root = $getRoot()
      root.clear()
      const paragraph = $createParagraphNode()
      const textNode = $createTextNode(text)
      textNode.setFormat('code')
      paragraph.append(textNode)
      root.append(paragraph)
      textNode.select(text.length, text.length)
    },
    { discrete: true },
  )
}

export function readText(editor: LexicalEditor): string {
  let text = ''
  editor.getEditorState().read(() => {
    text = $getRoot().getTextContent()
  })
  return text
}

export function readCaretOffset(editor: LexicalEditor): number | null {
  let offset: number | null = null
  editor.getEditorState().read(() => {
    const selection = $getSelection()
    if ($isRangeSelection(selection)) offset = selection.anchor.offset
  })
  return offset
}

/**
 * Commit any batched `editor.update()` so the next read sees it.
 *
 * The plugins commit inside a plain (non-discrete) update, which Lexical
 * batches — reading the editor state straight after dispatching would return
 * the PREVIOUS state and quietly assert nothing.
 */
export function flush(editor: LexicalEditor): void {
  editor.update(() => {}, { discrete: true })
}

/**
 * Dispatch a keydown through the command system and flush the result.
 *
 * `cancelable` matters: the plugins call `preventDefault()`, and a
 * non-cancelable event would silently swallow that signal.
 *
 * NOTE on the return value: Lexical core registers its own KEY_DOWN handler at
 * COMMAND_PRIORITY_EDITOR, which returns true for most keys, so
 * `dispatchCommand`'s result is NOT a usable "did our plugin act" signal.
 * `defaultPrevented` is — only a plugin that commits calls `preventDefault()` on
 * these keys. Prefer asserting on the resulting document text.
 */
export function pressKey(
  editor: LexicalEditor,
  key: string,
): { defaultPrevented: boolean } {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true })
  editor.dispatchCommand(KEY_DOWN_COMMAND, event)
  flush(editor)
  return { defaultPrevented: event.defaultPrevented }
}
