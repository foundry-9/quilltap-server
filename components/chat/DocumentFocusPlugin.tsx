'use client'

/**
 * DocumentFocusPlugin - Lexical plugin for doc_focus tool
 *
 * Resolves anchor/highlight/line targets against the live editor content,
 * scrolls the viewport, applies ephemeral highlight animation, and
 * reports the resolved pixel position for the gutter eye icon.
 *
 * Scriptorium Phase 3.6
 *
 * @module components/chat/DocumentFocusPlugin
 */

import { useEffect } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { runDocumentFocus, type FocusRequest } from '@/lib/editor/lexical/plugins/document-focus'
import { markdownBlockIndexForLine } from './markdown-source-lines'

interface DocumentFocusPluginProps {
  focusRequest: FocusRequest | null
  /** The Markdown the editor was loaded from (the body, without frontmatter) — maps a `line` to its block. */
  markdown: string
  /** Lines of the file before `markdown` begins (its frontmatter), so `line` counts in the whole file. */
  lineOffset?: number
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  onFocusResolved: (pixelTop: number) => void
  onFocusProcessed: () => void
}

// The resolution, the scroll and the highlight overlay live in
// `lib/editor/lexical/plugins/document-focus.ts`, where the Angular editor
// calls them too (5.0 port, A7).
export default function DocumentFocusPlugin({
  focusRequest,
  markdown,
  lineOffset = 0,
  scrollContainerRef,
  onFocusResolved,
  onFocusProcessed,
}: DocumentFocusPluginProps) {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    runDocumentFocus(editor, {
      focusRequest,
      markdown,
      lineOffset,
      markdownBlockIndexForLine,
      getScrollContainer: () => scrollContainerRef.current,
      onFocusResolved,
      onFocusProcessed,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each request is handled once, against the text as it stands
  }, [focusRequest, editor, scrollContainerRef, onFocusResolved, onFocusProcessed])

  return null
}
