/**
 * Tints `{{char}}` / `{{user}}` template tokens inside a Lexical editor: after
 * every editor update it walks the editable root's text nodes and paints the
 * matches through `lib/editor/template-token-highlight.ts`. Framework-free:
 * React's `TemplateTokenHighlightPlugin` and the Angular editor both register
 * through {@link registerTemplateTokenHighlight} (5.0 port, A7).
 *
 * @module lib/editor/lexical/plugins/template-token-highlight
 */

import type { LexicalEditor } from 'lexical'

import {
  buildMatcher,
  findTemplateTokenRanges,
  pool,
  registry,
  repaint,
} from '@/lib/editor/template-token-highlight'

export interface TemplateTokenHighlightOptions {
  /** This editor's key in the shared pool of ranges; unique per mounted editor. */
  instanceId: string
  /** The character's own name — a candidate for `{{char}}`. */
  characterName?: string | null
  /** The default partner's name — a candidate for `{{user}}`. */
  userName?: string | null
}

/**
 * Scan now (on the next frame) and after every editor update; returns the
 * unregister, which also removes this editor's ranges. Where the CSS Custom
 * Highlight API is absent it does nothing and returns undefined. The options
 * are read as passed: register again when one changes.
 */
export function registerTemplateTokenHighlight(
  editor: LexicalEditor,
  { instanceId, characterName, userName }: TemplateTokenHighlightOptions,
): (() => void) | undefined {
  if (!registry()) return
  const matcher = buildMatcher(characterName, userName)
  let frame: number | null = null

  const scan = () => {
    frame = null
    pool.set(instanceId, findTemplateTokenRanges(editor.getRootElement(), matcher))
    repaint()
  }

  const schedule = () => {
    if (frame !== null) return
    frame = window.requestAnimationFrame(scan)
  }

  schedule()
  const unregister = editor.registerUpdateListener(schedule)
  return () => {
    unregister()
    if (frame !== null) window.cancelAnimationFrame(frame)
    pool.delete(instanceId)
    repaint()
  }
}
