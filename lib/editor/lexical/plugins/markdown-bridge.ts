/**
 * Markdown bridge (the editor wiring)
 *
 * Bridges Lexical's internal EditorState with the plain-string input/setInput
 * interface used by the rest of the app. Messages are stored as markdown
 * strings, so this handles the bidirectional conversion, over the transformer
 * set and the two conversions of `lib/editor/lexical/markdown-bridge.ts`.
 *
 * Framework-free: React's `MarkdownBridgePlugin` and `useMarkdownBridge` and
 * the Angular editor both go through the functions here, sharing one
 * {@link MarkdownBridgeState} per mounted editor (5.0 port, A7).
 *
 * @module lib/editor/lexical/plugins/markdown-bridge
 */

import { $getRoot, type LexicalEditor } from 'lexical'
import type { Transformer } from '@lexical/markdown'
import {
  $exportMarkdownWith,
  $importMarkdownWith,
  DEFAULT_PRESERVED_MARKDOWN_CHARS,
} from '@/lib/editor/lexical/markdown-bridge'

/** What one mounted editor's bridge calls share. */
export interface MarkdownBridgeState {
  debounceTimer: ReturnType<typeof setTimeout> | null
  /**
   * The last markdown value sent to setInput, to distinguish parent-initiated
   * clears from the bridge's own debounced updates.
   */
  lastSentMarkdown: string
  lastExternalInput: string
  hasInitialized: boolean
}

/** `input` is the parent's markdown string at mount. */
export function createMarkdownBridgeState(input: string): MarkdownBridgeState {
  return { debounceTimer: null, lastSentMarkdown: '', lastExternalInput: input, hasInitialized: false }
}

export interface MarkdownBridgeInitOptions {
  /** The editor's Markdown transformer set (its own document-reference node bound in). */
  transformers: Transformer[]
  /** Initial markdown to populate the editor on mount */
  initialMarkdown?: string
  /** Current markdown string from parent state */
  input: string
}

/** Initialize editor with markdown content on mount. Does its work once per state. */
export function initializeMarkdownBridge(
  editor: LexicalEditor,
  state: MarkdownBridgeState,
  { transformers, initialMarkdown, input }: MarkdownBridgeInitOptions,
): void {
  if (state.hasInitialized) return
  state.hasInitialized = true

  const markdown = initialMarkdown ?? input
  if (!markdown) return

  editor.update(
    () => {
      $importMarkdownWith(editor, markdown, transformers)
    },
    { tag: 'external-sync' },
  )
}

export interface MarkdownBridgeOptions {
  /** The editor's Markdown transformer set (its own document-reference node bound in). */
  transformers: Transformer[]
  /** Callback to update parent state with new markdown */
  setInput: (value: string) => void
  /**
   * When true, strip Lexical's automatic `\*` escapes on export so literal
   * asterisks survive as `*` rather than `\*`. Safe because the composer
   * transformer set excludes ITALIC_STAR / BOLD_ITALIC_STAR, so single `*` is
   * not a formatting tag.
   */
  preserveAsterisks: boolean
  /**
   * When true, strip Lexical's automatic `\_` escapes on export so literal
   * underscores survive as `_` rather than `\_`.
   */
  preserveUnderscores: boolean
  /**
   * When true, strip Lexical's automatic `\`` escapes on export so literal
   * backticks survive as `` ` `` rather than `\``.
   */
  preserveBackticks: boolean
  /**
   * When true, strip Lexical's automatic `\~` escapes on export so literal
   * tildes survive as `~` rather than `\~`.
   */
  preserveTildes: boolean
}

/**
 * Listen for editor changes and sync to parent as markdown. Returns the
 * unregister, which leaves a pending timer alone ({@link disposeMarkdownBridge}
 * clears it). The options are read as passed: register again when one changes.
 */
export function registerMarkdownBridge(
  editor: LexicalEditor,
  state: MarkdownBridgeState,
  { transformers, setInput, preserveAsterisks, preserveUnderscores, preserveBackticks, preserveTildes }: MarkdownBridgeOptions,
): () => void {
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
      const markdown = $exportMarkdownWith(editor, preserveChars, transformers)

      // Debounce parent state updates (16ms, ~1 frame)
      if (state.debounceTimer) {
        clearTimeout(state.debounceTimer)
      }
      state.debounceTimer = setTimeout(() => {
        state.lastSentMarkdown = markdown
        setInput(markdown)
      }, 16)
    })
  })
}

/**
 * Detect when parent clears input (e.g., after submission) and clear editor.
 * We know it's an external clear when input becomes '' but we didn't send ''
 * ourselves via the debounced setInput. Call with each new `input`.
 */
export function syncMarkdownBridgeInput(editor: LexicalEditor, state: MarkdownBridgeState, input: string): void {
  if (input === '' && state.lastExternalInput !== '' && state.lastSentMarkdown !== '') {
    // Parent cleared the input — clear the editor
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer)
      state.debounceTimer = null
    }
    state.lastSentMarkdown = ''
    editor.update(
      () => {
        $getRoot().clear()
      },
      { tag: 'external-sync' },
    )
  }
  state.lastExternalInput = input
}

/** Cleanup debounce timer when the editor goes away. */
export function disposeMarkdownBridge(state: MarkdownBridgeState): void {
  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer)
  }
}

/** Synchronously read the current editor content as a markdown string. */
export function getEditorMarkdown(editor: LexicalEditor, transformers: Transformer[]): string {
  let markdown = ''
  editor.getEditorState().read(() => {
    markdown = $exportMarkdownWith(editor, [...DEFAULT_PRESERVED_MARKDOWN_CHARS], transformers)
  })
  return markdown
}

/** Replace the editor content with the given markdown string. */
export function setEditorMarkdown(editor: LexicalEditor, text: string, transformers: Transformer[]): void {
  editor.update(
    () => {
      $getRoot().clear()
      if (text) {
        $importMarkdownWith(editor, text, transformers)
      }
    },
    { tag: 'external-sync' },
  )
}
