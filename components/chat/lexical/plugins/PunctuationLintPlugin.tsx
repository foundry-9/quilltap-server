'use client'

/**
 * PunctuationLintPlugin
 *
 * Paints a warning over marks in the composer that will probably confuse the
 * formatting engine — a double quote opened inside dialogue that is already
 * open, an asterisk with no partner, and the rest of the list in
 * `lib/punctuation-lint/engine.ts`. Hovering a painted mark shows why.
 *
 * **It never touches the text.** The warnings are drawn with the CSS Custom
 * Highlight API (`CSS.highlights` + `::highlight(qt-punctuation-warning)`),
 * which styles DOM ranges without adding a single node, so Lexical's model,
 * undo history, Markdown export and the caret are all exactly as they would be
 * without the plugin. A browser without the API simply shows nothing.
 *
 * **Prose mode** (`proseMode`, for a template like Novel — see
 * `lib/punctuation-lint/prose-mode.ts`) adds two things on the same terms: a
 * softer `qt-punctuation-no-dialogue` tint over every narrated run while the
 * draft has no dialogue at all, and a preview of how the message will be set —
 * `qt-composer-narration` over narration and `qt-composer-ooc` over
 * `((out of character))` asides — because neither is otherwise visible while
 * typing. The preview ignores the warnings toggle; it is not a warning.
 *
 * **Every decision lives in the engine.** This file only turns the editor into
 * the engine's input (one string per text block, code masked out, the caret's
 * offset) and turns the engine's offsets back into DOM ranges.
 *
 * @module components/chat/lexical/plugins/PunctuationLintPlugin
 */

import { useEffect, useRef } from 'react'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  createPunctuationLintState,
  registerPunctuationLint,
  registerPunctuationLintHover,
} from '@/lib/editor/lexical/plugins/punctuation-lint'

// The highlight names, the shared registry, the selection clipping and the
// hover's caret lookup know nothing of Lexical: they live in
// `lib/punctuation-lint/highlight-paint.ts`, which the Angular editor's
// plugin paints through as well. The half that knows Lexical (the editor's
// text into the engine's input, the engine's offsets into DOM ranges, the two
// registrations) lives in `lib/editor/lexical/plugins/punctuation-lint.ts`
// (5.0 port, A7).
export {
  NARRATION_HIGHLIGHT_NAME,
  NO_DIALOGUE_HIGHLIGHT_NAME,
  OOC_HIGHLIGHT_NAME,
  PUNCTUATION_HIGHLIGHT_NAME,
  subtractRange,
} from '@/lib/punctuation-lint/highlight-paint'

interface PunctuationLintPluginProps {
  /**
   * The chat's template leaves narration unmarked and quotes its dialogue
   * (`isProseTemplate`): flag a draft with no dialogue, and preview narration
   * and out-of-character asides.
   */
  proseMode?: boolean
}

export function PunctuationLintPlugin({ proseMode = false }: PunctuationLintPluginProps = {}): null {
  const [editor] = useLexicalComposerContext()
  const { data: chatSettings } = useChatSettingsQuery()
  const enabled = chatSettings?.smartTypographySettings?.punctuationWarnings ?? true

  const stateRef = useRef(createPunctuationLintState())

  useEffect(
    () => registerPunctuationLint(editor, stateRef.current, { enabled, proseMode }),
    [editor, enabled, proseMode],
  )

  // Explain a painted mark on hover through the editable root's `title`.
  useEffect(() => registerPunctuationLintHover(editor, stateRef.current), [editor])

  return null
}

export default PunctuationLintPlugin
