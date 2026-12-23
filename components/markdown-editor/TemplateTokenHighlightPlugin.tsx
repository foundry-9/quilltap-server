'use client'

/**
 * Tints `{{char}}` / `{{user}}` template tokens — and the character's and
 * partner's names, which the page's template tools can turn into them — inside
 * a Lexical editor, without touching the editor's document.
 *
 * It paints with the CSS Custom Highlight API: after every editor update it
 * walks the editable root's text nodes, builds DOM `Range`s over the matches
 * and hands them to two named highlights (`qt-template-char`,
 * `qt-template-user`, styled in `app/globals.css`). No Lexical node is created
 * or transformed, so the Markdown bridge, history and autosave see exactly the
 * text the user typed. The highlight registry is document-wide, so every
 * mounted editor contributes its own ranges to a shared pool and removes them
 * on unmount. Where the API is absent the plugin does nothing.
 *
 * The matcher, the scan of a root's text nodes and the pool know nothing of
 * Lexical: they live in `lib/editor/template-token-highlight.ts`, which the
 * Angular editor's plugin paints through as well. The registration on the
 * editor lives in `lib/editor/lexical/plugins/template-token-highlight.ts`.
 *
 * @module components/markdown-editor/TemplateTokenHighlightPlugin
 */

import { useEffect, useId } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'

import { registerTemplateTokenHighlight } from '@/lib/editor/lexical/plugins/template-token-highlight'

export interface TemplateTokenHighlightPluginProps {
  /** The character's own name — a candidate for `{{char}}`. */
  characterName?: string | null
  /** The default partner's name — a candidate for `{{user}}`. */
  userName?: string | null
}

export function TemplateTokenHighlightPlugin({ characterName, userName }: TemplateTokenHighlightPluginProps) {
  const [editor] = useLexicalComposerContext()
  const instanceId = useId()

  useEffect(
    () => registerTemplateTokenHighlight(editor, { instanceId, characterName, userName }),
    [editor, instanceId, characterName, userName],
  )

  return null
}
