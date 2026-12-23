'use client'

/**
 * Markdown Bridge Plugin
 *
 * Bridges Lexical's internal EditorState with the plain-string input/setInput
 * interface used by the rest of the app. Messages are stored as markdown
 * strings, so this plugin handles the bidirectional conversion.
 *
 * Critical design note: Uses a custom transformer set that maps italic to
 * underscore (_text_) rather than asterisk (*text*), because single asterisks
 * are widely used as roleplay narration delimiters and must survive roundtrip
 * as literal text.
 *
 * @module components/chat/lexical/plugins/MarkdownBridgePlugin
 */

import { useEffect, useRef, useCallback } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import type { LexicalEditor } from 'lexical'
import {
  $exportMarkdownWith,
  $importMarkdownWith,
  composerTransformers,
  stripMarkdownEscapes,
} from '@/lib/editor/lexical/markdown-bridge'
import type { Transformer } from '@lexical/markdown'
import { DOC_REFERENCE_TRANSFORMER } from '@/components/chat/lexical/transformers/doc-reference-transformer'
import {
  createMarkdownBridgeState,
  disposeMarkdownBridge,
  getEditorMarkdown,
  initializeMarkdownBridge,
  registerMarkdownBridge,
  setEditorMarkdown,
  syncMarkdownBridgeInput,
} from '@/lib/editor/lexical/plugins/markdown-bridge'

// The transformer set, the escape stripping and the two conversions live in
// `lib/editor/lexical/markdown-bridge.ts`, where the Angular editor's Markdown
// codec reads them too (5.0 port, A7). Here they are bound to this editor's
// document-reference chip. The plugin's own wiring (the mount import, the
// debounced export, the parent-clear check) and the handle's getMarkdown /
// setMarkdown live in `lib/editor/lexical/plugins/markdown-bridge.ts`.
export { stripMarkdownEscapes }

/**
 * Custom transformer set.
 *
 * Excludes ITALIC_STAR and BOLD_ITALIC_STAR to prevent *narration* from
 * being converted to italic nodes. The app convention uses _text_ for italic
 * (see MARKDOWN_FORMATS in lib/chat/annotations.ts).
 */
export const COMPOSER_TRANSFORMERS: Transformer[] = composerTransformers(DOC_REFERENCE_TRANSFORMER)

interface MarkdownBridgePluginProps {
  /** Current markdown string from parent state */
  input: string
  /** Callback to update parent state with new markdown */
  setInput: (value: string) => void
  /** Initial markdown to populate the editor on mount */
  initialMarkdown?: string
  /**
   * When true, strip Lexical's automatic `\*` escapes on export so literal
   * asterisks survive as `*` rather than `\*`. Safe because
   * [[composer-transformers]] excludes ITALIC_STAR / BOLD_ITALIC_STAR, so
   * single `*` is not a formatting tag.
   */
  preserveAsterisks?: boolean
  /**
   * When true, strip Lexical's automatic `\_` escapes on export so literal
   * underscores survive as `_` rather than `\_`.
   */
  preserveUnderscores?: boolean
  /**
   * When true, strip Lexical's automatic `\`` escapes on export so literal
   * backticks survive as `` ` `` rather than `\``.
   */
  preserveBackticks?: boolean
  /**
   * When true, strip Lexical's automatic `\~` escapes on export so literal
   * tildes survive as `~` rather than `\~`.
   */
  preserveTildes?: boolean
}

/**
 * Load markdown into the editor.
 *
 * Must be called inside `editor.update()`.
 */
export function $importComposerMarkdown(editor: LexicalEditor, markdown: string): void {
  $importMarkdownWith(editor, markdown, COMPOSER_TRANSFORMERS)
}

/**
 * Serialise the editor back to markdown, re-indenting sub-lists to the unit the
 * loaded document used so a save doesn't churn every nested line.
 *
 * Must be called inside `editor.update()` or `editorState.read()`.
 */
export function $exportComposerMarkdown(editor: LexicalEditor, preserveChars: string[]): string {
  return $exportMarkdownWith(editor, preserveChars, COMPOSER_TRANSFORMERS)
}

export function MarkdownBridgePlugin({
  input,
  setInput,
  initialMarkdown,
  preserveAsterisks = true,
  preserveUnderscores = true,
  preserveBackticks = true,
  preserveTildes = true,
}: MarkdownBridgePluginProps) {
  const [editor] = useLexicalComposerContext()
  // The debounce timer, the last markdown value sent to setInput (to tell a
  // parent-initiated clear from our own debounced updates), the last input
  // seen, and whether the mount import has run.
  const stateRef = useRef(createMarkdownBridgeState(input))

  // Initialize editor with markdown content on mount
  useEffect(() => {
    initializeMarkdownBridge(editor, stateRef.current, {
      transformers: COMPOSER_TRANSFORMERS,
      initialMarkdown,
      input,
    })
  }, [editor, initialMarkdown, input])

  // Listen for editor changes and sync to parent as markdown
  useEffect(() => {
    return registerMarkdownBridge(editor, stateRef.current, {
      transformers: COMPOSER_TRANSFORMERS,
      setInput,
      preserveAsterisks,
      preserveUnderscores,
      preserveBackticks,
      preserveTildes,
    })
  }, [editor, setInput, preserveAsterisks, preserveUnderscores, preserveBackticks, preserveTildes])

  // Detect when parent clears input (e.g., after submission) and clear editor.
  // We know it's an external clear when input becomes '' but we didn't send ''
  // ourselves via the debounced setInput.
  useEffect(() => {
    syncMarkdownBridgeInput(editor, stateRef.current, input)
  }, [input, editor])

  // Cleanup debounce timer on unmount
  useEffect(() => {
    const state = stateRef.current
    return () => {
      disposeMarkdownBridge(state)
    }
  }, [])

  return null
}

/**
 * Hook to get synchronous markdown access from the editor.
 * Used by the wrapper to implement getMarkdown/setMarkdown on the handle.
 */
export function useMarkdownBridge() {
  const [editor] = useLexicalComposerContext()

  const getMarkdown = useCallback(
    (): string => getEditorMarkdown(editor, COMPOSER_TRANSFORMERS),
    [editor],
  )

  const setMarkdown = useCallback(
    (text: string) => {
      setEditorMarkdown(editor, text, COMPOSER_TRANSFORMERS)
    },
    [editor],
  )

  return { getMarkdown, setMarkdown }
}
