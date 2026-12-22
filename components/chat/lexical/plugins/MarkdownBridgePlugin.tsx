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
import { $getRoot, type LexicalEditor } from 'lexical'
import {
  $exportMarkdownWith,
  $importMarkdownWith,
  DEFAULT_PRESERVED_MARKDOWN_CHARS,
  composerTransformers,
  stripMarkdownEscapes,
} from '@/lib/editor/lexical/markdown-bridge'
import type { Transformer } from '@lexical/markdown'
import { DOC_REFERENCE_TRANSFORMER } from '@/components/chat/lexical/transformers/doc-reference-transformer'

// The transformer set, the escape stripping and the two conversions live in
// `lib/editor/lexical/markdown-bridge.ts`, where the Angular editor's Markdown
// codec reads them too (5.0 port, A7). Here they are bound to this editor's
// document-reference chip.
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
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Track the last markdown value we sent to setInput, so we can distinguish
  // parent-initiated clears from our own debounced updates
  const lastSentMarkdownRef = useRef('')
  const lastExternalInputRef = useRef(input)
  const hasInitializedRef = useRef(false)

  // Initialize editor with markdown content on mount
  useEffect(() => {
    if (hasInitializedRef.current) return
    hasInitializedRef.current = true

    const markdown = initialMarkdown ?? input
    if (!markdown) return

    editor.update(
      () => {
        $importComposerMarkdown(editor, markdown)
      },
      { tag: 'external-sync' },
    )
  }, [editor, initialMarkdown, input])

  // Listen for editor changes and sync to parent as markdown
  useEffect(() => {
    return editor.registerUpdateListener(({ editorState, tags }) => {
      // Skip updates triggered by our own external-to-editor sync
      if (tags.has('external-sync')) return

      editorState.read(() => {
        const preserveChars = [
          ...(preserveAsterisks ? ['*'] : []),
          ...(preserveUnderscores ? ['_'] : []),
          ...(preserveBackticks ? ['`'] : []),
          ...(preserveTildes ? ['~'] : []),
        ]
        const markdown = $exportComposerMarkdown(editor, preserveChars)

        // Debounce parent state updates (16ms, ~1 frame)
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current)
        }
        debounceTimerRef.current = setTimeout(() => {
          lastSentMarkdownRef.current = markdown
          setInput(markdown)
        }, 16)
      })
    })
  }, [editor, setInput, preserveAsterisks, preserveUnderscores, preserveBackticks, preserveTildes])

  // Detect when parent clears input (e.g., after submission) and clear editor.
  // We know it's an external clear when input becomes '' but we didn't send ''
  // ourselves via the debounced setInput.
  useEffect(() => {
    if (input === '' && lastExternalInputRef.current !== '' && lastSentMarkdownRef.current !== '') {
      // Parent cleared the input — clear the editor
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      lastSentMarkdownRef.current = ''
      editor.update(
        () => {
          $getRoot().clear()
        },
        { tag: 'external-sync' },
      )
    }
    lastExternalInputRef.current = input
  }, [input, editor])

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
      }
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

  const getMarkdown = useCallback((): string => {
    let markdown = ''
    editor.getEditorState().read(() => {
      markdown = $exportComposerMarkdown(editor, [...DEFAULT_PRESERVED_MARKDOWN_CHARS])
    })
    return markdown
  }, [editor])

  const setMarkdown = useCallback(
    (text: string) => {
      editor.update(
        () => {
          $getRoot().clear()
          if (text) {
            $importComposerMarkdown(editor, text)
          }
        },
        { tag: 'external-sync' },
      )
    },
    [editor],
  )

  return { getMarkdown, setMarkdown }
}
