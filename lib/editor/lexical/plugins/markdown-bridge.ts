/**
 * Markdown bridge (the editor wiring)
 *
 * Reads a Lexical editor's content as a markdown string and replaces it from
 * one, over the transformer set and the two conversions of
 * `lib/editor/lexical/markdown-bridge.ts`. Framework-free.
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
